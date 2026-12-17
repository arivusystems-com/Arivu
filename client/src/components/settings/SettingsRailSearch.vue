<template>
  <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" @focusout="onFocusOut">
    <div v-if="visible" class="shrink-0 px-2 pt-2">
      <div class="relative">
        <MagnifyingGlassIcon
          class="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400"
          aria-hidden="true"
        />
        <input
          ref="inputRef"
          v-model="query"
          type="text"
          role="combobox"
          aria-autocomplete="list"
          :aria-expanded="isSearching"
          :aria-controls="listId"
          :aria-activedescendant="activeDescendant"
          :aria-label="t('settings.searchPlaceholder')"
          class="h-8 w-full rounded-lg border border-neutral-200 bg-white pl-7 pr-7 text-[0.8125rem] text-neutral-900 outline-none placeholder:text-neutral-400 focus:border-primary-400 focus:ring-2 focus:ring-primary-100 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:focus:border-primary-500 dark:focus:ring-primary-900/40"
          :placeholder="t('settings.searchPlaceholder')"
          autocomplete="off"
          @focus="focused = true"
          @blur="focused = false"
          @keydown.down.prevent="move(1)"
          @keydown.up.prevent="move(-1)"
          @keydown.enter.prevent="selectActive"
          @keydown.esc.prevent="reset"
        />
        <button
          v-if="query"
          type="button"
          class="absolute right-1 top-1/2 -translate-y-1/2 rounded p-0.5 text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200"
          :aria-label="t('settings.searchClear')"
          @mousedown.prevent
          @click="clearQuery"
        >
          <XMarkIcon class="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <kbd
          v-else
          class="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 rounded border border-neutral-200 px-1 py-0.5 text-[0.65rem] leading-none text-neutral-500 dark:border-neutral-600"
          aria-hidden="true"
        >/</kbd>
      </div>
    </div>
    <div v-else class="flex w-[3.5rem] shrink-0 justify-center py-1">
      <button
        type="button"
        class="rounded-lg p-1.5 text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-700 dark:text-gray-400 dark:hover:bg-white/5 dark:hover:text-gray-200"
        :title="t('settings.searchPlaceholder')"
        :aria-label="t('settings.searchPlaceholder')"
        @click="emit('expand')"
      >
        <MagnifyingGlassIcon class="h-5 w-5" aria-hidden="true" />
      </button>
    </div>

    <div
      v-if="visible && isSearching"
      ref="listRef"
      class="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-[0.5rem] py-2"
    >
      <ul :id="listId" class="min-w-0 space-y-0.5" role="listbox" :aria-label="t('settings.searchResults')">
        <li v-if="!hits.length" class="px-2 py-3 text-center text-[0.75rem] leading-tight text-neutral-500 dark:text-neutral-400">
          {{ t('settings.searchEmpty') }}
        </li>
        <li
          v-for="(hit, idx) in hits"
          :id="optionId(hit.id)"
          :key="hit.id"
          role="option"
          :aria-selected="idx === activeIndex"
          :ref="(el) => bindActiveOption(idx, el)"
        >
          <button
            type="button"
            :class="hitClass(idx === activeIndex)"
            :title="hitTitle(hit)"
            @mouseenter="activeIndex = idx"
            @mousedown.prevent
            @click="navigate(hit)"
          >
            <span class="block w-full min-w-0 truncate text-[0.875rem] leading-tight">
              <span v-if="hit.parentLabel" class="text-neutral-500 dark:text-neutral-400">{{ hit.parentLabel }} · </span>{{ hit.label }}
            </span>
          </button>
        </li>
      </ul>
    </div>
    <div v-show="!(visible && isSearching)" class="flex min-h-0 flex-1 flex-col">
      <slot />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { isNavigationFailure, NavigationFailureType, useRouter } from 'vue-router';
