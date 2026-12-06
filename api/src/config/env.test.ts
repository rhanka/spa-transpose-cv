import assert from 'node:assert/strict';
import test from 'node:test';
import { envSchema } from './env.js';

test('LLM_MESH defaults to true: the mesh is the routing path for every provider', () => {
  assert.equal(envSchema.parse({}).LLM_MESH, true);
});

test('LLM_MESH can still be turned off for a rollback', () => {
  assert.equal(envSchema.parse({ LLM_MESH: 'false' }).LLM_MESH, false);
  assert.equal(envSchema.parse({ LLM_MESH: '0' }).LLM_MESH, false);
});

test('LLM_PROVIDER accepts muse and keeps mistral as the default', () => {
  assert.equal(envSchema.parse({ LLM_PROVIDER: 'muse' }).LLM_PROVIDER, 'muse');
  assert.equal(envSchema.parse({}).LLM_PROVIDER, 'mistral');
});

test('seat env vars are optional (muse stays hidden until an operator sets them)', () => {
  const parsed = envSchema.parse({});
  assert.equal(parsed.SENTROPIC_LLM_MESH_KEYRING_DIR, undefined);
  assert.equal(parsed.SENTROPIC_LLM_MESH_KEYRING_KEY, undefined);
  assert.equal(parsed.LLM_SEAT_OWNER_SCOPE_REF, undefined);
  assert.equal(parsed.LLM_SEAT_PRINCIPAL_REF, undefined);
});
