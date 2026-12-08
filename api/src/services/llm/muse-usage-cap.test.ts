import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import type {
  GenerateResponse,
  StreamEvent,
  RoutePlan,
  RoutePlanner,
  VerifiedRoutingSubject,
} from '@sentropic/llm-mesh';
import { MUSE_USAGE_FILE, MuseDailyCap, MuseDailyCapReachedError } from './muse-usage-cap.js';
import {
  isMuseSeatAvailable,
  MUSE_PROVIDER_CONFIG,
  MuseSeatProvider,
  type MuseSeatConfig,
  type MuseSeatRuntime,
} from './provider-muse.js';

/** Counter dirs live inside the worktree, never in `/tmp`. */
const API_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const created: string[] = [];

after(async () => {
  for (const dir of created) await rm(dir, { recursive: true, force: true });
});

async function freshDir(): Promise<string> {
  const dir = await mkdtemp(join(API_ROOT, '.tmp-test-muse-usage-'));
  created.push(dir);
  return join(dir, 'usage');
}

function clock(iso: string): { now: () => Date; set: (next: string) => void } {
  let current = new Date(iso);
  return { now: () => current, set: (next) => { current = new Date(next); } };
}

// --- counter ----------------------------------------------------------------

test('MuseDailyCap: allows exactly `cap` calls per UTC day', async () => {
  const cap = new MuseDailyCap({ cap: 3, now: clock('2026-12-07T10:00:00Z').now });
  assert.deepEqual(
    [await cap.tryConsume(), await cap.tryConsume(), await cap.tryConsume(), await cap.tryConsume()],
    [true, true, true, false],
  );
  assert.equal(await cap.used(), 3);
  assert.equal(await cap.isExhausted(), true);
});

test('MuseDailyCap: resets at UTC midnight', async () => {
  const time = clock('2026-12-07T23:59:59Z');
  const cap = new MuseDailyCap({ cap: 1, now: time.now });
  assert.equal(await cap.tryConsume(), true);
  assert.equal(await cap.tryConsume(), false);
  time.set('2026-12-08T00:00:00Z');
  assert.equal(await cap.isExhausted(), false);
  assert.equal(await cap.tryConsume(), true);
});

test('MuseDailyCap: cap 0 is always exhausted', async () => {
  const cap = new MuseDailyCap({ cap: 0 });
  assert.equal(await cap.isExhausted(), true);
  assert.equal(await cap.tryConsume(), false);
});

test('MuseDailyCap: rejects a negative or fractional cap', () => {
  assert.throws(() => new MuseDailyCap({ cap: -1 }));
  assert.throws(() => new MuseDailyCap({ cap: 1.5 }));
});

test('MuseDailyCap: concurrent consumes never lose an increment', async () => {
  const usageDir = await freshDir();
  const cap = new MuseDailyCap({ cap: 25, usageDir, now: clock('2026-12-07T10:00:00Z').now });
  const results = await Promise.all(Array.from({ length: 40 }, () => cap.tryConsume()));
  assert.equal(results.filter(Boolean).length, 25);
  assert.equal(await cap.used(), 25);
});

test('MuseDailyCap: the persisted counter survives a new instance (api restart)', async () => {
  const usageDir = await freshDir();
  const time = clock('2026-12-07T10:00:00Z');
  const first = new MuseDailyCap({ cap: 3, usageDir, now: time.now });
  await first.tryConsume();
  await first.tryConsume();

  const restarted = new MuseDailyCap({ cap: 3, usageDir, now: time.now });
  assert.equal(await restarted.used(), 2);
  assert.equal(await restarted.tryConsume(), true);
  assert.equal(await restarted.tryConsume(), false);

  assert.equal((await stat(usageDir)).mode & 0o777, 0o700);
  assert.equal((await stat(join(usageDir, MUSE_USAGE_FILE))).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(join(usageDir, MUSE_USAGE_FILE), 'utf8')), {
    day: '2026-12-07',
    count: 3,
  });
});

test('MuseDailyCap: a counter from a previous day starts the new day at 0', async () => {
  const usageDir = await freshDir();
  const yesterday = new MuseDailyCap({ cap: 1, usageDir, now: clock('2026-12-06T12:00:00Z').now });
  await yesterday.tryConsume();
  const today = new MuseDailyCap({ cap: 1, usageDir, now: clock('2026-12-07T12:00:00Z').now });
  assert.equal(await today.used(), 0);
  assert.equal(await today.tryConsume(), true);
});

