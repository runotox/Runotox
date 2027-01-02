/* Runotox service worker — кеш приложения и фото + Web Push (FCM) */
const CACHE = "rtk-shell-v7";
const MEDIA = "rtk-media-v1";
const MEDIA_MAX = 300;
const SHELL = ["./", "./index.html", "./manifest.webmanifest", "./privacy.html", "./terms.html", "./delete-account.html", "./logo-192.png", "./logo-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => {})))).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== MEDIA).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function save(name, req, res, max) {
  try {
    const c = await caches.open(name);
    await c.put(req, res);
    if (max) {
      const keys = await c.keys();
      await Promise.all(keys.slice(0, Math.max(0, keys.length - max)).map((k) => c.delete(k)));
    }
  } catch (_) {}
}

/* HTML: сначала сеть, а если её нет или она дольше 4 с — копия из телефона */
async function page(e) {
  const net = fetch(e.request).then(async (r) => {
    if (r.ok) await save(CACHE, e.request, r.clone());
    return r;
  });
  e.waitUntil(net.catch(() => {}));
  const saved = async () => (await caches.match(e.request, { ignoreSearch: true })) || caches.match("./");
  const slow = new Promise((res) => setTimeout(res, 4000)).then(saved);
  try {
    return (await Promise.race([net, slow])) || (await net);
  } catch (_) {
    return (await saved()) || new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="background:#0c0720;color:#fff;font:18px system-ui;text-align:center;padding:30vh 20px">Нет интернета<br><br><button onclick="location.reload()">Повторить</button>', { headers: { "Content-Type": "text/html; charset=utf-8" } });
  }
}

/* Фото, иконки, Firebase SDK: сначала из телефона */
async function cacheFirst(e, name, max, cross) {
  const hit = await caches.match(e.request.url);
  if (hit) return hit;
  let r;
  try {
    r = await fetch(e.request.url, cross ? { mode: "cors", credentials: "omit", cache: "reload" } : {});
  } catch (_) {
    return fetch(e.request);
  }
  if (r.status === 200) e.waitUntil(save(name, e.request.url, r.clone(), max));
  return r;
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const u = new URL(req.url);
  if (req.method !== "GET" || req.headers.has("range")) return;
  const own = u.origin === self.location.origin;

  if (own && (req.mode === "navigate" || u.pathname.endsWith(".html") || u.pathname.endsWith("/"))) {
    e.respondWith(page(e));
  } else if (req.destination === "image" && u.hostname.endsWith(".r2.dev")) {
    e.respondWith(cacheFirst(e, MEDIA, MEDIA_MAX, true));
  } else if (u.hostname === "www.gstatic.com" && u.pathname.startsWith("/firebasejs/")) {
    e.respondWith(cacheFirst(e, CACHE, 0, true));
  } else if (own && /\.(png|webp|webmanifest)$/.test(u.pathname)) {
    e.respondWith(cacheFirst(e, CACHE, 0, false));
  }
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
