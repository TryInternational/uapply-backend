const httpStatus = require('http-status');
const { DateTime } = require('luxon');
const { IeltsTest } = require('../models');
const ApiError = require('../utils/ApiError');
const { convertASTToUTC } = require('../utils/Common');
const { optionName } = require('../utils/optionValue');

/**
 * A phone as the record holds it: the model strips "+" and spaces when an
 * attempt is saved, so "+965 5500 1122" is kept as "96555001122". Looking one
 * up with the "+" still on found nothing.
 * @param {string} phone
 * @returns {string}
 */
const storedPhone = (phone) => String(phone || '').replace(/[+\s]/g, '');

/**
 * Check if user is eligible to take the test
 * @param {string} phone
 * @returns {Promise<Object>}
 */
const checkUserEligibility = async (phone) => {
  return IeltsTest.canUserTakeTest(phone);
};

/**
 * The time an attempt took, in the shape the record keeps: { total (seconds),
 * formatted, sections }.
 *
 * The site sent this as text ("14m 32s") until it was changed to send the
 * object. Mongoose drops a text value given for a field that holds an object,
 * and says nothing, so no attempt had its time stored. Text is kept here as the
 * `formatted` it is, which also covers a copy of the site that has not been
 * updated yet.
 *
 * The seconds, when they were not sent, are the gap between start and end.
 * @param {Object} body - what was sent: timeTaken, startTime, endTime
 * @returns {Object|undefined}
 */
const timeTakenToStore = (body) => {
  const sent = body.timeTaken;
  let timeTaken;
  if (typeof sent === 'string') timeTaken = sent.trim() ? { formatted: sent.trim() } : undefined;
  else if (sent && typeof sent === 'object') timeTaken = { ...sent };
  if (!timeTaken) return undefined;

  if (typeof timeTaken.total !== 'number' || !Number.isFinite(timeTaken.total)) {
    delete timeTaken.total;
    const start = new Date(body.startTime).getTime();
    const end = new Date(body.endTime).getTime();
    if (body.startTime && body.endTime && Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      timeTaken.total = Math.round((end - start) / 1000);
    }
  }
  return timeTaken;
};

/**
 * Create an IELTS test record
 * @param {Object} ieltsTestBody
 * @returns {Promise<IeltsTest>}
 */
const createIELTSTest = async (ieltsTestBody) => {
  const { phone } = ieltsTestBody;

  // Double-check eligibility before creating
  const eligibility = await checkUserEligibility(phone);
  if (!eligibility.canTakeTest) {
    throw new ApiError(httpStatus.FORBIDDEN, eligibility.message);
  }

  // Get next attempt number
  const nextAttempt = await IeltsTest.getNextAttemptNumber(phone);
  ieltsTestBody.attemptNumber = nextAttempt;
  ieltsTestBody.isFirstAttempt = nextAttempt === 1;
  ieltsTestBody.isLastAttempt = false; // no attempt limit

  // Calculate overall score if not provided
  if (ieltsTestBody.scores && !ieltsTestBody.scores.overall) {
    const { reading, writing, listening } = ieltsTestBody.scores;
    if (reading && writing && listening) {
      const average = (reading.bandScore + writing.bandScore + listening.bandScore) / 3;
      const bandScore = Math.round(average * 2) / 2;

      let level;
      if (bandScore >= 8.5) level = 'Expert User';
      else if (bandScore >= 7.5) level = 'Very Good User';
      else if (bandScore >= 6.5) level = 'Good User';
      else if (bandScore >= 5.5) level = 'Competent User';
      else if (bandScore >= 4.5) level = 'Modest User';
      else level = 'Limited User';

      ieltsTestBody.scores.overall = {
        bandScore,
        level,
      };
    }
  }

  ieltsTestBody.timeTaken = timeTakenToStore(ieltsTestBody);

  // The record keeps these two as names. A copy of the site that sends the
  // option a student picked ({ en_name: 'UK', … }) used to be refused here
  // ("destination is not valid"), after the whole test had been taken.
  ['destination', 'nationality'].forEach((field) => {
    if (ieltsTestBody[field] && typeof ieltsTestBody[field] === 'object') {
      ieltsTestBody[field] = optionName(ieltsTestBody[field]);
    }
  });

  // Set completion time if test is completed
  // A saved attempt is a finished one unless it says otherwise (testStatus,
  // which defaults to Completed). This used to ask `status`, which is the
  // office's follow-up state (New, Sent Whatsapp, …) and is never "Completed".
  if ((ieltsTestBody.testStatus || 'Completed') === 'Completed' && !ieltsTestBody.completedAt) {
    ieltsTestBody.completedAt = new Date();
    ieltsTestBody.endTime = new Date();
  }

  return IeltsTest.create(ieltsTestBody);
};

