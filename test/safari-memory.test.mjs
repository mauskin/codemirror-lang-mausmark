import test from 'node:test';
import assert from 'node:assert/strict';
import {comparePairs, summarize} from '../bench/safari-memory.mjs';

function fixture() {
  const markers = ['baseline', 'open', 'edit', 'idle', 'end'].map((phase, i) => ({
    time: [0, 3, 6, 11, 17][i],
    details: 'cm-memory:' + JSON.stringify({phase, parser: 'Mausmark', wasmBytes: i * 65536})
  }));
  const records = Array.from({length: 35}, (_, i) => ({
    type: 'timeline-record-type-memory', timestamp: i / 2,
    categories: [{type: 'javascript', size: i}, {type: 'jit', size: 2},
      {type: 'page', size: i === 12 ? 90 : i === 22 ? 100 : 10}]
  }));
  return {recording: {markers, records}};
}

test('Safari samples use half-open phases and exclude WASM capacity from totals', () => {
  const result = summarize(fixture());
  assert.deepEqual(result.sampleCounts, {baseline: 6, opening: 6, editing: 10, idle: 6, settled: 6});
  assert.deepEqual(result.totalBytes, {baseline: 14.5, openingPeak: 23, editingPeak: 104,
    sessionPeak: 124, settled: 42.5, peakMinusBaseline: 109.5, settledMinusBaseline: 28});
  assert.equal(result.jsAndJitBytes.editingPeak, 23);
  assert.equal(result.wasmCapacityBytes.opened, 131072);
});

test('reject incomplete, combined and unsampled recordings', () => {
  const {recording} = fixture();
  assert.throws(() => summarize({recording: {...recording, records: []}}), /Enable Memory/);
  recording.markers.push(...recording.markers);
  assert.throws(() => summarize({recording}), /one complete/);
  recording.markers.length = 4;
  assert.throws(() => summarize({recording}), /one complete/);
});

test('GC events count from opening through idle and exclude setup and export', () => {
  const data = fixture();
  for (const startTime of [2, 3, 10, 16, 17]) {
    data.recording.records.push({eventType: 'garbage-collected', details: {type: startTime === 10 ? 'full' : 'partial'},
      startTime, endTime: startTime + 1/256});
  }
  assert.deepEqual(summarize(data).gc, {count: 3, full: 1, totalMs: 3000/256, longestMs: 1000/256});
});

test('paired reductions use trial order, flag outliers and keep all runs', () => {
  const runs = ['Lezer', 'Mausmark', 'Mausmark', 'Lezer'].map((parser, i) => {
    const result = summarize(fixture());
    Object.assign(result.run, {trial: i+1, parser, viewport: [756, 385], undoDepth: i ? 4 : 5});
    result.totalBytes.peakMinusBaseline = [100, 25, 30, 50][i];
    return result;
  });
  runs[2].totalBytes.baseline = 50;
  const result = comparePairs(runs.toReversed());
  assert.deepEqual(result.peakReduction, {min: 40, median: 57.5, max: 75});
  assert.equal(result.mausmark.totalBytes.baseline.max, 50);
  assert.equal(result.warnings.length, 2);
  assert.throws(() => comparePairs(runs.slice(0, 3)), /Incomplete/);
  runs[0].run.trial = 2;
  assert.throws(() => comparePairs(runs), /missing trial/);
});
