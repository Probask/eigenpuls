// Immer zuerst das Netz, damit Updates ankommen. Der Zwischenspeicher dient nur ohne Internet.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open('eigenpuls').then((c) => c.put(e.request, copy))) }
        return r
      })
      .catch(async () => (await caches.match(e.request, { ignoreSearch: true })) ?? Response.error()),
  )
})
