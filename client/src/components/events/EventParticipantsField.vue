<template>
  <div class="space-y-4" data-field-key="participants">
    <!-- Contacts and Leads -->
    <div>
      <label :for="`${uid}-crm`" :class="labelClass">{{ t('events.participantsCrmLabel') }}</label>
      <div class="mt-1">
        <input
          :id="`${uid}-crm`"
          v-model="query"
          type="search"
          autocomplete="off"
          :class="inputClass"
          :placeholder="t('events.participantsCrmPlaceholder')"
          @keydown.enter.prevent
          @keydown.esc.stop="query = ''"
        />
        <ul
          v-if="query.trim().length >= 2 && !searching"
          class="mt-1 max-h-56 overflow-y-auto rounded-md bg-white dark:bg-gray-800 py-1 ring-1 ring-black/5 dark:ring-white/10"
        >
          <li v-if="searchFailed" class="px-3 py-2 text-sm text-red-600 dark:text-red-400">
            {{ t('events.participantsSearchFailed') }}
          </li>
          <li v-else-if="!results.length" class="px-3 py-2 text-sm text-gray-500 dark:text-gray-400">
            {{ t('events.participantsNoResults') }}
          </li>
          <li v-for="person in results" :key="person.personId">
            <button
              type="button"
              class="flex w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-gray-100 dark:hover:bg-gray-700 focus-visible:bg-gray-100 dark:focus-visible:bg-gray-700"
              @click="addPerson(person)"
            >
              <span class="min-w-0">
                <span class="block truncate text-sm text-gray-900 dark:text-white">{{ person.name || person.email }}</span>
                <span class="block truncate text-xs text-gray-500 dark:text-gray-400">
                  {{ [person.email || t('events.participantsNoEmail'), person.accountName].filter(Boolean).join(' · ') }}
                </span>
              </span>
              <span class="shrink-0 text-xs text-gray-500 dark:text-gray-400">{{ typeLabel(person.type) }}</span>
            </button>
          </li>
        </ul>
      </div>
      <ul v-if="crm.length" class="mt-2 flex flex-wrap gap-2">
        <li v-for="p in crm" :key="keyOf(p)" :class="chipClass">
          <span class="truncate">{{ p.name || p.email }}</span>
          <span class="text-xs opacity-70">{{ typeLabel(p.type) }}<template v-if="!p.email"> · {{ t('events.participantsNoEmail') }}</template><template v-else-if="p.rsvp"> · {{ rsvpLabel(p.rsvp) }}</template></span>
          <button type="button" :aria-label="t('events.participantsRemove', { name: p.name || p.email })" @click="remove(p)">
            <XMarkIcon class="h-4 w-4" aria-hidden="true" />
          </button>
        </li>
      </ul>
    </div>

    <!-- External emails -->
    <div>
      <label :for="`${uid}-ext`" :class="labelClass">{{ t('events.participantsExternalLabel') }}</label>
      <input
        :id="`${uid}-ext`"
        v-model="emailDraft"
        type="text"
        inputmode="email"
        autocomplete="off"
        :class="[inputClass, 'mt-1']"
        :placeholder="t('events.participantsExternalPlaceholder')"
        :aria-invalid="emailInvalid"
        @keydown.enter.prevent="addEmails"
        @keydown="onSeparator"
        @blur="addEmails"
        @input="emailInvalid = false"
      />
      <p v-if="emailInvalid" class="mt-1 text-sm text-red-600 dark:text-red-400">
        {{ t('events.participantsInvalidEmail') }}
      </p>
      <ul v-if="external.length" class="mt-2 flex flex-wrap gap-2">
        <li v-for="p in external" :key="keyOf(p)" :class="chipClass">
          <span class="truncate">{{ p.email }}</span>
          <span v-if="p.rsvp" class="text-xs opacity-70">{{ rsvpLabel(p.rsvp) }}</span>
          <button type="button" :aria-label="t('events.participantsRemove', { name: p.email })" @click="remove(p)">
            <XMarkIcon class="h-4 w-4" aria-hidden="true" />
          </button>
        </li>
      </ul>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { XMarkIcon } from '@heroicons/vue/20/solid';
import apiClient from '@/utils/apiClient';
import { rsvpLabelKey, type RsvpStatus } from '@/platform/events/participantRsvp';