import { MagnifyingGlassIcon, XMarkIcon } from '@heroicons/vue/24/outline';
import { useRecentSettingsTabs } from '@/composables/useRecentSettingsTabs';
import {
  SETTINGS_RAIL_ITEM_ACTIVE_CLASS,
  SETTINGS_RAIL_ITEM_INACTIVE_CLASS,
} from '@/components/settings/settingsSaveBar';
import {
  getAccessibleSettingsCatalog,
  searchSettingsCatalog,
  type SettingsAccessContext,
  type SettingsSearchHit,
} from '@/utils/settingsCatalog';

const props = defineProps<{
  visible: boolean;
  accessCtx: SettingsAccessContext;
}>();

const emit = defineEmits<{
  expand: [];
  engaged: [active: boolean];
  navigated: [];
}>();

const { t } = useI18n();
const router = useRouter();
const { record } = useRecentSettingsTabs();

const listId = useId();
const query = ref('');
const focused = ref(false);
const activeIndex = ref(0);
const inputRef = ref<HTMLInputElement | null>(null);
const listRef = ref<HTMLElement | null>(null);
const activeOptionRef = ref<HTMLElement | null>(null);

const catalog = computed(() => getAccessibleSettingsCatalog(props.accessCtx));
const isSearching = computed(() => query.value.trim().length > 0);
const engaged = computed(() => focused.value || isSearching.value);
const hits = computed(() => (
  isSearching.value ? searchSettingsCatalog(query.value, catalog.value, t) : []
));
const activeDescendant = computed(() => {
  const hit = hits.value[activeIndex.value];
  return isSearching.value && hit ? optionId(hit.id) : undefined;
});

watch(hits, () => {
  activeIndex.value = 0;
});

watch(engaged, (active) => {
  emit('engaged', active);
});

watch(activeIndex, async () => {
  await nextTick();
  const list = listRef.value;
  const option = activeOptionRef.value;
  if (!list || !option) return;
  const listRect = list.getBoundingClientRect();
  const optionRect = option.getBoundingClientRect();
  if (optionRect.top < listRect.top) {
    list.scrollTop -= listRect.top - optionRect.top;
  } else if (optionRect.bottom > listRect.bottom) {
    list.scrollTop += optionRect.bottom - listRect.bottom;
  }
});

watch(
  () => props.visible,
  (shown) => {
    if (!shown) reset();
  }
);

function optionId(id: string): string {
  return `${listId}-opt-${id}`;
}

function hitTitle(hit: SettingsSearchHit): string {
  return hit.parentLabel ? `${hit.parentLabel} · ${hit.label}` : hit.label;
}

function hitClass(active: boolean): string[] {
  return [
    'flex w-full min-w-0 items-center overflow-hidden rounded-lg px-[0.5rem] py-1.5 text-left transition-colors',
    active ? SETTINGS_RAIL_ITEM_ACTIVE_CLASS : SETTINGS_RAIL_ITEM_INACTIVE_CLASS,
  ];
}

function bindActiveOption(idx: number, el: unknown): void {
  if (idx !== activeIndex.value) return;
  activeOptionRef.value = el instanceof HTMLElement ? el : null;
}

function move(delta: number): void {
  const len = hits.value.length;
  if (!len) return;
  activeIndex.value = (activeIndex.value + delta + len) % len;
}

function selectActive(): void {
  const hit = hits.value[activeIndex.value];
  if (hit) navigate(hit);
}

async function navigate(hit: SettingsSearchHit): Promise<void> {
  if (!hit.route) return;
  const result = await router.push(hit.route);
  if (isNavigationFailure(result) && !isNavigationFailure(result, NavigationFailureType.duplicated)) return;
  record(hit.id);
  reset();
  emit('navigated');
}

function onFocusOut(event: FocusEvent): void {
  const root = event.currentTarget;
  const next = event.relatedTarget;
  if (!(root instanceof HTMLElement)) return;
  if (next instanceof Node && root.contains(next)) return;
  if (!engaged.value) return;
  reset();
}

function clearQuery(): void {
  query.value = '';
  activeIndex.value = 0;
  inputRef.value?.focus();
}

function reset(): void {
  query.value = '';
  focused.value = false;
  activeIndex.value = 0;
  inputRef.value?.blur();
}

function focus(): void {
  inputRef.value?.focus();
}

defineExpose({ focus, reset });
</script>
