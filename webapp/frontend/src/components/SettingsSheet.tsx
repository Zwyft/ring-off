import { useEffect, useState } from 'react'
import { Loader2, CheckCircle2 } from 'lucide-react'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Separator } from '@/components/ui/separator'
import { Badge } from '@/components/ui/badge'
import CameraEditor from '@/components/CameraEditor'
import { api } from '@/lib/api'
import { RING_STATUS, type RingState } from '@/lib/ringStatus'
import type { AidotCountry, LightsState, Settings, Status } from '@/types'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCamerasChanged?: () => void
}

export default function SettingsSheet({ open, onOpenChange, onCamerasChanged }: Props) {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [ringState, setRingState] = useState<RingState>('checking')
  const [haUrl, setHaUrl] = useState('')
  const [haToken, setHaToken] = useState('')
  const [aidotPassword, setAidotPassword] = useState('')
  const [countries, setCountries] = useState<AidotCountry[]>([])
  const [lightState, setLightState] = useState<LightsState | null>(null)
  const [lightRetrying, setLightRetrying] = useState(false)
  const [newPassword, setNewPassword] = useState('')
  const [currentPassword, setCurrentPassword] = useState('')
  const [pwError, setPwError] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const [pwSaving, setPwSaving] = useState(false)
  const [pwSaved, setPwSaved] = useState(false)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setRingState('checking')
    api.get<Settings>('/api/settings').then(s => {
      if (cancelled) return
      setSettings(s)
      setHaUrl(s.ha_url)
    })
    api.get<Status>('/api/status')
      .then(s => { if (!cancelled) setRingState(s.ring_configured ? 'signed_in' : 'not_signed_in') })
      .catch(() => { if (!cancelled) setRingState('unavailable') })
    api.get<AidotCountry[]>('/api/lights/countries')
      .then(setCountries)
      .catch(() => setCountries([]))
    return () => { cancelled = true }
  }, [open])

  function refreshLightState() {
    api.get<LightsState>('/api/lights').then(setLightState).catch(() => {})
  }

  useEffect(() => {
    if (!open || !settings?.aidot_username || !settings.aidot_password_set) return
    refreshLightState()
    const timer = setInterval(refreshLightState, 2000)
    return () => clearInterval(timer)
  }, [open, settings?.aidot_username, settings?.aidot_password_set])

  async function retryLights() {
    setLightRetrying(true)
    try {
      await api.post('/api/lights/reload', {})
    } catch {
      // The status read below still shows the problem.
    }
    setTimeout(() => {
      refreshLightState()
      setLightRetrying(false)
    }, 1500)
  }

  async function save() {
    if (!settings) return
    setSaving(true); setError(''); setSaved(false)
    try {
      await api.post('/api/settings', {
        ha_url:                    haUrl,
        ha_token:                  haToken || undefined,
        record_motion:             settings.record_motion,
        record_ding:               settings.record_ding,
        record_duration:           settings.record_duration,
        retention_days:            settings.retention_days,
        notify_url:                settings.notify_url,
        public_url:                settings.public_url,
        notify_on_motion:          settings.notify_on_motion,
        notify_on_ding:            settings.notify_on_ding,
        notify_on_low_battery:     settings.notify_on_low_battery,
        low_battery_threshold:     settings.low_battery_threshold,
        notify_on_connection_lost: settings.notify_on_connection_lost,
        prewake_seconds:           settings.prewake_seconds,
        ha_entity_filter:          settings.ha_entity_filter,
        aidot_username:            settings.aidot_username,
        aidot_password:            aidotPassword || undefined,
        aidot_country:             settings.aidot_country,
      })
      if (aidotPassword) {
        setSettings(s => s ? { ...s, aidot_password_set: true } : s)
        setAidotPassword('')
      }
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  async function rerunSetup() {
    await api.post('/api/setup/reset', {})
    location.reload()   // App re-reads /api/setup/state and shows the wizard
  }

  async function savePassword() {
    setPwSaving(true); setPwError('')
    try {
      await api.post('/api/app/set-password', {
        password: newPassword,
        current_password: currentPassword,
      })
      setNewPassword(''); setCurrentPassword('')
      setPwSaved(true)
      setTimeout(() => setPwSaved(false), 2000)
      if (settings) setSettings({ ...settings, app_password_set: Boolean(newPassword) })
    } catch (e) {
      setPwError(e instanceof Error ? e.message : 'Could not change the password')
    } finally {
      setPwSaving(false)
    }
  }

  const toggle = (key: 'record_motion' | 'record_ding' | 'notify_on_motion' | 'notify_on_ding' | 'notify_on_low_battery' | 'notify_on_connection_lost', val: boolean) =>
    setSettings(s => s ? { ...s, [key]: val } : s)

  const ringView = RING_STATUS[ringState]
  const currentCountry = settings?.aidot_country || 'US'
  const baseCountries = countries.length
    ? countries
    : [{ id: 'US', name: 'United States', region: 'US' }]
  const countryOptions = baseCountries.some(c => c.id === currentCountry)
    ? baseCountries
    : [{ id: currentCountry, name: currentCountry, region: '' }, ...baseCountries]

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Settings</SheetTitle>
        </SheetHeader>

        <div className="px-6 pb-6 space-y-6 mt-2">

          {/* Ring Account */}
          <div className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Ring Account</h3>
            <div className="flex items-center justify-between rounded-lg border border-border bg-accent/30 px-4 py-3">
              <div>
                <p className="text-sm font-medium">Status</p>
                <p className="text-xs text-muted-foreground mt-0.5">{ringView.detail}</p>
              </div>
              <Badge variant={ringView.tone}>{ringView.label}</Badge>
            </div>
            <Button variant="outline" size="sm" className="w-full" onClick={rerunSetup}>
              Run setup again
            </Button>
            <p className="text-xs text-muted-foreground">
              Re-checks your services, lets you sign in to Ring again, and re-scans for devices.
            </p>
          </div>

          <Separator />

          {/* Cameras */}
          <div className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Cameras</h3>
            <p className="text-xs text-muted-foreground">
              Rename a camera or hide it from the dashboard. Changes apply immediately — no restart, no re-running setup.
            </p>
            {open && <CameraEditor confirmInline onSaved={onCamerasChanged} />}
          </div>

          <Separator />

          {/* Linkind / AiDot lights */}
          <div className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Linkind / AiDot Lights</h3>
            <p className="text-xs text-muted-foreground">
              Sign in with your AiDot app account (the app that controls your Linkind bulb).
              Ring Off reads your lights and their effects — including Flame — from the AiDot cloud,
              then controls them on your local network and shows them on the dashboard.
            </p>

            <div className="space-y-2">
              <Label htmlFor="aidot-user">E-mail</Label>
              <Input
                id="aidot-user"
                type="email"
                autoComplete="username"
                placeholder="you@example.com"
                value={settings?.aidot_username ?? ''}
                onChange={e => setSettings(s => s ? { ...s, aidot_username: e.target.value } : s)}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="aidot-password">Password</Label>
              <Input
                id="aidot-password"
                type="password"
                autoComplete="current-password"
                placeholder={settings?.aidot_password_set ? '(saved — enter new to update)' : 'AiDot account password'}
                value={aidotPassword}
                onChange={e => setAidotPassword(e.target.value)}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="aidot-country">Country</Label>
              <select
                id="aidot-country"
                value={currentCountry}
                onChange={e => setSettings(s => s ? { ...s, aidot_country: e.target.value } : s)}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {countryOptions.map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">
                The country you chose when you created the AiDot account.
              </p>
            </div>

            {settings?.aidot_username && settings?.aidot_password_set && (
              <div className="rounded-lg border border-border bg-card px-3 py-2 space-y-2">
                {!lightState ? (
                  <p className="text-xs text-muted-foreground">Checking AiDot account…</p>
                ) : lightState.status === 'connecting' ? (
                  <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                    <Loader2 className="h-3 w-3 animate-spin" /> Connecting to AiDot…
                  </p>
                ) : lightState.status === 'error' ? (
                  <p className="text-xs text-destructive">
                    {lightState.error || 'Could not connect to the AiDot cloud.'}
                  </p>
                ) : lightState.lights.length > 0 ? (
                  <p className="text-xs text-emerald-400">
                    Connected. {lightState.lights.length} light{lightState.lights.length !== 1 ? 's' : ''} found. Open the dashboard to control them.
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Connected, but no Linkind lights with local control were found.
                  </p>
                )}
                {aidotPassword && (
                  <p className="text-xs text-amber-400">
                    New password typed. Click Save account and connect.
                  </p>
                )}
                <Button
                  type="button"
                  variant="outline"
                  className="w-full h-8 text-xs"
                  onClick={() => { if (aidotPassword) save(); else retryLights() }}
                  disabled={saving || lightRetrying || (!aidotPassword && lightState?.status === 'connecting')}
                >
                  {aidotPassword
                    ? (saving ? 'Saving…' : 'Save account and connect')
                    : (lightRetrying ? 'Checking…' : 'Reconnect / Try again')}
                </Button>
              </div>
            )}
          </div>

          <Separator />

          {/* Recording */}
          <div className="space-y-4">
            <h3 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Video Recording</h3>
            <p className="text-xs text-muted-foreground">Automatically record a video clip when events occur</p>

            <div className="space-y-3">
              <div className="flex items-center justify-between rounded-lg border border-border px-4 py-3">
                <div>
                  <p className="text-sm font-medium">Record on Motion</p>
                  <p className="text-xs text-muted-foreground mt-0.5">Save a clip when motion is detected</p>
                </div>
                <Switch
                  checked={settings?.record_motion ?? true}
                  onCheckedChange={v => toggle('record_motion', v)}
                />
              </div>

              <div className="flex items-center justify-between rounded-lg border border-border px-4 py-3">
                <div>
                  <p className="text-sm font-medium">Record on Doorbell</p>
                  <p className="text-xs text-muted-foreground mt-0.5">Save a clip when the doorbell is pressed</p>
                </div>
                <Switch
                  checked={settings?.record_ding ?? true}
                  onCheckedChange={v => toggle('record_ding', v)}
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="duration">Clip Duration (seconds)</Label>
                <Input
                  id="duration"
                  type="number"
                  min={10}
                  max={300}
                  value={settings?.record_duration ?? 60}
                  onChange={e => setSettings(s => s ? { ...s, record_duration: parseInt(e.target.value) || 60 } : s)}
                />
                <p className="text-xs text-muted-foreground">How long to record after an event (10–300 s)</p>
              </div>

              <div className="space-y-2">
                <Label htmlFor="retention">Clip Retention (days)</Label>
                <Input
                  id="retention"
                  type="number"
                  min={0}
                  value={settings?.retention_days ?? 30}
                  onChange={e => setSettings(s => s ? { ...s, retention_days: parseInt(e.target.value) || 0 } : s)}
                />
                <p className="text-xs text-muted-foreground">
                  Automatically delete recordings older than this many days. Set to 0 to keep forever.
                </p>
              </div>
            </div>
          </div>

          <Separator />

          {/* Notifications */}
          <div className="space-y-4">
            <h3 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Push Notifications</h3>
            <p className="text-xs text-muted-foreground">
              Send a push notification on events. Compatible with{' '}
              <span className="font-medium text-foreground">ntfy.sh</span> and{' '}
              <span className="font-medium text-foreground">Gotify</span>.
              Ring Off also uses this URL to warn when the HTTPS certificate has 30 days or fewer left.
            </p>

            <div className="space-y-2">
              <Label htmlFor="notify-url">Notification URL</Label>
              <Input
                id="notify-url"
                type="url"
                placeholder="https://ntfy.sh/your-topic"
                value={settings?.notify_url ?? ''}
                onChange={e => setSettings(s => s ? { ...s, notify_url: e.target.value } : s)}
              />
              <p className="text-xs text-muted-foreground">
                ntfy.sh: <code className="text-foreground">https://ntfy.sh/your-topic</code>
                {' · '}Gotify: <code className="text-foreground">https://gotify.host/message?token=TOKEN</code>
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="public-url">Dashboard URL</Label>
              <Input
                id="public-url"
                type="url"
                placeholder="https://my-host:8443"
                value={settings?.public_url ?? ''}
                onChange={e => setSettings(s => s ? { ...s, public_url: e.target.value } : s)}
              />
              <p className="text-xs text-muted-foreground">
                Used for snapshot images and dashboard buttons in push notifications.
                Tapping the notification opens the snapshot. ntfy uploads the image
                directly; Gotify loads it from this URL. Leave blank to use
                RING_OFF_PUBLIC_URL or the HTTPS host.
              </p>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between rounded-lg border border-border px-4 py-3">
                <p className="text-sm font-medium">Notify on Motion</p>
                <Switch
                  checked={settings?.notify_on_motion ?? true}
                  onCheckedChange={v => toggle('notify_on_motion', v)}
                />
              </div>
              <div className="flex items-center justify-between rounded-lg border border-border px-4 py-3">
                <p className="text-sm font-medium">Notify on Doorbell</p>
                <Switch
                  checked={settings?.notify_on_ding ?? true}
                  onCheckedChange={v => toggle('notify_on_ding', v)}
                />
              </div>
              <div className="flex items-center justify-between rounded-lg border border-border px-4 py-3">
                <div>
                  <p className="text-sm font-medium">Notify on Low Battery</p>
                  <p className="text-xs text-muted-foreground mt-0.5">Alert when a device battery drops below the threshold</p>
                </div>
                <Switch
                  checked={settings?.notify_on_low_battery ?? true}
                  onCheckedChange={v => toggle('notify_on_low_battery', v)}
                />
              </div>
              {settings?.notify_on_low_battery && (
                <div className="space-y-2 pl-1">
                  <Label htmlFor="battery-threshold">Low Battery Threshold (%)</Label>
                  <Input
                    id="battery-threshold"
                    type="number"
                    min={1}
                    max={100}
                    value={settings?.low_battery_threshold ?? 20}
                    onChange={e => setSettings(s => s ? { ...s, low_battery_threshold: parseInt(e.target.value) || 20 } : s)}
                  />
                </div>
              )}
              <div className="flex items-center justify-between rounded-lg border border-border px-4 py-3">
                <div>
                  <p className="text-sm font-medium">Notify on Connection Lost</p>
                  <p className="text-xs text-muted-foreground mt-0.5">Alert when a device goes offline</p>
                </div>
                <Switch
                  checked={settings?.notify_on_connection_lost ?? true}
                  onCheckedChange={v => toggle('notify_on_connection_lost', v)}
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="prewake-seconds">Camera Pre-wake After Alert (seconds)</Label>
              <Input
                id="prewake-seconds"
                type="number"
                min={0}
                max={300}
                value={settings?.prewake_seconds ?? 30}
                onChange={e => setSettings(s => s ? { ...s, prewake_seconds: Math.max(0, Math.min(300, parseInt(e.target.value) || 0)) } : s)}
              />
              <p className="text-xs text-muted-foreground">
                After a motion or doorbell alert, keep the camera awake for this many seconds
                so the live view starts fast when you tap it. Works even if push notifications
                are off. Set to 0 to turn it off (0–300 s).
              </p>
            </div>
          </div>

          <Separator />

          {/* Home Assistant */}
          <div className="space-y-4">
            <h3 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">Home Assistant</h3>

            <div className="space-y-2">
              <Label htmlFor="ha-url">URL</Label>
              <Input id="ha-url" type="url" placeholder="http://homeassistant.local:8123"
                value={haUrl} onChange={e => setHaUrl(e.target.value)} />
            </div>

            <div className="space-y-2">
              <Label htmlFor="ha-token">Long-Lived Access Token</Label>
              <Input id="ha-token" type="password"
                placeholder={settings?.ha_token_set ? '(saved — enter new to update)' : 'Paste token here'}
                value={haToken} onChange={e => setHaToken(e.target.value)} />
              <p className="text-xs text-muted-foreground">
                Create one in HA → Profile → Long-Lived Access Tokens
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="ha-filter">Entity Filter</Label>
              <Input id="ha-filter" placeholder="ring, doorbell"
                value={settings?.ha_entity_filter ?? ''}
                onChange={e => setSettings(s => s ? { ...s, ha_entity_filter: e.target.value } : s)} />
              <p className="text-xs text-muted-foreground">
                Comma-separated terms matched against entity ids and friendly names.
                Leave blank for <code className="text-foreground">ring, doorbell</code> —
                add your own language's words if your entities are not named in English.
              </p>
            </div>
          </div>

          {error && (
            <p className="text-sm text-destructive bg-destructive/10 rounded-lg px-3 py-2">{error}</p>
          )}

          <Button className="w-full" onClick={save} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {saved && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
            {saved ? 'Saved!' : saving ? 'Saving…' : 'Save Settings'}
          </Button>

          <Separator />

          {/* App Authentication */}
          <div className="space-y-4">
            <h3 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">App Access</h3>
            <p className="text-xs text-muted-foreground">
              Password-protect this dashboard. Leave blank to remove the password.
            </p>

            <div className="flex items-center justify-between rounded-lg border border-border bg-accent/30 px-4 py-3">
              <div>
                <p className="text-sm font-medium">Password Protection</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {settings?.app_password_set ? 'A password is set' : 'No password set'}
                </p>
              </div>
              <Badge variant={settings?.app_password_set ? 'success' : 'secondary'}>
                {settings?.app_password_set ? 'Enabled' : 'Disabled'}
              </Badge>
            </div>

            {settings?.app_password_set && (
              <div className="space-y-2">
                <Label htmlFor="current-password">Current Password</Label>
                <Input
                  id="current-password"
                  type="password"
                  placeholder="Required to change or remove"
                  value={currentPassword}
                  onChange={e => setCurrentPassword(e.target.value)}
                />
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="app-password">New Password</Label>
              <Input
                id="app-password"
                type="password"
                placeholder={settings?.app_password_set ? '(blank removes the password)' : 'Set a password…'}
                value={newPassword}
                onChange={e => setNewPassword(e.target.value)}
              />
            </div>

            {pwError && (
              <p className="text-sm text-destructive bg-destructive/10 rounded-lg px-3 py-2">{pwError}</p>
            )}

            <Button variant="outline" className="w-full" onClick={savePassword}
              disabled={pwSaving || (Boolean(settings?.app_password_set) && !currentPassword)}>
              {pwSaving && <Loader2 className="h-4 w-4 animate-spin" />}
              {pwSaved && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
              {pwSaved ? 'Saved!' : settings?.app_password_set ? 'Update Password' : 'Set Password'}
            </Button>
          </div>

        </div>
      </SheetContent>
    </Sheet>
  )
}
