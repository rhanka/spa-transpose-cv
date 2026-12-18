import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isSafeFontFamily, validateCvTheme } from './tenant-theme-validation.js';
import { brandThemeSchema } from './brand-scraper-agent.js';

const validTheme = {
  primaryColor: '#1B4F98',
  primaryDark: '#13386C',
  accentColor: '#11C4D4',
  accentHover: '#2BBDEE',
  surfaceBorder: '#D8E8F6',
  surfaceSubtle: '#F2F8FD',
  fontHeading: 'Poppins',
  fontBody: 'Inter',
  borderRadius: '16px',
};

test('accepts a well-formed CV theme', () => {
  assert.deepEqual(validateCvTheme(validTheme), { ok: true });
  assert.deepEqual(validateCvTheme(undefined), { ok: true });
});

test('every seed tenant theme in the repo passes the design system grammar', async () => {
  const root = new URL('../../templates/tenants/', import.meta.url).pathname;
  for (const slug of await readdir(root)) {
    let config: { theme?: Record<string, string> };
    try {
      config = JSON.parse(await readFile(join(root, slug, 'config.json'), 'utf8'));
    } catch {
      continue;
    }
    assert.deepEqual(validateCvTheme(config.theme), { ok: true }, `seed tenant ${slug}`);
  }
});

test('rejects a CSS declaration breakout and names the CV key', () => {
  const result = validateCvTheme({
    ...validTheme,
    primaryColor: '#1B4F98; } body { display: none',
    fontHeading: 'Poppins"; } * { color: red',
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.errors.map((error) => error.key).sort(), ['fontHeading', 'primaryColor']);
});

test('applies the grammar of each key kind', () => {
  const result = validateCvTheme({ ...validTheme, primaryDark: 'Poppins', borderRadius: 'url(x)' });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.deepEqual(result.errors.map((error) => error.key).sort(), ['borderRadius', 'primaryDark']);
});

test('validates unknown keys with the general closed grammar', () => {
  assert.equal(validateCvTheme({ ...validTheme, extraToken: '</style><script>' }).ok, false);
});

test('isSafeFontFamily keeps plain families and drops injected ones', () => {
  assert.equal(isSafeFontFamily('Open Sans'), true);
  assert.equal(isSafeFontFamily('Inter'), true);
  assert.equal(isSafeFontFamily('x;}body{background:url(//evil)'), false);
});

test('brandThemeSchema refuses a theme the design system grammar rejects', () => {
  assert.equal(brandThemeSchema.safeParse(validTheme).success, true);
  assert.equal(brandThemeSchema.safeParse({ ...validTheme, borderRadius: '0px; color: red' }).success, false);
});
