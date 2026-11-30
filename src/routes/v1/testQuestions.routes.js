const express = require('express');

const testQuestionsController = require('../../controllers/testQuestions.controller');
const { requireAuth, denySubAgent } = require('../../middlewares/subAgentScope');

const router = express.Router();

// Adding, changing and deleting questions is for signed-in staff, and so are
// the full list and the search. These routes answered anybody before: a
// question could be added, its answer changed, or a whole test type deleted
// with no token at all.
const staffOnly = [requireAuth, denySubAgent];

router.post('/', staffOnly, testQuestionsController.createTestQuestion);

router.route('/').get(staffOnly, testQuestionsController.getTestQuestions);

router.route('/search/:text').get(staffOnly, testQuestionsController.searchTestQuestion);

router.route('/section/:section').delete(staffOnly, testQuestionsController.deleteQuestionsBySection);

router.route('/testType/:testType').delete(staffOnly, testQuestionsController.deleteQuestionsByTestType);

router
  .route('/:id')
  .patch(staffOnly, testQuestionsController.updateTestQuestion)
  .delete(staffOnly, testQuestionsController.deleteTestQuestion);

// ── Public: the website loads the questions of a test from these two ──
router.route('/:testType/section/:section?/:lang?').get(testQuestionsController.getQuestionsBySection);

router.route('/:testType/:lang?').get(testQuestionsController.getQuestionsByTestType);

// Never reached: the route above takes every GET with one path segment.
router.route('/:subjectId').get(staffOnly, testQuestionsController.getTestQuestion);

module.exports = router;
