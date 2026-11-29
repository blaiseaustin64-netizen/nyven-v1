/**
 * Voice Chat UI interaction sounds.
 * These are UI sounds only — not TTS and not conversation audio.
 */

const START_SRC = '/sounds/voice-start.mp3'
const CANCEL_SRC = '/sounds/voice-cancel.mp3'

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

export function unlockVoiceUiSounds(): void {
  try {
    const start = getStartAudio()
    const cancel = getCancelAudio()

    start.load()
    cancel.load()
  } catch {
    // Best effort only.
  }
}

export async function playVoiceStartSound(): Promise<void> {
  try {
    const audio = getStartAudio()

    audio.pause()
    audio.currentTime = 0

    await audio.play()
  } catch {
    // Non-fatal if the browser blocks playback.
  }
}

export async function playVoiceCancelSound(): Promise<void> {
  try {
    const audio = getCancelAudio()

    audio.pause()
    audio.currentTime = 0

    await audio.play()
  } catch {
    // Non-fatal if the browser blocks playback.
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
