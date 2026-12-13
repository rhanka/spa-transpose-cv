import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const dataDir = await mkdtemp(join(tmpdir(), 'session-meta-'));
process.env.DATA_DIR = dataDir;

const { createSession, getMeta, writeMeta } = await import('./session-manager.js');

test.after(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

test('a reader never sees a missing session while meta is being rewritten', async () => {
  const meta = await createSession('pass');
  // A large meta makes a non-atomic write observable as a truncated file.
  meta.files = Array.from({ length: 400 }, (_, index) => ({
    originalName: `cv-${index}.docx`,
    encryptedName: `cv-${index}.docx.enc`,
    status: 'processing' as const,
  }));

  let writing = true;
  const writer = (async () => {
    for (let round = 0; round < 60; round += 1) {
      await writeMeta({ ...meta, prompt: `round ${round}` });
    }
    writing = false;
  })();

  let reads = 0;
  while (writing) {
    const current = await getMeta(meta.id);
    assert.notEqual(current, null, `read ${reads} returned null during a rewrite`);
    reads += 1;
  }
  await writer;

  assert.equal((await getMeta(meta.id))?.prompt, 'round 59');
  const leftovers = (await readdir(join(dataDir, meta.id))).filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});
