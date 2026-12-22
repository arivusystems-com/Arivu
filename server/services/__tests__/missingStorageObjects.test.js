'use strict';

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const objectStorage = require('../objectStorageService');
const fileStorage = require('../fileStorageService');
const { inlineHtmlImages } = require('../contentPlatform/renderers/inlineHtmlImages');
const Organization = require('../../models/Organization');
const ContentAsset = require('../../models/ContentAsset');
const { ensureCompanyLogoAsset } = require('../contentPlatform/organizationLogoAssetService');

function missingKeyError() {
  const error = new Error('The specified key does not exist.');
  error.code = 'NoSuchKey';
  error.statusCode = 404;
  return error;
}

describe('missing storage objects', () => {
  const originalGetBuffer = objectStorage.getBuffer;
  const originalOrgFindById = Organization.findById;
  const originalAssetFindOne = ContentAsset.findOne;

  afterEach(() => {
    objectStorage.getBuffer = originalGetBuffer;
    Organization.findById = originalOrgFindById;
    ContentAsset.findOne = originalAssetFindOne;
  });

  it('propagates NoSuchKey for required file reads', async () => {
    objectStorage.getBuffer = async () => {
      throw missingKeyError();
    };

    await assert.rejects(
      () => fileStorage.getObjectBuffer('oci:uploads/org1/documents/required.pdf'),
      (error) => error.code === 'NoSuchKey'
    );
  });

  it('skips a missing optional inline image without throwing', async () => {
    objectStorage.getBuffer = async () => {
      throw missingKeyError();
    };

    const html = '<p><img src="/api/files/download?storagePath=oci%3Auploads%2Forg1%2Fgeneral%2Fmissing-image.png" alt="image.png"></p>';
    const result = await inlineHtmlImages(html, { organizationId: 'org1' });
    assert.equal(result, html);
  });

  it('treats a missing organization logo object as absent', async () => {
    objectStorage.getBuffer = async () => {
      throw missingKeyError();
    };

    Organization.findById = () => ({
      select: () => ({
        lean: async () => ({
          name: 'Acme',
          settings: {
            logoUrl: '/api/files/download?storagePath=oci%3Auploads%2Forg1%2Fgeneral%2Fmissing-image.png'
          }
        })
      })
    });
    ContentAsset.findOne = () => ({
      lean: async () => null
    });

    const result = await ensureCompanyLogoAsset({ organizationId: 'org1' });
    assert.equal(result.asset, null);
    assert.equal(
      result.organizationLogoUrl,
      '/api/files/download?storagePath=oci%3Auploads%2Forg1%2Fgeneral%2Fmissing-image.png'
    );
  });
});
