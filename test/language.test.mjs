import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {Compartment, EditorState} from '@codemirror/state';
import {foldable, syntaxTree} from '@codemirror/language';
import {htmlLanguage} from '@codemirror/lang-html';
import {history, undo} from '@codemirror/commands';
import {createParser, Dialect} from 'mausmark';
import {deleteMarkupBackward, insertNewlineContinueMarkup, mausmark} from 'codemirror-lang-mausmark';

const parser = await createParser();

test('published runtime excludes benchmark counters, callbacks and parameters', async () => {
  const runtime = await readFile(new URL(import.meta.resolve('codemirror-lang-mausmark')), 'utf8');
  const diagnostics = /\b(?:bench|metrics|record|report|compactSample|bytesReparsed|unitsConverted|scannedEntries|copiedEntries|shiftedEntries)\b/;
  assert.equal(runtime.match(diagnostics)?.[0], undefined);
});

test('public extension supports section folds and Markdown editing commands', () => {
  const doc = '# First\n\n> - one\n\n# Second';
  const end = doc.indexOf('one') + 3;
  let state = EditorState.create({doc, selection: {anchor: end}, extensions: mausmark({parser})});
  assert.deepEqual(foldable(state, 0, 7), {from: 7, to: end});
  assert.equal(state.languageDataAt('commentTokens', end)[0].block.open, '<!--');
  const dispatch = tr => { state = tr.state; };
  assert.ok(insertNewlineContinueMarkup({state, dispatch}));
  assert.equal(state.doc.line(4).text, '> - ');
  assert.ok(deleteMarkupBackward({state, dispatch}));
  assert.ok(!state.doc.line(4).text.includes('-'));
});

test('HTML and selected fence languages are active inside the outer tree', () => {
  const doc = '<b>x</b>\n\n```template\n<b>text</b>\n```';
  const support = mausmark({parser, htmlTagLanguage: htmlLanguage,
    codeLanguages: info => info === 'template' ? htmlLanguage : null});
  let state = EditorState.create({doc, extensions: support});
  for (const pos of [2, doc.lastIndexOf('<b>') + 2]) {
    assert.ok(htmlLanguage.isActiveAt(state, pos));
    assert.equal(support.language.isActiveAt(state, pos), false);
  }
  state = EditorState.create({doc, extensions: mausmark({parser})});
  assert.equal(htmlLanguage.isActiveAt(state, 2), false);
  assert.equal(syntaxTree(state).resolveInner(2).name, 'HTMLTag');
});

test('markup commands do nothing inside nested code', () => {
  const doc = '- item\n\n```html\n- <b>x</b>\n```';
  const pos = doc.indexOf('</b>');
  const state = EditorState.create({doc, selection: {anchor: pos}, extensions: mausmark({parser, defaultCodeLanguage: htmlLanguage})});
  assert.equal(insertNewlineContinueMarkup({state, dispatch: () => assert.fail()}), false);
  assert.equal(deleteMarkupBackward({state, dispatch: () => assert.fail()}), false);
});

test('switching dialect changes the tree without changing text or selection', () => {
  const doc = '| a | b |\n|---|---|\n| x | y |';
  const mode = new Compartment();
  let state = EditorState.create({doc, selection: {anchor: 4}, extensions: mode.of(mausmark({parser}))});
  assert.equal(syntaxTree(state).topNode.firstChild.name, 'Paragraph');
  state = state.update({effects: mode.reconfigure(mausmark({parser, dialect: Dialect.COMMONMARK}))}).state;
  assert.equal(syntaxTree(state).topNode.firstChild.name, 'Table');
  assert.equal(state.doc.toString(), doc);
  assert.equal(state.selection.main.head, 4);
});

test('fence edits and undo restore embedded syntax without losing following blocks', () => {
  const doc = '```html\n<b>x</b>\n```\n\n# after';
  const support = mausmark({parser, defaultCodeLanguage: htmlLanguage});
  let state = EditorState.create({doc, extensions: [support, history()]});
  const close = doc.lastIndexOf('```');
  state = state.update({changes: {from: close, to: close + 3}}).state;
  assert.equal(syntaxTree(state).topNode.lastChild.name, 'FencedCode');
  assert.ok(undo({state, dispatch: tr => { state = tr.state; }}));
  assert.equal(state.doc.toString(), doc);
  assert.equal(syntaxTree(state).topNode.lastChild.name, 'ATXHeading1');
  assert.ok(htmlLanguage.isActiveAt(state, doc.indexOf('<b>') + 2));
});

test('appending a letter reparses only the isolated paragraph through the public extension', () => {
  const calls = [];
  const tracked = {parse(text, mode) { calls.push(text); return parser.parse(text, mode); }};
  const doc = '# Title\n\nword';
  let state = EditorState.create({doc, extensions: mausmark({parser: tracked})});
  calls.length = 0;
  state = state.update({changes: {from: doc.length, insert: 's'}}).state;
  assert.equal(syntaxTree(state).topNode.lastChild.to, doc.length + 1);
  assert.deepEqual(calls, ['words']);
});
