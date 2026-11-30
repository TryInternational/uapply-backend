const request = require('supertest');
const httpStatus = require('http-status');
const app = require('../../src/app');
const setupTestDB = require('../utils/setupTestDB');
const { IeltsTest } = require('../../src/models');
const { userOne, insertUsers } = require('../fixtures/user.fixture');
const { accessTokenFor } = require('../fixtures/token.fixture');

setupTestDB();

/**
 * What the office is told about IELTS attempts once they are saved.
 *
 * An attempt has two states. `status` is the office's follow-up (New, Sent
 * Whatsapp, Contacted…). `testStatus` is the test's own (Completed, In
 * Progress…). The statistics, one person's stats and "send results" all asked
 * `status` for "Completed", which it never is, so they answered zeros or
 * refused. They also looked a phone up with its "+", which the record does not
 * keep.
 */
describe('IELTS attempts, as the office reads them', () => {
  const RANA = '+96509900010';
  const BASIL = '+97150990020';

  const bands = (reading, listening, writing, overall, level = 'Competent User') => ({
    reading: { bandScore: reading },
    listening: { bandScore: listening },
    writing: { bandScore: writing },
    overall: { bandScore: overall, level },
  });

  // Saved the way the website saves them, so the model's own tidying applies.
  const save = (body) => request(app).post('/v1/ielts-tests').send(body).expect(httpStatus.CREATED);

  const asStaff = (method, path) =>
    request(app)
      [method](path)
      .set('Authorization', `Bearer ${accessTokenFor(userOne)}`);

  beforeEach(async () => {
    await insertUsers([userOne]);
    await save({ name: 'Rana Testwell', phone: RANA, scores: bands(6, 6, 6, 6) });
    await save({ name: 'Rana Testwell', phone: RANA, scores: bands(7, 7, 7, 7, 'Good User') });
    // Writing could not be scored: the overall is from two sections.
    await save({
      name: 'Rana Testwell',
      phone: RANA,
      aiEvaluated: false,
      scores: {
        reading: { bandScore: 6.5 },
        listening: { bandScore: 6.5 },
        writing: { bandScore: null, unavailable: true },
        overall: { bandScore: 6.5, level: 'Good User', partial: true, sectionsCounted: 2 },
      },
    });
    // Saved with no scores at all.
    await save({ name: 'Rana Testwell', phone: RANA });
    await save({ name: 'Basil Mockridge', phone: BASIL, aiEvaluated: true, scores: bands(5, 5, 5, 5, 'Modest User') });
  });

  test('an overall band from two sections is kept as one, and says so', async () => {
    const saved = await IeltsTest.findOne({ 'scores.overall.partial': true }).lean();
    expect(saved.scores.overall).toEqual({ bandScore: 6.5, level: 'Good User', partial: true, sectionsCounted: 2 });
    expect(saved.scores.writing.unavailable).toBe(true);
    expect(saved.aiEvaluated).toBe(false);

    const list = await asStaff('get', '/v1/ielts-tests?limit=10&sortBy=createdAt%3Aasc').expect(httpStatus.OK);
    expect(list.body.results[2].scores.overall.partial).toBe(true);
    // A full result carries no such mark.
    expect(list.body.results[0].scores.overall.partial).toBeUndefined();
    expect(list.body.results[4].aiEvaluated).toBe(true);
  });

  describe("one person's attempts, by phone", () => {
    test.each([RANA, '96509900010', '+965 0990 0010'])('history, however the phone is typed: %s', async (typed) => {
      const res = await asStaff('get', `/v1/ielts-tests/history/${encodeURIComponent(typed)}`).expect(httpStatus.OK);
      expect(res.body).toHaveLength(4);
      // newest first
      expect(res.body.map((attempt) => attempt.attemptNumber)).toEqual([4, 3, 2, 1]);
    });

    test('the latest attempt', async () => {
      const res = await asStaff('get', `/v1/ielts-tests/latest/${encodeURIComponent(RANA)}`).expect(httpStatus.OK);
      expect(res.body.attemptNumber).toBe(4);
    });

    test('statistics: every finished attempt is counted, and an unscored band is left out of an average', async () => {
      const res = await asStaff('get', `/v1/ielts-tests/stats/${encodeURIComponent(RANA)}`).expect(httpStatus.OK);
      expect(res.body).toMatchObject({
        totalTests: 4,
        attemptsUsed: 4,
        // 6, 7 and 6.5; the attempt with no scores is not a zero
        averageScore: 6.5,
        bestScore: 7,
        worstScore: 6,
        sectionAverages: { reading: 6.5, listening: 6.5, writing: 6.5 },
        lastTestScore: null,
      });
      expect(res.body.progress.map((p) => [p.attemptNumber, p.bandScore, p.writing])).toEqual([
        [1, 6, 6],
        [2, 7, 7],
        [3, 6.5, null],
        [4, null, null],
      ]);
    });

    test('somebody with no attempts', async () => {
      const res = await asStaff('get', '/v1/ielts-tests/stats/96500000000').expect(httpStatus.OK);
      expect(res.body).toMatchObject({ totalTests: 0, averageScore: 0, progress: [] });
    });
  });

  test('overall statistics count finished attempts', async () => {
    const res = await asStaff('get', '/v1/ielts-tests/statistics').expect(httpStatus.OK);
    expect(res.body).toMatchObject({
      totalTests: 5,
      completedTests: 5,
      inProgressTests: 0,
      maxAttemptsReached: 0,
      expiredTests: 0,
      // (6 + 7 + 6.5 + 5) / 4 = 6.125
      averageScore: 6.1,
    });
    expect(res.body.topScores[0].scores.overall.bandScore).toBe(7);
    expect(res.body.attemptsDistribution).toEqual([
      { _id: 1, count: 2 },
      { _id: 2, count: 1 },
      { _id: 3, count: 1 },
      { _id: 4, count: 1 },
    ]);
  });

  describe('the dashboard', () => {
    test('counts finished attempts, and how many of them were a first attempt', async () => {
      const res = await asStaff('get', '/v1/ielts-tests/dashboard').expect(httpStatus.OK);
      expect(res.body.overview).toEqual({
        totalTests: 5,
        completedTests: 5,
        inProgressTests: 0,
        maxAttemptsReached: 0,
        completionRate: 100,
      });
      // Rana's first and Basil's only attempt: 2 of 5.
      expect(res.body.attempts.firstAttempt).toBe(40);
      expect(res.body.whatsAppStats).toMatchObject({ sent: 0, notSent: 5, total: 5 });
    });

    test('keeps to the dates it is asked for', async () => {
      const past = await asStaff('get', '/v1/ielts-tests/dashboard?startDate=2020-01-01&endDate=2020-12-31').expect(
        httpStatus.OK
      );
      expect(past.body.overview).toMatchObject({ totalTests: 0, completedTests: 0 });

      const now = new Date();
      const from = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
      const to = new Date(now.getTime() + 24 * 3600 * 1000).toISOString();
      const current = await asStaff(
        'get',
        `/v1/ielts-tests/dashboard?startDate=${encodeURIComponent(from)}&endDate=${encodeURIComponent(to)}`
      ).expect(httpStatus.OK);
      expect(current.body.overview).toMatchObject({ totalTests: 5, completedTests: 5 });
    });
  });

  test('"send results over WhatsApp" says it is not set up, and marks nothing as sent', async () => {
    const attempt = await IeltsTest.findOne({ attemptNumber: 1 });

    const res = await asStaff('post', `/v1/ielts-tests/${attempt.id}/send-whatsapp`).expect(httpStatus.NOT_IMPLEMENTED);
    expect(res.body.message).toMatch(/not set up/i);

    const after = await IeltsTest.findById(attempt.id).lean();
    expect(after.whatsappStatus).toBe('Not Sent');
    expect(after.whatsappSentAt).toBeUndefined();
  });

  test('a finished attempt is given a completion time when none was sent', async () => {
    const saved = await IeltsTest.findOne({ attemptNumber: 1 }).lean();
    expect(saved.testStatus).toBe('Completed');
    expect(saved.completedAt).toBeInstanceOf(Date);
  });
});
