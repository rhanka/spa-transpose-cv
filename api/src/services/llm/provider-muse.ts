/**
 * Muse seat-backed provider — the only cv provider without an API key.
 *
 * Muse credentials are a seat account enrolled offline by the owner/swarm and
 * imported into an encrypted keyring directory by an operator Job (conductor
 * scope). cv never enrolls, logs in or runs an OAuth flow: it only reads the
 * already-enrolled account and asks `@sentropic/llm-mesh`'s route planner for
 * an account-transport acquisition per request.
 *
 * One process-wide runtime (keyring + facade + route planner) is shared by
 * every request: the facade holds the account refresh state (`refreshInFlight`
 * single-flight) and the route planner holds the plans/affinity state, so a
 * per-request instance would silently break both.
 *
 * llm-mesh 0.38.13 behaviour this file depends on:
 * - `MuseRuntimeClient` serves `POST /v1/responses` and refuses
 *   `reasoning.enabled`, `reasoning.budgetTokens` and `effort: 'none'` with
 *   `400 unsupported_projection` before any I/O
 *   (`src/transport/muse-runtime-client.ts:61,69-99`).
 * - `muse-ember-1.0` supports efforts `low|medium|high|xhigh|max`
 *   (`src/catalog.ts:328`).
 * - Muse accounts are strictly owner-scoped and read through the facade
 *   (`src/service/facade.ts:306`, `src/service/local-account-transport-service.ts:1037-1061`).
 * - `createLlmMesh` resolves the requested model against the adapter catalog
 *   and refuses an unknown id (`src/mesh.ts:56-66`), so the provider model must
 *   exist in the mesh catalog.
 */

import { randomUUID } from 'node:crypto';
import {
  createLlmMesh,
  createProviderRegistry,
  DEFAULT_ROUTE_POLICY,
  InMemoryRoutePolicyProfiles,
  MuseRuntimeClient,
  normalizeProviderError,
  type GenerateRequest,
  type PreparedRouteAttempt,
  type RouteAttemptUsage,
  type RouteFailureClassification,
  type RoutePlanner,
  type StreamEvent,
  type VerifiedRoutingSubject,
} from '@sentropic/llm-mesh';
import {
  createLlmMeshFacade,
  type ConfigResolver,
  type KeyringAdapter,
  type LlmMeshAdministrativeFacade,
} from '@sentropic/llm-mesh/facade';
import { EncryptedFileKeyring, resolveKeyringMasterKey } from '@sentropic/llm-mesh/node';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { getMuseDailyCap, MuseDailyCapReachedError, type MuseDailyCap } from './muse-usage-cap.js';
import { createProviderAdapter, fromMeshResponse } from './mesh-adapter.js';
import type {
  LlmProvider,
  LlmProviderConfig,
  LlmRequest,
  LlmResponse,
  LlmStreamCallbacks,
} from './types.js';

const DEFAULT_MAX_TOKENS = 16_000;

// FinOps overlays: price re-sourced on 2026-12-19 from third-party price
// trackers (unverified against the vendor page); the CO2 value is still a
// placeholder carried over from the previous model (Gemini 3.8 Flash).
// TODO(finops): re-source CO2 per model (see CO2_METHODOLOGY.md).
export const MUSE_PROVIDER_CONFIG: LlmProviderConfig = {
  id: 'muse',
  modelId: 'muse-ember-1.0',
  label: 'Muse Ember 1.0',
  costPer1MInput: 0.10,
  costPer1MOutput: 0.50,
  co2ePer1kOutput: 8.1,
};

/** Muse's reasoning ladder from the 0.38.13 catalog (`none` is refused). */
export type MuseReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/**
 * Map cv's legacy numeric reasoning budget onto Muse's effort ladder. Never
 * returns `none`: `muse-ember-1.0` rejects it.
 */
