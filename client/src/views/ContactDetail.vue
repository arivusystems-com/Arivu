<template>
  <div class="min-h-screen bg-gray-50 dark:bg-gray-900">
    <!-- Loading -->
    <div v-if="loading" class="flex items-center justify-center min-h-screen">
      <div class="text-center">
        <div class="w-16 h-16 border-4 border-gray-200 dark:border-gray-700 border-t-indigo-600 dark:border-t-indigo-500 rounded-full animate-spin mx-auto mb-4"></div>
        <p class="text-gray-600 dark:text-gray-400 font-medium">{{ t('people.contactDetailLoadingContact') }}</p>
      </div>
    </div>

    <!-- Error -->
    <div v-else-if="error" class="flex items-center justify-center min-h-screen p-4">
      <div class="bg-white dark:bg-gray-800 rounded-2xl shadow-xl p-8 max-w-md w-full text-center">
        <h2 class="text-2xl font-bold text-gray-900 dark:text-white mb-2">{{ t('people.contactDetailErrorLoadingContact') }}</h2>
        <p class="text-gray-600 dark:text-gray-400 mb-6">{{ error }}</p>
        <button @click="$router.push('/people')" class="px-6 py-3 bg-indigo-600 text-white rounded-xl hover:bg-indigo-700 font-medium">{{ t('people.contactDetailBackToContacts') }}</button>
      </div>
    </div>

    <!-- Contact Detail -->
    <div v-else-if="contact" class="w-full max-w-7xl mx-auto p-3 sm:p-4 lg:p-6">
      <!-- Header Actions -->
      <div class="flex items-center justify-between mb-4">
        <button @click="$router.push('/people')" class="inline-flex items-center gap-2 px-3 py-1.5 text-sm text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
          </svg>
          <span class="font-medium">{{ t('performance.back') }}</span>
        </button>

        <div class="flex items-center gap-2">
          <button @click="editContact" class="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 font-medium text-gray-700 dark:text-gray-300 transition-all">
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
            </svg>{{ t('settings.groupsEditTitle') }}</button>
          <button @click="deleteContact" class="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm bg-red-600 text-white rounded-lg hover:bg-red-700 font-medium transition-all">
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>{{ t('settings.modFieldsDelete') }}</button>
        </div>
      </div>

      <!-- Main Content Grid -->
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <!-- Left Column - Profile Card -->
        <div class="lg:col-span-1">
          <div class="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 p-4">
            <!-- Avatar & Name -->
            <div class="text-center mb-4">
              <div class="flex justify-center mb-3">
                <Avatar
                  :user="{
                    firstName: contact.first_name,
                    lastName: contact.last_name,
                    email: contact.email,
                    avatar: contact.avatar
                  }"
                  size="lg"
                />
              </div>
              <h1 class="text-lg font-bold text-gray-900 dark:text-white mb-0.5">
                {{ contact.first_name }} {{ contact.last_name }}
              </h1>
              <p class="text-xs text-gray-600 dark:text-gray-400 mb-2">{{ contact.job_title || 'No title' }}</p>
              <!-- Phase 2C: Projection-aware type badge -->
              <span 
                v-if="projectionTypeLabel"
                class="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium"
                :class="projectionTypeBadgeClass"
              >
                {{ projectionTypeLabel }}
                <span v-if="projectionAppLabel" class="ml-1 text-xs opacity-75">
                  ({{ projectionAppLabel }})
                </span>
              </span>
              <!-- Fallback to lifecycle_stage if no projection -->
              <span 
                v-else
                class="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium"
                :class="{
                  'bg-yellow-100 dark:bg-yellow-900/30 text-yellow-800 dark:text-yellow-300': contact.lifecycle_stage === 'Lead',
                  'bg-blue-100 dark:bg-blue-900/30 text-blue-800 dark:text-blue-300': contact.lifecycle_stage === 'Qualified',
                  'bg-purple-100 dark:bg-purple-900/30 text-purple-800 dark:text-purple-300': contact.lifecycle_stage === 'Opportunity',
                  'bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-300': contact.lifecycle_stage === 'Customer',
                  'bg-red-100 dark:bg-red-900/30 text-red-800 dark:text-red-300': contact.lifecycle_stage === 'Lost'
                }"
              >
                {{ contact.lifecycle_stage || 'Lead' }}
              </span>
            </div>

            <!-- Contact Methods -->
            <div class="space-y-2 mb-4">
              <a v-if="contact.email" :href="`mailto:${contact.email}`" class="flex items-center gap-2 p-2 bg-gray-50 dark:bg-gray-700/50 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors group">
                <div class="w-7 h-7 bg-blue-100 dark:bg-blue-900/30 rounded flex items-center justify-center group-hover:scale-110 transition-transform">
                  <svg class="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                  </svg>
                </div>
                <div class="flex-1 min-w-0">
                  <p class="text-xs text-gray-900 dark:text-white font-medium truncate">{{ contact.email }}</p>
                </div>
              </a>

              <a v-if="contact.phone" :href="`tel:${contact.phone}`" class="flex items-center gap-2 p-2 bg-gray-50 dark:bg-gray-700/50 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors group">
                <div class="w-7 h-7 bg-green-100 dark:bg-green-900/30 rounded flex items-center justify-center group-hover:scale-110 transition-transform">
                  <svg class="w-3.5 h-3.5 text-green-600 dark:text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
                  </svg>
                </div>
                <div class="flex-1 min-w-0">
                  <p class="text-xs text-gray-900 dark:text-white font-medium">{{ contact.phone }}</p>
                </div>
              </a>

              <a v-if="contact.mobile" :href="`tel:${contact.mobile}`" class="flex items-center gap-2 p-2 bg-gray-50 dark:bg-gray-700/50 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors group">
                <div class="w-7 h-7 bg-purple-100 dark:bg-purple-900/30 rounded flex items-center justify-center group-hover:scale-110 transition-transform">
                  <svg class="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z" />
                  </svg>
                </div>
                <div class="flex-1 min-w-0">
                  <p class="text-xs text-gray-900 dark:text-white font-medium">{{ contact.mobile }}</p>
                </div>
              </a>
            </div>

            <!-- Quick Info -->
            <div class="pt-4 border-t border-gray-200 dark:border-gray-700 space-y-2">
              <div v-if="contact.organization" class="flex items-start gap-2">
                <svg class="w-4 h-4 text-gray-400 dark:text-gray-500 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4"></path>
                </svg>
                <div class="flex-1">
                  <p class="text-xs text-gray-900 dark:text-white font-medium">{{ contact.organization.name }}</p>
                </div>
              </div>

              <div v-if="contact.department" class="flex items-start gap-2">
                <svg class="w-4 h-4 text-gray-400 dark:text-gray-500 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 13.255A23.931 23.931 0 0112 15c-3.183 0-6.22-.62-9-1.745M16 6V4a2 2 0 00-2-2h-4a2 2 0 00-2 2v2m4 6h.01M5 20h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"></path>
                </svg>
                <div class="flex-1">
                  <p class="text-xs text-gray-900 dark:text-white font-medium">{{ contact.department }}</p>
                </div>
              </div>

              <div v-if="contact.lead_source" class="flex items-start gap-2">
                <svg class="w-4 h-4 text-gray-400 dark:text-gray-500 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z"></path>
                </svg>
                <div class="flex-1">
                  <p class="text-xs text-gray-900 dark:text-white font-medium">{{ contact.lead_source }}</p>
                </div>
              </div>

              <div class="flex items-start gap-2">
                <svg class="w-4 h-4 text-gray-400 dark:text-gray-500 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"></path>
                </svg>
                <div class="flex-1">
                  <p class="text-xs text-gray-900 dark:text-white font-medium">{{ formatDate(contact.createdAt) }}</p>
                </div>
              </div>

              <div v-if="contact.do_not_contact" class="flex items-center gap-2 p-2 bg-red-50 dark:bg-red-900/20 rounded-lg border border-red-200 dark:border-red-800">
                <svg class="w-4 h-4 text-red-600 dark:text-red-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"></path>
                </svg>
                <span class="text-xs font-medium text-red-900 dark:text-red-200">{{ t('people.contactDetailDoNotContact') }}</span>
              </div>
            </div>

            <!-- Tags -->
            <div v-if="contact.tags && contact.tags.length > 0" class="pt-4 border-t border-gray-200 dark:border-gray-700">
              <p class="text-xs text-gray-500 dark:text-gray-400 font-medium mb-2">{{ t('settings.assignRulesCondFieldTags') }}</p>
              <div class="flex flex-wrap gap-1.5">
                <span v-for="tag in contact.tags" :key="tag" class="px-2 py-0.5 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-full text-xs font-medium">
                  {{ tag }}
                </span>
              </div>
            </div>
          </div>
        </div>

        <!-- Right Column - Details & Activity -->
        <div class="lg:col-span-2 space-y-4">
          <!-- Stats Row -->
          <div class="grid grid-cols-3 gap-3">
            <div class="bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700 p-3">
              <div class="flex items-center justify-between">
                <div>
                  <p class="text-xs text-gray-600 dark:text-gray-400 font-medium">{{ t('settings.settingsSubDetailUsageDeals') }}</p>
                  <p class="text-xl font-bold text-gray-900 dark:text-white mt-0.5">{{ contact.relatedDeals?.length || 0 }}</p>
                </div>
                <div class="w-8 h-8 bg-green-100 dark:bg-green-900/30 rounded-lg flex items-center justify-center">
                  <svg class="w-4 h-4 text-green-600 dark:text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z"></path>
                  </svg>
                </div>
              </div>
            </div>

            <div class="bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700 p-3">
              <div class="flex items-center justify-between">
                <div>
                  <p class="text-xs text-gray-600 dark:text-gray-400 font-medium">{{ t('forms.fieldNotes') }}</p>
                  <p class="text-xl font-bold text-gray-900 dark:text-white mt-0.5">{{ notesCountDisplay }}</p>
                </div>
                <div class="w-8 h-8 bg-purple-100 dark:bg-purple-900/30 rounded-lg flex items-center justify-center">
                  <svg class="w-4 h-4 text-purple-600 dark:text-purple-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 8h10M7 12h4m1 8l-4-4H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-3l-4 4z" />
                  </svg>
                </div>
              </div>
            </div>

            <div class="bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700 p-3">
              <div class="flex items-center justify-between">
                <div>
                  <p class="text-xs text-gray-600 dark:text-gray-400 font-medium">{{ t('forms.rbSortScore') }}</p>
                  <p class="text-xl font-bold text-gray-900 dark:text-white mt-0.5">{{ contact.score || 0 }}</p>
                </div>
                <div class="w-8 h-8 bg-blue-100 dark:bg-blue-900/30 rounded-lg flex items-center justify-center">
                  <svg class="w-4 h-4 text-blue-600 dark:text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
                  </svg>
                </div>
              </div>
            </div>
          </div>

          <!-- Related Organization Widget -->
          <RelatedOrganizationWidget
            :organization="contact.organization"
            @view-organization="viewOrganization"
            @link-organization="editContact"
            @unlink-organization="unlinkOrganization"
          />

          <!-- Related Deals Widget -->
          <RelatedDealsWidget
            v-if="contact._id"
            :contact-id="contact._id"
            :limit="5"
            @create-deal="openCreateDeal"
            @view-deal="viewDeal"
            ref="dealsWidgetRef"
          />

          <!-- Related Tasks Widget -->
          <RelatedTasksWidget
            v-if="contact._id"
            :contact-id="contact._id"
            :limit="5"
            @create-task="openCreateTask"
            @view-task="viewTask"
            ref="tasksWidgetRef"
          />

          <!-- Related Records (Platform-Level) -->
          <div v-if="contact._id" class="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 p-4">
            <h3 class="text-base font-bold text-gray-900 dark:text-white mb-4">{{ t('records.taskRelatedRecordsTab') }}</h3>
            <RelatedRecordsRenderer
              app-key="SALES"
              module-key="contacts"
              :record-id="contact._id"
              @required-relationship-unsatisfied="handleRequiredUnsatisfied"
              @required-relationship-satisfied="handleRequiredSatisfied"
            />
          </div>

          <!-- Old Relations Widget - Grid Layout (HIDDEN, keeping for reference) -->
          <div v-if="false" class="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 p-4">
            <h3 class="text-base font-bold text-gray-900 dark:text-white mb-3">{{ t('people.contactDetailRelations') }}</h3>

            <!-- Grid of Relation Tiles -->
            <div class="grid grid-cols-3 sm:grid-cols-3 gap-3">
              <!-- Organization Tile -->
              <div class="bg-purple-50 dark:bg-purple-900/20 border border-purple-200 dark:border-purple-800 rounded-lg p-3 hover:bg-purple-100 dark:hover:bg-purple-900/30 transition-colors">
                <div class="flex items-center justify-between mb-2">
                  <div class="w-6 h-6 bg-purple-100 dark:bg-purple-900/50 rounded flex items-center justify-center">
                    <svg class="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4"></path>
                    </svg>
                  </div>
                  <button @click="editContact" class="p-0.5 hover:bg-purple-200 dark:hover:bg-purple-800 rounded transition-colors">
                    <svg class="w-3 h-3 text-purple-600 dark:text-purple-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"></path>
                    </svg>
                  </button>
                </div>
                
                <div v-if="contact.organization">
                  <p class="text-xl font-bold text-purple-600 dark:text-purple-400">1</p>
                  <p class="text-xs font-medium text-gray-900 dark:text-white truncate mt-0.5">{{ contact.organization.name }}</p>
                </div>
                <div v-else>
                  <p class="text-xl font-bold text-gray-400 dark:text-gray-500">0</p>
                  <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{{ t('people.contactDetailNoOrg') }}</p>
                </div>
                <p class="text-xs text-gray-500 dark:text-gray-400 mt-1">{{ t('settings.profileMetaOrg') }}</p>
              </div>

              <!-- Deals Tile -->
              <div class="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-3 hover:bg-green-100 dark:hover:bg-green-900/30 transition-colors cursor-pointer" @click="$router.push('/deals')">
                <div class="flex items-center justify-between mb-2">
                  <div class="w-6 h-6 bg-green-100 dark:bg-green-900/50 rounded flex items-center justify-center">
                    <svg class="w-3.5 h-3.5 text-green-600 dark:text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z"></path>
                    </svg>
                  </div>
                  <button @click.stop="$router.push('/deals')" class="p-0.5 hover:bg-green-200 dark:hover:bg-green-800 rounded transition-colors">
                    <svg class="w-3 h-3 text-green-600 dark:text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"></path>
                    </svg>
                  </button>
                </div>
                
                <div v-if="contact.relatedDeals && contact.relatedDeals.length > 0">
                  <p class="text-xl font-bold text-green-600 dark:text-green-400">{{ contact.relatedDeals.length }}</p>
                  <p class="text-xs font-medium text-gray-900 dark:text-white truncate mt-0.5">{{ relatedDealsTotalLabel }}</p>
                </div>
                <div v-else>
                  <p class="text-xl font-bold text-gray-400 dark:text-gray-500">0</p>
                  <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{{ t('people.contactDetailNoDeals') }}</p>
                </div>
                <p class="text-xs text-gray-500 dark:text-gray-400 mt-1">{{ t('settings.settingsSubDetailUsageDeals') }}</p>
              </div>

              <!-- Tasks Tile -->
              <div class="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-3 hover:bg-blue-100 dark:hover:bg-blue-900/30 transition-colors cursor-pointer" @click="$router.push('/tasks')">
                <div class="flex items-center justify-between mb-2">
                  <div class="w-6 h-6 bg-blue-100 dark:bg-blue-900/50 rounded flex items-center justify-center">
                    <svg class="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4"></path>
                    </svg>
                  </div>
                  <button @click.stop="$router.push('/tasks')" class="p-0.5 hover:bg-blue-200 dark:hover:bg-blue-800 rounded transition-colors">
                    <svg class="w-3 h-3 text-blue-600 dark:text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"></path>
                    </svg>
                  </button>
                </div>
                
                <div v-if="contact.relatedTasks && contact.relatedTasks.length > 0">
                  <p class="text-xl font-bold text-blue-600 dark:text-blue-400">{{ contact.relatedTasks.length }}</p>
                  <p class="text-xs font-medium text-gray-900 dark:text-white truncate mt-0.5">{{ contact.relatedTasks.filter(t => t.status === 'Completed').length }} done</p>
                </div>
                <div v-else>
                  <p class="text-xl font-bold text-gray-400 dark:text-gray-500">0</p>
                  <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{{ t('people.contactDetailNoTasks') }}</p>
                </div>
                <p class="text-xs text-gray-500 dark:text-gray-400 mt-1">{{ t('settings.coreModDetailModuleTasks') }}</p>
              </div>
            </div>
          </div>

          <!-- Related Events Widget -->
          <RelatedEventsWidget
            v-if="contact._id"
            related-type="Contact"
            :related-id="contact._id"
            :limit="10"
            @create-event="openCreateEvent"
            @view-event="viewEvent"
            ref="eventsWidgetRef"
          />

          <!-- Automation Context -->
          <AutomationContext
            v-if="contact._id"
            entity-type="people"
            :entity-id="contact._id"
          />

          <!-- Notes (stored in PersonNote collection, not on People document) -->
          <div
            v-if="contact._id"
            class="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 p-4"
          >
            <h3 class="text-base font-bold text-gray-900 dark:text-white mb-3">{{ t('forms.fieldNotes') }}</h3>
            <Notes
              entity-type="Person"
              :entity-id="contact._id"
              :app-key="String(route.query.appKey || 'SALES')"
              :can-create="true"
              @note-created="refreshNotesCount"
            />
          </div>
        </div>
      </div>
    </div>

    <!-- Edit Drawer -->
    <CreateRecordDrawer 
      :isOpen="showEditModal"
      moduleKey="people"
      :record="contact"
      @close="showEditModal = false"
      @saved="handleContactUpdated"
    />

    <!-- Event Form Drawer -->
    <CreateRecordDrawer
      :isOpen="showEventModal"
      moduleKey="events"
      :record="eventToEdit"
      @close="showEventModal = false"
      @saved="handleEventSaved"
    />
  </div>
