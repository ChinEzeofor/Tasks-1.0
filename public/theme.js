/* theme.js — sets the theme before first paint to avoid a flash.
 * Loaded synchronously from <head> (no defer) so it runs before body renders.
 * Kept as a separate file so the CSP can stay strict (script-src 'self'). */
(function () {
  try {
    var t = localStorage.getItem('tasks-theme');
    if (t !== 'dark' && t !== 'light') {
      t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    document.documentElement.dataset.theme = t;
  } catch (e) { /* no localStorage — stay light */ }
})();