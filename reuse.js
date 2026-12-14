import {Parser, Tree} from '@lezer/common';
import {DocInput, syntaxTree} from '@codemirror/language';
import {StateField} from '@codemirror/state';
import {ParseMode} from 'mausmark';
import {createCompactAdapter} from './compact.js';

// The transaction field runs before the new document is parsed. Keep only weak
// references to documents, and never infer changes from parser fragments.
const transactions = new WeakMap();
export const reuseTransactions = StateField.define({
  create() { return null; },
  update(value, tr) {
    if (tr.docChanged) {
      let change = null, count = 0, markersOnly = true;
      tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
        count++;
        if (!change) change = {fromA, toA, fromB, toB};
        else { change.toA = toA; change.toB = toB; }
        // Formatting commands may insert the opener and closer separately.
        if (toA - fromA > 3 || toB - fromB > 3 ||
            !/^[*_]*$/.test(tr.startState.doc.sliceString(fromA, toA)) ||
            !/^[*_]*$/.test(tr.newDoc.sliceString(fromB, toB))) markersOnly = false;
      });
      if (count === 1 || (count === 2 && markersOnly)) transactions.set(tr.newDoc, {
        oldDoc: new WeakRef(tr.startState.doc), tree: new WeakRef(syntaxTree(tr.startState)), change, markersOnly
      });
    }
    return null;
  }
});

// A top-level paragraph or heading separated by blank lines is a restart
// point. A container reaching the end of a slice may still be open.
function anchor(doc, node) {
  if (node.name !== 'Paragraph' && !/^ATXHeading[1-6]$/.test(node.name)) return false;
  const first = doc.lineAt(node.from), last = doc.lineAt(node.to);
  return first.from === node.from && last.to === node.to &&
    (node.name !== 'Paragraph' || /^\p{L}/u.test(first.text)) &&
    (first.number === 1 || /^[ \t]*$/.test(doc.line(first.number - 1).text)) &&
    (last.number === doc.lines || /^[ \t]*$/.test(doc.line(last.number + 1).text));
}

function matches(oldNode, newNode, shift) {
  if (!newNode || oldNode.from + shift !== newNode.from || oldNode.to + shift !== newNode.to) return false;
  const a = oldNode.toTree().cursor(), b = newNode.toTree().cursor();
  for (;;) {
    if (a.type !== b.type || a.from !== b.from || a.to !== b.to) return false;
    const more = a.next();
    if (more !== b.next()) return false;
    if (!more) return true;
  }
}

function reparseRange(oldDoc, root, doc, change, parse, replaceBlocks) {
  const delta = doc.length - oldDoc.length;
  let left = root.topNode.childBefore(change.fromA);
  let right = root.topNode.childAfter(change.toA);
  // Bound both the search and retries when a new fence swallows later anchors.
  let remaining = 128;
  for (let attempt = 0; attempt < 4; attempt++) {
    while (left && (left.to >= change.fromA || !anchor(oldDoc, left))) {
      if (!remaining--) return null;
      left = left.prevSibling;
    }
    while (right && (right.from <= change.toA || !anchor(oldDoc, right))) {
      if (!remaining--) return null;
      right = right.nextSibling;
    }
    const from = left?.from ?? 0, to = right?.to ?? oldDoc.length;
    const end = to + delta;
    if ((from === 0 && end === doc.length) || end - from > 65536) return null;
    const local = parse(doc.sliceString(from, end));
    const stableLeft = from === 0 || matches(left, local.topNode.firstChild, -from);
    const stableRight = end === doc.length || matches(right, local.topNode.lastChild, delta - from);
    if (stableLeft && stableRight)
      return replaceBlocks(root, from, to, local, delta);
    if (!stableLeft) left = left.prevSibling;
    if (!stableRight) right = right.nextSibling;
  }
  return null;
}