test('MuseDailyCap: a corrupt or invalid counter file fails closed for that day only', async () => {
  for (const content of ['{not json', JSON.stringify({ day: '2026-12-07', count: -4 }), '[]']) {
    const usageDir = await freshDir();
    const writer = new MuseDailyCap({ cap: 5, usageDir });
    await writer.tryConsume(); // creates the directory
    await writeFile(join(usageDir, MUSE_USAGE_FILE), content, { mode: 0o600 });
    const time = clock('2026-12-07T10:00:00Z');
    const cap = new MuseDailyCap({ cap: 5, usageDir, now: time.now });
    assert.equal(await cap.isExhausted(), true, content);
    assert.equal(await cap.tryConsume(), false, content);
    // The next UTC day starts clean, without an operator touching the file,
    // including for a fresh instance (api restart).
    time.set('2026-12-08T00:00:01Z');
    assert.equal(await cap.isExhausted(), false, content);
    const restarted = new MuseDailyCap({ cap: 5, usageDir, now: time.now });
    assert.equal(await restarted.tryConsume(), true, content);
  }
});

/**
 * Read succeeds (no counter file yet: ENOENT, count 0) but the atomic write
 * fails: a directory squats the temp file path, so writeFile hits EISDIR.
 * This exercises the write branch of tryConsume, not the read branch.
 */
async function unwritableUsageDir(): Promise<string> {
  const usageDir = await freshDir();
  await mkdir(join(usageDir, `${MUSE_USAGE_FILE}.${process.pid}.tmp`), { recursive: true });
  return usageDir;
}

test('MuseDailyCap: a counter write failure caps the day instead of throwing', async () => {
  const usageDir = await unwritableUsageDir();
  const cap = new MuseDailyCap({ cap: 5, usageDir, now: clock('2026-12-07T10:00:00Z').now });
  assert.equal(await cap.isExhausted(), false); // the read path is healthy
  assert.equal(await cap.tryConsume(), false);
  assert.equal(await cap.isExhausted(), true);
});

// --- enforcement in the muse provider ---------------------------------------

const SUBJECT: VerifiedRoutingSubject = { ownerScopeRef: 'owner:test', principalRef: 'principal:test' };
const SEAT_CONFIG: MuseSeatConfig = { keyringDir: '/unused-keyring', subject: SUBJECT };

function response(text: string): GenerateResponse {
  return {
    id: 'muse-1',
    providerId: 'muse',
    modelId: MUSE_PROVIDER_CONFIG.modelId,
    message: { role: 'assistant', content: text },
    text,
    toolCalls: [],
    finishReason: 'stop',
    usage: { inputTokens: 1, outputTokens: 1 },
  };
}

function runtimeWith(
  generate: () => Promise<GenerateResponse>,
  candidateRefs: readonly string[] = ['candidate:0'],
  options: {
    prepareError?: unknown;
    stream?: () => Promise<AsyncIterable<StreamEvent>>;
  } = {},
): { runtime: MuseSeatRuntime; dispatched: () => number } {
  let dispatched = 0;
  const planner = {
    async plan(): Promise<RoutePlan> {
      return {
        planRef: 'plan:test',
        expiresAt: '2099-01-01T00:00:00.000Z',
        candidateRefs: [...candidateRefs],
      } as unknown as RoutePlan;
    },
    async prepareAttempt() {
      if (options.prepareError !== undefined) throw options.prepareError;
      return {
        async generate() {
          dispatched += 1;
          return generate();
        },
        async stream() {
          dispatched += 1;
          if (!options.stream) throw new Error('no stream configured');
          return options.stream();
        },
        async complete() {},
        async recordOutcome() {},
      };
    },
  } as unknown as RoutePlanner;
  const runtime = {
    facade: { async listAccounts() { return [{ providerId: 'muse', status: 'active' }]; } },
    planner,
    subject: SUBJECT,
  } as unknown as MuseSeatRuntime;
  return { runtime, dispatched: () => dispatched };
}

const REQUEST = { system: 's', userMessage: 'u', maxTokens: 32 };

test('MuseSeatProvider: refuses before any upstream call once the cap is reached', async () => {
  const cap = new MuseDailyCap({ cap: 1 });
  const { runtime, dispatched } = runtimeWith(async () => response('ok'));
  const provider = new MuseSeatProvider(runtime, cap);
  assert.equal((await provider.generate(REQUEST)).text, 'ok');
  await assert.rejects(provider.generate(REQUEST), MuseDailyCapReachedError);
  assert.equal(dispatched(), 1);
});

test('MuseSeatProvider: a failed call still counts', async () => {
  const cap = new MuseDailyCap({ cap: 5 });
  const { runtime } = runtimeWith(async () => {
    throw Object.assign(new Error('rejected'), { status: 400 });
  });
  await assert.rejects(new MuseSeatProvider(runtime, cap).generate(REQUEST), /rejected/);
  assert.equal(await cap.used(), 1);
});

