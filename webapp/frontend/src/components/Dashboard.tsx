import { Fragment, Suspense, lazy, useEffect, useRef, useState } from 'react'
import { Settings, RefreshCw, Wifi, WifiOff, Bell, PersonStanding, Video, X, Home, Loader2, LayoutDashboard, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Separator } from '@/components/ui/separator'
import CameraCard, { VideoPlayer } from '@/components/CameraCard'
import DoorbellAnswerCard from '@/components/DoorbellAnswerCard'
import HealthCard from '@/components/HealthCard'
import LazyBoundary from '@/components/LazyBoundary'
import { useAspect } from '@/lib/aspect'
import ChimeCard from '@/components/ChimeCard'
import LightCard from '@/components/LightCard'
// Sidebar panels and the settings sheet load on demand. A phone does not
// download them with the camera grid.
const EventsFeed = lazy(() => import('@/components/EventsFeed'))
const HAPanel = lazy(() => import('@/components/HAPanel'))
const RecordingsPanel = lazy(() => import('@/components/RecordingsPanel'))
const SettingsSheet = lazy(() => import('@/components/SettingsSheet'))
const BaseusControl = lazy(() => import('@/components/BaseusControl'))
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { useEvents } from '@/hooks/useEvents'
import { api } from '@/lib/api'
import { APP_VERSION, APP_AUTHOR, APP_YEAR, APP_REPO } from '@/version'
import type { Camera, RingEvent } from '@/types'

type SidebarTab = 'events' | 'recordings' | 'ha'

// Columns follow the space and the number of cameras, not the window width.
// Fixed lg:3 / xl:4 columns ignored the 20rem sidebar and left two cameras as
// 256px tiles next to empty tracks. auto-fit lets the cameras that exist share
// the row (two get half each), while four still fit side by side on a wide
// screen. min(100%, …) keeps a single column from overflowing small phones.
const CAMERA_GRID =
  'grid items-start gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,340px),1fr))]'
// The light card shares the row with the Front Door camera, so allow a
// narrower track and keep both cards side by side on a narrow window.
const CAMERA_LIGHT_GRID =
  'grid items-start gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,250px),1fr))]'

const DESKTOP_QUERY = '(min-width: 1024px)'

const SIDEBAR_TABS = [
  { key: 'events',     label: 'Events',     icon: Bell },
  { key: 'recordings', label: 'Recordings', icon: Video },
  { key: 'ha',         label: 'HA',         icon: Home },
] as const

interface Toast { id: string; event: RingEvent; camera?: Camera }

