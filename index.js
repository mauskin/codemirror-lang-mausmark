import {foldService, indentUnit, Language, languageDataProp, LanguageDescription, LanguageSupport, ParseContext, syntaxTree} from '@codemirror/language';
import {countColumn, EditorSelection, Prec} from '@codemirror/state';
import {keymap} from '@codemirror/view';
import {Parser, parseMixed} from '@lezer/common';
import {ParseMode} from 'mausmark';
import {data} from './compact.js';
import {createReuseAdapter, reuseTransactions} from './reuse.js';

export function mausmark({
    parser,
    dialect = ParseMode.COMMONMARK | ParseMode.NO_TABLE,
    codeLanguages,
    defaultCodeLanguage,
    htmlTagLanguage,
    addKeymap = true
}) {
  const support = [Prec.high(reuseTransactions), headingFolds];
  let defaultCode = defaultCodeLanguage;
  if (defaultCodeLanguage instanceof LanguageSupport) {
    support.push(defaultCodeLanguage.support);
    defaultCode = defaultCodeLanguage.language;
  }
  let htmlParser = null;
  if (htmlTagLanguage instanceof LanguageSupport) {
    support.push(htmlTagLanguage.support);
    htmlParser = htmlTagLanguage.language.parser;
  } else if (htmlTagLanguage) {
      htmlParser = htmlTagLanguage.parser;
  }
  const codeParser = codeLanguages || defaultCode ? findCodeParser(codeLanguages, defaultCode) : null;

  const adapter = createReuseAdapter(parser, null, {dialect, balance: true});
  const wrap = (
    codeParser || htmlParser
    ? nestLanguages(codeParser, htmlParser)
    : null
  );
  const outer = wrap ? new class extends Parser {
    createParse(input, fragments, ranges) {
      return wrap(adapter.createParse(input, fragments, ranges), input, fragments, ranges);
    }
  }() : adapter;
  const language = new Language(data, outer, [], 'markdown');
  if (addKeymap) {
    support.push(Prec.high(keymap.of([
      {key: 'Enter', run: insertNewlineContinueMarkup},
      {key: 'Backspace', run: deleteMarkupBackward}
    ])));
  }
  return new LanguageSupport(language, support);
}

// The code below follows @codemirror/lang-markdown and @lezer/markdown
// (MIT, see LICENSE), adapted to this language's tree.

function findCodeParser(languages, defaultLanguage) {
  return info => {
    if (info && languages) {
      info = /\S*/.exec(info)[0];
      const found = typeof languages === 'function' ? languages(info) :
        LanguageDescription.matchLanguageName(languages, info, true);
      if (found instanceof LanguageDescription)
        return found.support ? found.support.language.parser : ParseContext.getSkippingParser(found.load());
      if (found) return found.parser;
    }
    return defaultLanguage ? defaultLanguage.parser : null;
  };
}

function nestLanguages(codeParser, htmlParser) {
  return parseMixed((node, input) => {
    const name = node.name;
    if (codeParser && (name === 'CodeBlock' || name === 'FencedCode')) {
      const infoNode = name === 'FencedCode' ? node.node.getChild('CodeInfo') : null;
      const parser = codeParser(infoNode ? input.read(infoNode.from, infoNode.to) : '');
      if (parser) return {parser, overlay: node => node.name === 'CodeText', bracketed: name === 'FencedCode'};
    } else if (htmlParser && (name === 'HTMLBlock' || name === 'HTMLTag' || name === 'CommentBlock')) {
      // Leave quote marks inside HTML blocks to the outer tree.
      const ranges = [];
      for (let child = node.node.firstChild, pos = node.from;; child = child.nextSibling) {
        const next = child ? child.from : node.to;
        if (next > pos) ranges.push({from: pos, to: next});
        if (!child) break;
        pos = child.to;
      }
      return {parser: htmlParser, overlay: ranges};
    }
    return null;
  });
}

