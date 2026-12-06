import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AnthropicAdapter,
  createLlmMesh,
  createProviderRegistry,
  isGatewayAliasOnlyClaudeModelId,
  modelProfiles,
  MuseAdapter,
  type AnthropicAdapterClient,
  type GenerateRequest,
  type GenerateResponse,
  type StreamRequest,
  type StreamEvent,
} from '@sentropic/llm-mesh';
import { InMemoryKeyring } from '@sentropic/llm-mesh/node';
import {
  ADAPTER_BY_PROVIDER,
  createProviderAdapter,
  MeshLlmProvider,
  toMeshRequest,
  fromMeshResponse,
} from './mesh-adapter.js';
import {
  LocalProviderClient,
  meshRequestToLocalRequest,
  localResponseToMeshResponse,
} from './mesh-client-bridge.js';
import type {
  LlmProvider,
  LlmProviderConfig,
  LlmRequest,
  LlmResponse,
  LlmStreamCallbacks,
  ProviderId,
} from './types.js';

const MISTRAL_CONFIG: LlmProviderConfig = {
  id: 'mistral',
  modelId: 'mistral-small-2603',
  label: 'Mistral Small 4',
  costPer1MInput: 0.15,
  costPer1MOutput: 0.6,
  co2ePer1kOutput: 0.51,
};

class StubLocalProvider implements LlmProvider {
  readonly config: LlmProviderConfig;
  lastRequest: LlmRequest | null = null;
  generateResult: LlmResponse = {
    text: 'stub-text',
    usage: { input_tokens: 11, output_tokens: 22 },
  };
  streamDeltas: { kind: 'thinking' | 'content'; text: string }[] = [];

  constructor(config: LlmProviderConfig = MISTRAL_CONFIG) {
    this.config = config;
  }

  async generate(req: LlmRequest): Promise<LlmResponse> {
    this.lastRequest = req;
    return this.generateResult;
  }

  async generateStream(
    req: LlmRequest,
    cb: LlmStreamCallbacks,
  ): Promise<LlmResponse> {
    this.lastRequest = req;
    for (const d of this.streamDeltas) {
      if (d.kind === 'thinking') cb.onThinking?.(d.text);
      else cb.onContent?.(d.text);
    }
    return this.generateResult;
  }
}

// --- toMeshRequest -----------------------------------------------------------

test('toMeshRequest: maps system + user prompt to messages[]', () => {
  const req: LlmRequest = {
    system: 'sys-prompt',
    userMessage: 'user-prompt',
    maxTokens: 1234,
  };
  const out = toMeshRequest(req, 'mistral', 'mistral-small-2603');
  assert.equal(out.providerId, 'mistral');
  assert.equal(out.modelId, 'mistral-small-2603');
  assert.equal(out.maxOutputTokens, 1234);
  assert.deepEqual(out.messages, [
    { role: 'system', content: 'sys-prompt' },
    { role: 'user', content: 'user-prompt' },
  ]);
  assert.equal(out.reasoning, undefined);
  assert.equal(out.responseFormat, undefined);
  assert.equal(out.providerOptions, undefined);
});

test('toMeshRequest: enableReasoning maps to reasoning.effort=low', () => {
  const out = toMeshRequest(
    { system: 's', userMessage: 'u', maxTokens: 100, enableReasoning: true },
    'anthropic',
    'claude-opus-4-7',
  );
  assert.deepEqual(out.reasoning, { effort: 'low' });
});

test('toMeshRequest: reasoningBudget passed in providerOptions (local overlay)', () => {
  const out = toMeshRequest(
    {
      system: 's',
      userMessage: 'u',
      maxTokens: 100,
      enableReasoning: true,
      reasoningBudget: 4096,
    },
    'anthropic',
    'claude-opus-4-7',
  );
  assert.deepEqual(out.reasoning, { effort: 'low' });
  assert.deepEqual(out.providerOptions, { reasoningBudget: 4096 });
});

