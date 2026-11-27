/**
 * Prepare assistant text for TTS — never read code/markdown/urls aloud.
 * Full original text remains in the chat UI.
 */

export function cleanTextForTts(raw: string): string {
  if (!raw) return ''
  let text = raw

  // Code fences → short spoken substitute
  let hadCode = false
  text = text.replace(/```[\s\S]*?```/g, () => {
    hadCode = true
    return ' '
  })
  text = text.replace(/`[^`\n]+`/g, ' ')

  // Markdown tables
  text = text.replace(/^\s*\|.*\|.*$/gm, ' ')
  text = text.replace(/^\s*:?-+:?\s*(\|\s*:?-+:?\s*)+$/gm, ' ')

  // Headings / emphasis / lists
  text = text.replace(/^#{1,6}\s+/gm, '')
  text = text.replace(/(\*\*|__)(.*?)\1/g, '$2')
  text = text.replace(/(\*|_)(.*?)\1/g, '$2')
  text = text.replace(/^\s*[-*+]\s+/gm, '')
  text = text.replace(/^\s*\d+\.\s+/gm, '')
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')

  // URLs
  text = text.replace(/https?:\/\/\S+/gi, ' ')
  text = text.replace(/www\.\S+/gi, ' ')

  // Emojis (broad)
  text = text.replace(/\p{Extended_Pictographic}/gu, '')

  text = text.replace(/\s+/g, ' ').trim()

  if (hadCode) {
    const note = 'I put the code in the chat.'
    text = text ? `${text} ${note}` : note
  }

  return text
}

/**
 * Split cleaned text into ordered TTS chunks.
 * First chunk: prefer first complete sentence, ~40–160 chars.
 * Cap total chunks at 3 for free-tier rate limits.
 */
export function chunkTextForTts(raw: string, maxChunks = 3): string[] {
  const text = cleanTextForTts(raw)
  if (!text) return []

  const chunks: string[] = []
  let rest = text

  // First chunk: first sentence if reasonable length
  const firstMatch = rest.match(/^(.{40,160}?[.!?])(?:\s|$)/)
  if (firstMatch) {
    chunks.push(firstMatch[1].trim())
    rest = rest.slice(firstMatch[0].length).trim()
  } else if (rest.length <= 160) {
    return [rest]
  } else {
    // Hard split near 120
    const cut = rest.lastIndexOf(' ', 120)
    const n = cut > 40 ? cut : 120
    chunks.push(rest.slice(0, n).trim())
    rest = rest.slice(n).trim()
  }

  while (rest && chunks.length < maxChunks) {
    if (chunks.length === maxChunks - 1) {
      chunks.push(rest.trim())
      break
    }
    const m = rest.match(/^(.{60,280}?[.!?])(?:\s|$)/)
    if (m) {
      chunks.push(m[1].trim())
      rest = rest.slice(m[0].length).trim()
    } else {
      chunks.push(rest.trim())
      break
    }
  }

  return chunks.filter(Boolean)
}
