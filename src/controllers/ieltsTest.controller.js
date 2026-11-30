const httpStatus = require('http-status');
const { default: axios } = require('axios');
const pick = require('../utils/pick');
const ApiError = require('../utils/ApiError');
const catchAsync = require('../utils/catchAsync');
const {
  ieltsTestService,
  ulearnStudentService,
  ieltsWritingEvaluationService,
  testPaperService,
} = require('../services');
const { IeltsTest } = require('../models');
const config = require('../config/config');

/**
 * Check if user is eligible to take IELTS test
 */
const checkTestEligibility = catchAsync(async (req, res) => {
  const { phone } = req.body;
  if (!phone) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Phone number is required');
  }

  const eligibility = await ieltsTestService.checkUserEligibility(phone);
  res.status(httpStatus.OK).send(eligibility);
});

/**
 * Create a new IELTS test record with AI evaluation
 */
/**
 * POST /v1/ielts-tests/evaluate-writing — AI writing scorer used by the
 * frontend on staging/production (dev uses the same handler inside CRA's
 * setupProxy). Response contract matches src/utils/ieltsWritingScorer.js:
 *   200 { task1, task2, summary }
 *   503 { error: 'scoring_not_configured' }   no provider key on the server
 *   502 { error: 'invalid_model_output' | 'scoring_failed' }
 *   429 { error: 'rate_limited' } + Retry-After
 * Not catchAsync: the error bodies here are part of the contract.
 */
const evaluateWriting = async (req, res) => {
  try {
    // Only a copy of the website that marks in the browser calls this. The
    // current one has its writing marked while the attempt is saved.
    if (!config.tests.oldSiteSupport) {
      return res.status(410).json({ error: 'gone' });
    }
    if (!ieltsWritingEvaluationService.isConfigured()) {
      return res.status(503).json({ error: 'scoring_not_configured' });
    }
    const result = await ieltsWritingEvaluationService.evaluateWriting(req.body || {});
    if (!result) {
      return res.status(502).json({ error: 'invalid_model_output' });
    }
    return res.json(result);
  } catch (error) {
    if (error.response?.status === 429) {
      res.set('Retry-After', error.response.headers['retry-after'] || '30');
      return res.status(429).json({ error: 'rate_limited' });
    }
    const upstreamStatus = error.response?.status;
    // provider error messages are safe to surface in dev (never echo the key)
    const upstreamMessage = error.response?.data?.error?.message || error.message;
    console.error(`evaluate-writing failed (upstream ${upstreamStatus || error.code}): ${upstreamMessage}`);
    const body = { error: 'scoring_failed' };
    if (config.env !== 'production') {
      body.upstreamStatus = upstreamStatus || error.code || null;
      body.upstreamMessage = String(upstreamMessage).slice(0, 300);
    }
    return res.status(502).json(body);
  }
};

/**
 * POST /v1/ielts-tests/paper — the content of one attempt (a reading passage,
 * a listening set, two writing prompts) without the answer key, and the token
 * that says which it was.
 */
const createPaper = catchAsync(async (req, res) => {
  res.send(testPaperService.createIeltsPaper(req.body));
});

/**
 * Mark an attempt that answers a paper the server gave out, and put the
 * server's marks on the request in place of anything the browser sent.
 * @returns {Promise<Object|null>} the full result for the student's results
 *   page; null for an attempt from a copy of the website that marked itself
 */
