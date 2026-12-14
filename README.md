# codemirror-lang-mausmark

Markdown highlighting, folding and editing commands for [CodeMirror
6](https://codemirror.net/), powered by
[Mausmark](https://www.npmjs.com/package/mausmark).

The goal is to keep the editor out of the way. We keep the CPU and
memory cost of parsing Markdown low so editing stays predictable as
documents grow.

-   **Less work between edits.** Incremental parsing means changing a
    word can reparse just one paragraph. Even a structural edit can
    reuse the syntax tree outside the affected blocks.
-   **Less parser memory for long notes.** In the default CommonMark
    mode, Mausmark can open a multi-megabyte note one chunk at a time,
    reusing the same WebAssembly memory across chunks.
-   **Custom behaviour in your editor.** Use CodeMirror decorations to
    add features such as clickable links outside code spans. When the
    syntax tree already identifies the regions you need, you can change
    that behaviour without modifying the parser.

## Install

    npm install codemirror-lang-mausmark mausmark codemirror

The extension requires `mausmark` `^0.7.0` and is tested with 0.7.2.

The example uses `codemirror` for `basicSetup`. If you already have an
editor, add `mausmark({parser})` to its extensions instead of installing
another Markdown language.

    import {EditorView, basicSetup} from "codemirror";
    import {createParser} from "mausmark";
    import {mausmark} from "codemirror-lang-mausmark";

    const parser = await createParser();

    new EditorView({
      parent: document.body,
      doc: "# Notes\n\n- First item",
      extensions: [basicSetup, mausmark({parser})]
    });

Initialize the parser once and share it across editors. In the browser,
Mausmark requires WebAssembly SIMD and loads `mausmark.wasm` relative to
its JavaScript module. If your bundler doesn’t emit that asset, copy
`node_modules/mausmark/dist/mausmark.wasm` next to the bundled module.
You can also use the extension in an `EditorState` without a view.

## Editing

-   **Enter** continues a list or blockquote. On an empty item it
    removes one level of markup.
-   **Backspace** immediately after a list or quote marker removes one
    level.
-   **Folding** a heading hides its section up to the next heading of
    the same or higher level. Multiline blocks fold after their first
    line.

To supply your own keymap, set `addKeymap: false`. The package exports
`insertNewlineContinueMarkup` and `deleteMarkupBackward` for use before
the default Enter and Backspace commands. Both return `false` outside
Markdown, including inside nested languages.

## Configuration

`mausmark({parser, ...options})` returns a CodeMirror `LanguageSupport`.
Only `parser` is required.

| Option                | Behavior                                                                                                                                                              |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dialect`             | Defaults to `ParseMode.COMMONMARK \| ParseMode.NO_TABLE`. Pass `Dialect.COMMONMARK` for pipe tables or `Dialect.MARKDOWN` for original Markdown.                      |
| `codeLanguages`       | An array of `LanguageDescription` objects or a function that takes the first word of the fence info string and returns a `Language`, `LanguageDescription` or `null`. |
| `defaultCodeLanguage` | A `Language` or `LanguageSupport` for code blocks without a matching language.                                                                                        |
| `htmlTagLanguage`     | A `Language` or `LanguageSupport` for HTML blocks and inline tags. By default HTML has no nested parser.                                                              |
| `addKeymap`           | Bind the Markdown commands to Enter and Backspace. Defaults to `true`.                                                                                                |

For example, to highlight fenced code and HTML, install
`@codemirror/language-data` and `@codemirror/lang-html` and use:

    import {languages} from "@codemirror/language-data";
    import {html} from "@codemirror/lang-html";

    mausmark({
      parser,
      codeLanguages: languages,
      htmlTagLanguage: html({matchClosingTags: false})
    });

## How much gets reparsed?

Turning a paragraph into a list can change how neighbouring lines are
read. In the default mode, the extension expands the range it reparses
until the surrounding blocks match the existing tree. If it can’t find
stable boundaries, it reparses the document synchronously.

A long, unbroken block, such as a fenced code sample, can still require
the entire document in parser memory.

## Editing longer notes

I’ve replayed the same 100 edits in CodeMirror on generated notes from
10 kB to 4 MB. On an Apple M3 Pro running macOS WebKit, median time
spent synchronously processing an edit rose from 3.10 ms to 4.13 ms. In
separate runs, the median peak memory increase for the page rose
from 37.2 MiB to 74.9 MiB, including opening the note.

These notes contain short paragraphs and headings. Edits that force a
full parse can take longer. The [benchmark results and
instructions](https://github.com/mauskin/codemirror-lang-mausmark/tree/main/bench)
cover the workload, frame timing and memory measurements.

## Compatibility

Use the extension as the outer language of the document. It doesn’t
support disjoint parse ranges. Node names follow
`@codemirror/lang-markdown`, but tree structure can differ.

Pipe tables are optional. Task lists, strikethrough, HTML tag completion
and automatic link creation on paste aren’t included. Mausmark brace
spans and custom blocks have no dedicated editor nodes. Unsupported
inline syntax can suppress highlighting in the containing paragraph.

## License

[MIT](LICENSE). Includes code adapted from `@codemirror/lang-markdown`
and `@lezer/markdown`.