test('MuseSeatProvider: each retry on another candidate counts as a call', async () => {
  const cap = new MuseDailyCap({ cap: 5 });
  let calls = 0;
  const { runtime } = runtimeWith(async () => {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error('upstream unavailable'), { status: 503 });
    return response('second-try');
  }, ['candidate:0', 'candidate:1']);
  assert.equal((await new MuseSeatProvider(runtime, cap).generate(REQUEST)).text, 'second-try');
  assert.equal(await cap.used(), 2);
});

test('MuseSeatProvider: a retry is refused when the cap is spent mid-run', async () => {
  const cap = new MuseDailyCap({ cap: 1 });
  const { runtime, dispatched } = runtimeWith(async () => {
    throw Object.assign(new Error('upstream unavailable'), { status: 503 });
  }, ['candidate:0', 'candidate:1']);
  await assert.rejects(new MuseSeatProvider(runtime, cap).generate(REQUEST), MuseDailyCapReachedError);
  assert.equal(dispatched(), 1);
});

test('isMuseSeatAvailable: a spent cap hides muse even with an active seat', async () => {
  const { runtime } = runtimeWith(async () => response('ok'));
  const open = new MuseDailyCap({ cap: 1 });
  assert.equal(
    await isMuseSeatAvailable({ config: SEAT_CONFIG, runtime, meshEnabled: true, cap: open }),
    true,
  );
  await open.tryConsume();
  assert.equal(
    await isMuseSeatAvailable({ config: SEAT_CONFIG, runtime, meshEnabled: true, cap: open }),
    false,
  );
  assert.equal(
    await isMuseSeatAvailable({
      config: SEAT_CONFIG,
      runtime,
      meshEnabled: true,
      cap: new MuseDailyCap({ cap: 0 }),
    }),
    false,
  );
});

test('MuseSeatProvider: a failed preparation is not a dispatch and is not counted', async () => {
  const cap = new MuseDailyCap({ cap: 5 });
  const { runtime, dispatched } = runtimeWith(async () => response('ok'), ['candidate:0'], {
    prepareError: new Error('affinity revision conflict'),
  });
  await assert.rejects(new MuseSeatProvider(runtime, cap).generate(REQUEST), /affinity/);
  assert.equal(dispatched(), 0);
  assert.equal(await cap.used(), 0);
});

// --- stream path --------------------------------------------------------------

async function* streamOf(events: readonly StreamEvent[]): AsyncIterable<StreamEvent> {
  for (const event of events) yield event;
}

const STREAM_OK = (): Promise<AsyncIterable<StreamEvent>> =>
  Promise.resolve(
    streamOf([
      { type: 'content_delta', data: { delta: 'hello' } },
      { type: 'done', data: { finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } } },
    ] as unknown as StreamEvent[]),
  );

const NO_CALLBACKS = { onContent: () => {}, onThinking: () => {} };

test('MuseSeatProvider stream: refused before any dispatch once the cap is reached', async () => {
  const cap = new MuseDailyCap({ cap: 1 });
  const { runtime, dispatched } = runtimeWith(async () => response('unused'), ['candidate:0'], {
    stream: STREAM_OK,
  });
  const provider = new MuseSeatProvider(runtime, cap);
  await provider.generateStream(REQUEST, NO_CALLBACKS);
  await assert.rejects(provider.generateStream(REQUEST, NO_CALLBACKS), MuseDailyCapReachedError);
  assert.equal(dispatched(), 1);
});

test('MuseSeatProvider stream: a failed stream still counts', async () => {
  const cap = new MuseDailyCap({ cap: 5 });
  const { runtime } = runtimeWith(async () => response('unused'), ['candidate:0'], {
    stream: async () => {
      throw Object.assign(new Error('rejected'), { status: 400 });
    },
  });
  await assert.rejects(new MuseSeatProvider(runtime, cap).generateStream(REQUEST, NO_CALLBACKS), /rejected/);
  assert.equal(await cap.used(), 1);
});

test('MuseSeatProvider stream: a retry is refused when the cap is spent mid-run', async () => {
  const cap = new MuseDailyCap({ cap: 1 });
  const { runtime, dispatched } = runtimeWith(async () => response('unused'), ['candidate:0', 'candidate:1'], {
    stream: async () => {
      throw Object.assign(new Error('upstream unavailable'), { status: 503 });
    },
  });
  await assert.rejects(
    new MuseSeatProvider(runtime, cap).generateStream(REQUEST, NO_CALLBACKS),
    MuseDailyCapReachedError,
  );
  assert.equal(dispatched(), 1);
});

test('MuseSeatProvider: a counter write failure refuses the call with no dispatch', async () => {
  const usageDir = await unwritableUsageDir();
  const cap = new MuseDailyCap({ cap: 5, usageDir });
  const { runtime, dispatched } = runtimeWith(async () => response('ok'));
  await assert.rejects(new MuseSeatProvider(runtime, cap).generate(REQUEST), MuseDailyCapReachedError);
  assert.equal(dispatched(), 0);
});
