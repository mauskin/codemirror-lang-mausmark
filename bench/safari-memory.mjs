import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

function median(values) {
  values.sort((a, b) => a - b);
  const i = Math.floor(values.length / 2);
  return (values[i] + values[values.length - 1 - i]) / 2;
}

export function summarize({recording}) {
  const prefix = 'cm-memory:';
  const markers = recording?.markers?.filter(m => m.details?.startsWith?.(prefix))
    .map(m => ({...JSON.parse(m.details.slice(prefix.length)), time: m.time}));
  if (markers?.map(m => m.phase).join() !== 'baseline,open,edit,idle,end' ||
      markers.some((m, i) => !Number.isFinite(m.time) || (i && m.time <= markers[i-1].time)))
    throw new Error('Expected one complete /memory replay. Enable JavaScript & Events and record from before Run once.');
  const [baseline, open, edit, idle, end] = markers;
  const samples = recording.records.filter(r => r.type === 'timeline-record-type-memory');
  function window(name, start, stop) {
    const rows = samples.filter(r => r.timestamp >= start && r.timestamp < stop);
    if (rows.length < 2) throw new Error(`Insufficient ${name} samples. Enable Memory and repeat the recording.`);
    return rows.map(({categories}) => {
      if (!categories.some(c => c.type === 'javascript') ||
          categories.some(c => !Number.isFinite(c.size) || c.size < 0))
        throw new Error('Invalid Safari memory categories');
      return {
        total: categories.reduce((sum, c) => sum + c.size, 0),
        jsAndJit: categories.reduce((sum, c) => sum + (['javascript', 'jit'].includes(c.type) ? c.size : 0), 0)
      };
    });
  }
  if (end.time - idle.time < 3) throw new Error('Incomplete idle period');
  const phases = {
    baseline: window('baseline', baseline.time, open.time),
    opening: window('opening', open.time, edit.time),
    editing: window('editing', edit.time, idle.time),
    idle: window('idle', idle.time, end.time - 3),
    settled: window('settled', end.time - 3, end.time)
  };
  function metrics(key) {
    const values = phase => phases[phase].map(row => row[key]);
    const base = median(values('baseline')), settled = median(values('settled'));
    const peak = Math.max(...values('opening'), ...values('editing'), ...values('idle'), ...values('settled'));
    return {baseline: base, openingPeak: Math.max(...values('opening')), editingPeak: Math.max(...values('editing')),
      sessionPeak: peak, settled, peakMinusBaseline: peak - base, settledMinusBaseline: settled - base};
  }
  const {time, phase, wasmBytes, ...run} = end;
  const collections = recording.records.filter(r => r.eventType === 'garbage-collected' &&
    r.startTime >= open.time && r.startTime < end.time);
  const durations = collections.map(r => (r.endTime - r.startTime) * 1000);
  if (durations.some(ms => !Number.isFinite(ms) || ms < 0)) throw new Error('Invalid GC interval');
  const times = samples.map(r => r.timestamp).filter(t => t >= baseline.time && t < end.time);
  times.sort((a, b) => a - b);
  times.push(end.time);
  return {run, editingSeconds: idle.time - edit.time,
    maxSampleGap: Math.max(...times.map((t, i) => t - (i ? times[i-1] : baseline.time))),
    memoryPressure: recording.memoryPressureEvents?.length ?? 0,
    gc: {count: collections.length, full: collections.filter(r => r.details?.type === 'full').length,
      totalMs: durations.reduce((sum, ms) => sum + ms, 0), longestMs: Math.max(0, ...durations)},
    sampleCounts: Object.fromEntries(Object.entries(phases).map(([k, v]) => [k, v.length])),
    totalBytes: metrics('total'), jsAndJitBytes: metrics('jsAndJit'),
    wasmCapacityBytes: {opened: edit.wasmBytes, edited: idle.wasmBytes, settled: wasmBytes}};
}

function range(values) {
  return {min: Math.min(...values), median: median(values), max: Math.max(...values)};
}

// Each adjacent pair ran the same fixture, alternating which parser ran first.
export function comparePairs(runs) {
  const ordered = [...runs].sort((a, b) => a.run.trial - b.run.trial);
  const lezer = [], mausmark = [], warnings = [];
  if (!ordered.length || ordered.length % 2) throw new Error('Incomplete pairs');
  const first = ordered[0].run;
  const baseline = median(ordered.map(r => r.totalBytes.baseline));
  for (const [i, result] of ordered.entries()) {
    const {run} = result;
    if (run.trial !== i + 1 || run.parser !== (i % 4 === 0 || i % 4 === 3 ? 'Lezer' : 'Mausmark') ||
        ['size', 'bytes', 'browser', 'workload', 'cadence', 'edits'].some(k => run[k] !== first[k]) ||
        run.viewport.join() !== first.viewport.join())
      throw new Error(`Mismatched or missing trial ${i + 1}`);
    const warn = message => warnings.push(`Trial ${run.trial}: ${message}`);
    if (Math.abs(result.totalBytes.baseline - baseline) > baseline * 0.25) warn('baseline differs by >25%');
    if (result.maxSampleGap > 0.8) warn(`sample gap ${result.maxSampleGap.toFixed(2)} s`);
    if (result.memoryPressure) warn('memory pressure reported');
    if (i % 2 && run.undoDepth !== ordered[i-1].run.undoDepth) warn('undo depth differs within pair');
    (run.parser === 'Lezer' ? lezer : mausmark).push(result);
  }
  function stats(list) {
    const stats = {};
    for (const name of ['totalBytes', 'jsAndJitBytes', 'wasmCapacityBytes', 'gc']) {
      stats[name] = Object.fromEntries(Object.keys(list[0][name]).map(k => [k, range(list.map(r => r[name][k]))]));
    }
    return stats;
  }
  const pairs = lezer.map((l, i) => {
    const m = mausmark[i];
    const reduction = key => {
      const base = l.totalBytes[key];
      return base > 0 ? 100 * (1 - m.totalBytes[key] / base) : null;
    };
    return {lezerTrial: l.run.trial, mausmarkTrial: m.run.trial,
      peakReduction: reduction('peakMinusBaseline'), settledReduction: reduction('settledMinusBaseline')};
  });
  const reductions = key => pairs.every(p => p[key] !== null) ? range(pairs.map(p => p[key])) : null;
  return {size: first.size, bytes: first.bytes, lezer: stats(lezer), mausmark: stats(mausmark),
    peakReduction: reductions('peakReduction'), settledReduction: reductions('settledReduction'), pairs, warnings};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error('Usage: node bench/safari-memory.mjs recording.json [...]');
    process.exitCode = 1;
  }
  for (const file of files) {
    try {
      const result = summarize(JSON.parse(await readFile(file, 'utf8')));
      console.log(JSON.stringify({file, ...result}));
    } catch (error) {
      console.error(`${file}: ${error.message}`);
      process.exitCode = 1;
    }
  }
}
