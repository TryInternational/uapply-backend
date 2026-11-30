/**
 * Can the website draw this maths question?
 *
 * Bank questions are written in LaTeX, and a few were saved with damaged
 * escaping. The website repairs what it can and used to throw the rest away
 * after it had fetched the whole bank (ulearn-abroad QuizStep.js, the same
 * rules as here). Now that the server chooses the questions of a paper, it has
 * to leave those out itself, or a student would be given a question that
 * cannot be shown and be marked wrong on it.
 */

const hasDelimiters = (text = '') => /\\\(|\\\)|\\\[|\\\]|\$(?:[^$]+)\$/.test(text);

/** Repair the escaping damage the bank is known to carry. */
const normalizeLatex = (raw) => {
  if (!raw || typeof raw !== 'string') return raw || '';
  let s = raw;
  // doubled (and tripled) backslashes
  for (let i = 0; i < 3 && /\\\\/.test(s); i += 1) s = s.replace(/\\\\/g, '\\');
  // a command followed by an escaped brace: the braces were argument delimiters
  if (/\\(?:frac|sqrt|text|mathbb|binom|overline|underline)\s*\\\{/.test(s)) s = s.replace(/\\([{}])/g, '$1');
  // $$…$$ wrapped around prose that itself contains \( … \)
  const wrapped = s.match(/^\s*\$\$([\s\S]*)\$\$\s*$/);
  if (wrapped && /\\\(/.test(wrapped[1])) s = wrapped[1].trim();
  return s;
};

/** The text as the website will hand it to its maths renderer. */
const asDrawn = (text) => {
  if (!text || typeof text !== 'string') return '';
  const s = normalizeLatex(text);
  const hasMath = /\\[a-zA-Z]+|\^|_|\\frac|\\sqrt|\\mathbb|=|\\circ|[∞∪∩∅±≤≥≠≈∈∉⊂⊃√π∫∑∏→×÷·]/.test(s);
  if (hasMath && !hasDelimiters(s)) {
    if (s.includes('$') && s.split('$').length % 2 === 0) return s;
    return `\\(${s}\\)`;
  }
  return s;
};

const count = (text, pattern) => (text.match(pattern) || []).length;

const isValidLatexExpression = (text) => {
  if (!text) return true;
  const plain = !/\\[a-zA-Z]+/.test(text) && !/\\\(|\\\)|\\\[|\\\]/.test(text) && !/[∞∪∩∅±≤≥≠≈∈∉⊂⊃√π]/.test(text);
  if (plain) return true;
  if (count(text, /\{/g) !== count(text, /\}/g)) return false;
  if (count(text, /\\\(/g) !== count(text, /\\\)/g)) return false;
  if (text.includes('\\frac') && count(text, /\\frac\{[^}]*\}\{[^}]*\}/g) !== count(text, /\\frac/g)) return false;
  return true;
};

const PLAIN_ENGLISH =
  /\b(the|is|are|was|were|be|been|have|has|had|do|does|did|will|would|could|should|can|may|might|must|shall|to|of|in|for|on|with|at|by|from|up|about|into|through|during|before|after|above|below|between|among|under|over|side|surface|area|volume|none|previous|longer|shorter|cube|square|circle|triangle)\b/i;

/** English prose inside maths delimiters: it would be set as a run of italic letters. */
const isMalformedLatex = (text) => Boolean(text) && /\\\(|\\\)|\\\[|\\\]/.test(text) && PLAIN_ENGLISH.test(text);

const drawable = (text) => {
  const drawn = asDrawn(text);
  return !isMalformedLatex(drawn) && isValidLatexExpression(drawn);
};

/**
 * @param {{question: string, options: Array<{text: string}>}} question
 * @returns {boolean}
 */
const isDrawableMathQuestion = (question) =>
  Boolean(question) &&
  drawable(question.question) &&
  Array.isArray(question.options) &&
  question.options.every((option) => drawable(option && option.text));

module.exports = { normalizeLatex, asDrawn, isDrawableMathQuestion };