export function museReasoningEffort(budget?: number): MuseReasoningEffort {
  if (budget === undefined) return 'low';
  if (budget <= 4096) return 'low';
  if (budget <= 12_288) return 'medium';
  if (budget <= 32_768) return 'high';
  if (budget <= 65_536) return 'xhigh';
  return 'max';
}

/**
 * cv request → mesh request for Muse. Carries only `reasoning.effort`: the
 * numeric budget is never forwarded as `reasoning.budgetTokens`, and
 * `reasoning.enabled` / `providerOptions` are never set (both are rejected).
 *
 * `responseFormat` is forwarded for the mesh contract but Muse has no enforced
 * JSON mode in 0.38.13: `MuseRuntimeClient`'s `buildResponsesBody` has no
 * `responseFormat`/`text.format` slot
 * (`src/transport/muse-runtime-client.ts:173-241`), and the catalog declares
 * only the conservative `tool-input-schema` (partial) structured-output level
 * for muse (`src/catalog.ts:232-244`). JSON on this provider is prompt-guided,
 * so a fenced or prose-wrapped reply stays possible; the core parser strips a
 * Markdown fence before `JSON.parse`
 * (`core/typescript/src/transpose.ts:175-183`).
 */
export function toMuseRequest(
  req: LlmRequest,
  modelId: string = MUSE_PROVIDER_CONFIG.modelId,
): GenerateRequest {
  const mesh: GenerateRequest = {
    providerId: 'muse',
    modelId,
    messages: [
      { role: 'system', content: req.system },
      { role: 'user', content: req.userMessage },
    ],
    maxOutputTokens: req.maxTokens ?? DEFAULT_MAX_TOKENS,
  };
  if (req.enableReasoning) {
    mesh.reasoning = { effort: museReasoningEffort(req.reasoningBudget) };
  }
  if (req.responseFormat === 'json') {
    mesh.responseFormat = { type: 'json-object' };
  }
  return mesh;
}

/** Env var that holds the keyring master key VALUE (a secret, referenced by name only). */
export const KEYRING_MASTER_KEY_ENV = 'SENTROPIC_LLM_MESH_KEYRING_KEY' as const;

export interface MuseSeatConfig {
  /** Directory holding the encrypted seat records and their `.key`. */
  readonly keyringDir: string;
  /** Env var name holding the 32-byte master key, set only when that var is
   * non-empty. The key value itself is never copied into this config. */
  readonly keyringKeyEnv?: typeof KEYRING_MASTER_KEY_ENV;
  readonly subject: VerifiedRoutingSubject;
}

export interface MuseSeatRuntime {
  readonly facade: LlmMeshAdministrativeFacade;
  readonly planner: RoutePlanner;
  readonly subject: VerifiedRoutingSubject;
}

/** Structural subset of `env` so tests can describe a configuration directly. */
export interface MuseSeatEnvSource {
  readonly SENTROPIC_LLM_MESH_KEYRING_DIR?: string | undefined;
  readonly SENTROPIC_LLM_MESH_KEYRING_KEY?: string | undefined;
  readonly LLM_SEAT_OWNER_SCOPE_REF?: string | undefined;
  readonly LLM_SEAT_PRINCIPAL_REF?: string | undefined;
}

const CONFIG_RESOLVER: ConfigResolver = {
  async resolveConfig() {
    return {};
  },
};

/** Read the seat configuration; `null` means "muse stays hidden". */
export function readMuseSeatConfig(source: MuseSeatEnvSource = env): MuseSeatConfig | null {
  const keyringDir = source.SENTROPIC_LLM_MESH_KEYRING_DIR?.trim();
  const ownerScopeRef = source.LLM_SEAT_OWNER_SCOPE_REF?.trim();
  const principalRef = source.LLM_SEAT_PRINCIPAL_REF?.trim();
  if (!keyringDir || !ownerScopeRef || !principalRef) return null;
  const hasKeyringKey = Boolean(source.SENTROPIC_LLM_MESH_KEYRING_KEY?.trim());
  return {
    keyringDir,
    ...(hasKeyringKey ? { keyringKeyEnv: KEYRING_MASTER_KEY_ENV } : {}),
    subject: { ownerScopeRef, principalRef },
  };
}

