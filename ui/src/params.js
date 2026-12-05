import { defineParams } from '@sveltejs/kit/params';
import { RESERVED_TENANT_SEGMENTS } from '#lib/tenant-segments.js';

// SvelteKit 3 reads every route param matcher from this single module. A
// matcher returns the param value when it matches and `undefined` otherwise.
// Kept as plain JavaScript: SvelteKit imports it natively with Node during
// `vite build`, outside Vite, and CI runs Node 22 without TypeScript stripping.
export const params = defineParams({
  /** @param {string} param */
  tenant: (param) =>
    /^[a-z0-9_][a-z0-9_-]*$/i.test(param) && !RESERVED_TENANT_SEGMENTS.has(param.toLowerCase())
      ? param
      : undefined,
});
