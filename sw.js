/* ==========================================================================
   Japan 2027 — Service Worker (jhb2027-v8-mod-14)
   Cache-first app shell | Network-first vector tiles, Photon API & vault
   ========================================================================== */

const CACHE_SHELL = 'jhb2027-v8-mod-14';
const CACHE_RUNTIME = 'jhb2027-v8-mod-runtime-14';
const RUNTIME_MAX_ENTRIES = 300;

const SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './crypto.js',
  './map.js',
  './ui-itinerary.js',
  './ui-bookings.js',
  './ui-budget.js',
  './ui-events.js',
  './sync.js',
  './ui-assistant.js',
  './app.js'
];

function isMapTileOrApi(url) {
  const host = url.hostname.toLowerCase();
  return (
    host === 'tiles.openfreemap.org' ||
    host.endsWith('.openfreemap.org') ||
    host === 'tile.openstreetmap.org' ||
    host.endsWith('.tile.openstreetmap.org') ||
    host === 'photon.komoot.io' ||
    host === 'unpkg.com' ||
    host === 'cdn.jsdelivr.net'
  );
}

function isEncryptedVault(url) {
  return (
    url.origin === self.location.origin &&
    url.pathname.endsWith('/data.enc.json')
  );
}

function isDemoJson(url) {
  return (
    url.origin === self.location.origin &&
    url.pathname.endsWith('/demo.json')
  );
}

async function trimCache(cacheName, maxItems) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length <= maxItems) return;
    const excess = keys.length - maxItems;
    for (let i = 0; i < excess; i += 1) {
      await cache.delete(keys[i]);
    }
  } catch (_) {
    /* ignore storage cleanup errors */
  }
}

async function networkFirst(request, cacheName, trimLimit, fallbackKey) {
  try {
    const cache = await caches.open(cacheName);
    try {
      const response = await fetch(request);
      if (response && (response.ok || response.type === 'opaque')) {
        try {
          await cache.put(fallbackKey || request, response.clone());
          if (trimLimit) trimCache(cacheName, trimLimit);
        } catch (_) {
          /* ignore quota or opaque put errors */
        }
      }
      return response;
    } catch (_) {
      const cached =
        (await cache.match(request)) ||
        (fallbackKey ? await cache.match(fallbackKey) : null);
      if (cached) return cached;
      return new Response('', { status: 503, statusText: 'Offline' });
    }
  } catch (_) {
    return new Response('', { status: 503, statusText: 'Offline' });
  }
}

async function cacheFirstShell(request) {
  try {
    const cache = await caches.open(CACHE_SHELL);
    const cached = await cache.match(request);
    if (cached) return cached;

    try {
      const response = await fetch(request);
      if (response && response.ok) {
        try {
          await cache.put(request, response.clone());
        } catch (_) {}
      }
      return response;
    } catch (_) {
      if (request.mode === 'navigate') {
        const fallback = await cache.match('./index.html');
        if (fallback) return fallback;
      }
      return new Response('', { status: 503, statusText: 'Offline' });
    }
  } catch (_) {
    return new Response('', { status: 503, statusText: 'Offline' });
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const shellCache = await caches.open(CACHE_SHELL);
      await shellCache.addAll(SHELL_ASSETS);

      try {
        const vaultRes = await fetch('./data.enc.json', { cache: 'no-store' });
        if (vaultRes && vaultRes.ok) {
          const runtimeCache = await caches.open(CACHE_RUNTIME);
          await runtimeCache.put('./data.enc.json', vaultRes.clone());
        }
      } catch (_) {}

      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== CACHE_SHELL && key !== CACHE_RUNTIME)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch (_) {
    return;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  if (isDemoJson(url)) {
    event.respondWith(fetch(request));
    return;
  }

  if (isEncryptedVault(url)) {
    event.respondWith(networkFirst(request, CACHE_RUNTIME, 0, './data.enc.json'));
    return;
  }

  if (isMapTileOrApi(url)) {
    event.respondWith(networkFirst(request, CACHE_RUNTIME, RUNTIME_MAX_ENTRIES, null));
    return;
  }

  if (url.origin === self.location.origin) {
    event.respondWith(cacheFirstShell(request));
  }
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
