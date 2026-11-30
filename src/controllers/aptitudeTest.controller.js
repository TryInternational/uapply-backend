const httpStatus = require('http-status');
const { DateTime } = require('luxon');
const ApiError = require('../utils/ApiError');
const pick = require('../utils/pick');
const { aptitudeTestService, ulearnStudentService, testPaperService } = require('../services');
const catchAsync = require('../utils/catchAsync');
const config = require('../config/config');
const AptitudeTest = require('../models/aptitudeTest.model');

/**
 * POST /v1/aptitude-tests/paper — the questions of one attempt, without their
 * answers, and the token that says which questions they were.
 */
const createPaper = catchAsync(async (req, res) => {
  res.send(await testPaperService.createAptitudePaper(req.body));
});

/**
 * The attempt as it will be stored.
 *
 * With a paper token the server marks the answers itself and nothing the
 * browser says about the score is used. Without one, the request is from a
 * copy of the website that still marks in the browser: its score is stored as
 * sent, and only while such copies are still supported.
 */
const attemptToStore = async (body) => {
  // Never taken from the request: these say what the server did.
  const { paperToken, markedBy, paperId, correct, total, answers, ...sent } = body;
  if (!paperToken) {
    if (!config.tests.oldSiteSupport) {
      throw new ApiError(httpStatus.BAD_REQUEST, 'This page is out of date. Please refresh it and take the test again.');
    }
    return { ...sent, markedBy: 'client' };
  }
  const marked = await testPaperService.markAptitudePaper(paperToken, answers);
  if (await AptitudeTest.exists({ paperId: marked.paperId })) {
    throw new ApiError(httpStatus.CONFLICT, 'This test has already been submitted.');
  }
  return { ...sent, ...marked, markedBy: 'server' };
};

/**
 * Create a new aptitude test result
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next middleware
 */
const createAptitudeTest = async (req, res, next) => {
  try {
    // Link the attempt to the signed-in ulearn student (optional auth middleware);
    // anonymous submissions leave studentId null and work exactly as before.
    if (req.ulearnStudent) {
      req.body.studentId = req.ulearnStudent.id;
    }
    const testResult = await aptitudeTestService.createAptitudeTest(await attemptToStore(req.body));
    if (req.ulearnStudent) {
      // fire-and-forget summary cache update — never blocks or fails the response
      ulearnStudentService.recordAttempt(req.ulearnStudent._id, 'aptitude', testResult);
    }
    res.status(httpStatus.CREATED).json({
      success: true,
      data: testResult,
    });
  } catch (error) {
    // Two copies of one paper arriving together both pass the check above; the
    // index on paperId lets one in.
    if (error && error.code === 11000 && error.keyPattern && error.keyPattern.paperId) {
      next(new ApiError(httpStatus.CONFLICT, 'This test has already been submitted.'));
      return;
    }
    next(error);
  }
};

/**
 * Get all aptitude test results
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next middleware
 */

const getAptitudeTests = async (req, res, next) => {
  try {
    // Extract filters from query
    const filter = pick(req.query, [
      'name',
      'destination',
      'degree',
      'nationality.english_name',
      'status',
      'source',
      'createdAt',
      'testType',
      'score',
    ]);

    // Handle nationality filter
    if (req.query.nationality) {
      filter['nationality.english_name'] = req.query.nationality;
    }

    // Handle destination country filter
    if (req.query.destinationCountry) {
      filter.destination = req.query.destinationCountry;
    }

    // Handle date range filter
    if (req.query.startDate && req.query.endDate) {
      filter.createdAt = {
        $gte: DateTime.fromJSDate(new Date(req.query.startDate), { zone: 'utc' })
          .startOf('day')
          .minus({ hours: 3 })
          .toJSDate(),
        $lte: DateTime.fromJSDate(new Date(req.query.endDate), { zone: 'utc' }).endOf('day').minus({ hours: 3 }).toJSDate(),
      };
    }

    // Handle score range filter
    if (req.query.testScoreMin || req.query.testScoreMax) {
      filter.score = {};

      if (req.query.testScoreMin) {
        filter.score.$gte = parseInt(req.query.testScoreMin);
      }

      if (req.query.testScoreMax) {
        filter.score.$lte = parseInt(req.query.testScoreMax);
      }
    } else if (req.query.score) {
      // For exact score match (if needed)
      filter.score = parseInt(req.query.score);
    }

    // Handle language filter
    if (req.query.language) {
      filter.language = req.query.language;
    }

    // Handle test result filter
    if (req.query.testResult) {
      // If you have a testResult field, add it
      // filter.testResult = req.query.testResult;
    }

    // Extract options including sorting
    const options = pick(req.query, ['sortBy', 'limit', 'page']);

    // Handle sorting - check if sortBy is provided in query params
    if (!options.sortBy && req.query.sortBy) {
      options.sortBy = req.query.sortBy;
    }

    // If no sortBy is specified, set default
    if (!options.sortBy) {
      options.sortBy = '-createdAt'; // Default: newest first
    }

    const result = await aptitudeTestService.getAptitudeTests(filter, options);

    res.send({
      success: true,
      results: result.results,
      page: result.page,
      limit: result.limit,
      totalPages: result.totalPages,
      totalResults: result.totalResults,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Get a single aptitude test result by ID
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next middleware
 */
const getAptitudeTest = async (req, res, next) => {
  try {
    const test = await aptitudeTestService.getAptitudeTestById(req.params.id);
    if (!test) {
      throw new ApiError(httpStatus.NOT_FOUND, 'Aptitude test not found');
    }
    res.json({
      success: true,
      data: test,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Update an aptitude test result by ID
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next middleware
 */
const updateAptitudeTest = async (req, res, next) => {
  try {
    const test = await aptitudeTestService.updateAptitudeTest(req.params.id, req.body);
    if (!test) {
      throw new ApiError(httpStatus.NOT_FOUND, 'Aptitude test not found');
    }
    res.json({
      success: true,
      data: test,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Delete an aptitude test result by ID
 * @param {Object} req - Express request object
 * @param {Object} res - Express response object
 * @param {Function} next - Express next middleware
 */
const deleteAptitudeTest = async (req, res, next) => {
  try {
    const test = await aptitudeTestService.deleteAptitudeTest(req.params.id);
    if (!test) {
      throw new ApiError(httpStatus.NOT_FOUND, 'Aptitude test not found');
    }
    res.status(httpStatus.NO_CONTENT).send();
  } catch (error) {
    next(error);
  }
};
const searchAptitudeTest = catchAsync(async (req, res) => {
  const options = pick(req.query, ['sortBy', 'limit', 'page', 'populate', 'qualified', { searchString: req.params.text }]);
  const results = await aptitudeTestService.searchAptitudeTest(req.params.text, options);
  res.status(200).send(results);
});
module.exports = {
  createPaper,
  createAptitudeTest,
  getAptitudeTests,
  getAptitudeTest,
  updateAptitudeTest,
  deleteAptitudeTest,
  searchAptitudeTest,
};