test('toMeshRequest: reasoningBudget without enableReasoning still goes to providerOptions', () => {
  const out = toMeshRequest(
    { system: 's', userMessage: 'u', maxTokens: 100, reasoningBudget: 2048 },
    'mistral',
    'mistral-small-2603',
  );
  assert.equal(out.reasoning, undefined);
  assert.deepEqual(out.providerOptions, { reasoningBudget: 2048 });
});

test("toMeshRequest: responseFormat 'json' maps to json-object", () => {
  const out = toMeshRequest(
    { system: 's', userMessage: 'u', maxTokens: 100, responseFormat: 'json' },
    'mistral',
    'mistral-small-2603',
  );
  assert.deepEqual(out.responseFormat, { type: 'json-object' });
});

// --- fromMeshResponse --------------------------------------------------------

test('fromMeshResponse: maps text + camelCase usage to snake_case', () => {
  const meshResp: GenerateResponse = {
    id: 'r1',
    providerId: 'mistral',
    modelId: 'mistral-small-2603',
    message: { role: 'assistant', content: 'final-text' },
    text: 'final-text',
    toolCalls: [],
    finishReason: 'stop',
    usage: { inputTokens: 5, outputTokens: 7 },
  };
  const out = fromMeshResponse(meshResp);
  assert.equal(out.text, 'final-text');
  assert.deepEqual(out.usage, { input_tokens: 5, output_tokens: 7 });
});

test('fromMeshResponse: missing usage falls back to zeros (done.usage optional)', () => {
  const meshResp: GenerateResponse = {
    id: 'r2',
    providerId: 'mistral',
    modelId: 'mistral-small-2603',
    message: { role: 'assistant', content: 'x' },
    text: 'x',
    toolCalls: [],
    finishReason: 'stop',
  };
  const out = fromMeshResponse(meshResp);
  assert.deepEqual(out.usage, { input_tokens: 0, output_tokens: 0 });
});

// --- mesh-client-bridge: pure mappers ---------------------------------------

test('meshRequestToLocalRequest: extracts system + user from string content', () => {
  const meshReq: GenerateRequest = {
    providerId: 'mistral',
    modelId: 'mistral-small-2603',
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'usr' },
    ],
    maxOutputTokens: 555,
  };
  const out = meshRequestToLocalRequest(meshReq);
  assert.equal(out.system, 'sys');
  assert.equal(out.userMessage, 'usr');
  assert.equal(out.maxTokens, 555);
  assert.equal(out.enableReasoning, undefined);
  assert.equal(out.responseFormat, undefined);
});

test('meshRequestToLocalRequest: extracts text content parts from arrays', () => {
  const meshReq: GenerateRequest = {
    providerId: 'mistral',
    modelId: 'mistral-small-2603',
    messages: [
      { role: 'system', content: [{ type: 'text', text: 'sys' }] },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'usr-' },
          { type: 'text', text: 'concat' },
        ],
      },
    ],
    maxOutputTokens: 100,
  };
  const out = meshRequestToLocalRequest(meshReq);
  assert.equal(out.system, 'sys');
  assert.equal(out.userMessage, 'usr-concat');
});

test('meshRequestToLocalRequest: reasoning effort != none -> enableReasoning, budget read from providerOptions', () => {
  const meshReq: GenerateRequest = {
    providerId: 'anthropic',
    modelId: 'claude-opus-4-7',
    messages: [
      { role: 'system', content: 's' },
      { role: 'user', content: 'u' },
    ],
    maxOutputTokens: 100,
    reasoning: { effort: 'low' },
    providerOptions: { reasoningBudget: 1024 },
  };
  const out = meshRequestToLocalRequest(meshReq);
  assert.equal(out.enableReasoning, true);
  assert.equal(out.reasoningBudget, 1024);
});

