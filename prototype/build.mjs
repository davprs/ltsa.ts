import { readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const [template, application] = await Promise.all([
  readFile(new URL('./workbench.template.html', import.meta.url), 'utf8'),
  readFile(new URL('./workbench.js', import.meta.url), 'utf8'),
]);
const engine = await build({
  entryPoints: [new URL('./engine-entry.ts', import.meta.url).pathname],
  bundle: true,
  format: 'iife',
  globalName: 'LTSA',
  platform: 'browser',
  target: 'es2022',
  write: false,
});
const html = template
  .replace('/* INLINE_ENGINE */', () => engine.outputFiles[0].text.replaceAll('</script', '<\\/script'))
  .replace('/* INLINE_APPLICATION */', () => application.replaceAll('</script', '<\\/script'));
const destination = new URL('./workbench.html', import.meta.url);
await writeFile(destination, html);
console.log(`Prototype ready: ${destination.pathname}`);
console.log('Open this single file in a browser; no server or Java runtime is needed.');
