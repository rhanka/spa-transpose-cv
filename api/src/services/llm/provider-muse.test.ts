import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_ROUTE_POLICY,
  type GenerateRequest,
  type GenerateResponse,
  type PreparedRouteAttempt,
  type RouteAttemptUsage,
  type RouteFailureClassification,
  type RoutePlan,
  type RoutePlanner,
  type StreamEvent,
  type VerifiedRoutingSubject,
} from '@sentropic/llm-mesh';
import { KeyringInsecurePermissionsError } from '@sentropic/llm-mesh/node';
import {
  classifyMuseFailure,
  getMuseSeatRuntime,
  isMuseSeatAvailable,
  MUSE_PROVIDER_CONFIG,
  museReasoningEffort,
  MuseSeatProvider,
  readMuseSeatConfig,
  resetMuseSeatRuntime,
  toMuseRequest,
  type MuseSeatConfig,
  type MuseSeatRuntime,
} from './provider-muse.js';

const SUBJECT: VerifiedRoutingSubject = {
  ownerScopeRef: 'owner:test',
  principalRef: 'principal:test',
};

const SEAT_CONFIG: MuseSeatConfig = {
  keyringDir: '/unused-keyring',
  subject: SUBJECT,
};

// --- availability -----------------------------------------------------------

test('readMuseSeatConfig: null unless the keyring dir and both subject refs are set', () => {
  assert.equal(readMuseSeatConfig({}), null);
  assert.equal(readMuseSeatConfig({ SENTROPIC_LLM_MESH_KEYRING_DIR: '/keyring' }), null);
  assert.equal(
    readMuseSeatConfig({
      SENTROPIC_LLM_MESH_KEYRING_DIR: '/keyring',
      LLM_SEAT_OWNER_SCOPE_REF: 'owner:test',
    }),
    null,
  );

  const config = readMuseSeatConfig({
    SENTROPIC_LLM_MESH_KEYRING_DIR: '/keyring',
    LLM_SEAT_OWNER_SCOPE_REF: 'owner:test',
    LLM_SEAT_PRINCIPAL_REF: 'principal:test',
  });
  assert.deepEqual(config, {
    keyringDir: '/keyring',
    subject: { ownerScopeRef: 'owner:test', principalRef: 'principal:test' },
  });

  const withKeyEnv = readMuseSeatConfig({
    SENTROPIC_LLM_MESH_KEYRING_DIR: '/keyring',
    SENTROPIC_LLM_MESH_KEYRING_KEY: 'fake-key-value-not-a-name',
    LLM_SEAT_OWNER_SCOPE_REF: 'owner:test',
    LLM_SEAT_PRINCIPAL_REF: 'principal:test',
  });
  // The config carries the env var NAME, never the key value.
  assert.equal(withKeyEnv?.keyringKeyEnv, 'SENTROPIC_LLM_MESH_KEYRING_KEY');
  assert.ok(!JSON.stringify(withKeyEnv).includes('fake-key-value-not-a-name'));
});

test('isMuseSeatAvailable: hidden when the keyring env is unset', async () => {
  assert.equal(await isMuseSeatAvailable({ config: readMuseSeatConfig({}) }), false);
});

test('isMuseSeatAvailable: hidden when the mesh is off', async () => {
  assert.equal(
    await isMuseSeatAvailable({
      config: SEAT_CONFIG,
      runtime: fakeRuntime({ accounts: [MUSE_ACCOUNT] }),
      meshEnabled: false,
    }),
    false,
  );
});

test('isMuseSeatAvailable: hides muse (no throw) on a keyring permission error', async () => {
  const error = new KeyringInsecurePermissionsError('/keyring', 0o700, 0o770);
  assert.equal(
    await isMuseSeatAvailable({
      config: SEAT_CONFIG,
      runtime: fakeRuntime({ listError: error }),
      meshEnabled: true,
    }),
    false,
  );
});

test('isMuseSeatAvailable: true only for an active muse account', async () => {
  assert.equal(
    await isMuseSeatAvailable({
      config: SEAT_CONFIG,
      runtime: fakeRuntime({ accounts: [MUSE_ACCOUNT] }),
      meshEnabled: true,
    }),
    true,
  );
  assert.equal(
    await isMuseSeatAvailable({
      config: SEAT_CONFIG,
      runtime: fakeRuntime({ accounts: [{ ...MUSE_ACCOUNT, status: 'reauth_required' }] }),
      meshEnabled: true,
    }),
    false,
  );
  assert.equal(
    await isMuseSeatAvailable({
      config: SEAT_CONFIG,
      runtime: fakeRuntime({ accounts: [{ ...MUSE_ACCOUNT, providerId: 'gemini' }] }),
      meshEnabled: true,
    }),
    false,
  );
});

// --- process-wide singleton -------------------------------------------------

test('getMuseSeatRuntime: builds one runtime and reuses it', () => {
  resetMuseSeatRuntime();
  let built = 0;
  const factory = () => {
    built += 1;
    return fakeRuntime({ accounts: [] });
  };
  const first = getMuseSeatRuntime(factory, SEAT_CONFIG);
  const second = getMuseSeatRuntime(factory, SEAT_CONFIG);
  assert.equal(built, 1);
  assert.equal(first, second);
  resetMuseSeatRuntime();
});

