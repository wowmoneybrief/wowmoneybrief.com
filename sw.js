/* WOW Money Brief service worker — v1 (20 Dec 2026)
   Strategy:
   - App shell + static assets: cache-first (stale-while-revalidate)
   - HTML pages + feed.xml: network-first, cache fallback, offline.html last resort
   - Episode audio (GitHub Releases mp3): cache on play; keep latest 2 episodes
   - Push: show notification, click deep-links into the app
*/
const VERSION = 'wow-pwa-v2';
const SHELL_CACHE = VERSION + '-shell';
const PAGE_CACHE = VERSION + '-pages';
const AUDIO_CACHE = VERSION + '-audio';
const MAX_AUDIO = 2;

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/episodes.html',
  '/subscribe.html',
  '/offline.html',
  '/manifest.webmanifest',
  '/pwa.css',
  '/pwa.js',
  '/img/icon-192.png',
  '/img/icon-512.png',
  '/img/icon-maskable-512.png',
  '/img/apple-touch-icon.png',
  '/img/logo-wow.png',
  '/img/favicon-32.png',
  '/img/favicon-16.png',
  '/podcast-cover.jpg',
  '/og-image.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

function isAudio(url) {
  return url.hostname === 'github.com' && url.pathname.includes('/releases/download/') && url.pathname.endsWith('.mp3');
}

async function trimAudioCache() {
  const cache = await caches.open(AUDIO_CACHE);
  const keys = await cache.keys();
  // keys are in insertion order; drop oldest beyond MAX_AUDIO
  while (keys.length > MAX_AUDIO) {
    await cache.delete(keys.shift());
  }
}

/* Audio lives on GitHub Releases, which sends no CORS headers, so network
   responses are opaque. Returning an opaque response from the SW breaks
   Chrome's media stack on Range requests (MEDIA_ERR_NETWORK, proven in
   testing 20 Dec 2026). Rule: NEVER intercept audio while online — native
   playback always works — but cache a copy in the background on every play.
   Intercept only when offline, serving the cached copy. */
const audioCached = new Set();
caches.open(AUDIO_CACHE).then((c) => c.keys()).then((keys) => {
  keys.forEach((k) => audioCached.add(k.url));
}).catch(() => {});

async function cacheAudio(url) {
  if (audioCached.has(url)) return;
  try {
    const cache = await caches.open(AUDIO_CACHE);
    if (await cache.match(url, { ignoreSearch: true })) { audioCached.add(url); return; }
    // Prefer a readable (CORS) copy: readable bodies can be range-sliced
    // offline in every browser. GitHub Releases sends no CORS headers today,
    // so this falls back to an opaque copy (plays offline in Firefox;
    // Chrome offline audio then needs the same-origin mirror — see
    // serveCachedAudio). Either way online playback is never touched.
    let res = null;
    try { res = await fetch(url, { mode: 'cors' }); if (!res.ok) res = null; } catch (e) { res = null; }
    if (!res) res = await fetch(url, { mode: 'no-cors' });
    if (res.ok || res.type === 'opaque') {
      await cache.put(url, res);
      audioCached.add(url);
      await trimAudioCache();
      const keys = await cache.keys();
      audioCached.clear();
      keys.forEach((k) => audioCached.add(k.url));
    }
  } catch (e) { /* offline or blocked: playback is unaffected */ }
}

