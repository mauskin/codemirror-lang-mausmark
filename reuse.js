import {Parser, Tree} from '@lezer/common';
import {DocInput, syntaxTree} from '@codemirror/language';
import {StateField} from '@codemirror/state';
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

// Replace a top-level block, including blocks packed into a TreeBuffer.
// Entries are Tree child slots or four-word TreeBuffer node records.
// Scanned counts candidate slots/records examined. Copied counts child slots
// copied in both arrays once, plus every record copied by buffer slices
// (including descendants). Shifted counts copied positions adjusted by delta
// or by a nonzero buffer-slice origin, even when delta is zero.
function splice(current, offset, from, to, node, replacement, delta, metrics) {
  if (!(current instanceof Tree)) {
    const data = current.buffer;
    if (!data || typeof current.slice !== 'function') return null;
    for (let i = 0; i < data.length; i = data[i + 3]) {
      metrics.scannedEntries++;
      const end = data[i + 3];
      if (offset + data[i + 1] !== from || offset + data[i + 2] !== to ||
          current.set.types[data[i]] !== node.type) continue;
      const children = [], positions = [];
      if (i) {
        metrics.copiedEntries += i / 4;
        children.push(current.slice(0, i, 0)); positions.push(0);
      }
      children.push(replacement); positions.push(from - offset);
      if (end < data.length) {
        const next = data[end + 1];
        metrics.copiedEntries += (data.length - end) / 4;
        if (next) metrics.shiftedEntries += (data.length - end) / 4;
        children.push(current.slice(end, data.length, next)); positions.push(next + delta);
      }
      return new Tree(current.type, children, positions, current.length + delta);
    }
    return null;
  }
  if (offset === from && current.length === to - from && current.type === node.type) return replacement;
  for (let i = 0; i < current.children.length; i++) {
    metrics.scannedEntries++;
    const child = current.children[i], pos = offset + current.positions[i];
    if (pos > from || pos + child.length < to) continue;
    const updated = splice(child, pos, from, to, node, replacement, delta, metrics);
    if (!updated) continue;
    const children = current.children.slice(), positions = Array.from(current.positions);
    metrics.copiedEntries += children.length;
    metrics.shiftedEntries += positions.length - i - 1;
    children[i] = updated;
    for (let j = i + 1; j < positions.length; j++) positions[j] += delta;
    return new Tree(current.type, children, positions, current.length + delta, current.propValues);
  }
  return null;
}

export function createReuseAdapter(engine, record, {balance = false, dialect} = {}) {
  // A tree is eligible only if this adapter produced it for this exact Text.
  const sources = new WeakMap();
  let compactSample;
  const compact = createCompactAdapter(engine, sample => { compactSample = sample; }, dialect);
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
          let tree = null, path = 'full', bytesReparsed = 0, unitsConverted = 0;
          let scannedEntries = 0, copiedEntries = 0, shiftedEntries = 0;
          const doc = input instanceof DocInput ? input.doc : null;
          const transaction = doc && transactions.get(doc);
          const oldTree = transaction?.tree.deref(), oldDoc = transaction?.oldDoc.deref();
          if (oldTree && oldDoc && sources.get(oldTree) === oldDoc && oldTree.length === oldDoc.length) {
            const c = transaction.change;
            // Resolve a top-level block, never an inline descendant.
            let node = oldTree.resolve(c.fromA, 1);
            if (!node.parent && c.fromA > 0) node = oldTree.resolve(c.fromA, -1);
            while (node.parent && node.parent.parent) node = node.parent;
            const heading = /^ATXHeading[1-6]$/.test(node.name);
            if (node.parent && (heading || node.name === 'Paragraph') &&
                c.fromA >= node.from && c.toA <= node.to &&
                c.fromB === c.fromA && c.toB <= doc.length) {
              const oldBlock = oldDoc.sliceString(node.from, node.to);
              const delta = (c.toB - c.fromB) - (c.toA - c.fromA);
              const newTo = node.to + delta;
              const newBlock = doc.sliceString(node.from, newTo);
              const removed = oldDoc.sliceString(c.fromA, c.toA);
              const inserted = doc.sliceString(c.fromB, c.toB);
              // Blank-line isolation prevents changes to neighboring blocks,
              // including setext headings and lazy paragraph continuations.
              const line = oldDoc.lineAt(node.from);
              const before = node.from === line.from && (line.number === 1 || /^[ \t]*$/.test(oldDoc.line(line.number - 1).text));
              const after = node.to === line.to && (line.number === oldDoc.lines || /^[ \t]*$/.test(oldDoc.line(line.number + 1).text));
              const allowed = /^[\p{L} ]*$/u;
              const safeBlock = heading ? /^(#{1,6})[ \t]+[\p{L}0-9; \t]+$/u.test(oldBlock) :
                !/[[\]<>`\\&_{}]/u.test(oldBlock);
              // Letter neighbors avoid changing emphasis flanking or Markdown
              // block syntax, and reject edits splitting surrogate pairs.
              const left = oldBlock.slice(0, c.fromA - node.from);
              const right = oldBlock.slice(c.toA - node.from);
              const neighbors = /\p{L}$/u.test(left) && /^\p{L}/u.test(right);
              const append = !right && !removed && /\p{L}$/u.test(left) && /^\p{L}+$/u.test(inserted);
              const wordEdit = safeBlock && (neighbors || append) && allowed.test(removed) && allowed.test(inserted);
              // Accept replacing a selection by its wrapped (or unwrapped)
              // text as well as typing the two marks in distinct transactions.
              const wrapped = (outer, inner) => ['*', '**', '_', '__'].some(mark =>
                outer.length === inner.length + 2 * mark.length && outer.startsWith(mark) &&
                outer.endsWith(mark) && outer.slice(mark.length, -mark.length) === inner);
              const emphasisEdit = !heading && !/[[\]<>`\\&{}]/u.test(oldBlock) &&
                (transaction.markersOnly || wrapped(inserted, removed) || wrapped(removed, inserted));
              if (before && after && (wordEdit || emphasisEdit)) {
                compactSample = null;
                try {
                  const local = compact.parse(newBlock);
                  bytesReparsed += compactSample.bytesReparsed;
                  unitsConverted += compactSample.unitsConverted;
                  const localNode = local.topNode.firstChild;
                  if (localNode && !localNode.nextSibling && localNode.name === node.name &&
                      localNode.from === 0 && localNode.to === newBlock.length) {
                    const metrics = {scannedEntries: 0, copiedEntries: 0, shiftedEntries: 0};
                    tree = splice(oldTree, 0, node.from, node.to, node, localNode.toTree(), delta, metrics);
                    if (tree) {
                      ({scannedEntries, copiedEntries, shiftedEntries} = metrics);
                      path = heading ? 'heading' : 'paragraph';
                    }
                  }
                } catch { /* Unsupported local syntax: use the full parser. */ }
              }
            }
          }
          if (!tree) {
            compactSample = null;
            tree = compact.parse(input.read(0, input.length));
            if (balance) tree = tree.balance();
            bytesReparsed += compactSample.bytesReparsed;
            unitsConverted += compactSample.unitsConverted;
          }
          if (doc && tree.length === doc.length) sources.set(tree, doc);
          parsedPos = input.length;
          record?.({path, bytesReparsed, unitsConverted, scannedEntries, copiedEntries, shiftedEntries});
          return tree;
        }
      };
    }
  }();
}
