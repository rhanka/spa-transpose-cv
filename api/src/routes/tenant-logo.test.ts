import assert from 'node:assert/strict';
import test from 'node:test';
import { tenantLogoContentType } from './tenants.js';

test('logo under the tenant prefix gets its image type', () => {
  assert.equal(tenantLogoContentType('client-a', 'tenants/client-a/logo.svg'), 'image/svg+xml');
  assert.equal(tenantLogoContentType('client-a', 'tenants/client-a/logo.PNG'), 'image/png');
});

test('logo outside the tenant prefix is refused', () => {
  assert.equal(tenantLogoContentType('client-a', 'tenants/other/logo.svg'), null);
  assert.equal(tenantLogoContentType('client-a', 'registry.json'), null);
  assert.equal(tenantLogoContentType('client-a', 'tenants/client-a/../other/logo.svg'), null);
});

test('non-image keys are refused', () => {
  assert.equal(tenantLogoContentType('client-a', 'tenants/client-a/config.json'), null);
  assert.equal(tenantLogoContentType('client-a', 'tenants/client-a/template.docx'), null);
});
