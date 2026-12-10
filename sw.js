/**
 * Service Worker - Gestão Financeira (PWA)
 * - Arquivos do app ficam em cache para abrir sem internet
 * - /api/* sempre vai para a rede (sincronização com o banco)
 */
const VERSION = 'v28';
const APP_CACHE = `app-${VERSION}`;
const CDN_CACHE = `cdn-${VERSION}`;
const APP_SHELL = [
  '/', '/index.html', '/styles.css', '/manifest.webmanifest',
  '/modules/accounts.js',
  '/modules/ai_advisor.js',
  '/modules/app.js',
  '/modules/avatars.js',
  '/modules/budgets.js',
  '/modules/charts.js',
  '/modules/cloud_sync.js',
  '/modules/goals.js',
  '/modules/import_b3.js',
  '/modules/auth.js',
  '/modules/security_settings.js',
  '/modules/person_filter.js',
  '/modules/card_cycle.js',
  '/modules/recurring_auto.js',
  '/modules/month_summary.js',
  '/modules/export_xlsx.js',
  '/modules/import_receipt.js',
  '/modules/import_spreadsheet.js',
  '/modules/installments.js',
  '/modules/projections.js',
  '/modules/recurring_calendar.js',
  '/modules/reports.js',
  '/modules/storage.js',
  '/modules/transactions.js',
  '/modules/utils.js',
  '/modules/voice_input.js',
  '/assets/avatar_ju.jpg',
  '/assets/avatar_ozi.jpg',
  '/assets/logo_familia_martins.jpg',
  '/assets/logo_opcao1_emblema_m.jpg',
  '/assets/logo_opcao2_infinito_uniao.jpg',
  '/assets/logo_opcao3_crescimento_m.jpg',
  '/assets/icons/apple-touch-icon.png',
  '/assets/icons/favicon-32.png',
  '/assets/icons/icon-192.png',
  '/assets/icons/icon-512.png',
];
const CDN_HOSTS = ['unpkg.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(APP_CACHE)
      .then((cache) => cache.addAll(APP_SHELL.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== APP_CACHE && k !== CDN_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // API: sempre rede (nunca servir dados antigos do banco)
  if (url.origin === self.location.origin && url.pathname.startsWith('/api/')) return;

  // Páginas: rede primeiro, cache se estiver offline
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          const copy = res.clone();
          caches.open(APP_CACHE).then((c) => c.put('/index.html', copy));
          return res;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  // Arquivos do app: rede primeiro (sempre a versão mais nova), cache se estiver offline
  if (url.origin === self.location.origin) {
    event.respondWith(networkFirst(request, APP_CACHE));
    return;
  }

  // Bibliotecas e fontes de CDN: cache primeiro
  if (CDN_HOSTS.includes(url.hostname)) {
    event.respondWith(
      caches.match(request).then((cached) => cached || fetch(request).then((res) => {
        if (res.ok || res.type === 'opaque') {
          const copy = res.clone();
          caches.open(CDN_CACHE).then((c) => c.put(request, copy));
        }
        return res;
      }))
    );
  }
});

function networkFirst(request, cacheName) {
  return fetch(request)
    .then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(cacheName).then((c) => c.put(request, copy));
      }
      return res;
    })
    .catch(() => caches.match(request, { ignoreSearch: true }));
}
