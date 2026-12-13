import { Hono } from 'hono';
import { logger } from '../config/logger.js';
import { getTenantConfig, readStorageObjectBuffer, TenantConfigError } from '../services/tenant-config.js';

export const tenantRoutes = new Hono();

function handleTenantError(error: unknown, context: string) {
  if (error instanceof TenantConfigError) {
    return {
      body: {
        error: error.message,
        code: error.code,
      },
      status: error.statusCode as 400 | 404 | 500,
    };
  }

  logger.error({ err: error }, context);
  return {
    body: {
      error: 'Failed to load tenant config',
      code: 'tenant_config_load_failed',
    },
    status: 500 as const,
  };
}

tenantRoutes.get('/config', async (c) => {
  try {
    const config = await getTenantConfig({
      headerTenant: c.req.header('X-Tenant'),
    });
    return c.json(config);
  } catch (error) {
    const response = handleTenantError(error, 'Failed to load tenant config from header/default');
    return c.json(response.body, response.status);
  }
});

tenantRoutes.get('/:slug/config', async (c) => {
  try {
    const config = await getTenantConfig({
      explicitSlug: c.req.param('slug'),
      headerTenant: c.req.header('X-Tenant'),
    });
    return c.json(config);
  } catch (error) {
    const response = handleTenantError(error, 'Failed to load tenant config from route slug');
    return c.json(response.body, response.status);
  }
});

const LOGO_CONTENT_TYPES: Record<string, string> = {
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

/**
 * Content type of a tenant logo key, or null when the key is not an image
 * stored under the tenant's own prefix. The prefix check stops a tenant
 * config from pointing the public logo route at another object.
 */
export function tenantLogoContentType(slug: string, logoKey: string): string | null {
  const prefix = `tenants/${slug}/`;
  if (!logoKey.startsWith(prefix) || logoKey.includes('..')) return null;
  const extension = logoKey.slice(logoKey.lastIndexOf('.') + 1).toLowerCase();
  return LOGO_CONTENT_TYPES[extension] ?? null;
}

tenantRoutes.get('/:slug/logo', async (c) => {
  try {
    const config = await getTenantConfig({ explicitSlug: c.req.param('slug') });
    const logoKey = config.branding?.logoKey;
    const contentType = logoKey ? tenantLogoContentType(config.slug, logoKey) : null;
    if (!logoKey || !contentType) {
      return c.json({ error: 'Tenant logo not found', code: 'tenant_logo_not_found' }, 404);
    }
    const bytes = await readStorageObjectBuffer(logoKey);
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=300',
        // The app-wide CSP (script-src 'self', no inline script) also covers SVG logos.
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    const response = handleTenantError(error, 'Failed to load tenant logo');
    return c.json(response.body, response.status);
  }
});
