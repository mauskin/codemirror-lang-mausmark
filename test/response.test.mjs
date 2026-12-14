import test from 'node:test';
import assert from 'node:assert/strict';
import {compareResponse, responseSamples} from '../bench/response.mjs';

function fixture(parser, trial) {
  return {
    run: {parser, trial, edits: 3, size: 10000, bytes: 10119, cadence: 50, undoDepth: 4},
    frames: [30, 45, 60, 170],
    events: [
      {index: 0, group: 'Prose', due: 50, sent: 51, start: 52, end: 53, frame: 60},
      {index: 1, group: 'Paste', due: 100, sent: 101, start: 102, end: 160, frame: 170},
      {index: 2, group: 'Deletion', due: 150, sent: 150, start: 162, end: 164, frame: 170}
    ]
  };
}

test('one frame can serve multiple edits; the following input retains its original deadline', () => {
  const l = responseSamples(fixture('Lezer', 1));
  const m = responseSamples(fixture('Mausmark', 2));
  assert.deepEqual(l.gaps, [15, 110]);
  const row = compareResponse([l, m]).Lezer;
  assert.equal(row.frameGaps.over100, 1);
  assert.equal(row.dispatch.over50, 1);
  assert.equal(row.latency.median, 20);
  assert.equal(row.latency.p95, 70);
  assert.equal(row.byGroup.Paste.dispatch.max, 58);
  assert.equal(row.afterGroup.Paste.delay.max, 12);
  assert.equal(row.slowest[0].index, 1);
});

test('reject missing input, drifting deadlines and frames before dispatch completes', () => {
  const sample = fixture('Lezer', 1);
  sample.events[1].frame = 60;
  assert.throws(() => responseSamples(sample), /Invalid timestamps/);
  sample.events[1].frame = 170;
  sample.events[1].due += 5;
  assert.throws(() => responseSamples(sample), /Invalid timestamps/);
  sample.events.pop();
  assert.throws(() => responseSamples(sample), /Missing input/);
});
