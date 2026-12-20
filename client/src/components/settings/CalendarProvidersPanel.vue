<template>
  <section class="space-y-4">
    <div>
      <h3 class="text-base font-semibold text-gray-900 dark:text-white">Providers</h3>
      <p class="mt-1 text-sm text-gray-500 dark:text-gray-400">
        OAuth app credentials for this workspace. Users then connect their own accounts from Events → Sync.
      </p>
    </div>

    <div v-if="loading" class="grid grid-cols-1 gap-4 md:grid-cols-3">
      <div v-for="n in 3" :key="n" class="h-44 animate-pulse rounded-2xl border border-gray-200 bg-gray-50 dark:border-gray-700 dark:bg-gray-800/60" />
    </div>

    <div v-else class="grid grid-cols-1 gap-4 md:grid-cols-3">
      <article
        v-for="row in connectors"
        :key="row.provider"
        class="group relative flex flex-col rounded-2xl border bg-white p-5 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md dark:bg-gray-800"
        :class="editingProvider === row.provider
          ? 'border-indigo-500 ring-2 ring-indigo-500/20 dark:border-indigo-400'
          : 'border-gray-200 dark:border-gray-700'"
      >
        <div class="flex items-start justify-between gap-3">
          <div class="flex h-12 w-12 items-center justify-center rounded-xl border border-gray-100 bg-white shadow-sm dark:border-gray-600 dark:bg-gray-900">
            <component :is="logoFor(row.provider)" class="h-7 w-7" />
          </div>
          <span
            class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold"
            :class="row.available
              ? 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-600/20 dark:bg-emerald-950/40 dark:text-emerald-300'
              : 'bg-gray-100 text-gray-600 ring-1 ring-inset ring-gray-500/10 dark:bg-gray-700/60 dark:text-gray-300'"
          >
            <span class="h-1.5 w-1.5 rounded-full" :class="row.available ? 'bg-emerald-500' : 'bg-gray-400'" />
            {{ row.available ? 'Configured' : 'Not configured' }}
          </span>
        </div>

        <h4 class="mt-4 text-sm font-semibold text-gray-900 dark:text-white">{{ row.label }}</h4>
        <p class="mt-1 flex-1 text-xs leading-relaxed text-gray-500 dark:text-gray-400">
          {{ PROVIDER_DESCRIPTIONS[row.provider] }}
        </p>

        <button
          type="button"
          class="mt-5 inline-flex w-full items-center justify-center rounded-lg px-3 py-2 text-xs font-semibold transition-colors"
          :class="row.available
            ? 'border border-gray-200 text-gray-800 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-100 dark:hover:bg-gray-700'
            : 'bg-indigo-600 text-white shadow-sm hover:bg-indigo-700'"
          @click="toggleEditor(row)"
        >
          {{ editingProvider === row.provider ? t('actions.cancel') : row.available ? 'Edit credentials' : 'Configure' }}
        </button>
      </article>
    </div>

    <form
      v-if="editingRow"
      class="rounded-2xl border border-gray-200 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-800"
      @submit.prevent="save(editingRow)"
    >
      <header class="flex items-center gap-3 border-b border-gray-100 px-5 py-4 dark:border-gray-700">
        <div class="flex h-9 w-9 items-center justify-center rounded-lg border border-gray-100 bg-white dark:border-gray-600 dark:bg-gray-900">
          <component :is="logoFor(editingRow.provider)" class="h-5 w-5" />
        </div>
        <div class="min-w-0">
          <h4 class="text-sm font-semibold text-gray-900 dark:text-white">{{ editingRow.label }} credentials</h4>
          <p class="text-xs text-gray-500 dark:text-gray-400">Stored encrypted for this workspace.</p>
        </div>
      </header>

      <div class="grid grid-cols-1 gap-4 px-5 py-5 md:grid-cols-2">
        <label class="block">
          <span class="text-xs font-medium text-gray-700 dark:text-gray-300">Client ID</span>
          <input v-model="form.clientId" type="text" autocomplete="off" :class="inputClass" />
        </label>
        <label class="block">
          <span class="text-xs font-medium text-gray-700 dark:text-gray-300">Client Secret</span>
          <input
            v-model="form.clientSecret"
            type="password"
            autocomplete="new-password"
            :class="inputClass"
            :placeholder="editingRow.config?.hasClientSecret ? '•••••••• Saved — leave blank to keep' : ''"
          />
        </label>
        <label v-if="editingRow.provider === 'microsoft'" class="block md:col-span-2">
          <span class="text-xs font-medium text-gray-700 dark:text-gray-300">Tenant ID</span>
          <input v-model="form.tenantId" type="text" autocomplete="off" placeholder="common" :class="inputClass" />
        </label>
        <label class="block md:col-span-2">
          <span class="text-xs font-medium text-gray-700 dark:text-gray-300">Redirect URI</span>
          <input
            v-model="form.redirectUri"
            type="text"
            autocomplete="off"
            :placeholder="editingRow.config?.defaultRedirectUri || ''"
            :class="inputClass"
          />
        </label>
        <div
          v-if="editingRow.config?.defaultRedirectUri"
          class="flex items-center gap-3 rounded-lg border border-dashed border-gray-300 bg-gray-50 px-3 py-2.5 md:col-span-2 dark:border-gray-600 dark:bg-gray-900/50"
        >
          <div class="min-w-0 flex-1">
            <p class="text-[11px] font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
              Callback URL for the {{ editingRow.label }} developer console
            </p>
            <p class="mt-0.5 truncate font-mono text-xs text-gray-800 dark:text-gray-200">
              {{ editingRow.config.defaultRedirectUri }}
            </p>
          </div>
          <button
            type="button"
            class="shrink-0 rounded-md border border-gray-200 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
            @click="copyRedirectUri(editingRow.config.defaultRedirectUri)"
          >
            Copy
          </button>
        </div>
      </div>

      <footer class="flex justify-end gap-2 border-t border-gray-100 px-5 py-3.5 dark:border-gray-700">
        <button
          type="button"
          class="rounded-lg px-3.5 py-2 text-xs font-medium text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-700"
          @click="editingProvider = null"
        >
          {{ t('actions.cancel') }}
        </button>
        <button
          type="submit"
          class="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
          :disabled="saving"
        >
          {{ saving ? 'Saving…' : t('actions.save') }}
        </button>
      </footer>
    </form>
  </section>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import apiClient from '@/utils/apiClient';
