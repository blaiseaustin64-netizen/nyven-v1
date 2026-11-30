/**
 * Voice Chat UI interaction sounds.
 * These are UI sounds only — not TTS and not conversation audio.
 */

// vite.config.ts sets base: '/nyven-v1/', so files in public/ are served under
// that base. A hardcoded '/sounds/...' 404s, and the failure was swallowed silently.
const BASE = import.meta.env.BASE_URL
const START_SRC = `${BASE}sounds/voice-start.mp3`
const CANCEL_SRC = `${BASE}sounds/voice-cancel.mp3`

let startAudio: HTMLAudioElement | null = null
let cancelAudio: HTMLAudioElement | null = null

function getStartAudio(): HTMLAudioElement {
  if (!startAudio) {
    startAudio = new Audio(START_SRC)
    startAudio.preload = 'auto'
    startAudio.volume = 0.85
  }

  return startAudio
}

function getCancelAudio(): HTMLAudioElement {
  if (!cancelAudio) {
    cancelAudio = new Audio(CANCEL_SRC)
    cancelAudio.preload = 'auto'
    cancelAudio.volume = 0.85
  }

  return cancelAudio
}

let uiSoundsPrimed = false

export function unlockVoiceUiSounds(): void {
  // IMPORTANT: only prime once. This runs again from beginListening() right after
  // openSession() starts the start sound; calling load() then aborts that playback
  // (play() rejects with AbortError), which is why only the cancel sound was heard.
  if (uiSoundsPrimed) return
  uiSoundsPrimed = true
  try {
    getStartAudio().load()
    getCancelAudio().load()
  } catch {
    // Best effort only.
  }
}

export async function playVoiceStartSound(): Promise<void> {
  if (import.meta.env.DEV) console.trace('[voice-ui-sound] start requested')
  try {
    const audio = getStartAudio()

    audio.pause()
    audio.currentTime = 0

    await audio.play()
  } catch (err) {
    // Non-fatal, but log it so a bad path / blocked playback is visible.
    console.warn('[voice-ui-sound] start failed:', START_SRC, err)
  }
}

export async function playVoiceCancelSound(): Promise<void> {
  if (import.meta.env.DEV) console.trace('[voice-ui-sound] cancel requested')
  try {
    const audio = getCancelAudio()

    audio.pause()
    audio.currentTime = 0

    await audio.play()
  } catch (err) {
    console.warn('[voice-ui-sound] cancel failed:', CANCEL_SRC, err)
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
    // Best effort only.
  }
}

export function voiceUiSoundsUnlocked(): boolean {
  return startAudio !== null && cancelAudio !== null
}