// A blank line alone doesn't terminate fences, HTML or lists. Only commit
// a prefix when the parser confirms its final line is standalone prose
// or a heading. Otherwise extend the window, ultimately to the real EOF.
const chunkSize = 65536;
function parseChunks(input, parse) {
  const children = [], positions = [];
  let from = 0, window = chunkSize;
  for (;;) {
    const text = input.read(from, Math.min(input.length, from + window));
    const final = from + text.length === input.length;
    let end = text.length, start;
    if (!final) {
      let cut = text.lastIndexOf('\n\n');
      while (cut >= window / 2) {
        start = text.lastIndexOf('\n', cut - 1) + 1;
        if ((start < 2 || text[start - 2] === '\n') && /[\p{L}#]/u.test(text[start])) break;
        cut = text.lastIndexOf('\n\n', cut - 1);
      }
      if (cut < window / 2) {
        window *= 2;
        continue;
      }
      end = cut + 2;
    }
    const tree = parse(text.slice(0, end));
    if (!final) {
      const last = tree.topNode.lastChild;
      if (!last || last.from !== start || last.to !== end - 2 ||
          (last.name !== 'Paragraph' && !/^ATXHeading[1-6]$/.test(last.name))) {
        window *= 2;
        continue;
      }
    }
    if (final && !from) return tree;
    for (let i = 0; i < tree.children.length; i++) {
      children.push(tree.children[i]);
      positions.push(from + tree.positions[i]);
    }
    if (final) return new Tree(tree.type, children, positions, input.length);
    from += end;
    window = chunkSize;
  }
}

export function createReuseAdapter(engine, options = {}) {
  const {balance = false, dialect} = options;
  const commonMark = dialect === (ParseMode.COMMONMARK | ParseMode.NO_TABLE);
  // A tree is eligible only if this adapter produced it for this exact Text.
  const sources = new WeakMap();
  const compactOptions = {dialect};
  bench: {
    // Function-scoped so the build drops the declaration along with all uses.
    var metrics;
    compactOptions.record = sample => {
      metrics.bytesReparsed += sample.bytesReparsed;
      metrics.unitsConverted += sample.unitsConverted;
    };
  }
  const compact = createCompactAdapter(engine, compactOptions);
  const parse = text => compact.parse(text);

  // Entries are Tree child slots or four-word TreeBuffer node records.
  // Count both child arrays once, and include descendants in buffer slices.
  function splice(current, offset, from, to, node, replacement, delta) {
    if (!(current instanceof Tree)) {
      const data = current.buffer;
      if (!data || typeof current.slice !== 'function') return null;
      for (let i = 0; i < data.length; i = data[i + 3]) {
        bench: metrics.scannedEntries++;
        const end = data[i + 3];
        if (offset + data[i + 1] !== from || offset + data[i + 2] !== to ||
            current.set.types[data[i]] !== node.type) continue;
        const children = [], positions = [];
        if (i) {
          bench: metrics.copiedEntries += i / 4;
          children.push(current.slice(0, i, 0)); positions.push(0);
        }
        children.push(replacement); positions.push(from - offset);
        if (end < data.length) {
          const next = data[end + 1];
          bench: {
            metrics.copiedEntries += (data.length - end) / 4;
            if (next) metrics.shiftedEntries += (data.length - end) / 4;
          }
          children.push(current.slice(end, data.length, next)); positions.push(next + delta);
        }
        return new Tree(current.type, children, positions, current.length + delta);
      }
      return null;
    }
    if (offset === from && current.length === to - from && current.type === node.type) return replacement;
    for (let i = 0; i < current.children.length; i++) {
      bench: metrics.scannedEntries++;
      const child = current.children[i], pos = offset + current.positions[i];
      if (pos > from || pos + child.length < to) continue;
      const updated = splice(child, pos, from, to, node, replacement, delta);
      if (!updated) continue;
      const children = current.children.slice(), positions = Array.from(current.positions);
      bench: {
        metrics.copiedEntries += children.length;
        metrics.shiftedEntries += positions.length - i - 1;
      }
      children[i] = updated;
      for (let j = i + 1; j < positions.length; j++) positions[j] += delta;
      return new Tree(current.type, children, positions, current.length + delta, current.propValues);
    }
    return null;
  }

  // A replacement can cross two different balanced branches. Keep
  // untouched branches intact and unpack only buffers straddling a cut.
  function replaceBlocks(root, from, to, local, delta) {
    const children = [], positions = [];
    function keep(child, pos, shift) {
      children.push(child);
      positions.push(pos + shift);
      bench: {
        metrics.copiedEntries++;
        if (shift) metrics.shiftedEntries++;
      }
    }
    function edge(tree, offset, cut, left) {
      if (tree instanceof Tree) {
        for (let i = 0; i < tree.children.length; i++) {
          const child = tree.children[i], pos = offset + tree.positions[i];
          bench: metrics.scannedEntries++;
          if (pos < cut && pos + child.length > cut) edge(child, pos, cut, left);
          else if (left ? pos + child.length <= cut : pos >= cut) keep(child, pos, left ? 0 : delta);
        }
      } else {
        const data = tree.buffer;
        let i = 0;
        while (i < data.length && offset + data[i + 1] < cut) {
          bench: metrics.scannedEntries++;
          i = data[i + 3];
        }
        const start = left ? 0 : i, end = left ? i : data.length;
        if (start === end) return;
        const origin = data[start + 1];
        bench: {
          metrics.copiedEntries += (end - start) / 4;
          if (origin) metrics.shiftedEntries += (end - start) / 4;
        }
        keep(tree.slice(start, end, origin), offset + origin, left ? 0 : delta);
      }
    }
    edge(root, 0, from, true);
    for (let i = 0; i < local.children.length; i++) keep(local.children[i], from + local.positions[i], 0);
    edge(root, 0, to, false);
    return new Tree(root.type, children, positions, root.length + delta, root.propValues).balance();
  }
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
          let tree = null;
          bench: {
            metrics = {path: 'full', bytesReparsed: 0, unitsConverted: 0,
              scannedEntries: 0, copiedEntries: 0, shiftedEntries: 0};
          }
          const doc = input instanceof DocInput ? input.doc : null;
          // CodeMirror marks the initial viewport parse partial even though
          // we built the entire tree. Reuse it only for the identical Text.
          const previous = fragments[0];
          if (doc && previous && previous.from === 0 && previous.to === doc.length &&
              previous.offset === 0 && sources.get(previous.tree) === doc) {
            parsedPos = input.length;
            bench: options.record?.({...metrics, path: 'reuse'});
            return previous.tree;
          }
          const transaction = doc && transactions.get(doc);
          const oldTree = transaction?.tree.deref(), oldDoc = transaction?.oldDoc.deref();
          const eligible = oldTree && oldDoc && sources.get(oldTree) === oldDoc && oldTree.length === oldDoc.length;
          if (eligible) {
            const c = transaction.change;
            // Resolve a top-level block, never an inline descendant.
            let node = oldTree.resolve(c.fromA, 1);
            if (!node.parent && c.fromA > 0) node = oldTree.resolve(c.fromA, -1);
            // Backspace on the empty line between two paragraphs.
            if (!node.parent && c.fromA > 0 && c.toA === c.fromA + 1 && c.fromB === c.toB)
              node = oldTree.topNode.childBefore(c.fromA) ?? node;
            while (node.parent && node.parent.parent) node = node.parent;
            const heading = /^ATXHeading[1-6]$/.test(node.name);
            let end = node.to;
            if (node.name === 'Paragraph' && c.toA > end && c.fromA >= end &&
                c.toA <= end + 2 && c.fromB === c.toB && oldDoc.sliceString(end, end + 2) === '\n\n') {
              const next = node.nextSibling;
              if (next?.name === 'Paragraph' && next.from === end + 2) end = next.to;
            }
            if (node.parent && (heading || node.name === 'Paragraph') &&
                c.fromA >= node.from && c.toA <= end &&
                c.fromB === c.fromA && c.toB <= doc.length) {
              const oldBlock = oldDoc.sliceString(node.from, end);
              const delta = (c.toB - c.fromB) - (c.toA - c.fromA);
              const newTo = end + delta;
              const newBlock = doc.sliceString(node.from, newTo);
              const removed = oldDoc.sliceString(c.fromA, c.toA);
              const inserted = doc.sliceString(c.fromB, c.toB);
              // Blank-line isolation prevents changes to neighboring blocks,
              // including setext headings and lazy paragraph continuations.
              const line = oldDoc.lineAt(node.from);
              const before = node.from === line.from && (line.number === 1 || /^[ \t]*$/.test(oldDoc.line(line.number - 1).text));
              const last = end === line.to ? line : oldDoc.lineAt(end);
              const after = end === last.to && (last.number === oldDoc.lines || /^[ \t]*$/.test(oldDoc.line(last.number + 1).text));
              const allowed = /^[\p{L} ]*$/u;
              const safeBlock = heading ? /^(#{1,6})[ \t]+[\p{L}0-9; \t]+$/u.test(oldBlock) :
                !/[[\]<>`\\&_{}]/u.test(oldBlock);
              // Letter neighbors avoid changing emphasis flanking or Markdown
              // block syntax, and reject edits splitting surrogate pairs.
              const left = oldBlock.slice(0, c.fromA - node.from);
              const right = oldBlock.slice(c.toA - node.from);
              const neighbors = /\p{L}$/u.test(left) && /^\p{L}/u.test(right);
              const append = !right && !removed && /\p{L}$/u.test(left) && /^\p{L}+$/u.test(inserted);
              const lineStart = !heading && left.endsWith('\n') && /^\p{L}/u.test(right) &&
                /^\p{L}*$/u.test(removed) && /^\p{L}*$/u.test(inserted);
              const wordEdit = safeBlock && (neighbors || append || lineStart) && allowed.test(removed) && allowed.test(inserted);
              const lineEdit = !heading && safeBlock &&
                ((!removed && /^\n{1,2}$/.test(inserted)) || (!inserted && /^\n{1,2}$/.test(removed))) &&
                /\S/u.test(left) && /^\n? {0,3}\p{L}/u.test(right);
              // Accept replacing a selection by its wrapped (or unwrapped)
              // text as well as typing the two marks in distinct transactions.
              const wrapped = (outer, inner) => ['*', '**', '_', '__'].some(mark =>
                outer.length === inner.length + 2 * mark.length && outer.startsWith(mark) &&
                outer.endsWith(mark) && outer.slice(mark.length, -mark.length) === inner);
              const emphasisEdit = !heading && !/[[\]<>`\\&{}]/u.test(oldBlock) &&
                (transaction.markersOnly || wrapped(inserted, removed) || wrapped(removed, inserted));
              if (before && after && (wordEdit || emphasisEdit || lineEdit)) {
                try {
                  const local = parse(newBlock);
                  const localNode = local.topNode.firstChild;
                  const second = localNode?.nextSibling;
                  const split = lineEdit && second?.name === 'Paragraph' && !second.nextSibling &&
                    newBlock.slice(localNode.to, second.from) === '\n\n';
                  if (localNode && localNode.name === node.name && localNode.from === 0 &&
                      (second ? split && second.to === newBlock.length : localNode.to === newBlock.length)) {
                    tree = second || end !== node.to
                      ? replaceBlocks(oldTree, node.from, end, local, delta)
                      : splice(oldTree, 0, node.from, node.to, node, localNode.toTree(), delta);
                    bench: if (tree) metrics.path = heading ? 'heading' : 'paragraph';
                  }
                } catch { /* Unsupported local syntax: use the full parser. */ }
              }
            }
          }
          if (!tree && eligible && commonMark) {
            tree = reparseRange(oldDoc, oldTree, doc, transaction.change, parse, replaceBlocks);
            bench: if (tree) metrics.path = 'range';
          }
          if (!tree) {
            tree = commonMark && input.length > chunkSize
              ? parseChunks(input, parse)
              : parse(input.read(0, input.length));
            if (balance) tree = tree.balance();
          }
          if (doc && tree.length === doc.length) sources.set(tree, doc);
          parsedPos = input.length;
          bench: options.record?.(metrics);
          return tree;
        }
      };
    }
  }();
}
