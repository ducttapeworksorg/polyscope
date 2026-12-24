import { queueNameOf, queuePathOf, topicOf, type MessageSummary, type QueueNode, type SourcePath } from '@shared/core-api'
import { createBrokerHttp, objectOf, type Answer, type BrokerHttpTarget } from './broker-http'
import { CoreError } from './core-error'
import type { MessageSource, PeekedPage, ReadMessage, TopicFollow } from './message-source'
import { payloadSummary } from './payload-preview'
import { createQueueTree, queuePageSize } from './queue-tree'
import { createSolaceMessaging, type SolaceMessagingTarget, type SolaceRead } from './solace-messaging'
import type { Solclient } from './solclient'

/** What reading a Message VPN through SEMP takes, `host` being the address SEMP is served at. */
export interface SempTarget extends BrokerHttpTarget {
  messageVpn: string
}

/** What a Solace Message Source reads its Message VPN with. */
export interface SolaceTarget {
  /** How it knows its Queues: through SEMP, with their depths, or by the names the user gave. */
  queues: { semp: SempTarget } | { named: string[] }
  /** How it signs in to Peek them, and to Follow Topic Subscriptions, read in when it does; left out when its settings don't say. */
  messaging?: () => Promise<SolaceMessagingTarget>
  /** Its saved Topic Subscriptions; none when left out. */
  topics?: string[]
  /** Solace's client, from where Settings says it is now. */
  client: {
    /** Whether Settings says where it is. */
    isSet(): boolean
    load(): Promise<Solclient>
  }
}

/**
 * How many Messages past a page's are browsed to find the last one before it. Not found, it's been taken since, unless
 * more than this many have come in ahead of it: it isn't worth browsing a queue of millions to tell.
 */
const lookAhead = 1_000

/** How long SEMP may take to tell a Queue's depth before it's Peeked without it, in milliseconds. */
const depthTimeout = 1_000

/** The Dead-letter Queue of every queue that names no other, the one of the broker's own `#…` queues that's shown. */
const defaultDeadLetterQueue = '#DEAD_MSG_QUEUE'

/** The parts of SEMP's answers Polyscope reads. */
interface SempMeta {
  error?: { status?: string; description?: string }
  paging?: { nextPageUri?: string }
}
interface SempQueue {
  queueName: string
  durable?: boolean
  deadMsgQueue?: string
}
interface SempQueueCollections {
  msgs?: { count?: number }
}

/** An answer SEMP failed a request with, as a CoreError. */
function answerError(answer: Answer, { host, messageVpn }: SempTarget): CoreError {
  const { status } = answer
  const error = (objectOf(answer)?.['meta'] as SempMeta | undefined)?.error
  const message = error?.description ?? `HTTP ${status} from ${host}`
  if (status === 401) return new CoreError('AUTH_FAILED', message)
  if (!error?.status) return new CoreError(status === 403 ? 'PERMISSION_DENIED' : 'NOT_SEMP', message)
  switch (error.status) {
    // Told with a 400, not a 403.
    case 'UNAUTHORIZED':
      return new CoreError('SEMP_ACCESS_REQUIRED', message)
    // One it doesn't have, or a name none can have, like one with a wildcard.
    case 'NOT_FOUND':
    case 'INVALID_ATTRIBUTE_VALUE':
      return new CoreError('MESSAGE_VPN_NOT_FOUND', `${messageVpn}: ${message}`)
    // A SEMP from before it had a monitor API.
    case 'INVALID_PATH':
      return new CoreError('NOT_SEMP', message)
    default:
      return new CoreError('UNKNOWN', message)
  }
}

