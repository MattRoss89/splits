// Offline shell: app files come from the network when online (so updates show at once) and from the cache when offline.
// intervals.icu, Firebase and Google calls are never cached here.
// __BUILD__ is stamped on every deploy, so each release gets a fresh cache and the app notices the update
const CACHE = 'splits-__BUILD__';
const SHELL = ['./', 'index.html', 'styles.css', 'manifest.webmanifest', 'js/app.js', 'js/version.js', 'js/changelog.js', 'js/util.js', 'js/plan.js', 'js/checks.js', 'js/extras.js', 'js/fitness.js',
  'js/intervals.js', 'js/firebase.js', 'js/store.js', 'js/cycle.js', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/favicon.svg', 'icons/icon.svg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const own = u.origin === location.origin && !u.pathname.startsWith('/__/');
  const fonts = /fonts\.(googleapis|gstatic)\.com$/.test(u.hostname);
  if (!own && !fonts) return;
  e.respondWith(
    fetch(e.request).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request).then(r => r || (e.request.mode === 'navigate' ? caches.match('index.html') : Response.error())))
  );
});
