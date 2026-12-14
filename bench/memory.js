import {EditorView} from '@codemirror/view';
import {Text} from '@codemirror/state';
import {history, isolateHistory, undo, redo, undoDepth} from '@codemirror/commands';
import {Language, defaultHighlightStyle, forceParsing, syntaxHighlighting} from '@codemirror/language';
import {parser as markdown} from '@lezer/markdown';
import {parserFromInstance} from '../node_modules/mausmark/dist/core.js';
import {mausmark} from '../index.js';
import {data} from '../compact.js';
import {note, edits} from './demo.js';

const form = document.querySelector('form'), status = document.querySelector('pre');
const params = new URLSearchParams(location.search);
const trial = Number(params.get('trial'));
const timing = params.get('mode') === 'response';
let filename = '';
if (Number.isInteger(trial) && trial >= 1 && trial <= 10) {
  const parser = [1, 0].includes(trial % 4) ? 'Lezer' : 'Mausmark';
  const number = String(trial).padStart(2, '0');
  const size = params.get('size') ?? '1000000';
  const option = Array.from(form.elements.size.options).find(o => o.value === size);
  if (!option) throw new Error('Unsupported trial size');
  document.title = document.querySelector('h1').textContent = `${number} · ${parser} · ${option.text} mixed`;
  filename = `memory-${size}-${number}-${parser.toLowerCase()}.json`;
  status.textContent = `Save as ${filename}`;
  for (const [name, value] of Object.entries({parser, size, workload: 'mixed'})) {
    const field = form.elements.namedItem(name);
    field.value = value;
    field.disabled = true;
  }
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const cadence = 50;

function apply(view, {changes, group}) {
  const paste = group === 'Paste';
  view.dispatch({changes, selection: {anchor: changes.from + changes.insert.length},
    scrollIntoView: true, userEvent: paste ? 'input.paste' : changes.insert ? 'input.type' : 'delete.backward',
    annotations: paste ? isolateHistory.of('full') : []});
  if (paste && (!undo(view) || !redo(view))) throw new Error('Paste undo/redo failed');
}

async function response(view, steps, doc, info) {
  const worker = new Worker('/input-clock.js');
  const frames = [], events = [];
  let frameId, next = 0;
  try {
    await new Promise((resolve, reject) => {
      function frame() {
        const now = performance.now();
        frames.push(now);
        while (next < events.length) events[next++].frame = now;
        if (next === steps.length) resolve();
        else frameId = requestAnimationFrame(frame);
      }
      frameId = requestAnimationFrame(frame);
      worker.onerror = e => reject(new Error(e.message));
      worker.onmessage = ({data}) => {
        const start = performance.now();
        if (data === 'ready') {
          worker.postMessage({origin: performance.timeOrigin, first: start + 300, cadence, count: steps.length});
          return;
        }
        try {
          const {index, due, sent} = data;
          if (index !== events.length) throw new Error('Lost input');
          apply(view, steps[index]);
          const end = performance.now();
          events.push({index, group: steps[index].group, due, sent, start, end});
        } catch (error) {
          reject(error);
        }
      };
    });
  } finally {
    worker.terminate();
    cancelAnimationFrame(frameId);
  }
  // Verify content and selection outside the timing interval.
  let expected = Text.of(doc.split('\n')), anchor;
  for (const {changes: {from, to, insert}} of steps) {
    expected = expected.replace(from, to, Text.of(insert.split('\n')));
    anchor = from + insert.length;
  }
  if (!view.state.doc.eq(expected) || view.state.selection.main.anchor !== anchor ||
      view.state.selection.main.head !== anchor) throw new Error('Unexpected replay result');
  return {run: {...info, undoDepth: undoDepth(view.state)}, events, frames};
}

async function run(parser, size, workload) {
  const doc = note(size), steps = edits(doc, workload);
  const info = {parser, size, workload, bytes: new TextEncoder().encode(doc).length,
    cadence, edits: steps.length, browser: navigator.userAgent, viewport: [innerWidth, innerHeight]};
  if (filename) info.trial = trial;
  let memory, view, hidden = document.hidden;
  document.addEventListener('visibilitychange', () => { hidden ||= document.hidden; });
  function mark(phase) {
    if (hidden) throw new Error('Tab hidden during recording. Reload and retry.');
    info.wasmBytes = memory?.buffer.byteLength ?? 0;
    info.undoDepth = view ? undoDepth(view.state) : 0;
    console.timeStamp(`cm-memory:${JSON.stringify({phase, ...info})}`);
    status.textContent = phase;
  }
  function finishParsing() {
    if (!forceParsing(view, view.state.doc.length, 30000)) throw new Error('Incomplete parse');
  }

  if (!timing) {
    mark('baseline');
    await wait(3000);
    mark('open');
  }
  let language;
  if (parser === 'Mausmark') {
    // Keep access to the same instance the packaged parser uses.
    const {instance} = await WebAssembly.instantiateStreaming(fetch('/mausmark.wasm'), {});
    memory = instance.exports.memory;
    language = mausmark({parser: parserFromInstance(instance), addKeymap: false});
  } else language = new Language(data, markdown);
  view = new EditorView({
    parent: document.querySelector('#editor'), doc, selection: {anchor: steps[0].changes.from},
    extensions: [language, history(), EditorView.lineWrapping, syntaxHighlighting(defaultHighlightStyle)]
  });
  finishParsing();
  view.dispatch({scrollIntoView: true});
  if (timing) {
    view.focus();
    await wait(1500);
    const result = await response(view, steps, doc, info);
    if (hidden) throw new Error('Page hidden during timing');
    return result;
  }
  await wait(3000);
  mark('edit');
  const start = performance.now();
  for (const [i, step] of steps.entries()) {
    await wait(start + i * cadence - performance.now());
    apply(view, step);
  }
  finishParsing();
  mark('idle');
  await wait(6000);
  mark('end');
  status.textContent = `Stop and export the recording (⌘S). ${filename || 'Reload for another run.'}\n${JSON.stringify(info, null, 2)}`;
}

form.onsubmit = event => {
  event.preventDefault();
  const {parser, size, workload} = form.elements;
  for (const field of form.elements) field.disabled = true;
  window.memoryReplay = run(parser.value, Number(size.value), workload.value);
  window.memoryReplay.catch(error => { status.textContent = error.message; });
};
form.querySelector('button').disabled = false;
