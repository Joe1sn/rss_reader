/**
 * 拾光 RSS — 用户设置（chrome.storage.local）
 */

import { DEFAULT_SETTINGS, SETTINGS_KEY } from './constants.js';

function getArea() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    throw new Error('chrome.storage.local 不可用');
  }
  return chrome.storage.local;
}

export async function getSettings() {
  const data = await getArea().get(SETTINGS_KEY);
  const stored = data?.[SETTINGS_KEY] || {};
  return { ...DEFAULT_SETTINGS, ...stored };
}

export async function saveSettings(patch = {}) {
  const current = await getSettings();
  const next = { ...current, ...patch };
  await getArea().set({ [SETTINGS_KEY]: next });
  return next;
}

/** 订阅设置变化；返回取消订阅函数。 */
export function onSettingsChanged(callback) {
  const listener = (changes, areaName) => {
    if (areaName !== 'local' || !changes[SETTINGS_KEY]) return;
    callback({ ...DEFAULT_SETTINGS, ...(changes[SETTINGS_KEY].newValue || {}) });
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

export function resetSettings() {
  return saveSettings({ ...DEFAULT_SETTINGS });
}
