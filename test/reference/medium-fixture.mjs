import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const MEDIUM_FIXTURE = 'Chapter_examples/chapter6_lts/DiningPhilosophers.lts';
export const MEDIUM_SHA256 = '8a3324d7803d1211f7f718e0a78a798385dee3aafbc8312d78fc64a3297cf7e1';
export const MEDIUM_PROVENANCE = 'https://github.com/yylonly/LTSA/blob/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter6_lts/DiningPhilosophers.lts';
export const MEDIUM_RAW_URL = 'https://raw.githubusercontent.com/yylonly/LTSA/67aa3f3c0bb9c287282a81c9fc829ef16abe6918/Chapter_examples/chapter6_lts/DiningPhilosophers.lts';

/** Fetch only at test setup, never in a measured runtime operation. Redistribution stays external. */
export async function loadMediumFixture() {
  const fixturePath = resolve(process.env.LTSA_REFERENCE_DIR ?? '.cache/classic-ltsa', MEDIUM_FIXTURE);
  let bytes;
  let downloadedDuringSetup = false;
  try {
    bytes = await readFile(fixturePath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await mkdir(dirname(fixturePath), { recursive: true });
    const temporaryPath = `${fixturePath}.download-${process.pid}-${Date.now()}`;
    try {
      await execFileAsync('curl', [
        '--fail', '--silent', '--show-error', '--location', '--max-time', '30',
        '--output', temporaryPath, MEDIUM_RAW_URL,
      ]);
      bytes = await readFile(temporaryPath);
      const downloadedSha256 = createHash('sha256').update(bytes).digest('hex');
      assert.equal(downloadedSha256, MEDIUM_SHA256, 'the downloaded DiningPhilosophers.lts bytes do not match the pinned SHA-256');
      await rename(temporaryPath, fixturePath);
      downloadedDuringSetup = true;
    } finally {
      await rm(temporaryPath, { force: true });
    }
  }
  const fixtureSha256 = createHash('sha256').update(bytes).digest('hex');
  assert.equal(fixtureSha256, MEDIUM_SHA256, 'the cached DiningPhilosophers.lts fixture is altered');
  return { fixturePath, fixtureBytes: bytes, fixtureSha256, downloadedDuringSetup };
}
