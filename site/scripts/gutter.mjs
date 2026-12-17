/* The gutter contract. .wrap owns the side padding (padding-inline: var(--gut)), so a rule that
   reaches an element carrying .wrap may leave that element's left and right padding alone or set
   them to var(--gut), nothing else. A shorthand like `.hero { padding: 86px 0 0 }` has the same
   specificity as .wrap, comes later, and zeroes the gutter: that is how the live hero pressed its
   text against the screen edge on phones. Kept apart from check-site.mjs so it can be tested. */

const GUT = 'var(--gut)';

/* Split on a separator that sits outside parentheses, so clamp(a, b) and :is(.a, .b) stay whole. */
function splitTop(text, sep) {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of text) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (depth === 0 && sep.test(ch)) { if (cur.trim()) out.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/* Every class used alongside `wrap` in the given pages, plus wrap itself. */
export function wrapClasses(htmls) {
  const set = new Set(['wrap']);
  for (const html of htmls) {
    for (const m of html.matchAll(/class="([^"]*)"/g)) {
      const list = m[1].split(/\s+/).filter(Boolean);
      if (list.includes('wrap')) list.forEach((c) => set.add(c));
    }
  }
  return set;
}

/* The compound selector that names the element the rule styles: the part after the last
   combinator. `main .hero` styles a .hero, `body > .section` a .section. */
function subject(selector) {
  const parts = splitTop(selector.replace(/\s*([>+~])\s*/g, ' '), /\s/);
  return parts[parts.length - 1] || '';
}

/* Left and right padding as the rule leaves them, declarations applied in order. */
function sidePadding(body) {
  const side = {};
  for (const d of splitTop(body, /;/)) {
    const i = d.indexOf(':');
    if (i < 0) continue;
    const prop = d.slice(0, i).trim().toLowerCase();
    const v = splitTop(d.slice(i + 1).replace(/!important/i, ''), /\s/);
    if (prop === 'padding') {
      if (v.length === 1) side.left = side.right = v[0];
      else if (v.length < 4) side.left = side.right = v[1];
      else { side.right = v[1]; side.left = v[3]; }
    } else if (prop === 'padding-inline') {
      side.left = v[0]; side.right = v[1] ?? v[0];
    } else if (prop === 'padding-left' || prop === 'padding-inline-start') side.left = v[0];
    else if (prop === 'padding-right' || prop === 'padding-inline-end') side.right = v[0];
  }
  return side;
}

/* One message per selector that sets a .wrap element's side padding to anything but the gutter. */
export function gutterViolations(css, classes) {
  const found = [];
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const rule of clean.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    const side = sidePadding(rule[2]);
    const wrong = ['left', 'right'].filter((k) => k in side && side[k] !== GUT);
    if (!wrong.length) continue;
    for (const sel of splitTop(rule[1], /,/)) {
      const names = [...subject(sel).matchAll(/\.([a-zA-Z0-9_-]+)/g)].map((c) => c[1]);
      if (names.some((c) => classes.has(c))) {
        found.push(`the "${sel}" rule sets ${wrong.join(' and ')} padding to ${side[wrong[0]]}; on a .wrap element that erases the gutter on phones (use padding-block, or keep ${GUT})`);
      }
    }
  }
  return found;
}
