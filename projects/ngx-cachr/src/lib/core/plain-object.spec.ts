import { isPlainObject } from './plain-object';

class Money {
  amount = 5;
}

describe('isPlainObject', () => {
  it.each<[string, unknown]>([
    ['an empty literal', {}],
    ['a literal with properties', { a: 1, nested: { b: 2 } }],
    ['an object without a prototype', Object.create(null) as object],
    ['an object from JSON', JSON.parse('{"a":1}')],
    ['an object made with new Object()', new Object()],
  ])('accepts %s', (_, value) => {
    expect(isPlainObject(value)).toBe(true);
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['undefined', undefined],
    ['a string', 'text'],
    ['a number', 1],
    ['a boolean', true],
    ['a symbol', Symbol('s')],
    ['a bigint', 1n],
    ['a function', () => 1],
    ['an array', []],
    ['a date', new Date(0)],
    ['a map', new Map()],
    ['a set', new Set()],
    ['a regular expression', /x/],
    ['an error', new Error('x')],
    ['a promise', Promise.resolve()],
    ['a class instance', new Money()],
    ['an object with a prototype of its own', Object.create({ inherited: true }) as object],
    ['a typed array', new Uint8Array(1)],
  ])('rejects %s', (_, value) => {
    expect(isPlainObject(value)).toBe(false);
  });

  it('is not fooled by a constructor property', () => {
    expect(isPlainObject({ constructor: Money })).toBe(true);
  });
});
