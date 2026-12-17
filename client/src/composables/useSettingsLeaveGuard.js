import { effectScope, nextTick, watch } from 'vue';
import { isNavigationFailure, NavigationFailureType } from 'vue-router';
import { i18n } from '@/i18n';
import { confirmAction, confirmActionChoice } from '@/composables/useConfirmAction';

const bars = new Map();
let beforeUnloadBound = false;
let leaveGrant = false;
let navigationSawGrant = false;
let barSeq = 0;

function t(key) {
  return i18n.global.t(key);
}

function queryValue(value) {
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : '';
  return typeof value === 'string' ? value : '';
}

/**
 * Identity of the settings editor that owns unsaved state.
 * In-editor URL sync (field, mode, subtab, assignment scope) stays on the same surface.
 */
export function settingsEditorSurface(routeLike) {
  const path = String(routeLike?.path || '');
  const name = String(routeLike?.name || '');
  const onShell = name === 'settings' || path === '/settings';
  if (!onShell) return `route:${name || path}`;

  const query = routeLike.query || {};
  const tab = queryValue(query.tab);
  if (tab === 'applications') {
    const app = queryValue(query.app);
    if (app) return `applications:config:${app}`;
    if (queryValue(query.view) === 'management') return 'applications:management';
    const appKey = queryValue(query.appKey);
    if (appKey) return `applications:detail:${appKey}`;
    return 'applications';
  }
  if (tab === 'core-modules') {
    const moduleKey = queryValue(query.moduleKey);
    if (!moduleKey) return 'core-modules';
    // Module tabs (details, fields, relationships…) each own their own save state.
    const mode = queryValue(query.mode);
    return mode ? `core-modules:${moduleKey}:${mode}` : `core-modules:${moduleKey}`;
  }
  if (tab === 'subscriptions') {
    const appKey = queryValue(query.appKey);
    return appKey ? `subscriptions:${appKey}` : 'subscriptions';
  }
  if (tab === 'notifications') {
    return `notifications:${queryValue(query.notificationPage) || 'preferences'}`;
  }
  if (tab === 'webforms') {
    const webformId = queryValue(query.webformId);
    return webformId ? `webforms:${webformId}` : 'webforms';
  }
  if (tab === 'catalog') {
    const view = queryValue(query.catalogView);
    return view ? `catalog:${view}` : 'catalog';
  }
  if (tab === 'inventory') {
    const view = queryValue(query.inventoryView);
    return view ? `inventory:${view}` : 'inventory';
  }
  if (tab === 'automation') {
    const view = queryValue(query.automationView);
    return view ? `automation:${view}` : 'automation';
  }
  return tab || 'overview';
}

function ensureBeforeUnload() {
  if (beforeUnloadBound || typeof window === 'undefined') return;
  beforeUnloadBound = true;
  window.addEventListener('beforeunload', (event) => {
    if (!hasUnsavedSettingsChanges()) return;
    event.preventDefault();
    event.returnValue = '';
  });
}

export function registerSettingsSaveBar(id, bar) {
  bars.set(id, bar);
  ensureBeforeUnload();
}

export function unregisterSettingsSaveBar(id) {
  bars.delete(id);
}

export function nextSettingsSaveBarId() {
  barSeq += 1;
  return barSeq;
}

export function hasUnsavedSettingsChanges() {
  for (const bar of bars.values()) {
    if (bar.isDirty()) return true;
  }
  return false;
}

function barsLeaving(from) {
  const fromSurface = settingsEditorSurface(from);
  const leaving = [];
  for (const bar of bars.values()) {
    if (!bar.isDirty()) continue;
    if (bar.surface() === fromSurface) leaving.push(bar);
  }
  return leaving;
}

export function shouldPromptSettingsLeave(to, from) {
  if (settingsEditorSurface(to) === settingsEditorSurface(from)) return false;
  return barsLeaving(from).length > 0;
}

function untilNotSaving(bar) {
  if (!bar.isSaving()) return Promise.resolve();
  return new Promise((resolve) => {
    const scope = effectScope();
    const timer = setTimeout(() => {
      scope.stop();
      resolve();
    }, 20000);
    scope.run(() => {
      watch(() => bar.isSaving(), (saving) => {
        if (saving) return;
        clearTimeout(timer);
        scope.stop();
        resolve();
      });
    });
  });
}

async function runBarSave(bar) {
  bar.save();
  await nextTick();
  if (bar.isSaving()) await untilNotSaving(bar);
  return !bar.isDirty();
}

const MAX_LEAVE_RETRIES = 3;
/** @type {{ target: string, replace: boolean, attempts: number } | null} */
let confirmedLeave = null;

export function isConfirmedSettingsLeave(to) {
  return !!confirmedLeave && confirmedLeave.target === to.fullPath;
}

export function rememberConfirmedSettingsLeave(to, from) {
  confirmedLeave = { target: to.fullPath, replace: to.path === from.path, attempts: 0 };
}

/**
 * Call from router.afterEach. Returns a navigation to re-issue when the confirmed
 * leave was cancelled by a route update started during discard/save.
 * @returns {{ target: string, replace: boolean } | null}
 */
export function settleConfirmedSettingsLeave(to, failure) {
  if (!confirmedLeave || confirmedLeave.target !== to.fullPath) return null;
  const cancelled = isNavigationFailure(failure, NavigationFailureType.cancelled);
  if (!cancelled || confirmedLeave.attempts >= MAX_LEAVE_RETRIES) {
    confirmedLeave = null;
    return null;
  }
  confirmedLeave.attempts += 1;
  return { target: confirmedLeave.target, replace: confirmedLeave.replace };
}

function armLeaveGrant() {
  leaveGrant = true;
  navigationSawGrant = false;
  setTimeout(() => {
    if (!navigationSawGrant) leaveGrant = false;
  }, 0);
}

/** True when this navigation was already confirmed (tab close or a redirect hop). */
export function takeSettingsLeaveGrant() {
  if (!leaveGrant) return false;
  navigationSawGrant = true;
  return true;
}

export function clearSettingsLeaveGrant() {
  leaveGrant = false;
  navigationSawGrant = false;
}

export async function confirmSettingsLeave(from, { anyDirty = false } = {}) {
  const leaving = anyDirty
    ? [...bars.values()].filter((bar) => bar.isDirty())
    : barsLeaving(from);
  if (!leaving.length) return true;

  const canSave = leaving.every((bar) => !bar.isSaving() && !bar.isSaveDisabled());
  if (!canSave) {
    const proceed = await confirmAction({
      title: t('settings.leaveUnsavedTitle'),
      message: t('settings.leaveUnsavedDiscardMessage'),
      confirmLabel: t('settings.leaveWithoutSaving'),
      cancelLabel: t('settings.stayOnPage'),
      tone: 'warning'
    });
    if (!proceed) return false;
    leaving.forEach((bar) => bar.discard());
  } else {
    const choice = await confirmActionChoice({
      title: t('settings.leaveUnsavedTitle'),
      message: t('settings.leaveUnsavedMessage'),
      confirmLabel: t('settings.saveAndLeave'),
      secondaryLabel: t('settings.leaveWithoutSaving'),
      cancelLabel: t('settings.stayOnPage'),
      tone: 'success'
    });
    if (choice === 'cancel') return false;
    if (choice === 'secondary') {
      leaving.forEach((bar) => bar.discard());
    } else {
      for (const bar of leaving) {
        const saved = await runBarSave(bar);
        if (!saved) return false;
      }
    }
  }

  await nextTick();
  armLeaveGrant();
  return true;
}
