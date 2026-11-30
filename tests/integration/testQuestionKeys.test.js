const request = require('supertest');
const httpStatus = require('http-status');
const app = require('../../src/app');
const setupTestDB = require('../utils/setupTestDB');
const { TestQuestion } = require('../../src/models');
const { CORRECTIONS, review, apply } = require('../../scripts/lib/testQuestionKeys');

setupTestDB();

/**
 * Correcting bank questions whose marked answer is wrong
 * (scripts/fix-test-question-keys.js).
 *
 * The aptitude test is marked against the option a question has `answer: true`
 * on, so a wrong mark costs every student who answers correctly. The script
 * may change that mark and nothing else, and only on a question that is
 * exactly as it was found.
 */
describe('correcting the marked answer of a bank question', () => {
  const collection = () => TestQuestion.collection;

  // The two questions as the bank holds them.
  const applePie = (extra = {}) => ({
    question: 'I recommend you eat ______ apple pie at this restaurant.',
    options: [
      { text: 'many', answer: false, key: 1 },
      { text: 'the', answer: false, key: 2 },
      { text: 'a few', answer: false, key: 3 },
      { text: 'a', answer: true, key: 4 },
    ],
    testType: 'English',
    section: 'Grammar',
    language: 'English',
    ...extra,
  });
  const weather = (extra = {}) => ({
    question: 'If we ______ to believe the weather report, schools may be closed tomorrow.',
    options: [
      { text: 'should', answer: true, key: 1 },
      { text: 'shall', answer: false, key: 2 },
      { text: 'can', answer: false, key: 3 },
      { text: 'are', answer: false, key: 4 },
    ],
    testType: 'English',
    section: 'Grammar',
    language: 'English',
    ...extra,
  });
  // A question nobody has asked to change.
  const other = () => ({
    question: 'She ______ to the shop yesterday.',
    options: [
      { text: 'go', answer: false, key: 1 },
      { text: 'went', answer: true, key: 2 },
      { text: 'gone', answer: false, key: 3 },
      { text: 'going', answer: false, key: 4 },
    ],
    testType: 'English',
    section: 'Grammar',
    language: 'English',
  });

  const markedOf = async (question) => {
    const doc = await TestQuestion.findOne({ question }).lean();
    return doc.options.filter((option) => option.answer).map((option) => option.text);
  };

  test('both questions get the right answer, and nothing else in the bank moves', async () => {
    await TestQuestion.create([applePie(), weather(), other()]);
    const before = await TestQuestion.findOne({ question: other().question }).lean();

    const rows = await review(collection());
    expect(rows.map((row) => row.plan.action)).toEqual(['fix', 'fix']);
    expect(await apply(collection(), rows)).toBe(2);

    expect(await markedOf(applePie().question)).toEqual(['the']);
    expect(await markedOf(weather().question)).toEqual(['are']);

    // The options keep their order, wording and numbers.
    const fixed = await TestQuestion.findOne({ question: applePie().question }).lean();
    expect(fixed.options.map((option) => [option.text, option.key])).toEqual([
      ['many', 1],
      ['the', 2],
      ['a few', 3],
      ['a', 4],
    ]);
    expect(await TestQuestion.findOne({ question: other().question }).lean()).toEqual(before);
    expect(await TestQuestion.countDocuments()).toBe(3);
  });

  test('the website is then given the corrected answer', async () => {
    await TestQuestion.create([applePie(), weather()]);
    await apply(collection(), await review(collection()));

    const res = await request(app).get('/v1/testQuestions/English').expect(httpStatus.OK);
    const keyOf = (text) =>
      res.body
        .find((question) => question.question === text)
        .options.filter((option) => option.answer)
        .map((option) => option.text);
    expect(keyOf(applePie().question)).toEqual(['the']);
    expect(keyOf(weather().question)).toEqual(['are']);
  });

  test('running it again changes nothing', async () => {
    await TestQuestion.create([applePie(), weather()]);
    await apply(collection(), await review(collection()));

    const again = await review(collection());
    expect(again.map((row) => row.plan.action)).toEqual(['already-right', 'already-right']);
    expect(await apply(collection(), again)).toBe(0);
  });

  test('a question that is not as it was found is reported and left alone', async () => {
    const options = applePie().options.map((option) => ({ ...option, answer: option.text === 'many' }));
    await TestQuestion.create([
      // Somebody has since marked a third option.
      applePie({ options }),
      // The right answer is no longer one of the options.
      weather({
        options: weather().options.map((option) => (option.text === 'are' ? { ...option, text: 'were' } : option)),
      }),
    ]);

    const rows = await review(collection());
    expect(rows.map((row) => row.plan.action)).toEqual(['unexpected', 'unexpected']);
    expect(await apply(collection(), rows)).toBe(0);
    expect(await markedOf(applePie().question)).toEqual(['many']);
    expect(await markedOf(weather().question)).toEqual(['should']);
  });

  test('the same wording in another test, or a bank without the question, is not touched', async () => {
    await TestQuestion.create([applePie({ testType: 'MathEnglish', section: 'Mathematics' })]);

    const rows = await review(collection());
    expect(rows.map((row) => row.plan.action)).toEqual(['not-found', 'not-found']);
    expect(await apply(collection(), rows)).toBe(0);
    expect(await markedOf(applePie().question)).toEqual(['a']);
  });

  test('a question edited after it was reviewed is not overwritten', async () => {
    await TestQuestion.create([applePie()]);
    const rows = await review(collection());

    await TestQuestion.updateOne({ question: applePie().question }, { $set: { 'options.0.text': 'much' } });
    expect(await apply(collection(), rows)).toBe(0);
    expect(await markedOf(applePie().question)).toEqual(['a']);
  });

  test('every correction names a different answer from the one marked', () => {
    CORRECTIONS.forEach((correction) => {
      expect(correction.right).not.toBe(correction.marked);
      expect(correction.why).toBeTruthy();
    });
  });
});
