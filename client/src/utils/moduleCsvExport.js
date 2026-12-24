import apiClient from '@/utils/apiClient';
import { getApiUrlForFetch } from '@/config/apiBase';
import { useAuthStore } from '@/stores/authRegistry';
import { useNotifications } from '@/composables/useNotifications';
import { i18n } from '@/i18n';

const POLL_INITIAL_MS = 2000;
const POLL_MAX_MS = 10000;

const inFlight = new Set();
const trackedJobs = new Set();

const t = (key, params) => i18n.global.t(key, params);

function resolveToken() {
  const token = useAuthStore().user?.token;
  if (token) return token;
  try {
    return JSON.parse(localStorage.getItem('user') || 'null')?.token || '';
  } catch {
    return '';
  }
}

function clickDownload(href, filename) {
  const link = document.createElement('a');
  link.href = href;
  if (filename) link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function saveBlob(blob, filename) {
  const url = window.URL.createObjectURL(blob);
  clickDownload(url, filename);
  // Safari/Firefox start the download asynchronously; revoking immediately can cancel it.
  setTimeout(() => window.URL.revokeObjectURL(url), 60000);
}

export function getExportJob(jobId) {
  return apiClient.get(`/export-jobs/${jobId}`).then((res) => res?.data);
}

/** Native browser download via a short-lived signed link, so large files never sit in page memory. */
export async function downloadExportJobFile(jobId) {
  const res = await apiClient.post(`/export-jobs/${jobId}/download-link`);
  const link = res?.data;
  if (!link?.url) throw new Error(res?.message || t('common.exportFailed'));
  clickDownload(getApiUrlForFetch(link.url), link.fileName);
}

/**
 * Poll a background export until it finishes, then download it.
 * Survives route changes; after a reload the in-app notification links to the export page.
 */
export function trackExportJob(jobId, { onUpdate } = {}) {
  if (trackedJobs.has(jobId)) return;
  trackedJobs.add(jobId);
  const notifications = useNotifications();
  let delay = POLL_INITIAL_MS;

  const poll = async () => {
    try {
      const job = await getExportJob(jobId);
      if (typeof onUpdate === 'function') onUpdate(job);
      if (job?.status === 'completed') {
        trackedJobs.delete(jobId);
        notifications.success(t('common.exportReady'));
        await downloadExportJobFile(jobId).catch((error) => {
          notifications.error(error?.message || t('common.exportFailed'));
        });
        return;
      }
      if (job?.status === 'failed' || job?.status === 'expired') {
        trackedJobs.delete(jobId);
        notifications.error(job?.error || t('common.exportFailed'));
        return;
      }
    } catch (error) {
      const status = error?.response?.status || error?.status;
      if (status === 401 || status === 403 || status === 404) {
        trackedJobs.delete(jobId);
        notifications.error(t('common.exportFailed'));
        return;
      }
      console.error('[export] status poll failed', error);
    }
    delay = Math.min(Math.round(delay * 1.5), POLL_MAX_MS);
    setTimeout(poll, delay);
  };

  setTimeout(poll, delay);
}

/**
 * Non-blocking CSV export with all module fields (system + custom).
 * Small exports stream straight to a download; large ones run as a background job (HTTP 202)
 * that is tracked here and announced via in-app notification.
 * @param {string} path API path, e.g. '/api/csv/export/deals'
 * @param {{ ids?: string[], body?: object, filePrefix: string }} options
 * @returns {Promise<boolean>} false when skipped because the same export is already running
 */
export async function downloadModuleCsv(path, { ids, body, filePrefix }) {
  const notifications = useNotifications();
  if (inFlight.has(path)) {
    notifications.info(t('common.exportAlreadyRunning'));
    return false;
  }

  inFlight.add(path);
  notifications.info(t('common.exportStarted'));

  try {
    const selectedIds = Array.isArray(ids) ? ids.filter(Boolean) : [];
    const payload = body || (selectedIds.length > 0 ? { ids: selectedIds } : null);
    const response = await fetch(getApiUrlForFetch(path), {
      method: payload ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${resolveToken()}`,
        ...(payload ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });

    if (response.status === 202) {
      const job = (await response.json())?.data;
      if (!job?.jobId) throw new Error(t('common.exportFailed'));
      notifications.info(t('common.exportQueued', { count: job.total || 0 }), 6000);
      trackExportJob(job.jobId);
      return true;
    }

    if (!response.ok) {
      let message = t('common.exportFailed');
      try {
        const data = await response.json();
        if (data?.message) message = data.message;
      } catch {
        // non-JSON error body
      }
      throw new Error(message);
    }

    if ((response.headers.get('content-type') || '').includes('application/json')) {
      notifications.info(t('common.exportEmpty'));
      return true;
    }

    saveBlob(await response.blob(), `${filePrefix}_${new Date().toISOString().split('T')[0]}.csv`);
    return true;
  } catch (error) {
    notifications.error(error?.message || t('common.exportFailed'));
    return false;
  } finally {
    inFlight.delete(path);
  }
}

/** Export any module (all system + custom fields) through the generic module export endpoint. */
export function exportModuleCsv(moduleKey, { body, path } = {}) {
  return downloadModuleCsv(path || `/api/modules/${encodeURIComponent(moduleKey)}/export`, {
    body,
    filePrefix: moduleKey,
  });
}
