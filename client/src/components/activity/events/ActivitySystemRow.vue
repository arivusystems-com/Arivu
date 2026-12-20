<template>
  <div class="flex items-start gap-2.5 px-2 py-0.5 text-[13px] text-gray-500 dark:text-slate-400 max-[480px]:flex-wrap max-[480px]:gap-x-2.5 max-[480px]:gap-y-1.5">
    <span class="h-1 w-1 mt-[0.45rem] rounded-full bg-slate-400 dark:bg-slate-500 shrink-0" aria-hidden="true"></span>
    <div class="flex-1 min-w-0 space-y-1.5">
      <template v-if="ui.isFieldChangeSystemEvent(event)">
        <div class="flex items-start justify-between gap-2 max-[480px]:flex-wrap max-[480px]:gap-y-1">
          <p class="text-[12px] leading-[1.4] text-gray-500 dark:text-slate-400">
            <template v-if="isMassEdit">
              <span class="font-semibold text-gray-900 dark:text-white">{{ t('records.activityMassEditPerformedBy', { name: ui.getSystemEventActorLabel(event) }) }}</span>
            </template>
            <template v-else>
              <span>{{ ui.getSystemEventActorLabel(event) }}</span>
              <span>{{ t('records.activitySystemChanged') }}</span>
              <span class="font-semibold text-gray-900 dark:text-white">{{ ui.getSystemEventFieldLabel(event) }}</span>
            </template>
          </p>
          <span
            v-if="event.createdAt"
            class="ml-auto whitespace-nowrap text-[12px] text-gray-400 dark:text-slate-500 cursor-help"
            :title="ui.formatFullTimestamp(event.createdAt)"
            @pointerup="ui.handleTimestampPointerUp($event, event.createdAt)"
          >
            {{ ui.formatRelativeActivityTime(event.createdAt) }}
          </span>
        </div>
        <!-- Tags field: show colored chips instead of raw JSON -->
        <p
          v-if="!hasDescriptionDiff && isTagsFieldChange"
          class="text-[12px] leading-[1.4] text-gray-700 dark:text-gray-300"
        >
          <span class="mr-1">{{ t('records.activitySystemChangedTo', { field: ui.getSystemEventFieldLabel(event) }) }}</span>
          <span v-if="parsedToTags.length > 0" class="inline-flex flex-wrap gap-1 align-middle">
            <span
              v-for="(tagName, i) in parsedToTags"
              :key="i"
              :class="['inline-block text-xs px-2 py-0.5 rounded', (ui.getTagChipClass && ui.getTagChipClass(tagName)) || 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200']"
            >
              {{ tagName }}
            </span>
          </span>
          <span v-else class="text-gray-500 dark:text-gray-400">—</span>
        </p>
        <p
          v-else-if="!hasDescriptionDiff"
          class="text-[12px] leading-[1.4] text-gray-700 dark:text-gray-300"
        >
          {{ t('records.activitySystemChangedFromTo', {
            field: ui.getSystemEventFieldLabel(event),
            from: ui.getSystemEventFromValue(event),
            to: ui.getSystemEventToValue(event)
          }) }}
        </p>
      </template>
      <p v-else class="text-[12px] leading-[1.4] text-gray-500 dark:text-slate-400">
        {{ ui.getSystemEventMessage(event) }}
        <a v-if="event.showMore" href="#" @click.prevent="ui.handleShowMore(event)" class="ml-1 text-xs text-indigo-600 dark:text-indigo-400 hover:underline">{{ t('records.activitySystemRowShowMore') }}</a>
      </p>
      <div
        v-if="compareLink || revisionNumber || riskLevel"
        class="flex flex-wrap items-center gap-2 text-[12px]"
      >
        <span v-if="revisionNumber" class="rounded bg-gray-100 px-1.5 py-0.5 text-gray-600 dark:bg-gray-800 dark:text-gray-300">
          Rev {{ revisionNumber }}
        </span>
        <span v-if="riskLevel" :class="riskClass">
          {{ riskLabel }}
        </span>
        <a
          v-if="compareLink"
          :href="compareLink"
          class="font-medium text-indigo-600 hover:underline dark:text-indigo-400"
        >
          {{ t('records.activitySystemReviewChanges') }}
        </a>
      </div>
      <div
        v-if="event.descriptionDiffHtml"
        class="activity-description-diff rounded-md border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800/50 px-3 py-2 text-[13px] leading-[1.55] text-gray-800 dark:text-gray-200 break-words"
        v-html="event.descriptionDiffHtml"
        @click="handleRichHtmlClick"
      />
      <div
        v-if="descriptionImageChanges.length"
        class="space-y-1.5"
      >
        <div
          v-for="(change, index) in descriptionImageChanges"
          :key="`${change.type}-${change.src}-${index}`"
          class="flex items-center gap-2.5 rounded-md border border-gray-200 dark:border-gray-600 bg-gray-50/50 dark:bg-gray-800/50 px-2.5 py-2"
        >
          <button
            type="button"
            class="shrink-0 rounded border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-900 overflow-hidden cursor-zoom-in"
            @click="openImagePreview(resolveImageSrc(change.src))"
          >
            <img
              :src="resolveImageSrc(change.src)"
              :alt="imageChangeLabel(change.type)"
              class="h-12 w-12 object-cover"
            >
          </button>
          <span
            :class="[
              'text-[12px] font-medium',
              change.type === 'added'
                ? 'text-green-700 dark:text-green-300'
                : 'text-red-700 dark:text-red-300'
            ]"
          >
            {{ imageChangeLabel(change.type) }}
          </span>
        </div>
      </div>
    </div>
    <span
      v-if="event.createdAt && !ui.isFieldChangeSystemEvent(event)"
      class="ml-auto pl-2 whitespace-nowrap text-[12px] text-gray-400 dark:text-slate-500 max-[480px]:ml-4 max-[480px]:pl-0 self-start cursor-help"
      :title="ui.formatFullTimestamp(event.createdAt)"
      @pointerup="ui.handleTimestampPointerUp($event, event.createdAt)"
    >
      {{ ui.formatRelativeActivityTime(event.createdAt) }}
    </span>
  </div>

  <RichDescriptionImageLightbox
    :open="showImagePreview"
    :src="previewImageSrc"
    @close="closeImagePreview"
  />
