import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import {
  transpose,
  getRequiredSectionLabels,
  validateDocxStructure,
  defaultLatoSource,
  embedLatoFonts,
  type CvMime,
  type CvData,
  type TemplateRenderer,
  type TransposePhase,
} from '@cv-transpose/core';
import { getMeta, writeMeta, getSessionKey, updateFileStatus, type SessionMeta } from './session-manager.js';
import { decrypt, encrypt } from './crypto.js';
import { type TokenUsage } from './cv-agent.js';
import { getActiveProvider, getProviderConfig } from './llm/index.js';
import { adaptRegistryToCoreProvider } from './llm/adapt-to-core.js';
import { tenantConfigToTemplateAssets } from './tenant-template-assets.js';
import { removeSupersededOutput } from './superseded-output.js';
import { buildQaUserPrompt } from './qa-user-prompt.js';
import { DEFAULT_TENANT_SLUG, getTenantConfig, getTenantTemplatePath, type TenantConfig } from './tenant-config.js';

// Models that always reason (e.g. mistral-5-nano, measured 6.3k-7.6k reasoning
// tokens on one CV's QA call) consume most of the output budget in reasoning;
// 1024 and then 8192 left no room for the answer and silently disabled QA.
// This is a cap, not a target: models that do not reason stop early.
const CONDUCTOR_QA_MAX_TOKENS = 32768;

// SSE emitter type — set by the route handler
export type SseEmitter = (fileIndex: number, event: SseEvent) => void;

export interface SseEvent {
  phase: 'extracting_text' | 'calling_claude' | 'building_docx' | 'validating' | 'done' | 'error';
  thinking_delta?: string;
  content_delta?: string;
  parsed_keys?: Record<string, unknown>;
  elapsed_ms?: number;
  error?: string;
  attention_cv?: string;
  attention_trad?: string;
  tokenInfo?: string;
}

function buildEffectivePrompt(meta: Pick<SessionMeta, 'prompt' | 'targetCompany'>): string {
  const promptParts = [meta.prompt.trim()];
  if (meta.targetCompany) {
    promptParts.push(
      `TARGET COMPANY CONTEXT: tailor the emphasis for ${meta.targetCompany} without inventing facts and without altering dates, employers, certifications, or responsibilities.`,
    );
  }
  return promptParts.filter(Boolean).join('\n\n');
}

/**
 * Map a {@link TransposePhase} from core into the legacy SSE phase string the
 * UI consumes. Multiple core phases collapse onto the same UI phase
 * (`validate-page1`, `validate-structural`, `retry` → `validating`) because
 * the UI doesn't differentiate them today.
 */
function mapCorePhase(phase: TransposePhase): SseEvent['phase'] {
  switch (phase) {
    case 'extract-text':
      return 'extracting_text';
    case 'extract-cv-llm':
      return 'calling_claude';
    case 'render-docx':
      return 'building_docx';
    case 'validate-page1':
    case 'validate-structural':
    case 'retry':
      return 'validating';
    case 'done':
      return 'done';
    default:
      return 'extracting_text';
  }
}

function detectMime(name: string): CvMime {
  const lower = name.toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  // .doc and unknown extensions get the legacy MS-Word mime; extractTextFromBuffer
  // sniffs the actual format and routes to soffice for non-pdf/non-docx inputs.
  return 'application/msword';
}

/** The renderer comes from the session override, else from the tenant config, else generic. */
export function resolveRenderer(tenantRenderer: TemplateRenderer | undefined, override?: TemplateRenderer): TemplateRenderer {
  return override ?? tenantRenderer ?? 'generic';
}

/**
 * Embed the Lato font family into the rendered DOCX so the downloaded file
 * looks identical in MS Word on machines without Lato installed. core's
 * `transpose()` returns the rendered bytes without this step (which is an
 * orchestration concern, not a pipeline concern), so we materialise to a
 * temp file, embed, and re-read.
 */
