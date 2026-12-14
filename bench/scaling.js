import {defineLanguageFacet, ensureSyntaxTree, Language, syntaxTree} from '@codemirror/language';
import {EditorState} from '@codemirror/state';
import {parser as markdown} from '@lezer/markdown';
import {createReuseAdapter, reuseTransactions} from '../reuse.js';

const paragraph = 'An identical paragraph with café and 🙂 inside.';
const unit = `${paragraph}\n\n`;
const prefix = '# Scaling\n\n';
const inserted = 'é';
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

function checkTree(actual, expected) {
  const a = actual.cursor(), b = expected.cursor();
  do {
    if (a.name !== b.name || a.from !== b.from || a.to !== b.to)
      throw new Error(`Scaling tree mismatch: ${a.name} at ${a.from} versus ${b.name} at ${b.from}.`);
    const next = b.next();
    if (a.next() !== next) throw new Error('Scaling trees have different numbers of nodes.');
    if (!next) return;
  } while (true);
}

// No view or scrolling: this experiment isolates updating an already parsed tree.
export async function runScaling(engine, progress) {
  const output = [
    'Same insertion in identical blank-line-delimited paragraphs; 21 samples per cell.',
    'Counts are per splice, not per document. Time is the median state update with',
    'the local reparse and splice, in microseconds.',
    'Paragraphs  Position  Layout     Bytes  UTF16  Scanned  Copied  Shifted  Update μs',
  ];
  const expectedBlock = paragraph.replace('identical', `iden${inserted}tical`);
  const bytes = new TextEncoder().encode(expectedBlock).length;
  for (const count of [100, 1000, 10000]) {
    progress(`Measuring ${count.toLocaleString()} paragraphs…`);
    await new Promise(resolve => requestAnimationFrame(resolve));
    const source = prefix + unit.repeat(count) + 'End.';
    const layouts = [false, true].map(balance => {
      let sample;
      const parser = createReuseAdapter(engine, {balance, record(result) { sample = result; }});
      const language = new Language(defineLanguageFacet(), parser);
      const state = EditorState.create({doc: source, extensions: [reuseTransactions, language]});
      if (!ensureSyntaxTree(state, source.length, 30000)) throw new Error('Incomplete initial scaling tree.');
      // Publish any tree completed by ensureSyntaxTree before branching edits.
      const ready = state.update({}).state;
      if (syntaxTree(ready).length !== source.length) throw new Error('Incomplete initial editor state.');
      return {name: balance ? 'balanced' : 'original', state: ready, sample: () => sample, times: []};
    });
    for (const [position, index] of [['top', 0], ['middle', Math.floor(count / 2)], ['bottom', count - 1]]) {
      const from = prefix.length + index * unit.length + paragraph.indexOf('tical');
      const changes = {from, insert: inserted};
      const expected = markdown.parse(source.slice(0, from) + inserted + source.slice(from));
      for (const layout of layouts) {
        layout.times.length = 0;
        checkTree(syntaxTree(layout.state.update({changes}).state), expected);
      }
      for (let round = 0; round < 21; round++) {
        for (let step = 0; step < layouts.length; step++) {
          const layout = layouts[(step + round) % layouts.length];
          const start = performance.now();
          syntaxTree(layout.state.update({changes}).state);
          const elapsed = performance.now() - start;
          const sample = layout.sample();
          if (sample.path !== 'paragraph' || sample.bytesReparsed !== bytes || sample.unitsConverted !== expectedBlock.length)
            throw new Error(`Unexpected work at ${count}/${position}/${layout.name}: ${JSON.stringify(sample)}`);
          layout.times.push(elapsed * 1000);
        }
      }
      for (const layout of layouts) {
        const sample = layout.sample();
        const values = [count, position, layout.name, bytes, expectedBlock.length, sample.scannedEntries,
          sample.copiedEntries, sample.shiftedEntries, median(layout.times).toFixed(2)];
        const widths = [10, 8, 9, 5, 6, 8, 7, 8, 9];
        output.push(values.map((value, i) => String(value).padStart(widths[i])).join(' '));
      }
    }
  }
  return output.join('\n');
}