/**
 * Query for IELTS tests with pagination
 * @param {Object} filter - Mongo filter
 * @param {Object} options - Query options
 * @param {string} [options.sortBy] - Sort option in the format: sortField:(desc|asc)
 * @param {number} [options.limit] - Maximum number of results per page (default = 10)
 * @param {number} [options.page] - Current page (default = 1)
 * @returns {Promise<QueryResult>}
 */
const queryIELTSTests = async (filter, options) => {
  // Handle date filters
  if (filter.startDate && filter.endDate) {
    const startDate = DateTime.fromISO(new Date(filter.startDate).toISOString(), {
      zone: 'Asia/Riyadh',
    }).startOf('day');
    const endDate = DateTime.fromISO(new Date(filter.endDate).toISOString(), {
      zone: 'Asia/Riyadh',
    }).endOf('day');

    const sd = convertASTToUTC(startDate, true).toString();
    const ed = convertASTToUTC(endDate, true).toString();

    filter.createdAt = {
      $gte: sd,
      $lte: ed,
    };
    delete filter.startDate;
    delete filter.endDate;
  }

  return IeltsTest.paginate(filter, options);
};

/**
 * Get IELTS test by ID
 * @param {ObjectId} id
 * @returns {Promise<IELTSTest>}
 */
const getIELTSTestById = async (id) => {
  return IeltsTest.findById(id);
};

/**
 * Get IELTS test by phone number (latest)
 * @param {string} phone
 * @returns {Promise<IELTSTest>}
 */
const getIELTSTestByPhone = async (phone) => {
  return IeltsTest.findOne({ phone: storedPhone(phone) }).sort({ createdAt: -1 });
};

/**
 * Update IELTS test by ID
 * @param {ObjectId} testId
 * @param {Object} updateBody
 * @returns {Promise<IELTSTest>}
 */
const updateIELTSTestById = async (testId, updateBody) => {
  const ieltsTest = await getIELTSTestById(testId);
  if (!ieltsTest) {
    throw new ApiError(httpStatus.NOT_FOUND, 'IELTS test not found');
  }

  // If updating to completed status, calculate overall score if not present
  if (updateBody.testStatus === 'Completed' && !updateBody.completedAt) {
    updateBody.completedAt = new Date();
    updateBody.endTime = new Date();

    // Calculate overall score if not provided
    if (!(updateBody.scores && updateBody.scores.overall) && ieltsTest.scores) {
      const { reading, writing, listening } = ieltsTest.scores;
      if (reading && writing && listening) {
        const average = (reading.bandScore + writing.bandScore + listening.bandScore) / 3;
        const bandScore = Math.round(average * 2) / 2;

        let level;
        if (bandScore >= 8.5) level = 'Expert User';
        else if (bandScore >= 7.5) level = 'Very Good User';
        else if (bandScore >= 6.5) level = 'Good User';
        else if (bandScore >= 5.5) level = 'Competent User';
        else if (bandScore >= 4.5) level = 'Modest User';
        else level = 'Limited User';

        if (!updateBody.scores) updateBody.scores = {};
        updateBody.scores.overall = {
          bandScore,
          level,
        };
      }
    }
  }

  Object.assign(ieltsTest, updateBody);
  await ieltsTest.save();
  return ieltsTest;
};

/**
 * Delete IELTS test by ID
 * @param {ObjectId} testId
 * @returns {Promise<IELTSTest>}
 */
const deleteIELTSTestById = async (testId) => {
  const ieltsTest = await getIELTSTestById(testId);
  if (!ieltsTest) {
    throw new ApiError(httpStatus.NOT_FOUND, 'IELTS test not found');
  }
  await ieltsTest.remove();
  return ieltsTest;
};

/**
 * Get user's test history
 * @param {string} phone
 * @returns {Promise<Array>}
 */
const getUserTestHistory = async (phone) => {
  return IeltsTest.find({ phone: storedPhone(phone) })
    .sort({ createdAt: -1 })
    .select('attemptNumber scores.overall.bandScore scores.overall.level status createdAt timeTaken.formatted');
};

