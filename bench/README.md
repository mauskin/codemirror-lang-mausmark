# Editor benchmarks

## 0.2.0 measurements · 18 December 2026

What happens to the same edits as a note grows? We used five fresh sessions
per implementation, size and measurement on an Apple M3 Pro (36 GiB),
macOS 27.2.1, system WebKit 22625.2.8.11.9. Adapter source `993872b`,
Mausmark 0.7.2, CodeMirror view 6.44.2, state 6.7.6, language 6.13.1.
The benchmark bundled the source with diagnostics removed. The reference
uses `@lezer/markdown` 1.8.3 in the same CodeMirror view. Both use Lezer
trees. The public demo measures a separate, state-only replay.

| Note | Implementation | Dispatch median / p95 (ms) | Scheduled to callback p99 (ms) | Peak above baseline (MiB) | Settled above baseline (MiB) |
|---|---|---:|---:|---:|---:|
| 10 kB | Mausmark | 3.10 / 4.28 | 20.30 | 37.2 | 33.1 |
| | Reference | 3.18 / 4.32 | 22.16 | 35.7 | 30.2 |
| 100 kB | Mausmark | 3.28 / 4.54 | 18.84 | 38.8 | 34.8 |
| | Reference | 3.94 / 5.52 | 23.12 | 46.0 | 40.7 |
| 1 MB | Mausmark | 3.46 / 4.70 | 19.90 | 52.3 | 39.5 |
| | Reference | 8.78 / 11.48 | 23.76 | 174.4 | 166.6 |
| 4 MB | Mausmark | 4.13 / 5.62 | 20.86 | 74.9 | 45.4 |
| | Reference | 12.38 / 15.20 | 38.70 | 411.2 | 390.4 |

Times pool 500 inputs per row. Memory figures are medians of five session
deltas. Notes contain 10,119, 100,084, 1,000,121 and 4,000,142 UTF-8 bytes.
At 10 kB the reference used slightly less memory. At larger sizes the
Mausmark peak was lower in all pairs. Neither implementation exceeded 50 ms
from scheduled input to the next frame callback. The first edit and the
paste/undo/redo sequence accounted for the longest reference times at 4 MB.
These runs cannot predict performance on a single long block, an edit that
forces a full reparse, or a different device.

Seven inputs had worker delays just over 10 ms. In 34 memory runs the last
sample preceded the end marker by over 0.8 s; consecutive samples were at
most 0.511 s apart. We kept these runs. One hidden timing trial was discarded
and repeated. The automated browser runs use the mixed workload below.

## Automated WebKit responsiveness

Start `npm run bench:editor` as described below, then run:

```sh
npm run bench:response -- dist/response-run
```

This runs the same 40 mixed sessions as the memory benchmark with the inspector
disconnected. Leave the display unlocked. A hidden window waits until visible
before starting. Hiding it mid-run invalidates that trial. Resume by running
the same command again. Regenerate summaries offline with
`npm run bench:response -- --report dist/response-run`.

The editor starts fully parsed, scrolled to the first edit and focused. A
worker schedules 100 inputs 50 ms apart after 300 ms of frame sampling.
These are synthetic editor transactions, so OS keyboard delivery and input
method handling are outside the measurement. Paste includes immediate undo
and redo. Document and selection checks happen after the last callback.

The numbered files hold raw timestamps in milliseconds on the page clock.
`runs.json` contains individual measurements. `summary.json` pools 500 inputs
per size/parser, with per-run, group and following-input breakdowns, plus the
ten longest scheduled-to-frame intervals (zero-based input index). Metrics:

- `workerDelay`: worker send time minus scheduled time. Delays over 10 ms
  raise a warning.
- `delay`: dispatch start minus scheduled time, including worker delay.
- `dispatch`: synchronous transaction time.
- `latency`: scheduled time to the first animation-frame callback observed
  after dispatch. Several inputs can share one callback. A callback does
  not establish when pixels appeared or whether highlighting was complete.
- `frameGaps`: elapsed time between successive callbacks during the workload.
  The first gap spans the first input deadline. Compare to the device's
  normal refresh interval.

Distributions include median, nearest-rank p95/p99, maximum and counts
strictly over 16.7, 50 and 100 ms. Frame counts and input counts differ.

## Automated WebKit memory

On macOS with a graphical session, Xcode command line tools and dependencies
installed, run `npm run bench:editor` in a dedicated terminal tab. Restart it
after changing code. In another terminal, from the project root:

```sh
caffeinate -di npm run bench:memory -- dist/webkit-run
```

Allow about 15 minutes. Keep the screen unlocked, leave the benchmark window
alone and avoid other heavy workloads. Each run opens a fresh 756 × 385
`WKWebView` in a separate executable with a nonpersistent data store. Its
hidden inspector records Script, Rendering Frame (needed for timestamps) and
Memory. This uses private APIs in system WebKit that can change with macOS.
It does not attach to Safari. Keep results from different engines and builds
separate. WebKit reports the whole hosting content process.

