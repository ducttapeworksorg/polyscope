import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { queueNameOf, queuePathOf, queuesPath, type QueueNode } from '@shared/core-api'
import { CoreError } from './core-error'
import type { MessagePage, MessageSource } from './message-source'
import { networkAgents, type ClientCertificate, type NetworkSettings } from './network-agents'
import { certificateCodes } from './network-errors'

/** How many Queues are listed at a time. */
export const mqPageSize = 100

/** How long mqweb may go quiet before it's given up on. */
const timeout = 60_000

/** What an IBM MQ Message Source needs to reach its queue manager: its settings, with its secrets and files read in. */
export interface IbmMqTarget extends Omit<NetworkSettings, 'clientCertificate'> {
  /** mqweb's address, a URL without a trailing '/'. */
  host: string
  queueManager: string
  signIn: { user: string; password: string } | { certificate: ClientCertificate }
}

/** The parts of mqweb's answers Polyscope reads. */
interface MqwebError {
  msgId?: string
  message?: string
  reasonCode?: number
}
interface MqwebQueue {
  name: string
  type: string
  status?: { currentDepth?: number }
  alias?: { targetName?: string; targetType?: string }
}
interface MqscResponse {
  commandResponse?: { parameters?: { deadq?: string } }[]
}

/** MQ's reason for a queue manager that's there but not running, MQRC_Q_MGR_NOT_AVAILABLE. */
const notRunning = 2059

/** A failure to reach mqweb at all, by the code Node gives, as a CoreError. */
function reachError(error: NodeJS.ErrnoException, { host, signIn }: IbmMqTarget): CoreError {
  const { code = '', message } = error
  if (certificateCodes.has(code)) return new CoreError('CERTIFICATE_UNTRUSTED', `${host}: ${message}`)
  const withCertificate = 'certificate' in signIn
  if (code === 'EPROTO' || code.startsWith('ERR_SSL_')) {
    const why =
      !/alert/i.test(message) ? 'it may not be serving https there'
      : withCertificate ? 'it may not trust the client certificate'
      : 'it may want a client certificate'
    return new CoreError('TLS_FAILED', `${host} refused the TLS connection; ${why} (${message.trim()})`)
  }
  // How a server that doesn't take a client certificate may hang up, before saying why.
  const maybe = code === 'ECONNRESET' && withCertificate ? ', maybe not trusting the client certificate' : ''
  return new CoreError('UNREACHABLE', `${host}: ${message}${maybe}`)
}

/** An answer mqweb failed a request with, as a CoreError. */
function answerError(status: number, error: MqwebError | undefined, { host, queueManager }: IbmMqTarget): CoreError {
  if (status === 401) return new CoreError('AUTH_FAILED', error?.message ?? `HTTP 401 from ${host}`)
  if (!error?.msgId) {
    if (status === 403) return new CoreError('PERMISSION_DENIED', `HTTP 403 from ${host}`)
    return new CoreError('NOT_MQWEB', `HTTP ${status} from ${host}`)
  }
  const message = error.message ?? error.msgId
  if (status === 403) return new CoreError('MQ_ROLE_REQUIRED', message)
  // One it doesn't know, or a name MQ doesn't allow.
  if (error.msgId === 'MQWB0009E' || error.msgId === 'MQWB0022E') return new CoreError('QUEUE_MANAGER_NOT_FOUND', message)
  if (error.msgId === 'MQWB0116E') return new CoreError('QUEUE_LIST_UNAVAILABLE', message)
  if (error.reasonCode === notRunning) return new CoreError('UNREACHABLE', `mqweb answered, but the queue manager ${queueManager} isn’t running. ${message}`)
  return new CoreError('UNKNOWN', message)
}

async function bodyOf(response: IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const chunk of response) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

/** A JSON object's text parsed; undefined for anything else, like a web page. */
function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
/** Orders Queues by name, as the sidebar does, telling apart names that differ only in case, which MQ allows. */
const byName = (a: string, b: string) => natural.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0)

/**
 * A Message Source over a queue manager's local and alias queues, through its mqweb server's administrative REST API
 * (ADR 0012). It uses the API's version 1, the only one with a list of queues, and only to read: a GET, and the MQSC
 * command DISPLAY QMGR, which is a POST but changes nothing.
 */
