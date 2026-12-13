import { z } from 'zod';

const envBoolean = z.union([z.boolean(), z.string()]).transform((value) => {
  if (typeof value === 'boolean') {
    return value;
  }

  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) {
    return true;
  }
  if (['0', 'false', 'no', 'off', ''].includes(normalized)) {
    return false;
  }
  throw new Error(`Invalid boolean value "${value}"`);
});

/** Exported for tests: the schema is the single source of the defaults. */
export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  API_PORT: z.coerce.number().default(8686),
  LLM_PROVIDER: z.enum(['anthropic', 'openai', 'mistral', 'gemini', 'cohere', 'muse']).default('mistral'),
  /** Route every LLM call through @sentropic/llm-mesh (default). Set to false
   * only to roll back the API-key providers to their direct SDK path; `muse`
   * has no direct SDK path and stays unavailable while the mesh is off. */
  LLM_MESH: envBoolean.default(true),
  ANTHROPIC_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  MISTRAL_API_KEY: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  COHERE_API_KEY: z.string().optional(),
  /** Seat-backed provider (muse) keyring: directory holding the encrypted seat
   * account records and their `.key` master key. Unset hides muse. */
  SENTROPIC_LLM_MESH_KEYRING_DIR: z.string().optional(),
  /** Optional 32-byte keyring master key (secret; 64 hex or 43-44 base64
   * chars). Unset: the keyring uses the `.key` file of its directory. */
  SENTROPIC_LLM_MESH_KEYRING_KEY: z.string().optional(),
  /** Seat routing subject: the owner scope the enrolled seat accounts belong
   * to. Unset hides muse. */
  LLM_SEAT_OWNER_SCOPE_REF: z.string().optional(),
  /** Seat routing subject: the principal acting for that owner scope. */
  LLM_SEAT_PRINCIPAL_REF: z.string().optional(),
  /** Muse calls allowed per UTC day (each upstream dispatch, retries
   * included). 0 hides muse. The seat shares its quota with other consumers. */
  LLM_MUSE_DAILY_CALL_CAP: z.coerce.number().int().min(0).default(40),
  /** Directory persisting the daily muse counter across restarts (0700, file
   * 0600). Unset: in-memory counter, reset on restart. Never the keyring dir. */
  LLM_MUSE_USAGE_DIR: z.string().optional(),
  CORS_ALLOWED_ORIGINS: z.string().default('http://localhost:5173,http://127.0.0.1:5173'),
  SESSION_MAX_AGE_HOURS: z.coerce.number().default(48),
  MAX_CONCURRENT_AGENTS: z.coerce.number().default(10),
  MAX_UPLOAD_SIZE_MB: z.coerce.number().default(50),
  DATA_DIR: z.string().default('/data'),
  TENANT_STORAGE_BACKEND: z.enum(['local', 's3']).default('local'),
  TENANT_S3_BUCKET: z.string().optional(),
  TENANT_S3_REGION: z.string().default('fr-par'),
  TENANT_S3_ENDPOINT: z.string().url().default('https://s3.fr-par.scw.cloud'),
  TENANT_S3_ACCESS_KEY: z.string().optional(),
  TENANT_S3_SECRET_KEY: z.string().optional(),
  TENANT_S3_PREFIX: z.string().default(''),
  ADMIN_PASSWORD_HASH: z.string().optional(),
  ADMIN_PASSWORD_SALT: z.string().optional(),
  ADMIN_SEED_SECRET: z.string().optional(),
  /** Legacy tenant hosts redirected to the canonical route, as "host=slug,host2=slug2". */
  LEGACY_TENANT_HOSTS: z.string().default(''),
  ADMIN_AUTH_EMAILS: z.string().optional(),
  ADMIN_TOKEN_TTL_MINUTES: z.coerce.number().default(720),
  ADMIN_OTP_TTL_MINUTES: z.coerce.number().default(15),
  WEBAUTHN_RP_ID: z.string().optional(),
  WEBAUTHN_RP_NAME: z.string().default("CV Transpose Backoffice"),
  WEBAUTHN_ORIGIN: z.string().default("http://localhost:5175,http://127.0.0.1:5175,http://localhost:5173,http://127.0.0.1:5173"),
  WEBAUTHN_TIMEOUT_REGISTRATION_MS: z.coerce.number().default(60_000),
  WEBAUTHN_TIMEOUT_AUTHENTICATION_MS: z.coerce.number().default(300_000),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().default(1025),
  SMTP_SECURE: envBoolean.default(false),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().optional(),
});

export const env = envSchema.parse(process.env);
export type Env = z.infer<typeof envSchema>;
