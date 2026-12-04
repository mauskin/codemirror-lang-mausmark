import {Parser, Tree} from '@lezer/common';
import {parser as markdownParser} from '@lezer/markdown';
import {Dialect, NodeType} from 'mausmark';
import {byteOffsets} from '../compact.js';

const types = Object.fromEntries(markdownParser.nodeSet.types.map(type => [type.name, type]));

function makeTree(source, doc, metrics) {
  const fail = reason => { throw new Error(`Mausmark adapter: unsupported ${reason}`); };
  const offset = byteOffsets(source);
  metrics.bytesReparsed = offset.bytes;
  metrics.unitsConverted = offset.units;
  const children = index => [...doc.children(index)];
  const textRange = index => [offset(doc.offset(index)), offset(doc.offset(index) + doc.length(index))];
  // Mausmark leaves entities in TEXT, while Lezer creates Entity nodes.
  const hasEntity = (from, to) => /&(?:#[xX][\da-fA-F]+|#\d+|[a-zA-Z][a-zA-Z\d]+);/.test(source.slice(from, to));
  const mark = (name, length = 1) => new Tree(types[name], [], [], length);
  if (doc.type(0) !== NodeType.DOC) fail('root node');
  const trees = [], positions = [];
  let previousEnd = 0;
  for (const block of children(0)) {
    const blockRange = doc.blockRange(block);
    if (!blockRange) fail('block without source range');
    const from = offset(blockRange.start), to = offset(blockRange.end);
    if (from < previousEnd || to > source.length || from >= to ||
        /[^ \t\r\n]/.test(source.slice(previousEnd, from))) fail('block layout');
    const type = doc.type(block);
    const level = doc.level(block);
    if (type === NodeType.THEMATIC_BREAK) {
      trees.push(new Tree(types.HorizontalRule, [], [], to - from));
      positions.push(from);
      previousEnd = to;
      continue;
    }
    if (type === NodeType.CODE_BLOCK) {
      const code = codeBlock(source, doc, block, from, to, offset);
      const nodes = [mark('CodeMark', code.openEnd - from),
        new Tree(types.CodeText, [], [], code.textTo - code.textFrom)];
      const codePositions = [0, code.textFrom - from];
      if (code.closeStart >= 0) {
        nodes.push(mark('CodeMark', code.closeEnd - code.closeStart));
        codePositions.push(code.closeStart - from);
      }
      trees.push(new Tree(types.FencedCode, nodes, codePositions, to - from));
      positions.push(from);
      previousEnd = to;
      continue;
    }
    const heading = type === NodeType.HEADING && level >= 1 && level <= 6 && source[from] === '#';
    const nodes = [], nodePositions = [];
    let cursor = from, supported = heading || type === NodeType.PARAGRAPH;
    if (heading) {
      if (source.slice(from, from + level) !== '#'.repeat(level) ||
          (to > from + level && !/[ \t]/.test(source[from + level]))) supported = false;
      nodes.push(mark('HeaderMark', level));
      nodePositions.push(0);
      cursor += level;
      while (cursor < to && /[ \t]/.test(source[cursor])) cursor++;
    }
    for (const inline of children(block)) {
      if (!supported) break;
      const kind = doc.type(inline);
      if (kind === NodeType.TEXT) {
        if (doc.length(inline) === 0 && !children(inline).length) continue;
        const [start, end] = textRange(inline);
        if (start !== cursor || end > to || doc.level(inline) !== 0 || children(inline).length ||
            hasEntity(start, end)) supported = false;
        cursor = end;
      } else if (kind === NodeType.EMPH || kind === NodeType.STRONG) {
        const inner = children(inline), width = kind === NodeType.STRONG ? 2 : 1;
        if (doc.level(inline) !== 42 || inner.length !== 1 || doc.type(inner[0]) !== NodeType.TEXT ||
            doc.level(inner[0]) !== 0 || children(inner[0]).length) { supported = false; break; }
        const [start, end] = textRange(inner[0]);
        const open = start - width, close = end, marker = '*'.repeat(width);
        if (open !== cursor || close + width > to || source.slice(open, start) !== marker ||
            source.slice(close, close + width) !== marker || source[open - 1] === '*' ||
            source[close + width] === '*' || hasEntity(start, end)) {
          supported = false; break;
        }
        nodes.push(new Tree(types[kind === NodeType.STRONG ? 'StrongEmphasis' : 'Emphasis'],
          [mark('EmphasisMark', width), mark('EmphasisMark', width)], [0, close - open], close - open + width));
        nodePositions.push(open - from);
        cursor = close + width;
      } else if (kind === NodeType.LINK && doc.level(inline) === 3) {
        const inner = children(inline);
        if (inner.length !== 1 || doc.type(inner[0]) !== NodeType.TEXT ||
            doc.level(inner[0]) !== 0 || children(inner[0]).length) { supported = false; break; }
        const [start, end] = textRange(inner[0]);
        if (start - 1 !== cursor || end >= to || source[cursor] !== '[' || source[end] !== ']' ||
            hasEntity(start, end)) {
          supported = false; break;
        }
        nodes.push(new Tree(types.Link, [mark('LinkMark'), mark('LinkMark')], [0, end - cursor], end - cursor + 1));
        nodePositions.push(cursor - from);
        cursor = end + 1;
      } else supported = false;
    }
    if (/[^ \t]/.test(source.slice(cursor, to)) || cursor > to) supported = false;
    if (supported) {
      trees.push(new Tree(types[heading ? `ATXHeading${level}` : 'Paragraph'], nodes, nodePositions, to - from));
      positions.push(from);
    } else fail(`block at ${from} (type ${type}) or inline syntax`);
    previousEnd = to;
  }
  if (/[^ \t\r\n]/.test(source.slice(previousEnd))) fail('unrepresented source');
  return new Tree(types.Document, trees, positions, source.length);
}

export function createMausmarkAdapter(engine, record) {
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
          const tree = makeTree(source, doc, metrics);
          const treeMs = performance.now() - start;
          parsedPos = input.length;
          record?.({readMs, parseMs, treeMs, ...metrics});
          return tree;
        }
      };
    }
  }();
}

export function codeBlock(source, doc, block, from, to, offset) {
  const fail = reason => { throw new Error(`Mausmark adapter: unsupported ${reason} at ${from}`); };
  const end = doc.subtreeEnd(block), first = block + 1;
  const opener = /^(`{3,})\n/.exec(source.slice(from, to));
  if (!opener || first >= end) fail('code block');
  const second = doc.subtreeEnd(first);
  if (second < end && doc.subtreeEnd(second) !== end) fail('code block');
  const textFrom = offset(doc.offset(first));
  const textTo = offset(doc.offset(first) + doc.length(first));
  let closeStart = textTo;
  if (source[closeStart] === '\n') closeStart++;
  const closing = source.slice(closeStart, to).match(/^(`+)(?:\n)?$/);
  const isClosing = closing && closing[1].length >= opener[1].length;
  const incomplete = second < end && offset(doc.offset(second)) === closeStart &&
    /^`+$/.test(source.slice(closeStart, to)) && to - closeStart < opener[1].length;
  if (textFrom !== from + opener[0].length || textTo > to ||
      (isClosing ? !/^\n?$/.test(source.slice(closeStart + closing[1].length, to)) :
        !incomplete && closeStart !== to)) fail('code block layout');
  return {openEnd: from + opener[1].length, textFrom,
    textTo: incomplete ? to : textTo,
    closeStart: isClosing ? closeStart : -1,
    closeEnd: isClosing ? closeStart + closing[1].length : -1};
}