</template>

<script setup>
import { useI18n } from 'vue-i18n';

import { useNotifications } from '@/composables/useNotifications';
import { confirmAction } from '@/composables/useConfirmAction';
const { t } = useI18n();
const notifications = useNotifications();

import { ref, onMounted, computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useTabs } from '@/composables/useTabs';
import apiClient from '@/utils/apiClient';
import CreateRecordDrawer from '@/components/common/CreateRecordDrawer.vue';
import RelatedEventsWidget from '@/components/events/RelatedEventsWidget.vue';
import RelatedDealsWidget from '@/components/deals/RelatedDealsWidget.vue';
import RelatedTasksWidget from '@/components/tasks/RelatedTasksWidget.vue';
import RelatedOrganizationWidget from '@/components/organizations/RelatedOrganizationWidget.vue';
import RelatedRecordsRenderer from '@/components/relationships/RelatedRecordsRenderer.vue';
import AutomationContext from '@/components/automation/AutomationContext.vue';
import Notes from '@/components/Notes.vue';
import { useAuthStore } from '@/stores/authRegistry';
import Avatar from '@/components/common/Avatar.vue';
import { useRecordContext } from '@/composables/useRecordContext';
import { getProjectionTypeLabel, getProjectionTypeBadgeClass, getAppLabel } from '@/utils/projectionLabels';
import { formatUserDate } from '@/utils/localeFormat';
import { formatCompactCurrencyValue } from '@/utils/currencyOptions';

