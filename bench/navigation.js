import {EditorView} from '@codemirror/view';
import {EditorState} from '@codemirror/state';
import {Language, defineLanguageFacet, foldCode, foldGutter, foldService, foldable, foldedRanges, syntaxTree} from '@codemirror/language';
import {markdown} from '@codemirror/lang-markdown';
import {createParser} from 'mausmark';
import {createCompactAdapter} from '../compact.js';
import {compareLayouts} from './layout.js';

const heading = /^(ATX|Setext)Heading[1-6]$/;
const sections = foldService.of((state, from, to) => {
  const tree = syntaxTree(state);
  let node = tree.resolve(to, -1);
  while (node && !heading.test(node.name)) node = node.parent;
  if (!node || node.from !== from) return null;
  const level = Number(node.name.slice(-1));
  let end = node.to;
  for (let next = node.nextSibling; next; next = next.nextSibling) {
    if (heading.test(next.name) && Number(next.name.slice(-1)) <= level) break;
    end = next.to;
  }
  return end > to ? {from: to, to: end} : null;
});

export async function navigationDemo(highlight) {
  const body = 'A paragraph with *emphasis* and **strong text**. '.repeat(5).trimEnd();
  const doc = '# Start\n\n' + (body + '\n\n').repeat(10000) +
    '```\n# Inside code\n```\n\n## Destination\n\n### Child\n\nLast paragraph.\n\n## Sibling\n\nDone.';
  const target = doc.indexOf('## Destination');
  document.querySelector('main').innerHTML = `<h1>Large-note navigation</h1>
    <p>Same ${(doc.length / 1048576).toFixed(2)} MiB note. Each run opens at the top,
    jumps to Destination, then folds the same section once its heading is
    styled and its complete fold range is available.</p>
    <div id="panes" style="display:grid;grid-template-columns:1fr 1fr;gap:1rem"></div>
    <button id="layout">Profile AST and record layout</button><pre id="layout-result"></pre>
    <output id="parser-setup">Preparing parsers…</output>`;
  const layout = document.querySelector('#layout');
  layout.onclick = async () => {
    layout.disabled = true;
    try { document.querySelector('#layout-result').textContent = await compareLayouts(doc); }
    catch (error) { document.querySelector('#layout-result').textContent = String(error); }
    finally { layout.disabled = false; }
  };
  const panes = document.querySelector('#panes');
  let engine;
  for (const name of ['CodeMirror Markdown', 'Mausmark']) {
    const pane = panes.appendChild(document.createElement('section'));
    pane.innerHTML = `<button>Run ${name}</button><div class="host"></div><pre role="status"></pre>`;
    const button = pane.querySelector('button'), result = pane.querySelector('pre');
    button.disabled = true;
    const host = pane.querySelector('.host');
    const shell = EditorState.create({extensions: [foldGutter(), EditorView.lineWrapping,
      EditorView.editable.of(false), EditorState.readOnly.of(true)]});
    const view = new EditorView({state: shell, parent: host});
    button.onclick = async () => {
      for (const control of panes.querySelectorAll('button')) control.disabled = true;
      try {
        const start = performance.now();
        if (view.state !== shell) view.setState(shell);
        result.textContent = '';
        let language;
        if (name === 'Mausmark') {
          language = [new Language(defineLanguageFacet(), createCompactAdapter(engine)), sections];
        } else language = markdown();
        view.setState(EditorState.create({doc,
          extensions: [language, highlight, foldGutter(), EditorView.lineWrapping]}));
        view.focus();
        await new Promise(requestAnimationFrame);
        const opening = performance.now() - start;
        const jump = performance.now();
        view.dispatch({selection: {anchor: target}, effects: EditorView.scrollIntoView(target, {y: 'center'})});
        const line = view.state.doc.lineAt(target);
        const sectionEnd = doc.indexOf('\n\n## Sibling');
        let arrival, styled, foldReady, folded;
        while (performance.now() - jump < 15000) {
          await new Promise(requestAnimationFrame);
          const coords = view.coordsAtPos(target), bounds = view.scrollDOM.getBoundingClientRect();
          if (!coords || coords.top < bounds.top || coords.bottom > bounds.bottom) continue;
          const now = performance.now();
          const headingStyled = [...view.contentDOM.querySelectorAll('.replay-heading')]
            .some(el => el.textContent.includes('Destination'));
          if (arrival === undefined) arrival = now;
          if (headingStyled && styled === undefined) styled = now;
          const range = foldable(view.state, line.from, line.to);
          if (range?.from !== line.to || range.to !== sectionEnd) continue;
          if (foldReady === undefined) foldReady = now;
          if (!headingStyled) continue;
          if (!foldCode(view)) throw new Error('Fold command failed for the verified section.');
          foldedRanges(view.state).between(target, sectionEnd, (from, to) => {
            if (from === line.to && to === sectionEnd) folded = performance.now();
          });
          if (folded === undefined) throw new Error('Fold did not cover the expected section.');
          break;
        }
        const ms = n => `${n.toFixed(1)} ms`;
        result.textContent = `Open to first document frame: ${ms(opening)}\n` +
          `Jump to destination: ${arrival === undefined ? 'timed out' : ms(arrival - jump)}\n` +
          `Visible to styled: ${styled === undefined ? 'not observed within 15 s' : ms(styled - arrival)}\n` +
          `Visible to fold ready: ${foldReady === undefined ? 'not observed within 15 s' : ms(foldReady - arrival)}\n` +
          `Open to verified fold: ${folded === undefined ? 'timed out' : ms(folded - start)}`;
      } catch (error) {
        result.textContent = String(error);
      } finally {
        for (const control of panes.querySelectorAll('button')) control.disabled = false;
      }
    };
  }
  const setup = document.querySelector('#parser-setup');
  const start = performance.now();
  try {
    engine = await createParser();
    setup.textContent = `Parsers ready. One-time WASM setup: ${(performance.now() - start).toFixed(1)} ms. ` +
      'Document timings exclude JS bundle loading and WASM setup.';
    for (const button of panes.querySelectorAll('button')) button.disabled = false;
  } catch (error) {
    setup.textContent = String(error);
  }
}
