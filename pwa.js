/* WOW Money Brief PWA — install UX, hub wiring, analytics events, push plumbing.
   v1, 20 Dec 2026. Constants to change in one place:
   - GOATCOUNTER_CODE: GoatCounter site code (account created by James).
   - PUSH_ENDPOINT: HTTPS endpoint that accepts POST {subscription} JSON.
     Empty string = push sending not yet connected; the UI then explains
     notifications arrive via Telegram instead (honest fallback, no fake subscribe).
*/
(function () {
  'use strict';

  var GOATCOUNTER_CODE = 'wowmoneybrief';
  var PUSH_ENDPOINT = 'https://wow-push.wowmoneybrief.workers.dev/subscribe'; // Cloudflare Worker wow-push (Route 1, live 20 Dec 2026)
  var VAPID_PUBLIC_KEY = 'BOPG8ovqsiBPKyAvrOIkwYJCzZn7lVlVoiMF2pxHO0VLKYy2nlzLCQmUr3_lbriAgwk73i45Zbse8ywlykP1XOY';
  var DISMISS_KEY = 'wow-install-dismissed';
  var DISMISS_DAYS = 14;

  /* ---------- analytics ---------- */
  function track(eventName) {
    try {
      if (window.goatcounter && window.goatcounter.count) {
        window.goatcounter.count({ path: 'event-' + eventName, event: true });
      }
    } catch (e) { /* analytics must never break the page */ }
  }
  window.wowTrack = track;

  /* ---------- service worker ---------- */
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js').catch(function () {});
    });
  }

  /* ---------- helpers ---------- */
  function dismissed() {
    try {
      var t = localStorage.getItem(DISMISS_KEY);
      return t && (Date.now() - parseInt(t, 10)) < DISMISS_DAYS * 24 * 3600 * 1000;
    } catch (e) { return false; }
  }
  function dismiss() {
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch (e) {}
  }
  function isStandalone() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }
  function isIOS() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function isIOSSafari() {
    return isIOS() && /safari/i.test(navigator.userAgent) && !/crios|fxios|edgios/i.test(navigator.userAgent);
  }

  /* ---------- install banner ---------- */
  var deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    if (!dismissed() && !isStandalone()) showBanner('prompt');
  });

  function showBanner(mode) {
    if (document.querySelector('.wow-install-banner')) return;
    var bar = document.createElement('div');
    bar.className = 'wow-install-banner';
    bar.setAttribute('role', 'dialog');
    bar.setAttribute('aria-label', 'Install the WOW app');
    var sub = mode === 'ios'
      ? 'Add WOW to your home screen — today\u2019s brief one tap away, works offline.'
      : 'Free. Today\u2019s brief one tap away, works offline.';
    bar.innerHTML =
      '<img src="/img/icon-192.png" alt="">' +
      '<div class="txt"><strong>Install the WOW app</strong>' + sub + '</div>' +
      '<div class="acts"><button class="go" type="button">Install</button>' +
      '<button class="no" type="button">Not now</button></div>';
    document.body.appendChild(bar);
    bar.querySelector('.no').addEventListener('click', function () {
      dismiss(); bar.remove(); track('install-dismiss');
    });
    bar.querySelector('.go').addEventListener('click', function () {
      track('install-click');
      if (mode === 'ios') { bar.remove(); showIOSGuide(); return; }
      if (deferredPrompt) {
        deferredPrompt.prompt();
        deferredPrompt.userChoice.then(function (choice) {
          if (choice.outcome === 'accepted') track('install-accepted');
          deferredPrompt = null; bar.remove();
        });
      } else {
        bar.remove(); showDesktopHint();
      }
    });
  }

  function showIOSGuide() {
    var wrap = document.createElement('div');
    wrap.className = 'wow-ios-guide';
    wrap.innerHTML =
      '<div class="wow-ios-card" role="dialog" aria-label="Add WOW to your home screen">' +
      '<h3>Add WOW to your home screen</h3>' +
      '<p>Three taps in Safari:</p>' +
      '<ol>' +
      '<li>Tap the <strong>Share</strong> button <svg class="share-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#e8c766" stroke-width="2"><path d="M12 3v12M7 8l5-5 5 5M5 13v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7"/></svg> at the bottom of Safari.</li>' +
      '<li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>' +
      '<li>Tap <strong>Add</strong> — the WOW icon lands on your home screen.</li>' +
      '</ol>' +
      '<p>Then open WOW from the icon: full-screen, today\u2019s episode ready, works offline.</p>' +
      '<button type="button">Got it</button></div>';
    document.body.appendChild(wrap);
    wrap.querySelector('button').addEventListener('click', function () { wrap.remove(); });
    wrap.addEventListener('click', function (e) { if (e.target === wrap) wrap.remove(); });
  }

  function showDesktopHint() {
    var wrap = document.createElement('div');
    wrap.className = 'wow-ios-guide';
    wrap.innerHTML =
      '<div class="wow-ios-card" role="dialog" aria-label="Install WOW on this computer">' +
      '<h3>Install WOW on this computer</h3>' +
      '<p>Click the <strong>install icon</strong> in your browser\u2019s address bar (right-hand end), then <strong>Install</strong>. WOW opens in its own window, like an app.</p>' +
      '<button type="button">Got it</button></div>';
    document.body.appendChild(wrap);
    wrap.querySelector('button').addEventListener('click', function () { wrap.remove(); });
    wrap.addEventListener('click', function (e) { if (e.target === wrap) wrap.remove(); });
  }

  document.addEventListener('DOMContentLoaded', function () {
    if (isStandalone()) { track('pwa-open'); }
    if (!dismissed() && !isStandalone()) {
      if (isIOSSafari()) {
        setTimeout(function () { showBanner('ios'); }, 2500);
      } else if (!('onbeforeinstallprompt' in window)) {
        // Desktop browsers without the prompt event: gentle hint after a delay.
        setTimeout(function () { showBanner('desktop'); }, 6000);
      }
    }
    wireHub();
    wirePlayer();
    wirePush();
  });

  /* ---------- hub wiring ---------- */
  function wireHub() {
    // Install button works on every page, hub or not.
    var installBtn = document.getElementById('wow-install-btn');
    if (installBtn) {
      installBtn.addEventListener('click', function () {
        track('install-click');
        if (isStandalone()) return;
        if (isIOSSafari()) showIOSGuide();
        else if (deferredPrompt) showBanner('prompt');
        else showDesktopHint();
      });
    }
    bindTrack('wow-starter', 'starter-click');
    bindTrack('wow-clinic', 'clinic-click');
    bindTrack('wow-follow-spotify', 'follow-spotify');
    bindTrack('wow-follow-apple', 'follow-apple');
    bindTrack('wow-follow-youtube', 'follow-youtube');
    bindTrack('wow-follow-telegram', 'follow-telegram');
    // Latest episode title + share links come from the live feed so the hub
    // never goes stale between daily publishes.
    var titleEl = document.getElementById('wow-ep-title');
    if (!titleEl) return;
    fetch('/feed.xml').then(function (r) { return r.text(); }).then(function (xml) {
      var doc = new DOMParser().parseFromString(xml, 'text/xml');
      var item = doc.querySelector('item');
      if (!item) return;
      var title = item.querySelector('title').textContent;
      var guid = item.querySelector('guid') ? item.querySelector('guid').textContent : '';
      var pageUrl = 'https://wowmoneybrief.com/episodes.html';
      titleEl.textContent = 'Today: ' + title;
      var shareText = encodeURIComponent(title + ' — today\u2019s WOW Money Brief (7 minutes, Singapore-first): ');
      var shareUrl = encodeURIComponent(pageUrl);
      setHref('wow-share-wa', 'https://wa.me/?text=' + shareText + shareUrl);
      setHref('wow-share-tg', 'https://t.me/share/url?url=' + shareUrl + '&text=' + shareText);
      setHref('wow-share-x', 'https://twitter.com/intent/tweet?text=' + shareText + '&url=' + shareUrl);
    }).catch(function () { /* static fallback links already in place */ });

    bindTrack('wow-share-wa', 'share-whatsapp');
    bindTrack('wow-share-tg', 'share-telegram');
    bindTrack('wow-share-x', 'share-x');
    bindTrack('wow-short', 'short-click');
  }
  function setHref(id, href) { var el = document.getElementById(id); if (el) el.href = href; }
  function bindTrack(id, ev) {
    var el = document.getElementById(id);
    if (el) el.addEventListener('click', function () { track(ev); });
  }

  /* ---------- player completion tracking ---------- */
  function wirePlayer() {
    var a = document.getElementById('today-audio');
    if (!a) return;
    var sent90 = false;
    a.addEventListener('play', function () { track('play'); });
    a.addEventListener('timeupdate', function () {
      if (!sent90 && a.duration && a.currentTime / a.duration >= 0.9) { sent90 = true; track('play-90pct'); }
    });
    a.addEventListener('ended', function () { track('play-complete'); });
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: 'WOW Money Brief',
          artist: 'Ally and Jordan',
          album: 'WOW Money Brief — Wealth Over Worry',
          artwork: [{ src: '/img/icon-512.png', sizes: '512x512', type: 'image/png' }]
        });
      } catch (e) {}
    }
  }

  /* ---------- push plumbing ---------- */
  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - base64String.length % 4) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var raw = atob(base64);
    var arr = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    return arr;
  }

  function wirePush() {
    var btn = document.getElementById('wow-push-btn');
    var note = document.getElementById('wow-push-note');
    if (!btn) return;
    var supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    if (!supported) {
      btn.style.display = 'none';
      if (note) note.textContent = 'Daily 7am alerts: join the Telegram channel — this browser does not support web notifications.';
      return;
    }
    if (!PUSH_ENDPOINT) {
      // Sending not connected yet — be honest, route to Telegram.
      btn.textContent = 'Get the 7am alert on Telegram';
      btn.addEventListener('click', function () {
        track('push-fallback-telegram');
        window.open('https://t.me/wowmoneybrief', '_blank');
      });
      if (note) note.textContent = 'Push notifications inside the app are being connected. Until then, the Telegram channel posts every episode at 7am.';
      return;
    }
    var UNSUB_ENDPOINT = PUSH_ENDPOINT.replace(/\/subscribe$/, '/unsubscribe');
    var BLOCKED_HELP = 'Notifications are blocked for this site. To allow them: tap the lock icon (or ⋮ menu → Site controls) in your browser, open Permissions, turn Notifications on — then tap the button again.';

    function setOn() {
      btn.textContent = '7am alerts on ✓ — tap to turn off';
      btn.disabled = false;
      if (note) note.textContent = 'You will get one notification each morning when the new brief is ready. Tap the button again any time to turn alerts off.';
    }
    function setOff() {
      btn.textContent = 'Turn on 7am alerts';
      btn.disabled = false;
      if (note) note.textContent = 'Alerts are off. Tap the button any time to turn them back on.';
    }

    // Reflect an existing subscription on load.
    navigator.serviceWorker.ready.then(function (reg) {
      return reg.pushManager.getSubscription();
    }).then(function (sub) {
      if (sub) setOn();
    }).catch(function () {});

    btn.addEventListener('click', function () {
      navigator.serviceWorker.ready.then(function (reg) {
        return reg.pushManager.getSubscription().then(function (existing) {
          if (existing) {
            // Turn OFF: unsubscribe locally and tell the Worker to forget us.
            track('push-unsubscribe-click');
            var endpoint = existing.endpoint;
            return existing.unsubscribe().then(function () {
              return fetch(UNSUB_ENDPOINT, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ endpoint: endpoint })
              }).catch(function () {});
            }).then(function () {
              track('push-unsubscribed');
              setOff();
            });
          }
          track('push-click');
          return Notification.requestPermission().then(function (perm) {
            if (perm !== 'granted') { if (note) note.textContent = BLOCKED_HELP; return; }
            return reg.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
            }).then(function (sub) {
              return fetch(PUSH_ENDPOINT, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ subscription: sub })
              });
            }).then(function (res) {
              if (!res || !res.ok) throw new Error('subscribe rejected');
              track('push-subscribed');
              setOn();
            });
          });
        });
      }).catch(function () {
        if (note) note.textContent = 'Something went wrong with alerts. The Telegram channel posts every episode at 7am meanwhile.';
      });
    });
  }
})();
