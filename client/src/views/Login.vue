<script setup>
defineOptions({ name: 'LoginView' });
import { computed, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import AuthPageShell from '@/components/AuthPageShell.vue';
import LoginForm from '@/components/LoginForm.vue';

const { t } = useI18n();

const isSettling = ref(false);
const showSlowHint = ref(false);
let slowHintTimer = null;

watch(isSettling, (settling) => {
  if (slowHintTimer) {
    clearTimeout(slowHintTimer);
    slowHintTimer = null;
  }
  showSlowHint.value = false;
  if (settling) {
    slowHintTimer = setTimeout(() => {
      showSlowHint.value = true;
    }, 1600);
  }
});

onUnmounted(() => {
  if (slowHintTimer) clearTimeout(slowHintTimer);
});

const onSettling = (value) => {
  isSettling.value = Boolean(value);
};

const headingClass = computed(
  () =>
    'auth-display mt-0 text-center text-[1.75rem] font-extrabold tracking-[-0.03em] text-[#1a1f36] dark:text-white sm:text-[2rem]',
);
</script>

<template>
  <AuthPageShell :settling="isSettling" header-action="trial">
    <div class="w-full max-w-md">
      <div
        class="rounded-2xl bg-white px-6 py-8 shadow-[0_24px_60px_-32px_rgba(26,31,54,0.35)] ring-1 ring-[#1a1f36]/10 dark:bg-[#15192b] dark:ring-white/10 sm:px-8"
      >
        <div v-if="!isSettling" class="mb-8 text-center">
          <h1 :class="headingClass">
            {{ t('auth.signInTitle') }}
          </h1>
          <p class="mt-3 text-sm leading-6 text-[#1a1f36]/70 dark:text-white/65">
            {{ t('auth.signInSubtitle') }}
          </p>
        </div>

        <div
          v-if="isSettling"
          class="flex flex-col items-center py-6"
          role="status"
          aria-live="polite"
          aria-busy="true"
        >
          <p class="text-sm font-medium tracking-tight text-[#1a1f36] dark:text-white">
            {{ t('auth.signingYouIn') }}
          </p>
          <p
            class="mt-1.5 min-h-4 text-center text-xs text-[#6b6875] transition-opacity duration-500 dark:text-white/50"
            :class="showSlowHint ? 'opacity-100' : 'opacity-0'"
          >
            {{ t('auth.signingYouInSlow') }}
          </p>
          <div
            class="mt-7 h-[2px] w-36 overflow-hidden rounded-full bg-[#1a1f36]/10 dark:bg-white/15"
            aria-hidden="true"
          >
            <div class="login-indeterminate-bar h-full w-1/2 rounded-full bg-[#4f46e5]" />
          </div>
        </div>

        <LoginForm @settling="onSettling" />
      </div>

      <p
        v-if="!isSettling"
        class="mt-8 text-center text-sm text-[#1a1f36]/65 dark:text-white/60"
      >
        {{ t('auth.noAccount') }}
        {{ ' ' }}
        <router-link to="/start-trial" class="font-semibold text-[#4f46e5] hover:text-[#4338ca] dark:text-[#a5b4fc] dark:hover:text-white">
          {{ t('auth.requestDemo') }}
        </router-link>
      </p>
    </div>
  </AuthPageShell>
</template>

<style scoped>
.auth-display {
  font-family: 'Bricolage Grotesque', InterVariable, ui-sans-serif, system-ui, sans-serif;
}

@keyframes login-indeterminate {
  0% {
    transform: translateX(-120%);
  }
  100% {
    transform: translateX(240%);
  }
}

.login-indeterminate-bar {
  animation: login-indeterminate 1.15s cubic-bezier(0.4, 0, 0.2, 1) infinite;
}

@media (prefers-reduced-motion: reduce) {
  .login-indeterminate-bar {
    animation: none;
    width: 40%;
    margin-inline: auto;
    opacity: 0.7;
  }
}
</style>
