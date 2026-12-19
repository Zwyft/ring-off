import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Crosshair, Loader2,
  Mic, MicOff, RefreshCw, RotateCcw, Square, ZoomIn, ZoomOut,
} from 'lucide-react'
import { VideoPlayer } from '@/components/CameraCard'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { BaseusTalk } from '@/lib/baseusTalk'

interface BaseusSettings {
  camera_on: boolean
  night_vision: number
  spotlight: boolean
  spotlight_brightness: number
  siren: boolean
  speaker_volume: number
  prompt_volume: number
  mic_status: boolean
  record_audio: boolean
  status_light: boolean
  motion_detection: boolean
  motion_sensitivity: number
  hdr: boolean
  video_quality: number
  package_detection: boolean
  face_detection: boolean
  human_tracking: boolean
  stitching: boolean
  scheduled_cruise: boolean
  timed_cruise: { mode: number; enable: boolean; cruise_interval_hours: number }
  auto_respond: { switch: boolean; from: number; to: number; voice: number; week: number }
}

interface BaseusCamera {
  slug: string
  name: string
  streams: { left: string; right: string }
  settings: BaseusSettings
}

interface CamerasResponse {
  configured: boolean
  status: string
  error: string
  bridge_configured: boolean
  cameras: BaseusCamera[]
}

async function postJson<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let data: Record<string, unknown> = {}
  try { data = await res.json() } catch { /* empty body */ }
  if (!res.ok) {
    const detail = typeof data.detail === 'string' ? data.detail
      : typeof data.message === 'string' ? data.message
      : `Request failed (${res.status})`
    throw new Error(detail)
  }
  return data as T
}

function timeToSeconds(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value)
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours > 23 || minutes > 59) return null
  return hours * 3600 + minutes * 60
}