/**
 * Get user's test statistics
 * @param {string} phone
 * @returns {Promise<Object>}
 */
const getUserTestStats = async (phone) => {
  const tests = await IeltsTest.find({ phone: storedPhone(phone), testStatus: 'Completed' }).sort({ createdAt: 1 });

  if (tests.length === 0) {
    return {
      totalTests: 0,
      attemptsLeft: null,
      attemptsUsed: 0,
      averageScore: 0,
      bestScore: 0,
      progress: [],
    };
  }

  // A band that was never given is left out of an average, not counted as 0:
  // writing is unscored when the scorer was unavailable, and an attempt saved
  // without all three sections has no overall band.
  const bandOf = (test, section) => {
    const band = test.scores && test.scores[section] && test.scores[section].bandScore;
    return typeof band === 'number' ? band : null;
  };
  const bands = (section) => tests.map((test) => bandOf(test, section)).filter((band) => band !== null);
  const average = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);
  const oneDecimal = (value) => Math.round(value * 10) / 10;

  const overall = bands('overall');
  const lastTest = tests[tests.length - 1];

  return {
    totalTests: tests.length,
    attemptsLeft: null, // unlimited
    attemptsUsed: tests.length,
    averageScore: oneDecimal(average(overall)),
    bestScore: overall.length ? Math.max(...overall) : 0,
    worstScore: overall.length ? Math.min(...overall) : 0,
    sectionAverages: {
      reading: oneDecimal(average(bands('reading'))),
      writing: oneDecimal(average(bands('writing'))),
      listening: oneDecimal(average(bands('listening'))),
    },
    // oldest first
    progress: tests.map((test, index) => ({
      attemptNumber: index + 1,
      bandScore: bandOf(test, 'overall'),
      date: test.createdAt,
      timeTaken: test.timeTaken && test.timeTaken.formatted ? test.timeTaken.formatted : 'N/A',
      reading: bandOf(test, 'reading'),
      writing: bandOf(test, 'writing'),
      listening: bandOf(test, 'listening'),
    })),
    lastTestDate: lastTest.createdAt,
    lastTestScore: bandOf(lastTest, 'overall'),
    isMaxAttemptsReached: false,
  };
};

/**
 * Send a student their results over WhatsApp.
 *
 * NOT SET UP. Nothing here has ever sent a message: the old body wrote the
 * text to the server log and marked the attempt "Sent". It could not be
 * reached, because it first refused every attempt for not having the status
 * "Completed" (a value that field never holds). With that check put right it
 * would have started marking attempts as sent when nothing was, so it now says
 * plainly that sending is not connected, and changes nothing.
 *
 * To build it: send through the WhatsApp service this API already has, and
 * only then set whatsappStatus / whatsappSentAt.
 *
 * @param {ObjectId} testId
 * @returns {Promise<IELTSTest>}
 */
const sendWhatsAppResults = async (testId) => {
  const ieltsTest = await getIELTSTestById(testId);
  if (!ieltsTest) {
    throw new ApiError(httpStatus.NOT_FOUND, 'IELTS test not found');
  }

  if (ieltsTest.testStatus !== 'Completed') {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Cannot send results for incomplete test');
  }

  throw new ApiError(httpStatus.NOT_IMPLEMENTED, 'Sending IELTS results over WhatsApp is not set up');
};

/**
 * Search IELTS tests
 * @param {string} text - Search text
 * @param {Object} options - Query options
 * @returns {Promise<QueryResult>}
 */
const searchIELTSTests = async (text, options) => {
  // typed text is matched literally — "+965…" or "(" used to throw and fail the search
  const literal = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // eslint-disable-next-line security/detect-non-literal-regexp
  const regex = new RegExp(literal(text), 'i');
  // A phone is stored without "+" or spaces (the model strips them on save), so
  // "+965 5500 1122" is looked for as it is stored.
  // eslint-disable-next-line security/detect-non-literal-regexp
  const phoneRegex = new RegExp(literal(String(text).replace(/[+\s]/g, '')) || literal(text), 'i');
  return IeltsTest.paginate(
    {
      $or: [
        { name: regex },
        { phone: phoneRegex },
        { email: regex },
        { destination: regex },
        { nationality: regex },
        { 'scores.overall.level': regex },
      ],
    },
    options
  );
};

