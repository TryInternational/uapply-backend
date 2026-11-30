const express = require('express');
const { aptitudeTestController } = require('../../controllers');
const { optionalUlearnStudentAuth } = require('../../middlewares/ulearnStudentAuth');
const { requireAuth, denySubAgent } = require('../../middlewares/subAgentScope');
// const validate = require('../../middlewares/validate');
// const { aptitudeTestValidation } = require('../../validations');

const router = express.Router();

// Reading, changing and deleting results is for signed-in staff. These routes
// answered anybody before: names, phone numbers and dates of birth could be
// listed, and a score changed or a record deleted, with no token at all.
const staffOnly = [requireAuth, denySubAgent];

// Public: the questions of one attempt, without their answers. The website
// hands the answers back to POST / with the paper's token, and the server marks.
router.route('/paper').post(aptitudeTestController.createPaper);

router
  .route('/')
  // The one public route: the website saves a finished test here, with no staff
  // sign-in. optionalUlearnStudentAuth links the attempt to a signed-in ulearn
  // student when a valid Bearer token is present; anonymous submissions work
  // unchanged.
  .post(
    optionalUlearnStudentAuth(),
    /* validate(aptitudeTestValidation.createAptitudeTest), */ aptitudeTestController.createAptitudeTest
  )
  .get(staffOnly, aptitudeTestController.getAptitudeTests);

router
  .route('/:id')
  .get(staffOnly, aptitudeTestController.getAptitudeTest)
  .patch(staffOnly, /* validate(aptitudeTestValidation.updateAptitudeTest), */ aptitudeTestController.updateAptitudeTest)
  .delete(staffOnly, aptitudeTestController.deleteAptitudeTest);
router.route('/search/:text').get(staffOnly, aptitudeTestController.searchAptitudeTest);

module.exports = router;