test('getMuseSeatRuntime: refuses to build without a seat configuration', () => {
  resetMuseSeatRuntime();
  assert.throws(() => getMuseSeatRuntime(undefined, null), /muse seat is not configured/);
});

// --- request mapping --------------------------------------------------------

test('toMuseRequest: never sends reasoning.enabled, budgetTokens or providerOptions', () => {
  const request = toMuseRequest({
    system: 'sys',
    userMessage: 'usr',
    maxTokens: 2048,
    enableReasoning: true,
    reasoningBudget: 20_000,
  });
  assert.equal(request.providerId, 'muse');
  assert.equal(request.modelId, 'muse-ember-1.0');
  assert.deepEqual(request.messages, [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'usr' },
  ]);
  assert.equal(request.maxOutputTokens, 2048);
  assert.deepEqual(request.reasoning, { effort: 'high' });
  assert.deepEqual(Object.keys(request.reasoning ?? {}), ['effort']);
  assert.equal(request.providerOptions, undefined);
});

test('toMuseRequest: no reasoning block without enableReasoning; json-object when asked', () => {
  const plain = toMuseRequest({ system: 's', userMessage: 'u', maxTokens: 10 });
  assert.equal(plain.reasoning, undefined);
  assert.equal(plain.responseFormat, undefined);

  const json = toMuseRequest({
    system: 's',
    userMessage: 'u',
    maxTokens: 10,
    enableReasoning: true,
    reasoningBudget: 1024,
    responseFormat: 'json',
  });
  assert.deepEqual(json.responseFormat, { type: 'json-object' });
  assert.deepEqual(json.reasoning, { effort: 'low' });
});

test('museReasoningEffort: stays on the model ladder and never returns none', () => {
  assert.equal(museReasoningEffort(undefined), 'low');
  assert.equal(museReasoningEffort(0), 'low');
  assert.equal(museReasoningEffort(4096), 'low');
  assert.equal(museReasoningEffort(4097), 'medium');
  assert.equal(museReasoningEffort(12_288), 'medium');
  assert.equal(museReasoningEffort(32_768), 'high');
  assert.equal(museReasoningEffort(65_536), 'xhigh');
  assert.equal(museReasoningEffort(1_000_000), 'max');
});

// --- routed generation ------------------------------------------------------

test('MuseSeatProvider.generate: dispatches through a prepared route attempt', async () => {
  const { planner, seen } = createFakePlanner({
    generate: async () => generateResponse('mesh-text'),
  });
  const provider = new MuseSeatProvider(fakeRuntime({ planner }));
  const out = await provider.generate({ system: 's', userMessage: 'u', maxTokens: 64 });

  assert.equal(seen.requestedModel, 'muse-ember-1.0');
  assert.equal(seen.requests.length, 1);
  assert.equal(seen.requests[0]?.providerId, 'muse');
  assert.equal(seen.requests[0]?.modelId, MUSE_PROVIDER_CONFIG.modelId);
  assert.equal(out.text, 'mesh-text');
  assert.deepEqual(out.usage, { input_tokens: 5, output_tokens: 7 });
  assert.deepEqual(seen.completed, [{ inputTokens: 5, outputTokens: 7, estimated: false }]);
  assert.deepEqual(seen.outcomes, []);
});

test('MuseSeatProvider.generateStream: wires deltas and the done usage, then completes', async () => {
  const { planner, seen } = createFakePlanner({
    stream: async () => streamOf([
      { type: 'reasoning_delta', data: { delta: 'think' } },
      { type: 'content_delta', data: { delta: 'Hel' } },
      { type: 'content_delta', data: { delta: 'lo' } },
      { type: 'done', data: { finishReason: 'stop', usage: { inputTokens: 9, outputTokens: 8 } } },
    ]),
  });
  const provider = new MuseSeatProvider(fakeRuntime({ planner }));
  const thinking: string[] = [];
  const content: string[] = [];
  const out = await provider.generateStream(
    { system: 's', userMessage: 'u', maxTokens: 64 },
    { onThinking: (t) => thinking.push(t), onContent: (t) => content.push(t) },
  );

  assert.deepEqual(thinking, ['think']);
  assert.deepEqual(content, ['Hel', 'lo']);
  assert.equal(out.text, 'Hello');
  assert.deepEqual(out.usage, { input_tokens: 9, output_tokens: 8 });
  assert.deepEqual(seen.completed, [{ inputTokens: 9, outputTokens: 8, estimated: false }]);
});

test('MuseSeatProvider: retries a retryable failure on the next candidate', async () => {
  let calls = 0;
  const { planner, seen } = createFakePlanner(
    {
      generate: async () => {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error('upstream unavailable'), { status: 503 });
        return generateResponse('second-try');
      },
    },
    ['candidate:0', 'candidate:1'],
  );
  const provider = new MuseSeatProvider(fakeRuntime({ planner }));
  const out = await provider.generate({ system: 's', userMessage: 'u', maxTokens: 64 });

  assert.equal(out.text, 'second-try');
  assert.equal(calls, 2);
  assert.deepEqual(seen.outcomes, [
    { reason: 'provider-5xx', retryable: true, healthScope: 'transport' },
  ]);
  assert.equal(seen.completed.length, 1);
});

