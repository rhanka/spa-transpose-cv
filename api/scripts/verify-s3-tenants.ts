import { clearTenantConfigCache, getTenantConfigForAdmin } from '../src/services/tenant-config.js';

const slugs = process.argv.slice(2);
if (slugs.length === 0) {
  console.error('Usage: tsx scripts/verify-s3-tenants.ts <slug> [slug...]');
  process.exit(1);
}
const selectedSlugs = slugs;

clearTenantConfigCache();

for (const slug of selectedSlugs) {
  const config = await getTenantConfigForAdmin({ explicitSlug: slug });
  console.log(`${config.slug} ${config.displayName} ${config.active ? 'active' : 'inactive'} ${config.templateKey}`);
}
