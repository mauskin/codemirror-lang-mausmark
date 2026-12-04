import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parser as markdown} from '@lezer/markdown';
import {createParser} from 'mausmark';
import {createDirectAdapter} from '../bench/direct.js';
import {createBorrowedEngine} from '../bench/borrowed.js';

const bytes = await readFile(new URL('./mausmark.wasm', import.meta.resolve('mausmark')));
const {instance} = await WebAssembly.instantiate(bytes, {});
const engines = [await createParser(), createBorrowedEngine(instance)];
const texts = [
  '🙂 **God** *word*',
  '# Replay\n\n```\nplain text\n```',
  '# Replay\n\n```\nplain text\n``',
  // Overflow the position field and endIndex field independently.
  `A${'b'.repeat(65536)} *word*`,
  '*a* '.repeat(5500).trimEnd(),
  'Short **paragraph**.\n\n'.repeat(6000),
];
for (const [i, source] of texts.entries()) {
  test(`direct tree ${i + 1}: ranges and ownership across parses`, () => {
    const reference = markdown.parse(source);
    for (const engine of engines) {
      const parser = createDirectAdapter(engine, () => {});
      const tree = parser.parse(source);
      parser.parse('# Replacement');
      const a = tree.cursor(), b = reference.cursor();
      for (;;) {
        assert.equal(a.name, b.name);
        assert.equal(a.from, b.from);
        assert.equal(a.to, b.to);
        const more = b.next();
        assert.equal(a.next(), more);
        if (!more) break;
      }
    }
  });
}
