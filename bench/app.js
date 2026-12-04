import {defineLanguageFacet, forceParsing, HighlightStyle, Language, syntaxHighlighting, syntaxTree, syntaxTreeAvailable} from '@codemirror/language';
import {EditorState} from '@codemirror/state';
import {EditorView} from '@codemirror/view';
import {tags} from '@lezer/highlight';
import {parser as markdown} from '@lezer/markdown';
import {createParser} from 'mausmark';
import {createMausmarkAdapter} from './adapter.js';
import {createCompactAdapter} from '../compact.js';
import {createReuseAdapter, reuseTransactions} from '../reuse.js';
import {runScaling} from './scaling.js';
import {measureProduction} from './production.js';
import {createBorrowedEngine} from './borrowed.js';
import {playground} from './play.js';
import {navigationDemo} from './navigation.js';

const small = '# Replay\n\nBefore 🙂 *word* after.';
const fenced = '# Replay\n\n```\nplain text\n```';
let source = small;
let edit = {from: small.indexOf('word') + 2, insert: 'X'};
let edited = source.slice(0, edit.from) + edit.insert + source.slice(edit.from);
let inspectingParagraph = false;
const fixture = document.querySelector('#fixture');
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const highlight = syntaxHighlighting(HighlightStyle.define([
  {tag: tags.heading, class: 'replay-heading'},
  {tag: tags.strong, class: 'replay-strong'},
  {tag: tags.emphasis, class: 'replay-emphasis'},
  {tag: tags.processingInstruction, class: 'replay-mark'},
]));
const select = document.querySelector('#parser');
const button = document.querySelector('#run');
const scaling = document.querySelector('#scale');
const trees = document.querySelector('#trees');
const output = document.querySelector('#result');
const languages = {};
let view;
let phases;

function mount(name, doc = source) {
  view?.destroy();
  view = new EditorView({
    doc,
    parent: document.querySelector('#editor'),
    extensions: [languages[name], highlight, EditorState.readOnly.of(true), EditorView.editable.of(false)],
  });
}

// Inspect rendered DOM, outside the timing loop. Coalesce adjacent text nodes
// so harmless differences in how a view splits spans don't affect parity.
function ranges(text) {
  const limit = checkEnd();
  if (view.state.doc.length !== text.length || !syntaxTreeAvailable(view.state, limit))
    throw new Error('The edited region was not parsed.');
  const paragraph = inspectingParagraph ? view.state.doc.lineAt(edit.from) : null;
  if (paragraph) {
    const dom = view.domAtPos(edit.from).node;
    const line = (dom.nodeType === Node.TEXT_NODE ? dom.parentElement : dom).closest('.cm-line');
    if (!line || line.textContent !== text.slice(paragraph.from, paragraph.to))
      throw new Error('The edited paragraph was not rendered.');
  } else if (view.contentDOM.querySelector('.cm-line')?.textContent !== text.slice(0, text.indexOf('\n')))
    throw new Error('The first rendered heading does not match the document.');
  const spans = [];
  const walker = document.createTreeWalker(view.contentDOM, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const styles = new Set();
    for (let el = node.parentElement; el !== view.contentDOM; el = el.parentElement)
      for (const cls of el.classList) if (cls.startsWith('replay-')) styles.add(cls);
    if (!styles.size) continue;
    const from = view.posAtDOM(node, 0), to = from + node.length;
    if (from >= limit || (paragraph && from < paragraph.from)) continue;
    const style = [...styles].sort().join(' ');
    const last = spans.at(-1);
    if (last && last.to === from && last.style === style) last.to = to;
    else spans.push({from, to, style});
  }
  if (!paragraph && !spans.some(s => s.from <= 2 && s.to >= 8 && s.style.includes('replay-heading')))
    throw new Error('Missing opening heading highlight.');
  if (source === small && !spans.some(s => s.from <= text.indexOf('*') + 1 && s.to >= text.lastIndexOf('*') && s.style.includes('replay-emphasis')))
    throw new Error('Missing emphasis highlight.');
  return spans;
}

function checkEnd() {
  // Compare the opening lines rather than each browser's overscan area.
  const doc = view.state.doc;
  if (inspectingParagraph) return doc.lineAt(edit.from).to;
  return doc.line(Math.min(12, doc.lines)).to;
}

async function prepare(name, expected) {
  inspectingParagraph = false;
  view?.destroy();
  view = null;
  const start = performance.now();
  mount(name);
  const mountMs = performance.now() - start;
  const completeAtMount = syntaxTreeAvailable(view.state);
  let visibleMs;
  for (;;) {
    await frame();
    const elapsed = performance.now() - start;
    if (syntaxTreeAvailable(view.state, checkEnd()) &&
        (expected === undefined || JSON.stringify(ranges(source)) === expected)) {
      visibleMs = elapsed;
      break;
    }
    if (elapsed > 30000) throw new Error(`${name}: opening highlights did not settle.`);
  }
  if (!forceParsing(view, view.state.doc.length, 30000))
    throw new Error(`${name}: initial full-document parse did not finish.`);
  return {mountMs, visibleMs, fullMs: completeAtMount ? mountMs : performance.now() - start};
}

