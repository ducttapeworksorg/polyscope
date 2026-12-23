import { messagePreviewLength } from '@shared/core-api'

/** The start of a payload on one line, without control characters, cut short to fit a preview. */
export function previewOf(payload: Uint8Array) {
  // A character cut off at the end of what was read is left out.
  const line = new TextDecoder().decode(payload, { stream: true }).replace(/[\s\p{Cc}]+/gu, ' ').trim()
  const characters = Array.from(line)
  return characters.length > messagePreviewLength ? `${characters.slice(0, messagePreviewLength - 1).join('')}…` : line
}

/** The most bytes of a binary payload a preview has. */
const hexPreviewBytes = 32

/** The start of a binary payload, as hex. */
export function hexPreviewOf(payload: Uint8Array) {
  const hex = Array.from(payload.subarray(0, hexPreviewBytes), (byte) => byte.toString(16).padStart(2, '0')).join(' ')
  return payload.length > hexPreviewBytes ? `${hex} …` : hex
}
