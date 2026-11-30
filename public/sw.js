// Service Worker — фоновый помощник приложения.
// Этап 1: даёт приложению открываться без интернета (берёт файлы из кэша).
// Этап 4: принимает push-уведомления от сервера и показывает их.

const CACHE = 'daily-planner-v5';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Стратегия «сначала сеть»: всегда берём свежую версию,
// а если интернета нет — показываем сохранённую копию.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((cache) => cache.put(req, copy));
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || caches.match('./')))
  );
});

// ---------- Push-уведомления ----------
// Сервер присылает { title, body, tag, url, badge } — показываем уведомление
// и обновляем число на иконке приложения (badge — сколько дел на сегодня + просроченные).
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data?.text() };
  }
  // Ошибка значка не должна помешать показать само уведомление.
  const updateBadge = async () => {
    try {
      if (typeof data.badge !== 'number' || !('setAppBadge' in self.navigator)) return;
      if (data.badge > 0) await self.navigator.setAppBadge(data.badge);
      else await self.navigator.clearAppBadge();
    } catch {
      /* не поддерживается */
    }
  };
  event.waitUntil(
    updateBadge().then(() => self.registration.showNotification(data.title || 'Daily Planner', {
      body: data.body || '',
      icon: 'icon-192.png',
      badge: 'icon-192.png',
      tag: data.tag,          // одно и то же дело не дублируется в списке уведомлений
      data: { url: data.url || './' },
    }))
  );
});

// Нажали на уведомление — открываем приложение сразу на этом деле.
// Если приложение уже открыто — показываем его и передаём, какое дело открыть.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || './';
  const params = new URL(url, self.location.href).searchParams;
  const taskId = params.get('task');
  const view = params.get('view');
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ('focus' in client) {
          if (taskId) client.postMessage({ type: 'open-task', id: taskId });
          if (view) client.postMessage({ type: 'open-view', view });
          return client.focus();
        }
      }
      return self.clients.openWindow(url);
    })
  );
});
