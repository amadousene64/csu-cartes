/* Service worker SEN-CSU : rend l'application installable et accélère le chargement.
   Les données (API Apps Script) ne sont JAMAIS mises en cache : elles viennent toujours du serveur. */
const VERSION = 'sen-csu-v11';
const COQUILLE = ['/', '/index.html', '/app.js', '/styles.css', '/config.js', '/referentiel.js', '/ocr-cni.js', '/cadrage.js', '/manifest.json',
  '/img/logo-sen-csu.png', '/img/logo-sen-csu-carre.jpg', '/img/icon-192.png', '/img/favicon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(COQUILLE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((cles) => Promise.all(cles.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return; // appels API (POST) : jamais interceptés
  const url = new URL(req.url);
  if (url.hostname.endsWith('google.com') || url.hostname.endsWith('googleusercontent.com')) return;
  const bibliotheque = url.hostname === 'cdn.jsdelivr.net' || url.hostname.endsWith('fonts.googleapis.com') || url.hostname.endsWith('fonts.gstatic.com');
  if (bibliotheque) {
    // bibliothèques versionnées : cache d'abord
    e.respondWith(caches.match(req).then((r) => r || fetch(req).then((rep) => {
      const copie = rep.clone(); caches.open(VERSION).then((c) => c.put(req, copie)); return rep;
    })));
    return;
  }
  if (url.origin === self.location.origin) {
    // fichiers de l'application : réseau d'abord (mises à jour immédiates), cache si hors ligne
    e.respondWith(fetch(req).then((rep) => {
      if (rep.ok) { const copie = rep.clone(); caches.open(VERSION).then((c) => c.put(req, copie)); }
      return rep;
    }).catch(() => caches.match(req).then((r) => r || caches.match('/index.html'))));
  }
});