async function applyLatoFontEmbedding(docxBytes: Uint8Array): Promise<Uint8Array> {
  const dir = await mkdtemp(join(tmpdir(), 'cv-lato-embed-'));
  try {
    const tmpPath = join(dir, 'out.docx');
    await writeFile(tmpPath, Buffer.from(docxBytes));
    try {
      await embedLatoFonts(tmpPath, defaultLatoSource(process.cwd()));
    } catch (err) {
      logger.warn({ err }, 'Lato font embedding skipped');
    }
    const final = await readFile(tmpPath);
    return new Uint8Array(final);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Process one CV by delegating the extract → LLM → render → validate pipeline
 * to `core.transpose()`. The orchestrator keeps the session-bound concerns
 * (decryption, output encryption, SSE bridging, retry-after-conductor).
 */
async function processOneCV(
  sessionId: string,
  fileIndex: number,
  sessionKey: Buffer,
  userPrompt: string,
  originalName: string,
  encryptedName: string,
  tenantConfig: TenantConfig,
  renderer: TemplateRenderer,
  emitSse?: SseEmitter,
  providerId?: string,
): Promise<{ cvData: CvData; outputName: string; sourceText: string; usage: TokenUsage } | null> {
  const sessionDir = join(env.DATA_DIR, sessionId);
  const startTime = Date.now();

  await updateFileStatus(sessionId, fileIndex, 'processing');

  try {
    // 1. Decrypt uploaded bytes
    const encryptedData = await readFile(join(sessionDir, 'inputs', encryptedName));
    const rawData = decrypt(encryptedData, sessionKey);

    // 2. Load tenant's base DOCX and build the TemplateAssets bridge
    const templateDocxPath = await getTenantTemplatePath(tenantConfig);
    const baseDocxBuf = await readFile(templateDocxPath);
    const templateAssets = tenantConfigToTemplateAssets(tenantConfig, new Uint8Array(baseDocxBuf));

    // 3. Wire SSE bridging through core's streamCallbacks. Keep the
    //    optimistic partial-key parsing the UI relies on (name, title)
    //    so streaming deltas surface "parsed so far" cards exactly as
    //    before this refactor.
    const fileToIndex = (_name: string) => fileIndex;
    const llmProvider = adaptRegistryToCoreProvider({ provider: providerId });

    // 4. Run core.transpose() for a single CV
    emitSse?.(fileIndex, { phase: 'extracting_text', elapsed_ms: Date.now() - startTime });
    const out = await transpose({
      files: [{
        name: originalName,
        bytes: new Uint8Array(rawData),
        mime: detectMime(originalName),
        userPromptOverride: userPrompt,
      }],
      template: { ...templateAssets, renderer },
      persistence: 'session',
      llm: llmProvider,
      extraction: {
        enableReasoning: true,
        reasoningBudget: 4096,
        maxValidationRetries: 1,
      },
      streamCallbacks: {
        onPhaseChange: (_name, phase) => {
          emitSse?.(fileToIndex(_name), {
            phase: mapCorePhase(phase),
            elapsed_ms: Date.now() - startTime,
          });
        },
        onThinkingDelta: (_name, delta) => {
          emitSse?.(fileToIndex(_name), {
            phase: 'calling_claude',
            thinking_delta: delta,
            elapsed_ms: Date.now() - startTime,
          });
        },
        onContentDelta: (_name, delta) => {
          // Optimistic key parsing during streaming — surfaces partial CV
          // identity to the UI before the full JSON has been received.
          const parsed: Record<string, unknown> = {};
          const nameMatch = delta.match(/"name"\s*:\s*"([^"]+)"/);
          if (nameMatch) parsed.name = nameMatch[1];
          const titleMatch = delta.match(/"title"\s*:\s*"([^"]+)"/);
          if (titleMatch) parsed.current_position = titleMatch[1];
          if (Object.keys(parsed).length > 0) {
            emitSse?.(fileToIndex(_name), {
              phase: 'calling_claude',
              content_delta: delta,
              parsed_keys: parsed,
              elapsed_ms: Date.now() - startTime,
            });
          }
        },
      },
    });

    const cv = out.results[0];
    if (cv.errors.length > 0) {
      throw new Error(cv.errors.join('; '));
    }

    // 5. Embed Lato fonts (orchestration concern, not a pipeline concern)
    const finalDocxBytes = await applyLatoFontEmbedding(cv.outputDocx);

    // 6. Encrypt + persist for 48h
    const outputName = cv.outputDocxName;
    const encryptedOutput = encrypt(Buffer.from(finalDocxBytes), sessionKey);
    await writeFile(join(sessionDir, 'outputs', `${outputName}.enc`), encryptedOutput);

    // 7. Update meta + emit done (the attention_trad + tokenInfo are added
    //    later by the caller after the conductor pass).
    await updateFileStatus(sessionId, fileIndex, 'done', { outputName });
    emitSse?.(fileIndex, {
      phase: 'done',
      elapsed_ms: Date.now() - startTime,
      attention_cv: cv.profile.attention_cv,
    });

    const usage: TokenUsage = {
      input_tokens: cv.usage.inputTokens,
      output_tokens: cv.usage.outputTokens,
    };

    logger.info(
      { sessionId, file: originalName, output: outputName, renderer, ms: Date.now() - startTime, tokens: usage, retriesUsed: cv.alignmentReport.retriesUsed },
      'CV processed',
    );
    return { cvData: cv.profile, outputName, sourceText: cv.sourceText, usage };
  } catch (err) {
    logger.error({ sessionId, file: originalName, err }, 'CV processing failed');
    await updateFileStatus(sessionId, fileIndex, 'error', { error: (err as Error).message });
    emitSse?.(fileIndex, { phase: 'error', error: (err as Error).message, elapsed_ms: Date.now() - startTime });
    return null;
  }
}