</template>

<script setup>
import { useI18n } from 'vue-i18n';
import { computed } from 'vue';
import { useRichDescriptionImagePreview } from '@/composables/useRichDescriptionImagePreview';
import RichDescriptionImageLightbox from '@/components/common/RichDescriptionImageLightbox.vue';
import { resolveAssetDownloadUrl } from '@/modules/template/composables/useCompanyLogoAsset';

const props = defineProps({
  event: { type: Object, required: true },
  ui: { type: Object, required: true }
});

const { t } = useI18n();
const {
  showImagePreview,
  previewImageSrc,
  closeImagePreview,
  openImagePreview,
  handleRichHtmlClick
} = useRichDescriptionImagePreview();

const details = computed(() => props.event?.payload?.details || props.event?.details || {});
const isMassEdit = computed(() => {
  const source = String(details.value?.source || '').toLowerCase();
  return source === 'mass_edit' || source === 'mass-edit' || source === 'bulk_update';
});
const isTagsFieldChange = computed(() => String(details.value?.field || '').toLowerCase() === 'tags');
const descriptionImageChanges = computed(() => {
  const changes = props.event?.descriptionImageChanges;
  return Array.isArray(changes) ? changes.filter((item) => item?.src && (item.type === 'added' || item.type === 'removed')) : [];
});
const hasDescriptionDiff = computed(() =>
  Boolean(props.event?.descriptionDiffHtml) || descriptionImageChanges.value.length > 0
);
const compareLink = computed(() => details.value?.compareLink || '');
const revisionNumber = computed(() => details.value?.revisionNumber || details.value?.toRevision || null);
const riskLevel = computed(() => details.value?.riskLevel || '');
const riskLabel = computed(() => {
  const value = String(riskLevel.value || '').toLowerCase();
  if (value === 'high') return 'High risk';
  if (value === 'medium') return 'Medium risk';
  if (value === 'low') return 'Low risk';
  return '';
});
const riskClass = computed(() => {
  const value = String(riskLevel.value || '').toLowerCase();
  const base = 'rounded px-1.5 py-0.5';
  if (value === 'high') return `${base} bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-200`;
  if (value === 'medium') return `${base} bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-200`;
  return `${base} bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-200`;
});

function resolveImageSrc(src) {
  return resolveAssetDownloadUrl(src) || src;
}

function imageChangeLabel(type) {
  return type === 'removed'
    ? t('records.activityDescriptionImageRemoved')
    : t('records.activityDescriptionImageAdded');
}

