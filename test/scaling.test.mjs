import test from 'node:test';
import assert from 'node:assert/strict';
import {defineLanguageFacet, Language, syntaxTree} from '@codemirror/language';
import {EditorState} from '@codemirror/state';
import {createParser} from 'mausmark';
import {createCompactAdapter} from '../compact.js';
import {createReuseAdapter, reuseTransactions} from '../reuse.js';

const engine = await createParser();
const fresh = createCompactAdapter(engine, () => {});
const target = 'A distinctive paragraph with several words inside.';

function nodes(tree) {
  const result = [];
  tree.iterate({enter(node) { result.push([node.name, node.from, node.to]); }});
  return result;
}

function run(count, index, balance) {
  const blocks = Array.from({length: count}, () => 'Ordinary paragraph with some words.');
  blocks[index] = target;
  const doc = blocks.join('\n\n');
  const samples = [];
  const parser = createReuseAdapter(engine, sample => samples.push(sample), {balance});
  const language = new Language(defineLanguageFacet(), parser);
  let state = EditorState.create({doc, extensions: [reuseTransactions, language]});
  assert.deepEqual(nodes(syntaxTree(state)), nodes(fresh.parse(doc)));
  const result = [];
  for (let i = 0; i < 6; i++) {
    const text = state.doc.toString();
    const word = text.indexOf(i % 2 ? 'sevéeral' : 'several');
    assert.notEqual(word, -1);
    const pos = word + 3;
    const changes = i % 2
      ? {from: pos, to: pos + 1}
      : {from: pos, insert: 'é'};
    samples.length = 0;
    state = state.update({changes}).state;
    assert.deepEqual(nodes(syntaxTree(state)), nodes(fresh.parse(state.doc.toString())));
    assert.equal(samples.length, 1);
    assert.equal(samples[0].path, 'paragraph');
    result.push(samples[0]);
  }
  return result;
}

test('balanced reuse preserves ranges and bounds splice work across positions and sizes', () => {
  for (const fraction of [0, 0.5, 1]) {
    const small = run(128, Math.floor(127 * fraction), true);
    const balanced = run(2048, Math.floor(2047 * fraction), true);
    const unbalanced = run(2048, Math.floor(2047 * fraction), false);
    for (let i = 0; i < balanced.length; i++) {
      for (const key of ['scannedEntries', 'copiedEntries']) {
        assert.ok(Number.isFinite(small[i][key]) && small[i][key] >= 0, key);
        assert.ok(Number.isFinite(balanced[i][key]) && balanced[i][key] >= 0, key);
        assert.ok(Number.isFinite(unbalanced[i][key]) && unbalanced[i][key] >= 0, key);
        assert.ok(balanced[i][key] < 512, `${key} should remain bounded on the large fixture`);
        assert.ok(balanced[i][key] <= small[i][key] * 8 + 128, `${key} growth`);
      }
      assert.equal(balanced[i].bytesReparsed, unbalanced[i].bytesReparsed);
      assert.equal(balanced[i].unitsConverted, unbalanced[i].unitsConverted);
    }
    const balancedWork = balanced.reduce((sum, s) => sum + s.scannedEntries + s.copiedEntries, 0);
    const unbalancedWork = unbalanced.reduce((sum, s) => sum + s.scannedEntries + s.copiedEntries, 0);
    assert.ok(balancedWork < unbalancedWork, `balanced work at fraction ${fraction}`);
  }
});