/**
 * Count IELTS tests with filters
 * @param {Object} filter - Filter criteria
 * @returns {Promise<number>}
 */
const countIELTSTests = async (filter) => {
  return IeltsTest.countDocuments(filter);
};

/**
 * Get overall test statistics
 * @returns {Promise<Object>}
 */
const getTestStatistics = async (filters = {}) => {
  const matchQuery = {};

  // Apply filters
  if (filters.startDate && filters.endDate) {
    const startDate = DateTime.fromISO(new Date(filters.startDate).toISOString(), {
      zone: 'Asia/Riyadh',
    }).startOf('day');
    const endDate = DateTime.fromISO(new Date(filters.endDate).toISOString(), {
      zone: 'Asia/Riyadh',
    }).endOf('day');

    const sd = convertASTToUTC(startDate, true).toString();
    const ed = convertASTToUTC(endDate, true).toString();

    matchQuery.createdAt = {
      $gte: sd,
      $lte: ed,
    };
  }

  if (filters.status) {
    matchQuery.status = filters.status;
  }

  if (filters.testType) {
    matchQuery.testType = filters.testType;
  }

  const [
    totalTests,
    completedTests,
    maxAttemptsReached,
    inProgressTests,
    averageScore,
    scoreDistribution,
    attemptsDistribution,
    topCountries,
    topScores,
  ] = await Promise.all([
    IeltsTest.countDocuments(matchQuery),
    IeltsTest.countDocuments({ ...matchQuery, testStatus: 'Completed' }),
    IeltsTest.countDocuments({ ...matchQuery, testStatus: 'Max Attempts Reached' }),
    IeltsTest.countDocuments({ ...matchQuery, testStatus: 'In Progress' }),
    IeltsTest.aggregate([
      { $match: { ...matchQuery, testStatus: 'Completed' } },
      { $group: { _id: null, avgScore: { $avg: '$scores.overall.bandScore' } } },
    ]),
    IeltsTest.aggregate([
      { $match: { ...matchQuery, testStatus: 'Completed' } },
      {
        $bucket: {
          groupBy: '$scores.overall.bandScore',
          boundaries: [0, 4, 5, 6, 7, 8, 9, 10],
          default: 'Other',
          output: {
            count: { $sum: 1 },
            average: { $avg: '$scores.overall.bandScore' },
          },
        },
      },
    ]),
    IeltsTest.aggregate([
      { $match: { ...matchQuery, testStatus: 'Completed' } },
      {
        $group: {
          _id: '$attemptNumber',
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    IeltsTest.aggregate([
      { $match: { ...matchQuery, testStatus: 'Completed', nationality: { $exists: true, $ne: null } } },
      {
        $group: {
          _id: '$nationality',
          country: { $first: '$nationality' },
          count: { $sum: 1 },
          avgScore: { $avg: '$scores.overall.bandScore' },
        },
      },
      { $sort: { count: -1 } },
      { $limit: 5 },
    ]),
    IeltsTest.find({ ...matchQuery, testStatus: 'Completed' })
      .sort({ 'scores.overall.bandScore': -1 })
      .limit(10)
      .select('name phone scores.overall.bandScore scores.overall.level attemptNumber createdAt'),
  ]);

  // Calculate daily trend for last 30 days
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  const dailyTrend = await IeltsTest.aggregate([
    {
      $match: {
        ...matchQuery,
        testStatus: 'Completed',
        createdAt: { $gte: thirtyDaysAgo },
      },
    },
    {
      $group: {
        _id: {
          $dateToString: { format: '%Y-%m-%d', date: '$createdAt' },
        },
        count: { $sum: 1 },
        avgScore: { $avg: '$scores.overall.bandScore' },
      },
    },
    { $sort: { _id: 1 } },
  ]);

  return {
    totalTests,
    completedTests,
    maxAttemptsReached,
    inProgressTests,
    expiredTests: totalTests - completedTests - inProgressTests - maxAttemptsReached,
    averageScore: averageScore[0]?.avgScore ? Math.round(averageScore[0].avgScore * 10) / 10 : 0,
    scoreDistribution,
    attemptsDistribution,
    topCountries,
    topScores,
    dailyTrend,
  };
};

/**
 * Get dashboard data for IELTS tests
 * @param {Object} query
 * @returns {Promise<Object>}
 */
const getIELTSDashboardData = async (query = {}) => {
  const { startDate, endDate } = query;
  // The four counts were given `startDate` / `endDate` as if they were fields
  // of an attempt. They are not, so Mongoose dropped them and every count was
  // of all time, whatever range was asked for.
  const inRange = startDate && endDate ? { createdAt: { $gte: new Date(startDate), $lte: new Date(endDate) } } : {};
  const firstAttempts = await countIELTSTests({ ...inRange, testStatus: 'Completed', attemptNumber: 1 });

  const [
    totalTests,
    completedTests,
    inProgressTests,
    maxAttemptsReached,
    averageScore,
    topCountries,
    dailyTrend,
    scoreDistribution,
    whatsAppStats,
  ] = await Promise.all([
    countIELTSTests(inRange),
    countIELTSTests({ ...inRange, testStatus: 'Completed' }),
    countIELTSTests({ ...inRange, testStatus: 'In Progress' }),
    countIELTSTests({ ...inRange, testStatus: 'Max Attempts Reached' }),
    getTestStatistics({ startDate, endDate }),
    IeltsTest.aggregate([
      {
        $match: {
          testStatus: 'Completed',
          ...(startDate && endDate
            ? {
                createdAt: {
                  $gte: new Date(startDate),
                  $lte: new Date(endDate),
                },
              }
            : {}),
        },
      },
      {
        $group: {
          _id: '$nationality',
          count: { $sum: 1 },
          avgScore: { $avg: '$scores.overall.bandScore' },
        },
      },
      { $sort: { count: -1 } },
      { $limit: 5 },
    ]),
    IeltsTest.aggregate([
      {
        $match: {
          testStatus: 'Completed',
          createdAt: {
            $gte: new Date(new Date().setDate(new Date().getDate() - 30)),
            $lte: new Date(),
          },
        },
      },
      {
        $group: {
          _id: {
            $dateToString: { format: '%Y-%m-%d', date: '$createdAt' },
          },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    IeltsTest.aggregate([
      {
        $match: {
          testStatus: 'Completed',
          ...(startDate && endDate
            ? {
                createdAt: {
                  $gte: new Date(startDate),
                  $lte: new Date(endDate),
                },
              }
            : {}),
        },
      },
      {
        $bucket: {
          groupBy: '$scores.overall.bandScore',
          boundaries: [0, 5, 6, 7, 8, 9, 10],
          default: 'Other',
          output: {
            count: { $sum: 1 },
            min: { $min: '$scores.overall.bandScore' },
            max: { $max: '$scores.overall.bandScore' },
            avg: { $avg: '$scores.overall.bandScore' },
          },
        },
      },
    ]),
    IeltsTest.aggregate([
      {
        $match: {
          ...(startDate && endDate
            ? {
                createdAt: {
                  $gte: new Date(startDate),
                  $lte: new Date(endDate),
                },
              }
            : {}),
        },
      },
      {
        $group: {
          _id: '$whatsappStatus',
          count: { $sum: 1 },
        },
      },
    ]),
  ]);

  return {
    overview: {
      totalTests,
      completedTests,
      inProgressTests,
      maxAttemptsReached,
      completionRate: totalTests > 0 ? Math.round((completedTests / totalTests) * 100) : 0,
    },
    scores: {
      averageScore: averageScore.averageScore || 0,
      scoreDistribution: scoreDistribution || [],
    },
    whatsAppStats: {
      sent: whatsAppStats.find((s) => s._id === 'Sent')?.count || 0,
      notSent: whatsAppStats.find((s) => s._id === 'Not Sent')?.count || 0,
      failed: whatsAppStats.find((s) => s._id === 'Failed')?.count || 0,
      total: totalTests,
    },
    topCountries: topCountries || [],
    dailyTrend: dailyTrend || [],
    attempts: {
      // of the finished attempts, the share that were somebody's first
      // (this used to repeat the completion rate above)
      firstAttempt: completedTests > 0 ? Math.round((firstAttempts / completedTests) * 100) : 0,
      averageAttempts: averageScore.attemptsDistribution || [],
    },
  };
};

module.exports = {
  timeTakenToStore,
  checkUserEligibility,
  createIELTSTest,
  queryIELTSTests,
  getIELTSTestById,
  getIELTSTestByPhone,
  updateIELTSTestById,
  deleteIELTSTestById,
  getUserTestHistory,
  getUserTestStats,
  sendWhatsAppResults,
  searchIELTSTests,
  countIELTSTests,
  getTestStatistics,
  getIELTSDashboardData,
};
