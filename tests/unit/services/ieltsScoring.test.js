const scoring = require('../../../src/services/ieltsScoring');

/**
 * The IELTS marking rules, as the server now applies them. The expected bands
 * are worked by hand from the published tables, not taken from the code.
 */
describe('IELTS scoring', () => {
  test('reading: every score out of 10, Academic and General Training', () => {
    const academic = [0, 2.5, 3.5, 4, 5, 5.5, 6, 6.5, 7, 8, 8.5];
    const general = [0, 2, 2.5, 3.5, 4, 4.5, 5, 5.5, 6.5, 7.5, 8.5];
    for (let right = 0; right <= 10; right += 1) {
      expect([right, scoring.capBand(scoring.scaledRawToBand(right, 10, scoring.ACADEMIC_READING_TABLE))]).toEqual([
        right,
        academic[right],
      ]);
      expect([right, scoring.capBand(scoring.scaledRawToBand(right, 10, scoring.GT_READING_TABLE))]).toEqual([
        right,
        general[right],
      ]);
    }
  });

  test('listening: every score out of 7', () => {
    const bands = [0, 3, 4, 5, 6, 6.5, 7.5, 8.5];
    for (let right = 0; right <= 7; right += 1) {
      expect([right, scoring.capBand(scoring.scaledRawToBand(right, 7, scoring.LISTENING_TABLE))]).toEqual([
        right,
        bands[right],
      ]);
    }
  });

  test('a full paper is 8.5, never 9', () => {
    expect(scoring.scaledRawToBand(10, 10, scoring.ACADEMIC_READING_TABLE)).toBe(9);
    expect(scoring.capBand(9)).toBe(8.5);
    expect(scoring.capBand(null)).toBeNull();
  });

  test('a writing task is the mean of its four criteria, rounded down to a half', () => {
    const band = (a, b, c, d) => scoring.taskBandFromCriteria({ a, b, c, d });
    expect(band(6.5, 6.5, 6, 6.5)).toBe(6); // 6.375
    expect(band(7, 7, 6.5, 7)).toBe(6.5); // 6.875
    expect(band(3, 3, 4, 3)).toBe(3); // 3.25
    expect(band(4, 3, 4, 3)).toBe(3.5);
    expect(band(8, 8, 8, 8)).toBe(8);
    // A criterion that is missing or not a number makes the task unusable.
    expect(band(6, 6, 6, undefined)).toBeNull();
    expect(band(6, 6, 6, 'six')).toBeNull();
  });

  test('writing: Task 2 counts twice, to the nearest half', () => {
    expect(scoring.combineWritingTasks(6, 6.5)).toBe(6.5); // 6.33
    expect(scoring.combineWritingTasks(3, 3.5)).toBe(3.5); // 3.33
    expect(scoring.combineWritingTasks(0, 5.5)).toBe(3.5); // 3.67
    expect(scoring.combineWritingTasks(8, 8)).toBe(8);
    expect(scoring.combineWritingTasks(null, 6)).toBeNull();
  });

  test('overall: the mean of the sections scored, .25 and .75 rounding up', () => {
    const overall = (...bands) => scoring.overallBand(bands);
    expect(overall(6.5, 6.5, 6.5)).toEqual({ bandScore: 6.5, partial: false, sectionsCounted: 3 });
    expect(overall(4, 8.5, 3.5).bandScore).toBe(5.5); // 5.33
    expect(overall(8.5, 8.5, 0).bandScore).toBe(5.5); // 5.67
    expect(overall(8.5, 8.5, 8).bandScore).toBe(8.5); // 8.33
    expect(overall(6.5, 6, 6).bandScore).toBe(6); // 6.17
    expect(overall(4, 0, 0).bandScore).toBe(1.5); // 1.33
    // Writing not scored: the mean of two, and said to be so.
    expect(overall(6.5, 6.5, null)).toEqual({ bandScore: 6.5, partial: true, sectionsCounted: 2 });
    expect(overall(null, null, null)).toEqual({ bandScore: 0, partial: true, sectionsCounted: 0 });
  });

  test('the label of an overall band', () => {
    expect([8.5, 7.5, 6.5, 5.5, 4.5, 4, 0].map(scoring.bandLevel)).toEqual([
      'Expert User',
      'Very Good User',
      'Good User',
      'Competent User',
      'Modest User',
      'Limited User',
      'Limited User',
    ]);
  });

  test('an answer matches its key whatever its capitals and outer spaces, but not its spelling', () => {
    expect(scoring.answersMatch('15 MINUTES', '15 minutes')).toBe(true);
    expect(scoring.answersMatch(' suburban ', 'suburban')).toBe(true);
    expect(scoring.answersMatch('clustring', 'clustering')).toBe(false);
    expect(scoring.answersMatch('2 months', 'two months')).toBe(false);
    expect(scoring.answersMatch('', 'filing')).toBe(false);
    expect(scoring.answersMatch(undefined, 'filing')).toBe(false);
    // choose two: both, in any order, and nothing else
    expect(scoring.answersMatch(['B. two', 'A. one'], ['A. one', 'B. two'])).toBe(true);
    expect(scoring.answersMatch(['A. one'], ['A. one', 'B. two'])).toBe(false);
    expect(scoring.answersMatch(['A. one', 'C. three'], ['A. one', 'B. two'])).toBe(false);
    expect(scoring.answersMatch('A. one', ['A. one', 'B. two'])).toBe(false);
  });

  test('a section: right, wrong and left out are counted apart, and the details name no answer', () => {
    const key = { r1: 'TRUE', r2: 'FALSE', r3: 'two months', r4: ['A. one', 'B. two'] };
    const marked = scoring.markSection(
      { r1: 'true', r2: 'TRUE', r3: '  ', r4: ['B. two', 'A. one'] },
      key,
      scoring.ACADEMIC_READING_TABLE
    );
    expect(marked).toMatchObject({ correct: 2, incorrect: 1, skipped: 1, total: 4, percentage: 50 });
    expect(marked.bandScore).toBe(5.5); // 2 of 4 → 20 of 40
    expect(marked.details).toEqual([
      { questionId: 'r1', status: 'correct' },
      { questionId: 'r2', status: 'incorrect' },
      { questionId: 'r3', status: 'skipped' },
      { questionId: 'r4', status: 'correct' },
    ]);
    // No answers at all is a paper of skipped questions, not an error.
    expect(scoring.markSection(undefined, key, scoring.LISTENING_TABLE)).toMatchObject({
      correct: 0,
      skipped: 4,
      bandScore: 0,
    });
  });

  test('General Training reads its own reading table', () => {
    expect(scoring.readingTableFor('General Training')).toBe(scoring.GT_READING_TABLE);
    expect(scoring.readingTableFor('general')).toBe(scoring.GT_READING_TABLE);
    expect(scoring.readingTableFor('Academic')).toBe(scoring.ACADEMIC_READING_TABLE);
    expect(scoring.readingTableFor(undefined)).toBe(scoring.ACADEMIC_READING_TABLE);
  });
});