const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();

// Use tabs composable
const { openTab } = useTabs();

const contact = ref(null);
const loading = ref(true);
const error = ref(null);
const showEditModal = ref(false);
const showEventModal = ref(false);
const notesCount = ref(null);
const eventsWidgetRef = ref(null);
const eventToEdit = ref(null);
const dealsWidgetRef = ref(null);
const tasksWidgetRef = ref(null);

// Phase 2C: Get record context for projection metadata
const { context: recordContext, load: loadRecordContext } = useRecordContext('SALES', 'people', () => route.params.id);

// Phase 2C: Computed projection type label and badge
const projectionTypeLabel = computed(() => {
  if (!recordContext.value?.record?.projection?.currentType) return null;
  const currentType = recordContext.value.record.projection.currentType;
  const appKey = recordContext.value.record.projection.appKey || 'SALES';
  return getProjectionTypeLabel(currentType, appKey);
});

const projectionTypeBadgeClass = computed(() => {
  if (!recordContext.value?.record?.projection?.currentType) return '';
  const currentType = recordContext.value.record.projection.currentType;
  const appKey = recordContext.value.record.projection.appKey || 'SALES';
  return getProjectionTypeBadgeClass(currentType, appKey);
});

const projectionAppLabel = computed(() => {
  if (!recordContext.value?.record?.projection?.appKey) return null;
  return getAppLabel(recordContext.value.record.projection.appKey);
});

