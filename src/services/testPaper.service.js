const crypto = require('crypto');
const httpStatus = require('http-status');
const jwt = require('jsonwebtoken');
const config = require('../config/config');
const ApiError = require('../utils/ApiError');
const { TestQuestion } = require('../models');
const { isDrawableMathQuestion } = require('../utils/mathQuestionText');
const scoring = require('./ieltsScoring');
const arabicMathBank = require('../data/arabicMathQuestions.json');
const ieltsBank = require('../data/ieltsBank.json');

/**
 * Test papers: the questions of one attempt, given out WITHOUT their answers,
 * and the marking of that attempt when it comes back.
 *
 * Before this, the website was sent every question with its answer marked (or
 * carried the key in its own code), marked the test in the browser and told
 * the server the score, which the server stored as it was. Anybody could read
 * the key, and anybody could save any score.
 *
 * Now the server chooses the questions, keeps the key, and signs a short note
 * of which questions it gave out (the paper token). The website sends back the
 * token with the answers. The server checks the token is its own, marks the
 * answers against the key, and stores the score it worked out. Nothing is kept
 * in the database for a paper that is never handed in.
 *
 * A token is good for one attempt: the saved attempt records the paper's id,
 * and a second attempt with the same id is refused. Otherwise the same paper
 * could be handed in again and again to find the key by trial.
 */

const PAPER_TYPE = 'test-paper';
/** A test runs 20 minutes. A paper stays good long enough for a slow sign-in at the end. */
const PAPER_LIFETIME_SECONDS = 3 * 60 * 60;
const TEST_SECONDS = 20 * 60;

const ENGLISH_SHAPE = { Grammar: 8, Vocabulary: 8, Comprehension: 4 };
const MATH_QUESTIONS = 6;

const shuffle = (list) => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

const tidy = (value) =>
  String(value === undefined || value === null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim();

/* ───────────────────────────── the token ───────────────────────────── */

const signPaper = (payload) =>
  jwt.sign({ ...payload, type: PAPER_TYPE, pid: crypto.randomBytes(12).toString('hex') }, config.jwt.secret, {
    expiresIn: PAPER_LIFETIME_SECONDS,
  });

/**
 * @param {string} token
 * @param {'aptitude'|'ielts'} kind
 * @returns {Object} what the server wrote on the paper when it gave it out
 */
const readPaper = (token, kind) => {
  let paper;
  try {
    paper = jwt.verify(String(token || ''), config.jwt.secret);
  } catch (error) {
    const expired = error && error.name === 'TokenExpiredError';
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      expired ? 'This test was started too long ago. Please start it again.' : 'This test paper is not valid.'
    );
  }
  if (paper.type !== PAPER_TYPE || paper.kind !== kind || !paper.pid) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'This test paper is not valid.');
  }
  return paper;
};

/* ───────────────────────────── aptitude ───────────────────────────── */

/** A bank question as a student may see it: no mark of which option is right. */
const withoutAnswer = (question) => ({
  id: String(question.id || question._id),
  question: question.question,
  options: question.options.map((option) => ({ key: option.key, text: option.text })),
  section: question.section,
  testType: question.testType,
  language: question.language,
  ...(question.paragraphContent ? { paragraphContent: question.paragraphContent } : {}),
});

/** Four comprehension questions, from one passage when a passage has that many. */
const pickComprehension = (questions, wanted) => {
  const byPassage = new Map();
  questions
    .filter((question) => tidy(question.paragraphContent))
    .forEach((question) => {
      const key = tidy(question.paragraphContent);
      byPassage.set(key, [...(byPassage.get(key) || []), question]);
    });
  const full = shuffle([...byPassage.values()]).find((group) => group.length >= wanted);
  if (full) return shuffle(full).slice(0, wanted);
  return shuffle(questions).slice(0, wanted);
};