export default function Dashboard() {
  const [cameras, setCameras] = useState<Camera[]>([])
  const [loadingCams, setLoadingCams] = useState(true)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsMounted, setSettingsMounted] = useState(false)
  const [view, setView] = useState<'dashboard' | 'baseus'>('dashboard')
  const [toasts, setToasts] = useState<Toast[]>([])
  const [expandedCamera, setExpandedCamera] = useState<Camera | null>(null)
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('events')
  // Below lg the sidebar has no room; its panels open full-screen instead.
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false)
  // On phones the desktop sidebar is hidden. Do not mount its panels there,
  // so the Events panel is not downloaded until the user opens it.
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia(DESKTOP_QUERY).matches)

  useEffect(() => {
    const query = window.matchMedia(DESKTOP_QUERY)
    const update = () => setIsDesktop(query.matches)
    if (query.addEventListener) query.addEventListener('change', update)
    else query.addListener(update)
    return () => {
      if (query.removeEventListener) query.removeEventListener('change', update)
      else query.removeListener(update)
    }
  }, [])

  const openSettings = () => {
    setSettingsMounted(true)
    setSettingsOpen(true)
  }

  const openMobilePanel = (tab: SidebarTab) => {
    setSidebarTab(tab)
    setMobilePanelOpen(true)
  }
  const toastTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

  const { events, deviceStates, connectionState, lights, retry } = useEvents((ev) => {
    const camera = cameras.find(c => c.id === ev.device_id || c.stream === ev.device_id || c.device_id === ev.device_id)
    const toast: Toast = { id: ev.id, event: ev, camera }
    setToasts(t => [toast, ...t].slice(0, 5))
    const timer = setTimeout(() => removeToast(ev.id), 5000)
    toastTimers.current.set(ev.id, timer)
  })

  const removeToast = (id: string) => {
    setToasts(t => t.filter(t => t.id !== id))
    const timer = toastTimers.current.get(id)
    if (timer) { clearTimeout(timer); toastTimers.current.delete(id) }
  }

  const loadCameras = async () => {
    setLoadingCams(true)
    try { setCameras(await api.get<Camera[]>('/api/cameras')) }
    finally { setLoadingCams(false) }
  }

  useEffect(() => { loadCameras() }, [])

  // A tap on a browser push notification opens /?camera=…&live=1. Open that
  // camera's live view once cameras load, then clear the query so a reload
  // does not reopen it.
  useEffect(() => {
    if (!cameras.length) return
    const params = new URLSearchParams(window.location.search)
    const wanted = params.get('camera')
    if (!wanted) return
    params.delete('camera')
    params.delete('live')
    const query = params.toString()
    window.history.replaceState(
      null, '',
      `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`,
    )
    const match = cameras.find(cam =>
      cam.stream === wanted || cam.id === wanted || cam.device_id === wanted)
    if (match) setExpandedCamera(match)
  }, [cameras])

  // Older mobile browsers cannot navigate a window from the service worker.
  // It then asks this open dashboard to show the camera without a reload.
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    const onServiceWorkerMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string } | null
      if (!data || data.type !== 'ring-off-open-camera' || typeof data.url !== 'string') return
      let target: URL
      try {
        target = new URL(data.url, window.location.origin)
      } catch {
        return
      }
      if (target.origin !== window.location.origin) return
      const wanted = new URLSearchParams(target.search).get('camera')
      if (!wanted) return
      const match = cameras.find(cam =>
        cam.stream === wanted || cam.id === wanted || cam.device_id === wanted)
      if (!match) return
      setExpandedCamera(match)
      event.ports[0]?.postMessage('ok')
    }
    navigator.serviceWorker.addEventListener('message', onServiceWorkerMessage)
    return () => navigator.serviceWorker.removeEventListener('message', onServiceWorkerMessage)
  }, [cameras])

  const cameraDeviceState = (camera: Camera) =>
    camera.device_id ? deviceStates[camera.device_id] : undefined

  const chimes = Object.values(deviceStates).filter(d => d.type === 'chime')
  const lightsReady = !!lights && lights.configured && lights.status !== 'connecting' &&
    lights.status !== 'error' && lights.lights.length > 0
  const frontDoorIndex = Math.max(0, cameras.findIndex(cam => /front\s*door/i.test(cam.name)))
  const frontDoorCamera = cameras[frontDoorIndex]
  const latestDing = frontDoorCamera
    ? events.find(ev => ev.kind === 'ding' && (
        ev.device_id === frontDoorCamera.id ||
        ev.device_id === frontDoorCamera.stream ||
        ev.device_id === frontDoorCamera.device_id
      ))
    : undefined

  return (
    <div className="app-h-dvh flex flex-col pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">

      {/* Header */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-border bg-card/80 backdrop-blur px-4 lg:px-6">
        <div className="flex items-center gap-2.5">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10">
            <div className="h-3 w-3 rounded-full bg-primary" />
          </div>
          <span className="font-semibold text-base tracking-tight">Ring Off</span>
          <div className="ml-2 flex items-center gap-0.5 rounded-lg bg-muted/50 p-0.5 sm:ml-4">
            <button
              type="button"
              title="Dashboard"
              aria-label="Dashboard"
              aria-pressed={view === 'dashboard'}
              onClick={() => setView('dashboard')}
              className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                view === 'dashboard'
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <LayoutDashboard className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Dashboard</span>
            </button>
            <button
              type="button"
              title="Baseus controls"
              aria-label="Baseus controls"
              aria-pressed={view === 'baseus'}
              onClick={() => setView('baseus')}
              className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                view === 'baseus'
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Baseus</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground mr-2" aria-live="polite">
            {connectionState === 'live' ? (
              <><Wifi className="h-3.5 w-3.5 text-emerald-400" /><span className="text-emerald-400">Live</span></>
            ) : connectionState === 'unauthorized' ? (
              <><WifiOff className="h-3.5 w-3.5 text-destructive" /><span className="text-destructive">Session expired</span></>
            ) : connectionState === 'connecting' ? (
              <><Loader2 className="h-3.5 w-3.5 animate-spin" /><span>Connecting…</span></>
            ) : (
              <><WifiOff className="h-3.5 w-3.5 text-amber-400" /><span className="text-amber-400">Reconnecting…</span></>
            )}
          </div>
          <Button size="icon" variant="ghost" className="h-8 w-8" onClick={loadCameras} title="Refresh cameras">
            <RefreshCw className="h-4 w-4" />
          </Button>
          <Button size="icon" variant="ghost" className="h-8 w-8" onClick={openSettings} title="Settings">
            <Settings className="h-4 w-4" />
          </Button>
        </div>
      </header>

      {connectionState !== 'live' && connectionState !== 'connecting' && (
        <div
          role="status"
          aria-live="polite"
          className={`flex shrink-0 items-center justify-between gap-3 border-b px-4 py-2 text-xs lg:px-6 ${
            connectionState === 'unauthorized'
              ? 'border-destructive/30 bg-destructive/10 text-destructive'
              : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
          }`}
        >
          <span>
            {connectionState === 'unauthorized'
              ? 'Your session expired. Live events and device state are paused.'
              : 'Live updates paused. Reconnecting…'}
          </span>
          {connectionState === 'unauthorized' ? (
            <Button size="sm" variant="secondary" className="h-7 text-xs" onClick={() => location.reload()}>
              Sign in again
            </Button>
          ) : (
            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={retry}>
              Retry now
            </Button>
          )}
        </div>
      )}

      {/* Main layout */}
      <div className={view === 'baseus' ? 'hidden' : 'flex flex-1 overflow-hidden'}>

        {/* Camera grid */}
        <main className="flex-1 overflow-y-auto p-4 pb-24 lg:p-6">
          {frontDoorCamera && (
            <DoorbellAnswerCard camera={frontDoorCamera} latestDing={latestDing} />
          )}

          <HealthCard onOpenSettings={openSettings} />

          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-semibold text-sm text-muted-foreground uppercase tracking-widest">Cameras</h2>
            <span className="text-xs text-muted-foreground">{cameras.length} device{cameras.length !== 1 ? 's' : ''}</span>
          </div>

          {loadingCams ? (
            <div className={CAMERA_GRID}>
              <Skeleton className="aspect-video rounded-xl" />
              <Skeleton className="aspect-video rounded-xl" />
            </div>
          ) : cameras.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-48 text-muted-foreground gap-2">
              <span className="text-sm">No cameras found — is ring-mqtt running?</span>
            </div>
          ) : (
            <div className={lightsReady ? CAMERA_LIGHT_GRID : CAMERA_GRID}>
              {cameras.map((cam, index) => (
                <Fragment key={cam.id}>
                  <CameraCard
                    camera={cam}
                    onExpand={setExpandedCamera}
                    deviceState={cameraDeviceState(cam)}
                  />
                  {index === frontDoorIndex && lightsReady && lights?.lights.map(light => (
                    <LightCard key={light.id} light={light} />
                  ))}
                </Fragment>
              ))}
            </div>
          )}

          {/* Lights section (Linkind / AiDot) — shown here when no camera
              can hold the light card beside it. */}
          {lights && lights.configured && !(cameras.length > 0 && lightsReady) && (
            <div className="mt-8">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="font-semibold text-sm text-muted-foreground uppercase tracking-widest">Lights</h2>
                <span className="text-xs text-muted-foreground">{lights.lights.length} device{lights.lights.length !== 1 ? 's' : ''}</span>
              </div>
              {lights.status === 'connecting' ? (
                <div className="rounded-xl border border-border bg-card p-4 flex items-center gap-2 text-sm text-muted-foreground max-w-2xl">
                  <Loader2 className="h-4 w-4 animate-spin" /> Connecting to AiDot…
                </div>
              ) : lights.status === 'error' ? (
                <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 max-w-2xl">
                  <p className="text-sm text-destructive">{lights.error || 'Could not connect to the AiDot cloud.'}</p>
                  <p className="text-xs text-muted-foreground mt-1">Check your AiDot account in Settings.</p>
                </div>
              ) : lights.lights.length === 0 ? (
                <div className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground max-w-2xl">
                  No Linkind lights with local control found in this AiDot account.
                </div>
              ) : (
                <div className={CAMERA_GRID}>
                  {lights.lights.map(light => (
                    <LightCard key={light.id} light={light} />
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Chimes section */}
          {chimes.length > 0 && (
            <div className="mt-8">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="font-semibold text-sm text-muted-foreground uppercase tracking-widest">Chimes</h2>
                <span className="text-xs text-muted-foreground">{chimes.length} device{chimes.length !== 1 ? 's' : ''}</span>
              </div>
              <div className="rounded-xl border border-border bg-card overflow-hidden">
                {chimes.map((chime) => (
                  <ChimeCard
                    key={chime.id}
                    deviceState={chime}
                    name={`Chime ${chime.id.slice(-4).toUpperCase()}`}
                  />
                ))}
              </div>
            </div>
          )}
        </main>

        {/* Sidebar */}
        <aside className="hidden lg:flex w-80 shrink-0 flex-col border-l border-border overflow-hidden">

          <SidebarTabBar tab={sidebarTab} onSelect={setSidebarTab} />
          <div className="flex-1 overflow-y-auto">
            {isDesktop && (
              <LazyBoundary>
                <Suspense fallback={null}>
                  <SidebarContent tab={sidebarTab} events={events} cameras={cameras} />
                </Suspense>
              </LazyBoundary>
            )}
          </div>

          {/* Footer */}
          <div className="shrink-0 px-4 py-3 border-t border-border">
            <a href={APP_REPO} target="_blank" rel="noopener noreferrer"
              className="text-[10px] text-muted-foreground/50 hover:text-muted-foreground transition-colors block leading-relaxed">
              {APP_VERSION} · © {APP_YEAR} {APP_AUTHOR}
            </a>
            <p className="text-[10px] text-muted-foreground/30 leading-relaxed mt-0.5">
              Powered by ring-mqtt · go2rtc · FastAPI · React
            </p>
          </div>
        </aside>
      </div>

      {view === 'baseus' && (
        <main className="flex-1 overflow-y-auto p-4 pb-24 lg:p-6">
          <LazyBoundary>
            <Suspense fallback={
              <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading Baseus controls…
              </div>
            }>
              <BaseusControl />
            </Suspense>
          </LazyBoundary>
        </main>
      )}

      {/* Mobile: bottom navigation. Without it, phones had no way to reach
          events or recordings — the sidebar is hidden below lg. */}
      <nav className="lg:hidden fixed inset-x-0 bottom-0 z-30 flex border-t border-border bg-card/95 backdrop-blur pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
        {SIDEBAR_TABS.map(tab => (
          <button
            key={tab.key}
            onClick={() => openMobilePanel(tab.key)}
            className="flex-1 flex flex-col items-center gap-1 py-2.5 text-[11px] font-medium text-muted-foreground active:text-foreground"
          >
            <tab.icon className="h-5 w-5" />
            {tab.label}
            {tab.key === 'events' && events.length > 0 && (
              <span className="sr-only">({events.length})</span>
            )}
          </button>
        ))}
      </nav>

      <Sheet open={mobilePanelOpen} onOpenChange={setMobilePanelOpen}>
        <SheetContent className="lg:hidden" aria-describedby={undefined}>
          <div className="flex h-14 shrink-0 items-center border-b border-border px-4 pr-12">
            <SheetTitle className="text-base">Ring Off</SheetTitle>
          </div>
          <SidebarTabBar tab={sidebarTab} onSelect={setSidebarTab} />
          <div className="flex-1 overflow-y-auto">
            <LazyBoundary>
              <Suspense fallback={null}>
                <SidebarContent tab={sidebarTab} events={events} cameras={cameras} />
              </Suspense>
            </LazyBoundary>
          </div>
          <div className="shrink-0 px-4 py-3 border-t border-border text-[10px] text-muted-foreground/50">
            {APP_VERSION} · © {APP_YEAR} {APP_AUTHOR}
          </div>
        </SheetContent>
      </Sheet>

      {/* Camera fullscreen modal */}
      {expandedCamera && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] animate-fade-in"
          onClick={() => setExpandedCamera(null)}>
          <div className="w-full max-w-4xl rounded-xl overflow-hidden border border-border bg-black"
            onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-card">
              <span className="font-medium text-sm">{expandedCamera.name}</span>
              <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setExpandedCamera(null)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <ExpandedVideo
              stream={expandedCamera.stream}
              poster={expandedCamera.device_id && expandedCamera.has_snapshot
                ? `/api/snapshot/${expandedCamera.device_id}`
                : null}
            />
          </div>
        </div>
      )}

      {/* Toast notifications */}
      <div className="fixed bottom-[calc(5rem_+_env(safe-area-inset-bottom))] right-[max(1rem,env(safe-area-inset-right))] lg:bottom-4 lg:right-4 z-40 flex flex-col gap-2 items-end">
        {toasts.map(t => {
          const isPerson = t.event.kind === 'motion' && t.event.person_detected
          return (
            <div key={t.id}
              className={`flex items-center gap-3 rounded-xl border px-4 py-3 shadow-2xl bg-card min-w-[240px] animate-fade-in cursor-pointer ${
                t.event.kind === 'motion' ? 'border-amber-500/30' : 'border-emerald-500/30'
              }`}
              onClick={() => removeToast(t.id)}>
              <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                t.event.kind === 'motion' ? 'bg-amber-500/10 text-amber-400' : 'bg-emerald-500/10 text-emerald-400'
              }`}>
                {t.event.kind === 'motion' ? <PersonStanding className="h-4 w-4" /> : <Bell className="h-4 w-4" />}
              </div>
              <div className="flex-1">
                <p className="text-sm font-medium">{t.camera?.name ?? t.event.device_id}</p>
                <p className="text-xs text-muted-foreground">
                  {t.event.kind === 'motion'
                    ? isPerson ? 'Person detected' : 'Motion detected'
                    : 'Doorbell rang'}
                </p>
              </div>
            </div>
          )
        })}
      </div>

      {settingsMounted && (
        <LazyBoundary>
          <Suspense fallback={null}>
            <SettingsSheet
              open={settingsOpen}
              onOpenChange={setSettingsOpen}
              onCamerasChanged={loadCameras}
            />
          </Suspense>
        </LazyBoundary>
      )}
    </div>
  )
}


/**
 * The expanded player keeps the camera's own shape, but a square feed at
 * max-w-4xl would be taller than most screens — so it is capped at 80vh and
 * narrows to match instead of stretching.
 */
function ExpandedVideo({ stream, poster }: { stream: string; poster?: string | null }) {
  const aspect = useAspect(stream)
  return (
    <div className="mx-auto max-w-full"
      style={{ aspectRatio: aspect, width: `min(100%, calc(80vh * ${aspect}))` }}>
      <VideoPlayer streamName={stream} poster={poster} />
    </div>
  )
}


function SidebarTabBar({ tab, onSelect }: { tab: SidebarTab; onSelect: (tab: SidebarTab) => void }) {
  return (
    <div className="flex shrink-0 border-b border-border">
      {SIDEBAR_TABS.map(t => (
        <button
          key={t.key}
          onClick={() => onSelect(t.key)}
          className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-medium transition-colors border-b-2 ${
            tab === t.key
              ? 'border-primary text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground'
          }`}
        >
          <t.icon className="h-3.5 w-3.5" />
          {t.label}
        </button>
      ))}
    </div>
  )
}

function SidebarContent({ tab, events, cameras }: {
  tab: SidebarTab
  events: RingEvent[]
  cameras: Camera[]
}) {
  if (tab === 'events') return <EventsFeed events={events} cameras={cameras} />
  if (tab === 'recordings') return <RecordingsPanel cameras={cameras} />
  return <HAPanel />
}
