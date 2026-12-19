// Push-to-talk audio helper for a Baseus camera.
//
// Captures the microphone, resamples to 16 kHz mono PCM16 and sends 100 ms
// chunks over the authenticated WebSocket to the backend, which converts them
// to G.711 A-law and forwards them to the camera bridge.

export interface BaseusTalkEvents {
  onError?: (message: string) => void
  onEnded?: () => void
}

const TARGET_RATE = 16000
const CHUNK_SAMPLES = 1600 // 100 ms

export class BaseusTalk {
  private slug: string
  private events: BaseusTalkEvents
  private ws: WebSocket | null = null
  private stream: MediaStream | null = null
  private ctx: AudioContext | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private processor: ScriptProcessorNode | null = null
  private silentGain: GainNode | null = null
  private started = false
  private closed = false
  private stopping = false
  private failure = ''
  private inputBuffer = new Float32Array(0)
  private readPos = 0
  private pending: number[] = []
  private abortPending: (() => void) | null = null

  constructor(slug: string, events: BaseusTalkEvents = {}) {
    this.slug = slug
    this.events = events
  }

  async start(): Promise<void> {
    if (this.started || this.closed) return
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('Push-to-talk needs HTTPS or localhost and a microphone.')
    }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        throw new Error('Microphone blocked. Allow microphone access and try again.')
      }
      if (err instanceof DOMException && err.name === 'NotFoundError') {
        throw new Error('No microphone found on this device.')
      }
      throw new Error('Could not open the microphone.')
    }
    this.stream = stream
    if (this.closed) {
      this.cleanup()
      return
    }

    try {
      await this.openSocket()
      if (this.failure) throw new Error(this.failure)
      if (this.closed) {
        this.cleanup()
        return
      }
      await this.startAudio()
      if (this.failure) throw new Error(this.failure)
      if (this.closed) {
        this.cleanup()
        return
      }
      this.started = true
    } catch (err) {
      this.cleanup()
      throw err
    }
  }

  stop(): void {
    if (this.closed) return
    this.closed = true
    if (this.ws?.readyState === WebSocket.OPEN) {
      try { this.ws.send(JSON.stringify({ type: 'stop' })) } catch { /* ignore */ }
    }
    this.cleanup()
    if (this.started && !this.stopping) {
      this.stopping = true
      this.events.onEnded?.()
    }
  }

  private openSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
      const ws = new WebSocket(
        `${proto}//${location.host}/ws/baseus-talk/${encodeURIComponent(this.slug)}`)
      this.ws = ws
      let settled = false
      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        this.abortPending = null
        fn()
      }
      this.abortPending = () => finish(() => reject(new Error('Push-to-talk was cancelled.')))
      ws.onopen = () => {
        if (this.closed) return
        ws.send(JSON.stringify({ type: 'start' }))
      }
      ws.onmessage = (event) => {
        let msg: { type?: string; message?: string } = {}
        try { msg = JSON.parse(String(event.data)) } catch { return }
        if (msg.type === 'ready') {
          finish(resolve)
        } else if (msg.type === 'error') {
          const text = msg.message || 'Push-to-talk failed.'
          if (!settled) {
            finish(() => reject(new Error(text)))
            return
          }
          this.fail(text)
        }
      }
      ws.onerror = () => {
        finish(() => reject(new Error('The push-to-talk connection failed.')))
      }
      ws.onclose = () => {
        if (!settled) {
          finish(() => reject(new Error('The push-to-talk connection closed.')))
          return
        }
        this.fail('Push-to-talk stopped because the connection closed.')
      }
    })
  }

  private fail(text: string): void {
    if (this.closed) return
    this.closed = true
    this.cleanup()
    if (this.started) {
      this.stopping = true
      this.events.onError?.(text)
      this.events.onEnded?.()
    } else {
      this.failure = text
    }
  }

  private async startAudio(): Promise<void> {
    const Ctor = window.AudioContext
      || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) throw new Error('This browser cannot record audio for push-to-talk.')
    const ctx = new Ctor()
    this.ctx = ctx
    if (ctx.state === 'suspended') await ctx.resume()
    if (!this.stream) throw new Error('The microphone is not available.')
    const source = ctx.createMediaStreamSource(this.stream)
    this.source = source
    const processor = ctx.createScriptProcessor(4096, 1, 1)
    this.processor = processor
    const gain = ctx.createGain()
    gain.gain.value = 0
    this.silentGain = gain
    processor.onaudioprocess = (event: AudioProcessingEvent) => {
      if (this.closed) return
      this.processSamples(event.inputBuffer.getChannelData(0), ctx.sampleRate)
    }
    source.connect(processor)
    processor.connect(gain)
    gain.connect(ctx.destination)
  }

  private processSamples(input: Float32Array, inputRate: number): void {
    if (!input.length) return
    const merged = new Float32Array(this.inputBuffer.length + input.length)
    merged.set(this.inputBuffer)
    merged.set(input, this.inputBuffer.length)
    this.inputBuffer = merged
    const step = inputRate / TARGET_RATE
    while (this.readPos + 1 < this.inputBuffer.length) {
      const i = Math.floor(this.readPos)
      const frac = this.readPos - i
      const sample = this.inputBuffer[i] * (1 - frac) + this.inputBuffer[i + 1] * frac
      this.pending.push(sample)
      this.readPos += step
    }
    const consumed = Math.floor(this.readPos)
    if (consumed > 1) {
      this.inputBuffer = this.inputBuffer.slice(consumed - 1)
      this.readPos -= consumed - 1
    }
    while (this.pending.length >= CHUNK_SAMPLES) {
      const chunk = this.pending.splice(0, CHUNK_SAMPLES)
      this.sendChunk(chunk)
    }
  }

  private sendChunk(samples: number[]): void {
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    if (ws.bufferedAmount > 64000) return // drop a chunk instead of adding latency
    const pcm = new Int16Array(samples.length)
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]))
      pcm[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff)
    }
    try { ws.send(pcm.buffer) } catch { /* socket closed */ }
  }

  private cleanup(): void {
    const abort = this.abortPending
    this.abortPending = null
    abort?.()
    try { this.processor?.disconnect() } catch { /* ignore */ }
    try { this.source?.disconnect() } catch { /* ignore */ }
    try { this.silentGain?.disconnect() } catch { /* ignore */ }
    this.processor = null
    this.source = null
    this.silentGain = null
    if (this.ctx) {
      void this.ctx.close().catch(() => {})
      this.ctx = null
    }
    this.stream?.getTracks().forEach(track => track.stop())
    this.stream = null
    if (this.ws) {
      this.ws.onopen = null
      this.ws.onmessage = null
      this.ws.onerror = null
      this.ws.onclose = null
      try { this.ws.close() } catch { /* ignore */ }
      this.ws = null
    }
    this.inputBuffer = new Float32Array(0)
    this.pending = []
  }
}
