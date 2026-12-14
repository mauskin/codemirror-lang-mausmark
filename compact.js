import {NodeProp, NodeSet, NodeType as TreeType, Parser, Tree} from '@lezer/common';
import {styleTags, tags as t} from '@lezer/highlight';
import {defineLanguageFacet, foldNodeProp, indentNodeProp, languageDataProp} from '@codemirror/language';
import {Dialect, NodeType, Join, ReferenceStyle} from 'mausmark';

// Node names, groups and highlighting follow @lezer/markdown (MIT, see
// LICENSE) so that tooling written for its trees applies unchanged.
const blockNames = ['Document', 'CodeBlock', 'FencedCode', 'Blockquote', 'HorizontalRule', 'BulletList',
  'OrderedList', 'ListItem', 'ATXHeading1', 'ATXHeading2', 'ATXHeading3', 'ATXHeading4', 'ATXHeading5',
  'ATXHeading6', 'SetextHeading1', 'SetextHeading2', 'HTMLBlock', 'LinkReference', 'Paragraph',
  'CommentBlock', 'ProcessingInstructionBlock', 'Table'];
const inlineNames = ['Escape', 'Entity', 'HardBreak', 'Emphasis', 'StrongEmphasis', 'Link', 'Image',
  'InlineCode', 'HTMLTag', 'Comment', 'ProcessingInstruction', 'Autolink', 'HeaderMark', 'QuoteMark',
  'ListMark', 'LinkMark', 'EmphasisMark', 'CodeMark', 'CodeText', 'CodeInfo', 'LinkTitle', 'LinkLabel', 'URL',
  'TableHeader', 'TableRow', 'TableCell', 'TableDelimiter'];

export const data = defineLanguageFacet({commentTokens: {block: {open: '<!--', close: '-->'}}});

const noFold = /^(?:Document|BulletList|OrderedList|(?:ATX|Setext)Heading\d)$/;
export const nodeSet = new NodeSet([TreeType.none, ...[...blockNames, ...inlineNames].map((name, i) => TreeType.define({
  id: i + 1, name, top: name === 'Document', props: i < blockNames.length ? [[NodeProp.group, ['Block']]] : []
}))]).extend(
  styleTags({
    'Blockquote/...': t.quote,
    HorizontalRule: t.contentSeparator,
    'ATXHeading1/... SetextHeading1/...': t.heading1,
    'ATXHeading2/... SetextHeading2/...': t.heading2,
    'ATXHeading3/...': t.heading3,
    'ATXHeading4/...': t.heading4,
    'ATXHeading5/...': t.heading5,
    'ATXHeading6/...': t.heading6,
    'Comment CommentBlock': t.comment,
    Escape: t.escape,
    Entity: t.character,
    'Emphasis/...': t.emphasis,
    'StrongEmphasis/...': t.strong,
    'Link/... Image/...': t.link,
    'OrderedList/... BulletList/...': t.list,
    'InlineCode CodeText': t.monospace,
    'URL Autolink': t.url,
    'HeaderMark HardBreak QuoteMark ListMark LinkMark EmphasisMark CodeMark TableDelimiter': t.processingInstruction,
    'CodeInfo LinkLabel': t.labelName,
    LinkTitle: t.string,
    'Paragraph TableCell': t.content,
    'TableHeader/...': t.heading
  }),
  foldNodeProp.add(type => !type.is('Block') || noFold.test(type.name) ? undefined :
    (node, state) => ({from: state.doc.lineAt(node.from).to, to: node.to})),
  indentNodeProp.add({Document: () => null}),
  languageDataProp.add({Document: data})
);
const types = Object.fromEntries(nodeSet.types.map(type => [type.name, type]));

