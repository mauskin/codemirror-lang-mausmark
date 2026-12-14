import test from 'node:test';
import assert from 'node:assert/strict';
import {defineLanguageFacet, DocInput, foldable, Language, syntaxTree} from '@codemirror/language';
import {EditorState} from '@codemirror/state';
import {createParser, Dialect, ParseMode} from 'mausmark';
import {parser as markdown, Table} from '@lezer/markdown';
import {createCompactAdapter} from '../compact.js';
import {createReuseAdapter, reuseTransactions} from '../reuse.js';

const engine = await createParser();
const compact = createCompactAdapter(engine);
const prefix = '# Verse 🙂\n\nRoses are red.\n\nViolets are blue.\n\n';
const suffix = '\n\nAfter *emphasis* and **strong**.\n\n---';

function nodes(tree) {
  const result = [];
  tree.iterate({enter(node) { result.push([node.name, node.from, node.to]); }});
  return result;
}

test('empty shortcut labels stay literal without suppressing valid adjacent links', () => {
  for (const text of ['[]\n\n[]: /uri', '[\n ]\n\n[\n ]: /uri', '[foo] \n[]\n\n[foo]: /url "title"',
    '![foo] \n[]\n\n[foo]: /url "title"', '[foo] and [](url) and [][ref] and [foo][]']) {
    assert.deepEqual(nodes(compact.parse(text)), nodes(markdown.parse(text)), text);
  }
  assert.equal(compact.parse('![ ] and [][] and *after*').toString(),
    'Document(Paragraph(Emphasis(EmphasisMark,EmphasisMark)))');
});

test('container markers, multiline fields and flattened image labels retain source spans', () => {
  const examples = ['>\n> foo\n>  \n', '  <!-- comment -->\n', '> <div>\n> foo',
    "> ```\n> a\n> b\n> ```", '- ```\n  b\n\n\n  ```', "[foo]: /url '\nline\n'\n",
    '[\nfoo\n]: /url', '🙂 ![foo *bar*][id] after **text**',
    '![foo ![bar](/url)](/url2)', '![[[foo](uri1)](uri2)](uri3)'];
  for (const text of examples) assert.deepEqual(nodes(compact.parse(text)), nodes(markdown.parse(text)), text);
  let calls = [];
  const counted = createCompactAdapter({parse(source, mode) {
    calls.push(source);
    return engine.parse(source, mode);
  }});
  counted.parse('![plain](url) and ![a *b*](url)');
  assert.deepEqual(calls, ['![plain](url) and ![a *b*](url)', 'x a *b*']);
});

test('CommonMark continuations and closing heading marks retain inline ranges', () => {
  for (const text of ['## *heading* ##  \n', '### ###\n', '> first\n> [next](<>)',
    'one\\\n     *two*', 'one  \n     two', 'aaa\n             bbb']) {
    assert.deepEqual(nodes(compact.parse(text)), nodes(markdown.parse(text)), text);
  }
});

test('code spans, hard breaks and HTML keep exact ranges alongside other inline markup', () => {
  const examples = ['🙂 *`x`* and `` a`b ``.', '` a\nb ` and `  `',
    '| Name | Value |\n|---|---|\n| code | `a\\|b` |',
    'one   \ntwo\\\nthree *words*', 'a <i>x</i> <!-- comment --> <?pi?>',
    '> 🙂 <!-- first\n> second --> <i\n> title="x"> *tail*',
    '<!-- block -->\n\n<?pi?>\n\n<div>\ncontent\n</div>\n\n# After'];
  let sample;
  const parser = createCompactAdapter(engine, {record(s) { sample = s; }});
  const reference = markdown.configure(Table);
  for (const text of examples) {
    assert.deepEqual(nodes(parser.parse(text)), nodes(reference.parse(text)), text);
    assert.equal(sample.unmapped, undefined, text);
  }
});

