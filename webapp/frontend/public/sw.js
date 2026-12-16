/* Ring Off service worker: browser push notifications and tap handling. */

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

function originUrl(raw, origin) {
  try {
    const parsed = new URL(typeof raw === 'string' && raw ? raw : '/', origin)
    return parsed.origin === origin ? parsed : new URL('/', origin)
  } catch {
    return new URL('/', origin)
  }
}

self.addEventListener('push', (event) => {
  let payload = {}
  if (event.data) {
    try {
      const parsed = event.data.json()
      if (parsed && typeof parsed === 'object') payload = parsed
    } catch {
      payload = { body: event.data.text() }
    }
  }

  const title = typeof payload.title === 'string' && payload.title ? payload.title : 'Ring Off'
  const options = {
    body: typeof payload.body === 'string' ? payload.body : '',
    icon: typeof payload.icon === 'string' ? payload.icon : '/icons/icon-192.png',
    badge: typeof payload.badge === 'string' ? payload.badge : '/icons/icon-192.png',
    timestamp: typeof payload.timestamp === 'number' ? payload.timestamp : Date.now(),
    data: { url: typeof payload.url === 'string' ? payload.url : '/' },
  }
  if (typeof payload.tag === 'string' && payload.tag) {
    options.tag = payload.tag
    options.renotify = true
  }
  event.waitUntil(self.registration.showNotification(title, options))
})

// Some mobile browsers do not implement WindowClient.navigate(). Ask a
// running dashboard to open the camera through its service-worker message
// listener instead, and wait for an acknowledgement before opening a window.
function messageClient(client, target) {
  return new Promise((resolve) => {
    let channel
    try {
      channel = new MessageChannel()
    } catch {
      resolve(false)
      return
    }
    let settled = false
    let timer = null
    const finish = (value) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      try { channel.port1.close() } catch {}
      resolve(value)
    }
    timer = setTimeout(() => finish(false), 350)
    channel.port1.onmessage = () => finish(true)
    try {
      client.postMessage(
        { type: 'ring-off-open-camera', url: target.href },
        [channel.port2],
      )
    } catch {
      finish(false)
    }
  })
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification.data || {}
  const target = originUrl(data.url, self.location.origin)

  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const existing = windows.find((client) => {
      try {
        return new URL(client.url).origin === self.location.origin
      } catch {
        return false
      }
    })
    if (existing) {
      try {
        await existing.focus()
      } catch {
        // Still try the remaining ways to show the camera.
      }
      if (existing.url === target.href) return
      if ('navigate' in existing) {
        try {
          await existing.navigate(target.href)
          return
        } catch {
          // WindowClient.navigate() can reject; fall through to messaging.
        }
      }
      if (await messageClient(existing, target)) return
    }
    if (self.clients.openWindow) await self.clients.openWindow(target.href)
  })())
})

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(base64)
  const output = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i)
  return output
}

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    try {
      const response = await fetch('/api/push/key', { credentials: 'same-origin' })
      if (!response.ok) return
      const config = await response.json()
      if (!config.public_key) return
      const subscription = await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(config.public_key),
      })
      const json = subscription.toJSON()
      await fetch('/api/push/subscribe', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpoint: subscription.endpoint,
          expirationTime: subscription.expirationTime,
          keys: json.keys,
        }),
      })
    } catch {
      // The server removes dead subscriptions when a push fails.
    }
  })())
})
