<template>
  <div class="demo-request-form">
    <div
      v-if="submittedEmail"
      class="rounded-2xl border border-[#1a1f36]/10 bg-white/90 px-2 py-2 text-center dark:border-white/10 dark:bg-transparent"
      role="status"
    >
      <div class="mx-auto flex size-11 items-center justify-center rounded-full bg-green-100 dark:bg-green-500/15">
        <CheckIcon class="size-5 text-green-600 dark:text-green-400" aria-hidden="true" />
      </div>

      <h3 class="mt-4 text-lg font-semibold tracking-tight text-[#1a1f36] dark:text-white">
        {{ t('auth.startTrialVerifySuccessTitle') }}
      </h3>

      <p class="mt-5 text-sm font-normal leading-6 text-[#1a1f36]/70 dark:text-gray-300">
        {{ t('auth.startTrialVerifySuccessBodyLead') }}
        <span class="font-medium break-all text-[#1a1f36] dark:text-white">{{ submittedEmail }}</span>{{ t('auth.startTrialVerifySuccessBodyTail') }}
      </p>

      <p class="mt-4 text-xs font-normal leading-5 text-gray-400 dark:text-gray-500">
        {{ t('auth.startTrialVerifySuccessHint') }}
      </p>

      <div class="mt-6 space-y-3 border-t border-[#1a1f36]/10 pt-5 dark:border-white/10">
        <p class="text-sm font-normal text-[#6b6875] dark:text-gray-400">
          <span>{{ t('auth.startTrialVerifyResendPrompt') }}</span>
          {{ ' ' }}
          <button
            type="button"
            class="font-medium text-[#4f46e5] hover:text-[#4338ca] disabled:cursor-not-allowed disabled:opacity-60 dark:text-[#a5b4fc] dark:hover:text-white"
            :disabled="resendLoading || resendCooldown > 0"
            @click="handleResendVerification"
          >
            <span v-if="resendLoading">{{ t('auth.emailVerificationResending') }}</span>
            <span v-else-if="resendCooldown > 0">{{ t('auth.startTrialVerifyResendCooldown', { seconds: resendCooldown }) }}</span>
            <span v-else>{{ t('auth.emailVerificationResend') }}</span>
          </button>
        </p>

        <p
          v-if="resendFeedback"
          class="text-sm font-normal"
          :class="resendFeedbackIsError ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400'"
          role="alert"
        >
          {{ resendFeedback }}
        </p>

        <button
          type="button"
          class="text-sm font-normal text-[#6b6875] underline-offset-2 hover:text-[#1a1f36] hover:underline dark:text-gray-400 dark:hover:text-gray-200"
          @click="resetVerificationState"
        >
          {{ t('auth.startTrialWrongEmail') }}
        </button>
      </div>
    </div>

    <form v-else class="space-y-6" novalidate @submit.prevent="handleSubmit">

      <div class="form-group">
        <label for="contactName" class="block text-sm/6 font-medium text-[#1a1f36] dark:text-white">{{ t('auth.startTrialFullNameLabel') }} *</label>
        <div class="mt-2">
          <input type="text" id="contactName" v-model="formData.contactName" :placeholder="t('auth.demoRequestFormEnterYourFullName')" required
            class="block w-full rounded-lg border border-[#1a1f36]/12 bg-white px-3 py-2.5 text-base text-[#1a1f36] placeholder:text-[#1a1f36]/40 focus:border-[#4f46e5] focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/20 sm:text-sm/6
            dark:border-white/10 dark:bg-white/5 dark:text-white dark:placeholder:text-white/40 dark:focus:border-[#818cf8] dark:focus:ring-[#818cf8]/20" />
        </div>
      </div>
      <div class="form-group">
        <label for="email" class="block text-sm/6 font-medium text-[#1a1f36] dark:text-white">{{ t('auth.startTrialWorkEmailLabel') }} *</label>
        <div class="mt-2">
          <input type="text" id="email" v-model="formData.email" autocomplete="email" inputmode="email" :placeholder="t('auth.demoRequestFormYourEmailCom')" required
            :aria-invalid="emailInvalid || undefined"
            class="block w-full rounded-lg border border-[#1a1f36]/12 bg-white px-3 py-2.5 text-base font-normal text-[#1a1f36] placeholder:text-[#1a1f36]/40 focus:border-[#4f46e5] focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/20 sm:text-sm/6 dark:border-white/10 dark:bg-white/5 dark:text-white dark:placeholder:text-white/40 dark:focus:border-[#818cf8] dark:focus:ring-[#818cf8]/20"
            @blur="validateEmailField"
          />
          <p v-if="emailError" class="mt-2 text-sm font-normal text-red-600 dark:text-red-400" role="alert">
            {{ emailError }}
          </p>
        </div>
      </div>

      <div class="form-group">
        <label for="phone" class="block text-sm/6 font-medium text-[#1a1f36] dark:text-white">{{ t('auth.startTrialPhoneLabel') }} *</label>
        <div class="mt-2">
          <PhoneInput
            id="phone"
            :model-value="formData.phone"
            :default-country="defaultPhoneCountry"
            :placeholder="t('settings.profilePhone')"
            required
            input-class="block w-full rounded-lg border border-[#1a1f36]/12 bg-white px-3 py-2.5 text-base text-[#1a1f36] placeholder:text-[#1a1f36]/40 focus:border-[#4f46e5] focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/20 sm:text-sm/6 dark:border-white/10 dark:bg-white/5 dark:text-white dark:placeholder:text-white/40 dark:focus:border-[#818cf8] dark:focus:ring-[#818cf8]/20"
            @update:model-value="formData.phone = $event"
            @blur="validatePhoneField"
          />
          <p v-if="phoneError" class="mt-2 text-sm font-normal text-red-600 dark:text-red-400" role="alert">
            {{ phoneError }}
          </p>
        </div>
      </div>

      <div class="form-group">
        <label for="companyName" class="block text-sm/6 font-medium text-[#1a1f36] dark:text-white">{{ t('auth.startTrialCompanyNameLabel') }} *</label>
        <div class="mt-2">
          <input type="text" id="companyName" v-model="formData.companyName" required
            class="block w-full rounded-lg border border-[#1a1f36]/12 bg-white px-3 py-2.5 text-base text-[#1a1f36] placeholder:text-[#1a1f36]/40 focus:border-[#4f46e5] focus:outline-none focus:ring-2 focus:ring-[#4f46e5]/20 sm:text-sm/6
            dark:border-white/10 dark:bg-white/5 dark:text-white dark:placeholder:text-white/40 dark:focus:border-[#818cf8] dark:focus:ring-[#818cf8]/20" />
        </div>
      </div>

      <!-- Existing account — recovery path -->
      <div
        v-if="errorCode === 'EXISTING_USER'"
        role="alert"
        class="rounded-lg border border-[#4f46e5]/20 bg-[#4f46e5]/8 px-4 py-3 dark:border-[#818cf8]/30 dark:bg-[#4f46e5]/10"
      >
        <p class="text-sm font-medium text-[#1a1f36] dark:text-indigo-100">
          {{ t('auth.demoRequestExistingAccount') }}
        </p>
        <div class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <router-link
            :to="{ name: 'login', query: { email: formData.email.trim() } }"
            class="text-sm font-semibold text-[#4f46e5] hover:text-[#4338ca] dark:text-[#a5b4fc] dark:hover:text-white"
          >
            {{ t('auth.signIn') }}
          </router-link>
          <router-link
            :to="{ name: 'forgot-password' }"
            class="text-sm font-medium text-[#4f46e5]/80 hover:text-[#4338ca] dark:text-indigo-300/80 dark:hover:text-indigo-200"
          >
            {{ t('auth.forgotPassword') }}
          </router-link>
        </div>
      </div>

      <!-- Soft block — demo already requested -->
      <div
        v-else-if="errorCode === 'DEMO_EXISTS'"
        role="status"
        class="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100"
      >
        {{ t('auth.demoRequestAlreadyExists') }}
      </div>

      <!-- Generic error (form-level only — not field validation) -->
      <div
        v-if="error && !emailError && !phoneError"
        class="text-sm font-normal text-red-600 dark:text-red-400"
        role="alert"
      >
        {{ error }}
      </div>

      <!-- Submit Button -->

      <button type="submit" :disabled="loading"
        class="flex w-full justify-center rounded-lg bg-[#1a1f36] px-3 py-2.5 text-sm font-semibold text-white shadow-[0_1px_2px_rgba(26,31,54,0.2),0_8px_20px_-10px_rgba(26,31,54,0.45)] hover:bg-[#2a3150] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1a1f36] disabled:cursor-not-allowed disabled:opacity-60 dark:bg-white dark:text-[#1a1f36] dark:hover:bg-white/90">

        <span v-if="loading">{{ t('forms.hubFillSubmitting') }}</span>
        <span v-else>{{ t('auth.demoRequestFormRequestDemo') }}</span>
      </button>
    </form>
  </div>
</template>

<script setup>
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
import { ref, computed, watch, onUnmounted } from 'vue';
import apiClient from '../utils/apiClient';
import PhoneInput from '@/components/common/PhoneInput.vue';
import {
  sanitizeInternationalPhone,
  resolveBrowserPhoneCountry,
  validatePhoneValue,
} from '../utils/phoneInput';
import { isValidEmailFormat } from '@/utils/smtpProviderPresets';
import { CheckIcon } from '@heroicons/vue/24/outline';

const emit = defineEmits(['verification-pending-change']);

const RESEND_COOLDOWN_SECONDS = 60;

const defaultPhoneCountry = computed(() => resolveBrowserPhoneCountry());

const formData = ref({
  companyName: '',
  contactName: '',
  email: '',
  phone: '',
});

const loading = ref(false);
const error = ref('');
const errorCode = ref('');
const submittedEmail = ref('');
const resendLoading = ref(false);
const resendFeedback = ref('');
const resendFeedbackIsError = ref(false);
const resendCooldown = ref(0);
let resendCooldownTimer = null;

const phoneError = ref('');
const emailInvalid = ref(false);
const emailError = ref('');

watch(
  submittedEmail,
  (value) => {
    emit('verification-pending-change', Boolean(value));
  },
  { immediate: true },
);

onUnmounted(() => {
  if (resendCooldownTimer) {
    clearInterval(resendCooldownTimer);
  }
});

function startResendCooldown() {
  resendCooldown.value = RESEND_COOLDOWN_SECONDS;
  if (resendCooldownTimer) {
    clearInterval(resendCooldownTimer);
  }
  resendCooldownTimer = setInterval(() => {
    if (resendCooldown.value <= 1) {
      resendCooldown.value = 0;
      clearInterval(resendCooldownTimer);
      resendCooldownTimer = null;
      return;
    }
    resendCooldown.value -= 1;
  }, 1000);
}

function resetVerificationState() {
  const previousEmail = submittedEmail.value;
  submittedEmail.value = '';
  resendFeedback.value = '';
  resendFeedbackIsError.value = false;
  resendCooldown.value = 0;
  if (resendCooldownTimer) {
    clearInterval(resendCooldownTimer);
    resendCooldownTimer = null;
  }
  formData.value.email = previousEmail;
}

watch(
  () => formData.value.email,
  () => {
    emailInvalid.value = false;
    emailError.value = '';
    if (errorCode.value === 'EXISTING_USER' || errorCode.value === 'DEMO_EXISTS') {
      error.value = '';
      errorCode.value = '';
    }
  }
);

watch(
  () => formData.value.phone,
  () => {
    phoneError.value = '';
  }
);

function validateEmailField() {
  const normalizedEmail = formData.value.email.trim().toLowerCase();
  if (!normalizedEmail) {
    emailInvalid.value = false;
    emailError.value = '';
    return true;
  }
  if (!isValidEmailFormat(normalizedEmail)) {
    emailInvalid.value = true;
    emailError.value = t('auth.startTrialEmailInvalid');
    error.value = '';
    return false;
  }
  emailInvalid.value = false;
  emailError.value = '';
  return true;
}

function validatePhoneField() {
  const sanitizedPhone = sanitizeInternationalPhone(
    formData.value.phone,
    defaultPhoneCountry.value
  );
  if (!sanitizedPhone) {
    if (!formData.value.phone.trim()) {
      phoneError.value = '';
      return true;
    }
    phoneError.value = t('auth.startTrialPhoneRequired');
    error.value = '';
    return false;
  }
  const phoneValidation = validatePhoneValue(sanitizedPhone, defaultPhoneCountry.value);
  if (!phoneValidation.isValid) {
    phoneError.value = t('auth.startTrialPhoneInvalid');
    error.value = '';
    return false;
  }
  phoneError.value = '';
  return true;
}

const handleSubmit = async () => {
  loading.value = true;
  error.value = '';
  errorCode.value = '';
  phoneError.value = '';
  emailInvalid.value = false;
  emailError.value = '';

  const normalizedEmail = formData.value.email.trim().toLowerCase();
  if (!validateEmailField()) {
    loading.value = false;
    return;
  }

  const sanitizedPhone = sanitizeInternationalPhone(
    formData.value.phone,
    defaultPhoneCountry.value
  );

  if (!sanitizedPhone) {
    phoneError.value = t('auth.startTrialPhoneRequired');
    error.value = '';
    loading.value = false;
    return;
  }

  if (!validatePhoneField()) {
    loading.value = false;
    return;
  }

  try {
    const data = await apiClient.post('/demo/request', {
      companyName: formData.value.companyName,
      contactName: formData.value.contactName,
      email: normalizedEmail,
      phone: sanitizedPhone,
    });

    if (data.success) {
      submittedEmail.value = normalizedEmail;
      resendFeedback.value = '';
      resendFeedbackIsError.value = false;

      formData.value = {
        companyName: '',
        contactName: '',
        email: '',
        phone: '',
      };
    }
  } catch (err) {
    const code = err?.response?.data?.code || '';
    const serverMessage = err?.response?.data?.message || '';
    errorCode.value = code;

    if (code === 'INVALID_EMAIL') {
      emailInvalid.value = true;
      emailError.value = serverMessage || t('auth.startTrialEmailInvalid');
      error.value = '';
    } else if (code === 'INVALID_PHONE') {
      phoneError.value = serverMessage || t('auth.startTrialPhoneInvalid');
      error.value = '';
    } else if (code === 'EXISTING_USER') {
      error.value = t('auth.demoRequestExistingAccount');
    } else if (code === 'DEMO_EXISTS') {
      error.value = t('auth.demoRequestAlreadyExists');
    } else {
      error.value = serverMessage || err.message || t('auth.demoRequestSubmitFailed');
    }
  } finally {
    loading.value = false;
  }
};

async function handleResendVerification() {
  if (!submittedEmail.value || resendLoading.value || resendCooldown.value > 0) {
    return;
  }

  resendLoading.value = true;
  resendFeedback.value = '';
  resendFeedbackIsError.value = false;

  try {
    const data = await apiClient.post('/demo/resend-verification', {
      email: submittedEmail.value,
    });
    if (data?.success) {
      resendFeedback.value = data.message || t('auth.emailVerificationResent');
      resendFeedbackIsError.value = false;
      startResendCooldown();
    }
  } catch (err) {
    resendFeedback.value = err?.response?.data?.message || err.message || t('auth.emailVerificationResendFailed');
    resendFeedbackIsError.value = true;
  } finally {
    resendLoading.value = false;
  }
}
</script>