test('pipe tables keep exact ranges and folding through separator edits in both modes', () => {
  const source = '| A | 🙂 *B* | C |\n| :- | -: | - |\n|   | a\\|b | x |\n\nFollowing *paragraph*.';
  const reference = markdown.configure(Table);
  for (const mode of [Dialect.COMMONMARK, Dialect.MARKDOWN]) {
    // Outside tables the Mausmark dialect leaves \| as literal text.
    const prose = text => nodes(markdown.parse(text)).filter(([name]) =>
      mode === Dialect.COMMONMARK || name !== 'Escape');
    let sample;
    const parser = createCompactAdapter(engine, {dialect: mode, record(s) { sample = s; }});
    let state = EditorState.create({doc: source, extensions: new Language(defineLanguageFacet(), parser)});
    const check = () => {
      assert.deepEqual(nodes(syntaxTree(state)), nodes(reference.parse(state.doc.toString())));
      assert.equal(sample.unmapped, undefined);
      assert.deepEqual(foldable(state, 0, state.doc.line(1).to), {
        from: state.doc.line(1).to, to: state.doc.line(3).to
      });
    };
    check();
    const cell = source.indexOf('x |');
    state = state.update({changes: {from: cell, to: cell + 1, insert: '**🙂**'}}).state;
    check();
    const rule = state.doc.line(2);
    state = state.update({changes: {from: rule.from, to: rule.to, insert: 'not a rule'}}).state;
    assert.deepEqual(nodes(syntaxTree(state)), prose(state.doc.toString()));
    state = state.update({changes: {from: rule.from, to: state.doc.line(2).to, insert: rule.text}}).state;
    check();
    const disabled = createCompactAdapter(engine, {dialect: mode | ParseMode.NO_TABLE});
    assert.deepEqual(nodes(disabled.parse(source)), prose(source));
  }
});

test('compact traversal preserves nested ranges and checks entities within each text span', () => {
  const source = '# Title 🙂\n\nR&D and *outer **inner 🙂** end*.\n\n__Next__ & more.';
  assert.deepEqual(nodes(compact.parse(source)), nodes(markdown.parse(source)));
  let sample;
  const text = source + ' &amp; \\&amp; &#123; &#xAc;\n\n# After';
  const tree = createCompactAdapter(engine, {record(s) { sample = s; }}).parse(text);
  assert.equal(sample.unmapped, undefined);
  assert.deepEqual(nodes(tree), nodes(markdown.parse(text)));
  assert.equal(tree.topNode.lastChild.name, 'ATXHeading1');
});

test('reference definitions and indented code blocks map native fields and text slices', () => {
  const examples = ['[foo]: <a> "🙂 title"\n[bar]:\n  /b\n  (other)', '[a\nb]: /url', '[a]: <>',
    '    abc\n\n    ef\n', '    a\n  \n    b', '\tx\n\ty', '    ```\n    ```',
    '# 🙂\n\n    code\n\nFollowing *paragraph*.'];
  let sample;
  const parser = createCompactAdapter(engine, {record(s) { sample = s; }});
  for (const text of examples) {
    assert.deepEqual(nodes(parser.parse(text)), nodes(markdown.parse(text)), text);
    assert.equal(sample.unmapped, undefined, text);
  }
});

test('Setext headings, link metadata and nested labels cover their exact source ranges', () => {
  const examples = ['🙂 Title *word*\n=====', 'multi\nline\n  ---  ',
    '[a *b*](<url> "🙂 title")', '![alt](img.png)', '[](u)', '[x]()',
    '[a][label] and [b][] and [c]', '<a@b.co> and <https://a.test>', '*see [site](u)*'];
  let sample;
  const parser = createCompactAdapter(engine, {record(s) { sample = s; }});
  for (const text of examples) {
    assert.deepEqual(nodes(parser.parse(text)), nodes(markdown.parse(text)), text);
    assert.equal(sample.unmapped, undefined, text);
  }
});