/**
 * Conductor: validate a generated DOCX and produce attention_trad via Claude QA call
 */
async function conductorValidate(
  sessionId: string,
  fileIndex: number,
  sessionKey: Buffer,
  tenantConfig: TenantConfig,
  originalName: string,
  outputName: string,
  sourceText: string,
  emitSse?: SseEmitter,
  extraInstruction?: string,
  providerId?: string,
  userRequest?: string,
): Promise<{ text: string; usage: TokenUsage }> {
  const sessionDir = join(env.DATA_DIR, sessionId);
  const encOutputPath = join(sessionDir, 'outputs', `${outputName}.enc`);

  try {
    const encData = await readFile(encOutputPath);
    const docxData = decrypt(encData, sessionKey);
    const { extractTextFromDocxBuffer } = await import('@cv-transpose/core');
    const outputText = await extractTextFromDocxBuffer(docxData);

    // Structural validation (re-run against the persisted output for the QA
    // prompt context — core's transpose() already ran this internally, but
    // the conductor surfaces any residual mismatch alongside its own findings).
    const structure = await validateDocxStructure(
      new Uint8Array(docxData),
      getRequiredSectionLabels(tenantConfig.templateContract),
    );
    const structErrors = structure.missing.length === 0
      ? []
      : [`Missing required sections: ${structure.missing.join(', ')}`];

    // QA analyst call for translation quality (uses active LLM provider)
    emitSse?.(fileIndex, { phase: 'validating', thinking_delta: 'Conductor: analyse qualité traduction...', elapsed_ms: 0 });

    const qaSystemPrompt = `You are a QA analyst checking the transposition quality of a CV into the target consulting template.

Do NOT comment on the CV content (career, skills, relevance).
ONLY check fidelity and conformity of the transposition.

Start directly with bullet points. NO title, NO introduction.

Check:
- Company names, certifications: reproduced exactly, not altered
- Dates: taken as-is, no estimates added
- Number of positions: consistent with source
- Achievements: from source only, no fabrication
- Skill descriptions: descriptive format, not tool lists
- Experience durations (>Ny): plausible vs career dates
- Output language: same as the language requested in USER REQUEST; if USER REQUEST does not ask for a language, same language as SOURCE TEXT. Ignore fixed template section labels, proper nouns, company names and product/technology names. On a mismatch, name the expected and the actual language and mark it **error to fix** (e.g. "Output is English instead of French — **error to fix**")

IMPORTANT: Skill bullet descriptions are THEMATIC SYNTHESES of the entire career. They intentionally combine and rephrase tech from multiple roles. A specific tool appearing in a skill synthesis but not verbatim in a single role is NOT an error — it may come from another role or be a reasonable grouping. Only flag a technology as fabricated if it appears NOWHERE in the entire source CV.

If you find a clear factual error (tech truly absent from entire source, wrong date, missing role), mark it **error to fix**.

Acceptable restructuring (combining roles, inferring achievements from task descriptions, synthesizing skills) → do NOT mention.

If no significant issue: — RAS

Each bullet: 1 short sentence, max 10 words. Markdown.`;
    const qaUserPrompt = buildQaUserPrompt({
      extraInstruction,
      userRequest,
      originalName,
      sourceText,
      outputText,
      structErrors,
    });

    const provider = await getActiveProvider(providerId);
    const qaResult = await provider.generate({
      system: qaSystemPrompt,
      userMessage: qaUserPrompt,
      maxTokens: CONDUCTOR_QA_MAX_TOKENS,
      enableReasoning: false,
    });

    return { text: qaResult.text.trim() || '—', usage: qaResult.usage };
  } catch (err) {
    logger.error({ sessionId, file: originalName, err }, 'Conductor validation error');
    return { text: `Validation error: ${(err as Error).message}`, usage: { input_tokens: 0, output_tokens: 0 } };
  }
}

