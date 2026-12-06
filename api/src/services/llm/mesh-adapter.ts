/**
 * Mesh-facade adapter: exposes a local `LlmProvider` (api/src/services/llm/
 * types.ts) whose calls are routed through `@sentropic/llm-mesh`'s
 * `createLlmMesh` runtime, while the underlying provider SDK work is still
 * performed by the existing local provider (injected as a mesh client via
 * `mesh-client-bridge.ts`).
 *
 * Why: the mesh is the single routing path for every provider (LLM_MESH
 * defaults to true) without removing any provider SDK. `MeshLlmProvider`
 * serves the API-key providers; the seat-backed `muse` provider has its own
 * mesh path in `provider-muse.ts` because its auth is an account transport,
 * not a static token.
 *
 * Adoption constraints honored (see docs/superpowers/specs/2026-05-16-
 * sentropic-integration-request.md and Sentropic response 2026-05-18):
 * - injected provider clients only; no SDK removed
 * - reasoning numeric budget kept local (providerOptions.reasoningBudget)
 * - cost / CO2 overlay kept on local config
 * - `done.usage` treated as optional (fallback to 0/0)
 * - no cross-provider JSON-schema normalization assumed
 */

import {
  AnthropicAdapter,
  CohereAdapter,
  createLlmMesh,
  createProviderRegistry,
  GeminiAdapter,
  MistralAdapter,
  MuseAdapter,
  OpenAIAdapter,
  type GenerateRequest,
  type GenerateResponse,
  type LlmMesh,
  type ProviderAdapterClient,
} from '@sentropic/llm-mesh';
import type { KeyringAdapter } from '@sentropic/llm-mesh/node';
import { LocalProviderClient } from './mesh-client-bridge.js';
import { createMeshKeyring, PROVIDER_SECRET_KEYS } from './mesh-keyring.js';
import type {
  ProviderId,
  LlmProvider,
  LlmProviderConfig,
  LlmRequest,
  LlmResponse,
  LlmStreamCallbacks,
} from './types.js';

const DEFAULT_MAX_TOKENS = 16_000;

type AdapterCtor =
  | typeof AnthropicAdapter
  | typeof OpenAIAdapter
  | typeof MistralAdapter
  | typeof GeminiAdapter
  | typeof CohereAdapter
  | typeof MuseAdapter;

/** One mesh adapter per cv provider id, `muse` included. */
export const ADAPTER_BY_PROVIDER: Record<ProviderId, AdapterCtor> = {
  anthropic: AnthropicAdapter,
  openai: OpenAIAdapter,
  mistral: MistralAdapter,
  gemini: GeminiAdapter,
  cohere: CohereAdapter,
  muse: MuseAdapter,
};

/**
 * Build the mesh adapter for a provider with an explicit wire client. API-key
 * providers pass `LocalProviderClient` (their own SDK); muse passes
 * `MuseRuntimeClient` (its seat transport). The mapping above is the single
 * place that decides which adapter class serves a cv provider id.
 */
export function createProviderAdapter(
  providerId: ProviderId,
  client: ProviderAdapterClient,
): InstanceType<AdapterCtor> {
  const AdapterCtor = ADAPTER_BY_PROVIDER[providerId];
  return new AdapterCtor({ client });
}

export function toMeshRequest(
  req: LlmRequest,
  providerId: ProviderId,
  modelId: string,
): GenerateRequest {
  const mesh: GenerateRequest = {
    providerId,
    modelId,
    messages: [
      { role: 'system', content: req.system },
      { role: 'user', content: req.userMessage },
    ],
    maxOutputTokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
  };
  if (req.enableReasoning) {
    mesh.reasoning = { effort: 'low' };
  }
  if (req.responseFormat === 'json') {
    mesh.responseFormat = { type: 'json-object' };
  }
  if (typeof req.reasoningBudget === 'number') {
    mesh.providerOptions = { reasoningBudget: req.reasoningBudget };
  }
  return mesh;
}

export function fromMeshResponse(response: GenerateResponse): LlmResponse {
  return {
    text: response.text,
    usage: {
      input_tokens: response.usage?.inputTokens ?? 0,
      output_tokens: response.usage?.outputTokens ?? 0,
    },
  };
}

export class MeshLlmProvider implements LlmProvider {
  readonly config: LlmProviderConfig;
  private readonly mesh: LlmMesh;
  private readonly providerId: ProviderId;
  private readonly modelId: string;

  constructor(
    private readonly local: LlmProvider,
    keyring: KeyringAdapter = createMeshKeyring(),
  ) {
    this.config = local.config;
    this.providerId = local.config.id;
    this.modelId = local.config.modelId;
    const secretKey = PROVIDER_SECRET_KEYS[this.providerId];
    if (!secretKey) {
      throw new Error(
        `Provider ${this.providerId} has no API-key secret: seat-backed providers run on their own mesh path`,
      );
    }
    const registry = createProviderRegistry([
      createProviderAdapter(this.providerId, new LocalProviderClient(local)),
    ]);
    // Resolve real credentials for mesh validation. The injected local SDK
    // still uses its own environment-configured key.
    this.mesh = createLlmMesh({
      registry,
      authResolver: async () => {
        const token = await keyring.getSecret(secretKey);
        if (!token?.trim()) {
          throw new Error(`Missing keyring secret: ${secretKey}`);
        }
        return {
          material: { type: 'direct-token', token },
          descriptor: { sourceType: 'direct-token' },
        };
      },
    });
  }

  async generate(req: LlmRequest): Promise<LlmResponse> {
    const meshReq = toMeshRequest(req, this.providerId, this.modelId);
    const meshResp = await this.mesh.generate(meshReq);
    return fromMeshResponse(meshResp);
  }

  async generateStream(
    req: LlmRequest,
    cb: LlmStreamCallbacks,
  ): Promise<LlmResponse> {
    const meshReq = toMeshRequest(req, this.providerId, this.modelId);
    const stream = await this.mesh.stream(meshReq);
    let text = '';
    let usage: { inputTokens?: number; outputTokens?: number } = {};
    for await (const event of stream) {
      switch (event.type) {
        case 'reasoning_delta':
          cb.onThinking?.(event.data.delta);
          break;
        case 'content_delta':
          cb.onContent?.(event.data.delta);
          text += event.data.delta;
          break;
        case 'done':
          if (event.data.usage) usage = event.data.usage;
          break;
        case 'error':
          throw new Error(event.data.message ?? 'mesh stream error');
        default:
          break;
      }
    }
    return {
      text,
      usage: {
        input_tokens: usage.inputTokens ?? 0,
        output_tokens: usage.outputTokens ?? 0,
      },
    };
  }
}