test('MuseSeatProvider: an auth failure is terminal (no second candidate)', async () => {
  let calls = 0;
  const { planner, seen } = createFakePlanner(
    {
      generate: async () => {
        calls += 1;
        throw Object.assign(new Error('rejected'), { status: 401 });
      },
    },
    ['candidate:0', 'candidate:1'],
  );
  const provider = new MuseSeatProvider(fakeRuntime({ planner }));
  await assert.rejects(provider.generate({ system: 's', userMessage: 'u', maxTokens: 64 }), /rejected/);
  assert.equal(calls, 1);
  assert.deepEqual(seen.outcomes, [
    { reason: 'auth-failed', retryable: false, healthScope: 'account' },
  ]);
});

test('classifyMuseFailure: maps the transport taxonomy without leaking messages', () => {
  assert.deepEqual(classifyMuseFailure(Object.assign(new Error('x'), { status: 429 })), {
    reason: 'rate-limited',
    retryable: true,
    healthScope: 'account',
  });
  assert.deepEqual(
    classifyMuseFailure(
      Object.assign(new Error('x'), { status: 400, code: 'unsupported_projection' }),
    ),
    { reason: 'invalid-request', retryable: false, healthScope: 'route' },
  );
  assert.deepEqual(classifyMuseFailure(new Error('plain')), {
    reason: 'invalid-request',
    retryable: false,
    healthScope: 'route',
  });
});

// --- helpers ----------------------------------------------------------------

const MUSE_ACCOUNT = { providerId: 'muse', status: 'active' };

function fakeRuntime(options: {
  accounts?: readonly { providerId: string; status: string }[];
  listError?: unknown;
  planner?: RoutePlanner;
}): MuseSeatRuntime {
  return {
    facade: {
      async listAccounts() {
        if (options.listError !== undefined) throw options.listError;
        return options.accounts ?? [];
      },
    },
    planner: options.planner ?? ({} as RoutePlanner),
    subject: SUBJECT,
  } as unknown as MuseSeatRuntime;
}

function generateResponse(text: string): GenerateResponse {
  return {
    id: 'muse-1',
    providerId: 'muse',
    modelId: MUSE_PROVIDER_CONFIG.modelId,
    message: { role: 'assistant', content: text },
    text,
    toolCalls: [],
    finishReason: 'stop',
    usage: { inputTokens: 5, outputTokens: 7 },
  };
}

async function* streamOf(events: readonly StreamEvent[]): AsyncIterable<StreamEvent> {
  for (const event of events) yield event;
}

function createFakePlanner(
  exec: {
    generate?: (request: GenerateRequest) => Promise<GenerateResponse>;
    stream?: (request: GenerateRequest) => Promise<AsyncIterable<StreamEvent>>;
  },
  candidateRefs: readonly string[] = ['candidate:0'],
): {
  planner: RoutePlanner;
  seen: {
    requestedModel: string | undefined;
    requests: GenerateRequest[];
    completed: (RouteAttemptUsage | undefined)[];
    outcomes: RouteFailureClassification[];
  };
} {
  const seen: {
    requestedModel: string | undefined;
    requests: GenerateRequest[];
    completed: (RouteAttemptUsage | undefined)[];
    outcomes: RouteFailureClassification[];
  } = { requestedModel: undefined, requests: [], completed: [], outcomes: [] };

  const planner = {
    async plan(
      _subject: VerifiedRoutingSubject,
      input: { requestedModel: string },
    ): Promise<RoutePlan> {
      seen.requestedModel = input.requestedModel;
      return {
        planRef: 'plan:test',
        expiresAt: '2099-01-01T00:00:00.000Z',
        candidateRefs: [...candidateRefs],
        policy: DEFAULT_ROUTE_POLICY,
        councilRevision: 'test',
        diagnostics: [],
      };
    },
    async prepareAttempt(
      _subject: VerifiedRoutingSubject,
      _planRef: string,
      _candidateRef: string,
      _requestId: string,
      attemptIndex: number,
    ): Promise<PreparedRouteAttempt> {
      return {
        attemptRef: `attempt:${attemptIndex}`,
        async generate(request) {
          seen.requests.push(request);
          if (!exec.generate) throw new Error('generate not stubbed');
          return exec.generate(request);
        },
        async stream(request) {
          seen.requests.push(request);
          if (!exec.stream) throw new Error('stream not stubbed');
          return exec.stream(request);
        },
        async recordOutcome(classification) {
          seen.outcomes.push(classification);
        },
        async markCommitted() {},
        async complete(usage) {
          seen.completed.push(usage);
        },
        async releaseCancelled() {},
      };
    },
  };
  return { planner: planner as unknown as RoutePlanner, seen };
}
