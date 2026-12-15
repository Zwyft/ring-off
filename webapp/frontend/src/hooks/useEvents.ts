import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '@/lib/api'
import type { DeviceStates, LightsState, RingEvent } from '@/types'

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'unauthorized'

export function useEvents(onNewEvent?: (e: RingEvent) => void) {
  const [events, setEvents] = useState<RingEvent[]>([])
  const [deviceStates, setDeviceStates] = useState<DeviceStates>({})
  const [lights, setLights] = useState<LightsState | null>(null)
  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting')
  const [retryKey, setRetryKey] = useState(0)
  const cbRef = useRef(onNewEvent)
  cbRef.current = onNewEvent

  const retry = useCallback(() => setRetryKey(key => key + 1), [])

  useEffect(() => {
    let ws: WebSocket | null = null
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null
    let ping: ReturnType<typeof setInterval> | null = null
    // onclose fires *after* the cleanup below has already cleared the timer, so
    // without this flag every unmount leaves an orphan reconnect behind — one
    // zombie socket per unmount, and two on every StrictMode double-mount.
    let closed = false
    let attempt = 0
    let checkingAuth = false

    function scheduleReconnect() {
      if (closed) return
      const delay = Math.min(30000, 3000 * 2 ** attempt)
      attempt += 1
      setConnectionState('reconnecting')
      reconnectTimer = setTimeout(connect, delay)
    }

    // A refused handshake looks like an ordinary close to the browser. Ask the
    // server whether the cookie is still valid before reconnecting, so an
    // expired session stops the retry loop instead of logging 403 forever.
    async function checkSession() {
      if (checkingAuth) return
      checkingAuth = true
      try {
        const status = await api.get<{ auth_required: boolean; authenticated: boolean }>('/api/app/status')
        if (closed) return
        if (status.auth_required && !status.authenticated) {
          setConnectionState('unauthorized')
          return
        }
        scheduleReconnect()
      } catch {
        if (!closed) scheduleReconnect()
      } finally {
        checkingAuth = false
      }
    }

    function connect() {
      if (closed) return
      setConnectionState(attempt === 0 ? 'connecting' : 'reconnecting')
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
      ws = new WebSocket(`${proto}//${location.host}/ws/events`)

      ws.onopen = () => {
        attempt = 0
        setConnectionState('live')
        if (ping) clearInterval(ping)
        ping = setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) ws.send('ping')
        }, 30000)
      }

      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data)
        if (msg.type === 'history') {
          setEvents(msg.data)
        } else if (msg.type === 'event') {
          setEvents(prev => [msg.data, ...prev].slice(0, 100))
          cbRef.current?.(msg.data)
        } else if (msg.type === 'device_states') {
          setDeviceStates(msg.data)
        } else if (msg.type === 'device_state') {
          setDeviceStates(prev => ({ ...prev, [msg.device_id]: msg.data }))
        } else if (msg.type === 'lights') {
          setLights(msg.data)
        }
      }

      ws.onclose = () => {
        if (ping) clearInterval(ping)
        if (closed) return
        setConnectionState('reconnecting')
        void checkSession()
      }
    }

    connect()
    return () => {
      closed = true
      if (reconnectTimer) clearTimeout(reconnectTimer)
      if (ping) clearInterval(ping)
      ws?.close()
    }
  }, [retryKey])

  // The WebSocket pushes light changes, but a REST read covers a slow or
  // reconnecting socket and gives the dashboard its first state at once.
  useEffect(() => {
    api.get<LightsState>('/api/lights').then(setLights).catch(() => {})
  }, [])

  return {
    events,
    deviceStates,
    connected: connectionState === 'live',
    connectionState,
    lights,
    retry,
  }
}
