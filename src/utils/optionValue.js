/**
 * The website keeps a choice a student made (country to study in, degree,
 * nationality) in two shapes: the plain name ("UK") or the option it was
 * picked from ({ en_name: 'UK', ar_name: 'بريطانيا' }; countries use
 * english_name / arabic_name). Which one arrives depends on which screen the
 * answer was given on. These turn either shape into the one a record stores,
 * so a request is not refused over the shape of a value.
 */

const text = (value) => (typeof value === 'string' ? value.trim() : '');

/**
 * The plain name of a choice.
 * @param {string|Object} value
 * @returns {string|undefined} undefined when there is no name in it
 */
const optionName = (value) => {
  if (value && typeof value === 'object') {
    return text(value.en_name) || text(value.english_name) || text(value.ar_name) || text(value.arabic_name) || undefined;
  }
  return text(value) || undefined;
};

/**
 * A choice as { en_name, ar_name }.
 * @param {string|Object} value
 * @returns {{en_name: string, ar_name?: string}|undefined} undefined when there is no name in it
 */
const optionPair = (value) => {
  const name = optionName(value);
  if (!name) return undefined;
  const arabic = value && typeof value === 'object' ? text(value.ar_name) || text(value.arabic_name) : '';
  return arabic ? { en_name: name, ar_name: arabic } : { en_name: name };
};

module.exports = { optionName, optionPair };
