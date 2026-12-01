/**
 * Voice session controller — hands-free listen (STT) + streamed speak (TTS).
 * Phases reflect real recorder / network / playback state only.
 */

import { MicRecorder } from './recorder'
import { SpeechPlayback, fetchSTT, fetchTTS } from './playback'
import { getVoicePreferences } from './preferences'
import { chunkTextForTts, cleanTextForTts } from './ttsText'
import {
  playVoiceCancelSound,
  playVoiceStartSound,
  unlockVoiceUiSounds,
} from './uiSounds'

export type VoicePhase =
  | 'idle'
  | 'requesting_permission'
  | 'listening'
  | 'transcribing'
  | 'speaking'
  | 'error'
  | 'paused'

export type VoiceHandlers = {
  onPhase?: (phase: VoicePhase, detail?: string) => void
  onTranscript?: (text: string) => void
  onError?: (message: string) => void
  onListenLevel?: (level: number) => void
  onSpeakEnergy?: (level: number) => void
  /** Timing instrumentation (ms) for diagnostics */
  onTiming?: (info: {
    sttMs?: number
    ttfbAudioMs?: number
    userStopToAudioMs?: number
  }) => void
}

export class VoiceController {
  private recorder = new MicRecorder()
  private playback = new SpeechPlayback()
  private handlers: VoiceHandlers = {}
  private phase: VoicePhase = 'idle'
  private sttAbort: AbortController | null = null
  private ttsAbort: AbortController | null = null
  private listenMode = false
  private sttInFlight = false
  private lastTranscriptAt = 0
  /** When true, after speaking ends → auto resume listening */
  private continuous = false
  private paused = false
  private closed = false
  private speakQueueGen = 0
  private userStoppedSpeakingAt = 0
  private sessionActive = false
  // Set only by openSession, cleared only by cancelSession. stopAll() (mute, etc.) must not clear it.
  private voiceChatOpened = false

  constructor() {
    this.recorder.setHandlers({
      onStart: () => {
        if (!this.closed && !this.paused) this.setPhase('listening')
      },
      onStop: (blob) => {
        this.userStoppedSpeakingAt = performance.now()
        void this.afterRecord(blob)
      },
      onError: (_code, message) => {
        this.listenMode = false
        this.handlers.onError?.(message)
        this.setPhase('error')
        // Recover to paused/idle so user can resume
        if (this.continuous && !this.closed && !this.paused) {
          window.setTimeout(() => {
            if (!this.closed && !this.paused) void this.beginListening()
          }, 600)
        } else {
          this.setPhase(this.paused ? 'paused' : 'idle')
        }
      },
      onLevel: (level) => this.handlers.onListenLevel?.(level),
    })
    this.playback.setHandlers({
      onStart: () => this.setPhase('speaking'),
      onEnd: () => {
        if (this.phase === 'speaking') {
          if (this.continuous && !this.closed && !this.paused) {
            void this.beginListening()
          } else {
            this.setPhase(this.paused ? 'paused' : 'idle')
          }
        }
      },
      onError: (message) => {
        this.handlers.onError?.(message)
        if (this.phase === 'speaking') {
          if (this.continuous && !this.closed && !this.paused) {
            void this.beginListening()
          } else {
            this.setPhase(this.paused ? 'paused' : 'idle')
          }
        }
      },
      onEnergy: (level) => this.handlers.onSpeakEnergy?.(level),
    })
  }

  setHandlers(h: VoiceHandlers) {
    this.handlers = h
  }

  getPhase(): VoicePhase {
    return this.phase
  }

  private setPhase(phase: VoicePhase, detail?: string) {
    this.phase = phase
    this.handlers.onPhase?.(phase, detail)
  }

  prepareAudio(): void {
    unlockVoiceUiSounds()
    void this.playback.unlock()
  }