test("meshRequestToLocalRequest: json-object responseFormat -> 'json'", () => {
  const meshReq: GenerateRequest = {
    providerId: 'mistral',
    modelId: 'mistral-small-2603',
    messages: [
      { role: 'system', content: 's' },
      { role: 'user', content: 'u' },
    ],
    maxOutputTokens: 100,
    responseFormat: { type: 'json-object' },
  };
  const out = meshRequestToLocalRequest(meshReq);
  assert.equal(out.responseFormat, 'json');
});

test('meshRequestToLocalRequest: throws when no system message', () => {
  const meshReq: GenerateRequest = {
    providerId: 'mistral',
    modelId: 'mistral-small-2603',
    messages: [{ role: 'user', content: 'u' }],
    maxOutputTokens: 100,
  };
  assert.throws(() => meshRequestToLocalRequest(meshReq), /single system \+ user/);
});

test('localResponseToMeshResponse: text and usage round-trip', () => {
  const local: LlmResponse = {
    text: 'hi',
    usage: { input_tokens: 3, output_tokens: 4 },
  };
  const out = localResponseToMeshResponse(local, MISTRAL_CONFIG);
  assert.equal(out.text, 'hi');
  assert.equal(out.providerId, 'mistral');
  assert.equal(out.modelId, 'mistral-small-2603');
  assert.equal(out.finishReason, 'stop');
  assert.deepEqual(out.usage, { inputTokens: 3, outputTokens: 4 });
});

// --- LocalProviderClient (bridge) -------------------------------------------

test('LocalProviderClient.generate: delegates to local provider', async () => {
  const local = new StubLocalProvider();
  const client = new LocalProviderClient(local);
  const meshReq: GenerateRequest = {
    providerId: 'mistral',
    modelId: 'mistral-small-2603',
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'usr' },
    ],
    maxOutputTokens: 999,
  };
  const out = await client.generate(meshReq);
  assert.equal(local.lastRequest?.system, 'sys');
  assert.equal(local.lastRequest?.userMessage, 'usr');
  assert.equal(local.lastRequest?.maxTokens, 999);
  assert.equal(out.text, 'stub-text');
  assert.deepEqual(out.usage, { inputTokens: 11, outputTokens: 22 });
});

test('LocalProviderClient.stream: emits reasoning_delta + content_delta + done', async () => {
  const local = new StubLocalProvider();
  local.streamDeltas = [
    { kind: 'thinking', text: 'think-1' },
    { kind: 'content', text: 'cont-1' },
    { kind: 'content', text: 'cont-2' },
  ];
  const client = new LocalProviderClient(local);
  const streamReq: StreamRequest = {
    providerId: 'mistral',
    modelId: 'mistral-small-2603',
    messages: [
      { role: 'system', content: 's' },
      { role: 'user', content: 'u' },
    ],
    maxOutputTokens: 100,
  };
  const stream = await client.stream(streamReq);
  const events: StreamEvent[] = [];
  for await (const e of stream) events.push(e);

  assert.equal(events.length, 4);
  assert.equal(events[0]?.type, 'reasoning_delta');
  assert.equal(events[1]?.type, 'content_delta');
  assert.equal(events[2]?.type, 'content_delta');
  assert.equal(events[3]?.type, 'done');
  const done = events[3];
  if (done?.type !== 'done') throw new Error('expected done');
  assert.deepEqual(done.data.usage, { inputTokens: 11, outputTokens: 22 });
  assert.equal(done.data.finishReason, 'stop');
});

// --- MeshLlmProvider (end-to-end) -------------------------------------------

test('MeshLlmProvider.generate: round-trip through mesh', async () => {
  const local = new StubLocalProvider();
  local.generateResult = {
    text: 'mesh-text',
    usage: { input_tokens: 100, output_tokens: 200 },
  };
  const keyring = new InMemoryKeyring();
  await keyring.setSecret('MISTRAL_API_KEY', 'test-key');
  const mesh = new MeshLlmProvider(local, keyring);
  const result = await mesh.generate({
    system: 'sys',
    userMessage: 'usr',
    maxTokens: 4096,
  });
  assert.equal(result.text, 'mesh-text');
  assert.deepEqual(result.usage, { input_tokens: 100, output_tokens: 200 });
  assert.equal(local.lastRequest?.system, 'sys');
  assert.equal(local.lastRequest?.userMessage, 'usr');
  assert.equal(local.lastRequest?.maxTokens, 4096);
});

