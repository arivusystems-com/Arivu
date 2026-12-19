<template>
  <div class="space-y-4">
    <div v-if="tab === 'incoming' || tab === 'outgoing'" class="flex flex-wrap items-center justify-between gap-3">
      <p class="text-sm text-gray-600 dark:text-gray-400">
        {{ tab === 'incoming' ? t('settings.webhooksIncomingHint') : t('settings.webhooksOutgoingHint') }}
      </p>
      <button
        type="button"
        class="px-3 py-1.5 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700"
        @click="openCreate"
      >
        {{ tab === 'incoming' ? t('settings.webhooksCreateIncoming') : t('settings.webhooksCreateOutgoing') }}
      </button>
    </div>

    <div v-if="loading" class="py-10 text-center text-sm text-gray-500">{{ t('states.loading') }}</div>

    <div v-else-if="tab === 'deliveries'" class="overflow-hidden rounded-xl border border-gray-200 dark:border-gray-700">
      <table class="min-w-full text-sm">
        <thead class="bg-gray-50 dark:bg-gray-900/40 text-left text-xs uppercase text-gray-500">
          <tr>
            <th class="px-3 py-2">{{ t('settings.webhooksColWhen') }}</th>
            <th class="px-3 py-2">{{ t('settings.webhooksColDirection') }}</th>
            <th class="px-3 py-2">{{ t('settings.webhooksColName') }}</th>
            <th class="px-3 py-2">{{ t('settings.webhooksColEvent') }}</th>
            <th class="px-3 py-2">{{ t('settings.webhooksColStatus') }}</th>
            <th class="px-3 py-2"></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in deliveries" :key="row._id" class="border-t border-gray-200 dark:border-gray-700">
            <td class="px-3 py-2 text-gray-600 dark:text-gray-300">{{ formatWhen(row.createdAt) }}</td>
            <td class="px-3 py-2">{{ row.direction }}</td>
            <td class="px-3 py-2">{{ row.webhookName }}</td>
            <td class="px-3 py-2 font-mono text-xs">{{ row.eventType }}</td>
            <td class="px-3 py-2">{{ row.status }}</td>
            <td class="px-3 py-2 text-right">
              <button
                v-if="row.direction === 'outgoing' && row.status === 'failed'"
                type="button"
                class="text-xs text-indigo-600 hover:underline"
                @click="replay(row._id)"
              >
                {{ t('settings.webhooksReplay') }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="!deliveries.length" class="px-3 py-8 text-center text-sm text-gray-500">
        {{ t('settings.webhooksNoDeliveries') }}
      </p>
    </div>

    <div v-else class="space-y-3">
      <div
        v-for="row in currentRows"
        :key="row._id"
        class="rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800"
      >
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <h3 class="text-sm font-semibold text-gray-900 dark:text-white">{{ row.name }}</h3>
              <span
                class="h-2 w-2 rounded-full"
                :class="row.enabled ? 'bg-green-500' : 'bg-gray-300'"
              />
            </div>
            <p class="mt-1 text-xs text-gray-500">
              {{ row.moduleKey }}
              <span v-if="tab === 'incoming'"> · {{ row.action }}</span>
            </p>
            <p v-if="tab === 'incoming'" class="mt-2 break-all font-mono text-[11px] text-gray-700 dark:text-gray-300">
              {{ row.webhookUrl }}
            </p>
            <p v-else class="mt-2 break-all font-mono text-[11px] text-gray-700 dark:text-gray-300">
              {{ row.url }}
            </p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button" class="text-xs text-indigo-600 hover:underline" @click="copyValue(tab === 'incoming' ? row.webhookUrl : row.url)">
              {{ t('settings.integrationsCopyUrl') }}
            </button>
            <button type="button" class="text-xs text-indigo-600 hover:underline" @click="openEdit(row)">
              {{ t('actions.edit') }}
            </button>
            <button type="button" class="text-xs text-indigo-600 hover:underline" @click="rotateSecret(row)">
              {{ t('settings.webhooksRotateSecret') }}
            </button>
            <button
              v-if="tab === 'outgoing'"
              type="button"
              class="text-xs text-indigo-600 hover:underline"
              @click="testOutgoing(row)"
            >
              {{ t('settings.webhooksSendTest') }}
            </button>
            <button type="button" class="text-xs text-red-600 hover:underline" @click="removeRow(row)">
              {{ t('actions.delete') }}
            </button>
          </div>
        </div>
      </div>
      <p v-if="!currentRows.length" class="rounded-xl border border-dashed border-gray-300 px-4 py-10 text-center text-sm text-gray-500 dark:border-gray-600">
        {{ tab === 'incoming' ? t('settings.webhooksEmptyIncoming') : t('settings.webhooksEmptyOutgoing') }}
      </p>
    </div>

    <TransitionRoot as="template" :show="editorOpen" @after-leave="onDrawerAfterLeave">
      <Dialog class="relative z-50" @close="closeDrawer">
        <TransitionChild
          as="template"
          enter="ease-out duration-200"
          enter-from="opacity-0"
          enter-to="opacity-100"
          leave="ease-in duration-200"
          leave-from="opacity-100"
          leave-to="opacity-0"
        >
          <div class="fixed inset-0 bg-gray-500/75 dark:bg-black/75" />
        </TransitionChild>

        <div class="fixed inset-0 overflow-hidden">
          <div class="absolute inset-0 overflow-hidden">
            <div class="pointer-events-none fixed inset-y-0 right-0 flex max-w-full pl-10 sm:pl-16">
              <TransitionChild
                as="template"
                enter="transform transition ease-in-out duration-300 sm:duration-300"
                enter-from="translate-x-full"
                enter-to="translate-x-0"
                leave="transform transition ease-in-out duration-300 sm:duration-300"
                leave-from="translate-x-0"
                leave-to="translate-x-full"
              >
                <div class="pointer-events-auto h-full flex">
                  <DialogPanel class="rounded-tl-xl overflow-hidden flex h-full flex-col bg-white dark:bg-gray-800 shadow-xl max-w-[95vw] w-[32rem]">
                    <div class="flex-shrink-0 border-b border-gray-100 dark:border-gray-800 bg-white dark:bg-gray-900 px-4 py-5 sm:px-6">
                      <div class="flex items-start justify-between gap-3">
                        <DialogTitle class="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
                          {{ drawerTitle }}
                        </DialogTitle>
                        <button
                          type="button"
                          class="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-800 dark:hover:text-gray-200"
                          @click="closeDrawer"
                        >
                          <span class="sr-only">{{ t('common.closePanel') }}</span>
                          <XMarkIcon class="size-6" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    <div v-if="secretOnce" class="flex min-h-0 flex-1 flex-col">
                      <div class="h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6 space-y-4">
                        <div class="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                          <p class="font-medium">{{ t('settings.webhooksSecretOnce') }}</p>
                          <p class="mt-2 break-all font-mono text-xs">{{ secretOnce }}</p>
                          <button type="button" class="mt-2 text-xs text-indigo-600 hover:underline" @click="copySecret">
                            {{ t('actions.copy') }}
                          </button>
                        </div>
                        <div v-if="revealUrl" class="rounded-lg border border-gray-200 p-3 dark:border-gray-700">
                          <p class="break-all font-mono text-xs text-gray-700 dark:text-gray-300">{{ revealUrl }}</p>
                          <button type="button" class="mt-2 text-xs text-indigo-600 hover:underline" @click="copyValue(revealUrl)">
                            {{ t('settings.integrationsCopyUrl') }}
                          </button>
                        </div>
                      </div>
                      <div class="flex shrink-0 justify-end border-t border-gray-200 px-4 py-4 dark:border-gray-700">
                        <button
                          type="button"
                          class="rounded-md bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-500"
                          @click="closeDrawer"
                        >
                          {{ t('actions.close') }}
                        </button>
                      </div>
                    </div>

                    <form v-else class="flex min-h-0 flex-1 flex-col" @submit.prevent="save">
                      <div class="h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6 space-y-4">
                        <label class="block text-sm">
                          <span class="mb-1 block text-gray-700 dark:text-gray-300">{{ t('settings.webhooksFieldName') }}</span>
                          <input v-model="form.name" type="text" class="w-full rounded-lg border border-gray-300 px-3 py-2 dark:border-gray-600 dark:bg-gray-900" />
                        </label>
                        <div class="block text-sm">
                          <span class="mb-1 block text-gray-700 dark:text-gray-300">{{ t('settings.webhooksFieldModule') }}</span>
                          <HeadlessSelect
                            v-model="form.moduleKey"
                            :options="moduleOptions"
                            teleport
                          />
                        </div>
                        <div v-if="tab === 'incoming'" class="block text-sm">
                          <span class="mb-1 block text-gray-700 dark:text-gray-300">{{ t('settings.webhooksFieldAction') }}</span>
                          <HeadlessSelect
                            v-model="form.action"
                            :options="actionOptions"
                            teleport
                          />
                        </div>
                        <label v-if="tab === 'incoming' && form.action !== 'create'" class="block text-sm">
                          <span class="mb-1 block text-gray-700 dark:text-gray-300">{{ t('settings.webhooksFieldMatch') }}</span>
                          <input v-model="form.matchField" type="text" class="w-full rounded-lg border border-gray-300 px-3 py-2 dark:border-gray-600 dark:bg-gray-900" />
                        </label>
                        <label v-if="tab === 'incoming'" class="block text-sm">
                          <span class="mb-1 block text-gray-700 dark:text-gray-300">{{ t('settings.webhooksFieldAllowedIps') }}</span>
                          <input v-model="form.allowedIps" type="text" class="w-full rounded-lg border border-gray-300 px-3 py-2 dark:border-gray-600 dark:bg-gray-900" :placeholder="t('settings.webhooksAllowedIpsPlaceholder')" />
                        </label>
                        <label v-if="tab === 'outgoing'" class="block text-sm">
                          <span class="mb-1 block text-gray-700 dark:text-gray-300">{{ t('settings.webhooksFieldUrl') }}</span>
                          <input v-model="form.url" type="url" class="w-full rounded-lg border border-gray-300 px-3 py-2 dark:border-gray-600 dark:bg-gray-900" placeholder="https://" />
                        </label>
                        <div v-if="tab === 'outgoing'">
                          <p class="mb-1 text-sm text-gray-700 dark:text-gray-300">{{ t('settings.webhooksFieldEvents') }}</p>
                          <label class="mr-4 text-sm"><input v-model="form.eventCreated" type="checkbox" class="mr-1" /> {{ t('settings.webhooksEventCreated') }}</label>
                          <label class="text-sm"><input v-model="form.eventUpdated" type="checkbox" class="mr-1" /> {{ t('settings.webhooksEventUpdated') }}</label>
                        </div>
                        <label class="flex items-center gap-2 text-sm">
                          <input v-model="form.enabled" type="checkbox" />
                          {{ t('settings.webhooksFieldEnabled') }}
                        </label>

                        <div>
                          <div class="mb-2 flex items-center justify-between">
                            <p class="text-sm text-gray-700 dark:text-gray-300">{{ t('settings.webhooksFieldMappings') }}</p>
                            <button type="button" class="text-xs text-indigo-600 hover:underline" @click="form.fieldMappings.push({ source: '', target: '' })">
                              {{ t('settings.webhooksAddMapping') }}
                            </button>
                          </div>
                          <div v-for="(map, idx) in form.fieldMappings" :key="idx" class="mb-2 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2">
                            <HeadlessSelect
                              v-if="tab === 'outgoing' && moduleFields.length"
                              v-model="map.source"
                              :options="mappingSelectOptions(map.source)"
                              :placeholder="t('settings.webhooksMapSource')"
                              allow-empty
                              :empty-label="t('settings.webhooksMapSource')"
                              teleport
                            />
                            <input
                              v-else
                              v-model="map.source"
                              type="text"
                              :placeholder="t('settings.webhooksMapSource')"
                              class="rounded-lg border border-gray-300 px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-900"
                            />
                            <HeadlessSelect
                              v-if="tab === 'incoming' && moduleFields.length"
                              v-model="map.target"
                              :options="mappingSelectOptions(map.target)"
                              :placeholder="t('settings.webhooksMapTarget')"
                              allow-empty
                              :empty-label="t('settings.webhooksMapTarget')"
                              teleport
                            />
                            <input
                              v-else
                              v-model="map.target"
                              type="text"
                              :placeholder="t('settings.webhooksMapTarget')"
                              class="rounded-lg border border-gray-300 px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-900"
                            />
                            <button
                              type="button"
                              class="px-2 text-xs text-red-600 hover:underline"
                              @click="form.fieldMappings.splice(idx, 1)"
                            >
                              {{ t('actions.delete') }}
                            </button>
                          </div>
                        </div>
                      </div>

                      <div class="flex shrink-0 justify-end gap-3 border-t border-gray-200 px-4 py-4 dark:border-gray-700">
                        <button
                          type="button"
                          class="rounded-md bg-white px-3 py-2 text-sm font-semibold text-gray-900 ring-1 ring-inset ring-gray-300 hover:bg-gray-50 dark:bg-gray-800 dark:text-white dark:ring-gray-600"
                          @click="closeDrawer"
                        >
                          {{ t('actions.cancel') }}
                        </button>
                        <button
                          type="submit"
                          class="rounded-md bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-500"
                          :disabled="saving"
                        >
                          {{ saving ? t('states.saving') : t('actions.save') }}
                        </button>
                      </div>
                    </form>
                  </DialogPanel>
                </div>
              </TransitionChild>
            </div>
          </div>
        </div>
      </Dialog>
    </TransitionRoot>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Dialog, DialogPanel, DialogTitle, TransitionChild, TransitionRoot } from '@headlessui/vue';
