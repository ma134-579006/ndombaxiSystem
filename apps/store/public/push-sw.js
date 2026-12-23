/* LPS Vendas — notificações do telemóvel e do computador (Web Push). */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
// Vazio de propósito: até 2023 o Chrome (Android 4 a 7 e Windows 7 e 8 não têm mais novo) só deixava instalar a app se isto
// existisse. Sem ele, «Instalar» mostrava os passos em vez de instalar. Os pedidos seguem como sempre.
self.addEventListener('fetch', () => {});

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = {}; }
  const title = d.title || 'LPS Vendas';
  const kw = title === 'LPS Kwanza';
  e.waitUntil(self.registration.showNotification(title, {
    body: d.body || 'Tens uma nova notificação',
    icon: kw ? '/kwanza-icon-512.png' : '/logo.png',
    badge: '/favicon-32.png',
    tag: d.tag || 'lps',
    renotify: true,
    data: { url: d.url || '/' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    const target = new URL(url, self.location.origin);
    for (const c of cs) {
      if (new URL(c.url).origin === target.origin && 'focus' in c) {
        if ('navigate' in c && c.url !== target.href) c.navigate(target.href).catch(() => undefined);
        return c.focus();
      }
    }
    return self.clients.openWindow(target.href);
  }));
});
