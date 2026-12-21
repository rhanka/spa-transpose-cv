import assert from 'node:assert/strict';
import test from 'node:test';
import { env } from '../../config/env.js';
import {
  getActiveProvider,
  listAvailableProviders,
  validateProviderConfig,
} from './registry.js';

const API_KEY_ENV_NAMES = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'MISTRAL_API_KEY',
  'GEMINI_API_KEY',
  'COHERE_API_KEY',
] as const;

/** The API-key providers must not depend on the developer shell's own keys. */
function clearApiKeys(): () => void {
  const saved = API_KEY_ENV_NAMES.map((name) => env[name]);
  for (const name of API_KEY_ENV_NAMES) env[name] = undefined;
  return () => {
    API_KEY_ENV_NAMES.forEach((name, index) => {
      env[name] = saved[index];
    });
  };
}

async function withClearedKeys(run: () => Promise<void>): Promise<void> {
  const restore = clearApiKeys();
  const provider = env.LLM_PROVIDER;
  try {
    await run();
  } finally {
    env.LLM_PROVIDER = provider;
    restore();
  }
}

test('listAvailableProviders: hides muse when the seat check says no', async () => {
  await withClearedKeys(async () => {
    const providers = await listAvailableProviders({ museAvailable: async () => false });
    assert.deepEqual(providers, []);
  });
});

test('listAvailableProviders: keeps the API-key providers and lists muse last', async () => {
  await withClearedKeys(async () => {
    env.MISTRAL_API_KEY = 'test-key';
    env.ANTHROPIC_API_KEY = 'test-key';
    env.GEMINI_API_KEY = 'test-key';
    const providers = await listAvailableProviders({ museAvailable: async () => true });
    assert.deepEqual(
      providers.map((provider) => provider.id),
      ['mistral', 'anthropic', 'gemini', 'muse'],
    );
    assert.equal(providers[0]?.modelId, 'mistral-5-nano');
    assert.equal(providers[1]?.modelId, 'claude-sonnet-5-5');
    assert.equal(providers[2]?.modelId, 'gemini-3.8-flash');
    assert.equal(providers[2]?.label, 'Gemini 3.8 Flash');
    assert.equal(providers[2]?.costPer1MInput, 1.5);
    assert.equal(providers[2]?.costPer1MOutput, 7.5);
    assert.equal(providers[2]?.co2ePer1kOutput, 8.1);
    assert.equal(providers[3]?.modelId, 'muse-ember-1.0');
    assert.equal(providers[3]?.label, 'Muse Ember 1.0');
  });
});

test('listAvailableProviders: a keyless provider stays hidden', async () => {
  await withClearedKeys(async () => {
    env.COHERE_API_KEY = 'test-key';
    const providers = await listAvailableProviders({ museAvailable: async () => false });
    assert.deepEqual(
      providers.map((provider) => provider.id),
      ['cohere'],
    );
  });
});

test('validateProviderConfig: rejects an API-key provider without its key', async () => {
  await withClearedKeys(async () => {
    env.LLM_PROVIDER = 'gemini';
    await assert.rejects(validateProviderConfig(), /no API key is configured/);
  });
});

test('validateProviderConfig: accepts an API-key provider with its key', async () => {
  await withClearedKeys(async () => {
    env.LLM_PROVIDER = 'gemini';
    env.GEMINI_API_KEY = 'test-key';
    await validateProviderConfig();
  });
});

test('validateProviderConfig: muse requires an active seat account', async () => {
  await withClearedKeys(async () => {
    env.LLM_PROVIDER = 'muse';
    await assert.rejects(
      validateProviderConfig({ museAvailable: async () => false }),
      /no active muse seat account/,
    );
    await validateProviderConfig({ museAvailable: async () => true });
  });
});

test('getActiveProvider: muse resolves to the seat provider on the mesh path', async () => {
  // Construction alone touches no keyring file: the seat runtime is built from
  // the configured directory and only reads it when a call needs an account.
  env.SENTROPIC_LLM_MESH_KEYRING_DIR = '/unused-keyring';
  env.LLM_SEAT_OWNER_SCOPE_REF = 'owner:test';
  env.LLM_SEAT_PRINCIPAL_REF = 'principal:test';
  const provider = await getActiveProvider('muse');
  assert.equal(provider.config.id, 'muse');
  assert.equal(provider.config.modelId, 'muse-ember-1.0');
});
