/**
 * Microphone capture via MediaRecorder + adaptive end-of-speech (VAD).
 * Audio is temporary — discarded after STT upload (not persisted).
 */

import { VOICE_LIMITS_CLIENT } from './limits'

export type RecorderError =
  | 'unsupported'
  | 'permission_denied'
  | 'no_device'
  | 'failed'

export type RecorderHandlers = {
  onStart?: () => void
  onStop?: (blob: Blob) => void
  onError?: (code: RecorderError, message: string) => void
  onLevel?: (level: number) => void
}

/** Adaptive VAD parameters (ms) */
const SPEECH_ON_MS = 250
const SILENCE_END_MS = 900
const MIN_UTTERANCE_MS = 350
const PRE_ROLL_MS = 280
const MAX_RECORDING_MS = 60_000
const NOISE_FLOOR_WINDOW = 24

export class MicRecorder {
  private stream: MediaStream | null = null
  private recorder: MediaRecorder | null = null
  private chunks: BlobPart[] = []
  private maxTimer: ReturnType<typeof setTimeout> | null = null
  private analyser: AnalyserNode | null = null
  private audioCtx: AudioContext | null = null
  private raf = 0
  private handlers: RecorderHandlers = {}
  private vadEnabled = true
  private speechStartedAt = 0
  private lastSpeechAt = 0
  private noiseFloor = 0.02
  private noiseSamples: number[] = []
  private speaking = false
  private startedAt = 0

  static isSupported(): boolean {
    return (
      typeof window !== 'undefined' &&
      !!navigator.mediaDevices?.getUserMedia &&
      typeof MediaRecorder !== 'undefined'
    )
  }

  setHandlers(h: RecorderHandlers) {
    this.handlers = h
  }

  /** Enable/disable automatic end-of-speech (still can stop() manually). */
  setVadEnabled(on: boolean) {
    this.vadEnabled = on
  }

