const express = require('express');
const ieltsTestController = require('../../controllers/ieltsTest.controller');
const { optionalUlearnStudentAuth } = require('../../middlewares/ulearnStudentAuth');
const { requireAuth, denySubAgent } = require('../../middlewares/subAgentScope');
const { writingScorerLimiters, makeWritingScorerGate } = require('../../middlewares/rateLimiter');
const { hasWritingToMark } = require('../../services/testPaper.service');

const router = express.Router();

// Everything except what the website itself calls is for signed-in staff.
// These routes answered anybody before: every attempt (name, phone, email,
// date of birth, answers) could be listed, searched, exported as a file,
// changed or deleted with no token at all.
const staffOnly = [requireAuth, denySubAgent];

// ── Public: what the website calls while a student takes the test ──
router.route('/eligibility').post(ieltsTestController.checkTestEligibility);
// AI writing scorer (frontend constant IELTS_EVALUATE_WRITING) — this is the
// endpoint staging/production builds call; dev runs the same logic in CRA.
// Public, and every call is paid for, so it is rate limited (see rateLimiter).
router.route('/evaluate-writing').post(writingScorerLimiters, ieltsTestController.evaluateWriting);

// The content of one attempt, without the answer key. The website hands the
// answers back to POST / with the paper's token, and the server marks them.
router.route('/paper').post(ieltsTestController.createPaper);

// Saving a server-marked attempt with writing in it makes the server call the
// AI scorer. Those calls are counted against the scorer's ceilings; past them
// the attempt is still saved, with its writing left unscored.
const writingScorerGate = makeWritingScorerGate(
  (req) => Boolean(req.body && req.body.paperToken) && hasWritingToMark(req.body.answers)
);

router
  .route('/')
  // optionalUlearnStudentAuth: links the attempt to a signed-in ulearn student
  // when a valid Bearer token is present; anonymous submissions work unchanged.
  .post(optionalUlearnStudentAuth(), writingScorerGate, ieltsTestController.createIELTSTest)
  .get(staffOnly, ieltsTestController.getIELTSTests);

// ── Staff only from here on ──

// Search route
router.route('/search/:text').get(staffOnly, ieltsTestController.searchIELTSTests);

// Statistics and analytics routes
router.route('/statistics').get(staffOnly, ieltsTestController.getTestStatistics);
router.route('/dashboard').get(staffOnly, ieltsTestController.getIELTSDashboardData);

// Export route
router.route('/export').get(staffOnly, ieltsTestController.exportTestResults);

// One person's attempts, looked up by phone number. The website does not call
// these: a signed-in student reads their own through /ulearn-students/me/tests.
router.route('/history/:phone').get(staffOnly, ieltsTestController.getUserTestHistory);
router.route('/stats/:phone').get(staffOnly, ieltsTestController.getUserTestStats);
router.route('/latest/:phone').get(staffOnly, ieltsTestController.getLatestIELTSTestByPhone);

router.route('/reset-attempts/:phone').post(staffOnly, ieltsTestController.resetUserAttempts);

// Single test operations
router
  .route('/:testId')
  .get(staffOnly, ieltsTestController.getIELTSTest)
  .patch(staffOnly, ieltsTestController.updateIELTSTest)
  .delete(staffOnly, ieltsTestController.deleteIELTSTest);

// WhatsApp operations
router.route('/:testId/send-whatsapp').post(staffOnly, ieltsTestController.sendWhatsAppResults);

module.exports = router;