import { XMarkIcon } from '@heroicons/vue/24/outline';
import HeadlessSelect from '@/components/ui/HeadlessSelect.vue';
import apiClient from '@/utils/apiClient';
import { useNotifications } from '@/composables/useNotifications';
import { confirmAction } from '@/composables/useConfirmAction';
import { formatUserDateTime } from '@/utils/localeFormat';

const props = defineProps({
  tab: { type: String, default: 'incoming' }
});

const { t } = useI18n();
const notifications = useNotifications();

const loading = ref(false);
const saving = ref(false);
const incoming = ref([]);
const outgoing = ref([]);
const deliveries = ref([]);
const modules = ref([]);
const editorOpen = ref(false);
const editingId = ref('');
const secretOnce = ref('');
const revealUrl = ref('');

const form = reactive({
  name: '',
  moduleKey: 'people',
  action: 'create',
  matchField: 'email',
  url: '',
  enabled: true,
  eventCreated: true,
  eventUpdated: true,
  fieldMappings: [],
  allowedIps: ''
});

const currentRows = computed(() => (props.tab === 'outgoing' ? outgoing.value : incoming.value));
const moduleFields = computed(() => modules.value.find((m) => m.moduleKey === form.moduleKey)?.fields || []);
const moduleOptions = computed(() => modules.value.map((mod) => ({ value: mod.moduleKey, label: mod.label })));
const actionOptions = computed(() => [
  { value: 'create', label: t('settings.webhooksActionCreate') },
  { value: 'update', label: t('settings.webhooksActionUpdate') },
  { value: 'upsert', label: t('settings.webhooksActionUpsert') },
  { value: 'delete', label: t('settings.webhooksActionDelete') }
]);