// The innermost language at pos is this one, not code or HTML nested in it.
function isActiveAt(state, pos, side) {
  let node = syntaxTree(state).resolveInner(pos, side);
  while (node.parent && !node.type.isTop) node = node.parent;
  return node.type.prop(languageDataProp) === data;
}

function headingLevel(node) {
  const match = /^(?:ATX|Setext)Heading(\d)$/.exec(node.name);
  return match ? +match[1] : null;
}

// Fold a heading's section up to the next heading of the same or higher level.
const headingFolds = foldService.of((state, start, end) => {
  for (let node = syntaxTree(state).resolveInner(end, -1); node; node = node.parent) {
    if (node.from < start) break;
    const level = headingLevel(node);
    if (level === null) continue;
    let last = node;
    for (let next; (next = last.nextSibling) && !(headingLevel(next) !== null && headingLevel(next) <= level);) last = next;
    if (last.to > end) return {from: end, to: last.to};
  }
  return null;
});

class Context {
  constructor(node, from, to, spaceBefore, spaceAfter, type, item) {
    this.node = node;
    this.from = from;
    this.to = to;
    this.spaceBefore = spaceBefore;
    this.spaceAfter = spaceAfter;
    this.type = type;
    this.item = item;
  }

  blank(maxWidth, trailing = true) {
    let result = this.spaceBefore + (this.node.name === 'Blockquote' ? '>' : '');
    if (maxWidth != null) {
      while (result.length < maxWidth) result += ' ';
      return result;
    }
    for (let i = this.to - this.from - result.length - this.spaceAfter.length; i > 0; i--) result += ' ';
    return result + (trailing ? this.spaceAfter : '');
  }

  marker(doc, add) {
    const number = this.node.name === 'OrderedList' ? String(+itemNumber(this.item, doc)[2] + add) : '';
    return this.spaceBefore + number + this.type + this.spaceAfter;
  }
}

function getContext(node, doc) {
  const nodes = [], context = [];
  for (let cur = node; cur; cur = cur.parent) {
    if (cur.name === 'FencedCode') return context;
    if (cur.name === 'ListItem' || cur.name === 'Blockquote') nodes.push(cur);
  }
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i], line = doc.lineAt(node.from), startPos = node.from - line.from;
    const text = line.text.slice(startPos);
    let match;
    if (node.name === 'Blockquote' && (match = /^ *>( ?)/.exec(text))) {
      context.push(new Context(node, startPos, startPos + match[0].length, '', match[1], '>', null));
    } else if (node.name === 'ListItem' && node.parent.name === 'OrderedList' && (match = /^( *)\d+([.)])( *)/.exec(text))) {
      let after = match[3], len = match[0].length;
      if (after.length >= 4) {
        after = after.slice(0, after.length - 4);
        len -= 4;
      }
      context.push(new Context(node.parent, startPos, startPos + len, match[1], after, match[2], node));
    } else if (node.name === 'ListItem' && node.parent.name === 'BulletList' && (match = /^( *)([-+*])( {1,4}\[[ xX]\])?( +)/.exec(text))) {
      let after = match[4], len = match[0].length;
      if (after.length > 4) {
        after = after.slice(0, after.length - 4);
        len -= 4;
      }
      const type = match[2] + (match[3] ? match[3].replace(/[xX]/, ' ') : '');
      context.push(new Context(node.parent, startPos, startPos + len, match[1], after, type, node));
    }
  }
  return context;
}

function itemNumber(item, doc) {
  return /^(\s*)(\d+)(?=[.)])/.exec(doc.sliceString(item.from, item.from + 10));
}

function renumberList(after, doc, changes, offset = 0) {
  for (let prev = -1, node = after;;) {
    if (node.name === 'ListItem') {
      const m = itemNumber(node, doc), number = +m[2];
      if (prev >= 0) {
        if (number !== prev + 1) return;
        changes.push({from: node.from + m[1].length, to: node.from + m[0].length, insert: String(prev + 2 + offset)});
      }
      prev = number;
    }
    const next = node.nextSibling;
    if (!next) break;
    node = next;
  }
}

