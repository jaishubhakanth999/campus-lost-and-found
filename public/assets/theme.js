/* ==========================================================================
   Theme: apply before paint, then wire the toggle.

   Loaded synchronously in <head> so a dark-mode visitor never sees a white
   flash. The stored choice wins; otherwise the OS preference decides. The
   toggle is injected into the header rather than hard-coded into eight pages,
   so there is exactly one place to change it.
   ========================================================================== */

(function () {
  'use strict';

  var STORAGE_KEY = 'campusconnect.theme';
  var root = document.documentElement;

  function stored() {
    try {
      return localStorage.getItem(STORAGE_KEY);
    } catch (err) {
      return null; // private mode, or storage disabled
    }
  }

  function systemPrefersDark() {
    return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function apply(theme, persist) {
    root.setAttribute('data-theme', theme === 'dark' ? 'dark' : 'light');
    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY, theme);
      } catch (err) {
        /* nothing to do: the choice just will not survive a reload */
      }
    }
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#1a1713' : '#f2ece2');
    document.dispatchEvent(new CustomEvent('campusconnect:theme', { detail: { theme: theme } }));
  }

  apply(stored() || (systemPrefersDark() ? 'dark' : 'light'), false);

  // Follow the OS while the visitor has not chosen explicitly.
  if (window.matchMedia) {
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    var onChange = function (event) {
      if (!stored()) apply(event.matches ? 'dark' : 'light', false);
    };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
  }

  function current() {
    return root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }

  var SUN = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="4.2" stroke="currentColor" stroke-width="1.8"/><path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2M5.4 5.4l1.6 1.6M17 17l1.6 1.6M18.6 5.4L17 7M7 17l-1.6 1.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  var MOON = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20.5 14.6A8.6 8.6 0 0 1 9.4 3.5a8.7 8.7 0 1 0 11.1 11.1Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';

  function buildToggle() {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'theme-toggle';
    button.setAttribute('data-theme-toggle', '');
    button.innerHTML = '<span class="theme-toggle-icon"></span><span class="theme-toggle-label"></span>';
    button.addEventListener('click', function () {
      var next = current() === 'dark' ? 'light' : 'dark';
      apply(next, true);
      sync(button);
    });
    return button;
  }

  function sync(button) {
    var dark = current() === 'dark';
    button.setAttribute('aria-pressed', dark ? 'true' : 'false');
    button.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
    button.setAttribute('title', dark ? 'Switch to light theme' : 'Switch to dark theme');
    var icon = button.querySelector('.theme-toggle-icon');
    var label = button.querySelector('.theme-toggle-label');
    if (icon) icon.innerHTML = dark ? SUN : MOON;
    if (label) label.textContent = dark ? 'Light' : 'Dark';
  }

  function mount() {
    var header = document.querySelector('.site-header .wrap');
    if (!header || header.querySelector('[data-theme-toggle]')) return;

    var button = buildToggle();
    sync(button);

    // Sits before the nav so it is reachable on every page, including the
    // sign-in screen where the nav links are hidden on a phone.
    var nav = header.querySelector('.nav-links');
    if (nav) header.insertBefore(button, nav);
    else header.appendChild(button);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount);
  } else {
    mount();
  }
})();