const notesCountDisplay = computed(() => {
  if (notesCount.value === null || notesCount.value === undefined) return '—';
  return notesCount.value;
});

const relatedDealsTotalLabel = computed(() => {
  const deals = contact.value?.relatedDeals || [];
  const total = deals.reduce((sum, deal) => sum + (Number(deal.amount) || 0), 0);
  return formatCompactCurrencyValue(total, { orgCurrency: authStore.organization });
});

async function refreshNotesCount() {
  if (!route.params.id) return;
  try {
    const r = await apiClient.get(`/notes/Person/${route.params.id}`, {
      params: {
        routePath: route.path,
        routeName: route.name,
        appKey: route.query.appKey || 'SALES'
      }
    });
    if (r?.success && r?.data?.stats) {
      notesCount.value = typeof r.data.stats.total === 'number' ? r.data.stats.total : 0;
    } else {
      notesCount.value = 0;
    }
  } catch {
    notesCount.value = 0;
  }
}

const fetchContact = async () => {
  loading.value = true;
  error.value = null;
  
  try {
    // Always use tenant-scoped endpoint for data isolation
    const endpoint = `/people/${route.params.id}`;
    
    const data = await apiClient(endpoint, {
      method: 'GET'
    });
    
    if (data.success) {
      contact.value = data.data;
      console.log('Contact loaded:', contact.value);
      console.log('Organization field:', contact.value.organization);
      console.log('Related deals:', contact.value.relatedDeals);
      await refreshNotesCount();
    }
  } catch (err) {
    console.error('Error fetching contact:', err);
    error.value = err.message || 'Failed to load contact';
  } finally {
    loading.value = false;
  }
};

