import { useEffect, useRef, useState } from 'react'
import { Loader2, Mic, MicOff, RotateCcw, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { api } from '@/lib/api'

type TalkState = 'connecting' | 'live' | 'error'

interface Props {
  deviceId?: string | null
  cameraName: string
  onStop: () => void
}

const ICE_SERVERS = [
  { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] },
]

export default function TalkPanel({ deviceId, cameraName, onStop }: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [state, setState] = useState<TalkState>('connecting')
  const [message, setMessage] = useState('Preparing two-way talk…')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    let pc: RTCPeerConnection | null = null
    let ws: WebSocket | null = null
    let mic: MediaStream | null = null
    const remote = new MediaStream()

    async function start() {
      if (!deviceId) {
        setState('error')
        setMessage('This camera has no device ID, so talk is not available.')
        return
      }
      if (!isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setState('error')
        setMessage('Two-way talk needs HTTPS. Open the dashboard over HTTPS or localhost.')
        return
      }

      setState('connecting')
      setMessage('Preparing two-way talk…')
      try {
        const { stream } = await api.post<{ stream: string }>(
          `/api/cameras/${encodeURIComponent(deviceId)}/talk`, {})
        if (cancelled) return

        mic = await navigator.mediaDevices.getUserMedia({ audio: true })
        if (cancelled) {
          mic.getTracks().forEach(track => track.stop())
          return
        }

        pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
        pc.ontrack = event => {
          remote.addTrack(event.track)
          if (videoRef.current) videoRef.current.srcObject = remote
        }
        pc.onicecandidate = event => {
          if (event.candidate && ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({
              type: 'webrtc/candidate',
              value: event.candidate.candidate,
            }))
          }
        }
        pc.onconnectionstatechange = () => {
          if (!pc || cancelled) return
          if (pc.connectionState === 'connected') {
            setState('live')
            setMessage(`Live with ${cameraName}. Speak now.`)
          } else if (pc.connectionState === 'failed') {
            setState('error')
            setMessage('The talk connection failed. Try again.')
          }
        }

        pc.addTransceiver('audio', { direction: 'recvonly' })
        pc.addTransceiver('video', { direction: 'recvonly' })
        mic.getTracks().forEach(track => {
          pc?.addTransceiver(track, { direction: 'sendonly' })
        })

        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
        ws = new WebSocket(
          `${proto}//${location.host}/ws/video?src=${encodeURIComponent(stream)}`)

        ws.onopen = async () => {
          if (!pc || cancelled) return
          try {
            const offer = await pc.createOffer()
            await pc.setLocalDescription(offer)
            ws?.send(JSON.stringify({
              type: 'webrtc/offer',
              value: pc.localDescription?.sdp,
            }))
          } catch {
            setState('error')
            setMessage('Could not start the talk connection.')
          }
        }

        ws.onmessage = async event => {
          if (!pc || cancelled) return
          try {
            const msg = JSON.parse(event.data)
            if (msg.type === 'webrtc/answer') {
              await pc.setRemoteDescription({ type: 'answer', sdp: msg.value })
            } else if (msg.type === 'webrtc/candidate') {
              await pc.addIceCandidate({ candidate: msg.value }).catch(() => {})
            }
          } catch {
            // A malformed signaling message should not end an active call.
          }
        }

        ws.onerror = () => {
          if (cancelled) return
          setState('error')
          setMessage('The talk connection failed. Try again.')
        }

        ws.onclose = () => {
          if (cancelled) return
          setState('error')
          setMessage('The talk connection closed. Try again.')
        }
      } catch (e) {
        if (cancelled) return
        setState('error')
        if (e instanceof DOMException && e.name === 'NotAllowedError') {
          setMessage('Microphone blocked. Allow microphone access and try again.')
        } else if (e instanceof DOMException && e.name === 'NotFoundError') {
          setMessage('No microphone found on this device.')
        } else {
          setMessage(e instanceof Error ? e.message : 'Could not start two-way talk.')
        }
      }
    }

    void start()
    return () => {
      cancelled = true
      ws?.close()
      pc?.close()
      mic?.getTracks().forEach(track => track.stop())
      if (videoRef.current) videoRef.current.srcObject = null
    }
  }, [deviceId, cameraName, attempt])

  return (
    <div className="border-t border-border bg-black/40">
      <div className="relative aspect-video w-full bg-black">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          className="h-full w-full object-contain"
        />
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/45 px-4 text-center">
          {state === 'connecting' ? (
            <>
              <Loader2 className="h-6 w-6 animate-spin text-white/70" />
              <p className="text-sm font-medium text-white/85">{message}</p>
            </>
          ) : state === 'error' ? (
            <>
              <MicOff className="h-6 w-6 text-white/60" />
              <p className="max-w-md text-sm font-medium text-white/85">{message}</p>
            </>
          ) : (
            <span className="flex items-center gap-1.5 rounded-full bg-red-500/20 px-2.5 py-1 text-[11px] font-medium uppercase tracking-wider text-red-200">
              <span className="h-1.5 w-1.5 rounded-full bg-red-400 animate-pulse" />
              Talking
            </span>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Mic className="h-3.5 w-3.5" />
          {state === 'live' ? 'Microphone is live' : 'Two-way talk'}
        </p>
        <div className="flex gap-1.5">
          {state === 'error' && (
            <Button size="sm" variant="secondary" className="h-7 text-xs gap-1"
              onClick={() => setAttempt(n => n + 1)}>
              <RotateCcw className="h-3 w-3" /> Try again
            </Button>
          )}
          <Button size="sm" variant="ghost" className="h-7 text-xs gap-1" onClick={onStop}>
            <Square className="h-3 w-3" /> Stop
          </Button>
        </div>
      </div>
    </div>
  )
}
