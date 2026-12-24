'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('stream');
const objectStorage = require('../../services/objectStorageService');
const fileDownloadController = require('../fileDownloadController');

function createRes() {
  const res = new PassThrough();
  res.headersSent = false;
  res.statusCode = 200;
  res.headers = {};
  res.body = null;
  res.setHeader = (key, value) => {
    res.headers[key] = value;
  };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (payload) => {
    res.body = payload;
    res.headersSent = true;
    return res;
  };
  res.destroy = (error) => {
    res.destroyedWith = error;
  };
  return res;
}

describe('fileDownloadController missing objects', () => {
  const originalGetObjectStream = objectStorage.getObjectStream;

  afterEach(() => {
    objectStorage.getObjectStream = originalGetObjectStream;
  });

  beforeEach(() => {
    objectStorage.getObjectStream = originalGetObjectStream;
  });

  it('returns 404 for a missing optional image without throwing', async () => {
    const stream = new PassThrough();
    objectStorage.getObjectStream = async () => ({ stream });

    const req = {
      query: {
        storagePath: 'oci:uploads/6b1ed7ac06e86d339fd57a46/general/1797960571420-865e87c1-610f-4661-87a3-f0a9d28144ff-image.png',
        disposition: 'inline',
        fileName: 'image.png',
        contentType: 'image/png'
      },
      user: { organizationId: '6b1ed7ac06e86d339fd57a46' }
    };
    const res = createRes();

    let uncaught = null;
    const onUncaught = (err) => {
      uncaught = err;
    };
    process.on('uncaughtException', onUncaught);

    try {
      await fileDownloadController.downloadFile(req, res);
      const missing = new Error('The specified key does not exist.');
      missing.code = 'NoSuchKey';
      missing.statusCode = 404;
      stream.emit('error', missing);
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      process.off('uncaughtException', onUncaught);
    }

    assert.equal(uncaught, null);
    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.body, { success: false, message: 'File not found' });
  });
});
