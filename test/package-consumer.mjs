import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('..', import.meta.url));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', env: { ...process.env, npm_config_update_notifier: 'false' } });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

const temporary = await mkdtemp(path.join(tmpdir(), 'ltsa-ts-package-'));
try {
  const packed = JSON.parse(run(npm, ['pack', '--json', '--pack-destination', temporary], repository));
  assert.equal(packed.length, 1);
  const tarball = path.join(temporary, packed[0].filename);
  assert.ok(packed[0].files.some(file => file.path === 'dist/index.js'));
  assert.ok(packed[0].files.some(file => file.path === 'dist/index.d.ts'));

  const consumer = path.join(temporary, 'consumer');
  await mkdir(consumer);
  await writeFile(path.join(consumer, 'package.json'), '{"type":"module"}\n', { flag: 'wx' });
  await writeFile(path.join(consumer, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext',
      strict: true, outDir: 'dist',
    },
    include: ['main.ts'],
  }), { flag: 'wx' });
  await writeFile(path.join(consumer, 'main.ts'), `
    import { compile, exportAUT, exportDOT } from 'ltsa.ts';
    const result = compile('P = (go -> END).');
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    if (!result.lts) throw new Error('Expected exhaustive composition to produce an LTS');
    const aut = exportAUT(result.lts);
    const dot = exportDOT(result.lts);
    if (!aut.ok || !aut.value.startsWith('des(')) throw new Error('AUT export failed');
    if (!dot.ok || !dot.value.includes('digraph')) throw new Error('DOT export failed');
  `, { flag: 'wx' });

  run(npm, ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', tarball], consumer);
  const tsc = fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url));
  run(process.execPath, [tsc, '-p', 'tsconfig.json'], consumer);
  run(process.execPath, ['dist/main.js'], consumer);

  const manifest = JSON.parse(await readFile(path.join(consumer, 'node_modules/ltsa.ts/package.json'), 'utf8'));
  assert.equal(manifest.type, 'module');
  assert.deepEqual(manifest.dependencies, undefined);
  console.log(`Packed consumer passed with ${packed[0].filename}.`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
