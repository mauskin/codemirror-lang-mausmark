import test from 'node:test';
import assert from 'node:assert/strict';
import {EditorState} from '@codemirror/state';
import {ensureSyntaxTree} from '@codemirror/language';
import {parser as markdown} from '@lezer/markdown';
import {createParser, ParseMode} from 'mausmark';
import {createCompactAdapter} from '../compact.js';
import {mausmark} from '../index.js';
import {checkTree, edits, note} from '../bench/demo.js';

for (const workload of ['mixed', 'paragraph']) {
  test(`${workload} replay matches a fresh Markdown tree after every edit`, async () => {
    const doc = note(10000);
    const steps = edits(doc, workload);
    assert.equal(steps.length, 100);
    const engine = await createParser();
    let largest = 0;
    const parser = {parse(text, mode) {
      largest = Math.max(largest, text.length);
      return engine.parse(text, mode);
    }};
    let state = EditorState.create({doc, extensions: mausmark({parser})});
    largest = 0;
    for (const [i, {group, changes}] of steps.entries()) {
      state = state.update({changes}).state;
      const expected = markdown.parse(state.doc.toString());
      checkTree(expected, ensureSyntaxTree(state, state.doc.length, 1000), 'Mausmark', `edit ${i + 1} (${group})`);
    }
    assert.ok(largest < doc.length / 2, `unexpected full replay parse: ${largest}`);
    if (workload === 'paragraph') assert.equal(state.doc.toString(), doc);
    else assert.match(state.doc.toString(), /## Trip home\n\n- Check tide\n- Call crew \[map\]\(chart.md\)\n\n```js\nwind = 15\n```\n\n## Log entry/);
  });
}

test('range expands past changed anchors on either side of the edit', async () => {
  const engine = await createParser();
  for (const [doc, edit] of [
    ['Start\n\nLeft\n\nPlain\n\nRight\n\n-->\n\nNext\n\nEnd', text => ({from: text.indexOf('Plain'), insert: '<!--'})],
    ['Start\n\nLeft\n\nPlain\n\nRight\n\nNext\n\nEnd', text => ({from: text.indexOf('Plain') - 1, to: text.indexOf('Plain'), insert: 'x'})]
  ]) {
    const calls = [];
    const parser = {parse(text, mode) { calls.push(text); return engine.parse(text, mode); }};
    const state = EditorState.create({doc, extensions: mausmark({parser})});
    calls.length = 0;
    const updated = state.update({changes: edit(doc)}).state;
    checkTree(markdown.parse(updated.doc.toString()), ensureSyntaxTree(updated, updated.doc.length), 'Range', 'after expansion');
    assert.ok(calls.length >= 2);
    assert.ok(calls.at(-1).length > calls[0].length);
    assert.ok(calls.at(-1).length < updated.doc.length);
  }
});

test('unterminated fence falls back rather than keeping stale paragraphs', async () => {
  const doc = note(10000);
  const engine = await createParser();
  const calls = [];
  const parser = {parse(text, mode) { calls.push(text); return engine.parse(text, mode); }};
  const state = EditorState.create({doc, extensions: mausmark({parser})});
  calls.length = 0;
  const from = doc.indexOf('We mark');
  const next = state.update({changes: {from, insert: '```\n'}}).state;
  checkTree(markdown.parse(next.doc.toString()), ensureSyntaxTree(next, next.doc.length, 1000), 'Range', 'after fence');
  assert.equal(calls.at(-1), next.doc.toString());
});

test('opening a large note reuses one small arena and supports edits across the seam', async () => {
  const engine = await createParser();
  const calls = [];
  const parser = {parse(text, mode) { calls.push(text); return engine.parse(text, mode); }};
  const doc = note(250000);
  let state = EditorState.create({doc, extensions: mausmark({parser})});
  const tree = ensureSyntaxTree(state, doc.length, 1000);
  checkTree(markdown.parse(doc), tree, 'Mausmark', 'chunked open');
  assert.ok(calls.length > 1 && calls.every(text => text.length <= 65536));
  assert.equal(calls.join(''), doc);
  const seam = calls[0].length;
  for (const changes of [{from: seam - 2, to: seam}, {from: seam - 2, insert: '\n\n'}]) {
    state = state.update({changes}).state;
    checkTree(markdown.parse(state.doc.toString()), ensureSyntaxTree(state, state.doc.length, 1000), 'Mausmark', 'seam edit');
  }
});

test('blank lines and apparent headings inside open containers do not end a chunk', async () => {
  const parser = await createParser();
  const reference = createCompactAdapter(parser, {dialect: ParseMode.COMMONMARK | ParseMode.NO_TABLE});
  const contents = 'Looks like prose.\n\n# Still inside\n\n'.repeat(2400);
  for (const block of ['```\n' + contents + '```', '<!--\n' + contents + '-->', '~~~\n' + contents,
    '- start\n\n' + '  nested item\n\n'.repeat(5000), 'a'.repeat(140000)]) {
    const doc = block + '\n\n' + note(110000);
    const state = EditorState.create({doc, extensions: mausmark({parser})});
    checkTree(reference.parse(doc), ensureSyntaxTree(state, doc.length, 1000), 'Mausmark', 'container');
  }
});