type ParticipantType = 'contact' | 'lead' | 'external';

interface Participant {
  type: ParticipantType;
  personId?: string | null;
  email?: string;
  name?: string;
  rsvp?: RsvpStatus;
}

interface PersonResult extends Participant {
  personId: string;
  accountName: string;
}

interface PersonRow {
  _id: string;
  first_name?: string;
  last_name?: string;
  email?: string;
  organization?: { name?: string } | null;
  participations?: { SALES?: { role?: string } };
}

const props = defineProps<{ modelValue?: Participant[] }>();
const emit = defineEmits<{ 'update:modelValue': [value: Participant[]] }>();
const { t } = useI18n();
const uid = useId();

const labelClass = 'block text-sm font-medium text-gray-900 dark:text-white';
const inputClass =
  'block w-full rounded-md bg-gray-100 dark:bg-gray-700 px-3 py-2 text-base sm:text-sm text-gray-900 dark:text-white placeholder:text-gray-500 focus:outline-2 focus:-outline-offset-2 focus:outline-indigo-500';
const chipClass =
  'inline-flex max-w-full items-center gap-1.5 rounded-md bg-gray-100 dark:bg-gray-700 px-2 py-1 text-sm text-gray-900 dark:text-white';

const list = computed(() => (Array.isArray(props.modelValue) ? props.modelValue : []));
const crm = computed(() => list.value.filter((p) => p.type !== 'external'));
const external = computed(() => list.value.filter((p) => p.type === 'external'));

const keyOf = (p: Participant) => (p.personId ? `person:${p.personId}` : `email:${p.email}`);
const typeLabel = (type: ParticipantType) =>
  type === 'lead' ? t('events.participantsTypeLead') : t('events.participantsTypeContact');
const rsvpLabel = (status: RsvpStatus) => t(rsvpLabelKey(status));
const remove = (p: Participant) => emit('update:modelValue', list.value.filter((x) => keyOf(x) !== keyOf(p)));

const query = ref('');
const results = ref<PersonResult[]>([]);
const searching = ref(false);
const searchFailed = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
let requestSeq = 0;

watch(query, (value) => {
  clearTimeout(timer);
  const term = value.trim();
  const seq = ++requestSeq;
  searching.value = term.length >= 2;
  if (!searching.value) return;
  timer = setTimeout(async () => {
    try {
      const response = await apiClient.get('/people', { params: { search: term, limit: 10 } });
      if (seq !== requestSeq) return;
      const taken = new Set(list.value.map(keyOf));
      results.value = ((response?.data || []) as PersonRow[])
        .map((row): PersonResult => ({
          type: row.participations?.SALES?.role === 'Lead' ? 'lead' : 'contact',
          personId: String(row._id),
          email: row.email || '',
          name: [row.first_name, row.last_name].filter(Boolean).join(' '),
          accountName: row.organization?.name || ''
        }))
        .filter((person) => !taken.has(keyOf(person)));
      searchFailed.value = false;
    } catch {
      if (seq !== requestSeq) return;
      searchFailed.value = true;
    }
    searching.value = false;
  }, 300);
});
onBeforeUnmount(() => clearTimeout(timer));

function addPerson({ type, personId, email, name }: PersonResult) {
  emit('update:modelValue', [...list.value, { type, personId, email, name }]);
  query.value = '';
}

const emailDraft = ref('');
const emailInvalid = ref(false);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function onSeparator(event: KeyboardEvent) {
  if (event.key !== ',' && event.key !== ';') return;
  event.preventDefault();
  addEmails();
}

/** Accepts one or a pasted list of addresses; invalid ones stay in the input. */
function addEmails() {
  const parts = emailDraft.value.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!parts.length) return;
  const taken = new Set(list.value.map((p) => (p.email || '').toLowerCase()));
  const added: Participant[] = [];
  const invalid: string[] = [];
  for (const email of parts) {
    if (!EMAIL_RE.test(email)) invalid.push(email);
    else if (!taken.has(email)) {
      taken.add(email);
      added.push({ type: 'external', email });
    }
  }
  if (added.length) emit('update:modelValue', [...list.value, ...added]);
  emailDraft.value = invalid.join(', ');
  emailInvalid.value = invalid.length > 0;
}
</script>
