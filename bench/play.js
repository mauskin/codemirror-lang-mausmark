import {Compartment, EditorState} from '@codemirror/state';
import {EditorView, keymap} from '@codemirror/view';
import {defaultKeymap, history, historyKeymap} from '@codemirror/commands';
import {defaultHighlightStyle, foldGutter, syntaxHighlighting} from '@codemirror/language';
import {html} from '@codemirror/lang-html';
import {markdown} from '@codemirror/lang-markdown';
import {Dialect} from 'mausmark';
import {mausmark} from 'codemirror-lang-mausmark';

export function playground(engine) {
  document.title = 'Mausmark · Live editor';
  const main = document.querySelector('main');
  main.innerHTML = `<h1>Live Markdown editor</h1>
    <p>Try inserting a letter inside a word, splitting a paragraph, or switching parsers. Edits stay in this tab.</p>
    <label>Parser <select><option>Mausmark</option><option>Lezer</option></select></label>
    <div id="editor"></div><output></output><p><a href="./">Editor benchmarks</a></p>`;
  const status = main.querySelector('output'), select = main.querySelector('select');
  const parser = new Compartment();
  const modes = {
    Mausmark: mausmark({parser: engine, dialect: Dialect.COMMONMARK, htmlTagLanguage: html({matchClosingTags: false})}),
    Lezer: markdown(),
  };
  const view = new EditorView({
    parent: main.querySelector('#editor'),
    state: EditorState.create({
      doc: '# Mausmark playground 🙂\n\nA multiline paragraph\nwith *emphasis* and **strong text**.\n\n> - Outer item\n>   - Nested item\n\nVisit [CodeMirror](https://codemirror.net).\n\n| Item | Value |\n| :--- | ---: |\n| 🙂 | *one* |\n| | a\\|b |\n\n```js\nconst note = "Markdown";\n```\n\n## After the fence',
      extensions: [parser.of(modes.Mausmark), history(), keymap.of([...defaultKeymap, ...historyKeymap]),
        foldGutter(), syntaxHighlighting(defaultHighlightStyle), EditorView.lineWrapping],
    }),
  });
  select.onchange = () => {
    status.textContent = select.value;
    view.dispatch({effects: parser.reconfigure(modes[select.value])});
    view.focus();
  };
}