function secondsToTime(seconds: number): string {
  const safe = Math.max(0, Math.min(86399, Math.round(seconds || 0)))
  const h = Math.floor(safe / 3600)
  const m = Math.floor((safe % 3600) / 60)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

const WEEK_DAYS = [
  { label: 'S', title: 'Sunday', bit: 1 },
  { label: 'M', title: 'Monday', bit: 2 },
  { label: 'T', title: 'Tuesday', bit: 4 },
  { label: 'W', title: 'Wednesday', bit: 8 },
  { label: 'T', title: 'Thursday', bit: 16 },
  { label: 'F', title: 'Friday', bit: 32 },
  { label: 'S', title: 'Saturday', bit: 64 },
]

const SELECT_CLASS =
  'h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50'

export default function BaseusControl() {
  const [data, setData] = useState<CamerasResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [selectedSlug, setSelectedSlug] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoading(true)
    try {
      const res = await fetch('/api/baseus/control/cameras')
      if (!res.ok) throw new Error(`Could not load Baseus controls (${res.status}).`)
      const next = await res.json() as CamerasResponse
      setData(next)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load Baseus controls.')
    } finally {
      if (showSpinner) setLoading(false)
    }
  }, [])

  useEffect(() => { void load(true) }, [load])

  const status = data?.status
  useEffect(() => {
    if (!data || (status !== 'connecting' && status !== 'error' && status !== 'idle')) return
    const timer = window.setInterval(() => { void load(false) }, 4000)
    return () => window.clearInterval(timer)
  }, [data, status, load])

  useEffect(() => {
    if (!data?.cameras.length) {
      setSelectedSlug('')
      return
    }
    if (!data.cameras.some(c => c.slug === selectedSlug)) {
      setSelectedSlug(data.cameras[0].slug)
    }
  }, [data, selectedSlug])

  const refresh = async () => {
    setRefreshing(true)
    setError('')
    try {
      const next = await postJson<CamerasResponse>('/api/baseus/control/refresh')
      setData(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not refresh Baseus cameras.')
    } finally {
      setRefreshing(false)
    }
  }

  const selected = data?.cameras.find(c => c.slug === selectedSlug) || null

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4 pb-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">Baseus camera controls</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Pan, tilt, zoom, talk and camera settings. Live video uses the same cameras as the dashboard.
          </p>
        </div>
        <Button size="sm" variant="secondary" className="h-8 gap-1.5 text-xs"
          onClick={() => void refresh()} disabled={refreshing}>
          {refreshing ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
            : <RefreshCw className="h-3.5 w-3.5" />}
          Refresh cameras
        </Button>
      </div>

      {error && (
        <div role="alert" className="flex items-start justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <span>{error}</span>
          <button type="button" className="text-xs underline" onClick={() => setError('')}>Dismiss</button>
        </div>
      )}

      {loading && !data ? (
        <div className="flex items-center gap-2 rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading Baseus cameras…
        </div>
      ) : data && !data.configured ? (
        <div className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">
          No Baseus account is connected. Add one in Settings to use the control tab.
        </div>
      ) : data && data.cameras.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-6 space-y-2">
          <div className="flex items-center gap-2 text-sm">
            {data.status === 'connecting' || data.status === 'idle'
              ? <><Loader2 className="h-4 w-4 animate-spin" /> Connecting to the Baseus control link…</>
              : data.status === 'error'
                ? <span className="text-destructive">{data.error || 'The Baseus control link is not connected.'}</span>
                : <span className="text-muted-foreground">No Baseus cameras were found.</span>}
          </div>
          {data.status !== 'connecting' && data.status !== 'idle' && (
            <Button size="sm" variant="secondary" className="h-8 text-xs"
              onClick={() => void refresh()} disabled={refreshing}>
              Try again
            </Button>
          )}
        </div>
      ) : data && selected ? (
        <>
          {data.status !== 'connected' && (
            <div role="status" className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
              {data.status === 'connecting' || data.status === 'idle'
                ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                : <MicOff className="h-3.5 w-3.5" />}
              {data.status === 'connecting' || data.status === 'idle'
                ? 'Settings are still connecting. Video and PTZ work once the camera picture appears.'
                : data.error || 'Settings are offline. Video and PTZ still work while the picture is live.'}
            </div>
          )}
          {!data.bridge_configured && (
            <div role="status" className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
              Camera controls for PTZ and talk are not configured on the server yet.
            </div>
          )}
          {data.cameras.length > 1 && (
            <div className="flex flex-wrap gap-2">
              {data.cameras.map(cam => (
                <button
                  key={cam.slug}
                  type="button"
                  onClick={() => setSelectedSlug(cam.slug)}
                  className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${
                    cam.slug === selectedSlug
                      ? 'border-primary bg-primary/10 text-foreground'
                      : 'border-border bg-card text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {cam.name}
                </button>
              ))}
            </div>
          )}
          <CameraPanel key={selected.slug} camera={selected} onError={setError}
            onCameraUpdated={next => {
              setData(prev => prev ? {
                ...prev,
                cameras: prev.cameras.map(c => c.slug === next.slug ? next : c),
              } : prev)
            }} />
        </>
      ) : null}
    </div>
  )
}

