// Service worker: app werkt offline. Netwerk eerst, cache als terugval.
const CACHE = 'loopschema-v10';
const ASSETS = ['./', 'index.html', 'welkom.html', 'css/style.css', 'js/app.js', 'js/plan.js', 'js/vdot.js', 'js/dates.js', 'js/workouts.js',
  'js/intervals.js', 'js/store.js', 'js/adapt.js', 'js/feedback.js', 'js/extras.js', 'js/icons.js', 'fonts/sofia-sans.woff2', 'fonts/sofia-sans-extra-condensed.woff2', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // API-verzoeken niet cachen
  e.respondWith(
    fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request).then((r) => r || caches.match('index.html')))
  );
});
