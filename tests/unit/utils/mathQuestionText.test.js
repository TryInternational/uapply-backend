const { isDrawableMathQuestion, normalizeLatex } = require('../../../src/utils/mathQuestionText');

/**
 * Which maths questions the website can draw. The server now chooses the
 * questions of a paper, so it must leave out the ones the website would have
 * thrown away, or a student is given a question that cannot be shown.
 */
describe('maths questions the website can draw', () => {
  const question = (text, options) => ({ question: text, options: options.map((o) => ({ text: o })) });

  test('ordinary bank questions', () => {
    expect(
      isDrawableMathQuestion(
        question('The solution set of $\\frac{(x - 1)(x - 2)}{x} > 0$ is:', [
          '$\\\\mathbb{R} \\\\setminus \\\\{0\\\\}$',
          '$(-\\infty, 0) \\cup (1, 2)$',
          '$(0, 1) \\cup (2, \\infty)$',
          'None of the previous',
        ])
      )
    ).toBe(true);
    expect(
      isDrawableMathQuestion(
        question('25 rabbits in a farm consume 90 kg of food every two days.', ['119 kg', '112 kg', '140 kg', '126 kg'])
      )
    ).toBe(true);
    expect(
      isDrawableMathQuestion(
        question('If $x < 0$, then $\\sqrt[3]{27x^3} + \\sqrt{9x^2} =$', ['$6x$', 'zero', '$-6x$', 'None'])
      )
    ).toBe(true);
  });

  test('the two the bank held back were sound all along', () => {
    // Both of these were called undrawable, and the bank's usable maths
    // questions were 25 of 27 because of it. Neither is broken: the first
    // puts its wording around its maths, which is correct, and the second's
    // fraction simply has braces inside its arguments.
    expect(
      isDrawableMathQuestion(
        question('$$The domain of \\( f(x) = \\\\frac{\\\\sqrt{1-x^2}}{\\\\sqrt{1-x}} \\) is:$$', [
          '[-1, 1)',
          '(-1, 1)',
          '[-1, ∞)',
          'R',
        ])
      )
    ).toBe(true);
    expect(
      isDrawableMathQuestion(
        question('$\\frac{(x^{-1} y^2 z^{-3})^4}{(x^4 y^{-5} z^6)^3} =$', [
          '$\\frac{y^{23}}{x^{16} z^{30}}$',
          '$1$',
          '$2$',
          '$3$',
        ])
      )
    ).toBe(true);
  });

  test('an option that cannot be drawn rules the question out', () => {
    expect(isDrawableMathQuestion(question('What is 2 + 2?', ['4', '\\frac{1}{2', '5', '6']))).toBe(false);
  });

  test('doubled backslashes are repaired before the check', () => {
    expect(normalizeLatex('\\\\frac{1}{2}')).toBe('\\frac{1}{2}');
    expect(isDrawableMathQuestion(question('\\\\frac{1}{2} + \\\\frac{1}{2} =', ['1', '2', '3', '4']))).toBe(true);
    // Prose with bare maths and no delimiters would be set whole as maths.
    expect(isDrawableMathQuestion(question('What is \\\\frac{1}{2} + \\\\frac{1}{2}?', ['1', '2', '3', '4']))).toBe(false);
  });

  test('something that is not a question', () => {
    expect(isDrawableMathQuestion(null)).toBe(false);
    expect(isDrawableMathQuestion({ question: 'x' })).toBe(false);
  });
});

describe('questions the checker used to throw away', () => {
  const q = (question, ...options) => ({ question, options: options.map((text) => ({ text })) });

  test('wording around the maths is how a question should be written', () => {
    // Rejected before for the words "The", "of" and "is", although every one
    // of them sits OUTSIDE the \( … \) — exactly where prose belongs.
    expect(
      isDrawableMathQuestion(q('The domain of \\( f(x) = \\frac{\\sqrt{1-x^2}}{\\sqrt{1-x}} \\) is:', '[-1, 1)', '(-1, 1)'))
    ).toBe(true);
  });

  test('prose INSIDE the delimiters is still refused', () => {
    expect(isDrawableMathQuestion(q('\\(The area of the square is\\)', '4'))).toBe(false);
    expect(isDrawableMathQuestion(q('Area?', '\\(the volume of the cube\\)'))).toBe(false);
  });

  test('a fraction whose arguments hold braces of their own is sound', () => {
    // \frac{(x^{-1}y^2z^{-3})^4}{(x^4y^{-5}z^6)^3}: the old check wanted
    // \frac{…}{…} with no inner brace, so this looked broken.
    expect(
      isDrawableMathQuestion(q('$\\frac{(x^{-1} y^2 z^{-3})^4}{(x^4 y^{-5} z^6)^3} =$', '$\\frac{y^{23}}{x^{16} z^{30}}$'))
    ).toBe(true);
    expect(isDrawableMathQuestion(q('\\( \\frac{a}{b} \\)', '1'))).toBe(true);
  });

  test('a fraction that really is missing an argument is still refused', () => {
    expect(isDrawableMathQuestion(q('\\( \\frac{a} \\)', '1'))).toBe(false);
    expect(isDrawableMathQuestion(q('\\( \\frac{a}{b \\)', '1'))).toBe(false);
  });
});