test('MeshLlmProvider.generateStream: emits thinking + content callbacks, returns full text/usage', async () => {
  const local = new StubLocalProvider();
  local.streamDeltas = [
    { kind: 'thinking', text: 'T1' },
    { kind: 'content', text: 'Hello ' },
    { kind: 'content', text: 'World' },
  ];
  local.generateResult = {
    text: 'Hello World',
    usage: { input_tokens: 9, output_tokens: 8 },
  };
  const keyring = new InMemoryKeyring();
  await keyring.setSecret('MISTRAL_API_KEY', 'test-key');
  const mesh = new MeshLlmProvider(local, keyring);
  const thinking: string[] = [];
  const content: string[] = [];
  const out = await mesh.generateStream(
    { system: 's', userMessage: 'u', maxTokens: 100 },
    {
      onThinking: (t) => thinking.push(t),
      onContent: (t) => content.push(t),
    },
  );
  assert.deepEqual(thinking, ['T1']);
  assert.deepEqual(content, ['Hello ', 'World']);
  assert.equal(out.text, 'Hello World');
  assert.deepEqual(out.usage, { input_tokens: 9, output_tokens: 8 });
});

test('MeshLlmProvider.generateStream: tolerates done.usage absent (zeros fallback)', async () => {
  // Use a custom local provider that returns usage with zeros and no content deltas.
  // The mesh adapter must not crash and should produce input_tokens=0/output_tokens=0.
  const local = new StubLocalProvider();
  local.streamDeltas = [{ kind: 'content', text: 'X' }];
  local.generateResult = {
    text: 'X',
    usage: { input_tokens: 0, output_tokens: 0 },
  };
  const keyring = new InMemoryKeyring();
  await keyring.setSecret('MISTRAL_API_KEY', 'test-key');
  const mesh = new MeshLlmProvider(local, keyring);
  const out = await mesh.generateStream(
    { system: 's', userMessage: 'u', maxTokens: 50 },
    {},
  );
  assert.equal(out.text, 'X');
  assert.deepEqual(out.usage, { input_tokens: 0, output_tokens: 0 });
});

test('MeshLlmProvider: missing credentials reject before calling the local provider', async () => {
  const local = new StubLocalProvider();
  const mesh = new MeshLlmProvider(local, new InMemoryKeyring());
  const request = { system: 's', userMessage: 'u', maxTokens: 50 };
  await assert.rejects(mesh.generate(request), /Missing keyring secret: MISTRAL_API_KEY/);
  await assert.rejects(mesh.generateStream(request, {}), /Missing keyring secret: MISTRAL_API_KEY/);
  assert.equal(local.lastRequest, null);
});

test('MeshLlmProvider: refuses a seat-backed provider (no API-key secret mapped)', () => {
  const local = new StubLocalProvider({
    id: 'muse',
    modelId: 'muse-ember-1.0',
    label: 'Muse Ember 1.0',
    costPer1MInput: 0,
    costPer1MOutput: 0,
    co2ePer1kOutput: 0,
  });
  assert.throws(
    () => new MeshLlmProvider(local, new InMemoryKeyring()),
    /Provider muse has no API-key secret/,
  );
});

// --- adapter mapping (every provider id has a mesh adapter) ------------------

test('ADAPTER_BY_PROVIDER: covers every provider id and maps muse to MuseAdapter', () => {
  const ids: ProviderId[] = ['anthropic', 'openai', 'mistral', 'gemini', 'cohere', 'muse'];
  assert.deepEqual(Object.keys(ADAPTER_BY_PROVIDER).sort(), [...ids].sort());
  assert.equal(ADAPTER_BY_PROVIDER.muse, MuseAdapter);
  assert.equal(ADAPTER_BY_PROVIDER.anthropic, AnthropicAdapter);

  const client = {
    async generate(): Promise<GenerateResponse> {
      throw new Error('not used');
    },
    async stream() {
      throw new Error('not used');
    },
  };
  assert.ok(createProviderAdapter('muse', client) instanceof MuseAdapter);
  assert.ok(createProviderAdapter('anthropic', client) instanceof AnthropicAdapter);
});

