import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_ROUTE_POLICY,
  MuseRuntimeClient,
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
  createMuseSeatKeyring,
  getMuseSeatRuntime,
  isMuseSeatAvailable,
  KEYRING_MASTER_KEY_ENV,
  MUSE_PROVIDER_CONFIG,
  museReasoningEffort,
  MuseSeatProvider,
  MuseStreamError,
  readMuseSeatConfig,
  resetMuseSeatRuntime,
  toMuseRequest,
  type MuseSeatConfig,
  type MuseSeatRuntime,
} from './provider-muse.js';

/** Temporary keyring root: inside the worktree, never `/tmp`. */
const API_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
/** Throwaway 32-byte master key (64 hex chars); test material only. */
const TEST_MASTER_KEY = '0f'.repeat(32);
let keyringDir: string | undefined;

after(async () => {
  delete process.env[KEYRING_MASTER_KEY_ENV];
  if (keyringDir) await rm(keyringDir, { recursive: true, force: true });
});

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

test('createMuseSeatKeyring: reads back a secret from a real EncryptedFileKeyring', async () => {
  keyringDir = await mkdtemp(join(API_ROOT, '.tmp-test-keyring-'));
  assert.equal((await stat(keyringDir)).mode & 0o777, 0o700);
  // The variable holds the key itself, exactly as the llm-mesh README sets it.
  process.env[KEYRING_MASTER_KEY_ENV] = TEST_MASTER_KEY;

  const config = readMuseSeatConfig({
    SENTROPIC_LLM_MESH_KEYRING_DIR: keyringDir,
    SENTROPIC_LLM_MESH_KEYRING_KEY: TEST_MASTER_KEY,
    LLM_SEAT_OWNER_SCOPE_REF: 'owner:test',
    LLM_SEAT_PRINCIPAL_REF: 'principal:test',
  });
  assert.ok(config);
  assert.equal(config.keyringKeyEnv, KEYRING_MASTER_KEY_ENV);
  assert.ok(!JSON.stringify(config).includes(TEST_MASTER_KEY));

  const keyring = createMuseSeatKeyring(config);
  await keyring.setSecret('muse:test-account', 'fake-seat-token');
  assert.equal(await keyring.getSecret('muse:test-account'), 'fake-seat-token');
  assert.equal(await keyring.getSecret('muse:absent'), null);
  // Records are unreadable without the master key: a second keyring on the same
  // directory with another key fails instead of returning the seat token.
  const wrongKey = createMuseSeatKeyring({
    ...config,
    keyringKeyEnv: undefined,
  });
  await assert.rejects(wrongKey.getSecret('muse:test-account'), /master key is missing/);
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

test('MuseSeatProvider.generateStream: a retryable failure after a delta is never retried', async () => {
  const { planner, seen } = createFakePlanner(
    {
      stream: async () => streamOf([
        { type: 'reasoning_delta', data: { delta: 'thinking' } },
        { type: 'content_delta', data: { delta: 'half an answer' } },
        {
          type: 'error',
          data: { providerId: 'muse', message: 'connection lost', statusCode: 503, retryable: true },
        },
      ]),
    },
    ['candidate:0', 'candidate:1'],
  );
  const provider = new MuseSeatProvider(fakeRuntime({ planner }));
  const thinking: string[] = [];
  const content: string[] = [];

  await assert.rejects(
    provider.generateStream(
      { system: 's', userMessage: 'u', maxTokens: 64 },
      { onThinking: (delta) => thinking.push(delta), onContent: (delta) => content.push(delta) },
    ),
    /connection lost/,
  );

  // One dispatch only: the second candidate is never prepared or called, so the
  // caller sees one partial stream and not a duplicated answer.
  assert.deepEqual(thinking, ['thinking']);
  assert.deepEqual(content, ['half an answer']);
  assert.deepEqual(seen.prepared, ['candidate:0']);
  assert.equal(seen.requests.length, 1);
  assert.deepEqual(seen.completed, []);
  assert.deepEqual(seen.outcomes, [
    { reason: 'provider-5xx', retryable: true, healthScope: 'transport', committed: true },
  ]);
});

test('MuseSeatProvider: a complete() failure is terminal, never a second candidate', async () => {
  const { planner, seen } = createFakePlanner(
    {
      generate: async () => generateResponse('first-attempt'),
      completeError: Object.assign(new Error('keyring write failed'), { status: 503 }),
    },
    ['candidate:0', 'candidate:1'],
  );
  const provider = new MuseSeatProvider(fakeRuntime({ planner }));

  await assert.rejects(
    provider.generate({ system: 's', userMessage: 'u', maxTokens: 64 }),
    /keyring write failed/,
  );

  assert.deepEqual(seen.prepared, ['candidate:0']);
  assert.equal(seen.requests.length, 1);
  // The attempt itself succeeded upstream: nothing is scored as a failure.
  assert.deepEqual(seen.outcomes, []);
  assert.deepEqual(seen.completed, []);
});

test('MuseSeatProvider.generateStream: a stream error keeps its code and status', async () => {
  const { planner, seen } = createFakePlanner({
    stream: async () => streamOf([
      {
        type: 'error',
        data: { providerId: 'muse', message: 'bad reasoning', code: 'unsupported_projection', statusCode: 400, retryable: false },
      },
    ]),
  });
  const provider = new MuseSeatProvider(fakeRuntime({ planner }));

  const error = await provider
    .generateStream({ system: 's', userMessage: 'u', maxTokens: 64 }, {})
    .then(() => null, (thrown: unknown) => thrown);

  assert.ok(error instanceof MuseStreamError);
  assert.equal(error.code, 'unsupported_projection');
  assert.equal(error.statusCode, 400);
  // A rejected request stays route-scoped, not transport-scoped.
  assert.deepEqual(seen.outcomes, [
    { reason: 'invalid-request', retryable: false, healthScope: 'route' },
  ]);
});

test('classifyMuseFailure: a code-less stream error is a transport failure', async () => {
  const { planner, seen } = createFakePlanner({
    stream: async () => streamOf([
      { type: 'error', data: { providerId: 'muse', message: 'upstream closed', code: 'error', retryable: false } },
    ]),
  });
  const provider = new MuseSeatProvider(fakeRuntime({ planner }));

  const error = await provider
    .generateStream({ system: 's', userMessage: 'u', maxTokens: 64 }, {})
    .then(() => null, (thrown: unknown) => thrown);

  assert.deepEqual(classifyMuseFailure(error), {
    reason: 'network-unavailable',
    retryable: true,
    healthScope: 'transport',
  });
  assert.deepEqual(seen.outcomes, [
    { reason: 'network-unavailable', retryable: true, healthScope: 'transport' },
  ]);
  // A code-less stream error is retryable, but never once output was delivered.
  assert.deepEqual(classifyMuseFailure(new MuseStreamError({})), {
    reason: 'network-unavailable',
    retryable: true,
    healthScope: 'transport',
  });
});

// --- real 0.38.13 client contract --------------------------------------------

test('MuseRuntimeClient accepts toMuseRequest output: effort only on the wire', async () => {
  const wire: { url: string; body: Record<string, unknown> }[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    wire.push({ url: String(input), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    return new Response(
      JSON.stringify({
        id: 'muse-resp-1',
        model: MUSE_PROVIDER_CONFIG.modelId,
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'wire-ok' }] }],
        usage: { input_tokens: 3, output_tokens: 4 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as unknown as typeof fetch;

  const client = new MuseRuntimeClient({ fetch: fakeFetch, baseUrl: 'https://muse.test.invalid' });
  const response = await client.generate(
    toMuseRequest({
      system: 'sys',
      userMessage: 'usr',
      maxTokens: 4096,
      enableReasoning: true,
      reasoningBudget: 20_000,
      responseFormat: 'json',
    }),
    { auth: { type: 'account-transport', provider: 'muse', accessToken: 'fake-seat-token' } },
  );

  assert.equal(wire.length, 1);
  assert.equal(wire[0]?.url, 'https://muse.test.invalid/v1/responses');
  const reasoning = wire[0]?.body.reasoning as Record<string, unknown>;
  assert.deepEqual(reasoning, { effort: 'high' });
  assert.equal('enabled' in reasoning, false);
  assert.equal('budgetTokens' in reasoning, false);
  assert.equal(response.text, 'wire-ok');
});

test('MuseRuntimeClient refuses effort none from a cv request, before any I/O', async () => {
  let calls = 0;
  const fakeFetch = (async () => {
    calls += 1;
    throw new Error('the wire must not be reached');
  }) as unknown as typeof fetch;

  const client = new MuseRuntimeClient({ fetch: fakeFetch, baseUrl: 'https://muse.test.invalid' });
  const request: GenerateRequest = {
    ...toMuseRequest({ system: 's', userMessage: 'u', maxTokens: 64, enableReasoning: true }),
    reasoning: { effort: 'none' },
  };

  await assert.rejects(
    client.generate(request, {
      auth: { type: 'account-transport', provider: 'muse', accessToken: 'fake-seat-token' },
    }),
    (error: unknown) => {
      assert.equal((error as { status?: number }).status, 400);
      assert.equal((error as { code?: string }).code, 'unsupported_projection');
      return true;
    },
  );
  assert.equal(calls, 0);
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
    completeError?: unknown;
  },
  candidateRefs: readonly string[] = ['candidate:0'],
): {
  planner: RoutePlanner;
  seen: {
    requestedModel: string | undefined;
    prepared: string[];
    requests: GenerateRequest[];
    completed: (RouteAttemptUsage | undefined)[];
    outcomes: RouteFailureClassification[];
  };
} {
  const seen: {
    requestedModel: string | undefined;
    prepared: string[];
    requests: GenerateRequest[];
    completed: (RouteAttemptUsage | undefined)[];
    outcomes: RouteFailureClassification[];
  } = { requestedModel: undefined, prepared: [], requests: [], completed: [], outcomes: [] };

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
      candidateRef: string,
      _requestId: string,
      attemptIndex: number,
    ): Promise<PreparedRouteAttempt> {
      seen.prepared.push(candidateRef);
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
          if (exec.completeError !== undefined) throw exec.completeError;
          seen.completed.push(usage);
        },
        async releaseCancelled() {},
      };
    },
  };
  return { planner: planner as unknown as RoutePlanner, seen };
}
