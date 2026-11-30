const rateLimit = require('express-rate-limit');
const config = require('../config/config');

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  skipSuccessfulRequests: true,
});

/**
 * The public access-request form.
 *
 * Note this does NOT skip successful requests, unlike authLimiter: on a sign-up
 * endpoint the successful calls are exactly the abuse you are trying to stop.
 * Five an hour is generous for a human filling in one form and useless to a
 * script filling the reviewer queue with noise.
 */
/**
 * A plain per-IP volume ceiling, in front of the two keyed limiters below.
 *
 * Needed precisely BECAUSE those two put the email in the key: without this a
 * caller varying the address each time passes both indefinitely, filling the
 * reviewer queue, mailing arbitrary recipients, and growing the limiter's
 * in-memory store two keys at a time.
 */
const accessRequestIpLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  message: { code: 429, message: 'Too many access requests from this network. Please try again later.' },
});

const accessRequestLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  // Keyed on network AND target address. Keying on IP alone lets one caller
  // spend the whole budget mailing a single address they do not own; keying on
  // email alone lets a botnet walk around it. Requires app.set('trust proxy')
  // -- without it req.ip is the App Engine front end and every caller shares
  // one bucket.
  keyGenerator: (req) => `${req.ip}|${String((req.body && req.body.email) || '').toLowerCase()}`,
  message: { code: 429, message: 'Too many access requests from this network. Please try again later.' },
});

/**
 * A second, address-only ceiling. Stops the same inbox being mailed from many
 * networks, which the combined key above deliberately does not cover.
 */
const accessRequestEmailLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 3,
  keyGenerator: (req) => String((req.body && req.body.email) || '').toLowerCase(),
  message: { code: 429, message: 'Too many access requests for this email address. Please try again later.' },
});

/**
 * OTP fallback (Twilio Verify). Every successful call here costs money and
 * texts a stranger's phone, so — like the access-request limiters — successes
 * are NOT skipped. Two ceilings: per network, and per destination number
 * across all networks (SMS-pumping fraud rotates IPs, not numbers).
 */
const otpFallbackIpLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  message: { code: 429, message: 'Too many verification requests from this network. Please try again later.' },
});

const otpFallbackPhoneLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  keyGenerator: (req) => String((req.body && req.body.phone) || '').replace(/\D/g, ''),
  message: { code: 429, message: 'Too many codes sent to this number. Please wait before trying again.' },
});

/**
 * The IELTS writing scorer (POST /v1/ielts-tests/evaluate-writing).
 *
 * It has to be public: the website calls it for a student who may not be
 * signed in. Every call is sent to a paid AI model, and nothing limited how
 * often it could be called, so anybody could run up the bill, or use it as a
 * free essay marker.
 *
 * Two ceilings, in this order:
 *
 *  1. per network (IP), over 10 minutes. One student needs one call per
 *     attempt. The ceiling is far above that because a classroom or a campus
 *     shares one address, and a whole class may finish in the same minutes.
 *  2. everybody together, over an hour. The first ceiling does nothing against
 *     calls spread over many addresses; this one caps what an hour can cost.
 *     A call the first ceiling refused is not counted here, so one noisy
 *     address cannot use up everybody's hour.
 *
 * A refusal is said in the scorer's own words ({ error: 'rate_limited' } and
 * a Retry-After in seconds), which the website already understands: it leaves
 * the writing unscored, and the rest of the test is scored and saved as usual.
 *
 * Like every limiter here, the counts are kept in this process's memory, so
 * with several instances each has its own. Requires app.set('trust proxy'),
 * or every caller shares one address.
 */
const writingScorerRefusal = (windowMs) => (req, res) => {
  const resetTime = req.rateLimit && req.rateLimit.resetTime;
  const untilReset = resetTime ? new Date(resetTime).getTime() - Date.now() : windowMs;
  res.set('Retry-After', String(Math.max(1, Math.ceil(untilReset / 1000))));
  res.status(429).json({ error: 'rate_limited' });
};

const TEN_MINUTES = 10 * 60 * 1000;
const ONE_HOUR = 60 * 60 * 1000;

/**
 * @param {Object} [limits]
 * @param {number} [limits.perNetwork] - calls allowed from one address per window
 * @param {number} [limits.perNetworkWindowMs]
 * @param {number} [limits.overall] - calls allowed from everybody per window
 * @param {number} [limits.overallWindowMs]
 * @returns {Function[]} the two middlewares, in the order they must run
 */
const makeWritingScorerLimiters = ({
  perNetwork = config.ieltsScoring.maxPerNetwork,
  perNetworkWindowMs = TEN_MINUTES,
  overall = config.ieltsScoring.maxPerHour,
  overallWindowMs = ONE_HOUR,
} = {}) => [
  rateLimit({
    windowMs: perNetworkWindowMs,
    max: perNetwork,
    handler: writingScorerRefusal(perNetworkWindowMs),
  }),
  rateLimit({
    windowMs: overallWindowMs,
    max: overall,
    keyGenerator: () => 'everybody',
    handler: writingScorerRefusal(overallWindowMs),
  }),
];

const writingScorerLimiters = makeWritingScorerLimiters();

/**
 * The same two ceilings for the scorer call the server now makes itself, while
 * it saves a server-marked IELTS attempt.
 *
 * Reaching a ceiling must not lose the student their test, so nothing is
 * refused: the request goes on with `req.writingScorerBusy` set, and the
 * attempt is saved with its writing left unscored (as when the scorer is
 * down). Only attempts that have writing to mark are counted.
 * @param {Function} countsAsScorerCall - (req) => boolean
 */
const makeWritingScorerGate = (countsAsScorerCall, limits = {}) => {
  const {
    perNetwork = config.ieltsScoring.maxPerNetwork,
    perNetworkWindowMs = TEN_MINUTES,
    overall = config.ieltsScoring.maxPerHour,
    overallWindowMs = ONE_HOUR,
  } = limits;
  const skip = (req) => !countsAsScorerCall(req);
  const goOnUnscored = (req, res, next) => {
    req.writingScorerBusy = true;
    next();
  };
  return [
    rateLimit({ windowMs: perNetworkWindowMs, max: perNetwork, skip, handler: goOnUnscored }),
    rateLimit({ windowMs: overallWindowMs, max: overall, skip, keyGenerator: () => 'everybody', handler: goOnUnscored }),
  ];
};

module.exports = {
  makeWritingScorerLimiters,
  writingScorerLimiters,
  makeWritingScorerGate,
  authLimiter,
  otpFallbackIpLimiter,
  otpFallbackPhoneLimiter,
  accessRequestIpLimiter,
  accessRequestLimiter,
  accessRequestEmailLimiter,
};