/**
 * Encrypted keyring for seat accounts. When `SENTROPIC_LLM_MESH_KEYRING_KEY`
 * holds the master key (32 bytes as 64 hex / 43-44 base64 chars), it is read by
 * that name through `resolveKeyringMasterKey`; otherwise the keyring reads the
 * `.key` file of its directory.
 */
export function createMuseSeatKeyring(config: MuseSeatConfig): KeyringAdapter {
  if (config.keyringKeyEnv) {
    return new EncryptedFileKeyring(config.keyringDir, resolveKeyringMasterKey(config.keyringKeyEnv));
  }
  return new EncryptedFileKeyring(config.keyringDir);
}

/** Exact provider/model identity: no cross-model substitution on the seat. */
function createSeatRouteProfiles(): InMemoryRoutePolicyProfiles {
  const profiles = new InMemoryRoutePolicyProfiles([
    {
      name: 'cv-muse-exact',
      revision: '1',
      policy: { ...DEFAULT_ROUTE_POLICY, allowEquivalentModels: false },
    },
  ]);
  profiles.activate('cv-muse-exact');
  return profiles;
}

export function createMuseSeatRuntime(config: MuseSeatConfig): MuseSeatRuntime {
  const facade = createLlmMeshFacade({
    mode: 'cli',
    configResolver: CONFIG_RESOLVER,
    keyring: createMuseSeatKeyring(config),
  });
  const mesh = createLlmMesh({
    registry: createProviderRegistry([
      createProviderAdapter('muse', new MuseRuntimeClient()),
    ]),
    // Muse auth is an account transport acquired by the route attempt; a
    // static token would bypass the seat and is refused here.
    authResolver: () => {
      throw new Error('muse runs on a seat account transport, not on a static token');
    },
  });
  return {
    facade,
    planner: facade.createRoutePlanner(mesh, { profiles: createSeatRouteProfiles() }),
    subject: config.subject,
  };
}

let seatRuntime: MuseSeatRuntime | undefined;

/**
 * Process-wide seat runtime. The first caller builds it; every later caller
 * (including every request) reuses it.
 */
export function getMuseSeatRuntime(
  factory: (config: MuseSeatConfig) => MuseSeatRuntime = createMuseSeatRuntime,
  config: MuseSeatConfig | null = readMuseSeatConfig(),
): MuseSeatRuntime {
  if (!config) {
    throw new Error(
      'muse seat is not configured: set SENTROPIC_LLM_MESH_KEYRING_DIR, LLM_SEAT_OWNER_SCOPE_REF and LLM_SEAT_PRINCIPAL_REF',
    );
  }
  seatRuntime ??= factory(config);
  return seatRuntime;
}

/** Test seam: forget the cached runtime. */
export function resetMuseSeatRuntime(): void {
  seatRuntime = undefined;
}

export interface MuseAvailabilityOptions {
  /** Explicit configuration; defaults to the env-derived one. */
  readonly config?: MuseSeatConfig | null;
  /** Explicit runtime (tests); defaults to the process-wide singleton. */
  readonly runtime?: MuseSeatRuntime;
  /** Defaults to `env.LLM_MESH`: muse has no direct SDK path. */
  readonly meshEnabled?: boolean;
  /** Daily call cap; defaults to the process-wide one. */
  readonly cap?: MuseDailyCap;
}

/**
 * Muse is selectable only when the mesh is on, the keyring is configured and an
 * active muse account exists for the configured owner scope. Every keyring
 * failure (insecure permissions, missing directory, unknown account) hides muse
 * and logs a diagnostic — it must never break the API-key providers.
 */
