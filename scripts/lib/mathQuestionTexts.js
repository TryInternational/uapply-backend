/**
 * Maths bank questions whose WORDING is wrong, and the wording that is right.
 * Used by scripts/fix-maths-question-text.js.
 *
 * A question is found by a distinctive fragment of its text, not by its id:
 * the staging and production banks were loaded separately and need not share
 * ids. It is changed only when it is exactly as described here — the wrong
 * fragment present once, and the marked answer the one named below — so a
 * question that has already been corrected, or edited into something else, is
 * reported and left alone. Only `question` (and `updatedAt`) is written.
 */
const { normalizeLatex } = require('../../src/utils/mathQuestionText');

const CORRECTIONS = [
  {
    testType: 'MathEnglish',
    from: '(x^1 y^2 z^{-3})^4',
    to: '(x^{-1} y^2 z^{-3})^4',
    expectMarked: '\\frac{y^{23}}{x^{16} z^{30}}',
    why:
      'As printed the expression works out to y^23 / (x^8 z^30), which is not among the four ' +
      'options; the marked answer y^23 / (x^16 z^30) is what x^{-1} gives. The Arabic bank ' +
      'carries the same question correctly (ma-066).',
  },
];

const tidy = (value) =>
  String(value === undefined || value === null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim();

/** The text as the bank means it, with the known escaping damage repaired. */
const asMeant = (value) => tidy(normalizeLatex(String(value === undefined || value === null ? '' : value)));

/**
 * The same, with the outer maths delimiters taken off, so that `$\frac{a}{b}$`
 * and `\( \frac{a}{b} \)` and `\frac{a}{b}` compare as the one expression
 * the bank writes three ways.
 */
const bare = (value) => {
  let text = asMeant(value);
  const dollars = text.match(/^\$([\s\S]*)\$$/);
  if (dollars) [, text] = dollars;
  const parens = text.match(/^\\\(([\s\S]*)\\\)$/);
  if (parens) [, text] = parens;
  return tidy(text);
};

/** Does this bank question carry the wording this correction is about? */
const isQuestion = (doc, correction) =>
  doc.testType === correction.testType && asMeant(doc.question).includes(tidy(correction.from));

/**
 * What to do with one bank question.
 * @returns {{action: 'fix', question: string}|{action: 'already-right'}|{action: 'unexpected', reason: string}}
 */
const planFor = (doc, correction) => {
  const text = String(doc.question || '');
  const occurrences = text.split(correction.from).length - 1;
  if (occurrences === 0) return { action: 'already-right' };
  if (occurrences > 1) return { action: 'unexpected', reason: `the wording appears ${occurrences} times` };

  const options = Array.isArray(doc.options) ? doc.options : [];
  const marked = options.filter((option) => option.answer === true);
  if (marked.length !== 1) return { action: 'unexpected', reason: `${marked.length} options are marked right` };
  if (bare(marked[0].text) !== bare(correction.expectMarked)) {
    return { action: 'unexpected', reason: `the marked answer is "${asMeant(marked[0].text)}", not the one expected` };
  }
  return { action: 'fix', question: text.replace(correction.from, correction.to) };
};

/** Look at the bank and say what would change. Reads only. */
const review = async (collection) => {
  const docs = await collection.find({ testType: { $in: [...new Set(CORRECTIONS.map((c) => c.testType))] } }).toArray();
  const rows = [];
  CORRECTIONS.forEach((correction) => {
    const found = docs.filter((doc) => isQuestion(doc, correction));
    if (!found.length) rows.push({ correction, doc: null, plan: { action: 'not-found' } });
    found.forEach((doc) => rows.push({ correction, doc, plan: planFor(doc, correction) }));
  });
  return rows;
};

/**
 * Make the changes `review` planned. A question is written only if its wording
 * is still what was reviewed, so nothing edited in between is overwritten.
 * @returns {Promise<number>} how many questions were changed
 */
const apply = async (collection, rows) => {
  const results = await Promise.all(
    rows
      .filter(({ plan }) => plan.action === 'fix')
      .map(({ doc, plan }) =>
        collection.updateOne(
          { _id: doc._id, question: doc.question },
          { $set: { question: plan.question, updatedAt: new Date() } }
        )
      )
  );
  return results.reduce((changed, result) => changed + result.modifiedCount, 0);
};

module.exports = { CORRECTIONS, tidy, asMeant, bare, isQuestion, planFor, review, apply };
