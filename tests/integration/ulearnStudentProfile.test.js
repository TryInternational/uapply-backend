const request = require('supertest');
const httpStatus = require('http-status');
const app = require('../../src/app');
const setupTestDB = require('../utils/setupTestDB');
const { UlearnStudent } = require('../../src/models');
const ulearnStudentService = require('../../src/services/ulearnStudent.service');

setupTestDB();

/**
 * A student's own profile, as the website's test screens fill it in.
 *
 * The website sends a choice either as its name ("Bachelor's") or as the option
 * it was picked from ({ en_name, ar_name }), depending on the screen. The first
 * questions a new student answers (nationality, where to study, degree) sent
 * the degree as a name. The record keeps it as an option, so the whole request
 * was refused with "degree is not valid" and none of the three answers was
 * kept: the student was asked them again on every test.
 */
describe('a student saving their profile', () => {
  let student;
  let token;

  beforeEach(async () => {
    student = await UlearnStudent.create({
      firebaseUid: 'test-firebase-uid-0001',
      phone: '+96509900010',
      phoneVerified: true,
      phoneDialCode: '965',
      phoneNational: '09900010',
      name: 'Rana Testwell',
    });
    token = ulearnStudentService.signStudentJwt(student);
  });

  const save = (body) => request(app).patch('/v1/ulearn-students/me').set('Authorization', `Bearer ${token}`).send(body);
  const stored = () => UlearnStudent.findById(student.id).lean();

  const kuwait = { english_name: 'Kuwait', arabic_name: 'الكويت', alpha2_code: 'KW' };

  test('the first questions, as the sign-in screens send them, are all kept', async () => {
    const res = await save({ nationality: kuwait, destination: 'UK', degree: "Bachelor's" }).expect(httpStatus.OK);

    expect(res.body.degree).toEqual({ en_name: "Bachelor's" });
    expect(res.body.destination).toBe('UK');

    const saved = await stored();
    expect(saved.degree).toEqual({ en_name: "Bachelor's" });
    expect(saved.destination).toBe('UK');
    expect(saved.nationality).toEqual(kuwait);
  });

  test('a degree sent as the option it was picked from keeps both names', async () => {
    await save({ degree: { en_name: "Master's", ar_name: 'الماجستير' } }).expect(httpStatus.OK);
    expect((await stored()).degree).toEqual({ en_name: "Master's", ar_name: 'الماجستير' });
  });

  test('a destination sent as an option is kept as its name', async () => {
    await save({ destination: { en_name: 'UK', ar_name: 'بريطانيا' } }).expect(httpStatus.OK);
    expect((await stored()).destination).toBe('UK');
  });

  test('a choice with no name in it does not blank what is there, and the rest is still saved', async () => {
    await save({ destination: 'UK', degree: 'PhD' }).expect(httpStatus.OK);
    await save({ destination: {}, degree: '', cgpa: '88' }).expect(httpStatus.OK);

    const saved = await stored();
    expect(saved.destination).toBe('UK');
    expect(saved.degree).toEqual({ en_name: 'PhD' });
    expect(saved.cgpa).toBe('88');
  });

  test('the phone, which is the account, still cannot be changed here', async () => {
    await save({ phone: '+96509900099', degree: 'PhD' }).expect(httpStatus.OK);
    expect((await stored()).phone).toBe('+96509900010');
  });

  test('nobody can save a profile without being signed in', async () => {
    await request(app).patch('/v1/ulearn-students/me').send({ degree: 'PhD' }).expect(httpStatus.UNAUTHORIZED);
  });
});