export async function isMuseSeatAvailable(
  options: MuseAvailabilityOptions = {},
): Promise<boolean> {
  const meshEnabled = options.meshEnabled ?? env.LLM_MESH;
  if (!meshEnabled) return false;
  const config = options.config !== undefined ? options.config : readMuseSeatConfig();
  if (!config) return false;
  try {
    // Cheapest check first: a spent daily cap hides muse without a keyring read.
    if (await (options.cap ?? getMuseDailyCap()).isExhausted()) return false;
    const runtime = options.runtime ?? getMuseSeatRuntime(createMuseSeatRuntime, config);
    const accounts = await runtime.facade.listAccounts({
      ownerScope: runtime.subject.ownerScopeRef,
    });
    return accounts.some(
      (account) => account.providerId === 'muse' && account.status === 'active',
    );
  } catch (error) {
    const record = error && typeof error === 'object' ? (error as Record<string, unknown>) : {};
    logger.warn(
      { provider: 'muse', errorName: record.name, errorCode: record.code },
      'muse seat unavailable; provider stays hidden',
    );
    return false;
  }
}

function attemptUsage(
  inputTokens?: number,
  outputTokens?: number,
): RouteAttemptUsage | undefined {
  if (inputTokens === undefined || outputTokens === undefined) return undefined;
  return { inputTokens, outputTokens, estimated: false };
}

/**
 * A mesh stream `error` event, carrying the provider code and status so the
 * classification below does not mistake it for a client-side bad request.
 * `NormalizedProviderError` is what the mesh projects upstream failures onto
 * (`src/streaming.ts` `ErrorEvent`, filled from the Muse Responses failure in
 * `src/transport/muse-runtime-client.ts:359-372`); the status is often absent
 * because SSE failures have no HTTP response left to read.
 */
export class MuseStreamError extends Error {
  readonly code: string | undefined;
  readonly statusCode: number | undefined;

  constructor(data: { message?: string; code?: string; statusCode?: number }) {
    super(data.message ?? 'mesh stream error');
    this.name = 'MuseStreamError';
    this.code = data.code;
    this.statusCode = data.statusCode;
  }
}

/** Classify a failed muse attempt so the planner updates account health. */
export function classifyMuseFailure(error: unknown): RouteFailureClassification {
  const normalized = normalizeProviderError('muse', error);
  const statusCode = normalized.statusCode;
  const code = normalized.code?.toLowerCase();
  if (statusCode === 401 || statusCode === 403 || code === 'authentication_failed') {
    return { reason: 'auth-failed', retryable: false, healthScope: 'account' };
  }
  if (statusCode === 429) {
    return {
      reason: 'rate-limited',
      retryable: true,
      healthScope: 'account',
      ...(normalized.retryAfterMs !== undefined ? { retryAfterMs: normalized.retryAfterMs } : {}),
    };
  }
  if (normalized.retryable) {
    return {
      reason: statusCode !== undefined && statusCode >= 500 ? 'provider-5xx' : 'network-unavailable',
      retryable: true,
      healthScope: 'transport',
    };
  }
  // A mid-stream failure without a status is a transport interruption, not a
  // rejected request: the request was accepted and served. Muse reports the
  // generic `error`/`response.failed` code for these, which carries no
  // retryability. `network-unavailable` + transport scope is the closest rung
  // of `RouteFailureClassification` (`src/routing-contracts.ts:161-177`).
  if (error instanceof MuseStreamError && statusCode === undefined) {
    return { reason: 'network-unavailable', retryable: true, healthScope: 'transport' };
  }
  return { reason: 'invalid-request', retryable: false, healthScope: 'route' };
}

interface AttemptResult<R> {
  readonly result: R;
  readonly usage?: RouteAttemptUsage;
}

export class MuseSeatProvider implements LlmProvider {
  readonly config: LlmProviderConfig = MUSE_PROVIDER_CONFIG;

