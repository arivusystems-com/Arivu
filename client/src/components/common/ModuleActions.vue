<template>
  <div class="flex flex-nowrap items-center gap-2">
    <!-- Create Button -->
    <PermissionButton
      v-if="showCreate"
      :module="module"
      action="create"
      variant="primary"
      size="compact"
      icon-only-mobile
      icon="plus"
      icon-class="w-4 h-4"
      :title="createLabel"
      @click="$emit('create')"
    >
      <span class="hidden sm:inline">{{ createLabel }}</span>
    </PermissionButton>

    <!-- More Actions (Import/Export/Module Settings) Dropdown -->
    <Menu v-if="hasMenuActions" as="div" class="relative">
      <MenuButton
        class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors bg-white border border-gray-200 dark:border-0 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 cursor-pointer focus:outline-none"
        :aria-label="t('common.moreActions')"
      >
        <EllipsisVerticalIcon class="w-4 h-4" />
      </MenuButton>
      <Transition
        enter-active-class="transition ease-out duration-100"
        enter-from-class="transform opacity-0 scale-95"
        enter-to-class="transform opacity-100 scale-100"
        leave-active-class="transition ease-in duration-75"
        leave-from-class="transform opacity-100 scale-100"
        leave-to-class="transform opacity-0 scale-95"
      >
        <MenuItems class="absolute right-0 z-50 mt-2 w-56 origin-top-right rounded-lg bg-white dark:bg-gray-800 shadow-lg ring-1 ring-black/5 dark:ring-white/10 focus:outline-none">
          <div class="py-1">
            <MenuItem v-if="canShowImport" v-slot="{ active }">
              <button
                @click="$emit('import')"
                :class="[
                  active ? 'bg-gray-100 dark:bg-gray-700' : '',
                  'flex w-full items-center gap-2 px-4 py-2 text-sm text-gray-700 dark:text-gray-300'
                ]"
              >
                <ArrowDownTrayIcon class="w-4 h-4 shrink-0" />
                {{ t('common.importData') }}
              </button>
            </MenuItem>
            <MenuItem v-if="canShowExport" v-slot="{ active }">
              <button
                @click="$emit('export')"
                :class="[
                  active ? 'bg-gray-100 dark:bg-gray-700' : '',
                  'flex w-full items-center gap-2 px-4 py-2 text-sm text-gray-700 dark:text-gray-300'
                ]"
              >
                <ArrowUpTrayIcon class="w-4 h-4 shrink-0" />
                {{ t('common.exportData') }}
              </button>
            </MenuItem>
            <div
              v-if="canShowModuleSettings && (canShowImport || canShowExport)"
              class="my-1 border-t border-gray-100 dark:border-gray-700"
            />
            <MenuItem v-if="canShowModuleSettings" v-slot="{ active }">
              <button
                @click="navigateToModuleSettings"
                :class="[
                  active ? 'bg-gray-100 dark:bg-gray-700' : '',
                  'flex w-full items-center gap-2 px-4 py-2 text-sm text-gray-700 dark:text-gray-300'
                ]"
              >
                <Cog6ToothIcon class="w-4 h-4 shrink-0" />
                {{ t('common.moduleFieldsAndLayout') }}
              </button>
            </MenuItem>
          </div>
        </MenuItems>
      </Transition>
    </Menu>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { Menu, MenuButton, MenuItem, MenuItems } from '@headlessui/vue';
import { EllipsisVerticalIcon, ArrowDownTrayIcon, ArrowUpTrayIcon, Cog6ToothIcon } from '@heroicons/vue/24/outline';
import PermissionButton from './PermissionButton.vue';
import { useAuthStore } from '@/stores/authRegistry';
import { canAccessSettingsTab } from '@/utils/settingsTabAccess';
import { isInventorySchemaModuleKey } from '@/utils/inventoryWorkbenchNav';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
const router = useRouter();

const CORE_MODULE_SETTINGS_KEYS = {
  people: 'PEOPLE',
  organizations: 'ORGANIZATIONS',
  tasks: 'TASKS',
  events: 'EVENTS',
  forms: 'FORMS',
  items: 'ITEMS',
  quotes: 'QUOTES',
  sales_orders: 'SALES_ORDERS',
  'sales-orders': 'SALES_ORDERS',
  invoices: 'INVOICES',
  payments: 'PAYMENTS',
  documents: 'DOCUMENTS',
};

const NON_SCHEMA_MODULES = new Set([
  'groups',
  'campaigns',
  'analytics',
  'reports',
  'dashboards',
  'widgets',
  'imports',
  'templates',
  'responses',
  'audiences',
  'users',
  'roles',
  'processes',
]);

const props = defineProps({
  module: {
    type: String,
    required: true
  },
  createLabel: {
    type: String,
    default: 'New'
  },
  showCreate: {
    type: Boolean,
    default: true
  },
  showImport: {
    type: Boolean,
    default: true
  },
  showExport: {
    type: Boolean,
    default: true
  },
  showModuleSettings: {
    type: Boolean,
    default: true
  }
});

defineEmits(['create', 'import', 'export']);

const authStore = useAuthStore();
const canImport = computed(() => authStore.can(props.module, 'create'));
const canExport = computed(() => authStore.can(props.module, 'exportData'));
const canShowImport = computed(() => props.showImport && canImport.value);
const canShowExport = computed(() => props.showExport && canExport.value);

const settingsAccessCtx = computed(() => ({
  isOwner: !!authStore.user?.isOwner,
  role: authStore.user?.role,
  permissions: authStore.user?.permissions,
  entitledAddons: authStore.user?.entitledAddons || null,
  inventoryEnabled: authStore.inventoryEnabled === true,
  userType: authStore.user?.userType,
}));

const moduleSettingsTarget = computed(() => {
  if (!props.showModuleSettings) return null;
  const rawKey = String(props.module || '').trim();
  const normalizedKey = rawKey.toLowerCase();
  if (!normalizedKey || NON_SCHEMA_MODULES.has(normalizedKey)) return null;

  const coreKey = CORE_MODULE_SETTINGS_KEYS[normalizedKey];
  if (coreKey) {
    if (!canAccessSettingsTab('core-modules', settingsAccessCtx.value)) return null;
    return { path: '/settings', query: { tab: 'core-modules', moduleKey: coreKey } };
  }

  if (!canAccessSettingsTab('applications', settingsAccessCtx.value)) return null;

  if (['cases', 'ticket', 'tickets'].includes(normalizedKey)) {
    if (!authStore.hasAppAccess('HELPDESK')) return null;
    return { path: '/settings', query: { tab: 'applications', app: 'helpdesk', config: 'schema', module: 'cases' } };
  }

  if (isInventorySchemaModuleKey(normalizedKey)) {
    if (!authStore.hasAppAccess('INVENTORY')) return null;
    return { path: '/settings', query: { tab: 'applications', app: 'inventory', config: 'schema', module: normalizedKey } };
  }

  if (!authStore.hasAppAccess('SALES')) return null;
  return { path: '/settings', query: { tab: 'applications', app: 'sales', config: 'schema', module: rawKey } };
});

const canShowModuleSettings = computed(() => Boolean(moduleSettingsTarget.value));

const hasMenuActions = computed(() => {
  return canShowImport.value || canShowExport.value || canShowModuleSettings.value;
});

const navigateToModuleSettings = () => {
  if (!moduleSettingsTarget.value) return;
  router.push(moduleSettingsTarget.value);
};
</script>