  async start(): Promise<void> {
    if (!MicRecorder.isSupported()) {
      this.handlers.onError?.('unsupported', 'Voice input is not supported in this browser.')
      throw new Error('unsupported')
    }

    this.resetVad()

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      })
    } catch (err: unknown) {
      const name = (err as { name?: string })?.name || ''
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        this.handlers.onError?.(
          'permission_denied',
          'Microphone permission was denied. Enable it in browser settings to use voice.'
        )
      } else if (name === 'NotFoundError') {
        this.handlers.onError?.('no_device', 'No microphone was found.')
      } else {
        this.handlers.onError?.('failed', 'Could not access the microphone.')
      }
      throw err
    }

    const mime = pickMime()
    try {
      this.recorder = mime
        ? new MediaRecorder(this.stream, {
            mimeType: mime,
            audioBitsPerSecond: 24_000,
          })
        : new MediaRecorder(this.stream, { audioBitsPerSecond: 24_000 })
    } catch {
      try {
        this.recorder = mime
          ? new MediaRecorder(this.stream, { mimeType: mime })
          : new MediaRecorder(this.stream)
      } catch {
        this.recorder = new MediaRecorder(this.stream)
      }
    }

    this.chunks = []
    this.recorder.ondataavailable = (e) => {
      if (e.data.size > 0) this.chunks.push(e.data)
    }
    this.recorder.onstop = () => {
      const type = this.recorder?.mimeType || mime || 'audio/webm'
      const blob = new Blob(this.chunks, { type })
      this.teardownStream()
      this.handlers.onStop?.(blob)
    }

    this.setupLevelMeter(this.stream)
    // Small timeslice for responsive chunks + pre-roll retention
    this.recorder.start(100)
    this.startedAt = performance.now()
    this.handlers.onStart?.()

    this.maxTimer = setTimeout(() => {
      void this.stop()
    }, Math.min(MAX_RECORDING_MS, VOICE_LIMITS_CLIENT.MAX_RECORDING_MS))
  }

  async stop(): Promise<void> {
    if (this.maxTimer) {
      clearTimeout(this.maxTimer)
      this.maxTimer = null
    }
    this.stopLevelMeter()
    if (this.recorder && this.recorder.state !== 'inactive') {
      this.recorder.stop()
    } else {
      this.teardownStream()
    }
  }

  cancel(): void {
    if (this.maxTimer) {
      clearTimeout(this.maxTimer)
      this.maxTimer = null
    }
    this.stopLevelMeter()
    this.chunks = []
    if (this.recorder && this.recorder.state !== 'inactive') {
      this.recorder.onstop = null
      try {
        this.recorder.stop()
      } catch {
        /* ignore */
      }
    }
    this.teardownStream()
  }

  private resetVad() {
    this.speechStartedAt = 0
    this.lastSpeechAt = 0
    this.noiseFloor = 0.02
    this.noiseSamples = []
    this.speaking = false
    this.startedAt = 0
  }

  private teardownStream() {
    this.stream?.getTracks().forEach((t) => t.stop())
    this.stream = null
    this.recorder = null
  }

  private setupLevelMeter(stream: MediaStream) {
    try {
      this.audioCtx = new AudioContext()
      const source = this.audioCtx.createMediaStreamSource(stream)
      this.analyser = this.audioCtx.createAnalyser()
      this.analyser.fftSize = 512
      this.analyser.smoothingTimeConstant = 0.35
      source.connect(this.analyser)
      const data = new Uint8Array(this.analyser.fftSize)
      const tick = () => {
        if (!this.analyser) return
        this.analyser.getByteTimeDomainData(data)
        let sum = 0
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128
          sum += v * v
        }
        const rms = Math.sqrt(sum / data.length)
        this.handlers.onLevel?.(Math.min(1, rms * 3.2))
        this.processVad(rms)
        this.raf = requestAnimationFrame(tick)
      }
      this.raf = requestAnimationFrame(tick)
    } catch {
      /* level optional */
    }
  }

  private processVad(rms: number) {
    if (!this.vadEnabled || !this.recorder || this.recorder.state !== 'recording') return

    const now = performance.now()

    // Adapt noise floor while not speaking
    if (!this.speaking) {
      this.noiseSamples.push(rms)
      if (this.noiseSamples.length > NOISE_FLOOR_WINDOW) this.noiseSamples.shift()
      const sorted = [...this.noiseSamples].sort((a, b) => a - b)
      const mid = sorted[Math.floor(sorted.length / 2)] ?? rms
      this.noiseFloor = this.noiseFloor * 0.9 + mid * 0.1
    }

    const threshold = Math.max(0.018, this.noiseFloor * 2.8 + 0.012)
    const isSpeech = rms > threshold

    if (isSpeech) {
      this.lastSpeechAt = now
      if (!this.speaking) {
        if (!this.speechStartedAt) this.speechStartedAt = now
        // Require sustained speech ~250ms
        if (now - this.speechStartedAt >= SPEECH_ON_MS) {
          this.speaking = true
        }
      }
    } else if (!this.speaking) {
      // Reset short blips
      if (this.speechStartedAt && now - this.speechStartedAt > SPEECH_ON_MS * 2) {
        this.speechStartedAt = 0
      }
    }

    if (this.speaking && now - this.lastSpeechAt >= SILENCE_END_MS) {
      const uttered = now - (this.speechStartedAt || now)
      // Ignore extremely short noises; keep a little pre-roll context in chunks
      if (uttered >= MIN_UTTERANCE_MS || now - this.startedAt > PRE_ROLL_MS + MIN_UTTERANCE_MS) {
        void this.stop()
      } else {
        this.speaking = false
        this.speechStartedAt = 0
      }
    }
  }

  private stopLevelMeter() {
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
    this.analyser = null
    void this.audioCtx?.close()
    this.audioCtx = null
  }
}

function pickMime(): string | undefined {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ]
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported?.(c)) return c
  }
  return undefined
}
