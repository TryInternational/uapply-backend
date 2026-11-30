const request = require('supertest');
const httpStatus = require('http-status');
const mongoose = require('mongoose');
const app = require('../../src/app');
const setupTestDB = require('../utils/setupTestDB');
const { IeltsTest, Major, TestQuestion } = require('../../src/models');
const AptitudeTest = require('../../src/models/aptitudeTest.model');
const { userOne, admin, subAgent, schoolCounselor, userWithNoRole, insertUsers } = require('../fixtures/user.fixture');
const { accessTokenFor } = require('../fixtures/token.fixture');

setupTestDB();

/**
 * Who may read and change what students did in the website's tests.
 *
 * The website takes a test with no staff sign-in: it reads the questions and
 * saves the finished attempt. Those few routes stay open to anybody.
 *
 * Everything else about the results and the question bank (listing, searching,
 * exporting, changing, deleting) is the office's. It answered anybody before,
 * with no token at all. It now needs a signed-in member of staff; an outside
 * partner is refused as on every other office router.
 */
describe('test results and the question bank', () => {
  const id = () => mongoose.Types.ObjectId().toHexString();

  const call = (method, path, user) => {
    const req = request(app)[method](path);
    const sent = ['post', 'patch'].includes(method) ? req.send({}) : req;
    return user ? sent.set('Authorization', `Bearer ${accessTokenFor(user)}`) : sent;
  };

  beforeEach(async () => {
    await insertUsers([userOne, admin, subAgent, schoolCounselor, userWithNoRole]);
  });

  // [method, path] of everything that is the office's.
  const staffRoutes = [
    ['get', '/v1/aptitude-tests'],
    ['get', `/v1/aptitude-tests/${id()}`],
    ['patch', `/v1/aptitude-tests/${id()}`],
    ['delete', `/v1/aptitude-tests/${id()}`],
    ['get', '/v1/aptitude-tests/search/rana'],

    ['get', '/v1/ielts-tests'],
    ['get', '/v1/ielts-tests/search/rana'],
    ['get', '/v1/ielts-tests/statistics'],
    ['get', '/v1/ielts-tests/dashboard'],
    ['get', '/v1/ielts-tests/export'],
    ['get', '/v1/ielts-tests/history/96509900010'],
    ['get', '/v1/ielts-tests/stats/96509900010'],
    ['get', '/v1/ielts-tests/latest/96509900010'],
    ['post', '/v1/ielts-tests/reset-attempts/96509900010'],
    ['get', `/v1/ielts-tests/${id()}`],
    ['patch', `/v1/ielts-tests/${id()}`],
    ['delete', `/v1/ielts-tests/${id()}`],
    ['post', `/v1/ielts-tests/${id()}/send-whatsapp`],

    ['get', '/v1/majors'],
    ['patch', '/v1/majors/update-qualified'],
    ['get', `/v1/majors/${id()}`],
    ['patch', `/v1/majors/${id()}`],
    ['delete', `/v1/majors/${id()}`],
    ['get', '/v1/majors/search/rana'],

    ['post', '/v1/testQuestions'],
    ['get', '/v1/testQuestions'],
    ['get', '/v1/testQuestions/search/verb'],
    ['delete', '/v1/testQuestions/section/Grammar'],
    ['delete', '/v1/testQuestions/testType/English'],
    ['patch', `/v1/testQuestions/${id()}`],
    ['delete', `/v1/testQuestions/${id()}`],
  ];

  describe.each(staffRoutes)('%s %s', (method, path) => {
    test('refuses a request with no token', async () => {
      await call(method, path).expect(httpStatus.UNAUTHORIZED);
    });

    test('refuses an account with no role', async () => {
      await call(method, path, userWithNoRole).expect(httpStatus.UNAUTHORIZED);
    });

    test('refuses both kinds of outside partner', async () => {
      await call(method, path, subAgent).expect(httpStatus.FORBIDDEN);
      await call(method, path, schoolCounselor).expect(httpStatus.FORBIDDEN);
    });

    test('lets staff and admins through', async () => {
      // The ids match nothing and the bodies are empty, so what comes back may
      // be 200, 400 or 404. What matters here is that it is not a refusal.
      const refusals = [httpStatus.UNAUTHORIZED, httpStatus.FORBIDDEN];
      expect(refusals).not.toContain((await call(method, path, userOne)).status);
      expect(refusals).not.toContain((await call(method, path, admin)).status);
    });
  });

  describe('what the website does, with no token', () => {
    const question = (extra = {}) => ({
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
      ...extra,
    });

    const aptitudeAttempt = (extra = {}) => ({
      name: 'Rana Testwell',
      number: '+96509900010',
      dob: '2006-01-02',
      nationality: 'Kuwait',
      destination: 'UK',
      degree: "Bachelor's",
      testType: 'english',
      language: 'english',
      score: 65,
      timeTaken: 300,
      ...extra,
    });

    test('reads the questions of a test', async () => {
      await TestQuestion.create([question(), question({ testType: 'MathEnglish', section: 'Mathematics' })]);

      const english = await request(app).get('/v1/testQuestions/English').expect(httpStatus.OK);
      expect(english.body).toHaveLength(1);

      const maths = await request(app).get('/v1/testQuestions/MathEnglish/English').expect(httpStatus.OK);
      expect(maths.body).toHaveLength(1);

      const section = await request(app).get('/v1/testQuestions/English/section/Grammar').expect(httpStatus.OK);
      expect(section.body).toHaveLength(1);
    });

    test('saves a finished aptitude test', async () => {
      const res = await request(app).post('/v1/aptitude-tests').send(aptitudeAttempt()).expect(httpStatus.CREATED);
      expect((await AptitudeTest.findById(res.body.data.id).lean()).score).toBe(65);
    });

    test('saves a finished major test', async () => {
      const res = await request(app)
        .post('/v1/majors/saveMajor')
        .send({
          data: {
            name: 'Rana Testwell',
            phoneNo: '+96509900010',
            nationality: 'Kuwait',
            destination: 'UK',
            majors: ['Law', 'Nursing'],
            selectedAns: Array(30).fill('Yes'),
            timeTaken: '04:10',
          },
        })
        .expect(httpStatus.CREATED);
      expect((await Major.findById(res.body.id || res.body._id).lean()).majors).toEqual(['Law', 'Nursing']);
    });

    test('saves a finished IELTS test, and asks the two things it asks on the way', async () => {
      await request(app).post('/v1/ielts-tests/eligibility').send({ phone: '+96509900010' }).expect(httpStatus.OK);

      // No scoring key is set in tests, so the scorer says it is not set up.
      // It says so to anybody: it does not ask who is calling.
      const scoring = await request(app).post('/v1/ielts-tests/evaluate-writing').send({});
      expect(scoring.status).toBe(httpStatus.SERVICE_UNAVAILABLE);

      const res = await request(app)
        .post('/v1/ielts-tests')
        .send({ name: 'Rana Testwell', phone: '+96509900010', email: 'rana.testwell@example.com' })
        .expect(httpStatus.CREATED);
      expect(await IeltsTest.countDocuments({ _id: res.body.id })).toBe(1);
    });

    test('cannot change or delete a result once it is saved, and cannot read it back', async () => {
      const created = await request(app).post('/v1/aptitude-tests').send(aptitudeAttempt()).expect(httpStatus.CREATED);
      const path = `/v1/aptitude-tests/${created.body.data.id}`;

      await request(app).patch(path).send({ score: 100 }).expect(httpStatus.UNAUTHORIZED);
      await request(app).delete(path).expect(httpStatus.UNAUTHORIZED);
      await request(app).get(path).expect(httpStatus.UNAUTHORIZED);

      expect((await AptitudeTest.findById(created.body.data.id).lean()).score).toBe(65);
    });

    test('cannot add a question or delete the bank', async () => {
      await TestQuestion.create(question());

      await request(app).post('/v1/testQuestions').send(question()).expect(httpStatus.UNAUTHORIZED);
      await request(app).delete('/v1/testQuestions/testType/English').expect(httpStatus.UNAUTHORIZED);

      expect(await TestQuestion.countDocuments()).toBe(1);
    });
  });

  describe('what the office does, signed in', () => {
    test('lists the results and marks one as contacted', async () => {
      const attempt = await IeltsTest.create({ name: 'Rana Testwell', phone: '+96509900010' });

      const list = await call('get', '/v1/ielts-tests?limit=10&page=1&sortBy=createdAt%3Adesc', userOne).expect(
        httpStatus.OK
      );
      expect(list.body.totalResults).toBe(1);

      await request(app)
        .patch(`/v1/ielts-tests/${attempt.id}`)
        .set('Authorization', `Bearer ${accessTokenFor(userOne)}`)
        .send({ status: 'Sent Whatsapp' })
        .expect(httpStatus.OK);
      expect((await IeltsTest.findById(attempt.id).lean()).status).toBe('Sent Whatsapp');
    });
  });
});
