import {ABI_VERSION, NODE_SIZE, NODE_TYPE_MAX, NodeLayout, NodeType, ParseMode} from 'mausmark';

const PAGE_SIZE = 64 * 1024;
const MAX_INPUT = 64 * 1024 * 1024;
const MAX_ARENA = 512 * 1024 * 1024;
const MAX_ADDRESS = 0x7fffffff;

function align(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_ADDRESS - 15)
    throw new Error('mausmark: invalid WASM heap base');
  return (value + 15) & ~15;
}

function add(a, b, message) {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 0 || b < 0 || a > MAX_ADDRESS - b)
    throw new RangeError(`mausmark: ${message}`);
  return a + b;
}

function hasBlockRange(type) {
  return (type >= NodeType.PARAGRAPH && type <= NodeType.REF_DEF) ||
    type === NodeType.CUSTOM || type === NodeType.TABLE || type === NodeType.TABLE_ROW || type === NodeType.TABLE_CELL;
}

class BorrowedDocument {
  constructor(view, count, state) {
    this.view = view;
    this.count = count;
    this.state = state;
    this.generation = state.generation;
  }

  check(index) {
    if (this.generation !== this.state.generation) throw new Error('mausmark: stale borrowed document');
    if (!Number.isInteger(index) || index < 0 || index >= this.count)
      throw new RangeError(`mausmark: node index ${String(index)} is out of bounds`);
    return index * NODE_SIZE;
  }

  get nodeCount() {
    if (this.generation !== this.state.generation) throw new Error('mausmark: stale borrowed document');
    return this.count;
  }

  type(index) {
    const value = this.view.getUint8(this.check(index) + NodeLayout.TYPE);
    if (value > NODE_TYPE_MAX) throw new Error(`mausmark: malformed AST node ${index}`);
    return value;
  }

  level(index) { return this.view.getUint8(this.check(index) + NodeLayout.LEVEL); }

  length(index) {
    const kind = this.type(index), base = index * NODE_SIZE, view = this.view;
    if (kind === NodeType.LIST) return view.getUint16(base + NodeLayout.FLAGS, true) >>> 2;
    if (kind === NodeType.HTML_BLOCK) {
      const aux = view.getInt16(base + NodeLayout.FLAGS, true);
      return aux < 0 ? 0 : view.getUint32(base + NodeLayout.BLOCK_END, true) - view.getUint32(base + NodeLayout.OFFSET, true) - aux;
    }
    return hasBlockRange(kind) ? 0 : view.getUint32(base + NodeLayout.LENGTH, true);
  }

  offset(index) {
    const kind = this.type(index), base = index * NODE_SIZE, view = this.view;
    if (kind === NodeType.HTML_BLOCK) {
      const aux = view.getInt16(base + NodeLayout.FLAGS, true);
      return aux < 0 ? 0 : view.getUint32(base + NodeLayout.OFFSET, true) + aux;
    }
    if (hasBlockRange(kind) && (kind !== NodeType.LIST || !this.length(index))) return 0;
    return view.getUint32(base + NodeLayout.OFFSET, true);
  }

  subtreeEnd(index) { return this.view.getInt32(this.check(index) + NodeLayout.SUBTREE_END, true); }

  blockRange(index) {
    if (!hasBlockRange(this.type(index))) return undefined;
    const base = index * NODE_SIZE;
    return {start: this.view.getUint32(base + NodeLayout.OFFSET, true), end: this.view.getUint32(base + NodeLayout.BLOCK_END, true)};
  }
}

// This benchmark intentionally reads the arena in place, without the public
// parser's snapshot copy or its eager full-table validation.
export function createBorrowedEngine(instance) {
  const exports = instance.exports;
  const {memory, __heap_base: heapBase, mm_abi_version: abiVersion, mm_parse_dom: parseDom} = exports;
  if (!(memory instanceof WebAssembly.Memory) || !(heapBase instanceof WebAssembly.Global) ||
      typeof abiVersion !== 'function' || typeof parseDom !== 'function')
    throw new Error('mausmark: WASM module is missing required ABI exports');
  if (typeof heapBase.value !== 'number' || !Number.isInteger(heapBase.value) || heapBase.value < 0)
    throw new Error('mausmark: WASM __heap_base is invalid');
  if (abiVersion() !== ABI_VERSION) throw new Error('mausmark: unsupported WASM ABI version');
  const state = {generation: 0};

  return {
    parse(markdown, mode = ParseMode.MARKDOWN) {
      state.generation++;
      if (typeof markdown !== 'string') throw new TypeError('mausmark: markdown must be a string');
      if (!Number.isInteger(mode) || (mode & ~(ParseMode.COMMONMARK | ParseMode.NO_TABLE)) !== 0)
        throw new TypeError('mausmark: mode must be a combination of ParseMode flags');
      const source = new TextEncoder().encode(markdown);
      if (source.byteLength > MAX_INPUT) throw new RangeError('mausmark: input exceeds the 64 MiB limit');
      const input = align(heapBase.value);
      const arena = align(add(input, source.byteLength, 'input address exceeds the WASM address limit'));
      let size = Math.min(MAX_ARENA, Math.max(PAGE_SIZE, source.byteLength * 8 + 4096));
      let header;
      while (true) {
        const required = add(arena, size, 'input and arena exceed the WASM address limit');
        const available = memory.buffer.byteLength;
        if (required > available) {
          try { memory.grow(Math.ceil((required - available) / PAGE_SIZE)); }
          catch (error) { throw new RangeError(`mausmark: unable to grow WASM memory for parse: ${error instanceof Error ? error.message : String(error)}`); }
        }
        new Uint8Array(memory.buffer, input, source.byteLength).set(source);
        header = parseDom(input, source.byteLength, arena, size, mode);
        if (header >= 0) break;
        if (size >= MAX_ARENA) throw new RangeError('mausmark: parsing requires more than the 512 MiB arena limit');
        size = Math.min(MAX_ARENA, size * 2);
      }
      const buffer = memory.buffer;
      if (!Number.isInteger(header) || header < 0 || header > buffer.byteLength - 8)
        throw new Error('mausmark: malformed AST header pointer');
      const head = new DataView(buffer, header, 8);
      const pointer = head.getInt32(0, true), count = head.getInt32(4, true);
      if (pointer < 0 || count < 0 || count > Math.floor((buffer.byteLength - pointer) / NODE_SIZE))
        throw new Error('mausmark: malformed AST header');
      return new BorrowedDocument(new DataView(buffer, pointer, count * NODE_SIZE), count, state);
    }
  };
}
