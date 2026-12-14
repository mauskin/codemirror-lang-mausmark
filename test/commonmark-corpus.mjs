import {readFile} from 'node:fs/promises';
import {parser as reference} from '@lezer/markdown';
import {createParser, ParseMode} from 'mausmark';
import {createCompactAdapter} from '../compact.js';

// Optional argument: a local spec.json in the same format, e.g. for another spec version.
const examples = process.argv[2] ? JSON.parse(await readFile(process.argv[2], 'utf8')) :
  await (await fetch('https://spec.commonmark.org/0.31.2/spec.json')).json();
let sample;
const parser = createCompactAdapter(await createParser(), {
  dialect: ParseMode.COMMONMARK | ParseMode.NO_TABLE, record(value) { sample = value; }
});
const groups = {match: [], different: [], unmapped: [], invalid: []};
for (const {example, markdown} of examples) {
  try {
    const tree = parser.parse(markdown);
    const actual = tree.cursor(), expected = reference.parse(markdown).cursor();
    let same = true, moreExpected = true;
    do {
      const parent = actual.node.parent;
      if (actual.from > actual.to || (parent && (actual.from < parent.from || actual.to > parent.to)))
        throw new Error(`invalid ${actual.name} range [${actual.from},${actual.to})`);
      if (!moreExpected || actual.name !== expected.name || actual.from !== expected.from || actual.to !== expected.to)
        same = false;
      if (moreExpected) moreExpected = expected.next();
    } while (actual.next());
    if (sample.unmapped?.length) groups.unmapped.push(example);
    else if (!same || moreExpected) groups.different.push(example);
    else groups.match.push(example);
  } catch (error) {
    groups.invalid.push(example);
    console.error(`Example ${example}: ${error.message}`);
  }
}
for (const [group, ids] of Object.entries(groups))
  console.log(`${group}: ${ids.length}${group === 'match' ? '' : ' — ' + ids.join(', ')}`);
if (groups.invalid.length || groups.unmapped.length) process.exitCode = 1;
// Baseline for the default 0.31.2 fixture. Other corpora may number examples differently.
if (!process.argv[2]) {
  const knownDifferences = [4, 9, 108, 257, 258, 271, 286, 287, 288, 290, 291, 295, 297,
    310, 311, 312, 313, 512, 528, 546, 547, 590];
  if (examples.length !== 652 || String(groups.different) !== String(knownDifferences)) {
    console.error('CommonMark editor-tree coverage changed; review differences before updating the baseline.');
    process.exitCode = 1;
  }
}
