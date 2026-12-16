import { useEffect, useState } from 'react'
import {
  Bell, CheckCircle2, CircleAlert, Home, KeyRound, Lightbulb, Loader2, Lock, Play,
  RefreshCw, SlidersHorizontal, Video,
} from 'lucide-react'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import CameraEditor from '@/components/CameraEditor'
import SettingsPushCard from '@/components/settings/SettingsPushCard'
import {
  Card, Field, IconTile, INPUT_CLASS, Notice, OUTLINE_BUTTON_CLASS, Section, SELECT_CLASS,
  ToggleRow, type IconTone,
} from '@/components/settings/SettingsPrimitives'
import { api } from '@/lib/api'
import { RING_STATUS, type RingState } from '@/lib/ringStatus'
import type { AidotCountry, LightsState, Settings, Status } from '@/types'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCamerasChanged?: () => void
}

const RING_ICON_TONES: Record<string, IconTone> = {
  success: 'success',
  warning: 'warning',
  destructive: 'destructive',
  muted: 'muted',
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

  const toggle = (key: 'record_motion' | 'record_ding', val: boolean) =>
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
      <SheetContent className="overflow-hidden sm:max-w-xl">
        <SheetHeader className="relative shrink-0 overflow-hidden border-b border-border/80 px-6 pb-5 pt-6">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -right-16 -top-24 h-56 w-56 rounded-full bg-primary/20 blur-3xl"
          />
          <div className="relative flex items-center gap-3 pr-12">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-primary/25 bg-primary/15 text-primary shadow-[0_0_28px_-8px_hsl(var(--primary))]">
              <SlidersHorizontal className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <SheetTitle className="text-xl font-semibold tracking-tight">Settings</SheetTitle>
              <p className="mt-1 text-xs text-foreground/65">
                Cameras, recordings, alerts and access in one place.
              </p>
            </div>
          </div>
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-6">
          <div className="space-y-8 pb-2">

            {/* Ring account */}
            <Section icon={KeyRound} title="Ring account" description="Connection status and guided setup.">
              <Card className="p-4">
                <div className="flex items-start gap-3">
                  <IconTile icon={KeyRound} tone={RING_ICON_TONES[ringView.tone] ?? 'muted'} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <p className="text-sm font-medium">Ring sign-in</p>
                      <Badge variant={ringView.tone}>{ringView.label}</Badge>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-foreground/65">{ringView.detail}</p>
                  </div>
                </div>
                <div className="mt-4 flex flex-col gap-2.5 border-t border-border/70 pt-4 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-xs leading-relaxed text-foreground/65">
                    Re-checks your services, lets you sign in to Ring again, and re-scans for devices.
                  </p>
                  <Button
                    variant="outline"
                    size="sm"
                    className={`shrink-0 gap-1.5 ${OUTLINE_BUTTON_CLASS}`}
                    onClick={rerunSetup}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Run setup again
                  </Button>
                </div>
              </Card>
            </Section>

            {/* Cameras */}
            <Section
              icon={Video}
              title="Cameras"
              description="Rename a camera or hide it from the dashboard. Changes apply immediately, without a restart."
            >
              {open && <CameraEditor confirmInline onSaved={onCamerasChanged} />}
            </Section>

            {/* Linkind / AiDot lights */}
            <Section
              icon={Lightbulb}
              title="Linkind / AiDot lights"
              description="Sign in with your AiDot app account. Ring Off reads your lights and effects from the cloud, then controls them on your local network."
            >
              <Card className="space-y-4 p-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="E-mail" htmlFor="aidot-user">
                    <Input
                      id="aidot-user"
                      type="email"
                      autoComplete="username"
                      placeholder="you@example.com"
                      value={settings?.aidot_username ?? ''}
                      onChange={e => setSettings(s => s ? { ...s, aidot_username: e.target.value } : s)}
                      className={INPUT_CLASS}
                    />
                  </Field>

                  <Field label="Password" htmlFor="aidot-password">
                    <Input
                      id="aidot-password"
                      type="password"
                      autoComplete="current-password"
                      placeholder={settings?.aidot_password_set ? '(saved — enter new to update)' : 'AiDot account password'}
                      value={aidotPassword}
                      onChange={e => setAidotPassword(e.target.value)}
                      className={INPUT_CLASS}
                    />
                  </Field>
                </div>

                <Field
                  label="Country"
                  htmlFor="aidot-country"
                  hint="The country you chose when you created the AiDot account."
                >
                  <select
                    id="aidot-country"
                    value={currentCountry}
                    onChange={e => setSettings(s => s ? { ...s, aidot_country: e.target.value } : s)}
                    className={SELECT_CLASS}
                  >
                    {countryOptions.map(c => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </Field>

                {settings?.aidot_username && settings?.aidot_password_set && (
                  <div className="space-y-3 rounded-lg border border-border/80 bg-background/50 p-3.5">
                    {!lightState ? (
                      <p className="text-xs text-foreground/65">Checking AiDot account…</p>
                    ) : lightState.status === 'connecting' ? (
                      <p className="flex items-center gap-2 text-xs text-foreground/65">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Connecting to AiDot…
                      </p>
                    ) : lightState.status === 'error' ? (
                      <p className="flex items-start gap-2 text-xs leading-relaxed text-destructive">
                        <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        {lightState.error || 'Could not connect to the AiDot cloud.'}
                      </p>
                    ) : lightState.lights.length > 0 ? (
                      <p className="flex items-start gap-2 text-xs leading-relaxed text-emerald-400">
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        Connected. {lightState.lights.length} light{lightState.lights.length !== 1 ? 's' : ''} found.
                        Open the dashboard to control them.
                      </p>
                    ) : (
                      <p className="text-xs leading-relaxed text-foreground/65">
                        Connected, but no Linkind lights with local control were found.
                      </p>
                    )}
                    {aidotPassword && (
                      <Notice tone="warning">
                        New password typed. Click Save account and connect.
                      </Notice>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className={`w-full text-xs ${OUTLINE_BUTTON_CLASS}`}
                      onClick={() => { if (aidotPassword) save(); else retryLights() }}
                      disabled={saving || lightRetrying || (!aidotPassword && lightState?.status === 'connecting')}
                    >
                      {aidotPassword
                        ? (saving ? 'Saving…' : 'Save account and connect')
                        : (lightRetrying ? 'Checking…' : 'Reconnect / Try again')}
                    </Button>
                  </div>
                )}
              </Card>
            </Section>

            {/* Video recording */}
            <Section
              icon={Play}
              title="Video recording"
              description="Automatically save a clip when an event occurs."
            >
              <Card className="divide-y divide-border/70 p-0">
                <ToggleRow
                  title="Record on motion"
                  description="Save a clip when motion is detected."
                  checked={settings?.record_motion ?? true}
                  onCheckedChange={v => toggle('record_motion', v)}
                />
                <ToggleRow
                  title="Record on doorbell"
                  description="Save a clip when the doorbell is pressed."
                  checked={settings?.record_ding ?? true}
                  onCheckedChange={v => toggle('record_ding', v)}
                />
                <div className="grid gap-4 p-4 sm:grid-cols-2">
                  <Field
                    label={<>Clip duration <span className="sr-only">(seconds)</span></>}
                    htmlFor="duration"
                    hint="Seconds recorded after an event (10–300)."
                  >
                    <div className="relative">
                      <Input
                        id="duration"
                        type="number"
                        min={10}
                        max={300}
                        value={settings?.record_duration ?? 60}
                        onChange={e => setSettings(s => s ? { ...s, record_duration: parseInt(e.target.value) || 60 } : s)}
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
                  <Field
                    label={<>Keep clips for <span className="sr-only">(days)</span></>}
                    htmlFor="retention"
                    hint="Older clips are deleted automatically. Use 0 to keep them forever."
                  >
                    <div className="relative">
                      <Input
                        id="retention"
                        type="number"
                        min={0}
                        value={settings?.retention_days ?? 30}
                        onChange={e => setSettings(s => s ? { ...s, retention_days: parseInt(e.target.value) || 0 } : s)}
                        className={`${INPUT_CLASS} pr-14`}
                      />
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-foreground/65"
                      >
                        days
                      </span>
                    </div>
                  </Field>
                </div>
              </Card>
            </Section>

            {/* Push notifications */}
            <Section
              icon={Bell}
              title="Push notifications"
              description="Choose where alerts go. Use ntfy.sh, Gotify, browser notifications, or more than one together. Ring Off also warns when the HTTPS certificate has 30 days or fewer left."
            >
              <SettingsPushCard open={open} settings={settings} setSettings={setSettings} />
            </Section>

            {/* Home Assistant */}
            <Section icon={Home} title="Home Assistant" description="Show Ring entities from Home Assistant on the dashboard.">
              <Card className="space-y-4 p-4">
                <Field label="URL" htmlFor="ha-url">
                  <Input
                    id="ha-url"
                    type="url"
                    placeholder="http://homeassistant.local:8123"
                    value={haUrl}
                    onChange={e => setHaUrl(e.target.value)}
                    className={INPUT_CLASS}
                  />
                </Field>

                <Field
                  label="Long-lived access token"
                  htmlFor="ha-token"
                  hint="Create one in Home Assistant → Profile → Long-Lived Access Tokens."
                >
                  <Input
                    id="ha-token"
                    type="password"
                    placeholder={settings?.ha_token_set ? '(saved — enter new to update)' : 'Paste token here'}
                    value={haToken}
                    onChange={e => setHaToken(e.target.value)}
                    className={INPUT_CLASS}
                  />
                </Field>

                <Field
                  label="Entity filter"
                  htmlFor="ha-filter"
                  hint={(
                    <span>
                      Comma-separated terms matched against entity IDs and friendly names.
                      Leave blank for{' '}
                      <code className="rounded bg-accent/60 px-1 py-0.5 font-mono text-xs text-foreground/90">
                        ring, doorbell
                      </code>.
                      Add your own language's words if your entities are not named in English.
                    </span>
                  )}
                >
                  <Input
                    id="ha-filter"
                    placeholder="ring, doorbell"
                    value={settings?.ha_entity_filter ?? ''}
                    onChange={e => setSettings(s => s ? { ...s, ha_entity_filter: e.target.value } : s)}
                    className={INPUT_CLASS}
                  />
                </Field>
              </Card>
            </Section>

            {/* App access */}
            <Section
              icon={Lock}
              title="App access"
              description="Password-protect this dashboard. Leave the new password blank to remove the password."
            >
              <Card className="space-y-4 p-4">
                <div className="flex items-start gap-3 rounded-lg border border-border/80 bg-background/50 p-3.5">
                  <IconTile icon={Lock} tone={settings?.app_password_set ? 'success' : 'muted'} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <p className="text-sm font-medium">Password protection</p>
                      <Badge variant={settings?.app_password_set ? 'success' : 'secondary'}>
                        {settings?.app_password_set ? 'Enabled' : 'Disabled'}
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs text-foreground/65">
                      {settings?.app_password_set ? 'A password is set.' : 'No password set.'}
                    </p>
                  </div>
                </div>

                {settings?.app_password_set && (
                  <Field label="Current password" htmlFor="current-password">
                    <Input
                      id="current-password"
                      type="password"
                      placeholder="Required to change or remove"
                      value={currentPassword}
                      onChange={e => setCurrentPassword(e.target.value)}
                      className={INPUT_CLASS}
                    />
                  </Field>
                )}

                <Field label="New password" htmlFor="app-password">
                  <Input
                    id="app-password"
                    type="password"
                    placeholder={settings?.app_password_set ? '(blank removes the password)' : 'Set a password…'}
                    value={newPassword}
                    onChange={e => setNewPassword(e.target.value)}
                    className={INPUT_CLASS}
                  />
                </Field>

                {pwError && <Notice tone="error">{pwError}</Notice>}

                <Button
                  variant="outline"
                  size="sm"
                  className={`w-full ${OUTLINE_BUTTON_CLASS}`}
                  onClick={savePassword}
                  disabled={pwSaving || (Boolean(settings?.app_password_set) && !currentPassword)}
                >
                  {pwSaving && <Loader2 className="h-4 w-4 animate-spin" />}
                  {pwSaved && <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
                  {pwSaved ? 'Saved!' : settings?.app_password_set ? 'Update Password' : 'Set Password'}
                </Button>
              </Card>
            </Section>
          </div>
        </div>

        <div className="shrink-0 border-t border-border/80 bg-card px-6 py-4">
          {error && <Notice tone="error" className="mb-3">{error}</Notice>}
          <Button
            className="h-10 w-full rounded-lg text-sm font-medium shadow-lg shadow-primary/15"
            onClick={save}
            disabled={saving}
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {saved && <CheckCircle2 className="h-4 w-4 text-emerald-300" />}
            {saved ? 'Saved!' : saving ? 'Saving…' : 'Save Settings'}
          </Button>
          <p className="mt-2 text-center text-xs text-foreground/65">
            Camera names and the password have their own save buttons.
          </p>
        </div>
      </SheetContent>
    </Sheet>
  )
}