  /**
   * Open a continuous hands-free voice session:
   * start sound → mic permission → listening (VAD).
   */
  async openSession(): Promise<void> {
    this.closed = false
    this.paused = false
    this.continuous = true
    this.sessionActive = true
    this.voiceChatOpened = true
    this.prepareAudio()
    // Play start sound without blocking mic init
    void playVoiceStartSound()
    await this.beginListening()
  }

  /** Pause listening (does not close session). */
  async pauseListening(): Promise<void> {
    if (this.closed) return
    this.paused = true
    this.listenMode = false
    this.recorder.cancel()
    this.sttAbort?.abort()
    this.sttAbort = null
    this.setPhase('paused')
  }

  /** Resume listening after pause. */
  async resumeListening(): Promise<void> {
    if (this.closed) return
    this.paused = false
    this.continuous = true
    await this.beginListening()
  }

  async togglePause(): Promise<void> {
    if (this.paused || this.phase === 'paused') {
      await this.resumeListening()
    } else if (this.phase === 'listening' || this.phase === 'requesting_permission') {
      await this.pauseListening()
    }
  }

  /**
   * Cancel entire voice session: stop mic/TTS, play cancel sound, close.
   */
  async cancelSession(): Promise<void> {
    // Only a real voice-chat session gets the close sound (never dictation / stray closes).
    const hadSession = this.voiceChatOpened
    this.voiceChatOpened = false
    this.closed = true
    this.continuous = false
    this.sessionActive = false
    this.paused = false
    this.listenMode = false
    this.speakQueueGen++
    this.sttAbort?.abort()
    this.sttAbort = null
    this.ttsAbort?.abort()
    this.ttsAbort = null
    this.recorder.cancel()
    this.playback.stop()
    if (hadSession) await playVoiceCancelSound()
    this.setPhase('idle')
  }

  async beginListening(): Promise<void> {
    if (this.closed || this.paused) return
    if (this.phase === 'listening' || this.phase === 'requesting_permission') return
    if (this.phase === 'transcribing' || this.phase === 'speaking') return
    if (this.sttInFlight) return

    if (!MicRecorder.isSupported()) {
      this.handlers.onError?.('Voice input is not supported in this browser.')
      this.setPhase('error')
      return
    }

    this.prepareAudio()
    this.listenMode = true
    this.setPhase('requesting_permission')
    try {
      this.recorder.setVadEnabled(true)
      await this.recorder.start()
    } catch {
      this.listenMode = false
      this.setPhase(this.paused ? 'paused' : 'idle')
    }
  }

  /** Legacy toggle for composer mic (non continuous). */
  async toggleListen(): Promise<void> {
    if (this.phase === 'listening') {
      await this.recorder.stop()
      return
    }
    if (this.phase === 'speaking') {
      this.stopSpeaking()
      return
    }
    if (this.phase === 'paused') {
      await this.resumeListening()
      return
    }
    if (this.phase !== 'idle' && this.phase !== 'error') return
    this.continuous = false
    await this.beginListening()
  }

