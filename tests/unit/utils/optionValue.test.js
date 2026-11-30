const { optionName, optionPair } = require('../../../src/utils/optionValue');

describe('a choice the website sends as a name or as an option', () => {
  test('its name', () => {
    expect(optionName('UK')).toBe('UK');
    expect(optionName('  UK ')).toBe('UK');
    expect(optionName({ en_name: 'UK', ar_name: 'بريطانيا' })).toBe('UK');
    expect(optionName({ english_name: 'Kuwait', arabic_name: 'الكويت' })).toBe('Kuwait');
    // Only an Arabic name is better than nothing.
    expect(optionName({ ar_name: 'بريطانيا' })).toBe('بريطانيا');
  });

  test('no name when there is none in it', () => {
    [undefined, null, '', '   ', {}, { en_name: '' }, 7, [], true].forEach((value) => {
      expect(optionName(value)).toBeUndefined();
      expect(optionPair(value)).toBeUndefined();
    });
  });

  test('as an option', () => {
    expect(optionPair("Bachelor's")).toEqual({ en_name: "Bachelor's" });
    expect(optionPair({ en_name: "Bachelor's", ar_name: 'البكلوريوس' })).toEqual({
      en_name: "Bachelor's",
      ar_name: 'البكلوريوس',
    });
    // Anything else that came with it is not kept.
    expect(optionPair({ en_name: 'PhD', ar_name: '', extra: 1 })).toEqual({ en_name: 'PhD' });
  });
});
