'use strict';

/**
 * Theme: both palettes exist, every page loads the switcher, and the toggle
 * actually flips the document.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', 'public');
const PAGES = ['index.html', 'auth.html', 'reset.html', 'report.html', 'item.html', 'dashboard.html', 'admin/index.html'];

test('the stylesheet defines a light and a dark palette', () => {
  const css = fs.readFileSync(path.join(ROOT, 'assets', 'app.css'), 'utf8');
  assert.match(css, /:root\s*{/, 'light tokens');
  assert.match(css, /\[data-theme="dark"\]\s*{/, 'dark tokens');
  // Both must define the accent and the text-on-accent, or one theme breaks.
  for (const token of ['--cream', '--ink', '--green', '--on-accent', '--line']) {
    const count = (css.match(new RegExp(token + ':', 'g')) || []).length;
    assert.ok(count >= 2, `${token} must be defined in both themes (found ${count})`);
  }
});

test('no component paints white text on the accent colour', () => {
  const css = fs.readFileSync(path.join(ROOT, 'assets', 'app.css'), 'utf8');
  const bad = css.match(/background:\s*var\(--green\)[^}]*color:\s*#fff/gi) || [];
  assert.deepEqual(bad, [], 'use var(--on-accent) so dark mode stays readable');
});

for (const page of PAGES) {
  test(`${page} loads the theme script and a favicon`, () => {
    const html = fs.readFileSync(path.join(ROOT, page), 'utf8');
    assert.match(html, /assets\/theme\.js/, 'theme script missing');
    assert.match(html, /rel="icon"/, 'favicon missing');
    assert.match(html, /class="brand-mark"[^>]*>\s*<svg/, 'the link-chain mark should be inline SVG');
  });
}

test('the toggle applies the stored theme and flips it on click', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const dom = new JSDOM(html, { url: 'https://campusconnect.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.eval(fs.readFileSync(path.join(ROOT, 'assets', 'theme.js'), 'utf8'));
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));

  assert.ok(['light', 'dark'].includes(w.document.documentElement.getAttribute('data-theme')));

  const button = w.document.querySelector('[data-theme-toggle]');
  assert.ok(button, 'a toggle should be injected into the header');
  assert.ok(button.getAttribute('aria-label'), 'the toggle needs an accessible name');

  const before = w.document.documentElement.getAttribute('data-theme');
  button.dispatchEvent(new w.Event('click'));
  const after = w.document.documentElement.getAttribute('data-theme');

  assert.notEqual(before, after, 'clicking must change the theme');
  assert.equal(button.getAttribute('aria-pressed'), after === 'dark' ? 'true' : 'false');
  assert.equal(w.localStorage.getItem('campusconnect.theme'), after, 'the choice must persist');
});
