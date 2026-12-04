# Editor benchmarks

From the repository root, run `npm ci`, `npm test`, and `npm run bench:editor`,
then open <http://127.0.0.1:4173/>. The parser and its WASM binary come from
the `mausmark` npm package. Choose the emoji fixture, a generated 1 MB or
4 MB note (chapters and sections of single-line prose paragraphs with
emphasis), or the newline and closing-fence replays
that exercise full-parse fallback.
**Run comparison** inserts `X` inside emphasis in the small fixture,
or in the first heading or a paragraph near the middle of the generated note.
The paragraph replays scroll to the edit before dispatch. Before timing, the page
compares node names and spans across the whole document and DOM highlight
ranges around the edit, both before and after the edit.
It rotates which parser runs first, with eight fresh views per parser.
Keep the tab in the foreground.

The dispatch metric includes synchronous editor work. The frame metric
samples the DOM at animation-frame callbacks and does not measure paint.
Opening starts with the normalized document in memory and the WASM
module initialized. The page reports synchronous mount, first frame
with matching highlights, and time until the full tree is available
(forced after that frame if necessary). Edits always start with a full tree.
For the Mausmark-based parsers it also reports the parse path and the UTF-8
bytes reparsed and UTF-16 units converted during the edit.

- **Lezer:** the standard incremental Markdown parser.
- **Mausmark:** full WASM parse, then one editor tree object per node.
- **Compact:** full WASM parse, then flat numeric records for `Tree.build`.
- **Reuse:** uses the transaction's old/new UTF-16 ranges to locate a
  single isolated heading or paragraph. For supported word edits it sends
  only that block to Mausmark and replaces its subtree. The report shows
  the path, UTF-8 bytes parsed, and UTF-16 units converted. Other edits
  use the full compact parser. Run `node --test test/reuse.test.mjs`
  for consecutive edit, block split/merge, and fallback checks.

The benchmark covers the syntax in these replays, not arbitrary Markdown.

**Compare splice scaling** runs a separate editor-state replay without view
or scroll work. It inserts the same letter into identical paragraphs near
the top, middle, and bottom of 100-, 1,000-, and 10,000-paragraph documents.
It compares the original compact layout with `Tree.balance()` applied on
full parse, then checks the edited tree against a fresh Lezer parse. The
report counts scanned, copied, and shifted entries during replacement and
reports the median state update time (local reparse and splice) over 21
edits branching from the same state. A zero time can mean the update was
below browser timer resolution.
Run `node --test test/scaling.test.mjs` for consecutive edits.

**Compare full tree production** uses the selected document, with no DOM
or edit in the timed path. It measures string → navigable Lezer tree via
the postorder `Tree.build` adapter, direct preorder buffers from a public
owned snapshot, and the same direct emitter reading borrowed WASM records.
The two WASM instances use the same shipped binary and ordinary UTF-8
encoding. Each output tree is compared to Lezer after another parse has
overwritten its input arena. The page reports 18 warmed samples per path,
interleaving all six orderings. Startup and reference checks are untimed.
Packed KiB counts retained typed-array backing stores in the result tree;
it excludes ordinary JS objects, transient allocations and WASM memory.
The borrowed reader skips the public snapshot copy and eager table validation.

Live editable playground: <http://127.0.0.1:4173/?play>.

Large-note navigation: <http://127.0.0.1:4173/?navigate>. Run the two
editors separately. Each opens the same generated note at the top and
jumps near the end. Frame samples check when the destination heading is
visible and styled (not when pixels paint), and when its complete fold range
is available. Once both are ready, each editor runs the same fold command
and verifies that the fold ends before the next sibling heading.
Both editor shells mount before Run. Opening times the document load into
that existing view with both parsers ready. WASM fetch and initialization
run once before either button is enabled and are reported separately.
Shell creation, fixture generation and JS bundle loading are excluded.
This comparison uses the full compact adapter, not
the experimental incremental path.