export function createIbmMqMessageSource(target: IbmMqTarget, { pageSize = mqPageSize } = {}): MessageSource {
  const { host, queueManager, signIn, ...network } = target
  const secure = host.startsWith('https:')
  const agents = networkAgents({ ...network, ...('certificate' in signIn && { clientCertificate: signIn.certificate }) })
  const signInHeaders = 'user' in signIn ? { authorization: `Basic ${Buffer.from(`${signIn.user}:${signIn.password}`).toString('base64')}` } : {}

  /** Asks mqweb for `path`: a GET, or a POST of `command`. */
  const ask = async (path: string, command?: object) => {
    const body = command && JSON.stringify(command)
    const headers = {
      ...signInHeaders,
      accept: 'application/json',
      // mqweb asks for the header on anything but a GET, whatever its value.
      ...(body && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'ibm-mq-rest-csrf-token': 'polyscope' })
    }
    const { status, text } = await new Promise<{ status: number; text: string }>((resolve, reject) => {
      const fail = (error: Error) => reject(reachError(error, target))
      const options = { method: body ? 'POST' : 'GET', headers, timeout }
      const onResponse = (response: IncomingMessage) => void bodyOf(response).then((text) => resolve({ status: response.statusCode ?? 500, text }), fail)
      const url = `${host}/ibmmq/rest/v1/admin/${path}`
      const request = secure ? httpsRequest(url, { ...options, agent: agents.httpsAgent }, onResponse) : httpRequest(url, { ...options, agent: agents.httpAgent }, onResponse)
      request.on('error', fail)
      request.on('timeout', () => request.destroy(new Error(`no answer in ${timeout / 1000} s`)))
      request.end(body)
    })
    const answer = parseObject(text)
    if (status === 200 && answer) return answer
    throw answerError(status, Array.isArray(answer?.['error']) ? (answer['error'][0] as MqwebError) : undefined, target)
  }

  const qmgr = `qmgr/${encodeURIComponent(queueManager)}`

  /** The queue manager's Dead-letter Queue's name, blank if it has none, or if this mqweb can't tell. */
  const deadLetterQueue = async () => {
    const command = { type: 'runCommandJSON', command: 'display', qualifier: 'qmgr', responseParameters: ['deadq'] }
    try {
      const { commandResponse } = (await ask(`action/${qmgr}/mqsc`, command)) as MqscResponse
      return commandResponse?.[0]?.parameters?.deadq?.trim() ?? ''
    } catch (error) {
      // Turned away, say by an mqweb from before it took commands as JSON, or a proxy letting only GETs through: its
      // Queues are still worth listing. What else goes wrong goes wrong for them too, and is theirs to report.
      if (error instanceof CoreError && error.code !== 'UNREACHABLE') return ''
      throw error
    }
  }

  /** Every Queue there is to show, in order, as they are now. */
  const readQueues = async (): Promise<QueueNode[]> => {
    const [answer, deadLetter] = await Promise.all([ask(`${qmgr}/queue?status=status.currentDepth&attributes=alias.targetName,alias.targetType`), deadLetterQueue()])
    if (!Array.isArray(answer['queue'])) throw new CoreError('NOT_MQWEB', `No list of queues from ${host}`)
    const queues = answer['queue'] as MqwebQueue[]
    const depths = new Map(queues.filter(({ type }) => type === 'local').map(({ name, status }) => [name, status?.currentDepth]))
    return queues
      .filter(({ name, type }) => (type === 'local' || type === 'alias') && (!name.startsWith('SYSTEM.') || name === deadLetter))
      .sort((a, b) => byName(a.name, b.name))
      .map(({ name, type, alias }) => {
        // An alias holds nothing itself: what's waiting is on the queue it stands for, if that's a local one, not a topic.
        const holder = type === 'local' ? name : alias?.targetType === 'topic' ? undefined : alias?.targetName
        const depth = holder === undefined ? undefined : depths.get(holder)
        return { kind: 'queue', name, path: queuePathOf(name), ...(depth !== undefined && { depth }), ...(name === deadLetter && { deadLetter: true }) }
      })
  }

  // mqweb gives every queue at once, so the pages are cut from the list the first one read.
  let listed: QueueNode[] | undefined

  const listQueues = async (cursor?: string): Promise<MessagePage> => {
    const queues = cursor !== undefined && listed ? listed : (listed = await readQueues())
    // A page goes on from the last name before it, so that it's right even if the list has been read again since.
    const rest = cursor === undefined ? queues : queues.filter(({ name }) => byName(name, cursor) > 0)
    const nodes = rest.slice(0, pageSize)
    return { nodes, ...(rest.length > pageSize && { cursor: nodes.at(-1)!.name }) }
  }

  return {
    capabilities: { queueDepth: true },
    async listPage(path, cursor) {
      if (!path) return { nodes: [{ kind: 'messageGroup', of: 'queues', name: queuesPath, path: queuesPath }] }
      if (path === queuesPath) return listQueues(cursor)
      const name = queueNameOf(path)
      if (name !== undefined && (await readQueues()).some((queue) => queue.name === name)) {
        throw new CoreError('NOT_A_FOLDER', `A Queue has nothing under it: ${name}`)
      }
      throw new CoreError('NOT_FOUND', `Nothing at ${path}`)
    },
    close() {
      agents.httpAgent.destroy()
      agents.httpsAgent.destroy()
    }
  }
}