  private async afterRecord(blob: Blob) {
    if (!this.listenMode || this.closed) return
    this.listenMode = false
    if (!blob.size) {
      if (this.continuous && !this.paused && !this.closed) {
        void this.beginListening()
      } else {
        this.setPhase(this.paused ? 'paused' : 'idle')
      }
      return
    }
    if (this.sttInFlight) {
      console.warn('[nyven-stt] ignored overlapping STT request')
      return
    }
    this.sttInFlight = true
    this.setPhase('transcribing')
    this.sttAbort = new AbortController()
    const t0 = performance.now()
    try {
      const text = await this.transcribeWithRetry(blob, this.sttAbort.signal)
      const sttMs = Math.round(performance.now() - t0)
      this.handlers.onTiming?.({ sttMs })
      if (import.meta.env.DEV) {
        console.info('[nyven-voice-timing]', { sttMs })
      }
      if (!text) {
        this.handlers.onError?.('Could not understand the audio. Please try again.')
        if (this.continuous && !this.closed && !this.paused) {
          void this.beginListening()
        } else {
          this.setPhase('idle')
        }
        return
      }
      const now = Date.now()
      if (now - this.lastTranscriptAt < 400) {
        console.warn('[nyven-stt] suppressed duplicate transcript within 400ms')
        if (this.continuous && !this.closed && !this.paused) void this.beginListening()
        else this.setPhase('idle')
        return
      }
      this.lastTranscriptAt = now
      this.handlers.onTranscript?.(text)
      // Stay in transcribing until Chat starts speaking / returns to listen
      this.setPhase('transcribing')
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === 'AbortError') {
        this.setPhase(this.paused ? 'paused' : 'idle')
        return
      }
      this.handlers.onError?.(
        err instanceof Error ? err.message : 'Speech recognition failed.'
      )
      if (this.continuous && !this.closed && !this.paused) {
        void this.beginListening()
      } else {
        this.setPhase('idle')
      }
    } finally {
      this.sttInFlight = false
      this.sttAbort = null
    }
  }

  private async transcribeWithRetry(blob: Blob, signal: AbortSignal): Promise<string> {
    try {
      return await fetchSTT(blob, signal)
    } catch (e1) {
      if ((e1 as { name?: string })?.name === 'AbortError') throw e1
      // One automatic retry
      try {
        return await fetchSTT(blob, signal)
      } catch (e2) {
        throw e2
      }
    }
  }

  /**
   * Speak full text (legacy / read-aloud path).
   * @param opts.force — voice conversation: ignore typed-chat autoSpeak prefs
   */
  async speak(text: string, opts?: { force?: boolean }): Promise<void> {
    const prefs = getVoicePreferences()
    if (!opts?.force) {
      if (!prefs.enabled || !prefs.autoSpeak) return
    }
    const cleaned = cleanTextForTts(text)
    if (!cleaned.trim()) return
    await this.speakChunks([cleaned], opts)
  }

  /**
   * Streamed/chunked TTS — play first chunk ASAP, prefetch next.
   * Ordered, gapless as far as browser allows.
   */
  async speakChunks(chunks: string[], opts?: { force?: boolean }): Promise<void> {
    const prefs = getVoicePreferences()
    if (!opts?.force) {
      if (!prefs.enabled || !prefs.autoSpeak) return
    }
    const parts = chunks.map((c) => cleanTextForTts(c)).filter((c) => c.trim())
    if (!parts.length) return

    this.stopSpeaking()
    this.ttsAbort = new AbortController()
    const gen = ++this.speakQueueGen
    const signal = this.ttsAbort.signal
    const voiceId = prefs.voiceId

    this.setPhase('speaking')

    let firstAudioAt: number | null = null
    const tStart = performance.now()

    try {
      let nextBlob: Promise<Blob | null> | null = null

      for (let i = 0; i < parts.length; i++) {
        if (gen !== this.speakQueueGen || signal.aborted || this.closed) return

        const blobPromise =
          nextBlob ||
          fetchTTS(parts[i], voiceId, signal).catch(() => null)
        nextBlob = null

        // Prefetch next while we wait/play
        if (i + 1 < parts.length) {
          nextBlob = fetchTTS(parts[i + 1], voiceId, signal).catch(() => null)
        }

        let blob = await blobPromise

        // Fallback: browser speechSynthesis if TTS fails or too slow on first chunk
        if (!blob && i === 0) {
          const ok = await this.speakBrowserFallback(parts.join(' '), 4000)
          if (ok) {
            firstAudioAt = performance.now()
            break
          }
          throw new Error('Could not generate speech. The text response is still available.')
        }
        if (!blob) continue

        if (firstAudioAt == null) {
          firstAudioAt = performance.now()
          const ttfbAudioMs = Math.round(firstAudioAt - tStart)
          const userStopToAudioMs =
            this.userStoppedSpeakingAt > 0
              ? Math.round(firstAudioAt - this.userStoppedSpeakingAt)
              : undefined
          this.handlers.onTiming?.({ ttfbAudioMs, userStopToAudioMs })
          if (import.meta.env.DEV) {
            console.info('[nyven-voice-timing]', { ttfbAudioMs, userStopToAudioMs })
          }
        }

        // Watchdog: if play hangs, fallback for first chunk only
        const playPromise = this.playback.play(blob)
        if (i === 0) {
          const raced = await Promise.race([
            playPromise.then(() => 'done' as const),
            new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 12_000)),
          ])
          if (raced === 'timeout') {
            this.playback.stop()
            await this.speakBrowserFallback(parts.slice(i).join(' '), 0)
            break
          }
        } else {
          await playPromise
        }
      }
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === 'AbortError') {
        this.setPhase(this.paused ? 'paused' : 'idle')
        throw err
      }
      // Last resort fallback
      const ok = await this.speakBrowserFallback(parts.join(' '), 0)
      if (!ok) {
        const message =
          err instanceof Error
            ? err.message
            : 'Could not play speech. The text response is still available.'
        this.handlers.onError?.(message)
        this.setPhase(this.paused ? 'paused' : 'idle')
        throw err instanceof Error ? err : new Error(message)
      }
    } finally {
      this.ttsAbort = null
      if (gen === this.speakQueueGen) {
        if (this.continuous && !this.closed && !this.paused) {
          void this.beginListening()
        } else if (!this.closed) {
          this.setPhase(this.paused ? 'paused' : 'idle')
        }
      }
    }
  }

  /**
   * Convenience: chunk a full reply then speak with streaming prefetch.
   */
  async speakStreamed(text: string, opts?: { force?: boolean }): Promise<void> {
    const chunks = chunkTextForTts(text, 3)
    await this.speakChunks(chunks, opts)
  }

  private async speakBrowserFallback(text: string, waitMs: number): Promise<boolean> {
    if (typeof window === 'undefined' || !window.speechSynthesis) return false
    const cleaned = cleanTextForTts(text)
    if (!cleaned) return false

    return new Promise((resolve) => {
      try {
        window.speechSynthesis.cancel()
        const u = new SpeechSynthesisUtterance(cleaned)
        u.rate = 1
        let started = false
        const timer =
          waitMs > 0
            ? window.setTimeout(() => {
                if (!started) {
                  try {
                    window.speechSynthesis.cancel()
                  } catch {
                    /* */
                  }
                  resolve(false)
                }
              }, waitMs)
            : 0

        u.onstart = () => {
          started = true
          if (timer) window.clearTimeout(timer)
          this.setPhase('speaking')
        }
        u.onend = () => {
          if (timer) window.clearTimeout(timer)
          resolve(true)
        }
        u.onerror = () => {
          if (timer) window.clearTimeout(timer)
          resolve(false)
        }
        window.speechSynthesis.speak(u)
        // If waitMs is 0, resolve true when ended only
      } catch {
        resolve(false)
      }
    })
  }

  stopSpeaking(): void {
    this.speakQueueGen++
    this.ttsAbort?.abort()
    this.ttsAbort = null
    try {
      window.speechSynthesis?.cancel()
    } catch {
      /* */
    }
    this.playback.stop()
    if (this.phase === 'speaking') this.setPhase(this.paused ? 'paused' : 'idle')
  }

  stopAll(): void {
    this.closed = true
    this.continuous = false
    this.sessionActive = false
    this.paused = false
    this.listenMode = false
    this.speakQueueGen++
    this.sttAbort?.abort()
    this.sttAbort = null
    this.recorder.cancel()
    this.stopSpeaking()
    this.setPhase('idle')
  }

  isSessionActive(): boolean {
    return this.sessionActive && !this.closed
  }
        }
        
