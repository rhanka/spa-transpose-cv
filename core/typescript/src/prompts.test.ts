import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildSystemPrompt } from './transpose-prompt.js';

describe('prompts', () => {
  it('extract-cv has frontmatter + content', () => {
    const raw = readFileSync(
      new URL('../../../core/spec/prompts/extract-cv.md', import.meta.url),
      'utf8'
    );
    expect(raw).toMatch(/^---/);
    expect(raw.length).toBeGreaterThan(200);
    expect(raw).toContain('LANGUAGE RULE');
  });

  it('qa-conductor file exists with frontmatter', () => {
    const raw = readFileSync(
      new URL('../../../core/spec/prompts/qa-conductor.md', import.meta.url),
      'utf8'
    );
    expect(raw).toMatch(/^---/);
  });

  it('qa-conductor carries the output-language and user-request bullets', () => {
    const raw = readFileSync(
      new URL('../../../core/spec/prompts/qa-conductor.md', import.meta.url),
      'utf8'
    );
    expect(raw).toContain('Output language:');
    expect(raw).toContain('USER REQUEST:');
  });

  it('the two extract-cv.md copies are byte-identical', () => {
    const canonical = readFileSync(
      new URL('../../../core/spec/prompts/extract-cv.md', import.meta.url),
    );
    const pythonCopy = readFileSync(
      new URL('../../../core/python/cv_transpose_core/spec/prompts/extract-cv.md', import.meta.url),
    );
    expect(pythonCopy.equals(canonical)).toBe(true);
  });

  it('built extraction system prompt carries the language rule', () => {
    const system = buildSystemPrompt();
    expect(system).toContain('LANGUAGE RULE');
    expect(system).toContain('SAME language as the source CV');
  });
});
