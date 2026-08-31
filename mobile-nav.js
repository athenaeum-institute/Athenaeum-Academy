/* ============================================================
   Athenaeum — Mobile navigation

   Two jobs, both driven off markup the pages already ship:

   1. Header drawer. styles.css hides .nav-links, .nav-icons and .btn-ghost
      below 768px and shows .hamburger in their place. Most pages ship neither
      the hamburger nor the drawer, so below 768px the navigation disappeared
      with nothing to replace it. Here the pair is built from the desktop links
      whenever it is missing.

   2. Dashboard sidebar. dashboard.css slides .sidebar off-canvas below 768px
      and reveals #mobile-toggle, but the script that opened it (dashboard.js)
      is not included by any page, so that button did nothing.

   Safe to drop on any page: every step is feature-detected, each element is
   wired at most once, and pages that run their own menu code (main.js) are
   left alone.
============================================================ */
(function () {
  'use strict';

  var MOBILE_BP = 768;

  function ready(fn) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', fn);
    } else {
      fn();
    }
  }

  /* main.js binds its own handler to #hamburger. Binding a second one here
     would toggle the drawer twice per tap and leave it shut. */
  function mainJsHandlesNav() {
    return !!document.querySelector('script[src*="main.js"]');
  }

  /* ── Build the drawer out of the desktop nav ──────────────── */

  function buildDrawer(navInner) {
    var drawer = document.createElement('div');
    drawer.className = 'mobile-drawer';
    drawer.id = 'mobile-drawer';

    var list = document.createElement('ul');
    list.className = 'mobile-links';

    var desktopLinks = navInner.querySelector('.nav-links');
    if (desktopLinks) {
      Array.prototype.forEach.call(desktopLinks.children, function (li) {
        var submenu = li.querySelector('.dropdown-menu');

        if (submenu) {
          /* A hover dropdown is useless on touch, so the parent becomes a
             plain heading and its children are listed underneath. */
          var group = document.createElement('li');
          group.className = 'mobile-group';

          var trigger = li.querySelector('.has-dropdown');
          var label = document.createElement('strong');
          label.textContent = trigger ? trigger.textContent.trim() : 'More';
          group.appendChild(label);

          var sub = document.createElement('ul');
          Array.prototype.forEach.call(submenu.querySelectorAll('a'), function (a) {
            var item = document.createElement('li');
            var copy = a.cloneNode(true);
            copy.classList.add('nav-link');
            item.appendChild(copy);
            sub.appendChild(item);
          });
          group.appendChild(sub);
          list.appendChild(group);
          return;
        }

        var anchor = li.querySelector('a');
        if (!anchor) return;
        var row = document.createElement('li');
        var link = anchor.cloneNode(true);
        link.removeAttribute('id');
        link.classList.add('nav-link');
        row.appendChild(link);
        list.appendChild(row);
      });
    }

    /* .nav-icons is hidden below 768px too, so any real destination inside it
       (cart, wishlist) would otherwise be unreachable on a phone. */
    var icons = navInner.querySelectorAll('.nav-icons a[href], .header-actions a[href]');
    Array.prototype.forEach.call(icons, function (a) {
      var href = a.getAttribute('href');
      if (!href || href.charAt(0) === '#' || href.indexOf('javascript:') === 0) return;

      var row = document.createElement('li');
      var link = document.createElement('a');
      link.className = 'nav-link';
      link.href = href;
      link.textContent = (a.getAttribute('aria-label') || a.title || 'Menu').trim();
      row.appendChild(link);
      list.appendChild(row);
    });

    drawer.appendChild(list);

    /* Login / Get Started — .btn-ghost is hidden below 768px as well. */
    var actions = navInner.querySelectorAll('.nav-actions .btn');
    if (actions.length) {
      var box = document.createElement('div');
      box.className = 'mobile-actions';
      Array.prototype.forEach.call(actions, function (btn) {
        var copy = btn.cloneNode(true);
        copy.removeAttribute('id');
        copy.classList.add('full-width');
        box.appendChild(copy);
      });
      drawer.appendChild(box);
    }

    return drawer;
  }

  function buildHamburger() {
    var btn = document.createElement('button');
    btn.className = 'hamburger';
    btn.id = 'hamburger';
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Toggle menu');
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-controls', 'mobile-drawer');
    btn.innerHTML = '<span></span><span></span><span></span>';
    return btn;
  }

  function setupHeaderNav() {
    var header = document.getElementById('navbar') || document.querySelector('header.navbar');
    if (!header) return;

    var navInner = header.querySelector('.nav-inner') || header.querySelector('nav');
    if (!navInner || !navInner.querySelector('.nav-links')) return;

    var hamburger = header.querySelector('.hamburger');
    var drawer = header.querySelector('.mobile-drawer');

    if (!drawer) {
      drawer = buildDrawer(navInner);
      header.appendChild(drawer);
    }
    if (!hamburger) {
      hamburger = buildHamburger();
      navInner.appendChild(hamburger);
    }

    if (hamburger.dataset.mnBound === '1') return;
    hamburger.dataset.mnBound = '1';

    if (!hamburger.getAttribute('aria-controls') && drawer.id) {
      hamburger.setAttribute('aria-controls', drawer.id);
    }

    function setOpen(open) {
      hamburger.classList.toggle('open', open);
      drawer.classList.toggle('open', open);
      hamburger.setAttribute('aria-expanded', open ? 'true' : 'false');
      /* Stops the page behind the drawer scrolling under the finger. */
      document.body.classList.toggle('nav-open', open);
    }

    hamburger.addEventListener('click', function (e) {
      e.stopPropagation();
      setOpen(!drawer.classList.contains('open'));
    });

    drawer.addEventListener('click', function (e) {
      if (e.target.closest('a')) setOpen(false);
    });

    document.addEventListener('click', function (e) {
      if (!drawer.classList.contains('open')) return;
      if (drawer.contains(e.target) || hamburger.contains(e.target)) return;
      setOpen(false);
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && drawer.classList.contains('open')) {
        setOpen(false);
        hamburger.focus();
      }
    });

    /* Rotating a phone into landscape can cross the breakpoint while the
       drawer is open, which would leave body scroll locked on a desktop-width
       layout with no visible way to close it. */
    window.addEventListener('resize', function () {
      if (window.innerWidth > MOBILE_BP && drawer.classList.contains('open')) setOpen(false);
    });
  }

  /* ── Dashboard off-canvas sidebar ─────────────────────────── */

  function setupSidebar() {
    var toggle = document.getElementById('mobile-toggle') || document.querySelector('.mobile-toggle');
    var sidebar = document.getElementById('sidebar') || document.querySelector('.sidebar');
    if (!toggle || !sidebar || toggle.dataset.mnBound === '1') return;
    toggle.dataset.mnBound = '1';

    toggle.setAttribute('aria-expanded', 'false');

    /* Tapping the page behind an open sidebar should close it, but the sidebar
       covers most of a phone screen so there is little left to aim at. A scrim
       gives a reliable target and dims the content underneath. */
    var scrim = document.createElement('div');
    scrim.className = 'sidebar-scrim';
    document.body.appendChild(scrim);

    function setOpen(open) {
      sidebar.classList.toggle('open', open);
      scrim.classList.toggle('show', open);
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      document.body.classList.toggle('nav-open', open);
    }

    toggle.addEventListener('click', function (e) {
      e.stopPropagation();
      setOpen(!sidebar.classList.contains('open'));
    });

    scrim.addEventListener('click', function () { setOpen(false); });

    /* The admin and teacher portals switch panels with onclick on a div
       rather than navigating, so closing on <a> alone would leave the sidebar
       covering the panel it just opened. */
    sidebar.addEventListener('click', function (e) {
      if (window.innerWidth > MOBILE_BP) return;
      if (e.target.closest('a[href], .nav-item, .sidebar-nav button')) setOpen(false);
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && sidebar.classList.contains('open')) setOpen(false);
    });

    window.addEventListener('resize', function () {
      if (window.innerWidth > MOBILE_BP && sidebar.classList.contains('open')) setOpen(false);
    });
  }

  ready(function () {
    if (!mainJsHandlesNav()) setupHeaderNav();
    setupSidebar();
  });
})();