const getInitials = () => {
  if (!contact.value) return '';
  return `${contact.value.first_name?.[0] || ''}${contact.value.last_name?.[0] || ''}`.toUpperCase();
};

const formatDate = (date) => {
  if (!date) return '-';
  return formatUserDate(date) || '-';
};

const editContact = () => {
  showEditModal.value = true;
};

const handleContactUpdated = () => {
  showEditModal.value = false;
  fetchContact();
};

const deleteContact = async () => {
  if (!await confirmAction('Are you sure you want to delete this contact?')) return;
  
  try {
    await apiClient(`/people/${route.params.id}`, {
      method: 'DELETE'
    });
    router.push('/people');
  } catch (err) {
    console.error('Error deleting contact:', err);
    notifications.error(t('common.contactDetailToastFailedToDeleteContact'));
  }
};

const openCreateEvent = () => {
  eventToEdit.value = {
    relatedTo: {
      type: 'Contact',
      id: contact.value._id
    }
  };
  showEventModal.value = true;
};

const viewEvent = (eventId) => {
  openTab(`/events/${eventId}`, {
    title: 'Event Detail',
    icon: '📅',
    insertAdjacent: true
  });
};

const handleEventSaved = () => {
  showEventModal.value = false;
  eventToEdit.value = null;
  if (eventsWidgetRef.value) {
    eventsWidgetRef.value.refresh();
  }
};

