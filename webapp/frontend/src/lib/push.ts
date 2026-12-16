export type PushAvailability = 'supported' | 'unsupported' | 'needs-install'

export interface PushSubscriptionPayload {
  endpoint: string
  expirationTime: number | null
  keys: { p256dh: string; auth: string }
}

const SW_READY_TIMEOUT_MS = 8_000

function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false
  return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

function isStandaloneApp(): boolean {
  if (typeof window === 'undefined') return false
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true
  return Boolean(standalone || iosStandalone)
}

export function pushAvailability(): PushAvailability {
  if (typeof window !== 'undefined' && window.isSecureContext === false) return 'unsupported'
  if (isIosDevice() && !isStandaloneApp()) return 'needs-install'
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return 'unsupported'
  }
  return 'supported'
}

export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null
  if (typeof window !== 'undefined' && window.isSecureContext === false) return null
  try {
    return await navigator.serviceWorker.register('/sw.js')
  } catch (err) {
    console.warn('Service worker registration failed:', err)
    return null
  }
}

async function activeRegistration(): Promise<ServiceWorkerRegistration> {
  const registration = await registerServiceWorker()
  if (!registration) {
    throw new Error('The background notification script could not start. Open Ring Off over HTTPS and try again.')
  }
  return await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) => {
      window.setTimeout(() => reject(new Error(
        'The background notification script did not start. Reload the page and try again.'
      )), SW_READY_TIMEOUT_MS)
    }),
  ])
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(base64)
  const output = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i)
  return output
}

export function subscriptionMatchesKey(subscription: PushSubscription, publicKey: string): boolean {
  const current = subscription.options?.applicationServerKey
  if (!current) return true
  const bytes = new Uint8Array(current)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i])
  const encoded = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return encoded === publicKey
}

export async function getExistingPushSubscription(): Promise<PushSubscription | null> {
  if (pushAvailability() !== 'supported') return null
  const registration = await activeRegistration()
  return registration.pushManager.getSubscription()
}

export async function enablePushNotifications(publicKey: string): Promise<PushSubscription> {
  if (pushAvailability() !== 'supported') {
    throw new Error('Browser notifications are not available in this browser or tab.')
  }
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') {
    throw new Error(permission === 'denied'
      ? 'Notifications are blocked for Ring Off. Allow them in your browser or phone settings, then try again.'
      : 'Notification permission was not granted. Tap Enable again and choose Allow.')
  }

  const registration = await activeRegistration()
  let subscription = await registration.pushManager.getSubscription()
  if (subscription && !subscriptionMatchesKey(subscription, publicKey)) {
    await subscription.unsubscribe()
    subscription = null
  }
  if (!subscription) {
    try {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      })
    } catch (err) {
      // A subscription made with an older server key can reject subscribe()
      // without exposing the old key. Remove it and try once more.
      const existing = await registration.pushManager.getSubscription()
      if (!existing) throw err
      await existing.unsubscribe()
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      })
    }
  }
  return subscription
}

export async function disablePushNotifications(): Promise<string | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null
  const registration = await navigator.serviceWorker.getRegistration('/')
  const subscription = await registration?.pushManager.getSubscription()
  if (!subscription) return null
  const endpoint = subscription.endpoint
  await subscription.unsubscribe()
  return endpoint
}

export function serializePushSubscription(subscription: PushSubscription): PushSubscriptionPayload {
  const json = subscription.toJSON()
  return {
    endpoint: subscription.endpoint,
    expirationTime: subscription.expirationTime,
    keys: {
      p256dh: json.keys?.p256dh ?? '',
      auth: json.keys?.auth ?? '',
    },
  }
}
