import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const editor = new URL('./', import.meta.url);
const host = '127.0.0.1';
const port = Number(process.env.PORT || 4173);
const html = await readFile(new URL('index.html', editor));
const wasm = await readFile(new URL('./mausmark.wasm', import.meta.resolve('mausmark')));

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('app.js', editor))],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  write: false,
});
const bundle = outputFiles[0].contents;

const server = createServer((request, response) => {
  // Isolate the local benchmark so supporting browsers expose finer timers.
  response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  const pathname = new URL(request.url, `http://${host}`).pathname;
  if (request.method !== 'GET') {
    response.writeHead(405).end();
  } else if (pathname === '/' || pathname === '/index.html') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
  } else if (pathname === '/app.js') {
    response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(bundle);
  } else if (pathname === '/mausmark.wasm') {
    response.writeHead(200, { 'content-type': 'application/wasm' }).end(wasm);
  } else {
    response.writeHead(404).end('Not found');
  }
});

server.listen(port, host, () => {
  console.log(`Editor benchmark: http://${host}:${port}/`);
});
