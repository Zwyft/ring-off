import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { Loader2, Smartphone } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { api } from '@/lib/api'
import {
  disablePushNotifications, enablePushNotifications, getExistingPushSubscription,
  pushAvailability, serializePushSubscription, subscriptionMatchesKey,
} from '@/lib/push'
import type { Settings } from '@/types'
import {
  Card, Field, INPUT_CLASS, IconTile, Notice, OUTLINE_BUTTON_CLASS, ToggleRow,
} from '@/components/settings/SettingsPrimitives'

type PushUiState = 'loading' | 'disabled' | 'enabled' | 'denied' | 'unsupported' | 'needs-install' | 'error'
type ToggleKey = 'notify_on_motion' | 'notify_on_ding' | 'notify_on_low_battery' | 'notify_on_connection_lost'

interface PushNotice {
  text: string
  tone: 'ok' | 'error'
}

const PUSH_BADGES: Record<PushUiState, { label: string; tone: 'success' | 'destructive' | 'secondary' | 'warning' }> = {
  loading: { label: 'Checking', tone: 'secondary' },
  disabled: { label: 'Off', tone: 'secondary' },
  enabled: { label: 'On', tone: 'success' },
  denied: { label: 'Blocked', tone: 'destructive' },
  unsupported: { label: 'Not supported', tone: 'secondary' },
  'needs-install': { label: 'Home Screen only', tone: 'warning' },
  error: { label: 'Unavailable', tone: 'warning' },
}

const CODE_CLASS = 'break-all rounded bg-accent/60 px-1 py-0.5 font-mono text-xs text-foreground/90'

interface Props {
  open: boolean
  settings: Settings | null
  setSettings: Dispatch<SetStateAction<Settings | null>>
}

