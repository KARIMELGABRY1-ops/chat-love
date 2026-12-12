const CACHE = 'chatlove-v19';
const API = 'https://chat-love.gabaly-platform.workers.dev';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'manifest.webmanifest', 'assets/icon.svg', 'assets/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});
/* network first, cache as offline fallback: new versions land without a stale cache */
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        const copy = r.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
        return r;
      })
      .catch(() => caches.match(e.request).then((hit) => hit || caches.match('index.html')))
  );
});

/* ---------- notifications ---------- */
function idbGet(key) {
  return new Promise((res) => {
    try {
      const r = indexedDB.open('chatlove', 1);
      r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('kv')) r.result.createObjectStore('kv'); };
      r.onsuccess = () => {
        try {
          const tx = r.result.transaction('kv', 'readonly');
          const g = tx.objectStore('kv').get(key);
          g.onsuccess = () => res(g.result || null);
          g.onerror = () => res(null);
        } catch { res(null); }
      };
      r.onerror = () => res(null);
    } catch { res(null); }
  });
}

async function apiGet(path, token) {
  const r = await fetch(API + path, { headers: { Authorization: 'Bearer ' + token } });
  if (!r.ok) return null;
  return r.json();
}

self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    let title = 'Chat Love';
    let body = 'وصلتك رسالة جديدة';
    try {
      const token = await idbGet('token');
      if (token) {
        const st = await apiGet('/api/state', token);
        if (st && st.me) {
          const fromOther = st.last_message && st.last_message.slot !== st.me.slot;
          if (fromOther) {
            title = st.other ? st.other.display : title;
            const last = await apiGet('/api/messages?limit=1', token);
            const m = last && last.messages && last.messages[last.messages.length - 1];
            if (m && m.slot !== st.me.slot) {
              body = m.kind === 'text' ? m.body
              : m.kind === 'image' ? '📷 صورة'
              : m.kind === 'voice' ? '🎤 رسالة صوتية'
              : m.kind === 'video' ? '🎥 فيديو'
              : m.kind === 'sticker' ? 'ستيكر'
              : m.kind === 'doc' ? '📄 ملف'
              : m.kind === 'location' ? '📍 موقع'
              : m.kind === 'call' ? '📞 مكالمة'
              : 'رسالة جديدة';
            }
          }
        }
      }
    } catch {}
    await self.registration.showNotification(title, {
      body,
      icon: 'assets/icon-192.png',
      badge: 'assets/icon-192.png',
      dir: 'rtl',
      lang: 'ar',
      tag: 'chatlove',
      renotify: true,
      data: { url: './' }
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) {
      if (c.url.includes('chat-love')) return c.focus();
    }
    return self.clients.openWindow('./');
  })());
});