function mappingFieldOptions(currentKey) {
  const fields = moduleFields.value;
  if (!currentKey || fields.some((field) => field.key === currentKey)) return fields;
  return [...fields, { key: currentKey, label: currentKey }];
}

function mappingSelectOptions(currentKey) {
  return mappingFieldOptions(currentKey).map((field) => ({ value: field.key, label: field.label }));
}
const drawerTitle = computed(() => {
  if (secretOnce.value) return t('settings.webhooksSecretOnce');
  if (editingId.value) return t('settings.webhooksEditTitle');
  return props.tab === 'incoming' ? t('settings.webhooksCreateIncoming') : t('settings.webhooksCreateOutgoing');
});

function formatWhen(value) {
  return value ? formatUserDateTime(value) : '';
}

async function copyValue(value) {
  try {
    await navigator.clipboard.writeText(String(value || ''));
    notifications.success(t('settings.integrationsNotifyWebhookUrlCopied'));
  } catch {
    notifications.error(t('settings.webhooksCopyFailed'));
  }
}

async function copySecret() {
  try {
    await navigator.clipboard.writeText(String(secretOnce.value || ''));
    notifications.success(t('settings.addonsBlogCopied'));
  } catch {
    notifications.error(t('settings.webhooksCopyFailed'));
  }
}

