// Path segments that can never be a tenant slug. This is plain JavaScript on
// purpose: SvelteKit 3 loads the route param matchers (src/params.js) with a
// native Node import at build time, outside Vite, so this module must run
// without a TypeScript loader. src/lib/tenant.ts re-exports it.
export const RESERVED_TENANT_SEGMENTS = new Set(['admin', 'api', 'session']);
