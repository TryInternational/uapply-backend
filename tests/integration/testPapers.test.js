const request = require('supertest');
const httpStatus = require('http-status');
const jwt = require('jsonwebtoken');
const app = require('../../src/app');
const config = require('../../src/config/config');
const setupTestDB = require('../utils/setupTestDB');
const { IeltsTest, TestQuestion } = require('../../src/models');
const AptitudeTest = require('../../src/models/aptitudeTest.model');
const { ieltsWritingEvaluationService } = require('../../src/services');
const arabicMathBank = require('../../src/data/arabicMathQuestions.json');
const ieltsBank = require('../../src/data/ieltsBank.json');

setupTestDB();

/**
 * Test papers: the server gives the questions out without their answers,
 * and marks what comes back.
 *
 * The website used to be sent the answers with the questions (or carried the
 * key in its own code), mark in the browser and report a score, which was
 * stored as sent. These tests hold three things: an answer never leaves the
 * server, the score stored is the one the server worked out, and a paper can be
 * handed in once.
 */
describe('test papers', () => {
  afterEach(() => {
    config.tests.oldSiteSupport = true;
  });

  /* ───────────── a small English and maths bank ───────────── */

  // Every question's right option is "right <n>", so a test can tell at a
  // glance whether an answer leaked: no response may contain the word.
  let serial = 0;
  const question = (section, extra = {}) => {
    serial += 1;
    return {
      question: `${section} question ${serial}`,
      options: [
        { text: `wrong a ${serial}`, answer: false, key: 1 },
        { text: `right ${serial}`, answer: true, key: 2 },
        { text: `wrong b ${serial}`, answer: false, key: 3 },
        { text: `wrong c ${serial}`, answer: false, key: 4 },
      ],
      testType: 'English',
      section,
      language: 'English',
      ...extra,
    };
  };
  const many = (count, make) => Array.from({ length: count }, make);

  const seedEnglish = () =>
    TestQuestion.create([
      ...many(10, () => question('Grammar')),
      ...many(10, () => question('Vocabulary')),
      ...many(4, () => question('Comprehension', { paragraphContent: 'A passage about bees.' })),
      ...many(2, () => question('Comprehension', { paragraphContent: 'A passage about bicycles.' })),
    ]);

  const student = (extra = {}) => ({
    name: 'Rana Testwell',
    number: '+96509900010',
    dob: '2006-01-02',
    nationality: 'Kuwait',
    destination: 'UK',
    degree: "Bachelor's",
    timeTaken: 300,
    ...extra,
  });

  const getPaper = (body) => request(app).post('/v1/aptitude-tests/paper').send(body);

  /** The key of the right option of each question on a paper, read from the bank. */
  const rightKeys = async (paper) => {
    const docs = await TestQuestion.find({ _id: { $in: paper.questions.map((q) => q.id) } }).lean();
    const byId = new Map(docs.map((doc) => [String(doc._id), doc.options.find((option) => option.answer).key]));
    return paper.questions.map((q) => [q.id, byId.get(q.id)]);
  };

  /** Answers with the first `right` questions answered correctly and the rest wrongly. */
  const answersWith = async (paper, right) =>
    Object.fromEntries((await rightKeys(paper)).map(([id, key], i) => [id, i < right ? key : (key % 4) + 1]));

  describe('the aptitude test, English', () => {
    test('a paper is 8 grammar, 8 vocabulary and 4 comprehension questions from one passage, with no answers', async () => {
      await seedEnglish();
      const res = await getPaper({ testType: 'english' }).expect(httpStatus.OK);
      const paper = res.body;

      const count = (section) => paper.questions.filter((q) => q.section === section).length;
      expect(paper.questions).toHaveLength(20);
      expect([count('Grammar'), count('Vocabulary'), count('Comprehension')]).toEqual([8, 8, 4]);
      expect(new Set(paper.questions.map((q) => q.id)).size).toBe(20);
      expect(new Set(paper.questions.filter((q) => q.section === 'Comprehension').map((q) => q.paragraphContent))).toEqual(
        new Set(['A passage about bees.'])
      );
      expect(paper.durationSeconds).toBe(1200);
      expect(typeof paper.paperToken).toBe('string');

      // Nothing in the answer says which option is right.
      expect(Object.keys(paper.questions[0].options[0]).sort()).toEqual(['key', 'text']);
      expect(JSON.stringify(res.body)).not.toMatch(/"answer"/);
      // The token only names the questions.
      const written = jwt.decode(paper.paperToken);
      expect(written.q).toEqual(paper.questions.map((q) => q.id));
      expect(JSON.stringify(written)).not.toMatch(/right|answer/);
    });

    test('the server marks the answers and stores its own score', async () => {
      await seedEnglish();
      const paper = (await getPaper({ testType: 'english' })).body;
      const answers = await answersWith(paper, 13);

      const res = await request(app)
        .post('/v1/aptitude-tests')
        // A score, a count and a marker sent by the browser are not believed.
        .send(student({ paperToken: paper.paperToken, answers, score: 100, correct: 20, markedBy: 'client' }))
        .expect(httpStatus.CREATED);

      expect(res.body.data).toMatchObject({ score: 65, correct: 13, total: 20, testType: 'english', language: 'english' });
      expect(JSON.stringify(res.body)).not.toMatch(/right \d/);

      const saved = await AptitudeTest.findById(res.body.data.id).lean();
      expect(saved).toMatchObject({ score: 65, correct: 13, total: 20, markedBy: 'server' });
      expect(saved.answers).toEqual(answers);
      expect(saved.paperId).toBe(jwt.decode(paper.paperToken).pid);
      expect(saved.paperToken).toBeUndefined();
    });

    test('a question left out counts as wrong, and an answer to a question not on the paper counts for nothing', async () => {
      await seedEnglish();
      const paper = (await getPaper({ testType: 'english' })).body;
      const all = await answersWith(paper, 20);
      const [firstId] = Object.keys(all);
      const { [firstId]: left, ...answers } = all;

      const notOnPaper = await TestQuestion.findOne({ _id: { $nin: paper.questions.map((q) => q.id) } }).lean();
      answers[String(notOnPaper._id)] = 2;

      const res = await request(app)
        .post('/v1/aptitude-tests')
        .send(student({ paperToken: paper.paperToken, answers }))
        .expect(httpStatus.CREATED);
      expect(res.body.data).toMatchObject({ score: 95, correct: 19, total: 20 });
      expect(Object.keys((await AptitudeTest.findById(res.body.data.id).lean()).answers)).toHaveLength(19);
    });

    test('no answers at all is a score of 0, not an error', async () => {
      await seedEnglish();
      const paper = (await getPaper({ testType: 'english' })).body;
      const res = await request(app)
        .post('/v1/aptitude-tests')
        .send(student({ paperToken: paper.paperToken }))
        .expect(httpStatus.CREATED);
      expect(res.body.data).toMatchObject({ score: 0, correct: 0, total: 20 });
    });

    test('a paper can be handed in once', async () => {
      await seedEnglish();
      const paper = (await getPaper({ testType: 'english' })).body;
      const hand = (answers) =>
        request(app)
          .post('/v1/aptitude-tests')
          .send(student({ paperToken: paper.paperToken, answers }));

      await hand(await answersWith(paper, 5)).expect(httpStatus.CREATED);
      const again = await hand(await answersWith(paper, 20)).expect(httpStatus.CONFLICT);
      expect(again.body.message).toMatch(/already been submitted/);
      expect(await AptitudeTest.countDocuments()).toBe(1);
      expect((await AptitudeTest.findOne().lean()).score).toBe(25);
    });

    test('a paper that is not the server’s, is for another test, or is too old is refused', async () => {
      await seedEnglish();
      const paper = (await getPaper({ testType: 'english' })).body;
      const hand = (paperToken) =>
        request(app)
          .post('/v1/aptitude-tests')
          .send(student({ paperToken, answers: {} }));
      const written = jwt.decode(paper.paperToken);

      await hand('not-a-token').expect(httpStatus.BAD_REQUEST);
      // Signed by somebody else.
      await hand(jwt.sign({ ...written }, 'another-secret')).expect(httpStatus.BAD_REQUEST);
      // An IELTS paper.
      const ielts = (await request(app).post('/v1/ielts-tests/paper').send({})).body;
      await hand(ielts.paperToken).expect(httpStatus.BAD_REQUEST);
      // Given out four hours ago.
      const { exp, iat, ...rest } = written;
      const old = jwt.sign({ ...rest, iat: Math.floor(Date.now() / 1000) - 4 * 3600 }, config.jwt.secret, {
        expiresIn: 3 * 3600,
      });
      const refused = await hand(old).expect(httpStatus.BAD_REQUEST);
      expect(refused.body.message).toMatch(/start it again/);

      expect(await AptitudeTest.countDocuments()).toBe(0);
    });

    test('a bank too small for a paper says the test is not available', async () => {
      await TestQuestion.create(many(5, () => question('Grammar')));
      await getPaper({ testType: 'english' }).expect(httpStatus.SERVICE_UNAVAILABLE);
      await getPaper({ testType: 'chemistry' }).expect(httpStatus.BAD_REQUEST);
    });
  });

  describe('the aptitude test, maths', () => {
    const math = (extra = {}) => question('Mathematics', { testType: 'MathEnglish', ...extra });

    test('English: six different questions the website can draw', async () => {
      const twice = math({ question: 'If $f(x) = 3x^2 - 8$, then $f(2x - 1) =$' });
      await TestQuestion.create([
        ...many(5, () => math()),
        twice,
        // The same question a second time, as the bank holds it.
        { ...twice },
        // Two the website cannot draw.
        math({ question: '$$The domain of \\( f(x) = \\\\frac{\\\\sqrt{1-x^2}}{\\\\sqrt{1-x}} \\) is:$$' }),
        math({ question: '$\\frac{(x^1 y^2 z^{-3})^4}{(x^4 y^{-5} z^6)^3} =$' }),
      ]);

      const paper = (await getPaper({ testType: 'math', language: 'english' }).expect(httpStatus.OK)).body;
      expect(paper.questions).toHaveLength(6);
      expect(new Set(paper.questions.map((q) => q.question)).size).toBe(6);
      paper.questions.forEach((q) => expect(q.question).not.toMatch(/domain of|x\^1/));
      expect(JSON.stringify(paper)).not.toMatch(/"answer"/);

      const res = await request(app)
        .post('/v1/aptitude-tests')
        .send(student({ paperToken: paper.paperToken, answers: await answersWith(paper, 4) }))
        .expect(httpStatus.CREATED);
      expect(res.body.data).toMatchObject({ score: 67, correct: 4, total: 6, testType: 'math', language: 'english' });
    });

    test('Arabic: six questions from the server’s own bank, marked against it', async () => {
      const paper = (await getPaper({ testType: 'math', language: 'arabic' }).expect(httpStatus.OK)).body;
      expect(paper.questions).toHaveLength(6);
      expect(paper.language).toBe('arabic');
      paper.questions.forEach((q) => expect(q.id).toMatch(/^ma-\d{3}$/));
      expect(JSON.stringify(paper)).not.toMatch(/"answer"/);

      const key = (id) => arabicMathBank.find((q) => q.id === id).options.find((option) => option.answer).key;
      const answers = Object.fromEntries(paper.questions.map((q, i) => [q.id, i < 5 ? key(q.id) : (key(q.id) % 4) + 1]));
      const res = await request(app)
        .post('/v1/aptitude-tests')
        .send(student({ paperToken: paper.paperToken, answers }))
        .expect(httpStatus.CREATED);
      expect(res.body.data).toMatchObject({ score: 83, correct: 5, total: 6, testType: 'math', language: 'arabic' });
    });

    test('the Arabic bank the server holds is whole: 100 questions, four options, one right each', () => {
      expect(arabicMathBank).toHaveLength(100);
      expect(new Set(arabicMathBank.map((q) => q.id)).size).toBe(100);
      arabicMathBank.forEach((q) => {
        expect(q.options).toHaveLength(4);
        expect(q.options.filter((option) => option.answer).length).toBe(1);
      });
    });
  });

  /* ─────────────────────────────── IELTS ─────────────────────────────── */

  const ieltsPaper = (body = {}) => request(app).post('/v1/ielts-tests/paper').send(body);
  const candidate = (extra = {}) => ({
    name: 'Rana Testwell',
    phone: '+96509900010',
    email: 'rana.testwell@example.com',
    ...extra,
  });
  const keyOf = (pool, id) => ieltsBank[pool].find((item) => item.id === id).answerKey;

  /** Reading and listening answers with this many right; the rest are wrong, none left out. */
  const objectiveAnswers = (paper, readingRight, listeningRight) => {
    const wrongly = (key) => (Array.isArray(key) ? [key[0]] : `not ${key}`);
    const fill = (key, right) =>
      Object.fromEntries(Object.entries(key).map(([id, answer], i) => [id, i < right ? answer : wrongly(answer)]));
    return {
      reading: fill(keyOf('reading', paper.ids.reading), readingRight),
      listening: fill(keyOf('listening', paper.ids.listening), listeningRight),
    };
  };

  describe('the IELTS test', () => {
    test('a paper carries a passage, a listening set and two prompts, and no key', async () => {
      const res = await ieltsPaper({ module: 'Academic' }).expect(httpStatus.OK);
      const paper = res.body;

      expect(Object.keys(paper.ids).sort()).toEqual(['listening', 'reading', 'task1', 'task2']);
      expect(paper.reading.id).toBe(paper.ids.reading);
      expect(paper.reading.questionGroups.flatMap((group) => group.questions)).toHaveLength(10);
      expect(paper.listening.questions).toHaveLength(7);
      expect(paper.listening.audioUrl).toMatch(/^https:/);
      expect(paper.writingTasks.map((task) => task.id)).toEqual([paper.ids.task1, paper.ids.task2]);
      expect(paper.module).toBe('Academic');

      expect(JSON.stringify(res.body)).not.toMatch(/answerKey|correctAnswer/);
      expect(paper.reading.answerKey).toBeUndefined();
      expect(paper.listening.answerKey).toBeUndefined();
      // The one typed listening answer is in no response.
      expect(JSON.stringify(paper.listening)).not.toContain(`"${keyOf('listening', paper.ids.listening).l7}"`);
      expect(jwt.decode(paper.paperToken).c).toEqual(paper.ids);
    });

    test('a retake is not given what the student had last time', async () => {
      const first = (await ieltsPaper()).body;
      for (let i = 0; i < 12; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        const next = (await ieltsPaper({ exclude: first.ids })).body;
        Object.keys(first.ids).forEach((part) => expect(next.ids[part]).not.toBe(first.ids[part]));
      }
    });

    test('reading and listening are marked on the server; nothing written is a 0', async () => {
      const paper = (await ieltsPaper({ module: 'Academic' })).body;
      const answers = { ...objectiveAnswers(paper, 7, 5), writing: { task1: '', task2: '' } };

      const res = await request(app)
        .post('/v1/ielts-tests')
        .send(
          candidate({
            paperToken: paper.paperToken,
            answers,
            // What a browser might send to give itself a better result.
            scores: { reading: { bandScore: 9 }, overall: { bandScore: 9, level: 'Expert User' } },
            testType: 'General Training',
            markedBy: 'client',
          })
        )
        .expect(httpStatus.CREATED);

      const { scores } = res.body.result;
      expect(scores.reading).toMatchObject({
        bandScore: 6.5,
        correct: 7,
        incorrect: 3,
        skipped: 0,
        total: 10,
        percentage: 70,
      });
      expect(scores.listening).toMatchObject({
        bandScore: 6.5,
        correct: 5,
        incorrect: 2,
        skipped: 0,
        total: 7,
        percentage: 71,
      });
      expect(scores.writing.bandScore).toBe(0);
      // (6.5 + 6.5 + 0) / 3 = 4.33 → 4.5
      expect(scores.overall).toMatchObject({ bandScore: 4.5, level: 'Modest User', partial: false, sectionsCounted: 3 });
      expect(scores.details.reading).toHaveLength(10);
      expect(JSON.stringify(res.body)).not.toMatch(/answerKey|correctAnswer/);

      const saved = await IeltsTest.findById(res.body.id).lean();
      expect(saved.markedBy).toBe('server');
      expect(saved.testType).toBe('Academic');
      expect(saved.contentIds).toEqual(paper.ids);
      expect(saved.paperId).toBe(jwt.decode(paper.paperToken).pid);
      expect(saved.scores.reading.bandScore).toBe(6.5);
      expect(saved.scores.overall).toMatchObject({ bandScore: 4.5, level: 'Modest User' });
      expect(saved.aiEvaluated).toBe(false);
      expect(saved.answers.reading).toEqual(answers.reading);
    });

    test('General Training is marked with its own reading table', async () => {
      const paper = (await ieltsPaper({ module: 'General Training' })).body;
      const res = await request(app)
        .post('/v1/ielts-tests')
        .send(candidate({ paperToken: paper.paperToken, answers: objectiveAnswers(paper, 7, 7) }))
        .expect(httpStatus.CREATED);
      // 7 of 10 is 6.5 Academic, 5.5 General Training.
      expect(res.body.result.scores.reading.bandScore).toBe(5.5);
      expect(res.body.result.scores.listening.bandScore).toBe(8.5);
      expect((await IeltsTest.findById(res.body.id).lean()).testType).toBe('General Training');
    });

    describe('writing', () => {
      const essays = {
        task1: 'The table compares four faculties.',
        task2: 'Many young people study abroad because of jobs.',
      };
      const criteria = (first, a, b, c, d) => ({
        [first]: a,
        coherenceCohesion: b,
        lexicalResource: c,
        grammaticalRange: d,
        feedback: 'Covers the main features.',
        strengths: ['Clear overview'],
        weaknesses: ['Informal words'],
        recommendations: ['Use comparisons'],
      });

      test('is sent to the scorer with the prompts the student was given, and banded by the rules', async () => {
        jest.spyOn(ieltsWritingEvaluationService, 'isConfigured').mockReturnValue(true);
        const evaluate = jest.spyOn(ieltsWritingEvaluationService, 'evaluateWriting').mockResolvedValue({
          task1: criteria('taskAchievement', 6.5, 6.5, 6, 6.5),
          task2: criteria('taskResponse', 7, 7, 6.5, 7),
          summary: 'A clear response.',
        });

        const paper = (await ieltsPaper({ module: 'Academic' })).body;
        const res = await request(app)
          .post('/v1/ielts-tests')
          .send(candidate({ paperToken: paper.paperToken, answers: { ...objectiveAnswers(paper, 7, 5), writing: essays } }))
          .expect(httpStatus.CREATED);

        const sent = evaluate.mock.calls[0][0];
        expect(sent.module).toBe('Academic');
        expect(sent.task1.prompt).toBe(paper.writingTasks[0].instruction);
        expect(sent.task2.prompt).toBe(paper.writingTasks[1].instruction);
        expect(sent.task2.answer).toBe(essays.task2);

        const { writing, overall } = res.body.result.scores;
        expect(writing.task1).toMatchObject({
          bandScore: 6,
          taskAchievement: 6.5,
          coherence: 6.5,
          lexicalResource: 6,
          wordCount: 5,
        });
        expect(writing.task2).toMatchObject({ bandScore: 6.5, taskResponse: 7, strengths: ['Clear overview'] });
        expect(writing.bandScore).toBe(6.5); // (6 + 2 × 6.5) / 3 = 6.33
        expect(overall).toMatchObject({ bandScore: 6.5, level: 'Good User', partial: false });
        expect(res.body.result.aiEvaluated).toBe(true);

        const saved = await IeltsTest.findById(res.body.id).lean();
        expect(saved.scores.writing.bandScore).toBe(6.5);
        expect(saved.scores.writing.task2.bandScore).toBe(6.5);
        expect(saved.aiEvaluated).toBe(true);
      });

      test('is left unscored, and the attempt still saved, when the scorer fails or is not set up', async () => {
        const hand = async () => {
          const paper = (await ieltsPaper()).body;
          return request(app)
            .post('/v1/ielts-tests')
            .send(
              candidate({ paperToken: paper.paperToken, answers: { ...objectiveAnswers(paper, 7, 5), writing: essays } })
            )
            .expect(httpStatus.CREATED);
        };
        const unscored = (res) => {
          const { writing, overall } = res.body.result.scores;
          expect(writing).toMatchObject({ unavailable: true, bandScore: null });
          expect(writing.task1.wordCount).toBe(5);
          // From reading and listening only, and said to be.
          expect(overall).toMatchObject({ bandScore: 6.5, partial: true, sectionsCounted: 2 });
          expect(res.body.result.aiEvaluated).toBe(false);
        };

        // Not set up (no key in tests): the scorer is never called.
        const evaluate = jest.spyOn(ieltsWritingEvaluationService, 'evaluateWriting');
        unscored(await hand());
        expect(evaluate).not.toHaveBeenCalled();

        jest.spyOn(ieltsWritingEvaluationService, 'isConfigured').mockReturnValue(true);
        evaluate.mockRejectedValueOnce(new Error('upstream 500'));
        unscored(await hand());
        // An answer with a criterion missing is no answer.
        evaluate.mockResolvedValueOnce({ task1: { taskAchievement: 6 }, task2: {}, summary: '' });
        unscored(await hand());

        const saved = await IeltsTest.find().lean();
        expect(saved).toHaveLength(3);
        saved.forEach((attempt) => {
          expect(attempt.scores.overall).toMatchObject({ bandScore: 6.5, partial: true, sectionsCounted: 2 });
          expect(attempt.scores.writing.unavailable).toBe(true);
        });
      });
    });

    test('a paper can be handed in once', async () => {
      const paper = (await ieltsPaper()).body;
      const hand = (right) =>
        request(app)
          .post('/v1/ielts-tests')
          .send(candidate({ paperToken: paper.paperToken, answers: objectiveAnswers(paper, right, right) }));

      await hand(2).expect(httpStatus.CREATED);
      await hand(7).expect(httpStatus.CONFLICT);
      expect(await IeltsTest.countDocuments()).toBe(1);
      expect((await IeltsTest.findOne().lean()).scores.reading.correct).toBe(2);
    });

    test('an aptitude paper is not an IELTS paper', async () => {
      const aptitude = (await getPaper({ testType: 'math', language: 'arabic' })).body;
      await request(app)
        .post('/v1/ielts-tests')
        .send(candidate({ paperToken: aptitude.paperToken, answers: {} }))
        .expect(httpStatus.BAD_REQUEST);
      expect(await IeltsTest.countDocuments()).toBe(0);
    });
  });

  /* ───────────── copies of the website that mark in the browser ───────────── */

  describe('a copy of the website that still marks in the browser', () => {
    test('is still served while it is supported: answers with the questions, its score stored and marked as its own', async () => {
      await seedEnglish();
      const questions = await request(app).get('/v1/testQuestions/English').expect(httpStatus.OK);
      expect(questions.body[0].options.some((option) => option.answer === true)).toBe(true);

      const res = await request(app)
        .post('/v1/aptitude-tests')
        .send(student({ testType: 'english', language: 'english', score: 65 }));
      expect(res.status).toBe(httpStatus.CREATED);
      expect(await AptitudeTest.findById(res.body.data.id).lean()).toMatchObject({ score: 65, markedBy: 'client' });

      const ielts = await request(app)
        .post('/v1/ielts-tests')
        .send(candidate({ scores: { overall: { bandScore: 6, level: 'Competent User' } } }));
      expect(ielts.status).toBe(httpStatus.CREATED);
      expect((await IeltsTest.findById(ielts.body.id).lean()).markedBy).toBe('client');
    });

    test('once it is no longer supported, the answers are not sent and its scores are not taken', async () => {
      config.tests.oldSiteSupport = false;
      await seedEnglish();

      const questions = await request(app).get('/v1/testQuestions/English').expect(httpStatus.OK);
      expect(questions.body).toHaveLength(26);
      expect(JSON.stringify(questions.body)).not.toMatch(/"answer"/);
      const section = await request(app).get('/v1/testQuestions/English/section/Grammar').expect(httpStatus.OK);
      expect(JSON.stringify(section.body)).not.toMatch(/"answer"/);

      const refused = await request(app)
        .post('/v1/aptitude-tests')
        .send(student({ testType: 'english', language: 'english', score: 100 }))
        .expect(httpStatus.BAD_REQUEST);
      expect(refused.body.message).toMatch(/out of date/);
      await request(app)
        .post('/v1/ielts-tests')
        .send(candidate({ scores: { overall: { bandScore: 9 } } }))
        .expect(httpStatus.BAD_REQUEST);
      await request(app).post('/v1/ielts-tests/evaluate-writing').send({}).expect(httpStatus.GONE);
      expect(await AptitudeTest.countDocuments()).toBe(0);
      expect(await IeltsTest.countDocuments()).toBe(0);

      // Papers are given out and marked as before.
      const paper = (await getPaper({ testType: 'english' }).expect(httpStatus.OK)).body;
      const res = await request(app)
        .post('/v1/aptitude-tests')
        .send(student({ paperToken: paper.paperToken, answers: await answersWith(paper, 20) }))
        .expect(httpStatus.CREATED);
      expect(res.body.data.score).toBe(100);
    });
  });
});
