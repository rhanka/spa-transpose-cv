import assert from 'node:assert/strict';
import test from 'node:test';
import { openAiInput } from './provider-openai.js';

test('openAiInput: json mode without the word json appends a JSON directive', () => {
  const input = openAiInput({ userMessage: 'Transpose this CV.', responseFormat: 'json' });
  assert.match(input, /json/i);
  assert.ok(input.startsWith('Transpose this CV.'));
});

test('openAiInput: json mode already mentioning JSON is left unchanged', () => {
  assert.equal(
    openAiInput({ userMessage: 'Return the profile as JSON.', responseFormat: 'json' }),
    'Return the profile as JSON.',
  );
});

test('openAiInput: text mode is left unchanged', () => {
  assert.equal(openAiInput({ userMessage: 'Hello', responseFormat: undefined }), 'Hello');
});

test('openAiInput: a substring such as JSONB does not count as the word json', () => {
  assert.match(
    openAiInput({ userMessage: 'Skills: PostgreSQL JSONB', responseFormat: 'json' }),
    /Respond with a single valid JSON object\.$/,
  );
});
