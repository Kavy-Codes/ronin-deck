/* Layout switcher: Deck (default, icon rail + keyboard on top) <-> sidebar.
   Choice persists in localStorage; the boot inline script in index.html
   applies it before first paint. */
(function () {
  var KEY = 'ronin-layout';
  function apply(mode, save) {
    if (mode === 'urx') mode = 'deck'; // pre-rename saved value
    if (mode !== 'deck' && mode !== 'sidebar') mode = 'deck';
    document.documentElement.dataset.layout = mode;
    if (save) { try { localStorage.setItem(KEY, mode); } catch (e) {} }
    document.querySelectorAll('.layout-switch-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.layout === mode);
    });
  }
  window.__roninApplyLayout = apply;
  var KBKEY = 'ronin-kbtheme';
  function applyKb(mode, save) {
    if (mode !== 'black' && mode !== 'white') mode = 'white';
    document.documentElement.dataset.kbtheme = mode;
    if (save) { try { localStorage.setItem(KBKEY, mode); } catch (e) {} }
    document.querySelectorAll('.kbtheme-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.kb === mode);
    });
  }
  window.__roninApplyKbTheme = applyKb;
  document.addEventListener('DOMContentLoaded', function () {
    var saved = 'deck';
    try { saved = localStorage.getItem(KEY) || 'deck'; } catch (e) {}
    apply(saved, false);
    var savedKb = 'white';
    try { savedKb = localStorage.getItem(KBKEY) || 'white'; } catch (e) {}
    applyKb(savedKb, false);
    document.querySelectorAll('.kbtheme-btn').forEach(function (b) {
      b.addEventListener('click', function () { applyKb(b.dataset.kb, true); });
    });
    document.querySelectorAll('.layout-switch-btn').forEach(function (b) {
      b.addEventListener('click', function () { apply(b.dataset.layout, true); });
    });
  });
})();