The runner uses five pairs per minimum UTF-8 size (10 kB, 100 kB, 1 MB, 4 MB),
alternating which parser starts each pair. The same mixed replay runs every
time. Set `PORT` in both terminals to change the server port. Use a new
directory for a new experiment. Reusing the directory resumes missing trials
after checking the environment and validating existing recordings.

`environment.json` records the hardware, OS, WebKit build, git HEAD and
hashes of the served JS, WASM, native runner source and dependency lock.
Each numbered JSON file contains a raw Inspector recording. `runs.json`
contains individual measurements; `summary.json` includes min/median/max
per parser, pairwise reductions and warnings. Rebuild both summaries offline:

```sh
npm run bench:memory -- --report dist/webkit-run
```

The paired reduction is `100 × (1 − Mausmark / Lezer)` on each run's
increase over its own baseline. A negative value means Mausmark used more.
Report the median of those five percentages separately from the medians in
bytes. Treat small differences cautiously. The report flags baselines more
than 25% from the size median, gaps over 0.8 s (including the edges of the
recording), memory pressure and unequal undo depth. It keeps flagged trials.
GC counts and durations cover events starting from opening through idle.
Their durations do not measure keystroke delays or missed frames.

## Safari memory

Run `npm run bench:editor` and open <http://127.0.0.1:4173/memory>.
Use a fresh tab for each run. Keep the viewport, device and browser build
fixed. Record the device, OS, Safari build, git revision and lockfile alongside
the exports. Use the same cache conditions and alternate which parser runs
first across repeated pairs.

1. Choose Lezer or Mausmark, a minimum note size and a replay.
2. In Web Inspector → Timelines → Edit, enable Memory and JavaScript & Events.
   Leave JavaScript Allocations and screenshots off to avoid extra overhead.
3. Start a new recording (Shift-Space in Timelines), then click **Run once**.
   Keep the page visible and leave the editor alone.
4. When prompted, stop (Space in Timelines) and export (Cmd-S). Save each
   JSON file separately. Analyze from the repository root:

   ```sh
   node bench/safari-memory.mjs lezer.json mausmark.json
   ```

Each output line describes one run. Both parsers' JS is bundled before the
baseline, along with the note and edit schedule. Opening includes mounting
the editor, completing the initial parse and, for Mausmark, loading WASM.
The 100 demo edits target 50 ms intervals. Mixed adds immediate undo and
redo of the paste. The editor finishes parsing before six seconds of idle
time with history intact. `undoDepth` counts undo groups, not bytes.

Compare total page bytes and the JavaScript + JIT subset separately.
Baseline and settled values are medians over the initial and final three
seconds. Session peak includes opening, editing and idle. Safari samples
roughly every 500 ms and can miss short spikes. Settled memory includes
uncollected objects; it does not establish a leak. WASM capacity is the
linear buffer length, which can overlap Safari's accounting. Never add it
to the reported totals. Use separate allocation recordings for heap analysis.

## Editor and parser replays

Run `npm ci` and `npm test` from the repository root. `npm run test:corpus`
compares the default tree against Lezer on the CommonMark 0.31.2 examples.
`npm run build` bundles the public extension, leaving peers external and
removing statements labeled `bench:`. Keep these labels on diagnostics
only. `npm pack` rebuilds the extension before packaging it.

Open <http://127.0.0.1:4173/demo> after starting the server below to try
the public editor and replay. Reload to pick up demo source changes.
Run `node bench/build-demo.mjs` from the project root to export the
module, matching WASM and licenses to `dist/demo/`. Pass an output
directory as the first argument to export elsewhere.
The demo is outside the npm package. `createDemo({parent, onEdit, size})`
returns a promise for an editor with `loadDocument(bytes)`, `compare(workload)`
and `destroy()`. Size is a minimum; fixtures end on a paragraph boundary.
Live bytes count all calls into the parser, including nested parses.
Replay uses fresh editor states and forces complete trees, excluding DOM,
WASM initialization, yields and tree validation. Run order alternates
between Lezer and Mausmark.
The default `mixed` replay writes prose, corrects punctuation, adds a
heading, list and inline link, inserts a fenced block, edits its contents,
then pastes and deletes two paragraphs. `paragraph` repeats a word edit,
line break and deletions five times. Each uses 100 transactions on a fresh
fixture. Per-group times and UTF-8 bytes sent to Mausmark are sums.
Byte counting happens outside the timed interval. Both parsers finish each edit before
the next. Node names and ranges are checked at open and after each run of
consecutive edits of the same kind.

In default CommonMark mode `reuse.js` first tries the single-block path.
For other changes it reparses a slice
between isolated top-level prose or heading anchors, comparing node
types and relative spans including descendants at each unchanged edge.
An unstable edge moves outward; document edges need no matching anchor.
After four attempts, a search past 128 blocks, or a slice over 65,536
UTF-16 units, it falls back to the full parser.

From the repository root, run `npm run bench:editor`,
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
- **Reuse:** uses the transaction's old/new UTF-16 ranges to locate an
  isolated heading or paragraph, or two paragraphs being joined. For
  supported edits it reparses only that range. The report shows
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
