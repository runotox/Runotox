/* Runotox service worker — cache shell + Web Push (FCM) */
const CACHE = "rtk-shell-v3";
const SHELL = ["./", "./index.html", "./manifest.webmanifest", "./logo-192.png", "./logo-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL).catch(() => {})).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  if (u.origin !== self.location.origin) return;
  // Network-first for HTML so UI updates instantly; cache fallback for offline
  if (e.request.mode === "navigate" || u.pathname.endsWith(".html") || u.pathname === "/" || u.pathname.endsWith("/")) {
    e.respondWith(
      fetch(e.request)
        .then((r) => {
          const copy = r.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
          return r;
        })
        .catch(() => caches.match(e.request).then((r) => r || caches.match("./")))
    );
    return;
  }
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => {
      if (r.ok && (u.pathname.endsWith(".png") || u.pathname.endsWith(".webmanifest"))) {
        const copy = r.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
      }
      return r;
    }).catch(() => hit))
  );
});

/* FCM / Web Push payload */
self.addEventListener("push", (e) => {
  let data = { title: "Runotox", body: "Новое уведомление", url: "./", tag: "rtk" };
  try {
    if (e.data) {
      const j = e.data.json ? e.data.json() : JSON.parse(e.data.text());
      data = { ...data, ...j, ...(j.notification || {}), ...(j.data || {}) };
    }
  } catch (_) {}
  const title = data.title || "Runotox";
  const opts = {
    body: data.body || data.message || "Новое сообщение",
    icon: data.icon || "./logo-192.png",
    badge: data.badge || "./logo-192.png",
    tag: data.tag || data.chatId || data.cid || "rtk-" + Date.now(),
    renotify: true,
    requireInteraction: !!(data.requireInteraction || data.type === "call"),
    data: { url: data.url || data.link || (data.chatId ? "./?chat=" + data.chatId : "./"), type: data.type || "msg", chatId: data.chatId || data.cid || "" },
    actions: data.type === "call"
      ? [{ action: "accept", title: "Ответить" }, { action: "decline", title: "Отклонить" }]
      : [{ action: "open", title: "Открыть" }]
  };
  e.waitUntil(self.registration.showNotification(title, opts));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const d = e.notification.data || {};
  let url = d.url || "./";
  if (e.action === "decline") return;
  if (d.chatId && !url.includes("chat=")) url = "./?chat=" + encodeURIComponent(d.chatId);
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url.includes(self.location.origin) && "focus" in c) {
          c.postMessage({ type: "rtk-notif-click", chatId: d.chatId, notifType: d.type });
          return c.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(url);
    })
  );
});

self.addEventListener("message", (e) => {
  if (e.data === "skipWaiting") self.skipWaiting();
});