test('mixed note retains exact nesting and UTF-16 ranges after editing each construct', () => {
  const parser = createReuseAdapter(engine);
  const language = new Language(defineLanguageFacet(), parser);
  let state = EditorState.create({doc: '# 🙂 Note\n\nFirst line\nsecond *word*.\n\n> - outer\n>   - inner\n\nVisit [site](https://a.test).\n\n```js\nfirst();\nnext();\n```\n\n## After',
    extensions: [reuseTransactions, language]});
  const check = () => {
    const text = state.doc.toString();
    assert.deepEqual(nodes(syntaxTree(state)), nodes(markdown.parse(text)));
  };
  check();
  for (const [before, after] of [['word', 'new word'], ['inner', '🙂 nested'], ['a.test', 'b.test/path'],
    ['next();', 'last();'], ['```\n\n## After', '``\n\n## After']]) {
    const from = state.doc.toString().indexOf(before);
    state = state.update({changes: {from, to: from + before.length, insert: after}}).state;
    check();
  }
});

function harness(doc) {
  const samples = [];
  const parser = createReuseAdapter(engine, {record: sample => samples.push(sample)});
  const language = new Language(defineLanguageFacet(), parser);
  let state = EditorState.create({doc, extensions: [reuseTransactions, language]});
  assert.deepEqual(nodes(syntaxTree(state)), nodes(compact.parse(doc)));
  return {
    parser, samples,
    get state() { return state; },
    edit(changes, path, block) {
      samples.length = 0;
      state = state.update({changes}).state;
      const tree = syntaxTree(state);
      assert.deepEqual(nodes(tree), nodes(compact.parse(state.doc.toString())));
      assert.equal(samples.length, 1);
      assert.equal(samples[0].path, path);
      const parsed = block ?? state.doc.toString();
      assert.equal(samples[0].bytesReparsed, Buffer.byteLength(parsed));
      assert.equal(samples[0].unitsConverted, parsed.length);
    }
  };
}

test('reuses a paragraph through repeated middle edits after a unicode verse', () => {
  const h = harness(prefix + 'A plain paragraph with several words inside.' + suffix);
  for (let i = 0; i < 4; i++) {
    let text = h.state.doc.toString();
    let pos = text.indexOf('several') + 3;
    h.edit({from: pos, insert: 'é'}, 'paragraph',
      text.slice(prefix.length, text.indexOf(suffix)).replace('several', 'sevéeral'));
    text = h.state.doc.toString();
    pos = text.indexOf('sevéeral') + 4;
    h.edit({from: pos - 1, to: pos}, 'paragraph',
      text.slice(prefix.length, text.indexOf(suffix)).replace('sevéeral', 'several'));
    text = h.state.doc.toString();
    pos = text.indexOf('several') + 2;
    h.edit({from: pos, to: pos + 2, insert: 'xy'}, 'paragraph',
      text.slice(prefix.length, text.indexOf(suffix)).replace('several', 'sexyral'));
    text = h.state.doc.toString();
    pos = text.indexOf('sexyral') + 2;
    h.edit({from: pos, to: pos + 2, insert: 've'}, 'paragraph',
      text.slice(prefix.length, text.indexOf(suffix)).replace('sexyral', 'several'));
  }
});

test('soft breaks, typing and blank-line edits reuse isolated paragraphs', () => {
  const h = harness(prefix + 'Alpha bravo *charlie* delta.' + suffix);
  const pos = prefix.length + 8;
  h.edit({from: pos, insert: '\n'}, 'paragraph', 'Alpha br\navo *charlie* delta.');
  h.edit({from: pos + 1, insert: 'é'}, 'paragraph', 'Alpha br\néavo *charlie* delta.');
  h.edit({from: pos + 1, to: pos + 2}, 'paragraph', 'Alpha br\navo *charlie* delta.');
  h.edit({from: pos + 1, insert: 'é'}, 'paragraph', 'Alpha br\néavo *charlie* delta.');
  h.edit({from: pos + 3, insert: 'x'}, 'paragraph', 'Alpha br\néaxvo *charlie* delta.');
  h.edit({from: pos + 1, insert: '\n'}, 'paragraph', 'Alpha br\n\néaxvo *charlie* delta.');
  h.edit({from: pos + 4, insert: 'z'}, 'paragraph', 'éazxvo *charlie* delta.');
  h.edit({from: pos + 1, to: pos + 2}, 'paragraph', 'Alpha br\néazxvo *charlie* delta.');
  h.edit({from: pos, to: pos + 1}, 'paragraph', 'Alpha bréazxvo *charlie* delta.');
});