function CameraPanel({ camera, onError, onCameraUpdated }: {
  camera: BaseusCamera
  onError: (message: string) => void
  onCameraUpdated: (camera: BaseusCamera) => void
}) {
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [talkState, setTalkState] = useState<'idle' | 'starting' | 'talking'>('idle')
  const talkRef = useRef<BaseusTalk | null>(null)

  const stopTalk = useCallback(() => {
    const talk = talkRef.current
    if (!talk) return
    talkRef.current = null
    setTalkState('idle')
    talk.stop()
  }, [])

  const startTalk = useCallback(async () => {
    if (talkRef.current) return
    setTalkState('starting')
    const talk = new BaseusTalk(camera.slug, {
      onError: message => onError(message),
      onEnded: () => {
        if (talkRef.current === talk) {
          talkRef.current = null
          setTalkState('idle')
        }
      },
    })
    talkRef.current = talk
    try {
      await talk.start()
      if (talkRef.current !== talk) {
        talk.stop()
        return
      }
      setTalkState('talking')
    } catch (err) {
      if (talkRef.current === talk) {
        talkRef.current = null
        setTalkState('idle')
        onError(err instanceof Error ? err.message : 'Push-to-talk could not start.')
      }
    }
  }, [camera.slug, onError])

  useEffect(() => {
    const release = () => stopTalk()
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
      window.removeEventListener('blur', release)
      stopTalk()
    }
  }, [stopTalk])

  const updateSetting = async (key: string, value: unknown) => {
    setBusyKey(key)
    try {
      const result = await postJson<{ settings: BaseusSettings }>(
        `/api/baseus/control/${encodeURIComponent(camera.slug)}/set`, { key, value })
      onCameraUpdated({ ...camera, settings: { ...camera.settings, ...result.settings } })
    } catch (err) {
      onError(err instanceof Error ? err.message : 'The camera did not accept the change.')
    } finally {
      setBusyKey(null)
    }
  }

  const s = camera.settings
  const disabled = busyKey !== null
  const set = (key: keyof BaseusSettings, value: unknown) => { void updateSetting(key, value) }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold">{camera.name}</h2>
          <p className="text-xs text-muted-foreground">
            Hold the talk button and speak. Release to stop. The camera must be streaming.
          </p>
        </div>
        <Button
          variant={talkState === 'talking' ? 'destructive' : 'secondary'}
          size="sm"
          className="h-9 gap-1.5 px-4 text-xs touch-none select-none"
          disabled={talkState === 'starting'}
          title="Hold to talk, release to stop"
          onContextMenu={e => e.preventDefault()}
          onPointerDown={e => {
            e.preventDefault()
            e.currentTarget.setPointerCapture?.(e.pointerId)
            void startTalk()
          }}
          onPointerUp={e => { e.preventDefault(); stopTalk() }}
          onPointerCancel={stopTalk}
        >
          {talkState === 'starting' ? <Loader2 className="h-4 w-4 animate-spin" />
            : talkState === 'talking' ? <Mic className="h-4 w-4 animate-pulse" />
            : <MicOff className="h-4 w-4" />}
          {talkState === 'starting' ? 'Starting…' : talkState === 'talking' ? 'Talking — release' : 'Hold to talk'}
        </Button>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <LensPanel slug={camera.slug} channel={0} label="Lens 1" stream={camera.streams.left} onError={onError} />
        <LensPanel slug={camera.slug} channel={1} label="Lens 2" stream={camera.streams.right} onError={onError} />
      </div>

      {s.stitching && (
        <p className="text-xs text-muted-foreground">
          Lens 2 shows separate video when “Stitch both lenses” is off. Its controls still work with stitching on.
        </p>
      )}

      {busyKey && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Waiting for the camera to confirm the change…
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Camera & display">
          <SwitchRow label="Camera on" checked={s.camera_on} disabled={disabled}
            onChange={v => set('camera_on', v)} />
          <SwitchRow label="Stitch both lenses" hint="Combine the two lenses into one wide picture." checked={s.stitching} disabled={disabled}
            onChange={v => set('stitching', v)} />
          <SelectRow label="Video quality" value={String(s.video_quality)} disabled={disabled}
            options={[
              { value: '0', label: '0 · Low' },
              { value: '1', label: '1 · Standard' },
              { value: '2', label: '2 · High' },
              { value: '3', label: '3 · Ultra' },
            ]}
            onChange={v => set('video_quality', Number(v))} />
          <SwitchRow label="HDR" hint="High dynamic range." checked={s.hdr} disabled={disabled}
            onChange={v => set('hdr', v)} />
          <SwitchRow label="Status light" checked={s.status_light} disabled={disabled}
            onChange={v => set('status_light', v)} />
        </Section>

        <Section title="Light & night vision">
          <SelectRow label="Night vision" value={String(s.night_vision)} disabled={disabled}
            options={[
              { value: '0', label: 'B&W night vision' },
              { value: '1', label: 'Spotlight night vision' },
              { value: '2', label: 'Night vision off' },
            ]}
            onChange={v => set('night_vision', Number(v))} />
          <SwitchRow label="Spotlight" checked={s.spotlight} disabled={disabled}
            onChange={v => set('spotlight', v)} />
          <SliderRow label="Spotlight brightness" value={s.spotlight_brightness} min={1} max={100} disabled={disabled}
            onCommit={v => { set('spotlight_brightness', v) }} />
          <SwitchRow label="Siren" checked={s.siren} disabled={disabled}
            onChange={v => set('siren', v)} />
        </Section>

        <Section title="Audio">
          <SliderRow label="Speaker volume" value={s.speaker_volume} min={0} max={100} disabled={disabled}
            onCommit={v => { set('speaker_volume', v) }} />
          <SliderRow label="Prompt volume" value={s.prompt_volume} min={0} max={100} disabled={disabled}
            onCommit={v => { set('prompt_volume', v) }} />
          <SwitchRow label="Camera microphone" checked={s.mic_status} disabled={disabled}
            onChange={v => set('mic_status', v)} />
          <SwitchRow label="Record audio with clips" checked={s.record_audio} disabled={disabled}
            onChange={v => set('record_audio', v)} />
        </Section>

        <Section title="Detection & tracking">
          <SwitchRow label="Motion detection" checked={s.motion_detection} disabled={disabled}
            onChange={v => set('motion_detection', v)} />
          <SliderRow label="Motion sensitivity" value={s.motion_sensitivity} min={0} max={100} disabled={disabled}
            onCommit={v => { set('motion_sensitivity', v) }} />
          <SwitchRow label="Package detection" checked={s.package_detection} disabled={disabled}
            onChange={v => set('package_detection', v)} />
          <SwitchRow label="Face detection" checked={s.face_detection} disabled={disabled}
            onChange={v => set('face_detection', v)} />
          <SwitchRow label="Human tracking" hint="Follow people moving through the picture." checked={s.human_tracking} disabled={disabled}
            onChange={v => set('human_tracking', v)} />
        </Section>

        <Section title="Patrol" className="lg:col-span-2">
          <div className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
            <SwitchRow label="Scheduled cruise" checked={s.scheduled_cruise} disabled={disabled}
              onChange={v => set('scheduled_cruise', v)} />
            <SwitchRow label="Timed cruise" checked={s.timed_cruise.enable} disabled={disabled}
              onChange={v => set('timed_cruise', { ...s.timed_cruise, enable: v })} />
            <SliderRow label="Cruise interval (hours)" value={s.timed_cruise.cruise_interval_hours} min={1} max={24} disabled={disabled}
              onCommit={v => { set('timed_cruise', { ...s.timed_cruise, cruise_interval_hours: v }) }} />
          </div>
        </Section>

        <Section title="Auto response" className="lg:col-span-2">
          <div className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
            <SwitchRow label="Auto response" hint="Play a voice message when motion is detected." checked={s.auto_respond.switch} disabled={disabled}
              onChange={v => set('auto_respond', { ...s.auto_respond, switch: v })} />
            <SelectRow label="Response voice" value={String(s.auto_respond.voice)} disabled={disabled}
              options={[0, 1, 2, 3, 4].map(n => ({ value: String(n), label: `Voice ${n}` }))}
              onChange={v => set('auto_respond', { ...s.auto_respond, voice: Number(v) })} />
            <label className="flex items-center justify-between gap-3 text-sm">
              <span className="text-muted-foreground">Active from</span>
              <input
                type="time"
                className={SELECT_CLASS}
                disabled={disabled}
                value={secondsToTime(s.auto_respond.from)}
                onChange={e => {
                  const seconds = timeToSeconds(e.target.value)
                  if (seconds !== null) set('auto_respond', { ...s.auto_respond, from: seconds })
                }}
              />
            </label>
            <label className="flex items-center justify-between gap-3 text-sm">
              <span className="text-muted-foreground">Active to</span>
              <input
                type="time"
                className={SELECT_CLASS}
                disabled={disabled}
                value={secondsToTime(s.auto_respond.to)}
                onChange={e => {
                  const seconds = timeToSeconds(e.target.value)
                  if (seconds !== null) set('auto_respond', { ...s.auto_respond, to: seconds })
                }}
              />
            </label>
            <div className="flex items-center justify-between gap-3 sm:col-span-2">
              <span className="text-sm text-muted-foreground">Days</span>
              <div className="flex gap-1">
                {WEEK_DAYS.map(day => {
                  const active = (s.auto_respond.week & day.bit) !== 0
                  return (
                    <button
                      key={day.title}
                      type="button"
                      title={day.title}
                      aria-pressed={active}
                      aria-label={day.title}
                      disabled={disabled}
                      onClick={() => set('auto_respond', {
                        ...s.auto_respond,
                        week: active ? s.auto_respond.week & ~day.bit : s.auto_respond.week | day.bit,
                      })}
                      className={`flex h-7 w-7 items-center justify-center rounded-full border text-[11px] font-medium transition-colors disabled:opacity-50 ${
                        active
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-border bg-background text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {day.label}
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
        </Section>
      </div>
    </div>
  )
}

function LensPanel({ slug, channel, label, stream, onError }: {
  slug: string
  channel: 0 | 1
  label: string
  stream: string
  onError: (message: string) => void
}) {
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const [aimMode, setAimMode] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const viewRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{ startX: number; startY: number; panX: number; panY: number; moved: boolean } | null>(null)
  const holdRef = useRef<number | null>(null)
  const aimRef = useRef(false)
  aimRef.current = aimMode

  const maxShift = ((zoom - 1) / 2) * 100

  const sendPtz = useCallback(async (body: Record<string, unknown>, tag = 'ptz') => {
    setBusy(tag)
    try {
      await postJson(`/api/baseus/control/${encodeURIComponent(slug)}/ptz`, {
        channel, ...body,
      })
      return true
    } catch (err) {
      onError(err instanceof Error ? err.message : 'The camera did not accept the PTZ command.')
      return false
    } finally {
      setBusy(null)
    }
  }, [slug, channel, onError])

  const stopMove = useCallback(() => {
    if (holdRef.current === null) return
    holdRef.current = null
    void sendPtz({ action: 'stop' }, 'stop')
  }, [sendPtz])

  useEffect(() => {
    const release = () => stopMove()
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
      window.removeEventListener('blur', release)
      if (holdRef.current !== null) {
        holdRef.current = null
        void postJson(`/api/baseus/control/${encodeURIComponent(slug)}/ptz`, {
          action: 'stop', channel,
        }).catch(() => {})
      }
    }
  }, [slug, channel, stopMove])

  const startMove = (direction: number) => (event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    if (holdRef.current !== null) return
    holdRef.current = direction
    void sendPtz({ action: 'direction', direction }, 'move')
  }

  const aimAt = async (clientX: number, clientY: number) => {
    const node = viewRef.current
    if (!node) return
    const rect = node.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const x = Math.max(0, Math.min(1000, Math.round(((clientX - rect.left) / rect.width) * 1000)))
    const y = Math.max(0, Math.min(1000, Math.round(((clientY - rect.top) / rect.height) * 1000)))
    const ok = await sendPtz({ action: 'aim', x, y }, 'aim')
    if (ok) setAimMode(false)
  }

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    if (aimRef.current) return
    if (zoom <= 1) return
    event.currentTarget.setPointerCapture?.(event.pointerId)
    dragRef.current = {
      startX: event.clientX, startY: event.clientY,
      panX: pan.x, panY: pan.y, moved: false,
    }
    setDragging(true)
  }

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag) return
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.width || !rect.height || maxShift <= 0) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) drag.moved = true
    const nextX = Math.max(-1, Math.min(1, drag.panX + (dx / rect.width) * 100 / maxShift))
    const nextY = Math.max(-1, Math.min(1, drag.panY + (dy / rect.height) * 100 / maxShift))
    setPan({ x: nextX, y: nextY })
  }

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (drag) {
      dragRef.current = null
      setDragging(false)
      if (aimRef.current && !drag.moved) void aimAt(event.clientX, event.clientY)
      return
    }
    if (aimRef.current) {
      void aimAt(event.clientX, event.clientY)
    }
  }

  const changeZoom = (next: number) => {
    const clamped = Math.max(1, Math.min(8, next))
    setZoom(clamped)
    if (clamped === 1) setPan({ x: 0, y: 0 })
  }

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div
        ref={viewRef}
        className={`relative aspect-video w-full overflow-hidden bg-black select-none ${
          zoom > 1 && !aimMode ? 'cursor-grab active:cursor-grabbing touch-none' : ''
        } ${aimMode ? 'cursor-crosshair' : ''}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => { dragRef.current = null; setDragging(false) }}
      >
        <div
          className="absolute inset-0"
          style={{
            transform: `translate(${pan.x * maxShift}%, ${pan.y * maxShift}%) scale(${zoom})`,
            transformOrigin: 'center center',
            transition: dragging ? 'none' : 'transform 120ms ease-out',
            pointerEvents: 'none',
          }}
        >
          <VideoPlayer streamName={stream} />
        </div>

        <div className="pointer-events-none absolute left-2 top-2 z-30 flex items-center gap-1.5 rounded-md bg-black/60 px-2 py-1 text-[11px] font-medium text-white">
          {label}
          {zoom > 1 && <span className="text-white/60">· {zoom.toFixed(1)}×</span>}
        </div>

        <div className="absolute right-2 top-2 z-40 flex items-center gap-1 rounded-lg bg-black/60 p-1 text-white">
          <button
            type="button"
            className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-white/15 disabled:opacity-40"
            title="Zoom out" aria-label="Zoom out"
            disabled={zoom <= 1}
            onPointerDown={e => e.stopPropagation()}
            onClick={() => changeZoom(zoom - 1)}
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span className="min-w-[2.4rem] text-center text-[11px] tabular-nums">{zoom.toFixed(1)}×</span>
          <button
            type="button"
            className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-white/15 disabled:opacity-40"
            title="Zoom in" aria-label="Zoom in"
            disabled={zoom >= 8}
            onPointerDown={e => e.stopPropagation()}
            onClick={() => changeZoom(zoom + 1)}
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          {(zoom > 1 || pan.x !== 0 || pan.y !== 0) && (
            <button
              type="button"
              className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-white/15"
              title="Reset zoom" aria-label="Reset zoom"
              onPointerDown={e => e.stopPropagation()}
              onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }) }}
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {aimMode && (
          <div className="pointer-events-none absolute inset-x-0 bottom-2 z-30 flex justify-center">
            <span className="rounded-full bg-black/70 px-3 py-1 text-[11px] text-white">
              Tap the picture to aim {label}
            </span>
          </div>
        )}
        {zoom > 1 && !aimMode && (
          <div className="pointer-events-none absolute inset-x-0 bottom-2 z-30 flex justify-center">
            <span className="rounded-full bg-black/55 px-2.5 py-0.5 text-[10px] text-white/75">
              Drag to pan · zoom is local
            </span>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border p-3">
        <div className="grid grid-cols-3 gap-1">
          <span />
          <PtzButton title="Tilt up" disabled={busy === 'move'}
            onPointerDown={startMove(7)} onPointerUp={stopMove} onPointerCancel={stopMove}>
            <ArrowUp className="h-4 w-4" />
          </PtzButton>
          <span />
          <PtzButton title="Pan left" disabled={busy === 'move'}
            onPointerDown={startMove(5)} onPointerUp={stopMove} onPointerCancel={stopMove}>
            <ArrowLeft className="h-4 w-4" />
          </PtzButton>
          <PtzButton title="Stop" disabled={busy === 'stop'}
            onClick={() => { holdRef.current = null; void sendPtz({ action: 'stop' }, 'stop') }}>
            <Square className="h-3.5 w-3.5" />
          </PtzButton>
          <PtzButton title="Pan right" disabled={busy === 'move'}
            onPointerDown={startMove(1)} onPointerUp={stopMove} onPointerCancel={stopMove}>
            <ArrowRight className="h-4 w-4" />
          </PtzButton>
          <span />
          <PtzButton title="Tilt down" disabled={busy === 'move'}
            onPointerDown={startMove(3)} onPointerUp={stopMove} onPointerCancel={stopMove}>
            <ArrowDown className="h-4 w-4" />
          </PtzButton>
          <span />
        </div>

        <div className="flex flex-col items-stretch gap-1.5">
          <Button size="sm" variant={aimMode ? 'default' : 'secondary'} className="h-8 gap-1.5 text-xs"
            disabled={busy === 'aim'} onClick={() => setAimMode(v => !v)}>
            <Crosshair className="h-3.5 w-3.5" /> {aimMode ? 'Cancel aim' : 'Tap to aim'}
          </Button>
          <Button size="sm" variant="secondary" className="h-8 gap-1.5 text-xs"
            disabled={busy === 'calibrate'} onClick={() => { void sendPtz({ action: 'calibrate' }, 'calibrate') }}>
            {busy === 'calibrate' ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
              : <RotateCcw className="h-3.5 w-3.5" />}
            Calibrate
          </Button>
        </div>
      </div>
    </div>
  )
}

function PtzButton({ title, disabled, children, ...props }:
  React.ButtonHTMLAttributes<HTMLButtonElement> & { title: string }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      className="flex h-9 w-9 touch-none items-center justify-center rounded-md border border-border bg-background text-foreground transition-colors hover:bg-accent active:bg-primary active:text-primary-foreground disabled:opacity-40"
      {...props}
    >
      {children}
    </button>
  )
}

function Section({ title, className = '', children }: {
  title: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <section className={`rounded-xl border border-border bg-card p-4 ${className}`}>
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-widest text-muted-foreground">{title}</h3>
      <div className="space-y-2">{children}</div>
    </section>
  )
}

function SwitchRow({ label, hint, checked, disabled, onChange }: {
  label: string
  hint?: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <label className="flex items-center justify-between gap-3 py-0.5 text-sm">
      <span>
        <span className="text-foreground">{label}</span>
        {hint && <span className="block text-[11px] text-muted-foreground">{hint}</span>}
      </span>
      <Switch checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </label>
  )
}

function SelectRow({ label, value, options, disabled, onChange }: {
  label: string
  value: string
  options: { value: string; label: string }[]
  disabled?: boolean
  onChange: (value: string) => void
}) {
  return (
    <label className="flex items-center justify-between gap-3 py-0.5 text-sm">
      <span className="text-foreground">{label}</span>
      <select
        className={SELECT_CLASS}
        value={value}
        disabled={disabled}
        onChange={e => onChange(e.target.value)}
      >
        {options.map(option => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </label>
  )
}

function SliderRow({ label, value, min, max, disabled, onCommit }: {
  label: string
  value: number
  min: number
  max: number
  disabled?: boolean
  onCommit: (value: number) => void
}) {
  const [draft, setDraft] = useState(value)
  const dirty = useRef(false)
  useEffect(() => {
    if (!dirty.current) setDraft(value)
  }, [value])
  const commit = () => {
    if (!dirty.current) return
    dirty.current = false
    if (draft !== value) onCommit(draft)
  }
  return (
    <label className="flex items-center justify-between gap-3 py-0.5 text-sm">
      <span className="text-foreground">{label}</span>
      <span className="flex items-center gap-2">
        <input
          type="range"
          min={min}
          max={max}
          step={1}
          value={draft}
          disabled={disabled}
          className="h-1.5 w-28 cursor-pointer accent-primary disabled:cursor-not-allowed sm:w-40"
          onChange={e => {
            dirty.current = true
            setDraft(Number(e.target.value))
          }}
          onPointerUp={commit}
          onTouchEnd={commit}
          onKeyUp={commit}
          onBlur={commit}
        />
        <span className="w-8 text-right text-xs tabular-nums text-muted-foreground">{draft}</span>
      </span>
    </label>
  )
}
