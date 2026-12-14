# Release notes

## 0.2.0

-   In default CommonMark mode, edits that change block structure can
    now reuse the tree outside a larger region. The adapter checks
    surrounding paragraphs and headings and expands the region if either
    boundary changes. If it cannot establish stable boundaries within
    the search limits, it reparses the document synchronously.
-   Large notes can be parsed in chunks using the same WebAssembly
    memory. A single long block can still require the whole document in
    memory.

See the [editor benchmarks](bench/README.md) for measurements and
limits.