export async function runOrchestrator(sessionId: string, emitSse?: SseEmitter): Promise<void> {
  logger.info({ sessionId }, 'Orchestrator started');

  const meta = await getMeta(sessionId);
  if (!meta) throw new Error(`Session ${sessionId} not found`);

  const sessionKey = getSessionKey(sessionId);
  if (!sessionKey) throw new Error(`No key in cache for session ${sessionId}`);

  const tenantConfig = await getTenantConfig({ explicitSlug: meta.tenant });
  const renderer = resolveRenderer(tenantConfig.renderer, meta.renderer);
  const effectivePrompt = buildEffectivePrompt(meta);

  const concurrency = env.MAX_CONCURRENT_AGENTS;
  let running = 0;
  const queue: (() => void)[] = [];
  function acquire(): Promise<void> {
    if (running < concurrency) { running++; return Promise.resolve(); }
    return new Promise<void>(resolve => queue.push(resolve));
  }
  function release(): void {
    running--;
    const next = queue.shift();
    if (next) { running++; next(); }
  }

  const sessionProvider = meta.provider;
  logger.info({
    sessionId,
    tenant: tenantConfig.slug,
    fileCount: meta.files.length,
    concurrency,
    provider: sessionProvider || env.LLM_PROVIDER,
    renderer,
  }, 'Launching parallel CV processing');

  // Results for batch summary
  const results: { originalName: string; outputName: string; attention_cv: string; attention_trad: string; tokenInfo?: string }[] = [];

  const tasks = meta.files.map(async (_, idx) => {
    await acquire();
    try {
      const f = meta.files[idx];
      logger.info({ sessionId, fileIndex: idx, file: f.originalName }, 'Processing CV');
      let result = await processOneCV(
        sessionId,
        idx,
        sessionKey,
        effectivePrompt,
        f.originalName,
        f.encryptedName,
        tenantConfig,
        renderer,
        emitSse,
        sessionProvider,
      );

      if (result) {
        // Conductor validation
        let totalUsage = { ...result.usage };
        let qaResult = await conductorValidate(
          sessionId,
          idx,
          sessionKey,
          tenantConfig,
          f.originalName,
          result.outputName,
          result.sourceText,
          emitSse,
          undefined,
          sessionProvider,
          meta.prompt,
        );
        totalUsage.input_tokens += qaResult.usage.input_tokens;
        totalUsage.output_tokens += qaResult.usage.output_tokens;
        let attention_trad = qaResult.text;

        // If conductor found errors to fix, rerun agent once
        if (attention_trad.toLowerCase().includes('error to fix')) {
          logger.info({ sessionId, file: f.originalName, feedback: attention_trad }, 'Conductor found errors, relaunching agent');
          emitSse?.(idx, { phase: 'validating', thinking_delta: `Conductor: errors detected, retrying...` });
          const retryResult = await processOneCV(
            sessionId,
            idx,
            sessionKey,
            `${effectivePrompt}\n\nCONDUCTOR QA FEEDBACK — fix these errors:\n${attention_trad}`,
            f.originalName,
            f.encryptedName,
            tenantConfig,
            renderer,
            emitSse,
            sessionProvider,
          );
          if (retryResult) {
            totalUsage.input_tokens += retryResult.usage.input_tokens;
            totalUsage.output_tokens += retryResult.usage.output_tokens;
            const qa2 = await conductorValidate(
              sessionId, idx, sessionKey, tenantConfig, f.originalName, retryResult.outputName, retryResult.sourceText, emitSse,
              `This is a SECOND review after a fix attempt. Your previous review may have had false positives (e.g., a tech appearing in skill syntheses sourced from another role). Be MORE LENIENT: only flag issues you are CERTAIN about. If fixed, return "— RAS".`,
              sessionProvider,
              meta.prompt,
            );
            totalUsage.input_tokens += qa2.usage.input_tokens;
            totalUsage.output_tokens += qa2.usage.output_tokens;
            attention_trad = qa2.text;
            if (retryResult.outputName !== result.outputName) {
              const latest = await getMeta(sessionId);
              const removed = await removeSupersededOutput({
                sessionDir: join(env.DATA_DIR, sessionId),
                previousName: result.outputName,
                currentName: retryResult.outputName,
                claimedByOtherFiles: (latest?.files ?? [])
                  .filter((_, otherIdx) => otherIdx !== idx)
                  .map((other) => other.outputName),
              });
              if (removed) {
                logger.info({ sessionId, fileIndex: idx }, 'Removed output superseded by conductor retry');
              }
            }
            result = retryResult;
          }
        }

        // FinOps: compute cost + CO2 (dynamic per provider)
        const providerCfg = await getProviderConfig(sessionProvider);
        const costUsd = (totalUsage.input_tokens * providerCfg.costPer1MInput + totalUsage.output_tokens * providerCfg.costPer1MOutput) / 1_000_000;
        const co2Grams = totalUsage.output_tokens * providerCfg.co2ePer1kOutput / 1000;
        const ledMinutes = (co2Grams / 0.5) * 60; // 0.5 gCO2/h for a 10W LED on FR grid
        const co2Str = co2Grams < 1 ? `${(co2Grams * 1000).toFixed(0)}mgCO2` : `${co2Grams.toFixed(1)}gCO2`;
        const ledStr = ledMinutes < 60 ? `${Math.round(ledMinutes)}min` : `${(ledMinutes / 60).toFixed(1)}h`;
        const tokenInfo = `${providerCfg.label} — ${(totalUsage.input_tokens / 1000).toFixed(1)}k/${(totalUsage.output_tokens / 1000).toFixed(1)}k tokens — $${costUsd.toFixed(3)} — ${co2Str} (~${ledStr} LED)`;

        const normalizeMd = (s: string) => s.replace(/ - \*\*/g, '\n- **').replace(/ - /g, '\n- ');
        const normalizedCv = normalizeMd(result.cvData.attention_cv || '—');
        attention_trad = normalizeMd(attention_trad);

        emitSse?.(idx, { phase: 'done', attention_trad, attention_cv: normalizedCv, tokenInfo });
        results.push({
          originalName: f.originalName,
          outputName: result.outputName,
          attention_cv: normalizedCv,
          attention_trad,
          tokenInfo,
        });
      } else {
        results.push({
          originalName: f.originalName,
          outputName: '—',
          attention_cv: 'Processing failed',
          attention_trad: '—',
        });
      }
    } catch (err) {
      logger.error({ sessionId, fileIndex: idx, err: (err as Error).message }, 'CV task failed');
      await updateFileStatus(sessionId, idx, 'error', { error: (err as Error).message });
    } finally {
      release();
    }
  });

  await Promise.allSettled(tasks);

  // Final status + batch summary
  const finalMeta = await getMeta(sessionId);
  if (finalMeta) {
    const allDone = finalMeta.files.every(f => f.status === 'done' || f.status === 'error');
    const hasErrors = finalMeta.files.some(f => f.status === 'error');
    finalMeta.status = allDone ? (hasErrors ? 'error' : 'done') : 'error';

    await generateBatchSummary(finalMeta, sessionKey, results);
    await writeMeta(finalMeta);
  }

  logger.info({ sessionId, fileCount: meta.files.length }, 'Orchestrator completed');
}

