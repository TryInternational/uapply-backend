/* eslint-disable no-console */
/**
 * Correct the marked answer of aptitude questions that have the wrong one.
 *
 * The aptitude test is marked against the option each bank question has
 * `answer: true` on. Two English grammar questions have it on the wrong option,
 * so a student who answers them correctly loses the mark (5 points of 100):
 *
 *   "I recommend you eat ______ apple pie at this restaurant."   a      → the
 *   "If we ______ to believe the weather report, schools may…"   should → are
 *
 * The list is in scripts/lib/testQuestionKeys.js. A question is found by its
 * wording and changed only when it is exactly as described there; anything
 * else is reported and left alone. Only `options[].answer` (and `updatedAt`)
 * of those questions is written. Results already saved are not re-marked.
 *
 *   node scripts/fix-test-question-keys.js --env=staging                          # list only
 *   node scripts/fix-test-question-keys.js --env=staging --confirm=upply_staging  # apply
 */
const path = require('path');

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v === undefined ? true : v];
  })
);
if (!args.env) {
  console.error('Refusing to guess. Pass --env=staging (or the env file suffix you mean).');
  process.exit(1);
}
process.env.APP_ENV = args.env;
process.env.NODE_ENV = process.env.NODE_ENV || 'development';

// eslint-disable-next-line import/no-dynamic-require, global-require
const config = require(path.join(__dirname, '..', 'src', 'config', 'config'));
const mongoose = require('mongoose');
const { review, apply, tidy } = require('./lib/testQuestionKeys');

const SAY = {
  fix: 'will change',
  'already-right': 'already right',
  unexpected: 'NOT as expected, left alone',
  'not-found': 'not in this bank',
};

(async () => {
  await mongoose.connect(config.mongoose.url, config.mongoose.options);
  const { db } = mongoose.connection;
  const dbName = db.databaseName;
  console.log(`Connected to "${dbName}"`);

  const collection = db.collection('testquestions');
  const rows = await review(collection);
  rows.forEach(({ correction, doc, plan }) => {
    console.log(`\n  ${tidy(correction.question)}`);
    console.log(
      `    ${correction.marked} → ${correction.right}: ${SAY[plan.action]}${plan.reason ? ` (${plan.reason})` : ''}`
    );
    if (doc) console.log(`    id ${doc._id}`);
  });
  const toFix = rows.filter((row) => row.plan.action === 'fix').length;
  console.log(`\n${toFix} question(s) to change.`);

  if (!args.confirm) {
    console.log('List only. Re-run with --confirm=<database name> to apply.');
    await mongoose.disconnect();
    return;
  }
  if (args.confirm !== dbName) {
    console.error(`--confirm=${args.confirm} does not match the connected database "${dbName}". Nothing changed.`);
    await mongoose.disconnect();
    process.exit(1);
  }

  const changed = await apply(collection, rows);
  console.log(`Changed ${changed} question(s) in "${dbName}".`);
  await mongoose.disconnect();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
