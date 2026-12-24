import { queueNameOf, queuePathOf, queuesPath, topicOf, topicPathOf, topicsPath, type MessageCapabilities, type MessageDetails, type QueueNode } from '@shared/core-api'
import { CoreError } from './core-error'
import type { CaughtMessage, MessageSource } from './message-source'

/** A Message on one of the fake's Queues, with how many times it has been delivered. */
interface FakeMessage {
  id: string
  payload: string | Uint8Array
  contentType?: string
  time: number
  deliveries: number
}

const messagesOf = (...payloads: string[]): FakeMessage[] =>
  payloads.map((payload, i) => ({ id: `id-${payload}`, payload, time: Date.UTC(2026, 11, 1, 9, i), deliveries: 0 }))

const pageSize = 2

/** Whether a topic is one `pattern` covers: `>`, at its end, standing for one or more levels, and `*` for one. */
const covers = (pattern: string, topic: string) => {
  const [levels, published] = [pattern.split('/'), topic.split('/')]
  const open = levels.at(-1) === '>'
  if (open ? published.length < levels.length : published.length !== levels.length) return false
  return levels.every((level, i) => level === published[i] || level === '*' || (open && i === levels.length - 1))
}

export interface FakeMessageSourceOptions {
  capabilities: MessageCapabilities
  /** Whether Peeking tells its Messages' details, rather than leaving them to peekDetails. */
  detailsWithPeek: boolean
  /** Messages waiting on one more Queue, `orders.given`, which is there only with them. */
  given?: Pick<FakeMessage, 'id' | 'payload' | 'contentType'>[]
}

/**
 * An in-memory Message Source: the Queues `orders.in`, with three Messages waiting (`first`, `second` and `third`), the
 * Dead-letter Queue `orders.dead`, and `payments/eu`, empty, listed two at a time, and a system queue that isn't.
 * Told it can Follow, it has the saved Topic Subscriptions `payments/eu` and `orders/>`, `publish` publishes to its topics,
 * and `drop` drops its connection. `stateOf` tells what its broker says of a Queue's Messages.
 */
