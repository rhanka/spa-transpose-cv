import { validateTenantTheme } from '@sentropic/design-system-themes';

/**
 * Tenant theme values are untrusted input: they come from a tenant config in
 * the storage bucket or from the brand scraper (fonts read from an arbitrary
 * website). They end up in CSS custom properties in the UI and in DOCX colour
 * tokens. This module checks every value against the design system's closed
 * per-kind grammar (`validateTenantTheme` from @sentropic/design-system-themes)
 * so a value can never break out of a CSS declaration.
 *
 * The CV theme is a flat record; the design system validates a token tree and
 * picks the grammar from the token key. Each known CV key is therefore placed
 * under a token path whose key selects the right grammar (colour, font stack,
 * length). Any other key is validated with the design system's general
 * closed grammar.
 */

const TOKEN_PATHS: Record<string, readonly string[]> = {
  primaryColor: ['cv', 'primaryColor'],
  primaryDark: ['cv', 'primaryDarkColor'],
  accentColor: ['cv', 'accentColor'],
  accentHover: ['cv', 'accentHoverColor'],
  surfaceBorder: ['cv', 'surfaceBorderColor'],
  surfaceSubtle: ['cv', 'surfaceSubtleColor'],
  fontHeading: ['cv', 'heading', 'fontFamily'],
  fontBody: ['cv', 'body', 'fontFamily'],
  borderRadius: ['cv', 'borderRadius'],
};

const EXTRA_PREFIX = ['cv', 'extra'] as const;

export interface CvThemeError {
  /** The CV theme key the error is about. */
  key: string;
  reason: string;
}

export type CvThemeValidation = { ok: true } | { ok: false; errors: CvThemeError[] };

function pathFor(key: string): readonly string[] {
  return TOKEN_PATHS[key] ?? [...EXTRA_PREFIX, key];
}

function setPath(tree: Record<string, unknown>, path: readonly string[], value: unknown): void {
  let node = tree;
  for (const segment of path.slice(0, -1)) {
    const next = node[segment];
    if (typeof next === 'object' && next !== null) {
      node = next as Record<string, unknown>;
    } else {
      const created: Record<string, unknown> = {};
      node[segment] = created;
      node = created;
    }
  }
  node[path[path.length - 1]!] = value;
}

export function validateCvTheme(theme: Record<string, string> | undefined): CvThemeValidation {
  if (!theme) return { ok: true };

  const tokens: Record<string, unknown> = {};
  const keyByTokenPath = new Map<string, string>();
  for (const [key, value] of Object.entries(theme)) {
    const path = pathFor(key);
    keyByTokenPath.set(['tokens', ...path].join('.'), key);
    setPath(tokens, path, value);
  }

  const result = validateTenantTheme({ id: 'cv-tenant', label: 'CV tenant theme', mode: 'light', tokens });
  if (result.ok) return { ok: true };

  return {
    ok: false,
    errors: result.errors.map((error) => ({
      key: keyByTokenPath.get(error.path) ?? error.path,
      reason: error.reason,
    })),
  };
}

/** True when `font` is accepted by the design system font-stack grammar. */
export function isSafeFontFamily(font: string): boolean {
  return validateCvTheme({ fontHeading: font }).ok;
}
