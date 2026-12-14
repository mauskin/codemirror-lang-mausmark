import {EditorState} from '@codemirror/state';
import {EditorView, keymap} from '@codemirror/view';
import {defaultKeymap, history, historyKeymap} from '@codemirror/commands';
import {Language, defaultHighlightStyle, ensureSyntaxTree, syntaxHighlighting} from '@codemirror/language';
import {parser as markdown} from '@lezer/markdown';
import {createParser} from 'mausmark';
import {mausmark} from '../index.js';
import {data} from '../compact.js';

export function checkTree(reference, result, name, when) {
  const a = reference.cursor(), b = result.cursor();
  for (;;) {
    if (a.name !== b.name || a.from !== b.from || a.to !== b.to)
      throw new Error(`Tree mismatch ${when}: Lezer ${a.name}[${a.from},${a.to}); ${name} ${b.name}[${b.from},${b.to}).`);
    const next = a.next();
    if (next !== b.next()) throw new Error(`Tree length mismatch ${when}.`);
    if (!next) break;
  }
}

const opening = `# Field notes

The morning ferry leaves the **harbour** before sunrise. From the upper deck we can see a light in the *lighthouse*.

## Across the channel

The café is already open. We take our coffee outside and watch the fishing boats come in.

`;
const entry = `The wind has changed since yesterday. A line of white water runs along the **reef**, just beyond the mouth of the river.

We mark our position on the chart and turn *north*. By noon the island is a thin blue line on the horizon.

`;
const encoder = new TextEncoder();
const bytes = text => encoder.encode(text).length;

export function note(size) {
  if (!Number.isFinite(size) || size <= 0 || size > 4000000) throw new RangeError('Choose a note size up to 4 MB.');
  const parts = [opening];
  const length = bytes(entry);
  for (let n = 1, total = bytes(opening); n <= 2 || total < size; n++) {
    const title = `## Log entry ${n}\n\n`;
    parts.push(title, entry);
    total += title.length + length;
  }
  return parts.join('');
}

function complete(state) {
  const tree = ensureSyntaxTree(state, state.doc.length, 10000);
  if (!tree) throw new Error('Parsing timed out. Try a smaller note.');
  return tree;
}

export function edits(doc, workload) {
  const steps = [];
  let pos = doc.indexOf('position', doc.length / 2);
  function edit(group, insert, remove = 0) {
    steps.push({group, changes: {from: pos - remove, to: pos, insert}});
    pos += insert.length - remove;
  }
  function type(group, text) {
    for (const ch of text) edit(group, ch);
  }
  if (workload === 'paragraph') {
    pos += 3;
    for (let i = 0; i < 5; i++) {
      type('Typing', 'overnight');
      edit('Line breaks', '\n');
      for (let j = 0; j < 10; j++) edit('Deletion', '', 1);
    }
  } else if (workload === 'mixed') {
    const end = doc.indexOf('\n\n', pos);
    type('Prose', 'current ');
    pos = end + 'current '.length;
    type('Prose', ' We return before sunset');
    edit('Punctuation', ',');
    edit('Deletion', '', 1);
    edit('Punctuation', '.');
    type('Line breaks', '\n\n');
    type('Heading', '## Trip home');
    type('Line breaks', '\n\n');
    type('List', '- Check tide');
    edit('Line breaks', '\n');
    type('List', '- Call crew ');
    type('Link', '[map](chart.md)');
    type('Line breaks', '\n\n');
    const closing = '\n```';
    edit('Code', '```js\nwind = 12' + closing);
    pos -= closing.length;
    edit('Deletion', '', 1);
    edit('Deletion', '', 1);
    type('Code', '15');
    pos += closing.length;
    const paste = '\n\n' + entry.trimEnd();
    edit('Paste', paste);
    edit('Deletion', '', paste.length);
  } else throw new Error('Unknown workload');
  return steps;
}