/** A Message VPN's queues, read through its broker's SEMP v2 monitor API (ADR 0013), only ever read: every request is a GET. */
function createSempQueues(target: SempTarget, pageSize: number) {
  const { host, messageVpn } = target
  const http = createBrokerHttp(target)
  const vpnPath = `/SEMP/v2/monitor/msgVpns/${encodeURIComponent(messageVpn)}`

  /** Asks SEMP for `path` under the Message VPN. */
  const ask = async (path: string) => {
    const answer = await http.request(`${vpnPath}${path}`)
    const object = answer.status === 200 ? objectOf(answer) : undefined
    if (!object?.['data']) throw answerError(answer, target)
    return object as { data: unknown; collections?: unknown; meta?: SempMeta }
  }

  /** Fails unless the Message VPN is there: SEMP lists no queues for one that isn't, as if it had none. */
  const checkVpn = () => ask('?select=msgVpnName')

  /** Every queue of the Message VPN, the broker's own included, read a page at a time. */
  const readSempQueues = async () => {
    const queues: (SempQueue & { depth?: number })[] = []
    let query: string | undefined = `?count=${pageSize}&select=queueName,durable,deadMsgQueue,msgs`
    while (query !== undefined) {
      const { data, collections, meta } = await ask(`/queues${query}`)
      if (!Array.isArray(data)) throw new CoreError('NOT_SEMP', `No list of queues from ${host}`)
      const counts = (Array.isArray(collections) ? collections : []) as SempQueueCollections[]
      // Not spooledMsgCount, which counts the messages since taken too.
      ;(data as SempQueue[]).forEach((queue, i) => queues.push({ ...queue, depth: counts[i]?.msgs?.count }))
      // A URL at the address the broker knows itself by, which may not be reachable, nor one to send a password to.
      const next = meta?.paging?.nextPageUri
      query = next && new URL(next, host).search
    }
    return queues
  }

  /** Every Queue there is to show, as they are now. */
  const readQueues = async (): Promise<QueueNode[]> => {
    const [queues] = await Promise.all([readSempQueues(), checkVpn()])
    // Nothing marks a Dead-letter Queue but another queue naming it as its own.
    const deadLetter = new Set([defaultDeadLetterQueue, ...queues.map(({ deadMsgQueue }) => deadMsgQueue)])
    return queues
      .filter(({ queueName, durable }) => durable !== false && (!queueName.startsWith('#') || queueName === defaultDeadLetterQueue))
      .map(({ queueName, depth }) => ({
        kind: 'queue',
        name: queueName,
        path: queuePathOf(queueName),
        ...(depth !== undefined && { depth }),
        ...(deadLetter.has(queueName) && { deadLetter: true })
      }))
  }

  return {
    readQueues,
    /** How many Messages are waiting on one queue now; undefined if SEMP doesn't say in time to be of use. */
    async depthOf(name: string): Promise<number | undefined> {
      let timer: NodeJS.Timeout | undefined
      const late = new Promise<undefined>((resolve) => (timer = setTimeout(resolve, depthTimeout, undefined)))
      const asked = ask(`/queues/${encodeURIComponent(name)}?select=msgs`).then(
        ({ collections }) => (collections as SempQueueCollections | undefined)?.msgs?.count,
        // What's wrong is for browsing the queue to say, which needs nothing of SEMP.
        () => undefined
      )
      return Promise.race([asked, late]).finally(() => clearTimeout(timer))
    },
    /** Fails unless the Message VPN is there and its queues can be listed, without reading them all. */
    async check() {
      await checkVpn()
      await ask('/queues?count=1&select=queueName')
    },
    close: http.close
  }
}

/** The Queues the user named, of which nothing more is known, not even whether they're there. */
const namedQueues = (names: string[]) => ({
  readQueues: async (): Promise<QueueNode[]> =>
    names.map((name) => ({ kind: 'queue', name, path: queuePathOf(name), ...(name === defaultDeadLetterQueue && { deadLetter: true }) })),
  depthOf: async () => undefined,
  check: async () => undefined,
  close: () => undefined
})

/** What a Message list shows of a Message. */
function summaryOf({ properties, bytes, contentType }: SolaceRead): MessageSummary {
  const { id, correlationId, format, time } = properties
  return {
    id,
    ...(correlationId !== undefined && { correlationId }),
    ...(format !== undefined && { format }),
    ...(time !== undefined && { time }),
    details: payloadSummary(bytes, contentType)
  }
}

/**
 * A Message Source over a Message VPN: its Queues listed through SEMP, or as the user named them, and Peeked with the copy
 * of Solace's client the user supplied (ADR 0013), which Follows its Topic Subscriptions too.
 */
