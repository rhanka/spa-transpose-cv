import assert from 'node:assert/strict';
import test from 'node:test';
import { buildQaUserPrompt } from './qa-user-prompt.js';

const base = {
  originalName: 'cv.pdf',
  sourceText: 'SOURCE',
  outputText: 'OUTPUT',
  structErrors: [] as string[],
};

test('userRequest undefined yields USER REQUEST: (none)', () => {
  const prompt = buildQaUserPrompt({ ...base, userRequest: undefined });
  assert.ok(prompt.includes('USER REQUEST: (none)'));
});

test('blank userRequest yields USER REQUEST: (none)', () => {
  const prompt = buildQaUserPrompt({ ...base, userRequest: '   \n\t ' });
  assert.ok(prompt.includes('USER REQUEST: (none)'));
  assert.ok(!prompt.includes('USER REQUEST:    '));
});

test('given userRequest is trimmed', () => {
  const prompt = buildQaUserPrompt({ ...base, userRequest: '  Write in French.  ' });
  assert.ok(prompt.includes('USER REQUEST: Write in French.'));
  assert.ok(!prompt.includes('USER REQUEST:   Write'));
});

test('extraInstruction is placed first, before USER REQUEST', () => {
  const prompt = buildQaUserPrompt({
    ...base,
    extraInstruction: 'SECOND REVIEW',
    userRequest: 'Go.',
  });
  assert.ok(prompt.startsWith('SECOND REVIEW\n\nUSER REQUEST: Go.'));
});

test('extraInstruction omitted entirely when not provided', () => {
  const prompt = buildQaUserPrompt({ ...base, userRequest: 'Go.' });
  assert.ok(prompt.startsWith('USER REQUEST: Go.'));
});

test('STRUCTURAL VALIDATION ERRORS block only when errors exist', () => {
  const without = buildQaUserPrompt({ ...base, structErrors: [] });
  assert.ok(!without.includes('STRUCTURAL VALIDATION ERRORS'));

  const withErrors = buildQaUserPrompt({
    ...base,
    structErrors: ['Missing required sections: Experience', 'Other'],
  });
  assert.ok(
    withErrors.endsWith(
      'STRUCTURAL VALIDATION ERRORS: Missing required sections: Experience; Other',
    ),
  );
});

test('full assembly shape matches the conductor template', () => {
  const prompt = buildQaUserPrompt({
    extraInstruction: 'EXTRA',
    userRequest: 'REQ',
    originalName: 'file.pdf',
    sourceText: 'SRC',
    outputText: 'OUT',
    structErrors: ['E1'],
  });
  assert.equal(
    prompt,
    'EXTRA\n\nUSER REQUEST: REQ\n\nSOURCE FILE: file.pdf\n\nSOURCE TEXT:\nSRC\n\n---\n\nGENERATED OUTPUT TEXT:\nOUT\n\nSTRUCTURAL VALIDATION ERRORS: E1',
  );
});
