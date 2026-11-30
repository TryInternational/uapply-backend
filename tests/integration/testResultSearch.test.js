const request = require('supertest');
const httpStatus = require('http-status');
const app = require('../../src/app');
const setupTestDB = require('../utils/setupTestDB');
const { IeltsTest, Major } = require('../../src/models');
const AptitudeTest = require('../../src/models/aptitudeTest.model');
const { userOne, insertUsers } = require('../fixtures/user.fixture');
const { accessTokenFor } = require('../fixtures/token.fixture');

setupTestDB();

/**
 * Searching the results of the website's tests, as the Leads screens do.
 *
 * Two things were wrong. Searching the major-test results found nothing unless
 * the caller also said qualified=true or false, which the Leads screen does
 * not always say. And in all three searches the typed text was used as a
 * pattern, so "+965…" or "(" was an error (500) instead of a search.
 */
describe('searching test results', () => {
  const search = (path, text, query = {}) =>
    request(app)
      .get(`${path}/search/${encodeURIComponent(text)}`)
      .query(query)
      .set('Authorization', `Bearer ${accessTokenFor(userOne)}`);

  const names = (res) => res.body.results.map((row) => row.name).sort();

  beforeEach(async () => {
    await insertUsers([userOne]);
  });

  describe('major-test results', () => {
    beforeEach(async () => {
      await Major.create([
        { name: 'Rana Testwell', phoneNo: '+96509900010', email: 'rana@example.com', qualified: true },
        { name: 'Rana Sampleton', phoneNo: '+97150990020', qualified: false },
        { name: 'Basil Mockridge', phoneNo: '+96509900030', qualified: true },
      ]);
    });

    test('finds by name when nothing is said about qualified', async () => {
      const res = await search('/v1/majors', 'rana').expect(httpStatus.OK);
      expect(names(res)).toEqual(['Rana Sampleton', 'Rana Testwell']);
      expect(res.body.totalResults).toBe(2);
    });

    test('keeps to qualified, or to not qualified, when that is said', async () => {
      expect(names(await search('/v1/majors', 'rana', { qualified: 'true' }).expect(httpStatus.OK))).toEqual([
        'Rana Testwell',
      ]);
      expect(names(await search('/v1/majors', 'rana', { qualified: 'false' }).expect(httpStatus.OK))).toEqual([
        'Rana Sampleton',
      ]);
    });

    test('finds by phone number, "+" included, and by email', async () => {
      expect(names(await search('/v1/majors', '+9650990').expect(httpStatus.OK))).toEqual([
        'Basil Mockridge',
        'Rana Testwell',
      ]);
      expect(names(await search('/v1/majors', 'rana@example.com').expect(httpStatus.OK))).toEqual(['Rana Testwell']);
    });

    test('text that is not a pattern is searched for, not an error', async () => {
      // eslint-disable-next-line no-restricted-syntax
      for (const text of ['(', '[a', 'a|*', '\\', '.']) {
        // eslint-disable-next-line no-await-in-loop
        const res = await search('/v1/majors', text).expect(httpStatus.OK);
        // "." is a full stop here, and one name has it in its email.
        expect(res.body.totalResults).toBe(text === '.' ? 1 : 0);
      }
    });

    test('pages and sorts as the list does', async () => {
      const res = await search('/v1/majors', 'a', { limit: 2, page: 1, sortBy: 'name:asc' }).expect(httpStatus.OK);
      expect(res.body.totalResults).toBe(3);
      expect(res.body.totalPages).toBe(2);
      expect(res.body.results.map((row) => row.name)).toEqual(['Basil Mockridge', 'Rana Sampleton']);
    });
  });

  describe('aptitude results', () => {
    const attempt = (extra) => ({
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

    beforeEach(async () => {
      await AptitudeTest.create([attempt(), attempt({ name: 'Basil Mockridge', number: '+97150990020' })]);
    });

    test('finds by name and by phone number with its "+"', async () => {
      expect(names(await search('/v1/aptitude-tests', 'rana').expect(httpStatus.OK))).toEqual(['Rana Testwell']);
      expect(names(await search('/v1/aptitude-tests', '+965').expect(httpStatus.OK))).toEqual(['Rana Testwell']);
    });

    test('text that is not a pattern is searched for, not an error', async () => {
      expect((await search('/v1/aptitude-tests', '(').expect(httpStatus.OK)).body.totalResults).toBe(0);
    });
  });

  describe('IELTS results', () => {
    beforeEach(async () => {
      await IeltsTest.create({ name: 'Rana Testwell', phone: '+96509900010', email: 'rana@example.com' });
      await IeltsTest.create({ name: 'Basil Mockridge', phone: '+97150990020' });
    });

    test('finds by name and email', async () => {
      expect(names(await search('/v1/ielts-tests', 'rana').expect(httpStatus.OK))).toEqual(['Rana Testwell']);
      expect(names(await search('/v1/ielts-tests', 'rana@example.com').expect(httpStatus.OK))).toEqual(['Rana Testwell']);
    });

    test('finds by phone number however it is typed: the record holds it without "+" or spaces', async () => {
      // eslint-disable-next-line no-restricted-syntax
      for (const typed of ['+965', '96509900010', '+965 0990 0010']) {
        // eslint-disable-next-line no-await-in-loop
        expect(names(await search('/v1/ielts-tests', typed).expect(httpStatus.OK))).toEqual(['Rana Testwell']);
      }
    });

    test('text that is not a pattern is searched for, not an error', async () => {
      expect((await search('/v1/ielts-tests', '(').expect(httpStatus.OK)).body.totalResults).toBe(0);
    });
  });
});
