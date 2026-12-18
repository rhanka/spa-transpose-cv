import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeSupersededOutput } from './superseded-output.js';

async function sessionWith(files: string[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'superseded-output-'));
  await mkdir(join(dir, 'outputs'));
  for (const name of files) await writeFile(join(dir, 'outputs', `${name}.enc`), 'x');
  return dir;
}

async function outputs(dir: string): Promise<string[]> {
  return (await readdir(join(dir, 'outputs'))).sort();
}

test('removes the first output when the conductor retry renamed it', async () => {
  const dir = await sessionWith(['Profile_Candidate.docx', 'Profile_Jane_Doe.docx']);
  try {
    const removed = await removeSupersededOutput({
      sessionDir: dir,
      previousName: 'Profile_Candidate.docx',
      currentName: 'Profile_Jane_Doe.docx',
      claimedByOtherFiles: [],
    });
    assert.equal(removed, true);
    assert.deepEqual(await outputs(dir), ['Profile_Jane_Doe.docx.enc']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('keeps the file when the retry kept the same name', async () => {
  const dir = await sessionWith(['Profile_Jane_Doe.docx']);
  try {
    const removed = await removeSupersededOutput({
      sessionDir: dir,
      previousName: 'Profile_Jane_Doe.docx',
      currentName: 'Profile_Jane_Doe.docx',
      claimedByOtherFiles: [],
    });
    assert.equal(removed, false);
    assert.deepEqual(await outputs(dir), ['Profile_Jane_Doe.docx.enc']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('keeps the file when another CV of the batch owns that name', async () => {
  const dir = await sessionWith(['Profile_John_Roe.docx', 'Profile_Jane_Doe.docx']);
  try {
    const removed = await removeSupersededOutput({
      sessionDir: dir,
      previousName: 'Profile_John_Roe.docx',
      currentName: 'Profile_Jane_Doe.docx',
      claimedByOtherFiles: ['Profile_John_Roe.docx', undefined],
    });
    assert.equal(removed, false);
    assert.deepEqual(await outputs(dir), ['Profile_Jane_Doe.docx.enc', 'Profile_John_Roe.docx.enc']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('does not fail when the superseded file is already gone', async () => {
  const dir = await sessionWith(['Profile_Jane_Doe.docx']);
  try {
    const removed = await removeSupersededOutput({
      sessionDir: dir,
      previousName: 'Profile_Candidate.docx',
      currentName: 'Profile_Jane_Doe.docx',
      claimedByOtherFiles: [],
    });
    assert.equal(removed, true);
    assert.deepEqual(await outputs(dir), ['Profile_Jane_Doe.docx.enc']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