export function byteOffsets(source) {
  const starts = [], ends = [], deltas = [];
  let delta = 0;
  // ASCII runs have identical coordinates. Only non-ASCII scalars change
  // the map; let the string scanner skip everything between them.
  const nonAscii = /[^\x00-\x7f]/g;
  let match;
  while ((match = nonAscii.exec(source)) !== null) {
    const code = source.codePointAt(match.index);
    // TextEncoder encodes a lone surrogate as U+FFFD: three bytes, one unit.
    const bytes = code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    starts.push(match.index + delta);
    const units = code > 0xffff ? 2 : 1;
    nonAscii.lastIndex = match.index + units;
    delta += bytes - units;
    ends.push(nonAscii.lastIndex + delta);
    deltas.push(delta);
  }
  const byte = source.length + delta;
  let boundary = 0;
  const offset = value => {
    // Adjacent AST positions usually fall in the same ASCII run.
    if ((boundary > 0 && value < ends[boundary - 1]) || (boundary < ends.length && value >= ends[boundary])) {
      let lo = 0, hi = ends.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (ends[mid] <= value) lo = mid + 1;
        else hi = mid;
      }
      boundary = lo;
    }
    if (value < 0 || value > byte || (boundary < ends.length && value > starts[boundary])) {
      throw new Error('Mausmark adapter: invalid UTF-8 boundary');
    }
    return value - (boundary ? deltas[boundary - 1] : 0);
  };
  bench: {
    offset.bytes = byte;
    offset.units = source.length;
  }
  return offset;
}