const markOnServer = async (req) => {
  // Never taken from the request: these say what the server did.
  const { paperToken, markedBy, paperId, ...sent } = req.body;
  if (!paperToken) {
    if (!config.tests.oldSiteSupport) {
      throw new ApiError(httpStatus.BAD_REQUEST, 'This page is out of date. Please refresh it and take the test again.');
    }
    req.body = { ...sent, markedBy: 'client' };
    return null;
  }
  const paper = testPaperService.readPaper(paperToken, 'ielts');
  if (await IeltsTest.exists({ paperId: paper.pid })) {
    throw new ApiError(httpStatus.CONFLICT, 'This test has already been submitted.');
  }
  const marked = await testPaperService.markIeltsPaper(paperToken, sent.answers, {
    evaluate: ieltsWritingEvaluationService.evaluateWriting,
    // Left unscored, never refused, when the scorer is not set up or its
    // ceiling is reached (see makeWritingScorerGate).
    available: ieltsWritingEvaluationService.isConfigured() && !req.writingScorerBusy,
  });
  req.body = {
    ...sent,
    scores: marked.scores,
    testType: marked.module,
    contentIds: marked.contentIds,
    aiEvaluated: marked.aiEvaluated,
    paperId: marked.paperId,
    markedBy: 'server',
  };
  return {
    scores: marked.scores,
    aiEvaluated: marked.aiEvaluated,
    aiEvaluationMessage: marked.aiEvaluationMessage,
  };
};

const createIELTSTest = catchAsync(async (req, res) => {
  // A signed-in student's verified phone is authoritative: never save an
  // attempt under whatever number the client happened to send.
  if (req.ulearnStudent && req.ulearnStudent.phoneVerified && req.ulearnStudent.phone) {
    req.body.phone = req.ulearnStudent.phone;
  }
  const { phone } = req.body;

  // The attempt is not written to the log. It used to be, whole and twice:
  // name, phone, email, date of birth, both essays and every answer.

  // Check eligibility before creating test
  const eligibility = await ieltsTestService.checkUserEligibility(phone);

  if (!eligibility.canTakeTest) {
    throw new ApiError(httpStatus.FORBIDDEN, eligibility.message);
  }

  // Writing is scored before the attempt is sent here, through
  // POST /evaluate-writing above. An attempt that arrives with writing answers
  // and no writing score is saved as it is, without one.
  //
  // There used to be a second scorer here for that case. It called a
  // catchAsync-wrapped helper as if it were a plain function, so its result
  // never came back, and when either task was empty the helper's rejection was
  // handled by nobody: one request with no sign-in ended the whole process
  // (index.js exits on an unhandled rejection). Its fallback also made a band
  // up from the word count, which the site deliberately never does.

  // The marks are the server's whenever the attempt answers a paper it gave out.
  const result = await markOnServer(req);

  // Link the attempt to the signed-in ulearn student (optional auth middleware);
  // anonymous submissions leave studentId null and work exactly as before.
  if (req.ulearnStudent) {
    req.body.studentId = req.ulearnStudent.id;
  }

  let ieltsTest;
  try {
    ieltsTest = await ieltsTestService.createIELTSTest(req.body);
  } catch (error) {
    // Two copies of one paper arriving together both pass the check in
    // markOnServer; the index on paperId lets one in.
    if (error && error.code === 11000 && error.keyPattern && error.keyPattern.paperId) {
      throw new ApiError(httpStatus.CONFLICT, 'This test has already been submitted.');
    }
    throw error;
  }

  if (req.ulearnStudent) {
    // fire-and-forget summary cache update — never blocks or fails the response
    ulearnStudentService.recordAttempt(req.ulearnStudent._id, 'ielts', ieltsTest);
  }

  // Send Slack notification for completed tests
  if (ieltsTest.testStatus === 'Completed') {
    const slackBody = {
      attachments: [
        {
          pretext: `*New IELTS Test Completed - Attempt ${ieltsTest.attemptNumber}*`,
          text: `\nName: ${ieltsTest.name}\nPhone: ${ieltsTest.phone}\nOverall Score: ${
            ieltsTest.scores?.overall?.bandScore || 'N/A'
          } (${ieltsTest.scores?.overall?.level || 'N/A'})\nSections: Reading(${
            ieltsTest.scores?.reading?.bandScore || 'N/A'
          }), Writing(${ieltsTest.scores?.writing?.bandScore || 'N/A'}), Listening(${
            ieltsTest.scores?.listening?.bandScore || 'N/A'
          })\nTime Taken: ${ieltsTest.timeTaken?.formatted || 'N/A'}\nAttempts Used: ${ieltsTest.attemptsUsed || 1}\n${
            ieltsTest.aiEvaluated ? '🤖 AI Evaluated' : '📝 Basic Evaluation'
          }`,
          color: ieltsTest.aiEvaluated ? '#36a64f' : '#ff9800',
        },
      ],
    };

    const slackWebhook = {
      method: 'post',
      url: `https://hooks.slack.com/services/${config.slack.slackWebHookIELTS || config.slack.slackWebHookUlearn}`,
      data: JSON.stringify(slackBody),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    };

    // if (process.env.APP_ENV === 'production') {
    //   try {
    //     await axios(slackWebhook);
    //     console.log('✅ Slack notification sent');
    //   } catch (error) {
    //     console.error('❌ Failed to send Slack notification:', error.message);
    //   }
    // }
  }

  // `result` is what the student's results page shows. It has what the record
  // does not keep (each writing criterion, the lists of feedback) and nothing
  // of the answer key.
  res.status(httpStatus.CREATED).send(result ? { ...ieltsTest.toJSON(), result } : ieltsTest);
});

