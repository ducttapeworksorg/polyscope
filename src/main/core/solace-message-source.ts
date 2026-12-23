import { queuePathOf, type QueueNode } from '@shared/core-api'
import { createBrokerHttp, objectOf, type Answer, type BrokerHttpTarget } from './broker-http'
import { CoreError } from './core-error'
import type { MessageSource } from './message-source'
import { createQueueTree, queuePageSize } from './queue-tree'

/** What a Solace Message Source needs to reach its Message VPN, `host` being the address SEMP is served at. */
export interface SolaceTarget extends BrokerHttpTarget {
  messageVpn: string
}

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
function answerError(answer: Answer, { host, messageVpn }: SolaceTarget): CoreError {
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

/**
 * A Message Source over a Message VPN's queues, through its broker's SEMP v2 monitor API (ADR 0013), only ever read: every
 * request is a GET. It lists Queues; Peeking them takes Solace's messaging client, which it doesn't have.
 */
export function createSolaceMessageSource(target: SolaceTarget, { pageSize = queuePageSize } = {}) {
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

  const needsClient = async (): Promise<never> => {
    throw new CoreError('SOLACE_CLIENT_REQUIRED', 'SEMP tells of a Queue’s Messages, but not what’s in them')
  }

  return {
    capabilities: { peek: false, follow: false, queueDepth: true, messageTime: false },
    /** Fails unless the Message VPN is there and its queues can be listed, without reading them all. */
    async checkAccess() {
      await checkVpn()
      await ask('/queues?count=1&select=queueName')
    },
    listPage: createQueueTree(readQueues, pageSize),
    peek: needsClient,
    readMessage: needsClient,
    close: http.close
  } satisfies MessageSource & { checkAccess(): Promise<void> }
}
