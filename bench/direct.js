import {Parser, Tree, TreeBuffer} from '@lezer/common';
import {parser as markdownParser} from '@lezer/markdown';
import {Dialect, NodeType} from 'mausmark';
import {byteOffsets} from '../compact.js';
import {codeBlock} from './adapter.js';

const types = Object.fromEntries(markdownParser.nodeSet.types.map(type => [type.name, type]));

export function makeDirectTree(source, doc, metrics = {}) {
  const fail = reason => { throw new Error(`Mausmark adapter: unsupported ${reason}`); };
  const start = performance.now();
  const offset = byteOffsets(source);
  const walkStart = performance.now();
  metrics.offsetMapMs = walkStart - start;
  metrics.bytesReparsed = offset.bytes;
  metrics.unitsConverted = offset.units;
  const firstChild = index => {
    const end = doc.subtreeEnd(index);
    let child = index + 1;
    while (child < end) {
      const type = doc.type(child);
      if (type !== NodeType.URL && type !== NodeType.TITLE && type !== NodeType.LABEL) break;
      child = doc.subtreeEnd(child);
    }
    return child;
  };
  const hasChildren = index => {
    const end = doc.subtreeEnd(index);
    return index + 1 < end && firstChild(index) < end;
  };
  const textRange = index => {
    const from = doc.offset(index);
    return [offset(from), offset(from + doc.length(index))];
  };
  // Mausmark leaves entities in TEXT, while Lezer creates Entity nodes.
  const entity = /&(?:#[xX][\da-fA-F]+|#\d+|[a-zA-Z][a-zA-Z\d]+);/;
  const mayHaveEntities = entity.test(source);
  const hasEntity = (from, to) => mayHaveEntities &&
    entity.test(source.slice(from, to));
  const children = [], positions = [];
  const maxSlots = 4096;
  let buffer = null, used = 0, groupFrom = 0, groupTo = 0, wide = false;
  const emit = (name, from, to) => {
    const index = used;
    const start = wide ? from : from - groupFrom, end = wide ? to : to - groupFrom;
    if (!wide && (index + 4 > buffer.length || start < 0 || end < start || end > 65535))
      throw new Error('Mausmark adapter: direct buffer capacity exceeded');
    buffer[index] = types[name].id;
    buffer[index + 1] = start;
    buffer[index + 2] = end;
    buffer[index + 3] = 0;
    used += 4;
    return index;
  };
  const finish = index => { buffer[index + 3] = used; };
  const flush = () => {
    if (!used) return;
    // Sparse prose can hit the 16-bit position limit long before filling
    // the chunk. Avoid retaining a mostly unused backing store in that case.
    const packed = used < buffer.length / 2 ? buffer.slice(0, used) : buffer.subarray(0, used);
    children.push(new TreeBuffer(packed, groupTo - groupFrom, markdownParser.nodeSet));
    positions.push(groupFrom);
    buffer = null;
    used = 0;
  };
  const beginBlock = (block, blockEnd, docEnd, from, to) => {
    // Every supported input node emits at most four output records, including
    // the fixed-size fenced-code case. Reserve in slots (four per record).
    const bound = (blockEnd - block) * 16;
    wide = bound > maxSlots || to - from > 65535;
    if (wide) {
      flush();
      buffer = [];
      used = 0;
      return;
    }
    if (buffer && (used + bound > buffer.length || to - groupFrom > 65535)) flush();
    if (!buffer) {
      buffer = new Uint16Array(Math.min(maxSlots, (docEnd - block) * 16));
      groupFrom = from;
    }
    groupTo = to;
  };
  const endBlock = from => {
    if (wide) {
      const convert = index => {
        const end = buffer[index + 3], start = buffer[index + 1];
        const nodes = [], offsets = [];
        for (let child = index + 4; child < end; child = buffer[child + 3]) {
          nodes.push(convert(child));
          offsets.push(buffer[child + 1] - start);
        }
        return new Tree(markdownParser.nodeSet.types[buffer[index]], nodes, offsets,
          buffer[index + 2] - start);
      };
      children.push(convert(0));
      positions.push(from);
      buffer = null;
      used = 0;
    }
  };
  if (doc.type(0) !== NodeType.DOC) fail('root node');
  let previousEnd = 0;
  for (let block = firstChild(0), end = doc.subtreeEnd(0); block < end;) {
    const blockRange = doc.blockRange(block);
    if (!blockRange) fail('block without source range');
    const from = offset(blockRange.start), to = offset(blockRange.end);
    if (from < previousEnd || to > source.length || from >= to ||
        /[^ \t\r\n]/.test(source.slice(previousEnd, from))) fail('block layout');
    const type = doc.type(block);
    const level = doc.level(block);
    const blockEnd = doc.subtreeEnd(block);
    beginBlock(block, blockEnd, end, from, to);
    if (type === NodeType.THEMATIC_BREAK) {
      finish(emit('HorizontalRule', from, to));
      endBlock(from);
      previousEnd = to;
      block = doc.subtreeEnd(block);
      continue;
    }
    if (type === NodeType.CODE_BLOCK) {
      const code = codeBlock(source, doc, block, from, to, offset);
      const root = emit('FencedCode', from, to);
      finish(emit('CodeMark', from, code.openEnd));
      finish(emit('CodeText', code.textFrom, code.textTo));
      if (code.closeStart >= 0) finish(emit('CodeMark', code.closeStart, code.closeEnd));
      finish(root);
      endBlock(from);
      previousEnd = to;
      block = doc.subtreeEnd(block);
      continue;
    }
    const heading = type === NodeType.HEADING && level >= 1 && level <= 6 && source[from] === '#';
    const root = emit(heading ? `ATXHeading${level}` : 'Paragraph', from, to);
    let cursor = from, supported = heading || type === NodeType.PARAGRAPH;
    if (heading) {
      if (source.slice(from, from + level) !== '#'.repeat(level) ||
          (to > from + level && !/[ \t]/.test(source[from + level]))) supported = false;
      finish(emit('HeaderMark', from, from + level));
      cursor += level;
      while (cursor < to && /[ \t]/.test(source[cursor])) cursor++;
    }
    for (let inline = firstChild(block), end = doc.subtreeEnd(block); inline < end; inline = doc.subtreeEnd(inline)) {
      if (!supported) break;
      const kind = doc.type(inline);
      if (kind === NodeType.TEXT) {
        if (doc.length(inline) === 0 && !hasChildren(inline)) continue;
        const [start, end] = textRange(inline);
        if (start !== cursor || end > to || doc.level(inline) !== 0 || hasChildren(inline) ||
            hasEntity(start, end)) supported = false;
        cursor = end;
      } else if (kind === NodeType.EMPH || kind === NodeType.STRONG) {
        const inner = firstChild(inline), width = kind === NodeType.STRONG ? 2 : 1;
        if (doc.level(inline) !== 42 || inner >= doc.subtreeEnd(inline) ||
            doc.subtreeEnd(inner) !== doc.subtreeEnd(inline) || doc.type(inner) !== NodeType.TEXT ||
            doc.level(inner) !== 0 || hasChildren(inner)) { supported = false; break; }
        const [start, end] = textRange(inner);
        const open = start - width, close = end, marker = '*'.repeat(width);
        if (open !== cursor || close + width > to || source.slice(open, start) !== marker ||
            source.slice(close, close + width) !== marker || source[open - 1] === '*' ||
            source[close + width] === '*' || hasEntity(start, end)) {
          supported = false; break;
        }
        const parent = emit(kind === NodeType.STRONG ? 'StrongEmphasis' : 'Emphasis', open, close + width);
        finish(emit('EmphasisMark', open, start));
        finish(emit('EmphasisMark', close, close + width));
        finish(parent);
        cursor = close + width;
      } else if (kind === NodeType.LINK && doc.level(inline) === 3) {
        const inner = firstChild(inline);
        if (inner >= doc.subtreeEnd(inline) || doc.subtreeEnd(inner) !== doc.subtreeEnd(inline) ||
            doc.type(inner) !== NodeType.TEXT || doc.level(inner) !== 0 ||
            hasChildren(inner)) { supported = false; break; }
        const [start, end] = textRange(inner);
        if (start - 1 !== cursor || end >= to || source[cursor] !== '[' || source[end] !== ']' ||
            hasEntity(start, end)) {
          supported = false; break;
        }
        const parent = emit('Link', cursor, end + 1);
        finish(emit('LinkMark', cursor, cursor + 1));
        finish(emit('LinkMark', end, end + 1));
        finish(parent);
        cursor = end + 1;
      } else supported = false;
    }
    if (cursor !== to && (cursor > to || /[^ \t]/.test(source.slice(cursor, to)))) supported = false;
    if (supported) {
      finish(root);
    } else fail(`block at ${from} (type ${type}) or inline syntax`);
    endBlock(from);
    previousEnd = to;
    block = doc.subtreeEnd(block);
  }
  if (/[^ \t\r\n]/.test(source.slice(previousEnd))) fail('unrepresented source');
  const buildStart = performance.now();
  metrics.emitMs = buildStart - walkStart;
  flush();
  const tree = new Tree(types.Document, children, positions, source.length);
  metrics.buildMs = performance.now() - buildStart;
  return tree;
}

export function createDirectAdapter(engine, record) {
  return new class extends Parser {
    createParse(input, fragments, ranges) {
      if (ranges.length !== 1 || ranges[0].from !== 0 || ranges[0].to !== input.length) {
        throw new Error('Mausmark adapter: partial ranges are unsupported');
      }
      let stoppedAt = null, parsedPos = 0;
      return {
        get parsedPos() { return parsedPos; },
        get stoppedAt() { return stoppedAt; },
        stopAt(pos) {
          if (stoppedAt !== null && pos > stoppedAt) throw new RangeError('Cannot increase stop position');
          stoppedAt = pos;
        },
        advance() {
          let start = performance.now();
          const source = input.read(0, input.length);
          const readMs = performance.now() - start;
          start = performance.now();
          const doc = engine.parse(source, Dialect.COMMONMARK);
          const parseMs = performance.now() - start;
          start = performance.now();
          const metrics = {};
          const tree = makeDirectTree(source, doc, metrics);
          const treeMs = performance.now() - start;
          parsedPos = input.length;
          record?.({readMs, parseMs, treeMs, ...metrics});
          return tree;
        }
      };
    }
  }();
}