import { useNotifications } from '@/composables/useNotifications';
import { useUserCalendarConnect } from '@/composables/useUserCalendarConnect';
import { CALENDAR_PROVIDER_LOGOS } from '@/components/events/calendarProviderLogos';

const PROVIDER_DESCRIPTIONS = {
  google: 'Google Calendar sync and auto-generated Google Meet links.',
  microsoft: 'Outlook Calendar sync and auto-generated Microsoft Teams links.',
  zoom: 'Auto-generated Zoom meeting links for virtual events.',
};

const inputClass =
  'mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 shadow-sm placeholder:text-gray-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-gray-600 dark:bg-gray-900 dark:text-white';

const { t } = useI18n();
const notifications = useNotifications();
const { fetchConnections } = useUserCalendarConnect();

const loading = ref(false);
const saving = ref(false);
const connectors = ref([]);
const editingProvider = ref(null);
const form = ref({ clientId: '', clientSecret: '', tenantId: '', redirectUri: '' });

const editingRow = computed(() => connectors.value.find((c) => c.provider === editingProvider.value) || null);

function logoFor(provider) {
  return CALENDAR_PROVIDER_LOGOS[provider] || CALENDAR_PROVIDER_LOGOS.google;
}

async function load() {
  loading.value = true;
  try {
    const rows = await fetchConnections();
    connectors.value = rows.filter((c) => Object.hasOwn(PROVIDER_DESCRIPTIONS, c.provider));
  } catch (err) {
    notifications.error(err?.message || 'Failed to load calendar providers');
    connectors.value = [];
  } finally {
    loading.value = false;
  }
}

function toggleEditor(row) {
  if (editingProvider.value === row.provider) {
    editingProvider.value = null;
    return;
  }
  editingProvider.value = row.provider;
  form.value = {
    clientId: row.config?.clientId || '',
    clientSecret: '',
    tenantId: row.config?.tenantId || '',
    redirectUri: row.config?.redirectUri || '',
  };
}

async function copyRedirectUri(value) {
  try {
    await navigator.clipboard.writeText(value);
    notifications.success('Callback URL copied');
  } catch {
    notifications.error('Copy failed');
  }
}

async function save(row) {
  saving.value = true;
  try {
    const payload = {
      clientId: form.value.clientId,
      redirectUri: form.value.redirectUri,
      ...(form.value.clientSecret ? { clientSecret: form.value.clientSecret } : {}),
      ...(row.provider === 'microsoft' ? { tenantId: form.value.tenantId } : {}),
    };
    const res = await apiClient.put(`/user/calendar-connections/${row.provider}/config`, payload);
    if (!res?.success) {
      notifications.error(res?.message || 'Failed to save configuration');
      return;
    }
    notifications.success(`${row.label} configuration saved`);
    editingProvider.value = null;
    await load();
  } catch (err) {
    notifications.error(err?.response?.data?.message || err?.message || 'Failed to save configuration');
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>
