/**
 * Questions in the aptitude bank whose marked answer is wrong, and the answer
 * that is right. Used by scripts/fix-test-question-keys.js.
 *
 * A question is found by its wording, not its id: the staging and production
 * banks were loaded separately and need not share ids. It is changed only when
 * it is exactly as it was found (the wrong option marked, the right one there
 * and unmarked). Anything else is reported and left alone.
 */

const CORRECTIONS = [
  {
    testType: 'English',
    question: 'I recommend you eat ______ apple pie at this restaurant.',
    marked: 'a',
    right: 'the',
    why: '"a apple pie" is not English; the sentence wants "the apple pie".',
  },
  {
    testType: 'English',
    question: 'If we ______ to believe the weather report, schools may be closed tomorrow.',
    marked: 'should',
    right: 'are',
    why: '"If we are to believe…" is the expression; "should to believe" is not English.',
  },
];

const tidy = (value) =>
  String(value === undefined || value === null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim();

/** Does this bank question carry the wording of this correction? */
const isQuestion = (doc, correction) =>
  doc.testType === correction.testType && tidy(doc.question) === tidy(correction.question);

/**
 * What to do with one bank question for one correction.
 * @returns {{action: 'fix', options: Array}|{action: 'already-right'}|{action: 'unexpected', reason: string}}
 */
const planFor = (doc, correction) => {
  const options = Array.isArray(doc.options) ? doc.options : [];
  const marked = options.filter((option) => option.answer === true);
  const right = options.filter((option) => tidy(option.text) === tidy(correction.right));

  if (right.length !== 1) {
    return { action: 'unexpected', reason: `"${correction.right}" is an option ${right.length} times, not once` };
  }
  if (marked.length === 1 && marked[0] === right[0]) return { action: 'already-right' };
  if (marked.length !== 1 || tidy(marked[0].text) !== tidy(correction.marked)) {
    const now = marked.map((option) => `"${tidy(option.text)}"`).join(', ') || 'nothing';
    return { action: 'unexpected', reason: `${now} is marked, not "${correction.marked}"` };
  }
  return {
    action: 'fix',
    options: options.map((option) => ({ ...option, answer: option === right[0] })),
  };
};

/**
 * Look at the bank and say what would change.
 * @param {import('mongodb').Collection} collection - testquestions
 * @returns {Promise<Array<{correction: Object, doc: Object|null, plan: Object}>>}
 */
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
 * Make the changes `review` planned. A question is written only if its options
 * are still what was reviewed, so nothing edited in between is overwritten.
 * @returns {Promise<number>} how many questions were changed
 */
const apply = async (collection, rows) => {
  const results = await Promise.all(
    rows
      .filter(({ plan }) => plan.action === 'fix')
      .map(({ doc, plan }) =>
        collection.updateOne(
          { _id: doc._id, options: doc.options },
          { $set: { options: plan.options, updatedAt: new Date() } }
        )
      )
  );
  return results.reduce((changed, result) => changed + result.modifiedCount, 0);
};

module.exports = { CORRECTIONS, isQuestion, planFor, review, apply, tidy };