async function showEdit() {
  if (fixture.value.endsWith(':paragraph')) {
    view.dispatch({selection: {anchor: edit.from}, effects: EditorView.scrollIntoView(edit.from, {y: 'center'})});
    const start = performance.now();
    do {
      await frame();
      if (view.visibleRanges.some(range => range.from <= edit.from && range.to > edit.from)) break;
      if (performance.now() - start > 3000) throw new Error('Could not scroll to the edited paragraph.');
    } while (true);
    inspectingParagraph = true;
  }
  await frame();
}

async function verify(name) {
  await prepare(name);
  const opening = ranges(source);
  await showEdit();
  const before = {opening, ranges: ranges(source), tree: syntaxTree(view.state)};
  view.dispatch({changes: edit});
  await frame();
  const after = ranges(edited);
  if (!forceParsing(view, view.state.doc.length, 30000)) throw new Error(`${name}: incomplete verification tree.`);
  return [before, {ranges: after, tree: syntaxTree(view.state)}];
}

function checkParity(name, baseline, candidate) {
  for (let i = 0; i < baseline.length; i++) {
    const when = i ? 'after edit' : 'at open';
    const a = baseline[i].tree.cursor(), b = candidate[i].tree.cursor();
    for (;;) {
      if (a.name !== b.name || a.from !== b.from || a.to !== b.to)
        throw new Error(`Tree mismatch ${when}: Lezer ${a.name}[${a.from},${a.to}); ${name} ${b.name}[${b.from},${b.to}).`);
      const next = a.next();
      if (next !== b.next()) throw new Error(`Tree length mismatch ${when}.`);
      if (!next) break;
    }
    if (JSON.stringify(baseline[i].ranges) !== JSON.stringify(candidate[i].ranges))
      throw new Error(`Highlight mismatch ${when}.\nLezer: ${JSON.stringify(baseline[i].ranges)}\nMausmark: ${JSON.stringify(candidate[i].ranges)}`);
  }
}

