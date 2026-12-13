import assert from 'node:assert/strict';
import test from 'node:test';
process.env.TENANT_STORAGE_BACKEND = 'local';

const {
  DEFAULT_TENANT_SLUG,
  clearTenantConfigCache,
  getTenantConfigByTenantKey,
  TenantConfigError,
  normalizeTenantKey,
  normalizeTenantSlug,
  resolveTenantSlug,
} = await import('./tenant-config.js');

test('normalizeTenantSlug falls back to the default tenant and lowercases valid slugs', () => {
  assert.equal(normalizeTenantSlug(), DEFAULT_TENANT_SLUG);
  assert.equal(normalizeTenantSlug('   '), DEFAULT_TENANT_SLUG);
  assert.equal(normalizeTenantSlug('Client-A'), 'client-a');
  assert.equal(normalizeTenantSlug('tenant-42'), 'tenant-42');
});

test('normalizeTenantSlug rejects reserved and malformed slugs', () => {
  assert.throws(
    () => normalizeTenantSlug('api'),
    (error: unknown) =>
      error instanceof TenantConfigError &&
      error.code === 'reserved_tenant_slug' &&
      error.statusCode === 400,
  );

  assert.throws(
    () => normalizeTenantSlug('bad/slug'),
    (error: unknown) =>
      error instanceof TenantConfigError &&
      error.code === 'invalid_tenant_slug' &&
      error.statusCode === 400,
  );
});

test('resolveTenantSlug prefers explicit route slug over header and default fallback', () => {
  assert.equal(
    resolveTenantSlug({ explicitSlug: 'client-b', headerTenant: 'client-a' }),
    'client-b',
  );
  assert.equal(
    resolveTenantSlug({ headerTenant: 'client-a' }),
    'client-a',
  );
  assert.equal(
    resolveTenantSlug({}),
    DEFAULT_TENANT_SLUG,
  );
});

test('normalizeTenantKey lowercases and validates supported prefixes', () => {
  assert.equal(normalizeTenantKey('DIRECT:Client-A'), 'direct:client-a');
  assert.equal(normalizeTenantKey('ms:abc-def-uuid'), 'ms:abc-def-uuid');
  assert.equal(normalizeTenantKey('gws:Example.COM'), 'gws:example.com');

  assert.throws(
    () => normalizeTenantKey('bad:client-a'),
    (error: unknown) =>
      error instanceof TenantConfigError &&
      error.code === 'invalid_tenant_key' &&
      error.statusCode === 400,
  );
});

test('getTenantConfigByTenantKey resolves the seeded direct tenant', async () => {
  clearTenantConfigCache();
  const config = await getTenantConfigByTenantKey('direct:client-a');

  assert.equal(config.slug, 'client-a');
  assert.equal(config.tenantKey, 'direct:client-a');
});

test('tenant branding carries the upload page title and copy from config', async () => {
  clearTenantConfigCache();
  const config = await getTenantConfigByTenantKey('direct:client-a');

  assert.equal(config.branding?.heroTitle, 'Convertissez vos CV au format Client A');
  assert.equal(config.branding?.heroCopy, 'Texte d’accueil propre au client fictif Client A.');
});
