import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { env } from '../src/config/env.js';

const args = process.argv.slice(2);
// The repo registry is a dev seed: upload it only when asked, never by default.
const withRegistry = args.includes('--registry');
const selectedSlugs = args.filter((arg) => arg !== '--registry');
if (selectedSlugs.length === 0) {
  console.error('Usage: tsx scripts/migrate-tenants-to-s3.ts [--registry] <slug> [slug...]');
  process.exit(1);
}

if (!env.TENANT_S3_BUCKET || !env.TENANT_S3_ACCESS_KEY || !env.TENANT_S3_SECRET_KEY) {
  throw new Error('TENANT_S3_BUCKET, TENANT_S3_ACCESS_KEY and TENANT_S3_SECRET_KEY are required');
}

const client = new S3Client({
  region: env.TENANT_S3_REGION,
  endpoint: env.TENANT_S3_ENDPOINT,
  forcePathStyle: true,
  credentials: {
    accessKeyId: env.TENANT_S3_ACCESS_KEY,
    secretAccessKey: env.TENANT_S3_SECRET_KEY,
  },
});

function objectKey(relativeKey: string): string {
  const prefix = env.TENANT_S3_PREFIX.trim().replace(/^\/+|\/+$/g, '');
  return prefix ? `${prefix}/${relativeKey}` : relativeKey;
}

function contentTypeFor(filePath: string): string {
  if (filePath.endsWith('.json')) {
    return 'application/json; charset=utf-8';
  }
  if (filePath.endsWith('.css')) {
    return 'text/css; charset=utf-8';
  }
  if (filePath.endsWith('.docx')) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  return 'application/octet-stream';
}

const templatesRoot = resolve('templates');
const uploads = new Set<string>(withRegistry ? ['registry.json'] : []);

for (const slug of selectedSlugs) {
  const configPath = `tenants/${slug}/config.json`;
  const config = JSON.parse(await readFile(join(templatesRoot, configPath), 'utf8')) as {
    templateKey?: string;
    themeKey?: string;
  };
  uploads.add(configPath);
  if (config.templateKey) uploads.add(config.templateKey);
  if (config.themeKey) uploads.add(config.themeKey);
}

for (const relativePath of uploads) {
  const absolutePath = join(templatesRoot, relativePath);
  const body = await readFile(absolutePath);

  await client.send(new PutObjectCommand({
    Bucket: env.TENANT_S3_BUCKET,
    Key: objectKey(relativePath),
    Body: body,
    ContentType: contentTypeFor(relativePath),
  }));

  console.log(`${relativePath} -> s3://${env.TENANT_S3_BUCKET}/${objectKey(relativePath)}`);
}