  constructor(
    private readonly runtime: MuseSeatRuntime = getMuseSeatRuntime(),
    private readonly cap: MuseDailyCap = getMuseDailyCap(),
  ) {}

  async generate(req: LlmRequest): Promise<LlmResponse> {
    return this.runAttempt(this.config.modelId, async (attempt) => {
      const response = await attempt.generate(toMuseRequest(req, this.config.modelId));
      return {
        result: fromMeshResponse(response),
        usage: attemptUsage(response.usage?.inputTokens, response.usage?.outputTokens),
      };
    });
  }

  async generateStream(
    req: LlmRequest,
    cb: LlmStreamCallbacks,
  ): Promise<LlmResponse> {
    return this.runAttempt(this.config.modelId, async (attempt, markDelivered) => {
      const stream = await attempt.stream(toMuseRequest(req, this.config.modelId));
      return consumeStream(stream, cb, markDelivered);
    });
  }

  /**
   * Plan → prepareAttempt → dispatch → complete, retrying only uncommitted
   * failures. `markDelivered` reports that upstream output already reached the
   * caller; such a failure is never retried on another candidate.
   */
  private async runAttempt<R>(
    modelId: string,
    exec: (attempt: PreparedRouteAttempt, markDelivered: () => void) => Promise<AttemptResult<R>>,
  ): Promise<R> {
    const { planner, subject } = this.runtime;
    const plan = await planner.plan(subject, { requestedModel: modelId });
    for (const [index, candidateRef] of plan.candidateRefs.entries()) {
      const attempt = await planner.prepareAttempt(
        subject,
        plan.planRef,
        candidateRef,
        randomUUID(),
        index,
      );
      // Every upstream dispatch spends the shared seat quota, retries
      // included: count it right before it is sent (a failed preparation is
      // not a dispatch), refuse once the day is spent. Outside the attempt
      // try/catch so a cap refusal is never scored as an attempt outcome.
      if (!(await this.cap.tryConsume())) throw new MuseDailyCapReachedError(this.cap.cap);
      let delivered = false;
      let completionStarted = false;
      try {
        const { result, usage } = await exec(attempt, () => {
          delivered = true;
        });
        completionStarted = true;
        await attempt.complete(usage);
        return result;
      } catch (error) {
        // Same rule as the immo reference (`refresh-routed-mesh.ts:216,234`): a
        // started completion already succeeded upstream, so rethrow instead of
        // scoring it and buying a second generation.
        if (completionStarted) throw error;
        const classification = classifyMuseFailure(error);
        // Locally observed commitment: the caller saw deltas, so the planner
        // must record a committed failure and cv must never re-stream the
        // answer from another candidate.
        await attempt.recordOutcome(delivered ? { ...classification, committed: true } : classification);
        if (delivered || !classification.retryable || index + 1 >= plan.candidateRefs.length) throw error;
      }
    }
    throw new Error('muse: route planner returned no candidates');
  }
}

async function consumeStream(
  stream: AsyncIterable<StreamEvent>,
  cb: LlmStreamCallbacks,
  markDelivered: () => void,
): Promise<AttemptResult<LlmResponse>> {
  let text = '';
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  for await (const event of stream) {
    switch (event.type) {
      case 'reasoning_delta':
        markDelivered();
        cb.onThinking?.(event.data.delta);
        break;
      case 'content_delta':
        markDelivered();
        cb.onContent?.(event.data.delta);
        text += event.data.delta;
        break;
      case 'done':
        inputTokens = event.data.usage?.inputTokens;
        outputTokens = event.data.usage?.outputTokens;
        break;
      case 'error':
        throw new MuseStreamError({
          message: event.data.message,
          code: event.data.code,
          statusCode: event.data.statusCode,
        });
      default:
        break;
    }
  }
  return {
    result: {
      text,
      usage: { input_tokens: inputTokens ?? 0, output_tokens: outputTokens ?? 0 },
    },
    usage: attemptUsage(inputTokens, outputTokens),
  };
}
