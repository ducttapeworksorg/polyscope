// The Messages a Followed Topic Subscription caught, kept to open: the broker keeps none of them, so what's let go of here
// is gone (ADR 0011).

import { randomUUID } from 'node:crypto'
import type { CaughtMessageSummary, FollowUpdate } from '@shared/core-api'
import type { Follow } from './log-follow'
import type { CaughtMessage } from './message-source'
import { payloadSummary } from './payload-preview'

/** How long Messages caught are gathered before they're told of, in milliseconds, so that a busy topic isn't told of one at a time. */
const gatheredFor = 50

/** The most bytes of payloads a list keeps, however few Messages they are: the oldest go first. */
const maxKeptBytes = 256 * 1024 * 1024

/** A Message kept, with when it was caught, in milliseconds since the epoch. */
export interface KeptMessage extends CaughtMessage {
  /** Its place in the order they came, from 1. */
  number: number
  caughtAt: number
}

function summaryOf(id: string, { number, topic, properties, bytes, contentType, caughtAt }: KeptMessage): CaughtMessageSummary {
  const { applicationMessageId, correlationId, format, time } = properties
  return {
    id,
    number,
    topic,
    caughtAt,
    ...(applicationMessageId !== undefined && { applicationMessageId }),
    ...(correlationId !== undefined && { correlationId }),
    ...(format !== undefined && { format }),
    ...(time !== undefined && { time }),
    details: payloadSummary(bytes, contentType)
  }
}

/** A list of the latest Messages a Topic Subscription caught, over one Follow after another. */
export function createTopicList() {
  // Oldest first, as a Map keeps them: those told of, then those waiting to be.
  const kept = new Map<string, KeptMessage>()
  let keptBytes = 0
  let caughtCount = 0
  let shown: string[] = []

  const letGo = (id: string) => {
    keptBytes -= kept.get(id)?.bytes.length ?? 0
    kept.delete(id)
  }

  return {
    startedAt: Date.now(),

    /** A Message in the list, unless it's been let go of. */
    get: (id: string) => kept.get(id),

    /**
     * Starts a Follow adding to the list, which `emit`s the Messages `receive` is given, a few at a time. Paused, it holds
     * back the last `cap` of them, and keeps those already told of, which are still shown. Stopped, it first tells of
     * those it has. Over maxKeptBytes, those held back go before those shown, which the UI can't be told of while paused.
     */
    follow(cap: number, emit: (update: FollowUpdate) => void): Follow & { receive(message: CaughtMessage): void } {
      let waiting: CaughtMessageSummary[] = []
      let timer: NodeJS.Timeout | undefined
      let paused = false
      let stopped = false

      const tell = () => {
        clearTimeout(timer)
        timer = undefined
        if (!waiting.length) return
        const messages = waiting.filter(({ id }) => kept.has(id))
        waiting = []
        shown = [...shown, ...messages.map(({ id }) => id)].filter((id) => kept.has(id))
        shown.splice(0, Math.max(shown.length - cap, 0)).forEach(letGo)
        emit({ kind: 'messages', messages, oldestKept: kept.get(shown[0]!)!.number })
      }

      return {
        receive(message) {
          if (stopped) return
          const id = randomUUID()
          const caught = { ...message, number: ++caughtCount, caughtAt: Date.now() }
          kept.set(id, caught)
          keptBytes += caught.bytes.length
          waiting.push(summaryOf(id, caught))
          if (waiting.length > cap) letGo(waiting.shift()!.id)
          while (paused && keptBytes > maxKeptBytes && waiting.length > 1) letGo(waiting.shift()!.id)
          for (const oldest of kept.keys()) {
            if (keptBytes <= maxKeptBytes || oldest === id) break
            letGo(oldest)
          }
          if (!paused) timer ??= setTimeout(tell, gatheredFor)
        },
        pause() {
          if (paused || stopped) return
          tell()
          paused = true
        },
        resume() {
          paused = false
          if (!stopped) tell()
        },
        stop() {
          if (stopped) return
          stopped = true
          tell()
        }
      }
    }
  }
}

export type TopicList = ReturnType<typeof createTopicList>
