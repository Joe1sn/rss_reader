/**
 * 拾光 RSS — 主题解析与应用（system / light / dark）
 */

export const THEME_STORAGE_KEY = 'sg-theme';
export const THEME_OPTIONS = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '纸感浅色' },
  { value: 'dark', label: '夜读深色' },
];

export function resolveTheme(pref = 'system') {
  if (pref === 'light' || pref === 'dark') return pref;
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

/** 应用主题到 <html>，并同步写入 localStorage 供 theme-init.js 提前读取。 */
export function applyTheme(pref = 'system') {
  const resolved = resolveTheme(pref);
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.themePref = pref;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    // 忽略无痕模式等存储限制
  }
  return resolved;
}

/** 监听系统深浅色变化；仅当偏好为 system 时回调。返回取消监听函数。 */
export function watchSystemTheme(getPref, callback) {
  let media;
  try {
    media = window.matchMedia('(prefers-color-scheme: dark)');
  } catch {
    return () => {};
  }
  const listener = () => {
    if (getPref() !== 'system') return;
    callback(applyTheme('system'));
  };
  media.addEventListener('change', listener);
  return () => media.removeEventListener('change', listener);
}