test('replaces both paragraphs on a blank-line split and merge', () => {
  const h = harness(prefix + 'Alpha bravo charlie delta.' + suffix);
  let pos = h.state.doc.toString().indexOf('bravo') + 2;
  h.edit({from: pos, insert: '\n\n'}, 'paragraph', 'Alpha br\n\navo charlie delta.');
  pos = h.state.doc.toString().indexOf('\n\n', prefix.length);
  h.edit({from: pos, to: pos + 2}, 'paragraph', 'Alpha bravo charlie delta.');
});

test('merges paragraphs across packed and balanced tree boundaries', () => {
  const text = Array.from({length: 1200}, (_, i) => `Line ${i} *with words* here`).join('\n\n');
  const samples = [];
  const parser = createReuseAdapter(engine, {balance: true, record: sample => samples.push(sample)});
  const language = new Language(defineLanguageFacet(), parser);
  let state = EditorState.create({doc: text, extensions: [reuseTransactions, language]});
  const root = syntaxTree(state);
  const pos = root.positions[1] - 2;
  assert.equal(text.slice(pos, pos + 2), '\n\n');
  for (let i = 0; i < 6; i++) {
    const changes = i % 2 ? {from: pos, insert: '\n'} : {from: pos, to: pos + 1};
    state = state.update({changes}).state;
    assert.deepEqual(nodes(syntaxTree(state)), nodes(compact.parse(state.doc.toString())));
    assert.equal(samples.at(-1).path, 'paragraph');
    assert.ok(samples.at(-1).bytesReparsed < 100);
  }
});

test('structural newlines and non-isolated edits use the full parser', () => {
  for (const tail of ['# Heading', '- item', '```', '---', '> quote', '    code']) {
    const h = harness(prefix + 'word ' + tail + suffix);
    h.edit({from: prefix.length + 5, insert: '\n'}, 'full');
  }
  const h = harness('# Title\nalpha bravo\nsecond line');
  h.edit({from: 11, insert: '\n'}, 'full');
});

test('reparses only the isolated paragraph when adding and removing emphasis', () => {
  const plain = 'One whole sentence.';
  const h = harness(prefix + plain + suffix);
  const from = prefix.length, to = from + plain.length;
  h.edit({from, insert: '*'}, 'paragraph', '*' + plain);
  h.edit({from: to + 1, insert: '*'}, 'paragraph', `*${plain}*`);
  h.edit([{from, to: from + 1}, {from: to + 1, to: to + 2}], 'paragraph', plain);
  h.edit({from, to, insert: `_${plain}_`}, 'paragraph', `_${plain}_`);
  h.edit({from, to: to + 2, insert: plain}, 'paragraph', plain);
  h.edit([{from, insert: '**'}, {from: to, insert: '**'}], 'paragraph', `**${plain}**`);
});

test('falls back for multiple independent changes', () => {
  const h = harness(prefix + 'Alpha bravo charlie delta.' + suffix);
  const text = h.state.doc.toString();
  h.edit([
    {from: text.indexOf('bravo') + 2, insert: 'x'},
    {from: text.indexOf('delta') + 2, insert: 'y'}
  ], 'full');
});

test('does not reuse a tree produced by another adapter or a stale state', () => {
  const source = prefix + 'Alpha bravo charlie delta.' + suffix;
  const original = harness(source);
  const other = harness(source);
  const pos = source.indexOf('bravo') + 2;
  const transaction = original.state.update({changes: {from: pos, insert: 'x'}});
  other.samples.length = 0;
  const tree = other.parser.parse(new DocInput(transaction.newDoc));
  assert.deepEqual(nodes(tree), nodes(compact.parse(transaction.newDoc.toString())));
  assert.equal(other.samples.at(-1).path, 'full');

  const unparsed = EditorState.create({doc: source, extensions: [reuseTransactions]});
  const stale = unparsed.update({changes: {from: pos, insert: 'y'}});
  original.samples.length = 0;
  const staleTree = original.parser.parse(new DocInput(stale.newDoc));
  assert.deepEqual(nodes(staleTree), nodes(compact.parse(stale.newDoc.toString())));
  assert.equal(original.samples.at(-1).path, 'full');
});