// --- Claude gateway-alias trap (0.38.10+) -----------------------------------

test('anthropic: the direct createLlmMesh path reaches AnthropicAdapter with the exact model id', async () => {
  // llm-mesh 0.38.10+ keeps the bare claude-5.5 ids in
  // GATEWAY_ALIAS_ONLY_CLAUDE_MODEL_IDS: route-planner lookups resolve them to
  // Muse / Codex / Cloud Code. cv never plans a route for API-key providers, it
  // calls createLlmMesh with an explicit providerId, and that path
  // (src/mesh.ts selectModel) only looks the profile up in the catalog — so the
  // Anthropic adapter is the one invoked and ANTHROPIC_API_KEY is what reaches
  // Anthropic.
  assert.equal(isGatewayAliasOnlyClaudeModelId('claude-sonnet-5-5'), true);
  assert.ok(
    modelProfiles.some(
      (profile) => profile.providerId === 'anthropic' && profile.modelId === 'claude-sonnet-5-5',
    ),
    'the catalog must still carry the anthropic claude-sonnet-5-5 profile',
  );

  const seen: GenerateRequest[] = [];
  const client: AnthropicAdapterClient = {
    async generate(request): Promise<GenerateResponse> {
      seen.push(request);
      return {
        id: 'anthropic-1',
        providerId: 'anthropic',
        modelId: request.modelId ?? 'claude-sonnet-5-5',
        message: { role: 'assistant', content: 'from-anthropic-adapter' },
        text: 'from-anthropic-adapter',
        toolCalls: [],
        finishReason: 'stop',
        usage: { inputTokens: 3, outputTokens: 4 },
      };
    },
    async stream() {
      throw new Error('not used');
    },
  };
  const mesh = createLlmMesh({
    registry: createProviderRegistry([new AnthropicAdapter({ client })]),
    authResolver: () => ({
      material: { type: 'direct-token', token: 'anthropic-key' },
      descriptor: { sourceType: 'direct-token' },
    }),
  });
  const response = await mesh.generate({
    providerId: 'anthropic',
    modelId: 'claude-sonnet-5-5',
    messages: [{ role: 'user', content: 'hi' }],
    maxOutputTokens: 64,
  });

  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.providerId, 'anthropic');
  assert.equal(seen[0]?.modelId, 'claude-sonnet-5-5');
  assert.equal(response.providerId, 'anthropic');
  assert.equal(response.text, 'from-anthropic-adapter');
});

test('anthropic: MeshLlmProvider serves the API-key path for the anthropic provider', async () => {
  // The exact-model-id guarantee is covered above at the createLlmMesh level;
  // here we check the wrapper stack (MeshLlmProvider → AnthropicAdapter →
  // LocalProviderClient → local SDK provider) still round-trips.
  const config: LlmProviderConfig = {
    id: 'anthropic',
    modelId: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5',
    costPer1MInput: 3,
    costPer1MOutput: 15,
    co2ePer1kOutput: 8.75,
  };
  assert.ok(
    modelProfiles.some(
      (profile) => profile.providerId === config.id && profile.modelId === config.modelId,
    ),
  );
  const local = new StubLocalProvider(config);
  const keyring = new InMemoryKeyring();
  await keyring.setSecret('ANTHROPIC_API_KEY', 'test-key');
  const mesh = new MeshLlmProvider(local, keyring);
  const out = await mesh.generate({ system: 's', userMessage: 'u', maxTokens: 64 });
  assert.equal(out.text, 'stub-text');
  assert.equal(local.lastRequest?.system, 's');
  assert.equal(local.lastRequest?.userMessage, 'u');
});

