<script setup>
import { computed, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { useColorMode } from '@/composables/useColorMode';

const props = defineProps({
  settling: {
    type: Boolean,
    default: false,
  },
  headerAction: {
    type: String,
    default: 'trial',
    validator: (value) => value === 'trial' || value === 'login',
  },
});

const { t } = useI18n();
const { colorMode } = useColorMode();

const isDarkUi = computed(
  () =>
    colorMode.value === 'dark' ||
    (colorMode.value === 'system' &&
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches),
);

const brandLogoSrc = computed(() =>
  isDarkUi.value ? '/assets/logo/Logo_word_light.svg' : '/assets/logo/Logo_word_dark.svg',
);

onMounted(() => {
  if (typeof document === 'undefined') return;
  if (document.getElementById('arivu-display-font')) return;
  const preconnect = document.createElement('link');
  preconnect.rel = 'preconnect';
  preconnect.href = 'https://fonts.googleapis.com';
  document.head.appendChild(preconnect);
  const preconnectStatic = document.createElement('link');
  preconnectStatic.rel = 'preconnect';
  preconnectStatic.href = 'https://fonts.gstatic.com';
  preconnectStatic.crossOrigin = 'anonymous';
  document.head.appendChild(preconnectStatic);
  const link = document.createElement('link');
  link.id = 'arivu-display-font';
  link.rel = 'stylesheet';
  link.href = 'https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,700;12..96,800&display=swap';
  document.head.appendChild(link);
});
</script>

<template>
  <div
    class="auth-page-shell relative isolate flex h-full min-h-dvh flex-col overflow-y-auto bg-[#f6f7fc] text-[#1a1f36] dark:bg-[#0f1226] dark:text-white"
  >
    <div class="pointer-events-none absolute inset-0 -z-10 overflow-hidden" aria-hidden="true">
      <div class="absolute -left-24 -top-10 size-[18rem] rounded-full bg-[#4f46e5]/25 blur-[90px] sm:-left-32 sm:size-[32rem] sm:bg-[#4f46e5]/30 sm:blur-[110px] dark:bg-[#4f46e5]/20" />
      <div class="absolute -right-20 top-28 size-[16rem] rounded-full bg-[#ff4d8d]/20 blur-[90px] sm:right-[-6rem] sm:size-[28rem] sm:bg-[#ff4d8d]/25 sm:blur-[110px] dark:bg-[#ff4d8d]/15" />
      <div class="absolute bottom-[-5rem] left-1/4 hidden size-[26rem] rounded-full bg-[#ff9f1c]/20 blur-[110px] sm:block dark:bg-[#ff9f1c]/10" />
    </div>

    <header class="relative z-10 flex items-center justify-between px-5 py-5 sm:px-8">
      <a
        href="https://www.arivusystems.com"
        class="inline-flex items-center"
      >
        <span class="sr-only">{{ t('auth.authWebsiteHome') }}</span>
        <img
          :src="brandLogoSrc"
          alt="Arivu"
          class="h-8 w-auto origin-left sm:h-9"
          :class="{ 'auth-logo-breathe': settling }"
        />
      </a>

      <router-link
        v-if="headerAction === 'trial'"
        to="/start-trial"
        class="inline-flex items-center rounded-lg bg-[#1a1f36] px-4 py-2 text-sm font-semibold text-white shadow-[0_1px_2px_rgba(26,31,54,0.2),0_8px_20px_-10px_rgba(26,31,54,0.45)] transition hover:bg-[#2a3150] dark:bg-white dark:text-[#1a1f36] dark:hover:bg-white/90"
      >
        {{ t('auth.requestDemo') }}
      </router-link>
      <router-link
        v-else
        to="/login"
        class="rounded-lg px-3 py-2 text-sm font-semibold text-[#1a1f36]/70 transition hover:text-[#1a1f36] dark:text-white/70 dark:hover:text-white"
      >
        {{ t('auth.startTrialLogIn') }}
      </router-link>
    </header>

    <main class="relative z-10 flex flex-1 items-start justify-center px-5 pb-12 pt-4 sm:items-center sm:px-8 sm:pb-16 sm:pt-2">
      <slot />
    </main>
  </div>
</template>

<style scoped>
.auth-page-shell {
  font-family: InterVariable, ui-sans-serif, system-ui, sans-serif;
}

@keyframes auth-logo-breathe {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.82;
    transform: scale(0.985);
  }
}

.auth-logo-breathe {
  animation: auth-logo-breathe 2.4s ease-in-out infinite;
}

@media (prefers-reduced-motion: reduce) {
  .auth-logo-breathe {
    animation: none;
    opacity: 0.9;
  }
}
</style>