export function makeTree(source, doc, options) {
  const fail = reason => { throw new Error(`Mausmark adapter: unsupported ${reason}`); };
  const offset = byteOffsets(source);
  const parseLabel = options?.parseLabel;
  let incomplete = false;
  bench: {
    var metrics = {bytesReparsed: offset.bytes, unitsConverted: offset.units};
    var missing = (block, from, to) => {
      (metrics.unmapped ??= []).push({type: doc.type(block), from, to});
    };
  }
  const firstChild = (index, end) => {
    let child = index + 1;
    while (child < end) {
      const type = doc.type(child);
      if (type !== NodeType.URL && type !== NodeType.TITLE && type !== NodeType.LABEL) break;
      child = doc.subtreeEnd(child);
    }
    return child;
  };
  // Mausmark leaves entities in TEXT, while Lezer creates Entity nodes.
  const entity = /&(?:#[xX][\da-fA-F]+|#\d+|[a-zA-Z][a-zA-Z\d]*);/y;
  let amp = source.indexOf('&');
  const emitEntities = (from, to) => {
    if (amp >= 0 && amp < from) amp = source.indexOf('&', from);
    while (amp >= from && amp < to) {
      entity.lastIndex = amp;
      if (entity.test(source) && entity.lastIndex <= to) emit('Entity', amp, entity.lastIndex);
      amp = source.indexOf('&', amp + 1);
    }
  };
  const buffer = [];
  const emit = (name, from, to, size = 4) => buffer.push(types[name].id, from, to, size);
  if (doc.type(0) !== NodeType.DOC) fail('root node');
  let previousEnd = 0;
  const docEnd = doc.subtreeEnd(0);
  let cursor, to, quoteDepth;
  // Empty TEXT leaves carry no source content, including inside emphasis.
  const consumeText = (index, end, length) => {
    if (index + 1 < end && firstChild(index, end) < end) return false;
    if (!length) {
      if (doc.level(index) === Join.NL && (source[cursor] === '\n' || source[cursor - 1] === '\n')) {
        if (source[cursor] === '\n') cursor++;
        let marks = 0;
        while (cursor < to) {
          if (source[cursor] === ' ' || source[cursor] === '\t') cursor++;
          else if (marks < quoteDepth && source[cursor] === '>') {
            emit('QuoteMark', cursor, cursor + 1);
            marks++;
            cursor++;
          } else break;
        }
      }
      return true;
    }
    const byte = doc.offset(index), start = offset(byte), stop = offset(byte + length);
    const escaped = start === cursor + 1 && source[cursor] === '\\' && /[!-/:-@[-`{-~]/.test(source[start]);
    if (escaped) {
      emit('Escape', cursor, start + 1);
      cursor = start;
    }
    const join = doc.level(index);
    if (join === Join.NL && start > cursor && /^\n[ \t]*$/.test(source.slice(cursor, start))) cursor = start;
    if (start !== cursor || stop > to) return false;
    emitEntities(start + Number(escaped), stop);
    cursor = stop;
    return true;
  };
  const emphasis = (index, end, kind) => {
    const marker = doc.level(index);
    if (marker !== 42 && marker !== 95) return false;
    const strong = kind === NodeType.STRONG;
    const marks = strong ? (marker === 42 ? '**' : '__') : (marker === 42 ? '*' : '_');
    const open = cursor, size = buffer.length;
    if (!source.startsWith(marks, cursor)) return false;
    cursor += marks.length;
    emit('EmphasisMark', open, cursor);
    const contentFrom = cursor;
    for (let child = index + 1; child < end;) {
      const childEnd = inlineEnd(child, end);
      if (!writeInline(child, childEnd)) return false;
      child = childEnd;
    }
    if (cursor === contentFrom || cursor + marks.length > to || !source.startsWith(marks, cursor)) return false;
    emit('EmphasisMark', cursor, cursor + marks.length);
    cursor += marks.length;
    emit(strong ? 'StrongEmphasis' : 'Emphasis', open, cursor, buffer.length - size + 4);
    return true;
  };
  function mark(text) {
    if (!source.startsWith(text, cursor) || cursor + text.length > to) return false;
    emit('LinkMark', cursor, cursor + text.length);
    cursor += text.length;
    return true;
  }
  function field(index, name, wrap) {
    let last = doc.subtreeEnd(index) - 1;
    let first = last === index ? index : index + 1;
    while (first < last && !doc.length(first)) first++;
    while (last > first && !doc.length(last)) last--;
    const byte = doc.offset(first), start = offset(byte);
    let end = offset((first === last ? byte : doc.offset(last)) + doc.length(last));
    if (first > index && wrap) {
      if (start < cursor + wrap || !/^\s*$/.test(source.slice(cursor + wrap, start))) return false;
      while (end < to && /\s/.test(source[end])) end++;
    } else if (start - wrap !== cursor) return false;
    if (end + wrap > to) return false;
    emit(name, cursor, end + wrap);
    cursor = end + wrap;
    return true;
  }
  // Recover the closing bracket from the adjacent native metadata, without
  // attempting to recognize nested brackets/escaped delimiters in alt text.
  function imageLabelEnd(index, inner, style) {
    if (index + 1 >= inner) return -1;
    const meta = index + 1;
    if (doc.subtreeEnd(meta) !== meta + 1) return -1;
    const byte = doc.offset(meta);
    if (style === ReferenceStyle.SHORTCUT || style === ReferenceStyle.COLLAPSED)
      return offset(byte + doc.length(meta));
    let pos = offset(byte) - 1;
    if (style === ReferenceStyle.INLINE) {
      if (source[pos] === '<') pos--;
      while (pos >= 0 && /\s/.test(source[pos])) pos--;
      if (source[pos] !== '(') return -1;
    } else if (style !== ReferenceStyle.FULL || source[pos] !== '[') return -1;
    return pos - 1;
  }
  function link(index, end, image) {
    const open = cursor, base = buffer.length, style = doc.level(index);
    // Shortcut and collapsed references take their label from the first
    // brackets. Inline destinations and explicit labels can have empty text.
    if (style === ReferenceStyle.SHORTCUT || style === ReferenceStyle.COLLAPSED) {
      let close = open + (image ? 2 : 1);
      while (close < to && /\s/u.test(source[close])) close++;
      if (close < to && source[close] === ']') {
        cursor = close + 1;
        if (style === ReferenceStyle.COLLAPSED) {
          if (!source.startsWith('[]', cursor)) return false;
          cursor += 2;
        }
        return true;
      }
    }
    const inner = firstChild(index, end);
    let name = image ? 'Image' : 'Link';
    if (style === ReferenceStyle.AUTOLINK_EMAIL || style === ReferenceStyle.AUTOLINK_URI) {
      name = 'Autolink';
      if (!mark('<') || index + 1 >= inner || doc.type(index + 1) !== NodeType.URL ||
          !field(index + 1, 'URL', 0) || !mark('>')) return false;
    } else {
      if (!mark(image ? '![' : '[')) return false;
      const labelStart = cursor, labelBase = buffer.length;
      for (let child = inner; child < end;) {
        const childEnd = inlineEnd(child, end);
        if (!writeInline(child, childEnd)) {
          if (!image) return false;
          break;
        }
        child = childEnd;
      }
      const labelEnd = image ? imageLabelEnd(index, inner, style) : -1;
      if (labelEnd >= labelStart && labelEnd < to && source[labelEnd] === ']' && cursor !== labelEnd) {
        buffer.length = labelBase;
        // Prefix plain text so leading list/heading syntax stays inline.
        const label = source.slice(labelStart, labelEnd);
        const tree = parseLabel && !label.includes('\n') ? parseLabel('x ' + label) : null;
        const paragraph = tree?.topNode.firstChild;
        if (paragraph?.name === 'Paragraph' && !paragraph.nextSibling) {
          const shift = labelStart - 2;
          const append = node => {
            const base = buffer.length;
            for (let child = node.firstChild; child; child = child.nextSibling) append(child);
            emit(node.name, shift + node.from, shift + node.to, buffer.length - base + 4);
          };
          for (let node = paragraph.firstChild; node; node = node.nextSibling) append(node);
        } else {
          incomplete = true;
          bench: missing(index, labelStart, labelEnd);
        }
        cursor = labelEnd;
      }
      if (!mark(']')) return false;
      if (style === ReferenceStyle.INLINE) {
        if (!mark('(')) return false;
        let meta = index + 1;
        while (cursor < to && /\s/.test(source[cursor])) cursor++;
        if (meta < inner && doc.type(meta) === NodeType.URL) {
          const wrapped = source[cursor] === '<';
          if (!field(meta++, 'URL', Number(wrapped)) || (wrapped && source[cursor - 1] !== '>')) return false;
        } else if (source.startsWith('<>', cursor)) {
          emit('URL', cursor, cursor + 2);
          cursor += 2;
        }
        while (cursor < to && /\s/.test(source[cursor])) cursor++;
        if (meta < inner && doc.type(meta) === NodeType.TITLE) {
          if (!field(meta++, 'LinkTitle', 1)) return false;
          while (cursor < to && /\s/.test(source[cursor])) cursor++;
        }
        if (meta !== inner || !mark(')')) return false;
      } else if (style === ReferenceStyle.FULL) {
        if (source[cursor] !== '[' || doc.type(index + 1) !== NodeType.LABEL ||
            !field(index + 1, 'LinkLabel', 1) || source[cursor - 1] !== ']') return false;
      } else if (style === ReferenceStyle.COLLAPSED) {
        if (!source.startsWith('[]', cursor)) return false;
        emit('LinkLabel', cursor, cursor + 2);
        cursor += 2;
      } else if (style !== ReferenceStyle.SHORTCUT) return false;
    }
    emit(name, open, cursor, buffer.length - base + 4);
    return true;
  }
  function inlineEnd(index, limit) {
    let end = doc.subtreeEnd(index);
    if (doc.type(index) === NodeType.HTML_INLINE) {
      while (end < limit && doc.type(end) === NodeType.HTML_INLINE && doc.level(end) === Join.NL)
        end = doc.subtreeEnd(end);
    }
    return end;
  }
  function quoteMarks(from, end, depth) {
    if (!depth) return;
    for (let line = source.indexOf('\n', from); line >= 0 && line < end; line = source.indexOf('\n', line + 1)) {
      let pos = line + 1;
      for (let mark = 0; mark < depth; mark++) {
        while (pos < end && /[ \t]/.test(source[pos])) pos++;
        if (source[pos] !== '>') break;
        emit('QuoteMark', pos, pos + 1);
        pos++;
      }
    }
  }
  function writeInline(index, end) {
    const kind = doc.type(index);
    if (kind === NodeType.TEXT || kind === NodeType.LITERAL_TEXT) return consumeText(index, end, doc.length(index));
    if (kind === NodeType.EMPH || kind === NodeType.STRONG) return emphasis(index, end, kind);
    if (kind === NodeType.LINK || kind === NodeType.IMAGE) return link(index, end, kind === NodeType.IMAGE);
    if (kind === NodeType.CODE_SPAN) {
      const open = cursor;
      while (cursor < to && source[cursor] === '`') cursor++;
      const width = cursor - open;
      if (!width) return false;
      // The final text slice excludes any padding normalized by Mausmark.
      // Start there, rather than looking for a matching run in the payload.
      let payloadEnd = cursor;
      for (let child = index + 1; child < end; child = doc.subtreeEnd(child)) {
        const length = doc.length(child);
        if (length) payloadEnd = offset(doc.offset(child) + length);
      }
      let close = payloadEnd;
      while (close < to && /[ \t\r\n]/.test(source[close])) close++;
      cursor = close;
      while (cursor < to && source[cursor] === '`') cursor++;
      if (cursor - close !== width) return false;
      emit('CodeMark', open, open + width);
      emit('CodeMark', close, cursor);
      emit('InlineCode', open, cursor, 12);
      return true;
    }
    if (kind === NodeType.HARD_BREAK) {
      let start = cursor;
      if (source[cursor] === '\\') cursor++;
      else {
        while (start > 0 && source[start - 1] === ' ') start--;
        while (cursor < to && source[cursor] === ' ') cursor++;
        if (cursor - start < 2) return false;
      }
      if (cursor >= to || source[cursor] !== '\n') return false;
      emit('HardBreak', start, ++cursor);
      return true;
    }
    if (kind === NodeType.HTML_INLINE) {
      const start = offset(doc.offset(index)), last = end - 1;
      const stop = offset(doc.offset(last) + doc.length(last));
      if (start !== cursor || stop > to || stop <= start) return false;
      const base = buffer.length;
      quoteMarks(start, stop, quoteDepth);
      emit(htmlNode(start, false), start, stop, buffer.length - base + 4);
      cursor = stop;
      return true;
    }
    return false;
  }
  function htmlNode(from, block) {
    if (source.startsWith('<!--', from)) return block ? 'CommentBlock' : 'Comment';
    if (source.startsWith('<?', from)) return block ? 'ProcessingInstructionBlock' : 'ProcessingInstruction';
    return block ? 'HTMLBlock' : 'HTMLTag';
  }
  function writeTable(block, blockEnd, from, endPos) {
    const tableBase = buffer.length;
    for (let row = block + 1; row < blockEnd;) {
      const rowEnd = doc.subtreeEnd(row), range = doc.blockRange(row);
      const begin = offset(range.start), end = offset(range.end);
      const header = row === block + 1, rowBase = buffer.length;
      if (source[begin] === '|' && begin + 1 < end) emit('TableDelimiter', begin, begin + 1);
      for (let cell = row + 1; cell < rowEnd;) {
        const cellEnd = doc.subtreeEnd(cell);
        const range = doc.blockRange(cell);
        const start = offset(range.start), base = buffer.length;
        to = offset(range.end);
        cursor = start;
        for (let inline = cell + 1; inline < cellEnd;) {
          const next = inlineEnd(inline, cellEnd);
          if (!writeInline(inline, next)) break;
          inline = next;
        }
        if (cursor !== to) {
          buffer.length = base;
          incomplete = true;
          bench: missing(cell, start, to);
        }
        if (to > start) emit('TableCell', start, to, buffer.length - base + 4);
        let pos = to;
        while (pos < end && /[ \t]/.test(source[pos])) pos++;
        if (source[pos] === '|' && pos < end) emit('TableDelimiter', pos, pos + 1);
        cell = cellEnd;
      }
      emit(header ? 'TableHeader' : 'TableRow', begin, end, buffer.length - rowBase + 4);
      if (header) {
        let start = end + 1;
        const nl = source.indexOf('\n', start);
        const stop = nl < 0 ? endPos : Math.min(nl, endPos);
        while (start < stop && /[ \t>]/.test(source[start])) start++;
        emit('TableDelimiter', start, stop);
      }
      row = rowEnd;
    }
    emit('Table', from, endPos, buffer.length - tableBase + 4);
  }
  function writeBlock(block, blockEnd, from, endPos, quoted, nested = false) {
    to = endPos;
    quoteDepth = quoted;
    const type = doc.type(block);
    if (type === NodeType.REF_DEFS) {
      for (let child = block + 1; child < blockEnd;) {
        const range = doc.blockRange(child), next = doc.subtreeEnd(child);
        writeBlock(child, next, offset(range.start), offset(range.end), quoted);
        child = next;
      }
      return;
    }
    if (type === NodeType.REF_DEF) {
      const base = buffer.length;
      let label, url, title;
      for (let child = block + 1; child < blockEnd; child = doc.subtreeEnd(child)) {
        switch (doc.type(child)) {
          case NodeType.URL: url = child; break;
          case NodeType.TITLE: title = child; break;
          case NodeType.LABEL: label = child; break;
        }
      }
      cursor = from;
      let mapped = label !== undefined && field(label, 'LinkLabel', 1) && mark(':');
      while (cursor < to && /\s/.test(source[cursor])) cursor++;
      if (mapped && url !== undefined) mapped = field(url, 'URL', Number(source[cursor] === '<'));
      else if (mapped && source.startsWith('<>', cursor)) {
        emit('URL', cursor, cursor + 2);
        cursor += 2;
      } else mapped = false;
      if (mapped && title !== undefined) {
        while (cursor < to && /\s/.test(source[cursor])) cursor++;
        mapped = field(title, 'LinkTitle', 1);
      }
      if (!mapped) {
        buffer.length = base;
        incomplete = true;
        bench: missing(block, from, to);
      }
      emit('LinkReference', from, to, buffer.length - base + 4);
      return;
    }
    if (type === NodeType.HTML_BLOCK) {
      while (from < endPos && /[ \t]/.test(source[from])) from++;
      const base = buffer.length;
      quoteMarks(from, endPos, quoted);
      emit(htmlNode(from, true), from, endPos, buffer.length - base + 4);
      return;
    }
    if (type === NodeType.TABLE) {
      writeTable(block, blockEnd, from, endPos);
      return;
    }
    const blockStart = buffer.length;
    if (type === NodeType.BLOCKQUOTE || type === NodeType.LIST || type === NodeType.LIST_ITEM) {
      let pos = from;
      if (type === NodeType.LIST_ITEM) {
        const mark = /^(?:[-+*]|\d{1,9}[.)])/.exec(source.slice(from, from + 10));
        if (!mark) {
          incomplete = true;
          bench: missing(block, from, to);
          return;
        }
        emit('ListMark', pos, pos + mark[0].length);
        pos += mark[0].length;
      }
      for (let child = block + 1; child < blockEnd;) {
        const childEnd = doc.subtreeEnd(child), range = doc.blockRange(child);
        if (range) {
          const begin = offset(range.start), finish = offset(range.end);
          if (quoted || type === NodeType.BLOCKQUOTE) {
            for (; pos < begin; pos++) if (source[pos] === '>') emit('QuoteMark', pos, pos + 1);
          }
          writeBlock(child, childEnd, begin, finish, quoted + Number(type === NodeType.BLOCKQUOTE), true);
          pos = finish;
        }
        child = childEnd;
      }
      const name = type === NodeType.LIST_ITEM ? 'ListItem' : type === NodeType.BLOCKQUOTE ? 'Blockquote' :
        (doc.flags(block) & 1 ? 'OrderedList' : 'BulletList');
      if (quoted || type === NodeType.BLOCKQUOTE) {
        for (; pos < endPos; pos++) if (source[pos] === '>') emit('QuoteMark', pos, pos + 1);
      }
      emit(name, from, endPos, buffer.length - blockStart + 4);
      return;
    }
    const level = type === NodeType.HEADING ? doc.level(block) : 0;
    if (type === NodeType.THEMATIC_BREAK) {
      emit('HorizontalRule', from, to);
      return;
    }
    if (type === NodeType.CODE_BLOCK) {
      const marker = source[from];
      let openEnd = from;
      while (openEnd < to && source[openEnd] === marker) openEnd++;
      if ((marker !== '`' && marker !== '~') || openEnd - from < 3) {
        let first = -1, runStart = -1, runEnd = -1;
        for (let child = block + 1; child < blockEnd; child = doc.subtreeEnd(child)) {
          const length = doc.length(child);
          if (!length) continue;
          const byte = doc.offset(child), start = offset(byte);
          if (first < 0) first = start;
          else {
            // Blank-line joins may have no text slice; their newline is still code.
            for (let p = runEnd; p < start; p++) {
              if (source[p] !== '\n') continue;
              if (p !== runEnd) {
                emit('CodeText', runStart, runEnd);
                runStart = p;
              }
              runEnd = p + 1;
            }
            if (start !== runEnd) emit('CodeText', runStart, runEnd);
          }
          if (start !== runEnd) runStart = start;
          runEnd = Math.min(to, offset(byte + length));
        }
        if (first >= 0) {
          emit('CodeText', runStart, runEnd);
          emit('CodeBlock', first, to, buffer.length - blockStart + 4);
        } else {
          incomplete = true;
          bench: missing(block, from, to);
        }
        return;
      }
      emit('CodeMark', from, openEnd);
      const label = block + 1;
      if (label < blockEnd && doc.type(label) === NodeType.LABEL && doc.length(label)) {
        const byte = doc.offset(label);
        emit('CodeInfo', offset(byte), offset(byte + doc.length(label)));
      }
      const newline = source.indexOf('\n', openEnd);
      const textFrom = newline < 0 ? to : Math.min(to, newline + 1);
      if (nested) {
        let child = firstChild(block, blockEnd), runStart = -1, runEnd = -1;
        const flush = () => {
          if (runStart < runEnd) emit('CodeText', runStart, runEnd);
          runStart = runEnd = -1;
        };
        for (let line = textFrom; line < to;) {
          const next = source.indexOf('\n', line);
          const stop = next < 0 ? to : Math.min(next, to);
          while (child < blockEnd && !doc.length(child)) child = doc.subtreeEnd(child);
          const payload = child < blockEnd ? offset(doc.offset(child)) : to;
          if (stop === to && child === blockEnd && runEnd === line && runStart < line - 1) runEnd--;
          let pos = line;
          for (let depth = 0; depth < quoted; depth++) {
            while (pos < stop && /[ \t]/.test(source[pos])) pos++;
            if (source[pos] !== '>') break;
            flush();
            emit('QuoteMark', pos, pos + 1);
            pos++;
          }
          if (payload <= stop && child < blockEnd) {
            pos = payload;
            child = doc.subtreeEnd(child);
          } else {
            while (pos < stop && /[ \t]/.test(source[pos])) pos++;
            if (stop === to && source[pos] === marker) {
              let end = pos;
              while (end < to && source[end] === marker) end++;
              if (end - pos >= openEnd - from && /^[ \t]*$/.test(source.slice(end, to))) {
                flush();
                emit('CodeMark', pos, end);
                break;
              }
            }
          }
          if (runEnd !== pos) { flush(); runStart = pos; }
          runEnd = Math.min(stop + 1, to);
          line = stop + 1;
        }
        flush();
        emit('FencedCode', from, to, buffer.length - blockStart + 4);
        return;
      }
      const lastLine = source.lastIndexOf('\n', to - 1) + 1;
      let close = lastLine;
      while (close < to && (source[close] === ' ' || source[close] === '\t')) close++;
      let closeEnd = close;
      while (closeEnd < to && source[closeEnd] === marker) closeEnd++;
      const closed = lastLine >= textFrom && close - lastLine <= 3 &&
        closeEnd - close >= openEnd - from && /^[ \t]*$/.test(source.slice(closeEnd, to));
      let textEnd = closed ? lastLine : to;
      // Exclude the newline before the closing mark unless it is the entire payload.
      if (closed && textEnd > textFrom + 1) textEnd--;
      if (textEnd > textFrom) emit('CodeText', textFrom, textEnd);
      if (closed) emit('CodeMark', close, closeEnd);
      emit('FencedCode', from, to, buffer.length - blockStart + 4);
      return;
    }
    const heading = type === NodeType.HEADING && level >= 1 && level <= 6;
    const atx = heading && source[from] === '#';
    cursor = from;
    let supported = heading || type === NodeType.PARAGRAPH;
    if (atx) {
      if (!source.startsWith('#'.repeat(level), from) ||
          (to > from + level && !/[ \t]/.test(source[from + level]))) supported = false;
      emit('HeaderMark', from, from + level);
      cursor += level;
      while (cursor < to && /[ \t]/.test(source[cursor])) cursor++;
    }
    for (let inline = block + 1; supported && inline < blockEnd;) {
      const next = inlineEnd(inline, blockEnd);
      supported = writeInline(inline, next);
      inline = next;
    }
    if (atx && supported && cursor < to && source[cursor - 1] !== '#') {
      const closing = /^[ \t]*(#+)[ \t]*$/.exec(source.slice(cursor, to));
      if (closing && (source[cursor] !== '#' || /[ \t]/.test(source[cursor - 1]))) {
        const start = source.indexOf('#', cursor);
        emit('HeaderMark', start, start + closing[1].length);
        cursor = to;
      }
    }
    if (heading && !atx && supported) {
      const underline = /^[ \t]*\n[ \t]*([=-]+)[ \t]*$/.exec(source.slice(cursor, to));
      if (underline) {
        const start = source.indexOf(underline[1], cursor);
        emit('HeaderMark', start, start + underline[1].length);
        cursor = to;
      } else supported = false;
    }
    if (cursor !== to && (cursor > to || /[^ \t]/.test(source.slice(cursor, to)))) supported = false;
    if (!supported) {
      buffer.length = blockStart;
      incomplete = true;
      bench: missing(block, from, to);
    }
    if (heading || type === NodeType.PARAGRAPH) {
      const name = heading ? `${atx ? 'ATX' : 'Setext'}Heading${level}` : 'Paragraph';
      emit(name, from, to, buffer.length - blockStart + 4);
    }
  }
  for (let block = 1; block < docEnd;) {
    const blockEnd = doc.subtreeEnd(block), range = doc.blockRange(block);
    if (range) {
      const from = offset(range.start), end = offset(range.end);
      if (from < previousEnd || end > source.length || from >= end) fail('block layout');
      writeBlock(block, blockEnd, from, end, 0);
      previousEnd = end;
    } else {
      incomplete = true;
      bench: missing(block, previousEnd, previousEnd);
    }
    block = blockEnd;
  }
  // Nested image labels need a complete tree; the outer document can omit unsupported nodes.
  if (!options && incomplete) return null;
  const tree = Tree.build({buffer, nodeSet, topID: types.Document.id, length: source.length});
  bench: options?.record?.(metrics);
  return tree;
}

export function createCompactAdapter(engine, options = {}) {
  const {dialect: mode = Dialect.COMMONMARK} = options;
  const treeOptions = {
    parseLabel(label) { return makeTree(label, engine.parse(label, mode)); }
  };
  bench: treeOptions.record = options.record;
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
          const source = input.read(0, input.length);
          const tree = makeTree(source, engine.parse(source, mode), treeOptions);
          parsedPos = input.length;
          return tree;
        }
      };
    }
  }();
}