// Deterministic note shaped like a long book: chapters and sections of
// single-line prose paragraphs with emphasis. Stays within the syntax the
// bench-only Mausmark and direct adapters map.
function generatedNote(bytes) {
  const words = ('harbor lantern window morning river garden letter journey silence winter ' +
    'harvest captain island valley shadow promise market evening thunder meadow café naïve').split(' ');
  let seed = 7;
  const random = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const sentence = () => {
    const out = [];
    for (let i = 0, n = 8 + random(12); i < n; i++) {
      const word = words[random(words.length)];
      const mark = random(40);
      out.push(mark === 0 ? `*${word}*` : mark === 1 ? `**${word}**` : word);
    }
    out[0] = out[0][0].toUpperCase() + out[0].slice(1);
    return out.join(' ') + (random(30) ? '.' : ' 🙂.');
  };
  const paragraph = () => Array.from({length: 2 + random(5)}, sentence).join(' ');
  const parts = ['# The Generated Note', 'A long synthetic document for editor replays.'];
  let length = 0;
  for (let chapter = 1; length < bytes; chapter++) {
    parts.push(`## Chapter ${chapter}`);
    for (let section = 1; section <= 3; section++) {
      parts.push(`### Section ${chapter}.${section}`);
      for (let i = 0; i < 6; i++) {
        const block = paragraph();
        parts.push(block);
        length += block.length;
      }
    }
  }
  return parts.join('\n\n') + '\n';
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

async function compare() {
  const names = Object.keys(languages);
  const baseline = await verify('Lezer');
  for (const name of names.slice(1)) checkParity(name, baseline, await verify(name));
  const expectedOpening = JSON.stringify(baseline[0].opening);
  const expectedRanges = JSON.stringify(baseline[1].ranges);
  const samples = Object.fromEntries(names.map(name => [name, {dispatch: [], open: [], frames: [], phases: []}]));
  const rounds = 8;
  for (let round = 0; round < rounds; round++) {
    for (let step = 0; step < names.length; step++) {
      const name = names[(step + round) % names.length];
      const sample = samples[name];
      sample.open.push(await prepare(name, expectedOpening));
      await showEdit();
      phases = [];
      const start = performance.now();
      view.dispatch({changes: edit});
      sample.dispatch.push(performance.now() - start);
      if (name !== 'Lezer') {
        if (phases.length === 0) throw new Error('No Mausmark parse during edit dispatch.');
        sample.phases.push(phases);
      }
      phases = null;
      // rAF samples DOM before paint; it cannot timestamp display presentation.
      for (;;) {
        await frame();
        const elapsed = performance.now() - start;
        if (syntaxTreeAvailable(view.state, checkEnd()) && JSON.stringify(ranges(edited)) === expectedRanges) {
          sample.frames.push(elapsed);
          break;
        }
        if (elapsed > 2000) throw new Error(`${name}: highlight ranges did not settle.`);
      }
    }
  }
  const ms = values => `${median(values).toFixed(3)} ms`;
  return [
    `${fixture.selectedOptions[0].text}: ${view.state.doc.lines.toLocaleString()} lines. Full-document node names and spans, and highlight ranges around the edit, match before and after the edit.`,
    'Open from in-memory text, median: mount / frame with highlights / full tree (forced after frame if needed):',
    ...names.map(name => `  ${name}: ${['mountMs','visibleMs','fullMs'].map(key => ms(samples[name].open.map(open => open[key]))).join(' / ')}`),
    `Median synchronous edit dispatch, ${rounds} fully parsed fresh views per parser:`,
    ...names.map(name => `  ${name}: ${ms(samples[name].dispatch)}`),
    'Median time to first animation-frame sample with matching highlights:',
    ...names.map(name => `  ${name}: ${ms(samples[name].frames)}`),
    'Work within dispatch: parse path; median bytes reparsed and UTF-16 units converted:',
    ...names.slice(1).map(name => {
      const calls = samples[name].phases;
      const paths = new Set(calls.flat().map(call => call.path ?? 'full'));
      const volume = key => median(calls.map(run => run.reduce((total, call) => total + call[key], 0)));
      return `  ${name}: ${[...paths].join(', ')}; ${volume('bytesReparsed')} bytes, ${volume('unitsConverted')} units`;
    }),
    'Frame samples precede paint. Note generation, WASM initialization, and download are excluded.',
  ].join('\n');
}

const noteSizes = {note1: 1200000, note5: 4500000};

function isNote() {
  return fixture.value.split(':')[0] in noteSizes;
}

function busy(value) {
  fixture.disabled = select.disabled = button.disabled = scaling.disabled = trees.disabled = value;
}

async function loadFixture() {
  busy(true);
  output.textContent = 'Generating document…';
  await frame();
  try {
    source = isNote() ? generatedNote(noteSizes[fixture.value.split(':')[0]]) : fixture.value === 'fence' ? fenced : small;
    edit = {from: isNote() ? 4 : small.indexOf('word') + 2, insert: 'X'};
    if (fixture.value.endsWith(':paragraph')) {
      // Paragraphs are single prose lines; skip headings.
      const prose = /^([A-Za-z]{4,})\b/gm;
      prose.lastIndex = Math.floor(source.length / 2);
      const match = prose.exec(source);
      if (!match) throw new Error('No suitable paragraph in second half of document.');
      edit = {from: prose.lastIndex - match[1].length + 2, insert: 'X'};
    }
    if (fixture.value === 'newline') edit = {from: source.indexOf('\n'), insert: '\n'};
    if (fixture.value === 'fence') edit = {from: source.length - 1, to: source.length, insert: ''};
    edited = source.slice(0, edit.from) + edit.insert + source.slice(edit.to ?? edit.from);
    mount(select.value);
    output.textContent = `Ready. ${fixture.selectedOptions[0].text}.`;
    busy(false);
  } catch (error) {
    output.textContent = String(error);
    fixture.disabled = false;
  }
}

async function initialize() {
  if (new URLSearchParams(location.search).has('navigate')) {
    navigationDemo(highlight);
    return;
  }
  const engine = await createParser();
  if (new URLSearchParams(location.search).has('play')) {
    playground(engine);
    return;
  }
  const data = defineLanguageFacet();
  languages.Lezer = new Language(data, markdown);
  const record = sample => phases?.push(sample);
  languages.Mausmark = new Language(data, createMausmarkAdapter(engine, record));
  languages.Compact = new Language(data, createCompactAdapter(engine, record));
  languages.Reuse = [reuseTransactions, new Language(data, createReuseAdapter(engine, record))];
  select.replaceChildren(...Object.keys(languages).map(name => new Option(name, name)));
  mount(select.value);
  output.textContent = 'Ready. Replay inserts “X” into “word”.';
  busy(false);
  fixture.onchange = loadFixture;
  let borrowed;
  trees.onclick = async () => {
    busy(true);
    output.textContent = 'Comparing full trees for the selected document…';
    try {
      if (!borrowed) {
        const response = await fetch('./mausmark.wasm');
        if (!response.ok) throw new Error(`WASM request failed (${response.status}).`);
        const {instance} = await WebAssembly.instantiate(await response.arrayBuffer(), {});
        borrowed = createBorrowedEngine(instance);
      }
      await frame();
      output.textContent = `${fixture.selectedOptions[0].text}\n${measureProduction(source, engine, borrowed)}`;
    } catch (error) {
      output.textContent = String(error);
    } finally {
      busy(false);
    }
  };
  scaling.onclick = async () => {
    busy(true);
    try {
      output.textContent = await runScaling(engine, message => { output.textContent = message; });
    } catch (error) {
      output.textContent = String(error);
    } finally {
      busy(false);
    }
  };
  select.onchange = () => mount(select.value);
  button.onclick = async () => {
    busy(true);
    output.textContent = 'Checking ranges and replaying…';
    try {
      output.textContent = await compare();
      mount(select.value, edited);
    } catch (error) {
      output.textContent = String(error);
    } finally {
      phases = null;
      busy(false);
    }
  };
}

initialize().catch(error => { output.textContent = String(error); });