function parseTagsFromValue(value) {
  if (value == null || value === '' || value === 'Empty') return [];
  // Already an array (e.g. from event.details.to stored as array)
  if (Array.isArray(value)) {
    return value.map((t) => (t && typeof t === 'object' ? (t.name || t.label || t) : String(t))).filter(Boolean);
  }
  const s = typeof value === 'string' ? value.trim() : String(value);
  if (!s) return [];
  try {
    const parsed = JSON.parse(s);
    return Array.isArray(parsed) ? parsed.map((t) => (t && typeof t === 'object' ? (t.name || t.label || t) : String(t))).filter(Boolean) : [];
  } catch {
    // Task (and some) APIs store tags as comma-separated string
    return s.split(',').map((t) => t.trim()).filter(Boolean);
  }
}

const parsedToTags = computed(() => {
  const details = props.event?.payload?.details || props.event?.details || {};
  const rawTo = details.to ?? details.newValue;
  if (Array.isArray(rawTo)) return parseTagsFromValue(rawTo);
  if (props.ui.getSystemEventToValue) {
    const toStr = props.ui.getSystemEventToValue(props.event);
    return parseTagsFromValue(toStr);
  }
  return parseTagsFromValue(rawTo);
});
</script>

<style scoped>
.activity-description-diff :deep(p) { margin: 0.25rem 0; }
.activity-description-diff :deep(h1) { font-size: 1.125rem; font-weight: 600; margin: 0.5rem 0 0.25rem; }
.activity-description-diff :deep(h2) { font-size: 1rem; font-weight: 600; margin: 0.5rem 0 0.25rem; }
.activity-description-diff :deep(h3) { font-size: 0.875rem; font-weight: 600; margin: 0.5rem 0 0.25rem; }
.activity-description-diff :deep(strong) { font-weight: 600; }
.activity-description-diff :deep(em) { font-style: italic; }
.activity-description-diff :deep(u) { text-decoration: underline; }
.activity-description-diff :deep(a) { color: rgb(79 70 229); text-decoration: underline; }
.activity-description-diff :deep(ul) { list-style: disc; padding-left: 1.25rem; margin: 0.25rem 0; }
.activity-description-diff :deep(ol) { list-style: decimal; padding-left: 1.25rem; margin: 0.25rem 0; }
.activity-description-diff :deep(li > p) { margin: 0; }
.activity-description-diff :deep(blockquote) { border-left: 3px solid rgb(209 213 219); padding-left: 0.75rem; color: rgb(107 114 128); }
.activity-description-diff :deep(pre) { background: rgb(243 244 246); border-radius: 0.375rem; padding: 0.5rem; overflow-x: auto; }
.activity-description-diff :deep(img) { max-width: 100%; height: auto; border-radius: 0.375rem; margin: 0.25rem 0; cursor: zoom-in; }
.activity-description-diff :deep(img[data-width="25%"]) { width: 25%; }
.activity-description-diff :deep(img[data-width="50%"]) { width: 50%; }
.activity-description-diff :deep(img[data-width="75%"]) { width: 75%; }

.activity-description-diff :deep(.diff-added) { background: rgb(220 252 231); border-radius: 0.25rem; box-shadow: -3px 0 0 rgb(34 197 94); }
.activity-description-diff :deep(.diff-removed) { background: rgb(254 226 226); border-radius: 0.25rem; box-shadow: -3px 0 0 rgb(239 68 68); text-decoration: line-through; opacity: 0.8; }
.activity-description-diff :deep(img.diff-added) { outline: 3px solid rgb(34 197 94); box-shadow: none; }
.activity-description-diff :deep(img.diff-removed) { outline: 3px solid rgb(239 68 68); box-shadow: none; opacity: 0.5; }
.activity-description-diff :deep(ins) { background: rgb(220 252 231); color: rgb(22 101 52); text-decoration: none; }
.activity-description-diff :deep(del) { background: rgb(254 226 226); color: rgb(153 27 27); text-decoration: line-through; }

:global(.dark) .activity-description-diff :deep(.diff-added),
:global(.dark) .activity-description-diff :deep(ins) { background: rgb(20 83 45 / 0.4); color: rgb(187 247 208); }
:global(.dark) .activity-description-diff :deep(.diff-removed),
:global(.dark) .activity-description-diff :deep(del) { background: rgb(127 29 29 / 0.4); color: rgb(254 202 202); }
:global(.dark) .activity-description-diff :deep(pre) { background: rgb(31 41 55); }
</style>
