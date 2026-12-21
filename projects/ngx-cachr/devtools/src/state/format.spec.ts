import { formatAge, formatDuration, keyParts, matchesSearch } from './format';

describe('format', () => {
  it.each([
    [0, '0ms'],
    [412.4, '412ms'],
    [1500, '1.5s'],
    [9999, '9.9s'],
    [59_999, '59s'],
    [60_000, '1m'],
    [3_600_000, '1h'],
    [172_800_000, '2d'],
    [Infinity, 'forever'],
  ])('formats %d ms', (ms, expected) => {
    expect(formatDuration(ms)).toBe(expected);
  });

  it('formats ages in whole seconds', () => {
    expect([0, 999, 1500, 90_000].map((age) => formatAge(0, age))).toEqual([
      'now',
      'now',
      '1s ago',
      '1m ago',
    ]);
  });

  it('splits keys', () => {
    expect(keyParts('user')).toEqual(['user']);
    expect(keyParts(['user', '', 1, { a: 'b' }, null, undefined])).toEqual([
      'user',
      '""',
      '1',
      '{"a":"b"}',
      'null',
      'undefined',
    ]);
  });

  it('searches for all words in any order', () => {
    expect(matchesSearch('["products","page",1]', 'PAGE prod')).toBe(true);
    expect(matchesSearch('["products","page",1]', 'page user')).toBe(false);
    expect(matchesSearch('anything', ' ')).toBe(true);
  });
});

describe('formatDuration', () => {
  it.each([
    [999, '999ms'],
    [1000, '1s'],
    [1099, '1s'],
    [1100, '1.1s'],
    [9999, '9.9s'],
    [10_000, '10s'],
    [59_999, '59s'],
    [60_000, '1m'],
    [3_599_999, '59m'],
    [3_600_000, '1h'],
    [86_399_999, '23h'],
    [86_400_000, '1d'],
    [365 * 86_400_000, '365d'],
  ])('switches units at %d ms', (ms, expected) => {
    expect(formatDuration(ms)).toBe(expected);
  });

  it('rounds fractions of a millisecond', () => {
    expect(formatDuration(0.4)).toBe('0ms');
    expect(formatDuration(12.5)).toBe('13ms');
    expect(formatDuration(999.4)).toBe('999ms');
  });

  it('never rounds seconds, minutes, hours or days up', () => {
    expect(formatDuration(1999.9)).toBe('1.9s');
    expect(formatDuration(119_999)).toBe('1m');
    expect(formatDuration(7_199_999)).toBe('1h');
    expect(formatDuration(172_799_999)).toBe('1d');
  });

  it('does not show a thousand milliseconds', () => {
    expect(formatDuration(999.5)).toBe('1s');
  });

  it.each([
    [998.5, '999ms'],
    [999.4, '999ms'],
    [999.49, '999ms'],
    [999.5, '1s'],
    [999.99, '1s'],
    [1000, '1s'],
    [1099.9, '1s'],
    [1100, '1.1s'],
  ])('goes from milliseconds to seconds without a gap: %d is %s', (ms, text) => {
    expect(formatDuration(ms)).toBe(text);
  });
});

describe('formatAge', () => {
  it.each([
    [0, 'now'],
    [999, 'now'],
    [1000, '1s ago'],
    [1999, '1s ago'],
    [9999, '9s ago'],
    [59_999, '59s ago'],
    [60_000, '1m ago'],
    [3_600_000, '1h ago'],
    [86_400_000, '1d ago'],
  ])('describes an age of %d ms', (age, expected) => {
    expect(formatAge(5000, 5000 + age)).toBe(expected);
  });

  it('calls a time in the future now', () => {
    expect(formatAge(10_000, 0)).toBe('now');
  });
});

describe('keyParts', () => {
  it.each([
    ['user', ['user']],
    [7, ['7']],
    [0, ['0']],
    ['', ['""']],
    [[], []],
  ])('shows %j', (key, expected) => {
    expect(keyParts(key)).toEqual(expected);
  });

  it('writes parts that are not text as JSON', () => {
    expect(keyParts(['list', true, false, 0, ['a', 1], { sort: { by: 'name' } }])).toEqual([
      'list',
      'true',
      'false',
      '0',
      '["a",1]',
      '{"sort":{"by":"name"}}',
    ]);
    expect(keyParts(['at', new Date(0)])).toEqual(['at', '"1970-01-01T00:00:00.000Z"']);
  });

  it('leaves text as it is, also if it looks like something else', () => {
    expect(keyParts(['1', 'null', 'a / b', ' '])).toEqual(['1', 'null', 'a / b', ' ']);
  });
});

describe('matchesSearch', () => {
  it('matches everything while there is nothing to search for', () => {
    expect(matchesSearch('anything', '')).toBe(true);
    expect(matchesSearch('', '')).toBe(true);
    expect(matchesSearch('', '   ')).toBe(true);
  });

  it('ignores case and the space around words', () => {
    expect(matchesSearch('["User",1]', '  user  ')).toBe(true);
    expect(matchesSearch('["user",1]', 'USER\t1')).toBe(true);
  });

  it('finds parts of words, and a word that is repeated', () => {
    expect(matchesSearch('["products"]', 'duct')).toBe(true);
    expect(matchesSearch('["products"]', 'pro pro')).toBe(true);
  });

  it('wants every word', () => {
    expect(matchesSearch('["products","page"]', 'products page 2')).toBe(false);
    expect(matchesSearch('', 'a')).toBe(false);
  });

  it('takes words literally', () => {
    expect(matchesSearch('["a.b"]', 'a.b')).toBe(true);
    expect(matchesSearch('["axb"]', 'a.b')).toBe(false);
    expect(matchesSearch('["list",{"page":1}]', '"page":1')).toBe(true);
  });
});
