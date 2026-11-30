const mongoose = require('mongoose');
const { toJSON, paginate } = require('./plugins');

const aptitudeTestSchema = new mongoose.Schema(
  {
    studentId: {
      // optional link to the UlearnStudent who took this attempt (additive:
      // anonymous submissions leave it null). Indexed for history/progress.
      type: mongoose.SchemaTypes.ObjectId,
      ref: 'UlearnStudent',
      default: null,
      index: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    number: {
      type: String,
      required: true,
      trim: true,
    },
    dob: {
      type: Date,
      required: true,
    },
    score: {
      type: Number,
      required: true,
      min: 0,
      max: 100,
    },
    testType: {
      type: String,
      required: true,
    },
    language: {
      type: String,
      required: true,
    },
    destination: {
      type: String,
      required: true,
    },
    degree: {
      type: String,
      required: true,
    },
    nationality: {
      type: Object,
      required: true,
    },
    timeTaken: {
      // In SECONDS. This said "in minutes", and two screens believed it; the
      // quiz has sent seconds since it was written.
      type: Number,
      required: true,
      min: 0,
    },
    // Who worked the score out. 'server': the server gave the questions out
    // without answers and marked what came back (testPaper.service). 'client':
    // an older copy of the website marked it in the browser and sent the score.
    markedBy: {
      type: String,
      enum: ['server', 'client'],
    },
    // Server-marked attempts only: how many were right, of how many, and the
    // option chosen for each question ({ questionId: option key }).
    correct: { type: Number, min: 0 },
    total: { type: Number, min: 0 },
    answers: { type: Object },
    // The paper this attempt answers. One attempt per paper: a paper handed in
    // twice is refused, or the key could be found by trying.
    paperId: { type: String },
    status: {
      type: String,
      enum: ['New', 'Sent Whatsapp'],
      default: 'New',
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
    updatedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  }
);

// Add plugins
aptitudeTestSchema.index({ paperId: 1 }, { unique: true, partialFilterExpression: { paperId: { $type: 'string' } } });

aptitudeTestSchema.plugin(toJSON);
aptitudeTestSchema.plugin(paginate);

const AptitudeTest = mongoose.model('AptitudeTest', aptitudeTestSchema);

module.exports = AptitudeTest;
