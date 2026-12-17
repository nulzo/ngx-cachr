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
