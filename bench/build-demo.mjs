import {build} from 'esbuild';
import {copyFile, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const dir = process.argv[2] || 'dist/demo';
const result = await build({
  entryPoints: ['bench/demo.js'], outdir: dir, bundle: true, minify: true,
  format: 'esm', metafile: true, dropLabels: ['bench']
});
await copyFile(new URL('./mausmark.wasm', import.meta.resolve('mausmark')), join(dir, 'mausmark.wasm'));
const packages = new Set(['.']);
for (const path of Object.keys(result.metafile.inputs)) {
  const match = /^node_modules\/(?:@[^/]+\/)?[^/]+/.exec(path);
  if (match) packages.add(match[0]);
}
const notices = [];
for (const pkg of packages)
  notices.push(`${pkg}\n${await readFile(join(pkg, 'LICENSE'), 'utf8')}`);
for (const name of ['HTML', 'UNICODE'])
  notices.push(await readFile(`node_modules/mausmark/${name}-LICENSE.txt`, 'utf8'));
await writeFile(join(dir, 'LICENSE.txt'), notices.join('\n'));
