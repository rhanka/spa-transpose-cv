import assert from 'node:assert/strict';
import { pbkdf2Sync } from 'node:crypto';
import test from 'node:test';

process.env.TENANT_STORAGE_BACKEND = 'local';
process.env.ADMIN_PASSWORD_SALT = 'admin-publication-test-salt';
process.env.ADMIN_SEED_SECRET = 'admin-publication-test-secret';
process.env.ADMIN_PASSWORD_HASH = pbkdf2Sync(
  'admin-pass',
  process.env.ADMIN_PASSWORD_SALT,
  210_000,
  32,
  'sha256',
).toString('hex');

const { app } = await import('../app.js');
const { createRootAdminSession } = await import('../services/admin-auth.js');

function rootAdminHeaders(): HeadersInit {
  const { token } = createRootAdminSession('admin-pass');
  return { Authorization: `Bearer ${token}` };
}

test('serves marketplace publication status for a tenant to root admin', async () => {
  const response = await app.request(
    'https://cv-api.sent-tech.ca/api/admin/tenants/client-a/publication',
    { headers: rootAdminHeaders() },
  );

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.slug, 'client-a');
  assert.equal(body.displayName, 'Client A');
  assert.equal(body.status, 'published');
  assert.equal(body.active, true);
  assert.equal(body.tenantKey, 'direct:client-a');
  assert.deepEqual(body.assets, {
    manifestUrl: 'https://cv-api.sent-tech.ca/api/v1/tenants/direct%3Aclient-a/manifest',
    baseDocxUrl: 'https://cv-api.sent-tech.ca/api/v1/tenants/direct%3Aclient-a/base.docx',
    brandUrl: 'https://cv-api.sent-tech.ca/api/v1/tenants/direct%3Aclient-a/brand',
    authTenantClaim: 'tk',
  });
});

test('lists marketplace publication statuses for root admin', async () => {
  const response = await app.request(
    'https://cv-api.sent-tech.ca/api/admin/tenants/publications',
    { headers: rootAdminHeaders() },
  );

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.tenants.length >= 3, true);

  const slugs = body.tenants.map((tenant: { slug: string }) => tenant.slug);
  assert.deepEqual(slugs.slice(0, 3), ['_default', 'client-a', 'draft']);

  const draft = body.tenants.find((tenant: { slug: string }) => tenant.slug === 'draft');
  assert.deepEqual(draft, {
    slug: 'draft',
    displayName: 'Draft Tenant',
    status: 'draft',
    active: false,
    tenantKey: 'direct:draft',
    assets: {
      manifestUrl: 'https://cv-api.sent-tech.ca/api/v1/tenants/direct%3Adraft/manifest',
      baseDocxUrl: 'https://cv-api.sent-tech.ca/api/v1/tenants/direct%3Adraft/base.docx',
      brandUrl: 'https://cv-api.sent-tech.ca/api/v1/tenants/direct%3Adraft/brand',
      authTenantClaim: 'tk',
    },
  });
});

test('serves draft marketplace publication status for inactive tenant to root admin', async () => {
  const response = await app.request(
    'https://cv-api.sent-tech.ca/api/admin/tenants/draft/publication',
    { headers: rootAdminHeaders() },
  );

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.slug, 'draft');
  assert.equal(body.displayName, 'Draft Tenant');
  assert.equal(body.status, 'draft');
  assert.equal(body.active, false);
  assert.equal(body.tenantKey, 'direct:draft');
  assert.deepEqual(body.assets, {
    manifestUrl: 'https://cv-api.sent-tech.ca/api/v1/tenants/direct%3Adraft/manifest',
    baseDocxUrl: 'https://cv-api.sent-tech.ca/api/v1/tenants/direct%3Adraft/base.docx',
    brandUrl: 'https://cv-api.sent-tech.ca/api/v1/tenants/direct%3Adraft/brand',
    authTenantClaim: 'tk',
  });
});

test('serves marketplace publication status by tenant key to root admin', async () => {
  const tenantKey = 'direct:draft';
  const response = await app.request(
    `https://cv-api.sent-tech.ca/api/admin/tenant-publications/${encodeURIComponent(tenantKey)}`,
    { headers: rootAdminHeaders() },
  );

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.slug, 'draft');
  assert.equal(body.status, 'draft');
  assert.equal(body.active, false);
  assert.equal(body.tenantKey, tenantKey);
  assert.deepEqual(body.assets, {
    manifestUrl: 'https://cv-api.sent-tech.ca/api/v1/tenants/direct%3Adraft/manifest',
    baseDocxUrl: 'https://cv-api.sent-tech.ca/api/v1/tenants/direct%3Adraft/base.docx',
    brandUrl: 'https://cv-api.sent-tech.ca/api/v1/tenants/direct%3Adraft/brand',
    authTenantClaim: 'tk',
  });
});

test('returns 404 when root admin requests publication status for an unknown tenant', async () => {
  const response = await app.request(
    'https://cv-api.sent-tech.ca/api/admin/tenants/missing/publication',
    { headers: rootAdminHeaders() },
  );

  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    error: 'Tenant "missing" not found',
    code: 'tenant_not_found',
  });
});

test('returns 400 when root admin requests publication status for an invalid tenant key', async () => {
  const response = await app.request(
    'https://cv-api.sent-tech.ca/api/admin/tenant-publications/bad%3Aclient-a',
    { headers: rootAdminHeaders() },
  );

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    error: 'Invalid tenant key "bad:client-a"',
    code: 'invalid_tenant_key',
  });
});

test('rejects marketplace publication status without root admin token', async () => {
  const response = await app.request(
    'https://cv-api.sent-tech.ca/api/admin/tenants/client-a/publication',
  );

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), {
    error: 'Missing admin bearer token',
    code: 'missing_admin_token',
  });
});

test('rejects marketplace publication by tenant key without root admin token', async () => {
  const response = await app.request(
    'https://cv-api.sent-tech.ca/api/admin/tenant-publications/direct%3Aclient-a',
  );

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), {
    error: 'Missing admin bearer token',
    code: 'missing_admin_token',
  });
});

test('rejects marketplace publication list without root admin token', async () => {
  const response = await app.request(
    'https://cv-api.sent-tech.ca/api/admin/tenants/publications',
  );

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), {
    error: 'Missing admin bearer token',
    code: 'missing_admin_token',
  });
});


test('serves marketplace manifest asset by tenant key to root admin', async () => {
  const response = await app.request(
    'https://cv-api.sent-tech.ca/api/admin/tenant-publication-assets/direct%3Aclient-a/manifest',
    { headers: rootAdminHeaders() },
  );

  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /application\/json/);
  const manifest = await response.json();
  assert.equal(manifest.tenantKey, 'direct:client-a');
});

test('serves marketplace base docx asset by tenant key to root admin', async () => {
  const response = await app.request(
    'https://cv-api.sent-tech.ca/api/admin/tenant-publication-assets/direct%3Aclient-a/base.docx',
    { headers: rootAdminHeaders() },
  );

  assert.equal(response.status, 200);
  assert.equal(
    response.headers.get('content-type'),
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  );
  const buffer = Buffer.from(await response.arrayBuffer());
  assert.equal(buffer.subarray(0, 4).toString('hex'), '504b0304');
});

test('rejects marketplace asset without root admin token', async () => {
  const response = await app.request(
    'https://cv-api.sent-tech.ca/api/admin/tenant-publication-assets/direct%3Aclient-a/manifest',
  );

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), {
    error: 'Missing admin bearer token',
    code: 'missing_admin_token',
  });
});
