/**
 * Voice Chat UI interaction sounds (not TTS, not conversation audio).
 * Files live in public/sounds/ — short, non-blocking cues.
 */

const START_SRC = '/sounds/voice-start.mp3'
const CANCEL_SRC = '/sounds/voice-cancel.mp3'

let startAudio: HTMLAudioElement | null = null
let cancelAudio: HTMLAudioElement | null = null
let unlocked = false

function ensure(el: HTMLAudioElement | null, src: string): HTMLAudioElement {
  if (el) return el
  const a = new Audio(src)
  a.preload = 'auto'
  a.volume = 0.85
  return a
}

/** Call from a user gesture (opening Voice Chat) so autoplay is allowed. */
export function unlockVoiceUiSounds(): void {
  try {
    startAudio = ensure(startAudio, START_SRC)
    cancelAudio = ensure(cancelAudio, CANCEL_SRC)
    // Silent unlock by loading metadata
    void startAudio.load()
    void cancelAudio.load()
    unlocked = true
  } catch {
    /* best-effort */
  }
}

export async function playVoiceStartSound(): Promise<void> {
  try {
    startAudio = ensure(startAudio, START_SRC)
    startAudio.currentTime = 0
    await startAudio.play()
  } catch {
    /* autoplay blocked — non-fatal */
  }
}

export async function playVoiceCancelSound(): Promise<void> {
  try {
    cancelAudio = ensure(cancelAudio, CANCEL_SRC)
    cancelAudio.currentTime = 0
    await cancelAudio.play()
  } catch {
    /* non-fatal */
  }
}

export function stopVoiceUiSounds(): void {
  try {
    if (startAudio) {
      startAudio.pause()
      startAudio.currentTime = 0
    }
    if (cancelAudio) {
      cancelAudio.pause()
      cancelAudio.currentTime = 0
    }
  } catch {
    /* */
  }
}

export function voiceUiSoundsUnlocked(): boolean {
  return unlocked
}
