# codemirror-lang-mausmark

Markdown language support for [CodeMirror 6](https://codemirror.net/),
backed by the [Mausmark](https://www.npmjs.com/package/mausmark) parser.

It uses the Markdown node names from
[`@codemirror/lang-markdown`](https://github.com/codemirror/lang-markdown).
Tools that depend on exact tree structure should check the [limitations](#limitations).
It does not depend on `@codemirror/lang-markdown` or
`@codemirror/lang-html`.

## Install

    npm install codemirror-lang-mausmark mausmark

`mausmark`, `@codemirror/state`, `@codemirror/view`,
`@codemirror/language`, `@lezer/common` and `@lezer/highlight` are peer
dependencies. npm 7 and later install missing ones automatically.

## Usage

The example uses the `codemirror` basic setup package (`npm install codemirror`).

    import {EditorView, basicSetup} from 'codemirror';
    import {createParser} from 'mausmark';
    import {mausmark} from 'codemirror-lang-mausmark';

    const parser = await createParser(); // once per application

    new EditorView({
        doc: '# Notes\n\n- first item',
        extensions: [basicSetup, mausmark({parser})],
        parent: document.body
    });

In the browser, Mausmark fetches `mausmark.wasm` relative to its own
module (`new URL('./mausmark.wasm', import.meta.url)`). Bundlers that
handle this pattern emit the file automatically; otherwise copy
`node_modules/mausmark/dist/mausmark.wasm` next to the bundled output.

The extension also works in an `EditorState` without a view, for example
in Node.

## Options

| Option | Default | Description |
| --- | --- | --- |
| `parser` | Required | Parser returned by Mausmark's `createParser()`. |
| `dialect` | `ParseMode.COMMONMARK \| ParseMode.NO_TABLE` | Mausmark parse mode. `Dialect.COMMONMARK` adds tables; `Dialect.MARKDOWN` is Mausmark's own dialect. |
| `codeLanguages` | None | Array of `LanguageDescription` for fenced code, or a function from info string to `Language`, `LanguageDescription`, or `null`. |
| `defaultCodeLanguage` | None | Language for code blocks without a matching info string. |
| `htmlTagLanguage` | None | Language nested in HTML blocks and tags. Without it, HTML is highlighted as a single node. |
| `addKeymap` | `true` | Bind Enter and Backspace to the commands below. |

    import {languages} from '@codemirror/language-data';
    import {html} from '@codemirror/lang-html';

    mausmark({parser, codeLanguages: languages, htmlTagLanguage: html({matchClosingTags: false})});

## Commands

-   `insertNewlineContinueMarkup`: on Enter, continues list and
    blockquote markup on the new line, and removes one level of markup
    on an empty item.
-   `deleteMarkupBackward`: on Backspace directly after list or
    blockquote markup, deletes one level of it.

Both return `false` outside Markdown, including inside nested code or
HTML, so bind them above the default Enter and Backspace commands.

## Folding

Headings fold up to the next heading of the same or higher level. Other
multi-line blocks (list items, quotes, code, HTML, tables, paragraphs)
fold from the end of their first line.

## Limitations

-   The default is strict CommonMark. Mausmark-specific span and custom
    constructs in `Dialect.MARKDOWN` are not yet mapped to editor nodes.
    Unsupported inline syntax can remove inline highlighting from the
    paragraph that contains it, but not from the rest of the document.
-   In the default mode, the tree differs from `@lezer/markdown` in 22
    of the 652 CommonMark 0.31.2 spec examples, where the two parsers
    disagree.
-   Most edits reparse the whole document synchronously. Typing inside
    an isolated single-line paragraph or heading reparses only that
    block. Splitting a paragraph with Enter still triggers a full parse
    and can cause a pause in large notes.
-   Use it as the document's outer language. Embedding Mausmark inside
    another language (disjoint parse ranges) is not supported.
-   Not included from `@codemirror/lang-markdown`: GFM extensions other
    than tables, HTML tag completion, and pasting URLs as links.

## Feedback

If editing pauses in one of your notes, [open an issue](https://github.com/mauskin/codemirror-lang-mausmark/issues)
with the approximate document size, browser, and edit that triggered it.
A small example with the same behavior is useful if you can share one.

## Development

    npm ci
    npm test
    npm run test:corpus   # downloads the CommonMark 0.31.2 spec and compares trees with @lezer/markdown
    npm run bench:editor  # browser benchmarks and playground, see bench/README.md

## License

MIT. Portions are adapted from `@codemirror/lang-markdown` and
`@lezer/markdown`; see [LICENSE](LICENSE).
