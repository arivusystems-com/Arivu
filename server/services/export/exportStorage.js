const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { Transform } = require('stream');
const objectStorage = require('../objectStorageService');

const OCI_PREFIX = 'oci:';
const LOCAL_PREFIX = 'local:';

const EXPORT_BASE_DIR = process.env.EXPORT_STORAGE_DIR || path.join(__dirname, '../../data/exports');

function useOciStorage() {
  const driver = String(process.env.EXPORT_STORAGE_DRIVER || process.env.IMPORT_STORAGE_DRIVER || 'local')
    .trim()
    .toLowerCase();
  return driver === 'oci'
    && Boolean(String(process.env.STORAGE_ENDPOINT || '').trim())
    && Boolean(String(process.env.STORAGE_BUCKET || '').trim());
}

function safeSegment(value) {
  return String(value || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_');
}

/**
 * Open a writable for an export file. Call `finalize()` after ending the writable.
 * @returns {Promise<{ writable: import('stream').Writable, storageRef: string, finalize: () => Promise<{ storageRef: string, fileSize: number }> }>}
 */
async function openExportWriter({ organizationId, jobId }) {
  const relative = `${safeSegment(organizationId)}/${safeSegment(jobId)}.csv`;

  if (useOciStorage()) {
    const key = `exports/${relative}`;
    const storageRef = `${OCI_PREFIX}${key}`;
    let fileSize = 0;
    const writable = new Transform({
      transform(chunk, _encoding, callback) {
        fileSize += chunk.length;
        callback(null, chunk);
      },
    });
    const upload = objectStorage.putStream({ key, stream: writable, contentType: 'text/csv; charset=utf-8' });
    upload.catch(() => {});
    return {
      writable,
      storageRef,
      finalize: async () => {
        await upload;
        return { storageRef, fileSize };
      },
    };
  }

  const filePath = path.join(EXPORT_BASE_DIR, relative);
  const storageRef = `${LOCAL_PREFIX}${filePath}`;
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const writable = fs.createWriteStream(filePath);
  const closed = new Promise((resolve, reject) => {
    writable.once('finish', resolve);
    writable.once('error', reject);
  });
  closed.catch(() => {});
  return {
    writable,
    storageRef,
    finalize: async () => {
      await closed;
      const { size } = await fsp.stat(filePath);
      return { storageRef, fileSize: size };
    },
  };
}

async function openExportReadStream(storageRef) {
  const raw = String(storageRef || '');
  if (raw.startsWith(OCI_PREFIX)) {
    const { stream } = await objectStorage.getObjectStream({ key: raw.slice(OCI_PREFIX.length) });
    return stream;
  }
  return fs.createReadStream(raw.slice(LOCAL_PREFIX.length));
}

async function deleteExportFile(storageRef) {
  const raw = String(storageRef || '');
  try {
    if (raw.startsWith(OCI_PREFIX)) {
      await objectStorage.deleteObject({ key: raw.slice(OCI_PREFIX.length) });
    } else if (raw.startsWith(LOCAL_PREFIX)) {
      await fsp.unlink(raw.slice(LOCAL_PREFIX.length));
    }
  } catch {
    /* already gone */
  }
}

module.exports = { openExportWriter, openExportReadStream, deleteExportFile };