/**
 * Get all IELTS tests with filters
 */
const getIELTSTests = catchAsync(async (req, res) => {
  const filter = pick(req.query, [
    'name',
    'phone',
    'email',
    'status',
    'testType',
    'whatsappStatus',
    'nationality',
    'startDate',
    'endDate',
    'aiEvaluated',
  ]);

  // Handle date filters
  if (req.query.startDate && req.query.endDate) {
    filter.startDate = req.query.startDate;
    filter.endDate = req.query.endDate;
  }

  const options = pick(req.query, ['sortBy', 'limit', 'page']);

  const result = await ieltsTestService.queryIELTSTests(filter, options);

  res.status(httpStatus.OK).send(result);
});

/**
 * Get IELTS test by ID
 */
const getIELTSTest = catchAsync(async (req, res) => {
  const ieltsTest = await ieltsTestService.getIELTSTestById(req.params.testId);
  if (!ieltsTest) {
    throw new ApiError(httpStatus.NOT_FOUND, 'IELTS test not found');
  }
  res.status(httpStatus.OK).send(ieltsTest);
});

/**
 * Update IELTS test by ID
 */
const updateIELTSTest = catchAsync(async (req, res) => {
  const ieltsTest = await ieltsTestService.updateIELTSTestById(req.params.testId, req.body);
  res.status(httpStatus.OK).send(ieltsTest);
});

/**
 * Delete IELTS test by ID
 */
const deleteIELTSTest = catchAsync(async (req, res) => {
  await ieltsTestService.deleteIELTSTestById(req.params.testId);
  res.status(httpStatus.NO_CONTENT).send();
});

/**
 * Get user's test history by phone
 */
const getUserTestHistory = catchAsync(async (req, res) => {
  const { phone } = req.params;
  const history = await ieltsTestService.getUserTestHistory(phone);
  res.status(httpStatus.OK).send(history);
});

/**
 * Get user's test statistics by phone
 */
const getUserTestStats = catchAsync(async (req, res) => {
  const { phone } = req.params;
  const stats = await ieltsTestService.getUserTestStats(phone);
  res.status(httpStatus.OK).send(stats);
});

/**
 * Send WhatsApp results for a test
 */
const sendWhatsAppResults = catchAsync(async (req, res) => {
  const ieltsTest = await ieltsTestService.sendWhatsAppResults(req.params.testId);
  res.status(httpStatus.OK).send({
    message: 'WhatsApp results sent successfully',
    ieltsTest,
  });
});

/**
 * Search IELTS tests
 */
const searchIELTSTests = catchAsync(async (req, res) => {
  const options = pick(req.query, ['sortBy', 'limit', 'page']);
  const results = await ieltsTestService.searchIELTSTests(req.params.text, options);
  res.status(httpStatus.OK).send(results);
});

/**
 * Get overall test statistics
 */
