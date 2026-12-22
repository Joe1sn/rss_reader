/* 在样式生效前同步设置主题，避免页面闪烁。由 reader.html / popup.html 的 <head> 直接加载。 */
(function () {
  try {
    var pref = localStorage.getItem('sg-theme') || 'system';
    var prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var dark = pref === 'dark' || (pref !== 'light' && prefersDark);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.dataset.themePref = pref;
  } catch (error) {
    document.documentElement.dataset.theme = 'light';
    document.documentElement.dataset.themePref = 'system';
  }
})();
