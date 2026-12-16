import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import {
  Clock, Flame, Lightbulb, Loader2, Plus, Trash2, WifiOff,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import LazyBoundary from '@/components/LazyBoundary'
import type { PreviewMode } from '@/components/LightPreview3D'

// three.js is the largest part of the frontend. Keep it out of the first
// download and fetch the 3D preview only when its box is close to the screen.
const LightPreview3D = lazy(() => import('@/components/LightPreview3D'))
const PREVIEW_BOX = 'h-64 w-full border-b border-border bg-[#05080d] sm:h-80'
import { api } from '@/lib/api'
import type { Light, LightAction, LightSchedule, LightsState } from '@/types'

type Tab = 'effects' | 'white' | 'color' | 'auto'

function previewModeFor(light: Light): PreviewMode {
  if (light.effect) return 'effect'
  if (light.mode === 'color' || light.mode === 'white') return light.mode
  return light.supports_cct ? 'white' : 'color'
}

const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const COLOR_SWATCHES = [
  '#ffffff', '#ffd6a5', '#ff9d3b', '#ff5722', '#ff2e2e',
  '#ff4fd8', '#a855f7', '#4f7cff', '#22d3ee', '#22c55e',
]

function clampByte(value: number) {
  return Math.max(0, Math.min(255, Math.round(Number.isFinite(value) ? value : 0)))
}

function rgbwToHex(rgbw: number[]) {
  const [r = 0, g = 0, b = 0] = rgbw
  return '#' + [r, g, b].map(c => clampByte(c).toString(16).padStart(2, '0')).join('')
}

function hexToRgbw(hex: string): number[] {
  const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim())
  if (!match) return [255, 0, 0, 0]
  return [parseInt(match[1], 16), parseInt(match[2], 16), parseInt(match[3], 16), 0]
}

// Rough sRGB preview of a white-temperature value, only for the colour swatch.
function kelvinToHex(kelvin: number) {
  const t = Math.max(1000, Math.min(6500, kelvin)) / 100
  let r: number, g: number, b: number
  if (t <= 66) {
    r = 255
    g = 99.47 * Math.log(t) - 161.12
    b = t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04
  } else {
    r = 329.7 * Math.pow(t - 60, -0.1332)
    g = 288.12 * Math.pow(t - 60, -0.0755)
    b = 255
  }
  return '#' + [r, g, b].map(c => clampByte(c).toString(16).padStart(2, '0')).join('')
}

function describeDays(days: number[]) {
  const sorted = [...days].sort((a, b) => a - b)
  const key = sorted.join(',')
  if (key === '0,1,2,3,4,5,6') return 'Every day'
  if (key === '0,1,2,3,4') return 'Weekdays'
  if (key === '5,6') return 'Weekends'
  return sorted.map(d => DAY_LABELS[d] ?? '?').join(' ')
}

function describeAction(action: LightAction) {
  if (!action.on) return 'Turn off'
  const parts: string[] = []
  if (action.brightness != null) parts.push(`${action.brightness}%`)
  if (action.effect) parts.push(action.effect)
  else if (action.rgbw && action.rgbw.length === 4) parts.push(`Colour ${rgbwToHex(action.rgbw)}`)
  else if (action.cct != null) parts.push(`White ${action.cct} K`)
  return 'Turn on' + (parts.length ? ' · ' + parts.join(' · ') : '')
}

