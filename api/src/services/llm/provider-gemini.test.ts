import assert from 'node:assert/strict';
import test from 'node:test';
import { GeminiProvider } from './provider-gemini.js';

type FetchCapture = { requestBody: Record<string, unknown> | undefined };

function stubFetch(capture: FetchCapture): () => void {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capture.requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: 'ok' }] } }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  return () => {
    globalThis.fetch = originalFetch;
  };
}

function generationConfigOf(capture: FetchCapture): Record<string, unknown> {
  return capture.requestBody?.generationConfig as Record<string, unknown>;
}

test('GeminiProvider disables thinking when reasoning is not requested', async () => {
  const capture: FetchCapture = { requestBody: undefined };
  const restoreFetch = stubFetch(capture);

  try {
    await new GeminiProvider().generate({
      system: 'system',
      userMessage: 'user',
      maxTokens: 123,
      enableReasoning: false,
    });

    assert.deepEqual(generationConfigOf(capture).thinkingConfig, { thinkingBudget: 0 });
  } finally {
    restoreFetch();
  }
});

test('GeminiProvider disables thinking when neither reasoning nor response format is requested (mesh-client-bridge shape)', async () => {
  const capture: FetchCapture = { requestBody: undefined };
  const restoreFetch = stubFetch(capture);

  try {
    await new GeminiProvider().generate({
      system: 'system',
      userMessage: 'user',
      maxTokens: 8192,
    });

    assert.deepEqual(generationConfigOf(capture).thinkingConfig, { thinkingBudget: 0 });
  } finally {
    restoreFetch();
  }
});

test('GeminiProvider requests JSON mime type and disables thinking when responseFormat is json', async () => {
  const capture: FetchCapture = { requestBody: undefined };
  const restoreFetch = stubFetch(capture);

  try {
    await new GeminiProvider().generate({
      system: 'system',
      userMessage: 'user',
      maxTokens: 123,
      responseFormat: 'json',
    });

    const generationConfig = generationConfigOf(capture);
    assert.equal(generationConfig.responseMimeType, 'application/json');
    assert.deepEqual(generationConfig.thinkingConfig, { thinkingBudget: 0 });
  } finally {
    restoreFetch();
  }
});

test('GeminiProvider requests JSON mime type and disables thinking when responseFormat is json and reasoning is enabled (extraction shape)', async () => {
  const capture: FetchCapture = { requestBody: undefined };
  const restoreFetch = stubFetch(capture);

  try {
    await new GeminiProvider().generate({
      system: 'system',
      userMessage: 'user',
      maxTokens: 123,
      responseFormat: 'json',
      enableReasoning: true,
    });

    const generationConfig = generationConfigOf(capture);
    assert.equal(generationConfig.responseMimeType, 'application/json');
    assert.deepEqual(generationConfig.thinkingConfig, { thinkingBudget: 0 });
  } finally {
    restoreFetch();
  }
});

test('GeminiProvider enables thoughts with a positive budget when reasoning is requested', async () => {
  const capture: FetchCapture = { requestBody: undefined };
  const restoreFetch = stubFetch(capture);

  try {
    await new GeminiProvider().generate({
      system: 'system',
      userMessage: 'user',
      maxTokens: 123,
      enableReasoning: true,
    });

    const generationConfig = generationConfigOf(capture);
    assert.deepEqual(generationConfig.thinkingConfig, { thinkingBudget: 8192, includeThoughts: true });
  } finally {
    restoreFetch();
  }
});

test('GeminiProvider forwards an explicit reasoning budget', async () => {
  const capture: FetchCapture = { requestBody: undefined };
  const restoreFetch = stubFetch(capture);

  try {
    await new GeminiProvider().generate({
      system: 'system',
      userMessage: 'user',
      maxTokens: 123,
      enableReasoning: true,
      reasoningBudget: 2048,
    });

    const generationConfig = generationConfigOf(capture);
    assert.deepEqual(generationConfig.thinkingConfig, { thinkingBudget: 2048, includeThoughts: true });
  } finally {
    restoreFetch();
  }
});