function normalizeIndent(content, state) {
  const blank = /^[ \t]*/.exec(content)[0].length;
  if (!blank || state.facet(indentUnit) !== '\t') return content;
  let space = '';
  for (let i = countColumn(content, 4, blank); i > 0;) {
    if (i >= 4) { space += '\t'; i -= 4; }
    else { space += ' '; i--; }
  }
  return space + content.slice(blank);
}

function nonTightList(node, doc) {
  if (node.name !== 'OrderedList' && node.name !== 'BulletList') return false;
  const first = node.firstChild, second = node.getChild('ListItem', 'ListItem');
  if (!second) return false;
  const line1 = doc.lineAt(first.to), line2 = doc.lineAt(second.from);
  return line1.number + (/^[\s>]*$/.test(line1.text) ? 0 : 1) < line2.number;
}

function blankLine(context, state, line) {
  let insert = '';
  for (let i = 0, e = context.length - 2; i <= e; i++) {
    insert += context[i].blank(i < e ? countColumn(line.text, 4, context[i + 1].from) - insert.length : null, i < e);
  }
  return normalizeIndent(insert, state);
}

// Continue list and quote markup on Enter; an Enter on an empty item
// removes one level instead.
export function insertNewlineContinueMarkup({state, dispatch}) {
  const tree = syntaxTree(state), {doc} = state;
  let dont = null;
  const changes = state.changeByRange(range => {
    if (!range.empty || !isActiveAt(state, range.from, -1) && !isActiveAt(state, range.from, 1))
      return dont = {range};
    const pos = range.from, line = doc.lineAt(pos);
    const context = getContext(tree.resolveInner(pos, -1), doc);
    while (context.length && context[context.length - 1].from > pos - line.from) context.pop();
    if (!context.length) return dont = {range};
    const inner = context[context.length - 1];
    if (inner.to - inner.spaceAfter.length > pos - line.from) return dont = {range};
    const emptyLine = pos >= inner.to - inner.spaceAfter.length && !/\S/.test(line.text.slice(inner.to));
    if (inner.item && emptyLine) {
      if (inner.item.from < line.from && !/^[\s>]*$/.test(line.text.slice(0, inner.to))) return dont = {range};
      const first = inner.node.firstChild, second = inner.node.getChild('ListItem', 'ListItem');
      // Not the second item, or a blank line before: delete a level of markup.
      if (first.to >= pos || second && second.to < pos ||
          line.from > 0 && !/[^\s>]/.test(doc.lineAt(line.from - 1).text)) {
        const next = context.length > 1 ? context[context.length - 2] : null;
        let delTo, insert = '';
        if (next && next.item) {
          delTo = line.from + next.from;
          insert = next.marker(doc, 1);
        } else {
          delTo = line.from + (next ? next.to : 0);
        }
        const changes = [{from: delTo, to: pos, insert}];
        if (inner.node.name === 'OrderedList') renumberList(inner.item, doc, changes, -2);
        if (next && next.node.name === 'OrderedList') renumberList(next.item, doc, changes);
        return {range: EditorSelection.cursor(delTo + insert.length), changes};
      }
      // Move the second item down, making a tight two-item list non-tight.
      const insert = blankLine(context, state, line);
      return {range: EditorSelection.cursor(pos + insert.length + 1), changes: {from: line.from, insert: insert + state.lineBreak}};
    }
    if (inner.node.name === 'Blockquote' && emptyLine && line.from) {
      const prevLine = doc.lineAt(line.from - 1), quoted = />\s*$/.exec(prevLine.text);
      // Two aligned empty quoted lines in a row end the quote.
      if (quoted && quoted.index === inner.from) {
        const changes = state.changes([{from: prevLine.from + quoted.index, to: prevLine.to},
          {from: line.from + inner.from, to: line.to}]);
        return {range: range.map(changes), changes};
      }
    }
    const changes = [];
    if (inner.node.name === 'OrderedList') renumberList(inner.item, doc, changes);
    const continued = inner.item && inner.item.from < line.from;
    let insert = '';
    if (!continued || /^[\s\d.)\-+*>]*/.exec(line.text)[0].length >= inner.to) {
      for (let i = 0, e = context.length - 1; i <= e; i++) {
        insert += i === e && !continued ? context[i].marker(doc, 1) :
          context[i].blank(i < e ? countColumn(line.text, 4, context[i + 1].from) - insert.length : null);
      }
    }
    let from = pos;
    while (from > line.from && /\s/.test(line.text.charAt(from - line.from - 1))) from--;
    insert = normalizeIndent(insert, state);
    if (nonTightList(inner.node, doc)) insert = blankLine(context, state, line) + state.lineBreak + insert;
    changes.push({from, to: pos, insert: state.lineBreak + insert});
    return {range: EditorSelection.cursor(from + insert.length + 1), changes};
  });
  if (dont) return false;
  dispatch(state.update(changes, {scrollIntoView: true, userEvent: 'input'}));
  return true;
}

