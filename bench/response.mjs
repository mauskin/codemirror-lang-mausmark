function distribution(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const quantile = p => sorted[Math.ceil(sorted.length * p) - 1];
  const over = threshold => sorted.filter(ms => ms > threshold).length;
  const n = sorted.length;
  return {n, median: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
    p95: quantile(.95), p99: quantile(.99), max: sorted[n - 1],
    over16_7: over(16.7), over50: over(50), over100: over(100)};
}

export function responseSamples({run, events, frames}) {
  if (!events?.length || events.length !== run.edits || !frames?.length ||
      frames.some((t, i) => !Number.isFinite(t) || (i && t < frames[i - 1])) ||
      frames[0] >= events[0].due || frames.at(-1) !== events.at(-1).frame)
    throw new Error('Missing input or animation frames');
  const gaps = [];
  for (let i = 1; i < frames.length; i++) {
    if (frames[i] >= events[0].due) gaps.push(frames[i] - frames[i - 1]);
  }
  const inputs = events.map(({index, group, due, sent, start, end, frame}, i) => {
    if (![due, sent, start, end, frame].every(Number.isFinite) || index !== i ||
        Math.abs(due - events[0].due - i * run.cadence) > .01 ||
        sent < due || start < sent - 1 || end < start || frame < end || !frames.includes(frame) ||
        (i && start < events[i - 1].end)) throw new Error(`Invalid timestamps at input ${i}`);
    return {trial: run.trial, index, group, previous: events[i - 1]?.group,
      workerDelay: sent - due, delay: start - due, dispatch: end - start, latency: frame - due};
  });
  return {run, inputs, gaps};
}

export function compareResponse(runs) {
  const first = runs[0].run;
  const result = {size: first.size, bytes: first.bytes, warnings: []};
  for (const [i, {run, inputs}] of runs.entries()) {
    if (run.bytes !== first.bytes || run.browser !== first.browser || run.size !== first.size ||
        inputs.some((item, j) => item.group !== runs[0].inputs[j].group)) throw new Error('Unmatched replays');
    if (i % 2 && runs[i - 1].run.undoDepth !== run.undoDepth)
      result.warnings.push(`Trial ${run.trial}: undo depth mismatch`);
    if (inputs.some(item => item.workerDelay > 10)) result.warnings.push(`Trial ${run.trial}: worker delay >10 ms`);
  }
  for (const parser of ['Lezer', 'Mausmark']) {
    const sessions = runs.filter(r => r.run.parser === parser);
    const inputs = sessions.flatMap(s => s.inputs);
    const metrics = rows => Object.fromEntries(['workerDelay', 'delay', 'dispatch', 'latency']
      .map(key => [key, distribution(rows.map(row => row[key]))]));
    const groups = [...new Set(inputs.map(item => item.group))];
    result[parser] = {
      ...metrics(inputs),
      frameGaps: distribution(sessions.flatMap(s => s.gaps)),
      byGroup: Object.fromEntries(groups.map(group => [group, metrics(inputs.filter(row => row.group === group))])),
      afterGroup: Object.fromEntries(groups.filter(group => inputs.some(row => row.previous === group))
        .map(group => [group, metrics(inputs.filter(row => row.previous === group))])),
      byTrial: sessions.map(s => ({trial: s.run.trial, ...metrics(s.inputs), frameGaps: distribution(s.gaps)})),
      slowest: [...inputs].sort((a, b) => b.latency - a.latency).slice(0, 10)
    };
  }
  return result;
}