// Organization methods
const viewOrganization = (organizationId) => {
  // Get organization name if available
  const orgName = contact.value?.organization?.name || 'Organization Detail';
  
  openTab(`/organizations/${organizationId}`, {
    title: orgName,
    icon: 'building',
    params: { name: orgName },
    insertAdjacent: true
  });
};

const unlinkOrganization = async () => {
  if (!await confirmAction('Are you sure you want to unlink this organization?')) return;
  
  try {
    const response = await apiClient.put(`/people/${contact.value._id}`, {
      organization: null
    });
    
    if (response.success) {
      contact.value.organization = null;
    }
  } catch (error) {
    console.error('Error unlinking organization:', error);
    notifications.error(t('common.contactDetailToastFailedToUnlinkOrganization'));
  }
};

// Deal methods
const openCreateDeal = () => {
  // Navigate to deals page with contact pre-selected
  router.push({
    path: '/deals',
    query: { createNew: 'true', contactId: contact.value._id }
  });
};

const viewDeal = (dealId) => {
  openTab(`/deals/${dealId}`, {
    title: 'Deal Detail',
    icon: 'briefcase',
    insertAdjacent: true
  });
};

// Task methods
const openCreateTask = () => {
  // Navigate to tasks page with contact pre-selected
  router.push({
    path: '/tasks',
    query: { createNew: 'true', contactId: contact.value._id }
  });
};

const viewTask = (taskId) => {
  openTab(`/tasks/${taskId}`, {
    title: 'Task Detail',
    icon: 'check',
    insertAdjacent: true
  });
};

onMounted(async () => {
  await fetchContact();
  // Phase 2C: Load record context for projection metadata
  if (route.params.id) {
    await loadRecordContext();
  }
});
</script>