export function createSolaceMessageSource({ queues, messaging: signIn, topics: savedTopics = [], client }: SolaceTarget, { pageSize = queuePageSize } = {}) {
  const listed = 'semp' in queues ? createSempQueues(queues.semp, pageSize) : namedQueues(queues.named)
  const messaging = signIn && createSolaceMessaging(signIn, client.load)

  let topics = savedTopics

  const canSignIn = () => client.isSet() && messaging !== undefined

  /** What Peeks its Queues and Follows its Topic Subscriptions, or fails saying what that would take. */
  const needMessaging = () => {
    if (!client.isSet()) throw new CoreError('SOLACE_CLIENT_REQUIRED', 'Settings names no solclientjs')
    if (!messaging) throw new CoreError('SOLACE_MESSAGING_REQUIRED', 'The Source has no messaging address to Peek at')
    return messaging
  }

  /** The name of the Queue at `path`, and what Peeks it. */
  const peekable = (path: SourcePath) => {
    const name = queueNameOf(path)
    if (name === undefined) throw new CoreError('NOT_A_QUEUE', `Not a Queue: ${path}`)
    return { name, messaging: needMessaging() }
  }

  return {
    get capabilities() {
      return { peek: canSignIn(), follow: canSignIn(), queueDepth: 'semp' in queues, messageTime: true }
    },

    /**
     * Fails unless its Queues can be listed. Signing in to Peek them is checked too when that's all it does, or when `whole`
     * is asked for: otherwise its Queues are worth listing even if they can't be Peeked, which Peeking one says.
     */
    async checkAccess({ whole = false } = {}) {
      await listed.check()
      if ('semp' in queues && !(whole && messaging && client.isSet())) return
      await needMessaging().signIn()
    },

    saveTopics(saved) {
      topics = saved
    },

    listPage: createQueueTree(listed.readQueues, pageSize, () => (canSignIn() || topics.length ? topics : undefined)),

    /**
     * A queue browser starts only from a queue's first Message, so a later page is found by going past those before it.
     * `cursor` is the IDs of the Messages on the pages before.
     */
    async peek(path, { count, cursor }): Promise<PeekedPage> {
      const { name, messaging } = peekable(path)
      const before = cursor === undefined ? [] : (JSON.parse(cursor) as string[])
      const shown = new Set(before)
      const last = before.at(-1)
      let found = last === undefined
      let passed = 0
      // Those after the last one shown that's been met so far, and one more than the page's, to tell whether there are more.
      let page: MessageSummary[] = []
      // Read first: a Message taken since only makes it too many, which costs a wait, where too few would hide the last ones.
      const depth = await listed.depthOf(name)
      await messaging.browse(name, { ahead: before.length + count + 1, depth }, (message) => {
        passed++
        const { id } = message.properties
        if (shown.has(id)) {
          page = []
          found ||= id === last
          return false
        }
        if (page.length <= count) page.push(summaryOf(message))
        return page.length > count && (found || passed > before.length + count + lookAhead)
      })
      const messages = page.slice(0, count)
      return { messages, ...(depth !== undefined && { depth }), ...(page.length > count && { cursor: JSON.stringify([...before, ...messages.map(({ id }) => id)]) }) }
    },

    async readMessage(path, messageId): Promise<ReadMessage> {
      const { name, messaging } = peekable(path)
      let read: SolaceRead | undefined
      // Not told its depth: a Message put ahead since that was read would have the last one taken to be gone.
      await messaging.browse(name, { ahead: Infinity }, (message) => {
        if (message.properties.id !== messageId) return false
        read = message
        return true
      })
      if (!read) throw new CoreError('MESSAGE_GONE', `No Message ${messageId} on ${name}`)
      const { properties, bytes, contentType } = read
      return { properties, payload: { state: 'read', bytes, ...(contentType !== undefined && { contentType }) } }
    },

    async followTopic(path, receive): Promise<TopicFollow> {
      const topic = topicOf(path)
      if (topic === undefined) throw new CoreError('NOT_A_TOPIC_SUBSCRIPTION', `Not a Topic Subscription: ${path}`)
      return needMessaging().follow(topic, receive)
    },

    close() {
      listed.close()
      messaging?.close()
    }
  } satisfies MessageSource & { checkAccess(options?: { whole?: boolean }): Promise<void> }
}