function closeDrawer() {
  editorOpen.value = false;
}

function onDrawerAfterLeave() {
  if (editorOpen.value) return;
  secretOnce.value = '';
  revealUrl.value = '';
  editingId.value = '';
  resetForm();
}

function resetForm() {
  form.name = '';
  form.moduleKey = modules.value[0]?.moduleKey || 'people';
  form.action = 'create';
  form.matchField = 'email';
  form.url = '';
  form.enabled = true;
  form.eventCreated = true;
  form.eventUpdated = true;
  form.fieldMappings = [];
  form.allowedIps = '';
}

function openCreate() {
  editingId.value = '';
  secretOnce.value = '';
  revealUrl.value = '';
  resetForm();
  editorOpen.value = true;
}

function openEdit(row) {
  editingId.value = row._id;
  form.name = row.name || '';
  form.moduleKey = row.moduleKey || 'people';
  form.action = row.action || 'create';
  form.matchField = row.matchField || 'email';
  form.url = row.url || '';
  form.enabled = row.enabled !== false;
  const entity = modules.value.find((m) => m.moduleKey === form.moduleKey)?.entityType || form.moduleKey;
  form.eventCreated = (row.events || []).includes(`${entity}.created`);
  form.eventUpdated = (row.events || []).includes(`${entity}.updated`);
  form.fieldMappings = Array.isArray(row.fieldMappings) ? row.fieldMappings.map((m) => ({ ...m })) : [];
  form.allowedIps = Array.isArray(row.allowedIps) ? row.allowedIps.join(', ') : '';
  secretOnce.value = '';
  revealUrl.value = '';
  editorOpen.value = true;
}

