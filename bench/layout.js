import {createParser, Dialect, NODE_SIZE, NodeLayout} from 'mausmark';
import {createBorrowedEngine} from './borrowed.js';
import {makeTree} from '../compact.js';
import {verify} from './production.js';

// Trusted, fixture-only readers. The compact emitter asks for offset/length
// on text nodes and blockRange on blocks, never list/HTML payloads here.
function records(view, count, columns) {
  const raw8 = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  const raw32 = new Uint32Array(view.buffer, view.byteOffset, view.byteLength / 4);
  const u8 = (key) => {
    if (!columns) return i => raw8[i * NODE_SIZE + key];
    const data = new Uint8Array(count);
    for (let i = 0; i < count; i++) data[i] = raw8[i * NODE_SIZE + key];
    return i => data[i];
  };
  const u32 = (key) => {
    if (!columns) return i => raw32[(i * NODE_SIZE + key) / 4];
    const data = new Uint32Array(count);
    for (let i = 0; i < count; i++) data[i] = raw32[(i * NODE_SIZE + key) / 4];
    return i => data[i];
  };
  const offset = u32(NodeLayout.OFFSET), length = u32(NodeLayout.LENGTH);
  return {type: u8(NodeLayout.TYPE), level: u8(NodeLayout.LEVEL),
    subtreeEnd: u32(NodeLayout.SUBTREE_END), offset, length,
    blockRange: i => ({start: offset(i), end: length(i)})};
}

export async function compareLayouts(source) {
  const publicEngine = await createParser();
  const {instance} = await WebAssembly.instantiate(await (await fetch('./mausmark.wasm')).arrayBuffer(), {});
  const wasm = instance.exports;
  let nativeMs = 0;
  const engine = createBorrowedEngine({exports: {...wasm, mm_parse_dom(...args) {
    const start = performance.now();
    const header = wasm.mm_parse_dom(...args);
    nativeMs += performance.now() - start;
    return header;
  }}});
  const rows = [];
  let count;
  for (let round = 0; round < 12; round++) {
    await new Promise(requestAnimationFrame);
    nativeMs = 0;
    const row = {};
    const start = performance.now();
    const owned = publicEngine.parse(source, Dialect.COMMONMARK);
    row.publicAPI = performance.now() - start;
    const borrowed = engine.parse(source, Dialect.COMMONMARK);
    row.native = nativeMs;
    count = borrowed.nodeCount;
    const packed = records(borrowed.view, count, false);
    const transpose = performance.now();
    const columns = records(borrowed.view, count, true);
    row.transpose = performance.now() - transpose;
    const readers = [['owned', owned], ['packed', packed], ['columns', columns]];
    let reference;
    for (let step = 0; step < 3; step++) {
      const [name, reader] = readers[(round + step) % 3];
      const start = performance.now();
      const tree = makeTree(source, reader, {});
      row[name] = performance.now() - start;
      if (round < 3) {
        if (reference) verify(tree, reference);
        else reference = tree;
      }
    }
    if (round >= 3) rows.push(row);
  }
  const median = key => rows.map(row => row[key]).sort((a,b) => a-b)[4].toFixed(2);
  return `${count} AST records. Median of 9 warmed runs, ms.\n` +
    `Native parse: ${median('native')}; public parse API: ${median('publicAPI')}\n` +
    `Editor tree conversion: public ${median('owned')}; raw packed ${median('packed')}; field arrays ${median('columns')}\n` +
    `JS field-array construction: ${median('transpose')}`;
}
