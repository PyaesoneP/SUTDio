/* SUTDio site: progressive enhancement only. Every page works with this file absent.
   Six jobs, all optional: mark the page for CSS, remember a theme choice, keep the captures on
   the chosen palette, reveal sections once on first sight, copy the release checksum, and close
   the phone menu after a tap. */
(function () {
  'use strict';

  var root = document.documentElement;
  root.classList.add('js');

  var THEME_KEY = 'sutdio.theme';      // the same localStorage key the app's Settings uses

  function store(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* private mode: the choice is not kept */ }
  }

  var saved = null;
  try { saved = localStorage.getItem(THEME_KEY); } catch (e) { saved = null; }
  if (saved === 'light' || saved === 'dark') root.setAttribute('data-theme', saved);

  function isDark() {
    var forced = root.getAttribute('data-theme');
    if (forced) return forced === 'dark';
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  /* Captures come in a light and a dark capture. The <source media> inside <picture> follows the
     operating system, which is right until the reader overrides the palette on this page, so the
     override is applied here: the media query is taken away and the img src is set by hand.
     Without this file the browser still picks a capture from the OS setting. */
  var shots = [];
  Array.prototype.forEach.call(document.querySelectorAll('picture[data-theme-src]'), function (pic) {
    var img = pic.querySelector('img'), src = pic.querySelector('source');
    if (!img || !src || !src.getAttribute('srcset')) return;
    shots.push({
      img: img, src: src,
      light: img.getAttribute('src'), dark: src.getAttribute('srcset'),
      media: src.getAttribute('media')
    });
  });

  function paintShots() {
    var set = root.getAttribute('data-theme');
    var override = set === 'light' || set === 'dark';
    shots.forEach(function (s) {
      // No override: leave the markup alone and let the browser answer the media query.
      if (!override) { s.src.setAttribute('media', s.media); return; }
      s.src.setAttribute('media', 'not all');
      var want = set === 'dark' ? s.dark : s.light;
      if (s.img.getAttribute('src') !== want) s.img.setAttribute('src', want);
    });
  }
  paintShots();
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paintShots);

  var toggle = document.getElementById('theme');
  if (toggle) {
    toggle.addEventListener('click', function () {
      var next = isDark() ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      store(THEME_KEY, next);
      paintShots();
      var calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (calm) return;
      root.classList.add('theming');
      setTimeout(function () { root.classList.remove('theming'); }, 220);
    });
  }

  /* One gesture for the whole page: a short rise out of soft focus, once, staggered by the element's --i. */
  var items = Array.prototype.slice.call(document.querySelectorAll('.reveal'));
  var still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (still || !('IntersectionObserver' in window)) {
    items.forEach(function (el) { el.classList.add('in'); });
  } else {
    var seen = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('in');
        seen.unobserve(entry.target);
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
    items.forEach(function (el) { seen.observe(el); });
  }

  /* The checksum is long and useless to select by hand. */
  Array.prototype.forEach.call(document.querySelectorAll('.copy-hash'), function (btn) {
    btn.addEventListener('click', function () {
      var value = btn.getAttribute('data-copy') || '';
      if (!value || value.indexOf('{{') === 0 || !navigator.clipboard) return;
      navigator.clipboard.writeText(value).then(function () {
        btn.textContent = 'copied';
        setTimeout(function () { btn.textContent = 'copy'; }, 1600);
      }, function () { /* refused: leave the text selectable */ });
    });
  });

  /* The menu is a checkbox so it works without JS; a tap on a link dismisses it. */
  var check = document.getElementById('nav-open');
  var menu = document.getElementById('menu');
  if (check && menu) {
    menu.addEventListener('click', function (e) {
      if (e.target.closest('a')) check.checked = false;
    });
  }

  var page = location.pathname.split('/').pop() || 'index.html';
  Array.prototype.forEach.call(document.querySelectorAll('.nav-links a'), function (a) {
    var href = a.getAttribute('href') || '';
    if (href.indexOf('#') === -1 && href === page) a.setAttribute('aria-current', 'page');
  });
})();
