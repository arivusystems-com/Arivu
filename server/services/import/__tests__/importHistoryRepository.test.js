'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  outcomeSum,
  reconcileImportResults,
  resolveImportStatus,
} = require('../importHistoryRepository');

describe('importHistoryRepository outcome reconciliation', () => {
  it('outcomeSum adds all outcome buckets', () => {
    assert.equal(outcomeSum({
      created: 3774,
      updated: 0,
      skipped: 0,
      failed: 18226,
    }), 22000);
  });

  it('reconcileImportResults attributes unaccounted rows to failed', () => {
    const results = {
      total: 25000,
      created: 3774,
      updated: 0,
      skipped: 0,
      failed: 18226,
      errors: [],
    };

    const processed = reconcileImportResults(results);

    assert.equal(processed, 25000);
    assert.equal(results.failed, 21226);
    assert.equal(outcomeSum(results), results.total);
    assert.equal(results.errors.length, 1);
    assert.match(results.errors[0].error, /3000 row\(s\) were not processed/);
    assert.equal(resolveImportStatus(results), 'partial');
  });

  it('reconcileImportResults is a no-op when already balanced', () => {
    const results = {
      total: 10,
      created: 4,
      updated: 1,
      skipped: 2,
      failed: 3,
      errors: [],
    };

    assert.equal(reconcileImportResults(results), 10);
    assert.equal(results.failed, 3);
    assert.equal(results.errors.length, 0);
  });
});