const getTestStatistics = catchAsync(async (req, res) => {
  const filters = pick(req.query, ['startDate', 'endDate', 'status', 'testType']);
  const stats = await ieltsTestService.getTestStatistics(filters);
  res.status(httpStatus.OK).send(stats);
});

/**
 * Get IELTS dashboard data
 */
const getIELTSDashboardData = catchAsync(async (req, res) => {
  const query = pick(req.query, ['startDate', 'endDate']);
  const dashboardData = await ieltsTestService.getIELTSDashboardData(query);
  res.status(httpStatus.OK).send(dashboardData);
});

/**
 * Get latest IELTS test by phone
 */
const getLatestIELTSTestByPhone = catchAsync(async (req, res) => {
  const { phone } = req.params;
  const ieltsTest = await ieltsTestService.getIELTSTestByPhone(phone);
  if (!ieltsTest) {
    throw new ApiError(httpStatus.NOT_FOUND, 'No IELTS test found for this phone number');
  }
  res.status(httpStatus.OK).send(ieltsTest);
});

/**
 * Reset user's test attempts (admin only)
 */
const resetUserAttempts = catchAsync(async (req, res) => {
  const { phone } = req.params;
  const { reason } = req.body;

  // Find all tests for the user and update their status
  const tests = await ieltsTestService.queryIELTSTests({ phone }, {});

  // Log the reset action
  console.log(`Admin ${req.user?.id || 'Unknown'} reset attempts for ${phone}. Reason: ${reason}`);

  res.status(httpStatus.OK).send({
    message: 'User attempts reset successfully',
    testsReset: tests.totalResults || 0,
    phone,
    resetBy: req.user?.id || 'Unknown',
    reason,
  });
});

/**
 * Export test results (CSV/Excel)
 */
const exportTestResults = catchAsync(async (req, res) => {
  const filter = pick(req.query, ['startDate', 'endDate', 'status', 'testType', 'whatsappStatus', 'aiEvaluated']);

  const tests = await ieltsTestService.queryIELTSTests(filter, { limit: 1000 });

  // Convert to CSV format
  const csvData = tests.results.map((test) => ({
    'Test ID': test._id,
    Name: test.name,
    Phone: test.phone,
    Email: test.email || 'N/A',
    Attempt: test.attemptNumber,
    Status: test.status,
    'Overall Score': test.scores?.overall?.bandScore || 'N/A',
    Reading: test.scores?.reading?.bandScore || 'N/A',
    Writing: test.scores?.writing?.bandScore || 'N/A',
    Listening: test.scores?.listening?.bandScore || 'N/A',
    'Writing Task 1 Band': test.scores?.writing?.task1?.bandScore || 'N/A',
    'Writing Task 2 Band': test.scores?.writing?.task2?.bandScore || 'N/A',
    'Time Taken': test.timeTaken?.formatted || 'N/A',
    'AI Evaluated': test.aiEvaluated ? 'Yes' : 'No',
    'Created At': new Date(test.createdAt).toLocaleString(),
    'WhatsApp Status': test.whatsappStatus,
    Nationality: test.nationality || 'N/A',
    Destination: test.destination || 'N/A',
    'Target Score': test.targetScore || 'N/A',
  }));

  // Set headers for CSV download
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename=ielts-test-results.csv');

  // Convert to CSV string
  const headers = Object.keys(csvData[0] || {});
  const csvString = [headers.join(','), ...csvData.map((row) => headers.map((header) => `"${row[header]}"`).join(','))].join(
    '\n'
  );

  res.status(httpStatus.OK).send(csvString);
});

module.exports = {
  createPaper,
  evaluateWriting,
  checkTestEligibility,
  createIELTSTest,
  getIELTSTests,
  getIELTSTest,
  updateIELTSTest,
  deleteIELTSTest,
  getUserTestHistory,
  getUserTestStats,
  sendWhatsAppResults,
  searchIELTSTests,
  getTestStatistics,
  getIELTSDashboardData,
  getLatestIELTSTestByPhone,
  resetUserAttempts,
  exportTestResults,
};
