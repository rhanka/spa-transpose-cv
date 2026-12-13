import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveRenderer } from './orchestrator.js';

test('session override wins over the tenant renderer', () => {
  assert.equal(resolveRenderer('legacy-banded', 'generic'), 'generic');
});

test('tenant renderer applies without override', () => {
  assert.equal(resolveRenderer('legacy-banded'), 'legacy-banded');
});

test('no tenant renderer and no override means generic', () => {
  assert.equal(resolveRenderer(undefined), 'generic');
});
