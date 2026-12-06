import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

// The app reads its configuration at import time, so the session store and the
// keyed provider are declared before the dynamic imports below. The data
// directory stays inside the worktree and is removed in the teardown.
const API_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const dataDir = await mkdtemp(join(API_ROOT, '.tmp-test-sessions-'));

process.env.DATA_DIR = dataDir;
process.env.MISTRAL_API_KEY = 'fake-key-for-route-test';

const { app } = await import('../app.js');
const { createSession, getMeta } = await import('../services/session-manager.js');

after(async () => {
  await rm(dataDir, { recursive: true, force: true });
  delete process.env.MISTRAL_API_KEY;
});

async function markReady(provider: string) {
  const meta = await createSession('session-password', '_default');
  const response = await app.request(`http://localhost/api/sessions/${meta.id}/ready`, {
    method: 'POST',
    headers: { 'X-Session-Password': 'session-password', 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'transpose this', provider }),
  });
  return { meta, response };
}

test('POST /api/sessions/:id/ready rejects a provider that is not available', async () => {
  // muse has no API key and no active seat in this environment: it is hidden.
  const { meta, response } = await markReady('muse');

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'Provider not available' });
  const stored = await getMeta(meta.id);
  assert.equal(stored?.provider, undefined);
  assert.equal(stored?.status, 'created');
});

test('POST /api/sessions/:id/ready rejects an unknown provider id', async () => {
  const { response } = await markReady('not-a-provider');

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'Provider not available' });
});

test('POST /api/sessions/:id/ready still accepts an available keyed provider', async () => {
  const { meta, response } = await markReady('mistral');

  assert.equal(response.status, 200);
  const stored = await getMeta(meta.id);
  assert.equal(stored?.provider, 'mistral');
  assert.equal(stored?.status, 'ready');
});

test('POST /api/sessions/:id/ready keeps provider optional', async () => {
  const meta = await createSession('session-password', '_default');
  const response = await app.request(`http://localhost/api/sessions/${meta.id}/ready`, {
    method: 'POST',
    headers: { 'X-Session-Password': 'session-password', 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'no provider' }),
  });

  assert.equal(response.status, 200);
  const stored = await getMeta(meta.id);
  assert.equal(stored?.provider, undefined);
  assert.equal(stored?.status, 'ready');
});
