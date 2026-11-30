const express = require('express');
const { majorController } = require('../../controllers');
const { optionalUlearnStudentAuth } = require('../../middlewares/ulearnStudentAuth');
const { requireAuth, denySubAgent } = require('../../middlewares/subAgentScope');

const router = express.Router();

// Reading, changing and deleting results is for signed-in staff. These routes
// answered anybody before, update-qualified included, which rewrites a field
// on every record in the collection.
const staffOnly = [requireAuth, denySubAgent];

// The one public route: the website saves a finished test here, with no staff
// sign-in. optionalUlearnStudentAuth links the attempt to a signed-in ulearn
// student when a valid Bearer token is present; anonymous submissions work
// unchanged.
router.route('/saveMajor').post(optionalUlearnStudentAuth(), majorController.saveMajorTest);
router.route('/').get(staffOnly, majorController.getMajors);
router.route('/update-qualified').patch(staffOnly, majorController.updateAllMajorsQualified);
router.route('/:majorId').get(staffOnly, majorController.getMajor);
router.route('/search/:text').get(staffOnly, majorController.searchMajors);
router.route('/:majorId').delete(staffOnly, majorController.deleteMajor);
router.route('/:majorId').patch(staffOnly, majorController.updateMajor);

module.exports = router;
