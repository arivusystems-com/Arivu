'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { createResultsAccumulator, pushError } = require('../importRowProcessors');
const { reconcileImportResults } = require('../importHistoryRepository');

describe('import error buffering', () => {
  it('buffers every error while capping document preview', () => {
    const results = createResultsAccumulator(10);
    for (let i = 1; i <= 505; i += 1) {
      pushError(results, i, `err-${i}`);
    }
    assert.equal(results.errorBuffer.length, 505);
    assert.equal(results.errors.length, 500);
    assert.equal(results.errors[0].row, 1);
    assert.equal(results.errors[499].row, 500);
  });

  it('reconcile pushes unaccounted failures into the buffer', () => {
    const results = createResultsAccumulator(100);
    results.created = 40;
    results.failed = 10;
    reconcileImportResults(results);
    assert.equal(results.failed, 60);
    assert.equal(results.errorBuffer.length, 1);
    assert.equal(results.errors.length, 1);
    assert.match(results.errors[0].error, /50 row\(s\) were not processed/);
  });
});