/** One copy of a question the bank holds twice. */
const withoutRepeats = (questions) => {
  const seen = new Set();
  return questions.filter((question) => {
    const key = `${tidy(question.question)}|${question.options.map((option) => tidy(option.text)).join('|')}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const hasOneAnswer = (question) =>
  Array.isArray(question.options) &&
  question.options.length === 4 &&
  question.options.filter((option) => option.answer === true).length === 1;

const notEnough = () =>
  new ApiError(httpStatus.SERVICE_UNAVAILABLE, 'This test is not available at the moment. Please try again later.');

const aptitudeKind = (testType, language) => {
  const type = String((testType && testType.en_name) || testType || '').toLowerCase();
  const lang = String((language && language.en_name) || language || '').toLowerCase();
  if (type === 'english') return { testType: 'english', language: 'english' };
  if (type === 'math' || type === 'maths') {
    const arabic = lang.startsWith('ar') || lang === 'العربية';
    return { testType: 'math', language: arabic ? 'arabic' : 'english' };
  }
  throw new ApiError(httpStatus.BAD_REQUEST, 'Choose the English or the Maths test.');
};

/**
 * Give out an aptitude paper.
 * @param {Object} body - { testType: 'english'|'math', language: 'english'|'arabic' }
 * @returns {Promise<{paperToken, testType, language, durationSeconds, questions}>}
 */
const createAptitudePaper = async (body = {}) => {
  const { testType, language } = aptitudeKind(body.testType, body.language);
  let picked;

  if (testType === 'english') {
    const bank = (await TestQuestion.find({ testType: 'English' }).lean()).filter(hasOneAnswer);
    const inSection = (name) => bank.filter((question) => tidy(question.section).toLowerCase() === name.toLowerCase());
    picked = [
      ...shuffle(inSection('Grammar')).slice(0, ENGLISH_SHAPE.Grammar),
      ...shuffle(inSection('Vocabulary')).slice(0, ENGLISH_SHAPE.Vocabulary),
      ...pickComprehension(inSection('Comprehension'), ENGLISH_SHAPE.Comprehension),
    ];
    const wanted = Object.values(ENGLISH_SHAPE).reduce((a, b) => a + b, 0);
    if (picked.length < wanted) throw notEnough();
  } else if (language === 'arabic') {
    picked = shuffle(arabicMathBank).slice(0, MATH_QUESTIONS);
  } else {
    const bank = (await TestQuestion.find({ testType: 'MathEnglish' }).lean()).filter(
      (question) => hasOneAnswer(question) && isDrawableMathQuestion(question)
    );
    picked = shuffle(withoutRepeats(bank)).slice(0, MATH_QUESTIONS);
    if (picked.length < MATH_QUESTIONS) throw notEnough();
  }

  const questions = picked.map(withoutAnswer);
  return {
    paperToken: signPaper({ kind: 'aptitude', testType, language, q: questions.map((question) => question.id) }),
    testType,
    language,
    durationSeconds: TEST_SECONDS,
    questions,
  };
};

/** The right option of each question on a paper: { id: key }. */
const aptitudeKeyFor = async (paper) => {
  if (paper.testType === 'math' && paper.language === 'arabic') {
    const byId = new Map(arabicMathBank.map((question) => [question.id, question]));
    return paper.q.map((id) => byId.get(id)).filter(Boolean);
  }
  const found = await TestQuestion.find({ _id: { $in: paper.q } }).lean();
  const byId = new Map(found.map((question) => [String(question._id), question]));
  return paper.q.map((id) => byId.get(id)).filter(Boolean);
};

/**
 * Mark an aptitude paper.
 *
 * Every question that was given out counts, answered or not, so leaving one
 * out of the answers cannot raise the score.
 * @param {string} paperToken
 * @param {Object} answers - { questionId: the key (1-4) of the option chosen }
 * @returns {Promise<{paperId, testType, language, score, correct, total, answers}>}
 */
const markAptitudePaper = async (paperToken, answers) => {
  const paper = readPaper(paperToken, 'aptitude');
  const questions = await aptitudeKeyFor(paper);
  // A question deleted from the bank since the paper was given out cannot be
  // marked. That is rare enough to ask for a fresh start.
  if (questions.length !== paper.q.length) {
    throw new ApiError(httpStatus.CONFLICT, 'This test has changed since you started. Please start it again.');
  }
  const given = answers && typeof answers === 'object' && !Array.isArray(answers) ? answers : {};
  const kept = {};
  let correct = 0;
  questions.forEach((question) => {
    const id = String(question.id || question._id);
    const chosen = Number(given[id]);
    if (!Number.isInteger(chosen)) return;
    kept[id] = chosen;
    const right = question.options.find((option) => option.answer === true);
    if (right && right.key === chosen) correct += 1;
  });
  const total = questions.length;
  return {
    paperId: paper.pid,
    testType: paper.testType,
    language: paper.language,
    score: total ? Math.round((correct / total) * 100) : 0,
    correct,
    total,
    answers: kept,
  };
};

/* ─────────────────────────────── IELTS ─────────────────────────────── */

const pickDifferent = (pool, lastId) => {
  const candidates = pool.length > 1 ? pool.filter((item) => item.id !== lastId) : pool;
  return candidates[crypto.randomInt(candidates.length)];
};

const ieltsModule = (value) => (scoring.isGeneralTraining(value) ? 'General Training' : 'Academic');

/**
 * Give out an IELTS paper: one reading passage, one listening set and one
 * prompt for each writing task, none of them what the student had last time.
 * @param {Object} body - { module, exclude: { reading, listening, task1, task2 } }
 */
const createIeltsPaper = (body = {}) => {
  const last = body.exclude && typeof body.exclude === 'object' ? body.exclude : {};
  const module = ieltsModule(body.module);
  const reading = pickDifferent(ieltsBank.reading, last.reading);
  const listening = pickDifferent(ieltsBank.listening, last.listening);
  const task1 = pickDifferent(ieltsBank.task1, last.task1);
  const task2 = pickDifferent(ieltsBank.task2, last.task2);
  const ids = { reading: reading.id, listening: listening.id, task1: task1.id, task2: task2.id };

  const { answerKey: readingKey, ...readingShown } = reading;
  const { answerKey: listeningKey, ...listeningShown } = listening;
  return {
    paperToken: signPaper({ kind: 'ielts', module, c: ids }),
    module,
    durationSeconds: TEST_SECONDS,
    ids,
    reading: readingShown,
    listening: { ...listeningShown, audioUrl: ieltsBank.audioUrl },
    writingTasks: [task1, task2],
  };
};

/** The content a paper was made of, keys included. */
const ieltsContentOf = (paper) => {
  const find = (pool, id) => pool.find((item) => item.id === id);
  const content = {
    reading: find(ieltsBank.reading, paper.c && paper.c.reading),
    listening: find(ieltsBank.listening, paper.c && paper.c.listening),
    task1: find(ieltsBank.task1, paper.c && paper.c.task1),
    task2: find(ieltsBank.task2, paper.c && paper.c.task2),
  };
  if (Object.values(content).some((part) => !part)) {
    throw new ApiError(httpStatus.CONFLICT, 'This test has changed since you started. Please start it again.');
  }
  return content;
};

const countWords = (text) => (typeof text === 'string' && text.trim() ? text.trim().split(/\s+/).length : 0);

const T1_CRITERIA = ['taskAchievement', 'coherenceCohesion', 'lexicalResource', 'grammaticalRange'];
const T2_CRITERIA = ['taskResponse', 'coherenceCohesion', 'lexicalResource', 'grammaticalRange'];

/** One task as the results page and the record read it. */
const scoredTask = (raw, criteriaKeys, wordCount) => {
  const criteria = {};
  criteriaKeys.forEach((key) => {
    criteria[key] = scoring.clampBand(raw[key]);
  });
  const band = scoring.taskBandFromCriteria(criteria);
  if (band === null) return null;
  return {
    ...criteria,
    // the name the results page has always read this criterion by
    coherence: criteria.coherenceCohesion,
    bandScore: scoring.capBand(band),
    wordCount,
    feedback: typeof raw.feedback === 'string' ? raw.feedback : '',
    strengths: Array.isArray(raw.strengths) ? raw.strengths : [],
    weaknesses: Array.isArray(raw.weaknesses) ? raw.weaknesses : [],
    recommendations: Array.isArray(raw.recommendations) ? raw.recommendations : [],
  };
};

const unscoredWriting = (words, message) => ({
  unavailable: true,
  bandScore: null,
  task1: { bandScore: null, wordCount: words.task1 },
  task2: { bandScore: null, wordCount: words.task2 },
  details: { summary: message, aiEvaluated: false },
});

/**
 * Mark the writing section.
 * @param {Object} content - the paper's content (for the two prompts)
 * @param {Object} writing - { task1, task2 } as the student wrote them
 * @param {Object} options
 * @param {string} options.module
 * @param {Function} options.evaluate - the AI scorer; resolves { task1, task2, summary } or null
 * @param {boolean} options.available - false when the scorer is not set up or is busy
 * @returns {Promise<{score: Object, aiEvaluated: boolean, message: string}>}
 */
const markWriting = async (content, writing, { module, evaluate, available }) => {
  const answers = writing && typeof writing === 'object' ? writing : {};
  const task1 = typeof answers.task1 === 'string' ? answers.task1 : '';
  const task2 = typeof answers.task2 === 'string' ? answers.task2 : '';
  const words = { task1: countWords(task1), task2: countWords(task2) };

  // Nothing written is the one case with an official mark and no marker: 0.
  if (!words.task1 && !words.task2) {
    return {
      aiEvaluated: false,
      message: 'No writing answers were provided.',
      score: {
        bandScore: 0,
        task1: { bandScore: 0, wordCount: 0, feedback: 'No answer provided' },
        task2: { bandScore: 0, wordCount: 0, feedback: 'No answer provided' },
        details: { summary: 'No writing answers were provided.', aiEvaluated: false },
      },
    };
  }

  const unavailable = (reason) => {
    const message = `Writing evaluation unavailable (${reason}). Objective sections were scored normally.`;
    return { aiEvaluated: false, message, score: unscoredWriting(words, message) };
  };
  if (!available) return unavailable('the scoring service is busy or not set up');

  let result;
  try {
    result = await evaluate({
      module,
      task1: { prompt: content.task1.instruction, answer: task1, wordCount: words.task1 },
      task2: { prompt: content.task2.instruction, answer: task2, wordCount: words.task2 },
    });
  } catch (error) {
    // No band is ever made up: a marker that fails leaves the section unscored.
    return unavailable('the scoring service could not be reached');
  }
  const first = result && scoredTask(result.task1 || {}, T1_CRITERIA, words.task1);
  const second = result && scoredTask(result.task2 || {}, T2_CRITERIA, words.task2);
  if (!first || !second) return unavailable('the scoring service gave no usable answer');

  const summary = typeof result.summary === 'string' ? result.summary : '';
  return {
    aiEvaluated: true,
    message: 'AI evaluation complete (official band descriptors)',
    score: {
      bandScore: scoring.capBand(scoring.combineWritingTasks(first.bandScore, second.bandScore)),
      task1: first,
      task2: second,
      details: {
        summary,
        aiEvaluated: true,
        evaluationStandards: 'Official IELTS Writing band descriptors (British Council, May 2023)',
      },
    },
  };
};

/**
 * Mark a whole IELTS paper.
 * @param {string} paperToken
 * @param {Object} answers - { reading: {id: answer}, listening: {id: answer}, writing: {task1, task2} }
 * @param {Object} writingScorer - { evaluate, available } (see markWriting)
 * @returns {Promise<{paperId, module, contentIds, scores, aiEvaluated, aiEvaluationMessage}>}
 */
const markIeltsPaper = async (paperToken, answers, writingScorer) => {
  const paper = readPaper(paperToken, 'ielts');
  const content = ieltsContentOf(paper);
  const given = answers && typeof answers === 'object' ? answers : {};

  const reading = scoring.markSection(given.reading, content.reading.answerKey, scoring.readingTableFor(paper.module));
  const listening = scoring.markSection(given.listening, content.listening.answerKey, scoring.LISTENING_TABLE);
  const writing = await markWriting(content, given.writing, { module: paper.module, ...writingScorer });

  const overall = scoring.overallBand([
    reading.bandScore,
    listening.bandScore,
    writing.score.unavailable ? null : writing.score.bandScore,
  ]);
  const bandScore = scoring.capBand(overall.bandScore);

  const { details: readingDetails, ...readingScore } = reading;
  const { details: listeningDetails, ...listeningScore } = listening;
  return {
    paperId: paper.pid,
    module: paper.module,
    contentIds: paper.c,
    aiEvaluated: writing.aiEvaluated,
    aiEvaluationMessage: writing.message,
    scores: {
      reading: readingScore,
      listening: listeningScore,
      writing: writing.score,
      overall: {
        bandScore,
        level: scoring.bandLevel(bandScore),
        partial: overall.partial,
        sectionsCounted: overall.sectionsCounted,
        totalCorrect: reading.correct + listening.correct,
        totalIncorrect: reading.incorrect + listening.incorrect,
        totalSkipped: reading.skipped + listening.skipped,
        totalQuestions: reading.total + listening.total,
      },
      // which questions were right, without saying what the right answer is
      details: { reading: readingDetails, listening: listeningDetails, writing: writing.score.details },
    },
  };
};

/** Does this attempt have writing for the AI to mark? Used to count scorer calls. */
const hasWritingToMark = (answers) => {
  const writing = answers && answers.writing;
  return Boolean(writing) && (countWords(writing.task1) > 0 || countWords(writing.task2) > 0);
};

module.exports = {
  PAPER_LIFETIME_SECONDS,
  createAptitudePaper,
  markAptitudePaper,
  createIeltsPaper,
  markIeltsPaper,
  hasWritingToMark,
  readPaper,
  signPaper,
  countWords,
};
