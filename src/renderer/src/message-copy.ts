import type { MessageCopy, OpenedMessage } from '@shared/core-api'
import { unnamable } from './log-copy'

/** The most of a Message's ID a copy's name has: an application may set one longer than a file's name can be. */
const longestName = 100

const extensions: Record<string, string> = { json: 'json', xml: 'xml' }

/**
 * What "Save a copy…" of a Message saves: the name it suggests, the Message's ID, or topic if it was caught without one, with what its payload is, say
 * `order-1.json`, and its payload's bytes, never as pretty-printed, with its properties if asked; null for one whose
 * payload can't be read.
 */
export function messageCopyOf({ name: id, payload, properties }: OpenedMessage, withProperties: boolean): { name: string; copy: MessageCopy } | null {
  if (payload.state === 'unreadable') return null
  const extension = payload.state === 'hex' ? 'bin' : (extensions[payload.language] ?? 'txt')
  const name = id.replace(unnamable, '_').slice(0, longestName) || 'message'
  return { name: `${name}.${extension}`, copy: { bytes: payload.bytes, ...(withProperties && { properties }) } }
}
