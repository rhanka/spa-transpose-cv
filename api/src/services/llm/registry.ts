import { env, type Env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { isMuseSeatAvailable } from './provider-muse.js';
import type { LlmProvider, LlmProviderConfig, ProviderId } from './types.js';

type ProviderFactory = () => Promise<LlmProvider>;

const factories = new Map<ProviderId, ProviderFactory>();
const instances = new Map<ProviderId, LlmProvider>();

export function registerProvider(id: ProviderId, factory: ProviderFactory): void {
  factories.set(id, factory);
}

async function resolve(id: ProviderId): Promise<LlmProvider> {
  const cached = instances.get(id);
  if (cached) return cached;

  const factory = factories.get(id);
  if (!factory) throw new Error(`Unknown LLM provider: ${id}`);

  // Muse has no direct SDK path: `MuseSeatProvider` already routes through the
  // mesh (route planner + MuseRuntimeClient), so it must not be wrapped a
  // second time. Turning the mesh off cannot serve muse at all.
  if (id === 'muse' && !env.LLM_MESH) {
    throw new Error('LLM_PROVIDER is set to "muse" but LLM_MESH is false: muse runs on a seat through @sentropic/llm-mesh');
  }

  let instance = await factory();
  if (id === 'muse') {
    logger.info({ provider: id }, 'LLM provider routed through @sentropic/llm-mesh (muse seat)');
  } else if (env.LLM_MESH) {
    const { MeshLlmProvider } = await import('./mesh-adapter.js');
    instance = new MeshLlmProvider(instance);
    logger.info({ provider: id }, 'LLM provider wrapped through @sentropic/llm-mesh facade');
  }
  instances.set(id, instance);
  return instance;
}

/** Return a provider by id, or the default one from LLM_PROVIDER env var */
export async function getActiveProvider(providerId?: string): Promise<LlmProvider> {
  const id = (providerId && isValidProviderId(providerId)) ? providerId : env.LLM_PROVIDER as ProviderId;
  return resolve(id);
}

/** Return config of a provider (for FinOps) */
export async function getProviderConfig(providerId?: string): Promise<LlmProviderConfig> {
  const provider = await getActiveProvider(providerId);
  return provider.config;
}

function isValidProviderId(id: string): id is ProviderId {
  return ['anthropic', 'openai', 'mistral', 'gemini', 'cohere', 'muse'].includes(id);
}

/** List providers that are usable right now, in display order (muse last) */
const PROVIDER_ORDER: ProviderId[] = ['mistral', 'openai', 'anthropic', 'cohere', 'gemini', 'muse'];

/** API-key providers only; `muse` is seat-backed (see `provider-muse.ts`). */
const API_KEY_ENV_BY_PROVIDER: Partial<Record<ProviderId, keyof Env>> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  mistral: 'MISTRAL_API_KEY',
  gemini: 'GEMINI_API_KEY',
  cohere: 'COHERE_API_KEY',
};

function hasApiKey(id: ProviderId): boolean {
  const name = API_KEY_ENV_BY_PROVIDER[id];
  return Boolean(name && env[name]);
}

export interface ProviderAvailabilityOverrides {
  /** Test seam for the async seat availability check. */
  museAvailable?: () => Promise<boolean>;
}

/**
 * Providers that can serve now: an API key for the env-key providers, an active
 * seat account for muse. Async because the seat check reads the keyring.
 */
export async function listAvailableProviders(
  overrides: ProviderAvailabilityOverrides = {},
): Promise<LlmProviderConfig[]> {
  const available = new Set<ProviderId>(PROVIDER_ORDER.filter(hasApiKey));
  if (await (overrides.museAvailable ?? isMuseSeatAvailable)()) available.add('muse');
  return PROVIDER_ORDER.filter((id) => available.has(id)).map((id) => PROVIDER_META[id]);
}

/** Static metadata — avoids instantiating providers just to list them */
// FinOps: costs re-sourced on 2026-12-19 (Anthropic from its official pricing
// page; the others from third-party price trackers, unverified against the
// vendor page; Mistral 5 Nano is a preview and its price can change).
// Gemini 3.8 Flash is already billed at its standard paid rate (USD 1.50/7.50
// per 1M input/output tokens, per third-party trackers, unverified against
// Google's pricing page); an introductory USD 0.75/3.75 rate ends 2026-12-31.
// After 2026-12-31: verify the standard rate on Google's page and drop this note.
// CO2 overlays are still carried over from the previous model generation and
// remain stale — TODO(finops): re-source CO2 per model (see CO2_METHODOLOGY.md).
const PROVIDER_META: Record<ProviderId, LlmProviderConfig> = {
  anthropic: { id: 'anthropic', modelId: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', costPer1MInput: 2, costPer1MOutput: 10, co2ePer1kOutput: 8.75 },
  openai: { id: 'openai', modelId: 'gpt-6-luna', label: 'GPT-6 Luna', costPer1MInput: 0.10, costPer1MOutput: 0.50, co2ePer1kOutput: 1.44 },
  mistral: { id: 'mistral', modelId: 'mistral-5-nano', label: 'Mistral 5 Nano', costPer1MInput: 0.105, costPer1MOutput: 0.30, co2ePer1kOutput: 0.51 },
  gemini: { id: 'gemini', modelId: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', costPer1MInput: 1.50, costPer1MOutput: 7.50, co2ePer1kOutput: 8.10 },
  cohere: { id: 'cohere', modelId: 'command-a-reasoning-08-2025', label: 'Command A Reasoning', costPer1MInput: 2.5, costPer1MOutput: 10, co2ePer1kOutput: 20.0 },
  muse: { id: 'muse', modelId: 'muse-ember-1.0', label: 'Muse Ember 1.0', costPer1MInput: 0.10, costPer1MOutput: 0.50, co2ePer1kOutput: 8.10 },
};

// --- Auto-register providers (lazy imports) ---

registerProvider('anthropic', async () => {
  const { AnthropicProvider } = await import('./provider-anthropic.js');
  return new AnthropicProvider();
});

registerProvider('openai', async () => {
  const { OpenAIProvider } = await import('./provider-openai.js');
  return new OpenAIProvider();
});

registerProvider('mistral', async () => {
  const { MistralProvider } = await import('./provider-mistral.js');
  return new MistralProvider();
});

registerProvider('gemini', async () => {
  const { GeminiProvider } = await import('./provider-gemini.js');
  return new GeminiProvider();
});

registerProvider('cohere', async () => {
  const { CohereProvider } = await import('./provider-cohere.js');
  return new CohereProvider();
});

registerProvider('muse', async () => {
  const { MuseSeatProvider } = await import('./provider-muse.js');
  return new MuseSeatProvider();
});

/** Validate at startup that the selected provider can serve */
export async function validateProviderConfig(
  overrides: ProviderAvailabilityOverrides = {},
): Promise<void> {
  const id = env.LLM_PROVIDER as ProviderId;
  if (id === 'muse') {
    if (!(await (overrides.museAvailable ?? isMuseSeatAvailable)())) {
      throw new Error(
        'LLM_PROVIDER is set to "muse" but no active muse seat account is available. ' +
          'Set SENTROPIC_LLM_MESH_KEYRING_DIR, LLM_SEAT_OWNER_SCOPE_REF and LLM_SEAT_PRINCIPAL_REF ' +
          'to an imported seat account.',
      );
    }
  } else if (!hasApiKey(id)) {
    throw new Error(`LLM_PROVIDER is set to "${id}" but no API key is configured. Set the corresponding env var.`);
  }
  logger.info({ provider: id, model: PROVIDER_META[id].modelId }, 'LLM provider configured');
}