async function compareNotes(doc, parser, workload, round, frame) {
  const steps = edits(doc, workload);
  let parsed;
  const languages = {
    Lezer: new Language(data, markdown),
    Mausmark: mausmark({parser: {
      parse(text, mode) {
        parsed?.push(text);
        return parser.parse(text, mode);
      }
    }})
  };
  const order = Object.keys(languages);
  if (round % 2) order.reverse();
  const runs = {}, groups = {};
  for (const name of order) {
    await frame();
    const start = performance.now();
    const state = EditorState.create({doc, extensions: languages[name]});
    const tree = complete(state);
    runs[name] = {state, tree, times: [], open: performance.now() - start};
  }
  function verify(when) {
    checkTree(runs.Lezer.tree, runs.Mausmark.tree, 'Mausmark', when);
  }
  verify('at open');
  // Keep only the current trees, even when every edit is a full parse.
  let checkpoints = 1;
  parsed = [];
  for (let i = 0; i < steps.length; i++) {
    const {group, changes} = steps[i];
    const totals = groups[group] ??= {count: 0, bytes: 0, Lezer: 0, Mausmark: 0};
    totals.count++;
    for (const name of order) {
      const run = runs[name];
      const before = performance.now();
      run.state = run.state.update({changes}).state;
      run.tree = complete(run.state);
      const elapsed = performance.now() - before;
      run.times.push(elapsed);
      totals[name] += elapsed;
    }
    for (const text of parsed) totals.bytes += bytes(text);
    parsed.length = 0;
    if (steps[i + 1]?.group !== group) {
      verify(`after edit ${i + 1} (${group})`);
      checkpoints++;
    }
    if (i % 5 === 4) await frame();
  }
  const result = {groups, checkpoints};
  for (const name of order) {
    const {times, open} = runs[name];
    times.sort((a, b) => a - b);
    result[name] = {open, total: times.reduce((a, b) => a + b, 0),
      median: (times[49] + times[50]) / 2, p95: times[94], overBudget: times.filter(t => t > 1000/60).length};
  }
  return result;
}

export async function createDemo({parent, onEdit, size = 10000}) {
  const parser = await createParser();
  const parsed = [];
  let source, length, round = 0;
  const live = mausmark({parser: {
    parse(text, dialect) {
      parsed.push(text);
      return parser.parse(text, dialect);
    }
  }});
  const extensions = [live, history(), keymap.of([...defaultKeymap, ...historyKeymap]),
    EditorView.lineWrapping, syntaxHighlighting(defaultHighlightStyle),
    EditorView.contentAttributes.of({'aria-label': 'Editable Markdown note', spellcheck: 'false'})];
  const view = new EditorView({
    parent,
    dispatchTransactions(transactions, view) {
      parsed.length = 0;
      const start = performance.now();
      view.update(transactions);
      const elapsed = performance.now() - start;
      if (!transactions.some(t => t.docChanged)) return;
      for (const tr of transactions) {
        tr.changes.iterChanges((from, to, a, b, inserted) => {
          length += bytes(inserted.toString()) - bytes(tr.startState.sliceDoc(from, to));
        });
      }
      // Avoid encoding the whole note again just to display its byte count.
      const reparsed = parsed.reduce((sum, text) =>
        sum + (text.length === view.state.doc.length ? length : bytes(text)), 0);
      onEdit({length, reparsed, elapsed});
      parsed.length = 0;
    }
  });
  function loadDocument(size) {
    source = note(size);
    length = bytes(source);
    view.setState(EditorState.create({doc: source, extensions}));
    view.scrollDOM.scrollTop = 0;
    parsed.length = 0;
    onEdit({length});
  }
  loadDocument(size);
  return {
    loadDocument,
    destroy: () => view.destroy(),
    compare(workload = 'mixed') {
      return compareNotes(source, parser, workload, round++, () => new Promise(resolve => requestAnimationFrame(resolve)));
    }
  };
}