export function createFakeMessageSource({ capabilities, detailsWithPeek, given }: FakeMessageSourceOptions) {
  let savedTopics = ['payments/eu', 'orders/>']
  /** What the fake's broker holds: its Queues, by name, with the Messages waiting on each. */
  const queues: { name: string; messages: FakeMessage[]; deadLetter?: true }[] = [
    { name: '#SYS/admin', messages: [] },
    { name: 'orders.dead', messages: messagesOf('failed'), deadLetter: true },
    ...(given ? [{ name: 'orders.given', messages: given.map((message, i) => ({ ...message, time: Date.UTC(2026, 11, 1, 10, i), deliveries: 0 })) }] : []),
    { name: 'orders.in', messages: messagesOf('first', 'second', 'third') },
    { name: 'payments/eu', messages: [] }
  ]
  const nodes = queues
    .filter(({ name }) => !name.startsWith('#'))
    .map(({ name, messages, deadLetter }): QueueNode => ({
      kind: 'queue',
      name,
      path: queuePathOf(name),
      ...(capabilities.queueDepth && { depth: messages.length }),
      ...(deadLetter && { deadLetter })
    }))

  const messagesOn = (path: string) => {
    const name = queueNameOf(path)
    if (name === undefined) throw new CoreError('NOT_A_QUEUE', `Not a Queue: ${path}`)
    const queue = queues.find((queue) => queue.name === name)
    if (!queue) throw new CoreError('NOT_FOUND', `No Queue ${name}`)
    return queue.messages
  }

  const detailsOf = ({ payload }: FakeMessage): MessageDetails => ({ state: 'read', size: Buffer.byteLength(payload), preview: Buffer.from(payload).toString() })

  /** The Topic Subscriptions Followed now, and what tells each its connection is over. */
  const follows = new Set<{ pattern: string; receive(message: CaughtMessage): void; end(): void }>()
  const endFollows = () => {
    for (const { end } of [...follows]) end()
  }

  const messageSource: MessageSource = {
    capabilities,
    async listPage(path, cursor) {
      if (!path) {
        const topics = { kind: 'messageGroup', of: 'topics', name: topicsPath, path: topicsPath } as const
        return { nodes: [{ kind: 'messageGroup', of: 'queues', name: queuesPath, path: queuesPath }, ...(capabilities.follow ? [topics] : [])] }
      }
      if (capabilities.follow && path === topicsPath) return { nodes: savedTopics.map((name) => ({ kind: 'topic', name, path: topicPathOf(name) })) }
      if (capabilities.follow && savedTopics.includes(topicOf(path) ?? '')) throw new CoreError('NOT_A_FOLDER', `A Topic Subscription has nothing under it: ${path}`)
      if (path === queuesPath) {
        const from = Number(cursor ?? 0)
        const next = from + pageSize
        return { nodes: nodes.slice(from, next), ...(next < nodes.length && { cursor: String(next) }) }
      }
      const name = queueNameOf(path)
      if (nodes.some((node) => node.name === name)) throw new CoreError('NOT_A_FOLDER', `A Queue has nothing under it: ${path}`)
      throw new CoreError('NOT_FOUND', `Nothing at ${path}`)
    },
    async peek(path, { count, cursor }) {
      if (!capabilities.peek) throw new CoreError('SOLACE_CLIENT_REQUIRED', 'The fake was told not to Peek')
      const waiting = messagesOn(path)
      const from = Number(cursor ?? 0)
      const next = from + count
      const messages = waiting
        .slice(from, next)
        .map((message) => ({ id: message.id, ...(capabilities.messageTime && { time: message.time }), ...(detailsWithPeek && { details: detailsOf(message) }) }))
      return { messages, ...(capabilities.queueDepth && { depth: waiting.length }), ...(next < waiting.length && { cursor: String(next) }) }
    },
    async readMessage(path, messageId) {
      if (!capabilities.peek) throw new CoreError('SOLACE_CLIENT_REQUIRED', 'The fake was told not to Peek')
      const message = messagesOn(path).find(({ id }) => id === messageId)
      if (!message) throw new CoreError('MESSAGE_GONE', `No Message ${messageId}`)
      const { id, payload, contentType, time, deliveries } = message
      return {
        properties: {
          id,
          correlationId: `c-${id.replace(/^id-/, '')}`,
          redeliveryCount: deliveries,
          ...(capabilities.messageTime && { time }),
          userProperties: [{ name: 'tenant', value: 'eu', type: 'string' }]
        },
        payload: { state: 'read', bytes: Buffer.from(payload), ...(contentType !== undefined && { contentType }) }
      }
    },
    async followTopic(path, receive) {
      const pattern = topicOf(path)
      if (pattern === undefined) throw new CoreError('NOT_A_TOPIC_SUBSCRIPTION', `Not a Topic Subscription: ${path}`)
      if (!capabilities.follow) throw new CoreError('SOLACE_CLIENT_REQUIRED', 'The fake was told not to Follow')
      if (pattern.startsWith('#share/')) throw new CoreError('TOPIC_SUBSCRIPTION_SHARED', pattern)
      let end!: () => void
      const ended = new Promise<void>((resolve) => (end = resolve))
      const follow = { pattern, receive, end: () => (follows.delete(follow), end()) }
      follows.add(follow)
      return { stop: () => void follows.delete(follow), ended }
    },
    saveTopics(topics) {
      savedTopics = topics
    },
    close: endFollows,
    ...(!detailsWithPeek && {
      async peekDetails(path, messageIds) {
        const waiting = messagesOn(path)
        return messageIds.map((id): MessageDetails => {
          const message = waiting.find((message) => message.id === id)
          return message ? detailsOf(message) : { state: 'gone' }
        })
      }
    })
  }
  return {
    ...messageSource,
    /** Publishes a Message, as an application does. */
    publish(topic: string, payload: string | Uint8Array, contentType?: string) {
      const message: CaughtMessage = { topic, properties: { correlationId: `c-${topic}` }, bytes: Buffer.from(payload), ...(contentType !== undefined && { contentType }) }
      for (const { pattern, receive } of [...follows]) if (covers(pattern, topic)) receive(message)
    },
    /** Drops the connection its Follows are over. */
    drop: endFollows,
    /** What the fake's broker holds for those Following. */
    heldForClients: () => [...follows].map(({ pattern }) => `subscription ${pattern}`),
    /** What the fake's broker says of a Queue: how many Messages are on it, and how many times each has been delivered. */
    stateOf(name: string) {
      const messages = messagesOn(queuePathOf(name))
      return { depth: messages.length, deliveries: messages.map(({ deliveries }) => deliveries) }
    }
  }
}