function selectedEvents() {
  const entity = modules.value.find((m) => m.moduleKey === form.moduleKey)?.entityType || form.moduleKey;
  const events = [];
  if (form.eventCreated) events.push(`${entity}.created`);
  if (form.eventUpdated) events.push(`${entity}.updated`);
  return events;
}

async function loadCatalog() {
  const data = await apiClient('/settings/webhooks/catalog', { method: 'GET' });
  modules.value = data?.data?.modules || [];
}

async function load() {
  loading.value = true;
  try {
    if (!modules.value.length) await loadCatalog();
    if (props.tab === 'incoming') {
      const data = await apiClient('/settings/webhooks/incoming', { method: 'GET' });
      incoming.value = data?.data || [];
    } else if (props.tab === 'outgoing') {
      const data = await apiClient('/settings/webhooks/outgoing', { method: 'GET' });
      outgoing.value = data?.data || [];
    } else {
      const data = await apiClient('/settings/webhooks/deliveries', { method: 'GET' });
      deliveries.value = data?.data || [];
    }
  } catch (err) {
    notifications.error(err?.message || t('settings.webhooksLoadFailed'));
  } finally {
    loading.value = false;
  }
}

async function save() {
  saving.value = true;
  try {
    const payload = {
      name: form.name,
      moduleKey: form.moduleKey,
      enabled: form.enabled,
      fieldMappings: form.fieldMappings.filter((row) => row.source && row.target)
    };
    if (props.tab === 'incoming') {
      payload.action = form.action;
      payload.matchField = form.matchField;
      payload.allowedIps = String(form.allowedIps || '')
        .split(',')
        .map((ip) => ip.trim())
        .filter(Boolean);
    } else {
      payload.url = form.url;
      payload.events = selectedEvents();
    }
    const path = props.tab === 'incoming' ? '/settings/webhooks/incoming' : '/settings/webhooks/outgoing';
    const data = editingId.value
      ? await apiClient.put(`${path}/${editingId.value}`, payload)
      : await apiClient.post(path, payload);
    notifications.success(t('settings.webhooksSaved'));
    await load();
    if (data?.data?.webhookSecret) {
      secretOnce.value = data.data.webhookSecret;
      revealUrl.value = data.data.webhookUrl || data.data.url || '';
      editorOpen.value = true;
    } else {
      closeDrawer();
    }
  } catch (err) {
    notifications.error(err?.message || t('settings.webhooksSaveFailed'));
  } finally {
    saving.value = false;
  }
}

