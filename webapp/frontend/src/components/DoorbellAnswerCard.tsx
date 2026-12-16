import { Suspense, lazy, useEffect, useState } from 'react'
import { Bell, Mic, Play, Video } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { VideoPlayer } from '@/components/CameraCard'
import LazyBoundary from '@/components/LazyBoundary'
const TalkPanel = lazy(() => import('@/components/TalkPanel'))
import { useAspect } from '@/lib/aspect'
import { api } from '@/lib/api'
import { formatRelativeTime } from '@/lib/utils'
import type { Camera, Clip, RingEvent } from '@/types'

type Mode = 'idle' | 'live' | 'talk'

interface Props {
  camera: Camera
  latestDing?: RingEvent
}

export default function DoorbellAnswerCard({ camera, latestDing }: Props) {
  const [mode, setMode] = useState<Mode>('idle')
  const [clip, setClip] = useState<Clip | null>(null)
  const [snapshotOk, setSnapshotOk] = useState(true)
  const aspect = useAspect(camera.stream)

  useEffect(() => {
    const deviceId = camera.device_id
    if (!deviceId) {
      setClip(null)
      return
    }
    let cancelled = false
    const timers: ReturnType<typeof setTimeout>[] = []
    const load = () => {
      api.get<Clip[]>(`/api/recordings?device_id=${encodeURIComponent(deviceId)}`)
        .then(clips => {
          if (cancelled) return
          setClip(clips.find(item => item.kind === 'ding') ?? null)
        })
        .catch(() => { if (!cancelled) setClip(null) })
    }
    load()
    // The recorder saves the clip a few seconds after the ring. Check again so
    // the link appears without waiting for the next event.
    if (latestDing) {
      timers.push(setTimeout(load, 5000))
      timers.push(setTimeout(load, 15000))
    }
    return () => {
      cancelled = true
      timers.forEach(clearTimeout)
    }
  }, [camera.device_id, latestDing?.id])

  const snapshotUrl = camera.device_id && camera.has_snapshot && snapshotOk
    ? `/api/snapshot/${camera.device_id}?t=${encodeURIComponent(latestDing?.timestamp ?? '')}`
    : null

  return (
    <div className="mb-4 overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center">
        <div className="relative h-24 w-full shrink-0 overflow-hidden rounded-lg bg-black sm:h-20 sm:w-32">
          {snapshotUrl ? (
            <img
              src={snapshotUrl}
              alt={`${camera.name} snapshot`}
              className="h-full w-full object-cover"
              onError={() => setSnapshotOk(false)}
            />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-muted-foreground">
              <Bell className="h-5 w-5 opacity-40" />
              <span className="text-[10px]">No snapshot</span>
            </div>
          )}
          <span className="absolute left-2 top-2 rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-white/80">
            Doorbell
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="truncate text-sm font-medium">{camera.name}</p>
            {latestDing && <Badge variant="success" className="shrink-0">Rang</Badge>}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {latestDing
              ? `Rang ${formatRelativeTime(latestDing.timestamp)}`
              : 'No recent ring'}
          </p>

          <div className="mt-2 flex flex-wrap gap-1.5">
            <Button
              size="sm"
              variant={mode === 'live' ? 'secondary' : 'outline'}
              className="h-7 gap-1 text-xs"
              onClick={() => setMode(current => current === 'live' ? 'idle' : 'live')}
            >
              <Video className="h-3 w-3" />
              {mode === 'live' ? 'Stop live' : 'View live'}
            </Button>
            <Button
              size="sm"
              variant={mode === 'talk' ? 'secondary' : 'outline'}
              className="h-7 gap-1 text-xs"
              disabled={!camera.device_id}
              title={camera.device_id ? 'Two-way talk' : 'This camera has no device ID'}
              onClick={() => setMode(current => current === 'talk' ? 'idle' : 'talk')}
            >
              <Mic className="h-3 w-3" />
              {mode === 'talk' ? 'Stop talk' : 'Talk'}
            </Button>
            {clip ? (
              <Button asChild size="sm" variant="outline" className="h-7 gap-1 text-xs">
                <a href={`/recordings/files/${clip.path}`} target="_blank" rel="noreferrer">
                  <Play className="h-3 w-3" />
                  Recording
                </a>
              </Button>
            ) : (
              <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" disabled>
                <Play className="h-3 w-3" />
                No recording
              </Button>
            )}
          </div>
        </div>
      </div>

      {mode === 'live' && (
        <div className="border-t border-border bg-black">
          <div className="mx-auto max-h-[60vh] w-full" style={{ aspectRatio: aspect }}>
            <VideoPlayer streamName={camera.stream} poster={snapshotUrl} />
          </div>
        </div>
      )}

      {mode === 'talk' && (
        <LazyBoundary>
          <Suspense fallback={null}>
            <TalkPanel
              deviceId={camera.device_id}
              cameraName={camera.name}
              onStop={() => setMode('idle')}
            />
          </Suspense>
        </LazyBoundary>
      )}
    </div>
  )
}
