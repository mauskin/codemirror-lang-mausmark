import {parser as markdown} from '@lezer/markdown';
import {TreeBuffer} from '@lezer/common';
import {createCompactAdapter} from '../compact.js';
import {createDirectAdapter} from './direct.js';

export function verify(tree, reference) {
  const actual = tree.cursor(), expected = reference.cursor();
  let nodes = 0;
  for (;;) {
    if (actual.name !== expected.name || actual.from !== expected.from || actual.to !== expected.to)
      throw new Error(`Tree mismatch: ${actual.name}[${actual.from},${actual.to}) vs ${expected.name}[${expected.from},${expected.to}).`);
    nodes++;
    const more = expected.next();
    if (actual.next() !== more) throw new Error('Trees have different node counts.');
    if (!more) return nodes;
  }
}

// Counts backing storage (including any unused tail), not total heap usage.
function packedBytes(root) {
  const buffers = new Set(), stack = [root];
  let bytes = 0;
  while (stack.length) {
    const tree = stack.pop();
    if (tree instanceof TreeBuffer) {
      const backing = tree.buffer.buffer;
      if (!buffers.has(backing)) { buffers.add(backing); bytes += backing.byteLength; }
    } else {
      for (const child of tree.children) stack.push(child);
    }
  }
  return bytes;
}

// Input and WASM are ready before timing. No viewport, transaction, DOM, or
// fragment reuse: this measures returning a complete, navigable Lezer tree.
export function measureProduction(source, owned, borrowed) {
  const options = [
    ['Postorder / owned', createCompactAdapter, owned],
    ['Preorder / owned', createDirectAdapter, owned],
    ['Preorder / borrowed', createDirectAdapter, borrowed],
  ];
  const reference = markdown.parse(source);
  const variants = options.map(([name, adapter, engine]) => {
    return {name, parser: adapter(engine), timings: []};
  });
  let nodes;
  for (const variant of variants) {
    const tree = variant.parser.parse(source);
    // Overwrite the WASM arena before walking the old Lezer tree.
    variant.parser.parse('# Different document');
    nodes = verify(tree, reference);
    variant.packedBytes = packedBytes(tree);
  }
  // Rotate first position and reverse order on alternate cycles. Six rounds
  // cover all orderings, including warm-up.
  for (let round = 0; round < 24; round++) {
    const reversed = Math.floor(round / 3) % 2 === 1;
    for (let step = 0; step < 3; step++) {
      const variant = variants[(round + (reversed ? 2 - step : step)) % 3];
      const start = performance.now();
      const tree = variant.parser.parse(source);
      const total = performance.now() - start;
      if (tree.length !== source.length) throw new Error('Incomplete timed tree.');
      if (round >= 6) variant.timings.push(total);
    }
  }
  const lines = [`${nodes.toLocaleString()} matching editor nodes; 18 warmed samples per variant (median ms).`,
    'Layout / input         Complete tree    Packed KiB'];
  for (const variant of variants) {
    const times = variant.timings.sort((a, b) => a - b);
    lines.push(variant.name.padEnd(23) + ((times[8] + times[9]) / 2).toFixed(3).padStart(13) +
      (variant.packedBytes / 1024).toFixed(1).padStart(14));
  }
  return lines.join('\n');
}
