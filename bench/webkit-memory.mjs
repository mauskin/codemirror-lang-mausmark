import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {comparePairs, summarize} from './safari-memory.mjs';
import {compareResponse, responseSamples} from './response.mjs';

const port = process.env.PORT || '4173';
const args = process.argv.slice(2);
const reportOnly = args.includes('--report');
const timing = args.includes('--response');
const mode = timing ? 'response' : 'memory';
const pathArg = args.find(arg => !arg.startsWith('--'));
if (reportOnly && !pathArg) throw new Error('Specify the recording directory after --report');
const dir = pathArg ?? `dist/${mode}-${Date.now()}`;
const sizes = [10000, 100000, 1000000, 4000000];
const hash = data => createHash('sha256').update(data).digest('hex');
const command = (cmd, ...args) => execFileSync(cmd, args, {encoding: 'utf8'}).trim();
const save = (name, data) => writeFileSync(`${dir}/${name}.json`, JSON.stringify(data, null, 2) + '\n');

async function asset(path) {
  const res = await fetch(`http://127.0.0.1:${port}/${path}`);
  if (!res.ok) throw new Error(`Start npm run bench:editor first (${path}: ${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

const binary = `${dir}/webkit-memory`;
if (!reportOnly) {
  const bundle = await asset('memory.js');
  if (!bundle.includes('window.memoryReplay')) throw new Error('Restart npm run bench:editor');
  mkdirSync(dir, {recursive: true});
  const environment = {
    mode, clock: timing ? hash(await asset('input-clock.js')) : undefined,
    macOS: command('sw_vers', '-productVersion'), model: command('sysctl', '-n', 'hw.model'),
    chip: command('sysctl', '-n', 'machdep.cpu.brand_string'), ram: command('sysctl', '-n', 'hw.memsize'),
    webkit: command('plutil', '-extract', 'CFBundleVersion', 'raw', '/System/Library/Frameworks/WebKit.framework/Resources/Info.plist'),
    revision: command('git', 'rev-parse', 'HEAD'), bundle: hash(bundle), wasm: hash(await asset('mausmark.wasm')),
    runner: hash(readFileSync('bench/webkit-memory.m')), lock: hash(readFileSync('package-lock.json'))
  };
  const metadata = `${dir}/environment.json`;
  if (!existsSync(metadata)) save('environment', environment);
  else if (JSON.stringify(JSON.parse(readFileSync(metadata))) !== JSON.stringify(environment))
    throw new Error('Environment changed. Use a new output directory.');
  command('clang', '-fobjc-arc', '-framework', 'Cocoa', '-framework', 'WebKit', 'bench/webkit-memory.m', '-o', binary);
  console.log(`Writing WebKit recordings to ${dir}`);
}
const results = [], report = [];
for (const size of sizes) {
  for (let trial = 1; trial <= 10; trial++) {
    const parser = [0, 1].includes(trial % 4) ? 'Lezer' : 'Mausmark';
    const file = `${dir}/${size}-${String(trial).padStart(2, '0')}-${parser}.json`;
    const capture = !reportOnly && !existsSync(file);
    const path = capture ? `${file}.partial` : file;
    if (capture) {
      const fd = openSync(path, 'w');
      try {
        execFileSync(binary, [port, String(size), String(trial), mode],
          {stdio: ['ignore', fd, 'inherit'], timeout: timing ? 0 : 95000});
      } finally {
        closeSync(fd);
      }
    }
    const data = JSON.parse(readFileSync(path));
    const summary = timing ? responseSamples(data) : summarize(data);
    const {run, sampleCounts} = summary;
    const expected = ['script', 'rendering-frame', 'memory'].map(t => `timeline-record-type-${t}`);
    const types = data.recording?.instrumentTypes;
    if (run.size !== size || run.trial !== trial || run.parser !== parser || run.workload !== 'mixed' ||
        run.edits !== 100 || run.cadence !== 50 || run.viewport.join() !== '756,385' ||
        run.bytes < size || run.bytes > size + 500 || !run.undoDepth)
      throw new Error(`Unexpected replay: ${path}`);
    if (!timing && (types.length !== expected.length || expected.some(t => !types.includes(t)) ||
        data.recording.records.some(r => /heap-allocations|type-cpu/.test(r.type)) ||
        (parser === 'Mausmark') !== (summary.wasmCapacityBytes.edited > 0) ||
        Object.values(sampleCounts).some(n => n < 4) || sampleCounts.editing < 8))
      throw new Error(`Unexpected recording: ${path}`);
    if (capture) renameSync(path, file);
    results.push(summary);
    if (!reportOnly) console.log(`${results.length}/40 ${file}`);
  }
  if (timing) {
    const row = compareResponse(results.slice(-10));
    report.push(row);
    for (const warning of row.warnings) console.warn(warning);
    for (const parser of ['Lezer', 'Mausmark'])
      console.log(`${size} ${parser} scheduled to next frame (ms)`, row[parser].latency);
    continue;
  }
  const row = comparePairs(results.slice(-10));
  report.push(row);
  const mib = metric => (metric.median / 1048576).toFixed(1);
  console.log(`${size} bytes, median peak above baseline (MiB): Lezer ${mib(row.lezer.totalBytes.peakMinusBaseline)}, ` +
    `Mausmark ${mib(row.mausmark.totalBytes.peakMinusBaseline)}; median paired reduction: ` +
    (row.peakReduction ? `${row.peakReduction.median.toFixed(1)}%` : 'undefined'));
  for (const warning of row.warnings) console.warn(warning);
}
save('runs', results);
save('summary', report);
