/**
 * IELTS mock test scoring. Pure functions, no database and no network.
 *
 * These rules used to run in the student's browser, next to the answer key
 * (ulearn-abroad src/utils/ieltsScoring.js). They are the same rules, moved
 * here so that the key stays on the server and the band a record holds is one
 * the server worked out. Keep the two in step until the site's copy is gone.
 *
 * Raw-score tables: marks out of 40 → band; the first row whose minimum the
 * score reaches wins. Sources are listed in the site's copy.
 */

const LISTENING_TABLE = [
  [39, 9], [37, 8.5], [35, 8], [32, 7.5], [30, 7], [26, 6.5], [23, 6],
  [18, 5.5], [16, 5], [13, 4.5], [11, 4], [8, 3.5], [6, 3], [4, 2.5],
  [2, 2], [1, 1], [0, 0],
]; // prettier-ignore

const ACADEMIC_READING_TABLE = [
  [39, 9], [37, 8.5], [35, 8], [33, 7.5], [30, 7], [27, 6.5], [23, 6],
  [19, 5.5], [15, 5], [13, 4.5], [10, 4], [8, 3.5], [6, 3], [4, 2.5],
  [2, 2], [1, 1], [0, 0],
]; // prettier-ignore

const GT_READING_TABLE = [
  [40, 9], [39, 8.5], [37, 8], [36, 7.5], [34, 7], [32, 6.5], [30, 6],
  [27, 5.5], [23, 5], [19, 4.5], [15, 4], [12, 3.5], [9, 3], [6, 2.5],
  [3, 2], [1, 1], [0, 0],
]; // prettier-ignore

/** The mock never awards band 9 in any section: a deliberate, strict policy. */
const PRACTICE_BAND_CAP = 8.5;

const capBand = (band) => (Number.isFinite(band) ? Math.min(band, PRACTICE_BAND_CAP) : band);

/** Any value on the 0–9 half-band grid; null when it is not a number. */
const clampBand = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(9, Math.max(0, Math.round(n * 2) / 2));
};

const rawToBand = (raw, table) => {
  const r = Math.max(0, Math.min(40, Math.round(raw)));
  const row = table.find(([min]) => r >= min);
  return row ? row[1] : 0;
};

/** The mock has fewer than 40 questions: scale to 40, then read the table. */
const scaledRawToBand = (correct, total, table) => {
  if (!total || total <= 0) return 0;
  return rawToBand(Math.round((correct / total) * 40), table);
};

/** Nearest half band; .25 and .75 round up. */
const roundOverallBand = (average) => Math.min(9, Math.max(0, Math.round(average * 2 + 1e-9) / 2));

/** A writing task's band: the mean of its four criteria, rounded DOWN to a half. */
const taskBandFromCriteria = (criteria) => {
  const values = Object.values(criteria).map(clampBand);
  if (!values.length || values.some((v) => v === null)) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.floor(mean * 2 + 1e-9) / 2;
};

/** Writing band: Task 2 counts twice. */
const combineWritingTasks = (task1Band, task2Band) => {
  if (!Number.isFinite(task1Band) || !Number.isFinite(task2Band)) return null;
  return roundOverallBand((task1Band + 2 * task2Band) / 3);
};

/** Overall band from the sections that were scored (null = not scored). */
const overallBand = (sectionBands) => {
  const usable = sectionBands.filter((band) => Number.isFinite(band));
  if (!usable.length) return { bandScore: 0, partial: true, sectionsCounted: 0 };
  const average = usable.reduce((a, b) => a + b, 0) / usable.length;
  return {
    bandScore: roundOverallBand(average),
    partial: usable.length < sectionBands.length,
    sectionsCounted: usable.length,
  };
};

/** The six labels the record accepts for an overall band. */
const bandLevel = (band) => {
  if (band >= 8.5) return 'Expert User';
  if (band >= 7.5) return 'Very Good User';
  if (band >= 6.5) return 'Good User';
  if (band >= 5.5) return 'Competent User';
  if (band >= 4.5) return 'Modest User';
  return 'Limited User';
};

const tidy = (value) => String(value).trim().toLowerCase();

/** Was a question left unanswered? */
const isBlank = (answer) => {
  if (answer === null || answer === undefined) return true;
  if (Array.isArray(answer)) return answer.length === 0;
  return String(answer).trim() === '';
};

/**
 * Does an answer match its key? Capitals and outer spaces do not matter;
 * spelling does. A choose-several question matches only when exactly the same
 * options were picked, in any order.
 */
const answersMatch = (userAnswer, correctAnswer) => {
  if (Array.isArray(correctAnswer)) {
    if (!Array.isArray(userAnswer) || userAnswer.length !== correctAnswer.length) return false;
    const want = correctAnswer.map(tidy).sort();
    return userAnswer
      .map(tidy)
      .sort()
      .every((value, i) => value === want[i]);
  }
  if (isBlank(userAnswer) || Array.isArray(userAnswer) || typeof userAnswer === 'object') return false;
  return tidy(userAnswer) === tidy(correctAnswer);
};

/**
 * Mark one objective section against its key.
 * @param {Object} answers - { questionId: answer }
 * @param {Object} answerKey - { questionId: key }
 * @param {Array} table - the raw-score table for this section
 * @returns {{bandScore, correct, incorrect, skipped, total, percentage, details}}
 */
const markSection = (answers, answerKey, table) => {
  const given = answers && typeof answers === 'object' ? answers : {};
  let correct = 0;
  let incorrect = 0;
  let skipped = 0;
  const details = Object.keys(answerKey).map((questionId) => {
    const userAnswer = given[questionId];
    let status = 'incorrect';
    if (isBlank(userAnswer)) status = 'skipped';
    else if (answersMatch(userAnswer, answerKey[questionId])) status = 'correct';
    if (status === 'correct') correct += 1;
    else if (status === 'skipped') skipped += 1;
    else incorrect += 1;
    return { questionId, status };
  });
  const total = details.length;
  return {
    bandScore: capBand(scaledRawToBand(correct, total, table)),
    correct,
    incorrect,
    skipped,
    total,
    percentage: total ? Math.round((correct / total) * 100) : 0,
    details,
  };
};

const isGeneralTraining = (module) =>
  String(module || '')
    .toLowerCase()
    .startsWith('gen');

const readingTableFor = (module) => (isGeneralTraining(module) ? GT_READING_TABLE : ACADEMIC_READING_TABLE);

module.exports = {
  LISTENING_TABLE,
  ACADEMIC_READING_TABLE,
  GT_READING_TABLE,
  PRACTICE_BAND_CAP,
  capBand,
  clampBand,
  rawToBand,
  scaledRawToBand,
  roundOverallBand,
  taskBandFromCriteria,
  combineWritingTasks,
  overallBand,
  bandLevel,
  isBlank,
  answersMatch,
  markSection,
  isGeneralTraining,
  readingTableFor,
};
