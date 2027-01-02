'use strict';

/**
 * The Jest-style functions some test files use, on top of node:test (Jest is not installed).
 * Only what those files need: add a matcher here when a new one is required.
 */
const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { isDeepStrictEqual } = require('node:util');

const ASYMMETRIC = Symbol('asymmetric');
const mocks = new Set();

/** Recursive equality that ignores undefined properties and honours expect.objectContaining. */
function equals(actual, expected) {
  if (expected?.[ASYMMETRIC]) return expected[ASYMMETRIC](actual);
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length &&
      expected.every((value, i) => equals(actual[i], value));
  }
  if (expected && Object.getPrototypeOf(expected) === Object.prototype) {
    if (!actual || typeof actual !== 'object') return false;
    const keys = new Set([...Object.keys(actual), ...Object.keys(expected)]);
    return [...keys].every((key) => equals(actual[key], expected[key]));
  }
  return isDeepStrictEqual(actual, expected);
}

const show = (value) => {
  try { return JSON.stringify(value); } catch { return String(value); }
};

function matchers(actual, negated) {
  const check = (pass, verb, expected) => assert.ok(
    pass !== negated,
    `expected ${show(actual)} ${negated ? 'not ' : ''}${verb}${expected === undefined ? '' : ` ${show(expected)}`}`
  );
  return {
    toBe: (expected) => check(Object.is(actual, expected), 'to be', expected),
    toEqual: (expected) => check(equals(actual, expected), 'to equal', expected),
    toBeDefined: () => check(actual !== undefined, 'to be defined'),
    toBeNull: () => check(actual === null, 'to be null'),
    toBeTruthy: () => check(Boolean(actual), 'to be truthy'),
    toBeGreaterThan: (n) => check(actual > n, 'to be greater than', n),
    toBeGreaterThanOrEqual: (n) => check(actual >= n, 'to be at least', n),
    toContain: (item) => check(actual.includes(item), 'to contain', item),
    toHaveLength: (length) => check(actual?.length === length, 'to have length', length),
    toMatch: (pattern) => check(
      pattern instanceof RegExp ? pattern.test(actual) : String(actual).includes(pattern),
      'to match', String(pattern)
    ),
    toHaveProperty: (path, ...value) => {
      let target = actual;
      const found = String(path).split('.').every((part) => {
        if (target == null || !(part in Object(target))) return false;
        target = target[part];
        return true;
      });
      check(found && (value.length === 0 || equals(target, value[0])), 'to have property', path);
    },
    toThrow: (pattern) => {
      let error;
      try { actual(); } catch (err) { error = err; }
      const matches = error !== undefined &&
        (pattern === undefined || (pattern instanceof RegExp ? pattern.test(error.message) : error.message.includes(pattern)));
      check(matches, 'to throw');
    },
    toHaveBeenCalledWith: (...args) =>
      check(actual.mock.calls.some((call) => equals(call, args)), 'to have been called with', args),
  };
}

const expect = (actual) => ({ ...matchers(actual, false), not: matchers(actual, true) });
expect.objectContaining = (shape) => ({
  [ASYMMETRIC]: (actual) => Boolean(actual) && Object.entries(shape).every(([k, v]) => equals(actual[k], v)),
});

function fn(implementation) {
  let impl = implementation;
  const once = [];
  const mock = function mocked(...args) {
    mock.mock.calls.push(args);
    const current = once.length ? once.shift() : impl;
    return current ? current.apply(this, args) : undefined;
  };
  mock.mock = { calls: [] };
  mock.mockImplementation = (next) => { impl = next; return mock; };
  mock.mockReturnValue = (value) => mock.mockImplementation(() => value);
  mock.mockResolvedValue = (value) => mock.mockImplementation(() => Promise.resolve(value));
  mock.mockReturnValueOnce = (value) => { once.push(() => value); return mock; };
  mock.mockRejectedValue = (error) => mock.mockImplementation(() => Promise.reject(error));
  mocks.add(mock);
  return mock;
}

const jest = {
  fn,
  clearAllMocks: () => mocks.forEach((mock) => { mock.mock.calls = []; }),
};

/**
 * Stand-in for jest.mock. Call before requiring the module under test.
 * @param {string} filename — require.resolve() of the module to replace
 */
function mockModule(filename, exports) {
  const stub = new Module(filename);
  stub.filename = filename;
  stub.loaded = true;
  stub.exports = exports;
  require.cache[filename] = stub;
}

module.exports = {
  describe: nodeTest.describe,
  test: nodeTest.test,
  it: nodeTest.it,
  beforeEach: nodeTest.beforeEach,
  afterEach: nodeTest.afterEach,
  beforeAll: nodeTest.before,
  afterAll: nodeTest.after,
  expect,
  jest,
  mockModule,
};
