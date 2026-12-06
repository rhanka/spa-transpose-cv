import { EnvKeyring, type KeyringAdapter } from '@sentropic/llm-mesh/node';
import type { ProviderId } from './types.js';

/**
 * API-key providers only. `muse` is deliberately absent: it is seat-backed and
 * its credentials live in the encrypted seat keyring (see `provider-muse.ts`),
 * never in a `*_API_KEY` env var.
 */
export const PROVIDER_SECRET_KEYS: Partial<Record<ProviderId, string>> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  mistral: 'MISTRAL_API_KEY',
  gemini: 'GEMINI_API_KEY',
  cohere: 'COHERE_API_KEY',
};

/**
 * Keyring used to resolve the direct-token the mesh hands to the API-key
 * adapters. The secret *is* the provider's own env var, so the keyring only
 * names it: `EnvKeyring('')` reads the process env with no prefix. Seat
 * accounts are never read through this keyring.
 */
export function createMeshKeyring(): KeyringAdapter {
  return new EnvKeyring('');
}
