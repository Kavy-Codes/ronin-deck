/* Accent picker: overrides the --lime token (legacy name) at runtime.
   The boot inline script in index.html <head> applies the saved colour
   before first paint; this file wires the header picker UI. */
(function () {
  var KEY = 'ronin-accent';
  function luminance(hex) {
    var h = hex.replace('#', '');
    var r = parseInt(h.slice(0, 2), 16) / 255, g = parseInt(h.slice(2, 4), 16) / 255, b = parseInt(h.slice(4, 6), 16) / 255;
    var f = function (c) { return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  }
  function hsl(hex) {
    var h = hex.replace('#', '');
    var r = parseInt(h.slice(0, 2), 16) / 255, g = parseInt(h.slice(2, 4), 16) / 255, b = parseInt(h.slice(4, 6), 16) / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, hue = 0;
    if (d) {
      if (max === r) hue = ((g - b) / d) % 6;
      else if (max === g) hue = (b - r) / d + 2;
      else hue = (r - g) / d + 4;
      hue *= 60; if (hue < 0) hue += 360;
    }
    var sat = max === 0 ? 0 : d / (1 - Math.abs(2 * ((max + min) / 2) - 1 || 1) + 1e-9);
    return { hue: hue, sat: Math.min(1, Math.max(0, sat)) };
  }
  function apply(hex, save) {
    if (!/^#[0-9a-f]{6}$/i.test(hex || '')) return;
    var root = document.documentElement;
    root.style.setProperty('--lime', hex);
    root.style.setProperty('--on-accent', luminance(hex) > 0.32 ? '#05070d' : '#ffffff');
    if (save) { try { localStorage.setItem(KEY, hex); } catch (e) {} }
    var input = document.getElementById('accentPicker');
    if (input && input.value !== hex) input.value = hex;
    document.querySelectorAll('.accent-preset').forEach(function (b) {
      b.classList.toggle('active', b.dataset.color.toLowerCase() === hex.toLowerCase());
    });
    // Recolour the lime brand tile toward the chosen accent.
    var brand = document.querySelector('.brand-mark');
    if (brand) {
      var t = hsl(hex);
      var lime = hsl('#d6ff36');
      var rot = Math.round(t.hue - lime.hue);
      var sat = t.sat < 0.08 ? 0.08 : Math.max(0.35, Math.min(1.1, t.sat / Math.max(0.05, lime.sat)));
      brand.style.filter = 'hue-rotate(' + rot + 'deg) saturate(' + sat.toFixed(2) + ')';
    }
  }
  window.__roninApplyAccent = apply;
  document.addEventListener('DOMContentLoaded', function () {
    var saved = null;
    try { saved = localStorage.getItem(KEY); } catch (e) {}
    if (saved) apply(saved, false);
    else apply('#f5f5f7', false);
    var input = document.getElementById('accentPicker');
    if (input) input.addEventListener('input', function () { apply(input.value, true); });
    document.querySelectorAll('.accent-preset').forEach(function (b) {
      b.addEventListener('click', function () { apply(b.dataset.color, true); });
    });
  });
})();