function isMark(node) {
  return node.name === 'QuoteMark' || node.name === 'ListMark';
}

function contextNodeForDelete(tree, pos) {
  let node = tree.resolveInner(pos, -1), scan = pos;
  if (isMark(node)) {
    scan = node.from;
    node = node.parent;
  }
  for (let prev; (prev = node.childBefore(scan));) {
    if (isMark(prev)) {
      scan = prev.from;
    } else if (prev.name === 'OrderedList' || prev.name === 'BulletList') {
      node = prev.lastChild;
      scan = node.to;
    } else break;
  }
  return node;
}

// Delete one level of list or quote markup before the cursor. A list
// marker first becomes spaces so the item can continue as a paragraph.
export function deleteMarkupBackward({state, dispatch}) {
  const tree = syntaxTree(state);
  let dont = null;
  const changes = state.changeByRange(range => {
    const pos = range.from, {doc} = state;
    if (range.empty && isActiveAt(state, range.from, -1)) {
      const line = doc.lineAt(pos);
      const context = getContext(contextNodeForDelete(tree, pos), doc);
      if (context.length) {
        const inner = context[context.length - 1];
        const spaceEnd = inner.to - inner.spaceAfter.length + (inner.spaceAfter ? 1 : 0);
        if (pos - line.from > spaceEnd && !/\S/.test(line.text.slice(spaceEnd, pos - line.from)))
          return {range: EditorSelection.cursor(line.from + spaceEnd), changes: {from: line.from + spaceEnd, to: pos}};
        // Only on the line that has the construct's syntax, or when only
        // indentation precedes the cursor.
        if (pos - line.from === spaceEnd &&
            (inner.item && line.from <= inner.item.from || /^[\s>]*$/.test(line.text.slice(0, inner.to)))) {
          const start = line.from + inner.from;
          if (inner.item && inner.node.from < inner.item.from && /\S/.test(line.text.slice(inner.from, inner.to))) {
            let insert = inner.blank(countColumn(line.text, 4, inner.to) - countColumn(line.text, 4, inner.from));
            if (start === line.from) insert = normalizeIndent(insert, state);
            return {range: EditorSelection.cursor(start + insert.length), changes: {from: start, to: line.from + inner.to, insert}};
          }
          if (start < pos) return {range: EditorSelection.cursor(start), changes: {from: start, to: pos}};
        }
      }
    }
    return dont = {range};
  });
  if (dont) return false;
  dispatch(state.update(changes, {scrollIntoView: true, userEvent: 'delete'}));
  return true;
}
