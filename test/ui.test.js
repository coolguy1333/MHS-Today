'use strict';
// Checks on the pages' own files that need no browser: the spacing scale in the stylesheet, and a few
// fixes from the visual check that are easy to undo by accident.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
const css = read('css/style.css').replace(/\/\*[\s\S]*?\*\//g, '');

test('spacing: gaps, margins and padding come from the --sp-* scale', () => {
  for (const name of ['--sp-0', '--sp-1', '--sp-2', '--sp-3', '--sp-4', '--sp-5', '--sp-6', '--sp-8']) assert.match(css, new RegExp(`${name}:\\s*\\d+px`), `${name} is defined`);
  const off = [];
  for (const m of css.matchAll(/(?:^|[;{\s])((?:margin|padding|gap|row-gap|column-gap)(?:-(?:top|right|bottom|left|inline|block))?)\s*:\s*([^;}]+)/g)) {
    const plain = m[2].replace(/var\([^)]*\)|env\([^)]*\)/g, '');
    // hairlines (up to 3px), negative pull-backs and large layout offsets (38px and up) are not spacing steps
    for (const px of plain.match(/-?\d*\.?\d+px/g) || []) { const n = parseFloat(px); if (n > 3 && n < 38) off.push(`${m[1]}: ${m[2].trim()}`); }
  }
  assert.deepStrictEqual(off, [], 'use var(--sp-*) instead of a raw px value');
});

test('layout: grid columns can shrink, and tablets get the one-day lesson plan view', () => {
  assert.match(css, /\.grid > \* \{ min-width: 0; \}/);
  assert.match(css, /\.grid-2 \{[^}]*minmax\(0, 3fr\) minmax\(0, 2fr\)/);
  assert.match(css, /@media \(max-width: 900px\) \{\s*\.pb-head/);
  assert.match(css, /\.pb-label, \.pd-label > \* \{ overflow-wrap: anywhere; \}/);
});

test('messages show above an open pop-up, and the same one is not stacked twice', () => {
  const app = read('js/app.js');
  const toast = app.slice(app.indexOf('function toast('), app.indexOf('function planParts('));
  assert.match(toast, /showPopover\(\)/);
  assert.match(toast, /textContent === message\)\) return/);
  assert.match(css, /#toasts\[popover\] \{[^}]*inset: auto/);
});

test('pages keep where you are: day buttons hold the keyboard, and the address remembers the view', () => {
  const index = read('js/pages/index.js');
  assert.ok(index.indexOf("'data-nav': 'next'") < index.indexOf("'data-nav': 'back'"), 'Back to today comes after Next, so Previous and Next never move');
  assert.match(read('js/pages/lunch.js'), /\?date=\$\{S\.viewDate\}/);
  assert.match(read('js/pages/calendar.js'), /q\.set\('month', month\)/);
  assert.match(read('js/pages/events.js'), /\?kind=/);
  const plans = read('js/pages/plans.js');
  assert.match(plans, /addEventListener\('popstate'/);
  assert.match(plans, /history\.pushState/);
  assert.match(plans, /class: 'dialog share-dialog', 'aria-labelledby': 'student-link-title'/);
});

test('the lesson plan editor does not close over a failed save without asking', () => {
  const plans = read('js/pages/plans.js');
  assert.match(plans, /S\.failed\.has\(key\(d, b\)\) && !confirm\(/);
  assert.match(plans, /addEventListener\('cancel', \(e\) => \{ e\.preventDefault\(\); done\(\); \}\)/);
});

test('admin: a reply being typed survives a redraw, and owners are not offered to other admins', () => {
  const admin = read('js/pages/admin.js');
  assert.match(admin, /drafts\.set\(x\.id, reply\.value\)/);
  assert.match(admin, /u\.owner && !me\.owner \? h\('p'/);
  assert.doesNotMatch(admin, /the calendar and backups/);
});

test('offline: the home page falls back to the saved Today page', () => {
  assert.match(read('sw.js'), /index\.html/);
});
