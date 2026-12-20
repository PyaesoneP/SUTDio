/* SUTDio site: progressive enhancement only. Every page works with this file absent.
   Nine jobs, all optional: mark the page for CSS, remember a theme choice, keep the captures and
   the builder clip on the chosen palette, play the clip while it is on screen, reveal sections once
   on first sight, copy the release checksum, open the gallery viewer, answer the hardware checker,
   and close the phone menu after a tap. */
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

  /* The builder clip is recorded in both palettes. Without this file it plays the light take, with
     controls; here it follows the palette, and plays itself only while on screen and only when the
     reader has not asked for less motion. */
  var clip = document.querySelector('.clip-video');
  function paintClip() {
    if (!clip) return;
    var tone = isDark() ? 'dark' : 'light';
    var want = clip.getAttribute('data-' + tone);
    if (clip.getAttribute('data-tone') === tone) return;
    clip.setAttribute('data-tone', tone);
    clip.poster = clip.getAttribute('data-poster-' + tone);
    var playing = !clip.paused;
    clip.src = want;
    if (playing) clip.play().catch(function () { /* blocked: the poster stays */ });
  }

  function paintShots() {
    paintClip();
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

  if (clip && 'IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    clip.removeAttribute('controls');
    clip.preload = 'auto';
    new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) clip.play().catch(function () { clip.setAttribute('controls', ''); });
        else clip.pause();
      });
    }, { threshold: 0.35 }).observe(clip);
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

  /* Gallery viewer. Each tile carries its prompt and settings in a <details> block, which is what
     a reader without this script opens. Here the same block is shown beside the full-size image in
     one native dialog, so focus trapping, Esc and the backdrop come from the browser. */
  var tiles = Array.prototype.slice.call(document.querySelectorAll('.g-item'));
  if (tiles.length && window.HTMLDialogElement) {
    var icon = function (d) {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="' + d + '"/></svg>';
    };
    var dlg = document.createElement('dialog');
    dlg.className = 'viewer';
    dlg.setAttribute('aria-label', 'Image with its prompt and settings');
    dlg.innerHTML =
      '<div class="v-stage"></div>' +
      '<aside class="v-side"><h3></h3><span class="g-meta"></span><div class="v-body"></div></aside>' +
      '<div class="v-tools">' +
      '<button class="v-btn" type="button" data-go="-1" aria-label="Previous image">' + icon('M15 5l-7 7 7 7') + '</button>' +
      '<button class="v-btn" type="button" data-go="1" aria-label="Next image">' + icon('M9 5l7 7-7 7') + '</button>' +
      '<button class="v-btn" type="button" data-copy-prompt>Copy prompt</button>' +
      '<button class="v-btn" type="button" data-close aria-label="Close">' + icon('M6 6l12 12M18 6L6 18') + '</button>' +
      '</div>';
    document.body.appendChild(dlg);
    var stage = dlg.querySelector('.v-stage');
    var copyBtn = dlg.querySelector('[data-copy-prompt]');
    var at = 0;

    var show = function (i) {
      at = (i + tiles.length) % tiles.length;
      var tile = tiles[at];
      stage.textContent = '';
      Array.prototype.forEach.call(tile.querySelectorAll('.g-link img'), function (img) {
        var big = document.createElement('img');
        big.src = img.getAttribute('data-full') || img.currentSrc || img.src;
        big.alt = img.alt;
        big.decoding = 'async';
        stage.appendChild(big);
      });
      dlg.querySelector('h3').textContent = tile.querySelector('.g-title').textContent;
      dlg.querySelector('.g-meta').innerHTML = tile.querySelector('.g-meta').innerHTML;
      var body = dlg.querySelector('.v-body');
      body.textContent = '';
      Array.prototype.forEach.call(tile.querySelectorAll('.g-detail > :not(summary)'), function (el) {
        body.appendChild(el.cloneNode(true));
      });
      copyBtn.textContent = 'Copy prompt';
    };

    tiles.forEach(function (tile, i) {
      var link = tile.querySelector('.g-link');
      link.setAttribute('aria-label', 'Open ' + tile.querySelector('.g-title').textContent + ' with its prompt');
      link.addEventListener('click', function (e) {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return;   // a new tab still gets the plain image
        e.preventDefault();
        show(i);
        dlg.showModal();
      });
    });
    dlg.addEventListener('click', function (e) {
      var go = e.target.closest('[data-go]');
      if (go) { show(at + Number(go.getAttribute('data-go'))); return; }
      if (e.target.closest('[data-close]') || e.target === stage) { dlg.close(); return; }
      if (e.target.closest('[data-copy-prompt]')) {
        var text = dlg.querySelector('.v-body .prompt');
        if (!text || !navigator.clipboard) return;
        navigator.clipboard.writeText(text.textContent).then(function () {
          copyBtn.textContent = 'Copied';
        }, function () { /* refused: the prompt stays selectable */ });
      }
    });
    dlg.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowRight') show(at + 1);
      else if (e.key === 'ArrowLeft') show(at - 1);
    });
  }

  /* Hardware checker. It answers from the same rows as the GPU table under it, which is what a
     reader without this script gets instead, so the two cannot disagree for long. Nothing typed or
     picked here leaves the page. */
  var checker = document.getElementById('checker');
  if (checker) {
    /* The same minimums as desktop/wizard/models.json, for an NVIDIA card. */
    var answer = function (vram, ram) {
      var FLUX = ' It is a 12.5 GB download and makes and edits images.';
      if (vram < 4) return ['wait', 'Not yet.', 'The smallest model needs an NVIDIA GPU with at least 4 GB of memory.'];
      if (vram < 6 && ram < 16) return ['wait', 'Not yet.', 'On a 4 GB card, the smallest model needs 16 GB of system RAM.'];
      if (vram < 6 || (vram < 24 && ram < 16)) return ['maybe', 'Maybe: FLUX.2 Klein, experimental.', 'It passed a simulation of this much memory, not a test on a real computer. You need an SSD, and should close other programs.' + FLUX];
      if (vram < 8) return ['maybe', 'Yes, but it may be slow: FLUX.2 Klein.', 'It passed a simulation of a 6 GB card, not a test on a real one.' + FLUX];
      if (vram < 24 && ram < 32) return ['go', 'Yes: FLUX.2 Klein.', 'MiniMax H3 needs 32 GB of system RAM on this card.' + FLUX];
      if (vram < 24) return ['go', 'Yes: MiniMax H3.', 'Leave 29 to 38 GB free for it. FLUX.2 Klein is smaller and faster if you would rather not wait.'];
      if (ram < 32) return ['go', 'Yes: MiniMax H3, the 4-bit set.', 'Leave 29 to 38 GB free for it. The largest set needs 32 GB of system RAM.'];
      return ['go', 'Yes: every MiniMax H3 set.', 'Leave 29 to 49 GB free, depending on the set.'];
    };
    var out = checker.querySelector('.verdict');
    var pick = function (name) {
      var on = checker.querySelector('input[name="' + name + '"]:checked');
      return on ? Number(on.value) : null;
    };
    checker.addEventListener('change', function () {
      var vram = pick('vram'), ram = pick('ram');
      if (vram === null || ram === null) return;
      var a = answer(vram, ram);
      out.setAttribute('data-tone', a[0]);
      out.querySelector('.verdict-h').textContent = a[1];
      out.querySelector('.verdict-p').textContent = a[2];
      out.querySelector('.verdict-cta').hidden = a[0] === 'wait';
      out.querySelector('.verdict-alt').hidden = a[0] === 'go';
    });
    checker.hidden = false;
    var more = document.querySelector('.tbl-more');
    if (more) more.open = false;
  }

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
