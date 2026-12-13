import assert from 'node:assert/strict';
import test from 'node:test';

// Legacy hosts come from the environment; set before the app module loads.
process.env.LEGACY_TENANT_HOSTS = 'legacy-cv.example.test=client-a';
const { app, parseLegacyTenantHosts } = await import('./app.js');

test('parses legacy tenant hosts and skips malformed pairs', () => {
  const hosts = parseLegacyTenantHosts('A.example.test=client-a, bad, =x, b.example.test=client-b');
  assert.deepEqual([...hosts], [['a.example.test', 'client-a'], ['b.example.test', 'client-b']]);
  assert.equal(parseLegacyTenantHosts('').size, 0);
});

test('redirects a legacy tenant host to the canonical tenant route', async () => {
  const response = await app.request('https://legacy-cv.example.test/uploads?batch=1');

  assert.equal(response.status, 301);
  assert.equal(
    response.headers.get('location'),
    'https://cv.sent-tech.ca/client-a/uploads?batch=1',
  );
});

test('redirects a legacy tenant root without duplicating the tenant slug', async () => {
  const response = await app.request('https://legacy-cv.example.test/client-a/?from=legacy');

  assert.equal(response.status, 301);
  assert.equal(
    response.headers.get('location'),
    'https://cv.sent-tech.ca/client-a/?from=legacy',
  );
});

test('serves an API index at /api', async () => {
  const response = await app.request('https://cv-api.sent-tech.ca/api');

  assert.equal(response.status, 200);
  const body = await response.json() as { name: string; routes: string[] };
  assert.equal(body.name, 'spa-transpose-cv-api');
  assert.ok(body.routes.includes('/api/health'));
});
