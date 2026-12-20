<template>
  <WorkspaceScopedDrawerShell
    :is-open="modelValue"
    draft-module-key="events"
    @backdrop="close"
    @escape="close"
  >
                  <div
                    class="flex h-full w-screen max-w-full flex-col overflow-hidden rounded-tl-xl bg-white shadow-2xl ring-1 ring-black/5 dark:bg-gray-900 dark:ring-white/10 sm:w-[28rem]"
                    aria-describedby="event-calendar-sync-desc"
                  >
                    <!-- Header -->
                    <div class="flex shrink-0 items-start justify-between gap-3 border-b border-gray-100 px-5 py-4 dark:border-gray-800 sm:px-6">
                      <div class="min-w-0">
                        <h2 class="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
                          {{ t('events.calendarSyncTitle') }}
                        </h2>
                        <p
                          id="event-calendar-sync-desc"
                          class="mt-1 text-sm leading-relaxed text-gray-500 dark:text-gray-400"
                        >
                          {{ t('events.calendarSyncIntro') }}
                        </p>
                      </div>
                      <button
                        type="button"
                        class="shrink-0 rounded-lg p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-800 dark:hover:text-gray-200"
                        :aria-label="t('actions.close')"
                        @click="close"
                      >
                        <XMarkIcon class="h-5 w-5" aria-hidden="true" />
                      </button>
                    </div>

                    <!-- Body -->
                    <div class="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
                      <h3 class="text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                        {{ t('events.calendarSyncUserLevel') }}
                      </h3>

                      <div
                        v-if="loading"
                        class="mt-5 flex items-center gap-3 rounded-xl border border-gray-200 bg-gray-50 px-4 py-5 dark:border-gray-700 dark:bg-gray-800/50"
                      >
                        <div
                          class="h-5 w-5 animate-spin rounded-full border-2 border-gray-300 border-t-indigo-600 dark:border-gray-600 dark:border-t-indigo-400"
                        />
                        <span class="text-sm text-gray-600 dark:text-gray-300">{{ t('states.loading') }}</span>
                      </div>

                      <ul v-else class="mt-4 space-y-2.5">
                        <li
                          v-for="row in connectorRows"
                          :key="row.id"
                          class="rounded-xl border border-gray-200 bg-white p-3.5 transition-colors dark:border-gray-700 dark:bg-gray-900/80"
                          :class="row.comingSoon ? 'opacity-80' : 'hover:border-gray-300 dark:hover:border-gray-600'"
                        >
                          <div class="flex items-start gap-3">
                            <div
                              class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-gray-100 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-800"
                              aria-hidden="true"
                            >
                              <component :is="row.Logo" class="h-5 w-5" />
                            </div>

                            <div class="min-w-0 flex-1">
                              <div class="flex flex-wrap items-center gap-2">
                                <p class="text-sm font-semibold text-gray-900 dark:text-white">
                                  {{ row.label }}
                                </p>
                                <span
                                  v-if="row.comingSoon"
                                  class="inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-gray-500 dark:bg-gray-800 dark:text-gray-400"
                                >
                                  {{ t('platform.appRegistryStatusComingSoon') }}
                                </span>
                                <span
                                  v-else-if="row.connected"
                                  class="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
                                >
                                  <span class="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                                  {{ t('events.calendarSyncConnected') }}
                                </span>
                              </div>

                              <p
                                v-if="row.connected && row.accountEmail"
                                class="mt-0.5 truncate text-xs text-gray-500 dark:text-gray-400"
                              >
                                {{ row.accountEmail }}
                              </p>
                              <p
                                v-else-if="!row.comingSoon && row.available === false"
                                class="mt-0.5 text-xs text-amber-700 dark:text-amber-300"
                              >
                                {{ t('events.calendarSyncProviderNotConfigured') }}
                              </p>
                              <p
                                v-else-if="!row.comingSoon && !row.connected"
                                class="mt-0.5 text-xs text-gray-500 dark:text-gray-400"
                              >
                                {{ t('events.calendarSyncConnectHint') }}
                              </p>
                            </div>
                          </div>

                          <div
                            v-if="!row.comingSoon"
                            class="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-gray-100 pt-3 dark:border-gray-800"
                          >
                            <template v-if="row.connected">
                              <button
                                type="button"
                                class="rounded-lg px-3 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-50 disabled:opacity-50 dark:text-gray-300 dark:hover:bg-gray-800"
                                :disabled="calendarConnectLoading"
                                @click="onReconnect(row)"
                              >
                                {{ t('events.calendarSyncReconnect') }}
                              </button>
                              <button
                                type="button"
                                class="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:text-gray-100 dark:hover:bg-gray-800"
                                :disabled="calendarConnectLoading"
                                @click="onDisconnect(row)"
                              >
                                {{ t('appointments.disconnect') }}
                              </button>
                            </template>
                            <template v-else>
                              <button
                                type="button"
                                class="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-40"
                                :disabled="calendarConnectLoading || row.available === false"
                                @click="onSignIn(row)"
                              >
                                {{ t('auth.signIn') }}
                              </button>
                            </template>
                          </div>
                        </li>
                      </ul>
                    </div>
                  </div>
  </WorkspaceScopedDrawerShell>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { XMarkIcon } from '@heroicons/vue/24/outline';
import WorkspaceScopedDrawerShell from '@/components/common/WorkspaceScopedDrawerShell.vue';
import { useUserCalendarConnect } from '@/composables/useUserCalendarConnect';
import { useNotifications } from '@/composables/useNotifications';
import { CALENDAR_PROVIDER_LOGOS } from '@/components/events/calendarProviderLogos';

const props = defineProps({
  modelValue: { type: Boolean, default: false }
});

const emit = defineEmits(['update:modelValue']);

const { t } = useI18n();
const notifications = useNotifications();
const {
  calendarConnectLoading,
  fetchConnections,
  startOAuth,
  disconnect
} = useUserCalendarConnect();

const loading = ref(false);
const connectors = ref([]);

const connectorRows = computed(() =>
  (connectors.value || []).map((c) => ({
    ...c,
    Logo: CALENDAR_PROVIDER_LOGOS[c.id] || CALENDAR_PROVIDER_LOGOS.google
  }))
);

function close() {
  emit('update:modelValue', false);
}

async function refresh() {
  loading.value = true;
  try {
    connectors.value = await fetchConnections();
  } catch (err) {
    notifications.error(err?.message || t('events.calendarSyncLoadFailed'));
    connectors.value = [];
  } finally {
    loading.value = false;
  }
}

function onSignIn(row) {
  startOAuth(row.provider, {
    onConnected: () => refresh(),
    onPopupClosed: () => refresh()
  });
}

function onReconnect(row) {
  startOAuth(row.provider, {
    onConnected: () => refresh(),
    onPopupClosed: () => refresh()
  });
}

async function onDisconnect(row) {
  const ok = await disconnect(row.provider);
  if (ok) await refresh();
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) refresh();
  }
);

defineExpose({ refresh });
</script>