export default function LightCard({ light: incoming }: { light: Light }) {
  const [light, setLight] = useState<Light>(incoming)
  const [tab, setTab] = useState<Tab>(
    incoming.effects.length ? 'effects'
      : incoming.supports_color ? 'color'
        : incoming.supports_cct ? 'white' : 'auto',
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [brightness, setBrightness] = useState(incoming.brightness)
  const [cct, setCct] = useState(incoming.cct)
  const [previewMode, setPreviewMode] = useState<PreviewMode>(() => previewModeFor(incoming))
  const [effectQuery, setEffectQuery] = useState('')
  const previewRef = useRef<HTMLDivElement>(null)
  const [showPreview, setShowPreview] = useState(false)

  useEffect(() => {
    const host = previewRef.current
    if (!host) return
    if (typeof IntersectionObserver === 'undefined') {
      setShowPreview(true)
      return
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setShowPreview(true)
        observer.disconnect()
      }
    }, { rootMargin: '0px' })
    observer.observe(host)
    return () => observer.disconnect()
  }, [])

  // Auto tab state
  const [configBusy, setConfigBusy] = useState(false)
  const [configError, setConfigError] = useState('')
  const [formOpen, setFormOpen] = useState(false)
  const [fTime, setFTime] = useState('18:00')
  const [fDays, setFDays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6])
  const [fOn, setFOn] = useState(true)
  const [fBrightness, setFBrightness] = useState(100)
  const [fMode, setFMode] = useState<'keep' | 'white' | 'color' | 'effect'>('keep')
  const [fCct, setFCct] = useState(incoming.cct_min)
  const [fColor, setFColor] = useState('#ff9d3b')
  const [fEffect, setFEffect] = useState('')
  const [ipValue, setIpValue] = useState(incoming.manual_ip)

  useEffect(() => { setLight(incoming) }, [incoming])
  useEffect(() => {
    setBrightness(incoming.brightness)
    setCct(incoming.cct)
  }, [incoming.id, incoming.brightness, incoming.cct])
  useEffect(() => { setIpValue(incoming.manual_ip) }, [incoming.manual_ip])
  useEffect(() => {
    if (incoming.effect) setPreviewMode('effect')
    else if (incoming.mode === 'color' || incoming.mode === 'white') setPreviewMode(incoming.mode)
    else if (incoming.mode === 'effect') setPreviewMode('white')
  }, [incoming.effect, incoming.mode])

  const brightnessTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cctTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (brightnessTimer.current) clearTimeout(brightnessTimer.current)
    if (cctTimer.current) clearTimeout(cctTimer.current)
  }, [])

  const flameEffects = useMemo(
    () => light.effects.filter(name => /flame|fire|candle|bonfire/i.test(name)),
    [light.effects],
  )
  const visibleEffects = useMemo(() => {
    const q = effectQuery.trim().toLowerCase()
    if (!q) return light.effects
    return light.effects.filter(name => name.toLowerCase().includes(q))
  }, [light.effects, effectQuery])

  const availableTabs = useMemo(() => {
    const tabs: { key: Tab; label: string }[] = []
    if (light.effects.length > 0) tabs.push({ key: 'effects', label: 'Effects' })
    if (light.supports_cct) tabs.push({ key: 'white', label: 'White' })
    if (light.supports_color) tabs.push({ key: 'color', label: 'Colour' })
    tabs.push({ key: 'auto', label: 'Auto' })
    return tabs
  }, [light.effects.length, light.supports_cct, light.supports_color])

  const activeTab = availableTabs.some(t => t.key === tab) ? tab : availableTabs[0].key
  const hexColor = rgbwToHex(light.rgbw)
  const currentTab = activeTab === 'effects' ? 'Effects' : activeTab === 'white' ? 'White' : activeTab === 'color' ? 'Colour' : 'Auto'

  async function send(payload: Record<string, unknown>, optimistic?: Partial<Light>) {
    if (optimistic) setLight(prev => ({ ...prev, ...optimistic }))
    if (payload.effect) setPreviewMode('effect')
    else if (payload.rgbw !== undefined) setPreviewMode('color')
    else if (payload.cct !== undefined) setPreviewMode('white')
    setBusy(true)
    setError('')
    try {
      await api.post(`/api/lights/${light.id}/command`, payload)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Command failed')
      setLight(incoming)
    } finally {
      setBusy(false)
    }
  }

  function queueBrightness(pct: number) {
    setBrightness(pct)
    if (brightnessTimer.current) clearTimeout(brightnessTimer.current)
    brightnessTimer.current = setTimeout(() => {
      send({ brightness: pct }, { brightness: pct, on: true })
    }, 250)
  }

  function queueCct(kelvin: number) {
    setCct(kelvin)
    if (cctTimer.current) clearTimeout(cctTimer.current)
    cctTimer.current = setTimeout(() => {
      send({ cct: kelvin }, { cct: kelvin, on: true, effect: '' })
    }, 250)
  }

  async function saveConfig(patch: {
    ip?: string
    schedules?: LightSchedule[]
    motion?: boolean
    ding?: boolean
  }) {
    setConfigBusy(true)
    setConfigError('')
    try {
      const snapshot = await api.post<LightsState>(`/api/lights/${light.id}/config`, patch)
      const updated = snapshot.lights.find(l => l.id === light.id)
      if (updated) setLight(updated)
    } catch (e) {
      setConfigError(e instanceof Error ? e.message : 'Could not save')
    } finally {
      setConfigBusy(false)
    }
  }

  function addSchedule() {
    if (fDays.length === 0) {
      setConfigError('Pick at least one weekday')
      return
    }
    const action: LightAction = { on: fOn }
    if (fOn) {
      action.brightness = fBrightness
      if (fMode === 'white') action.cct = fCct
      else if (fMode === 'color') action.rgbw = hexToRgbw(fColor)
      else if (fMode === 'effect') {
        action.effect = fEffect || flameEffects[0] || light.effects[0] || ''
        if (!action.effect) delete action.effect
      }
    }
    const schedule: LightSchedule = {
      enabled: true,
      time: fTime,
      days: [...fDays].sort((a, b) => a - b),
      action,
    }
    saveConfig({ schedules: [...light.schedules, schedule] })
    setFormOpen(false)
  }

  const toggleSchedule = (index: number) => {
    const next = light.schedules.map((s, i) => (i === index ? { ...s, enabled: !s.enabled } : s))
    saveConfig({ schedules: next })
  }

  const removeSchedule = (index: number) => {
    saveConfig({ schedules: light.schedules.filter((_, i) => i !== index) })
  }

  return (
    <div className="w-full max-w-2xl rounded-xl border border-border bg-card overflow-hidden">
      {/* Header */}
      <div className="flex items-center gap-3 px-4 py-3">
        <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors ${
          light.on ? 'bg-amber-500/15 text-amber-400' : 'bg-primary/10 text-muted-foreground'
        }`}>
          {light.on && light.effect
            ? <Flame className="h-[18px] w-[18px]" />
            : <Lightbulb className="h-[18px] w-[18px]" />}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <p className="text-sm font-medium truncate">{light.name}</p>
            {!light.online && (
              <Badge variant="muted" className="gap-1 shrink-0">
                <WifiOff className="h-3 w-3" /> Offline
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground truncate">
            {light.on
              ? (light.effect ? `Effect · ${light.effect}` : `${brightness}% brightness`)
              : 'Off'}
          </p>
        </div>
        <Switch
          checked={light.on}
          disabled={!light.online || busy}
          onCheckedChange={v => send({ power: v }, { on: v })}
          title={light.online ? 'Power' : 'Light is offline'}
        />
      </div>

      {/* Simulated 3D look of the light, driven by the live state */}
      <div ref={previewRef}>
        {showPreview ? (
          <LazyBoundary fallback={<div className={`${PREVIEW_BOX} flex items-center justify-center px-4 text-center text-xs text-muted-foreground`}>Could not load the 3D preview.</div>}>
            <Suspense fallback={<div className={PREVIEW_BOX} />}>
              <LightPreview3D
                online={light.online}
                on={light.on}
                brightness={brightness}
                cct={cct}
                rgbw={light.rgbw}
                effect={light.effect}
                mode={previewMode}
              />
            </Suspense>
          </LazyBoundary>
        ) : (
          <div className={PREVIEW_BOX} aria-hidden="true" />
        )}
      </div>

      {error && (
        <p className="mx-4 mb-3 text-xs text-destructive bg-destructive/10 rounded-lg px-3 py-2">{error}</p>
      )}

      {/* Brightness — always reachable, like the app's main slider */}
      <div className="px-4 pb-3">
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Brightness</span>
          <span className="text-xs tabular-nums text-muted-foreground">{brightness}%</span>
        </div>
        <input
          type="range"
          min={1}
          max={100}
          step={1}
          value={brightness}
          disabled={!light.online}
          onChange={e => queueBrightness(parseInt(e.target.value))}
          className="w-full accent-primary disabled:opacity-40"
          aria-label="Brightness"
        />
      </div>

      {/* Tabs */}
      <div className="flex gap-1 px-4 pb-2 overflow-x-auto">
        {availableTabs.map(t => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors shrink-0 ${
              activeTab === t.key
                ? 'bg-primary/15 text-primary'
                : 'text-muted-foreground hover:text-foreground hover:bg-accent/60'
            }`}
          >
            {t.key === 'effects' ? 'Effects' : t.key === 'white' ? 'White' : t.key === 'color' ? 'Colour' : 'Auto'}
          </button>
        ))}
      </div>

      <div className="border-t border-border px-4 py-3">
        {/* Effects */}
        {activeTab === 'effects' && (
          <div className="space-y-3">
            {flameEffects.length > 0 && (
              <div>
                <p className="flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground mb-1.5">
                  <Flame className="h-3 w-3 text-orange-400" /> Flame
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {flameEffects.map(name => (
                    <EffectButton
                      key={name}
                      name={name}
                      active={light.effect === name}
                      disabled={busy}
                      onClick={() => send({ effect: name }, { effect: name, on: true })}
                    />
                  ))}
                </div>
              </div>
            )}

            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                  AiDot presets · {light.effects.length}
                </p>
                <Input
                  placeholder="Search effects…"
                  value={effectQuery}
                  onChange={e => setEffectQuery(e.target.value)}
                  className="h-7 w-40 text-xs"
                />
              </div>
              <div className="flex flex-wrap gap-1.5 max-h-48 overflow-y-auto pr-1">
                {visibleEffects.map(name => (
                  <EffectButton
                    key={name}
                    name={name}
                    active={light.effect === name}
                    disabled={busy}
                    onClick={() => send({ effect: name }, { effect: name, on: true })}
                  />
                ))}
                {visibleEffects.length === 0 && (
                  <p className="text-xs text-muted-foreground py-2">No preset matches that search.</p>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground mt-2">
                Presets come from your AiDot account and run through the AiDot cloud. Picking White or Colour stops the effect.
              </p>
            </div>
          </div>
        )}

        {/* White temperature */}
        {activeTab === 'white' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs text-muted-foreground">White temperature</span>
              <span className="text-xs font-medium tabular-nums">{cct} K</span>
            </div>
            <div className="flex items-center gap-3">
              <div
                className="h-6 w-6 shrink-0 rounded-full border border-border"
                style={{ backgroundColor: kelvinToHex(cct) }}
              />
              <input
                type="range"
                min={light.cct_min}
                max={light.cct_max}
                step={50}
                value={cct}
                disabled={!light.online}
                onChange={e => queueCct(parseInt(e.target.value))}
                className="w-full accent-primary disabled:opacity-40"
                aria-label="White temperature"
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {[
                { label: 'Warm', value: Math.max(light.cct_min, 2700) },
                { label: 'Neutral', value: Math.max(light.cct_min, Math.min(light.cct_max, 4000)) },
                { label: 'Cool', value: light.cct_max },
              ].map(preset => (
                <button
                  key={preset.label}
                  disabled={!light.online || busy}
                  onClick={() => {
                    setCct(preset.value)
                    send({ cct: preset.value }, { cct: preset.value, on: true, effect: '' })
                  }}
                  className={`px-2.5 py-1 rounded-md text-xs border transition-colors disabled:opacity-40 ${
                    cct === preset.value
                      ? 'border-primary/60 bg-primary/15 text-primary'
                      : 'border-border text-muted-foreground hover:text-foreground hover:bg-accent/50'
                  }`}
                >
                  {preset.label} · {preset.value} K
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Colour */}
        {activeTab === 'color' && (
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <input
                type="color"
                value={hexColor}
                disabled={!light.online}
                onChange={e => {
                  const rgbw = hexToRgbw(e.target.value)
                  send({ rgbw }, { rgbw, on: true, effect: '' })
                }}
                className="h-8 w-12 cursor-pointer rounded-md border border-border bg-transparent p-0.5 disabled:opacity-40"
                aria-label="Light colour"
              />
              <span className="text-xs text-muted-foreground font-mono uppercase">{hexColor}</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {COLOR_SWATCHES.map(swatch => (
                <button
                  key={swatch}
                  disabled={!light.online || busy}
                  onClick={() => {
                    const rgbw = hexToRgbw(swatch)
                    send({ rgbw }, { rgbw, on: true, effect: '' })
                  }}
                  className={`h-7 w-7 rounded-full border-2 transition-transform hover:scale-110 disabled:opacity-40 ${
                    hexColor.toLowerCase() === swatch ? 'border-white' : 'border-border'
                  }`}
                  style={{ backgroundColor: swatch }}
                  title={swatch}
                  aria-label={`Colour ${swatch}`}
                />
              ))}
            </div>
          </div>
        )}

        {/* Auto: schedules, Ring triggers, connection */}
        {activeTab === 'auto' && (
          <div className="space-y-4">
            {configError && (
              <p className="text-xs text-destructive bg-destructive/10 rounded-lg px-3 py-2">{configError}</p>
            )}

            {/* Schedules */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                  <Clock className="h-3 w-3" /> Schedules
                </p>
                <Button size="sm" variant="ghost" className="h-7 text-xs gap-1"
                  onClick={() => setFormOpen(o => !o)}>
                  <Plus className="h-3 w-3" /> Add
                </Button>
              </div>

              {light.schedules.length === 0 && !formOpen && (
                <p className="text-xs text-muted-foreground">
                  No schedules yet. Add one to turn the light on or off at a set time on chosen days.
                </p>
              )}

              {light.schedules.map((schedule, index) => (
                <div key={schedule.id ?? index}
                  className="flex items-center gap-2 rounded-lg border border-border px-3 py-2">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium tabular-nums">
                      {schedule.time}
                      <span className="text-xs font-normal text-muted-foreground ml-2">{describeDays(schedule.days)}</span>
                    </p>
                    <p className="text-xs text-muted-foreground truncate">{describeAction(schedule.action)}</p>
                  </div>
                  <Switch
                    checked={schedule.enabled}
                    disabled={configBusy}
                    onCheckedChange={() => toggleSchedule(index)}
                  />
                  <Button size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground hover:text-destructive"
                    disabled={configBusy} onClick={() => removeSchedule(index)} title="Delete schedule">
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}

              {formOpen && (
                <div className="rounded-lg border border-border bg-accent/20 p-3 space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label htmlFor={`time-${light.id}`} className="text-xs">Time</Label>
                      <Input id={`time-${light.id}`} type="time" value={fTime}
                        onChange={e => setFTime(e.target.value)} className="h-8" />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Action</Label>
                      <div className="flex gap-1">
                        <button type="button" onClick={() => setFOn(true)}
                          className={`flex-1 h-8 rounded-md text-xs font-medium border transition-colors ${
                            fOn ? 'border-primary/60 bg-primary/15 text-primary' : 'border-border text-muted-foreground'
                          }`}>Turn on</button>
                        <button type="button" onClick={() => setFOn(false)}
                          className={`flex-1 h-8 rounded-md text-xs font-medium border transition-colors ${
                            !fOn ? 'border-primary/60 bg-primary/15 text-primary' : 'border-border text-muted-foreground'
                          }`}>Turn off</button>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <Label className="text-xs">Repeat</Label>
                    <div className="flex flex-wrap gap-1">
                      {DAY_LABELS.map((label, index) => {
                        const on = fDays.includes(index)
                        return (
                          <button key={label} type="button"
                            onClick={() => setFDays(days => on ? days.filter(d => d !== index) : [...days, index])}
                            className={`px-2 h-7 rounded-md text-[11px] font-medium border transition-colors ${
                              on ? 'border-primary/60 bg-primary/15 text-primary' : 'border-border text-muted-foreground'
                            }`}>{label}</button>
                        )
                      })}
                    </div>
                  </div>

                  {fOn && (
                    <>
                      <div className="space-y-1">
                        <div className="flex items-center justify-between">
                          <Label className="text-xs">Brightness</Label>
                          <span className="text-xs tabular-nums text-muted-foreground">{fBrightness}%</span>
                        </div>
                        <input type="range" min={1} max={100} value={fBrightness}
                          onChange={e => setFBrightness(parseInt(e.target.value))}
                          className="w-full accent-primary" aria-label="Schedule brightness" />
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <Label htmlFor={`mode-${light.id}`} className="text-xs">Colour</Label>
                          <select
                            id={`mode-${light.id}`}
                            value={fMode}
                            onChange={e => setFMode(e.target.value as typeof fMode)}
                            className="flex h-8 w-full rounded-md border border-input bg-background px-2 text-xs shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <option value="keep">Keep current</option>
                            {light.supports_cct && <option value="white">White</option>}
                            {light.supports_color && <option value="color">Colour</option>}
                            {light.effects.length > 0 && <option value="effect">Effect preset</option>}
                          </select>
                        </div>
                        {fMode === 'white' && (
                          <div className="space-y-1">
                            <Label className="text-xs">Temperature</Label>
                            <Input type="number" className="h-8" min={light.cct_min} max={light.cct_max} step={50}
                              value={fCct} onChange={e => setFCct(parseInt(e.target.value) || light.cct_min)} />
                          </div>
                        )}
                        {fMode === 'color' && (
                          <div className="space-y-1">
                            <Label className="text-xs">Colour</Label>
                            <input type="color" value={fColor} onChange={e => setFColor(e.target.value)}
                              className="h-8 w-full cursor-pointer rounded-md border border-border bg-transparent p-0.5" />
                          </div>
                        )}
                        {fMode === 'effect' && (
                          <div className="space-y-1">
                            <Label htmlFor={`eff-${light.id}`} className="text-xs">Effect</Label>
                            <select
                              id={`eff-${light.id}`}
                              value={fEffect || flameEffects[0] || light.effects[0] || ''}
                              onChange={e => setFEffect(e.target.value)}
                              className="flex h-8 w-full rounded-md border border-input bg-background px-2 text-xs shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              {(flameEffects.length > 0
                                ? [...flameEffects, ...light.effects.filter(n => !flameEffects.includes(n))]
                                : light.effects
                              ).map(name => <option key={name} value={name}>{name}</option>)}
                            </select>
                          </div>
                        )}
                      </div>
                    </>
                  )}

                  <div className="flex gap-2">
                    <Button size="sm" className="h-8 text-xs" disabled={configBusy} onClick={addSchedule}>
                      {configBusy && <Loader2 className="h-3 w-3 animate-spin" />} Save schedule
                    </Button>
                    <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={() => setFormOpen(false)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              )}
            </div>

            {/* Ring event triggers */}
            <div className="space-y-2">
              <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Ring events</p>
              <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
                <div>
                  <p className="text-sm">Turn on when the doorbell rings</p>
                  <p className="text-[11px] text-muted-foreground">Only switches it on if it is off</p>
                </div>
                <Switch checked={light.triggers.ding} disabled={configBusy}
                  onCheckedChange={v => saveConfig({ ding: v })} />
              </div>
              <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
                <div>
                  <p className="text-sm">Turn on when motion is detected</p>
                  <p className="text-[11px] text-muted-foreground">Keeps a running effect untouched</p>
                </div>
                <Switch checked={light.triggers.motion} disabled={configBusy}
                  onCheckedChange={v => saveConfig({ motion: v })} />
              </div>
            </div>

            {/* Connection */}
            <div className="space-y-2">
              <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Connection</p>
              <div className="flex gap-2">
                <Input
                  placeholder={light.ip ? `Auto · ${light.ip}` : 'Auto (from AiDot cloud)'}
                  value={ipValue}
                  onChange={e => setIpValue(e.target.value)}
                  className="h-8 text-xs"
                  aria-label="Local IP address"
                />
                <Button size="sm" variant="outline" className="h-8 text-xs shrink-0" disabled={configBusy}
                  onClick={() => saveConfig({ ip: ipValue.trim() })}>
                  Save IP
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Ring Off controls this light on your local network. If it shows offline, enter the light's IP address from your router. Leave empty to use the address from the AiDot cloud.
              </p>
            </div>
          </div>
        )}

        {busy && (
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground pt-2">
            <Loader2 className="h-3 w-3 animate-spin" /> Sending {currentTab.toLowerCase()} command…
          </div>
        )}
      </div>
    </div>
  )
}

function EffectButton({ name, active, disabled, onClick }: {
  name: string
  active: boolean
  disabled: boolean
  onClick: () => void
}) {
  const isFlame = /flame|fire|candle|bonfire/i.test(name)
  return (
    <button
      disabled={disabled}
      onClick={onClick}
      className={`px-2.5 py-1 rounded-full text-xs border transition-colors disabled:opacity-40 ${
        active
          ? 'border-orange-400/70 bg-orange-500/15 text-orange-300'
          : 'border-border text-muted-foreground hover:text-foreground hover:bg-accent/50'
      }`}
    >
      {isFlame && <Flame className="inline h-3 w-3 mr-1 -mt-0.5" />}
      {name}
    </button>
  )
}