async function rotateSecret(row) {
  try {
    const path = props.tab === 'incoming'
      ? `/settings/webhooks/incoming/${row._id}/rotate-secret`
      : `/settings/webhooks/outgoing/${row._id}/rotate-secret`;
    const data = await apiClient.post(path, {});
    secretOnce.value = data?.data?.webhookSecret || '';
    revealUrl.value = props.tab === 'incoming' ? (row.webhookUrl || '') : (row.url || '');
    editorOpen.value = true;
    notifications.success(t('settings.webhooksSecretRotated'));
  } catch (err) {
    notifications.error(err?.message || t('settings.webhooksSaveFailed'));
  }
}

async function testOutgoing(row) {
  try {
    await apiClient.post(`/settings/webhooks/outgoing/${row._id}/test`, {});
    notifications.success(t('settings.webhooksTestSent'));
  } catch (err) {
    notifications.error(err?.message || t('settings.webhooksTestFailed'));
  }
}

async function removeRow(row) {
  const ok = await confirmAction({
    title: t('settings.webhooksDeleteTitle'),
    message: t('settings.webhooksDeleteMessage')
  });
  if (!ok) return;
  try {
    const path = props.tab === 'incoming'
      ? `/settings/webhooks/incoming/${row._id}`
      : `/settings/webhooks/outgoing/${row._id}`;
    await apiClient.delete(path);
    notifications.success(t('settings.webhooksDeleted'));
    await load();
  } catch (err) {
    notifications.error(err?.message || t('settings.webhooksSaveFailed'));
  }
}

async function replay(id) {
  try {
    await apiClient.post(`/settings/webhooks/deliveries/${id}/replay`, {});
    notifications.success(t('settings.webhooksReplayQueued'));
    await load();
  } catch (err) {
    notifications.error(err?.message || t('settings.webhooksSaveFailed'));
  }
}

watch(() => props.tab, () => {
  closeDrawer();
  load();
});

watch(() => form.moduleKey, () => {
  const keys = new Set(moduleFields.value.map((field) => field.key));
  if (!keys.size) return;
  for (const row of form.fieldMappings) {
    if (props.tab === 'incoming' && row.target && !keys.has(row.target)) row.target = '';
    if (props.tab === 'outgoing' && row.source && !keys.has(row.source)) row.source = '';
  }
});

onMounted(load);
</script>