export default function SettingsPushCard({ open, settings, setSettings }: Props) {
  const [pushKey, setPushKey] = useState('')
  const [pushState, setPushState] = useState<PushUiState>('loading')
  const [pushBusy, setPushBusy] = useState(false)
  const [pushTesting, setPushTesting] = useState(false)
  const [pushNotice, setPushNotice] = useState<PushNotice | null>(null)
  const [pushReload, setPushReload] = useState(0)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setPushNotice(null)
    setPushKey('')
    const availability = pushAvailability()
    if (availability !== 'supported') {
      setPushState(availability)
      return
    }
    setPushState('loading')
    void (async () => {
      try {
        const config = await api.get<{ public_key: string; subscriptions: number }>('/api/push/key')
        if (cancelled) return
        setPushKey(config.public_key)
        const subscription = await getExistingPushSubscription()
        if (cancelled) return
        if (Notification.permission === 'denied') {
          setPushState('denied')
        } else if (subscription) {
          if (!subscriptionMatchesKey(subscription, config.public_key)) {
            const oldEndpoint = subscription.endpoint
            await subscription.unsubscribe()
            void api.post('/api/push/unsubscribe', { endpoint: oldEndpoint }).catch(() => {})
            if (cancelled) return
            setPushState('disabled')
            setPushNotice({
              text: 'Browser notifications need to be turned on again for this device.',
              tone: 'error',
            })
          } else {
            setPushState('enabled')
            // Keep the server list in sync when a subscription already exists.
            void api.post('/api/push/subscribe', serializePushSubscription(subscription)).catch(() => {
              if (!cancelled) {
                setPushNotice({
                  text: 'This device is on, but Ring Off could not save its subscription. Turn it off and on again.',
                  tone: 'error',
                })
              }
            })
          }
        } else {
          setPushState('disabled')
        }
      } catch (e) {
        if (cancelled) return
        setPushState('error')
        setPushNotice({
          text: e instanceof Error ? e.message : 'Could not check browser notifications.',
          tone: 'error',
        })
      }
    })()
    return () => { cancelled = true }
  }, [open, pushReload])

  async function enablePush() {
    if (!pushKey) return
    setPushBusy(true); setPushNotice(null)
    try {
      const subscription = await enablePushNotifications(pushKey)
      await api.post('/api/push/subscribe', serializePushSubscription(subscription))
      setPushState('enabled')
      setPushNotice({ text: 'Browser notifications are on for this device.', tone: 'ok' })
    } catch (e) {
      if (typeof Notification !== 'undefined' && Notification.permission === 'denied') {
        setPushState('denied')
      }
      setPushNotice({
        text: e instanceof Error ? e.message : 'Could not turn on browser notifications.',
        tone: 'error',
      })
    } finally {
      setPushBusy(false)
    }
  }

  async function disablePush() {
    setPushBusy(true); setPushNotice(null)
    try {
      const endpoint = await disablePushNotifications()
      if (endpoint) {
        await api.post('/api/push/unsubscribe', { endpoint }).catch(() => {})
      }
      setPushState('disabled')
      setPushNotice({ text: 'Browser notifications are off for this device.', tone: 'ok' })
    } catch (e) {
      setPushNotice({
        text: e instanceof Error ? e.message : 'Could not turn off browser notifications.',
        tone: 'error',
      })
    } finally {
      setPushBusy(false)
    }
  }

  async function sendPushTest() {
    setPushTesting(true); setPushNotice(null)
    try {
      const result = await api.post<{ ok: boolean; sent: number; failed: number }>('/api/push/test', {})
      setPushNotice({
        text: result.failed
          ? `Test sent — ${result.failed} device did not receive it.`
          : 'Test sent — check this device.',
        tone: result.failed ? 'error' : 'ok',
      })
    } catch (e) {
      setPushNotice({
        text: e instanceof Error ? e.message : 'Could not send the test notification.',
        tone: 'error',
      })
    } finally {
      setPushTesting(false)
    }
  }

  const toggle = (key: ToggleKey, val: boolean) =>
    setSettings(s => s ? { ...s, [key]: val } : s)

  return (
    <div className="space-y-3">
      <Card className={pushState === 'enabled'
        ? 'space-y-3 border-emerald-500/25 bg-emerald-500/[0.04] p-4'
        : 'space-y-3 p-4'}
      >
        <div className="flex items-start gap-3">
          <IconTile icon={Smartphone} tone={pushState === 'enabled' ? 'success' : 'primary'} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <p className="text-sm font-medium">Browser notifications</p>
              <Badge variant={PUSH_BADGES[pushState].tone}>{PUSH_BADGES[pushState].label}</Badge>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-foreground/65">
              Direct alerts on this phone or computer. Tap an alert to open that camera's live view.
              Works even without ntfy or Gotify.
            </p>
          </div>
        </div>

        {pushState === 'loading' && (
          <p className="flex items-center gap-2 text-xs text-foreground/65">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking this device…
          </p>
        )}

        {pushState === 'needs-install' && (
          <Notice tone="muted">
            On iPhone and iPad, add Ring Off to the Home Screen and open it from there.
            Then come back here to turn on browser notifications.
          </Notice>
        )}

        {pushState === 'unsupported' && (
          <Notice tone="muted">
            This browser does not support browser notifications. Open Ring Off over HTTPS in a
            current browser, or install it on your Home Screen.
          </Notice>
        )}

        {(pushState === 'disabled' || pushState === 'denied' || pushState === 'error') && (
          <div className="space-y-2">
            {pushState === 'denied' && (
              <Notice tone="muted">
                Notifications are blocked for Ring Off. Allow them in your browser or phone
                settings, then try again.
              </Notice>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={`w-full ${OUTLINE_BUTTON_CLASS}`}
              disabled={pushBusy || pushState === 'error'}
              onClick={enablePush}
            >
              {pushBusy && <Loader2 className="h-4 w-4 animate-spin" />}
              {pushState === 'denied' ? 'Try again' : 'Enable browser notifications'}
            </Button>
            {pushState === 'error' && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 w-full"
                onClick={() => setPushReload(n => n + 1)}
              >
                Check again
              </Button>
            )}
          </div>
        )}

        {pushState === 'enabled' && (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={`flex-1 ${OUTLINE_BUTTON_CLASS}`}
              disabled={pushTesting || pushBusy}
              onClick={sendPushTest}
            >
              {pushTesting && <Loader2 className="h-4 w-4 animate-spin" />}
              Send test notification
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-9 flex-1"
              disabled={pushBusy || pushTesting}
              onClick={disablePush}
            >
              Turn off on this device
            </Button>
          </div>
        )}

        {pushNotice && (
          <Notice tone={pushNotice.tone === 'ok' ? 'success' : 'error'}>
            {pushNotice.text}
          </Notice>
        )}
      </Card>

      <Card className="space-y-4 p-4">
        <Field
          label="Notification URL"
          htmlFor="notify-url"
          hint={(
            <div className="space-y-1">
              <p>
                ntfy.sh:{' '}
                <code className={CODE_CLASS}>https://ntfy.sh/your-topic</code>
              </p>
              <p>
                Gotify:{' '}
                <code className={CODE_CLASS}>https://gotify.host/message?token=TOKEN</code>
              </p>
            </div>
          )}
        >
          <Input
            id="notify-url"
            type="url"
            placeholder="https://ntfy.sh/your-topic"
            value={settings?.notify_url ?? ''}
            onChange={e => setSettings(s => s ? { ...s, notify_url: e.target.value } : s)}
            className={INPUT_CLASS}
          />
        </Field>

        <div className="h-px bg-border/70" />

        <Field
          label="Dashboard URL"
          htmlFor="public-url"
          hint="Used for snapshot images and dashboard buttons in push notifications. ntfy uploads images directly; Gotify loads them from this URL. Leave blank to use RING_OFF_PUBLIC_URL or the HTTPS host."
        >
          <Input
            id="public-url"
            type="url"
            placeholder="https://my-host:8443"
            value={settings?.public_url ?? ''}
            onChange={e => setSettings(s => s ? { ...s, public_url: e.target.value } : s)}
            className={INPUT_CLASS}
          />
        </Field>
      </Card>

      <Card className="divide-y divide-border/70 p-0">
        <ToggleRow
          title="Notify on motion"
          description="Alert when motion is detected."
          checked={settings?.notify_on_motion ?? true}
          onCheckedChange={v => toggle('notify_on_motion', v)}
        />
        <ToggleRow
          title="Notify on doorbell"
          description="Alert when the doorbell rings."
          checked={settings?.notify_on_ding ?? true}
          onCheckedChange={v => toggle('notify_on_ding', v)}
        />
        <ToggleRow
          title="Notify on low battery"
          description="Alert when a device battery drops below the threshold."
          checked={settings?.notify_on_low_battery ?? true}
          onCheckedChange={v => toggle('notify_on_low_battery', v)}
        />
        {settings?.notify_on_low_battery && (
          <div className="px-4 py-3.5">
            <Field
              label={<>Low battery threshold <span className="sr-only">(percent)</span></>}
              htmlFor="battery-threshold"
            >
              <div className="relative max-w-[10rem]">
                <Input
                  id="battery-threshold"
                  type="number"
                  min={1}
                  max={100}
                  value={settings?.low_battery_threshold ?? 20}
                  onChange={e => setSettings(s => s ? { ...s, low_battery_threshold: parseInt(e.target.value) || 20 } : s)}
                  className={`${INPUT_CLASS} pr-10`}
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-foreground/65"
                >
                  %
                </span>
              </div>
            </Field>
          </div>
        )}
        <ToggleRow
          title="Notify on connection lost"
          description="Alert when a device goes offline."
          checked={settings?.notify_on_connection_lost ?? true}
          onCheckedChange={v => toggle('notify_on_connection_lost', v)}
        />
      </Card>

      <Card className="p-4">
        <Field
          label={<>Camera pre-wake after alert <span className="sr-only">(seconds)</span></>}
          htmlFor="prewake-seconds"
          hint="After a motion or doorbell alert, keep the camera awake for this many seconds so the live view starts fast when you tap it. Works even if push notifications are off. Set to 0 to turn it off (0–300 s)."
        >
          <div className="relative max-w-[10rem]">
            <Input
              id="prewake-seconds"
              type="number"
              min={0}
              max={300}
              value={settings?.prewake_seconds ?? 30}
              onChange={e => setSettings(s => s ? { ...s, prewake_seconds: Math.max(0, Math.min(300, parseInt(e.target.value) || 0)) } : s)}
              className={`${INPUT_CLASS} pr-12`}
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-foreground/65"
            >
              sec
            </span>
          </div>
        </Field>
      </Card>
    </div>
  )
}
