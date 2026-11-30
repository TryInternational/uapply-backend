const request = require('supertest');
const httpStatus = require('http-status');
const openai = require('openai');
const app = require('../../src/app');
const setupTestDB = require('../utils/setupTestDB');
const { IeltsTest } = require('../../src/models');
const ieltsTestService = require('../../src/services/ieltsTest.service');

setupTestDB();

/**
 * Saving an IELTS mock test attempt.
 *
 * The site sends this with no sign-in needed, so anybody can send it anything.
 * One such request used to end the whole process: an attempt with writing
 * answers and no writing score went to a second scorer inside this handler,
 * which threw where nothing could catch it. These tests hold the handler to
 * answering every request it is sent.
 */
describe('saving an IELTS test attempt', () => {
  // What nobody handled while a test ran. index.js exits the process on the
  // first of these, so there must never be one.
  let unhandled;
  const onUnhandled = (reason) => unhandled.push(reason);

  beforeEach(() => {
    unhandled = [];
    openai.requests.length = 0;
    process.on('unhandledRejection', onUnhandled);
  });

  afterEach(() => {
    process.removeListener('unhandledRejection', onUnhandled);
  });

  // A rejection nobody handles is reported a turn of the event loop later.
  const settle = () =>
    new Promise((resolve) => {
      setTimeout(resolve, 50);
    });

  const stored = (body) => IeltsTest.findById(body.id).lean();

  // A section that was never scored is not stored at all, so read it safely.
  const band = (saved, section) => ((saved.scores || {})[section] || {}).bandScore;

  const attempt = (extra = {}) => ({
    name: 'Rana Testwell',
    phone: '+96509900010',
    email: 'rana.testwell@example.com',
    ...extra,
  });

  // The three section scores as the site works them out before it sends them.
  const scores = {
    reading: { bandScore: 6.5, correct: 7, incorrect: 3, skipped: 0, total: 10, percentage: 70 },
    listening: { bandScore: 6.5, correct: 5, incorrect: 2, skipped: 0, total: 7, percentage: 71 },
    writing: {
      bandScore: 5.5,
      task1: { bandScore: 5.5, wordCount: 175, feedback: 'Covers the main features.' },
      task2: { bandScore: 5.5, wordCount: 273, feedback: 'Addresses both views.' },
    },
    overall: { bandScore: 6, level: 'Competent User' },
  };

  test('an attempt with empty writing answers and no writing score is answered, and nothing is left unhandled', async () => {
    const res = await request(app)
      .post('/v1/ielts-tests')
      .send(attempt({ answers: { writing: { task1: '', task2: '' } } }))
      .expect(httpStatus.CREATED);
    await settle();

    expect(unhandled).toEqual([]);

    const saved = await stored(res.body);
    expect(saved.name).toBe('Rana Testwell');
    expect(band(saved, 'writing')).toBeUndefined();
    expect(band(saved, 'overall')).toBeUndefined();
  });

  test('one empty task out of two is answered the same way', async () => {
    await request(app)
      .post('/v1/ielts-tests')
      .send(attempt({ answers: { writing: { task1: 'A report of some length.', task2: '' } } }))
      .expect(httpStatus.CREATED);
    await settle();

    expect(unhandled).toEqual([]);
  });

  test('writing answers with no writing score are saved unscored: no band is made up and no scorer is called', async () => {
    const res = await request(app)
      .post('/v1/ielts-tests')
      .send(
        attempt({
          answers: { writing: { task1: 'The table shows cinema visits.', task2: 'Some people believe fees are fair.' } },
          scores: { reading: scores.reading, listening: scores.listening },
        })
      )
      .expect(httpStatus.CREATED);
    await settle();

    expect(unhandled).toEqual([]);
    expect(openai.requests).toHaveLength(0);

    const saved = await stored(res.body);
    expect(saved.answers.writing.task1).toBe('The table shows cinema visits.');
    expect(saved.scores.reading.bandScore).toBe(6.5);
    expect(band(saved, 'writing')).toBeUndefined();
    // The overall band needs all three sections, so there is none either.
    expect(band(saved, 'overall')).toBeUndefined();
  });

  test('an attempt scored by the site is saved with the scores it was sent', async () => {
    const res = await request(app)
      .post('/v1/ielts-tests')
      .send(
        attempt({
          answers: {
            reading: { r1: 'TRUE', r10: ['A. One', 'D. Four'] },
            listening: { l1: 'An option', l7: 'filing' },
            writing: { task1: 'A report.', task2: 'An essay.' },
          },
          scores,
        })
      )
      .expect(httpStatus.CREATED);
    await settle();

    expect(unhandled).toEqual([]);

    const saved = await stored(res.body);
    expect(saved.scores.reading.bandScore).toBe(6.5);
    expect(saved.scores.listening.bandScore).toBe(6.5);
    expect(saved.scores.writing.bandScore).toBe(5.5);
    expect(saved.scores.writing.task2.wordCount).toBe(273);
    expect(saved.scores.overall).toEqual({ bandScore: 6, level: 'Competent User' });
    // Stored without the "+", as every attempt is.
    expect(saved.phone).toBe('96509900010');
    expect(saved.attemptNumber).toBe(1);
  });

  test('an attempt with no name is refused, not saved', async () => {
    await request(app)
      .post('/v1/ielts-tests')
      .send({ phone: '+96509900010', answers: { writing: { task1: '', task2: '' } } })
      .expect(httpStatus.BAD_REQUEST);
    await settle();

    expect(unhandled).toEqual([]);
    expect(await IeltsTest.countDocuments()).toBe(0);
  });

  test('what a student sent is not written to the log', async () => {
    // Everything the console is given while the attempt is saved and listed.
    const written = [];
    ['log', 'info', 'warn', 'error', 'debug'].forEach((level) => {
      jest.spyOn(console, level).mockImplementation((...args) => {
        written.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
      });
    });

    const essay = 'Some people believe that fees are fair because graduates earn more.';
    await request(app)
      .post('/v1/ielts-tests')
      .send(
        attempt({
          dob: '2005-03-14',
          answers: { reading: { r7: 'vertical surface' }, writing: { task1: 'A report on cinema visits.', task2: essay } },
          scores,
        })
      )
      .expect(httpStatus.CREATED);
    await settle();

    const log = written.join('\n');
    ['Rana Testwell', '96509900010', 'rana.testwell@example.com', '2005-03-14', essay, 'vertical surface'].forEach(
      (personal) => expect(log).not.toContain(personal)
    );
  });

  describe('the writing scorer', () => {
    // No scoring key is set in tests, so a call that is let through answers
    // "not set up" (503). What matters here is when it stops being let through.
    const score = () => request(app).post('/v1/ielts-tests/evaluate-writing').send({});

    test('is limited: 30 calls from one network in 10 minutes, then it says so', async () => {
      for (let call = 1; call <= 30; call += 1) {
        // eslint-disable-next-line no-await-in-loop
        expect((await score()).status).toBe(httpStatus.SERVICE_UNAVAILABLE);
      }
      const refused = await score();
      expect(refused.status).toBe(httpStatus.TOO_MANY_REQUESTS);
      expect(refused.body).toEqual({ error: 'rate_limited' });
      expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);

      // Saving a finished test is another matter and is not held up by it.
      await request(app).post('/v1/ielts-tests').send(attempt()).expect(httpStatus.CREATED);
    });

    test('lets a page on another origin read how long to wait', async () => {
      const res = await score().set('Origin', 'https://ulearn.study');
      expect(res.headers['access-control-expose-headers']).toMatch(/Retry-After/i);
    });
  });

  /**
   * Three things about an attempt used to be lost between the site and the
   * record: how long it took, which module it was, and which passage, listening
   * set and writing prompts it drew.
   */
  describe('what is kept about an attempt', () => {
    const times = { startTime: '2026-11-27T14:00:00.000Z', endTime: '2026-11-27T14:14:32.000Z' };

    test('the time taken, as the site now sends it', async () => {
      const timeTaken = {
        total: 872,
        formatted: '14m 32s',
        sections: { reading: '6m 10s', writing: '5m 2s', listening: '3m 20s' },
      };
      const res = await request(app)
        .post('/v1/ielts-tests')
        .send(attempt({ ...times, timeTaken }))
        .expect(httpStatus.CREATED);

      expect(res.body.timeTaken).toEqual(timeTaken);
      expect((await stored(res.body)).timeTaken).toEqual(timeTaken);
    });

    test('the time taken sent as text, as a copy of the site not yet updated sends it', async () => {
      const res = await request(app)
        .post('/v1/ielts-tests')
        .send(attempt({ ...times, timeTaken: '14m 32s' }))
        .expect(httpStatus.CREATED);

      // Kept as the text it is, with the seconds worked out from start and end.
      expect((await stored(res.body)).timeTaken).toEqual({ formatted: '14m 32s', total: 872 });
    });

    test('no time taken when none was sent', async () => {
      const res = await request(app).post('/v1/ielts-tests').send(attempt(times)).expect(httpStatus.CREATED);
      expect((await stored(res.body)).timeTaken).toBeUndefined();

      const empty = await request(app)
        .post('/v1/ielts-tests')
        .send(attempt({ ...times, timeTaken: '' }))
        .expect(httpStatus.CREATED);
      expect((await stored(empty.body)).timeTaken).toBeUndefined();
    });

    test('the seconds are left out when start and end cannot give them', () => {
      expect(ieltsTestService.timeTakenToStore({ timeTaken: '9m 1s' })).toEqual({ formatted: '9m 1s' });
      expect(
        ieltsTestService.timeTakenToStore({
          timeTaken: { formatted: '9m 1s' },
          startTime: 'not a date',
          endTime: times.endTime,
        })
      ).toEqual({ formatted: '9m 1s' });
      // An end before the start is not a length of time.
      expect(
        ieltsTestService.timeTakenToStore({ timeTaken: '9m 1s', startTime: times.endTime, endTime: times.startTime })
      ).toEqual({ formatted: '9m 1s' });
      // Seconds that were sent are kept, whatever start and end say.
      expect(ieltsTestService.timeTakenToStore({ timeTaken: { total: 60, formatted: '1m 0s' }, ...times })).toEqual({
        total: 60,
        formatted: '1m 0s',
      });
    });

    test('the module: General Training is saved as General Training', async () => {
      const general = await request(app)
        .post('/v1/ielts-tests')
        .send(attempt({ testType: 'General Training' }))
        .expect(httpStatus.CREATED);
      expect((await stored(general.body)).testType).toBe('General Training');

      // With nothing said, an attempt is Academic, as before.
      const unsaid = await request(app).post('/v1/ielts-tests').send(attempt()).expect(httpStatus.CREATED);
      expect((await stored(unsaid.body)).testType).toBe('Academic');
    });

    test('where the student wants to study, sent as the option that was picked', async () => {
      // The site reuses the answer another of its tests stored, which is the
      // option and not the name. The attempt used to be refused for it, after
      // the whole test had been taken: "destination is not valid".
      const res = await request(app)
        .post('/v1/ielts-tests')
        .send(
          attempt({
            destination: { en_name: 'UK', ar_name: 'بريطانيا' },
            nationality: { english_name: 'Kuwait', arabic_name: 'الكويت' },
            scores,
          })
        )
        .expect(httpStatus.CREATED);

      const saved = await stored(res.body);
      expect(saved.destination).toBe('UK');
      expect(saved.nationality).toBe('Kuwait');
      expect(saved.scores.overall.bandScore).toBe(6);

      // As a name, it is kept as it was sent.
      const named = await request(app)
        .post('/v1/ielts-tests')
        .send(attempt({ destination: 'Canada' }))
        .expect(httpStatus.CREATED);
      expect((await stored(named.body)).destination).toBe('Canada');
    });

    test('which passage, listening set and writing prompts were drawn', async () => {
      const contentIds = {
        reading: 'reading-waggle-dance',
        listening: 'listening-b',
        task1: 't1-commuting',
        task2: 't2-remote-work',
      };
      const res = await request(app)
        .post('/v1/ielts-tests')
        .send(attempt({ contentIds, answers: { reading: { r7: 'vertical surface' }, listening: { l7: 'East' } } }))
        .expect(httpStatus.CREATED);

      expect(res.body.contentIds).toEqual(contentIds);
      const saved = await stored(res.body);
      expect(saved.contentIds).toEqual(contentIds);
      expect(saved.answers.reading.r7).toBe('vertical surface');
    });
  });
});
