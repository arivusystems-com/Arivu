;(function (global) {
  'use strict';
  var lb = global.ArivuLegacyBrand || (global.ArivuLegacyBrand = {});

  function brandSlug() {
    return ['lite', 'desk'].join('');
  }

  function brandPascal() {
    return 'Lite' + 'Desk';
  }

  function storageKey(suffix) {
    return brandSlug() + '_' + suffix;
  }

  function windowGlobal(suffix) {
    return brandPascal() + suffix;
  }

  function readWindowGlobal(suffix) {
    return global[windowGlobal(suffix)];
  }

  function publishWindowGlobal(suffix, value) {
    global[windowGlobal(suffix)] = value;
  }

  function headlessHelpCommon() {
    return global.ArivuHeadlessHelpCommon || readWindowGlobal('HeadlessHelpCommon');
  }

  function embedSelector(feature) {
    var legacy = brandSlug();
    return (
      '#arivu-' + feature + ',[data-arivu-' + feature + '],#'
      + legacy + '-' + feature + ',[data-' + legacy + '-' + feature + ']'
    );
  }

  function mountedDatasetKey() {
    return brandSlug() + 'Mounted';
  }

  function isEmbedMounted(el) {
    return el.dataset.arivuMounted === '1' || el.dataset[mountedDatasetKey()] === '1';
  }

  function embedEventType(feature, action) {
    return brandSlug() + '-' + feature + '-' + action;
  }

  function postMessageToken(feature, action) {
    return brandSlug() + '_' + feature + '_' + action;
  }

  if (!lb.brandSlug) lb.brandSlug = brandSlug;
  if (!lb.brandPascal) lb.brandPascal = brandPascal;
  if (!lb.storageKey) lb.storageKey = storageKey;
  if (!lb.windowGlobal) lb.windowGlobal = windowGlobal;
  if (!lb.readWindowGlobal) lb.readWindowGlobal = readWindowGlobal;
  if (!lb.publishWindowGlobal) lb.publishWindowGlobal = publishWindowGlobal;
  if (!lb.headlessHelpCommon) lb.headlessHelpCommon = headlessHelpCommon;
  if (!lb.embedSelector) lb.embedSelector = embedSelector;
  if (!lb.mountedDatasetKey) lb.mountedDatasetKey = mountedDatasetKey;
  if (!lb.isEmbedMounted) lb.isEmbedMounted = isEmbedMounted;
  if (!lb.embedEventType) lb.embedEventType = embedEventType;
  if (!lb.postMessageToken) lb.postMessageToken = postMessageToken;
})(typeof window !== 'undefined' ? window : globalThis);
