import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const editor = new URL('./', import.meta.url);
const host = '127.0.0.1';
const port = Number(process.env.PORT || 4173);
const html = await readFile(new URL('index.html', editor));
const clock = await readFile(new URL('input-clock.js', editor));
const wasm = await readFile(new URL('./mausmark.wasm', import.meta.resolve('mausmark')));

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('app.js', editor))],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  write: false,
});
const bundle = outputFiles[0].contents;
const memory = await build({
  entryPoints: [fileURLToPath(new URL('memory.js', editor))],
  bundle: true, format: 'esm', dropLabels: ['bench'], write: false,
});

const server = createServer((request, response) => {
  // Isolate the local benchmark so supporting browsers expose finer timers.
  response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  const pathname = new URL(request.url, `http://${host}`).pathname;
  if (request.method !== 'GET') {
    response.writeHead(405).end();
  } else if (pathname === '/memory') {
    response.writeHead(200, {'content-type': 'text/html; charset=utf-8'}).end(`<!doctype html>
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>CodeMirror memory replay</title>
      <style>body{max-width:48rem;margin:auto;font:16px system-ui}.cm-editor{height:45vh;border:1px solid}pre{white-space:pre-wrap}</style>
      <h1>CodeMirror memory replay</h1>
      <p>Enable Memory and JavaScript &amp; Events in Timelines. Start a fresh recording, then run once. Keep this tab visible.</p>
      <form>
        <select name="parser" aria-label="Parser"><option>Lezer</option><option>Mausmark</option></select>
        <select name="size" aria-label="Minimum bytes"><option value="10000">10 kB</option><option value="100000">100 kB</option><option value="1000000" selected>1 MB</option><option value="4000000">4 MB</option></select>
        <select name="workload" aria-label="Replay"><option>mixed</option><option>paragraph</option></select>
        <button disabled>Run once</button>
      </form>
      <pre role="status"></pre><div id="editor"></div>
      <script type="module" src="/memory.js"></script>`);
  } else if (pathname === '/input-clock.js') {
    response.writeHead(200, {'content-type': 'text/javascript'}).end(clock);
  } else if (pathname === '/memory.js') {
    response.writeHead(200, {'content-type': 'text/javascript'}).end(memory.outputFiles[0].contents);
  } else if (pathname === '/demo') {
    response.writeHead(200, {'content-type': 'text/html; charset=utf-8'}).end(`<!doctype html>
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Mausmark · Edit replay</title>
      <style>body{max-width:48rem;margin:2rem auto;font:16px system-ui}.cm-editor{height:45vh;border:1px solid}</style>
      <div id="editor"></div><pre id="stats"></pre>
      <select id="size" aria-label="Sample size"><option value="10000">10 kB</option><option value="100000">100 kB</option><option value="1000000">1 MB</option><option value="4000000">4 MB</option></select>
      <select id="workload" aria-label="Replay"><option value="mixed">Mixed writing</option><option value="paragraph">Paragraph only</option></select>
      <button>Compare with Lezer</button><pre id="results"></pre>
      <script type="module">
        import {createDemo} from './demo.js';
        const demo = await createDemo({parent: editor, onEdit: s => stats.textContent = JSON.stringify(s,null,2)});
        size.onchange = () => { demo.loadDocument(Number(size.value)); results.textContent = ''; };
        workload.onchange = () => { results.textContent = ''; };
        document.querySelector('button').onclick = async function() {
          this.disabled = size.disabled = workload.disabled = true;
          results.textContent = 'Replaying…';
          try { results.textContent = JSON.stringify(await demo.compare(workload.value),null,2); }
          catch (error) { results.textContent = error.message; }
          finally { this.disabled = size.disabled = workload.disabled = false; }
        };
      </script>`);
  } else if (pathname === '/demo.js') {
    build({entryPoints: [fileURLToPath(new URL('demo.js', editor))], bundle: true, format: 'esm', write: false})
      .then(result => response.writeHead(200, {'content-type': 'text/javascript'}).end(result.outputFiles[0].contents))
      .catch(() => response.writeHead(500).end());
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
