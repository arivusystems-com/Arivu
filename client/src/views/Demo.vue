<script setup>
defineOptions({ name: 'DemoView' });
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import AuthPageShell from '@/components/AuthPageShell.vue';
import DemoRequestForm from '@/components/DemoRequestForm.vue';

const { t } = useI18n();
const verificationPending = ref(false);
</script>

<template>
  <AuthPageShell header-action="login">
    <div class="w-full max-w-md">
      <div
        class="rounded-2xl bg-white px-6 py-8 shadow-[0_24px_60px_-32px_rgba(26,31,54,0.35)] ring-1 ring-[#1a1f36]/10 dark:bg-[#15192b] dark:ring-white/10 sm:px-8"
      >
        <div v-if="!verificationPending" class="mb-8 text-center">
          <h1 class="auth-display text-[1.75rem] font-extrabold tracking-[-0.03em] text-[#1a1f36] dark:text-white sm:text-[2rem]">
            {{ t('auth.startTrialPageTitle') }}
          </h1>
          <p class="mt-3 text-sm leading-6 text-[#1a1f36]/70 dark:text-white/65">
            {{ t('auth.startTrialPageSubtitle') }}
          </p>
        </div>

        <DemoRequestForm @verification-pending-change="verificationPending = $event" />
      </div>

      <p
        v-if="!verificationPending"
        class="mt-8 text-center text-sm text-[#1a1f36]/65 dark:text-white/60"
      >
        {{ t('auth.startTrialAlreadyHaveAccount') }}
        {{ ' ' }}
        <router-link to="/login" class="font-semibold text-[#4f46e5] hover:text-[#4338ca] dark:text-[#a5b4fc] dark:hover:text-white">
          {{ t('auth.startTrialLogIn') }}
        </router-link>
      </p>
    </div>
  </AuthPageShell>
</template>

<style scoped>
.auth-display {
  font-family: 'Bricolage Grotesque', InterVariable, ui-sans-serif, system-ui, sans-serif;
}
</style>