async function generateBatchSummary(
  meta: SessionMeta,
  sessionKey: Buffer,
  results: { originalName: string; outputName: string; attention_cv: string; attention_trad: string; tokenInfo?: string }[],
): Promise<void> {
  const sessionDir = join(env.DATA_DIR, meta.id);

  // Generate summary as markdown
  const doneCount = meta.files.filter(f => f.status === 'done').length;
  const errorCount = meta.files.filter(f => f.status === 'error').length;

  const md = [
    '# CV Batch Summary\n',
    '| Entrée | Sortie | Attention CV | Attention traduction |',
    '|--------|--------|--------------|---------------------|',
    ...results.map(r => `| ${r.originalName} | ${r.outputName} | ${r.attention_cv.replace(/\n/g, ' ')} | ${r.attention_trad.replace(/\n/g, ' ')} |`),
    '',
    '## Notes',
    `- Files processed: ${doneCount}/${meta.files.length}`,
    errorCount > 0 ? `- Errors: ${errorCount}` : '',
    `- Tokens: ${results.filter(r => r.tokenInfo).map(r => r.tokenInfo).join(', ')}`,
  ].filter(Boolean).join('\n');

  // Save as .md.enc (for the batch_summary.docx we'd need docx generation — keeping md for now)
  const encrypted = encrypt(Buffer.from(md), sessionKey);
  await writeFile(join(sessionDir, 'outputs', 'batch_summary.md.enc'), encrypted);

  // Generate ZIP of all profile DOCXs + summary
  const JSZip = (await import('jszip')).default;
  const zip = new JSZip();

  // Add all profile DOCXs
  for (const f of meta.files) {
    if (f.status === 'done' && f.outputName) {
      try {
        const encPath = join(sessionDir, 'outputs', `${f.outputName}.enc`);
        const encData = await readFile(encPath);
        const docxData = decrypt(encData, sessionKey);
        zip.file(f.outputName, docxData);
      } catch { /* skip failed files */ }
    }
  }

  // Add summary markdown
  zip.file('batch_summary.md', md);

  const zipBuffer = await zip.generateAsync({ type: 'nodebuffer' });
  const encryptedZip = encrypt(zipBuffer, sessionKey);
  const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12); // YYYYMMDD_HHmm
  const zipName = `${ts.slice(0, 8)}_${ts.slice(8)}_all_profiles.zip`;
  await writeFile(join(sessionDir, 'outputs', `${zipName}.enc`), encryptedZip);
}