async function sameOriginAudio(request) {
  // Same-origin /audio/*.mp3 (future mirror): readable, so cache-first
  // with proper 206 slicing online and offline.
  const cache = await caches.open(AUDIO_CACHE);
  let cached = await cache.match(request.url, { ignoreSearch: true });
  if (!cached) {
    const res = await fetch(request.url);
    if (res.ok) { await cache.put(request.url, res.clone()); await trimAudioCache(); cached = res; }
    else return res;
  }
  const range = request.headers.get('range');
  if (!range) return cached;
  const buf = await cached.arrayBuffer();
  const m = /bytes=(\d+)-(\d*)/.exec(range);
  if (!m) return cached;
  const start = parseInt(m[1], 10);
  const end = m[2] ? parseInt(m[2], 10) : buf.byteLength - 1;
  const slice = buf.slice(start, end + 1);
  return new Response(slice, {
    status: 206,
    headers: {
      'Content-Type': 'audio/mpeg',
      'Content-Range': 'bytes ' + start + '-' + end + '/' + buf.byteLength,
      'Content-Length': String(slice.byteLength),
      'Accept-Ranges': 'bytes'
    }
  });
}

async function serveCachedAudio(request) {
  const cache = await caches.open(AUDIO_CACHE);
  const cached = await cache.match(request.url, { ignoreSearch: true });
  if (!cached) return fetch(request);
  if (cached.type === 'opaque') return cached; // body not sliceable; play-from-start works
  const range = request.headers.get('range');
  if (!range) return cached;
  const buf = await cached.arrayBuffer();
  const m = /bytes=(\d+)-(\d*)/.exec(range);
  if (!m) return cached;
  const start = parseInt(m[1], 10);
  const end = m[2] ? parseInt(m[2], 10) : buf.byteLength - 1;
  const slice = buf.slice(start, end + 1);
  return new Response(slice, {
    status: 206,
    headers: {
      'Content-Type': 'audio/mpeg',
      'Content-Range': 'bytes ' + start + '-' + end + '/' + buf.byteLength,
      'Content-Length': String(slice.byteLength),
      'Accept-Ranges': 'bytes'
    }
  });
}

async function pageHandler(request) {
  const cache = await caches.open(PAGE_CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch (err) {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    const shell = await caches.match(request.url, { ignoreSearch: true });
    if (shell) return shell;
    if (request.mode === 'navigate') {
      const offline = await caches.match('/offline.html');
      if (offline) return offline;
    }
    throw err;
  }
}

async function shellHandler(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request, { ignoreSearch: true });
  const network = fetch(request).then((response) => {
    if (response.ok) cache.put(request, response.clone());
    return response;
  }).catch(() => cached);
  return cached || network;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  if (isAudio(url)) {
    if (!navigator.onLine) {
      event.respondWith(serveCachedAudio(request));
    } else {
      event.waitUntil(cacheAudio(request.url)); // native playback; cache copy in background
    }
    return;
  }
  if (url.origin === self.location.origin && url.pathname.startsWith('/audio/') && url.pathname.endsWith('.mp3')) {
    event.respondWith(sameOriginAudio(request));
    return;
  }
  // Cloudflare audio proxy (Route 1, 20 Dec 2026): CORS-readable, so the
  // same cache-first + 206 slicing as same-origin audio applies.
  if (url.hostname === 'wow-push.wowmoneybrief.workers.dev' && url.pathname.startsWith('/audio/') && url.pathname.endsWith('.mp3')) {
    event.respondWith(sameOriginAudio(request));
    return;
  }

  const sameOrigin = url.origin === self.location.origin;
  if (!sameOrigin) return; // let analytics/third parties go straight to network

  if (request.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname === '/feed.xml') {
    event.respondWith(pageHandler(request));
    return;
  }
  event.respondWith(shellHandler(request));
});

/* ---- Push notifications ---- */
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { body: event.data ? event.data.text() : '' }; }
  const title = data.title || "Today's WOW Money Brief is ready";
  const options = {
    body: data.body || 'Your daily 7-minute money brief from Singapore is ready.',
    icon: '/img/icon-192.png',
    badge: '/img/icon-192.png',
    tag: 'wow-daily',
    data: { url: data.url || '/?source=push#listen' }
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || '/?source=push#listen';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ('focus' in client) { client.navigate(target); return client.focus(); }
      }
      return clients.openWindow(target);
    })
  );
});
