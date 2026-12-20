import { computed, ref, unref, watch } from 'vue';
import apiClient from '@/utils/apiClient';
import { isClosedRecordsEligibleModule } from '@/constants/closedRecordsModulesClient';

const CONFIG_CACHE_TTL_MS = 60_000;
const configCache = new Map();
const inflightRequests = new Map();

async function fetchClosedRecordsConfig(moduleKey) {
  const key = String(moduleKey || '').trim().toLowerCase();
  if (!key || !isClosedRecordsEligibleModule(key)) return null;

  const cached = configCache.get(key);
  if (cached && Date.now() - cached.at < CONFIG_CACHE_TTL_MS) {
    return cached.config;
  }

  if (inflightRequests.has(key)) {
    return inflightRequests.get(key);
  }

  const req = apiClient
    .get(`/settings/closed-records/${encodeURIComponent(key)}`)
    .then((res) => {
      const config = res?.data?.config || null;
      configCache.set(key, { at: Date.now(), config });
      return config;
    })
    .catch(() => null)
    .finally(() => {
      inflightRequests.delete(key);
    });

  inflightRequests.set(key, req);
  return req;
}

/**
 * Shared closed-record state and reopen handler for record detail pages.
 * @param {import('vue').MaybeRefOrGetter<string>} moduleKeySource
 * @param {import('vue').Ref<Record<string, any> | null>} recordRef
 * @param {{ onReopened?: (updatedRecord: any) => void | Promise<void> }} [options]
 */
export function useClosedRecordState(moduleKeySource, recordRef, options = {}) {
  const config = ref(null);
  const reopening = ref(false);

  const resolvedModuleKey = computed(() => {
    const raw = typeof moduleKeySource === 'function' ? moduleKeySource() : unref(moduleKeySource);
    return String(raw || '').trim().toLowerCase();
  });

  const isEligible = computed(() => isClosedRecordsEligibleModule(resolvedModuleKey.value));

  watch(
    resolvedModuleKey,
    async (key) => {
      if (!key || !isClosedRecordsEligibleModule(key)) {
        config.value = null;
        return;
      }
      config.value = await fetchClosedRecordsConfig(key);
    },
    { immediate: true }
  );

  const isRecordClosed = computed(() => {
    const rec = recordRef.value;
    if (!rec) return false;
    if (rec.lifecycleState === 'closed') return true;
    const cfg = config.value;
    if (!cfg?.enabled) return false;
    const statusField = cfg.statusField || 'status';
    const rawStatus = rec[statusField];
    if (rawStatus == null) return false;
    const statusValue = String(rawStatus).trim();
    if (!statusValue) return false;
    const closedSet = new Set(
      (cfg.closedStates || []).map((s) => String(s?.statusValue || '').trim()).filter(Boolean)
    );
    return closedSet.has(statusValue);
  });

  const reopenEnabled = computed(() => {
    if (!isRecordClosed.value) return false;
    return Boolean(config.value?.reopenEnabled);
  });

  async function reopenRecord(reason = null) {
    const key = resolvedModuleKey.value;
    const id = recordRef.value?._id || recordRef.value?.id;
    if (!key || !id || reopening.value) return null;
    reopening.value = true;
    try {
      const res = await apiClient.post(
        `/settings/closed-records/${encodeURIComponent(key)}/${encodeURIComponent(String(id))}/reopen`,
        reason ? { reason } : {}
      );
      const updated = res?.data || null;
      if (typeof options.onReopened === 'function') {
        await options.onReopened(updated);
      }
      return updated;
    } finally {
      reopening.value = false;
    }
  }

  return {
    closedRecordsConfig: config,
    isClosedRecordsEligible: isEligible,
    isRecordClosed,
    reopenEnabled,
    reopening,
    reopenRecord
  };
}
