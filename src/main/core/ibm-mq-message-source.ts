import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { messagePreviewLength, queueNameOf, queuePathOf, queuesPath, type MessageDetails, type MessageSummary, type QueueNode, type SourcePath } from '@shared/core-api'
import { CoreError } from './core-error'
import type { MessagePage, MessageSource, PeekedPage } from './message-source'
import { networkAgents, type ClientCertificate, type NetworkSettings } from './network-agents'
import { certificateCodes } from './network-errors'

/** How many Queues are listed at a time. */
export const mqPageSize = 100

/** How many Messages are read at once to tell their details: mqweb gives one a request. */
const detailsAtOnce = 6

/** How much of a payload is read for its preview: enough for its characters, however long, and some white space before them. */
const previewBytes = 4 * messagePreviewLength + 1024

/**
 * How many Messages past a page's are listed to find the last one before it. Not found, it's been taken since, unless more
 * than this many have come in ahead of it: it isn't worth listing a queue of millions to tell.
 */
const lookAhead = 1_000

/** The largest `limit` mqweb takes. */
const maxLimit = 2 ** 31 - 1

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
  general?: { inhibitGet?: boolean }
}
interface MqwebMessage {
  messageId: string
  format?: string
  correlationId?: string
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

/** An answer to Peeking a Queue that mqweb failed a request with, as a CoreError. */
function peekError(status: number, error: MqwebError | undefined, target: IbmMqTarget): CoreError {
  const message = error?.message ?? error?.msgId ?? ''
  // Without the MQWebUser role, or MQ's authority to browse the queue.
  if (status === 403 && error?.msgId) return new CoreError('PEEK_NOT_PERMITTED', message)
  if (error?.msgId === 'MQWB0116E') return new CoreError('PEEK_UNSUPPORTED', message)
  if (error?.msgId === 'MQWB0312E') return new CoreError('QUEUE_NOT_PEEKABLE', message)
  if (error?.msgId === 'MQWB0037E') return new CoreError('NOT_FOUND', message)
  return answerError(status, error, target)
}

/** What mqweb answered a request with. */
interface Answer {
  status: number
  /** Its body, or as much of it as was asked for. */
  body: Buffer
  /** How long its whole body is, in bytes. */
  length: number
}

/** An answer read as far as its first `head` bytes, if it says how many there are in all, or else to its end. */
async function answerOf(response: IncomingMessage, head = Infinity): Promise<Answer> {
  const said = Number(response.headers['content-length'] ?? NaN)
  const chunks: Buffer[] = []
  let read = 0
  for await (const chunk of response) {
    chunks.push(chunk as Buffer)
    read += (chunk as Buffer).length
    // Leaving the loop closes the connection, so the rest of a huge payload never comes.
    if (read >= head && read < said) break
  }
  return { status: response.statusCode ?? 500, body: Buffer.concat(chunks), length: read < said ? said : read }
}

/** The start of a payload on one line, without control characters, cut short to fit a preview. */
function previewOf(payload: Buffer) {
  // A character cut off at the end of what was read is left out.
  const line = new TextDecoder().decode(payload, { stream: true }).replace(/[\s\p{Cc}]+/gu, ' ').trim()
  const characters = Array.from(line)
  return characters.length > messagePreviewLength ? `${characters.slice(0, messagePreviewLength - 1).join('')}…` : line
}

/**
 * How many of the messages now `listed` come before the next page: those up to the last one `shown` that's still there,
 * and whether that's the very last one shown. Several may have the same ID, so one shown a third time is looked for as the
 * third with its ID, or the last if there are fewer now.
 */
function passedBy(shown: string[], listed: MqwebMessage[]) {
  const places = new Map<string, number[]>()
  listed.forEach(({ messageId }, i) => {
    const at = places.get(messageId)
    if (at) at.push(i)
    else places.set(messageId, [i])
  })
  const last = shown.findLastIndex((id) => places.has(id))
  if (last < 0) return { passed: 0, found: !shown.length }
  const id = shown[last]!
  const at = places.get(id)!
  const times = shown.filter((other) => other === id).length
  return { passed: at[Math.min(times, at.length) - 1]! + 1, found: last === shown.length - 1 && at.length >= times }
}

/** Whether a version of MQ, like `9.1.3.0`, is `major.minor.fix` or later. */
function isFrom(version: string, ...wanted: [number, number, number]) {
  const parts = version.split('.').map(Number)
  const differs = wanted.findIndex((part, i) => (parts[i] ?? 0) !== part)
  return differs < 0 || (parts[differs] ?? 0) > wanted[differs]!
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
 * A Message Source over a queue manager's local and alias queues, through its mqweb server (ADR 0012), only ever read:
 * a GET, and the MQSC command DISPLAY QMGR, which is a POST but changes nothing. Queues are listed with version 1 of the
 * administrative REST API, the only one with a list of queues. They're Peeked with the messaging REST API, only ever
 * with GET, which browses: its DELETE takes a message.
 */
export function createIbmMqMessageSource(target: IbmMqTarget, { pageSize = mqPageSize } = {}): MessageSource {
  const { host, queueManager, signIn, ...network } = target
  const secure = host.startsWith('https:')
  const agents = networkAgents({ ...network, ...('certificate' in signIn && { clientCertificate: signIn.certificate }) })
  const signInHeaders = 'user' in signIn ? { authorization: `Basic ${Buffer.from(`${signIn.user}:${signIn.password}`).toString('base64')}` } : {}

  /** Sends mqweb a request for `path`: a GET, or a POST of `command`; reading no more of a long answer than `head` bytes takes. */
  const request = (path: string, { command, head, accept = 'application/json' }: { command?: object; head?: number; accept?: string } = {}) => {
    const body = command && JSON.stringify(command)
    const headers = {
      ...signInHeaders,
      accept,
      // mqweb asks for the header on anything but a GET, whatever its value.
      ...(body && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'ibm-mq-rest-csrf-token': 'polyscope' })
    }
    return new Promise<Answer>((resolve, reject) => {
      const fail = (error: Error) => reject(reachError(error, target))
      const options = { method: body ? 'POST' : 'GET', headers, timeout }
      const onResponse = (response: IncomingMessage) => void answerOf(response, head).then(resolve, fail)
      const url = `${host}/ibmmq/rest/${path}`
      const sent = secure ? httpsRequest(url, { ...options, agent: agents.httpsAgent }, onResponse) : httpRequest(url, { ...options, agent: agents.httpAgent }, onResponse)
      sent.on('error', fail)
      sent.on('timeout', () => sent.destroy(new Error(`no answer in ${timeout / 1000} s`)))
      sent.end(body)
    })
  }

  /** The error an answer names, if it's one of mqweb's own. */
  const errorIn = ({ body }: Answer) => {
    const errors = parseObject(body.toString())?.['error']
    return Array.isArray(errors) ? (errors[0] as MqwebError) : undefined
  }

  /** An answer's JSON object, if it succeeded; or else fails as `failure` says. */
  const objectIn = (answer: Answer, failure = answerError) => {
    const object = answer.status === 200 ? parseObject(answer.body.toString()) : undefined
    if (object) return object
    throw failure(answer.status, errorIn(answer), target)
  }

  /** Asks mqweb's administrative API for `path`: a GET, or a POST of `command`. */
  const ask = async (path: string, command?: object) => objectIn(await request(`v1/admin/${path}`, command && { command }))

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

  /** The messaging API's version to Peek with, once it's clear this mqweb can. */
  let messagingApi: 'v1' | 'v2' | undefined

  const messagingApiVersion = async () => {
    if (messagingApi) return messagingApi
    let version: string | undefined
    try {
      const { installation } = await ask('installation')
      version = Array.isArray(installation) ? (installation[0] as { version?: string }).version : undefined
    } catch (error) {
      // Turned away, say by a proxy: version 1 is tried, as any mqweb that can Peek has it.
      if (!(error instanceof CoreError) || error.code === 'UNREACHABLE') throw error
    }
    if (version !== undefined && !isFrom(version, 9, 1, 3)) throw new CoreError('PEEK_UNSUPPORTED', `This is IBM MQ ${version}`)
    return (messagingApi = version !== undefined && isFrom(version, 9, 1, 5) ? 'v2' : 'v1')
  }

  /** The name of the Queue at `path`. */
  const queueAt = (path: SourcePath) => {
    const name = queueNameOf(path)
    if (name === undefined) throw new CoreError('NOT_A_QUEUE', `Not a Queue: ${path}`)
    return name
  }

  /** Where a Queue's Messages are Peeked: its `messagelist`, and each `message`. */
  const messagingPath = async (name: string) => `${await messagingApiVersion()}/messaging/${qmgr}/queue/${encodeURIComponent(name)}`

  /** Fails if a queue, or the one an alias stands for, lets nothing read its messages: mqweb lists none then, saying nothing of it. */
  const checkGetEnabled = async (name: string) => {
    const attributesOf = async (queue: string) => {
      const { queue: found } = await ask(`${qmgr}/queue/${encodeURIComponent(queue)}?attributes=general.inhibitGet,alias.targetName`).catch((error: unknown) => {
        // Told to one who may administer the queue manager, which one who may only browse a queue needn't be.
        if (error instanceof CoreError && error.code === 'MQ_ROLE_REQUIRED') return { queue: undefined }
        throw error
      })
      return Array.isArray(found) ? (found[0] as MqwebQueue) : undefined
    }
    const queue = await attributesOf(name)
    const stoodFor = queue?.type === 'alias' && queue.alias?.targetName ? await attributesOf(queue.alias.targetName) : undefined
    const disabled = [queue, stoodFor].find((one) => one?.general?.inhibitGet)
    if (disabled) throw new CoreError('QUEUE_PEEKING_DISABLED', `${disabled.name} is GET(DISABLED)`)
  }

  /**
   * mqweb lists a queue's first messages, however many it's asked for, but not those after one: so a later page is cut from
   * a longer list. `cursor` is the IDs of the Messages on the pages before it.
   */
  const peek = async (path: SourcePath, { count, cursor }: { count: number; cursor?: string }): Promise<PeekedPage> => {
    const name = queueAt(path)
    const shown = cursor === undefined ? [] : (JSON.parse(cursor) as string[])
    const list = `${await messagingPath(name)}/messagelist`
    // One more than the page's, to tell whether there are more; and more again while it lists too few after those shown.
    for (let limit = Math.min(shown.length + count + 1, maxLimit); ; limit = Math.min(limit * 2, maxLimit)) {
      const { messages: listed } = objectIn(await request(`${list}?limit=${limit}`), peekError) as { messages?: MqwebMessage[] }
      if (!Array.isArray(listed)) throw new CoreError('NOT_MQWEB', `No list of messages from ${host}`)
      if (!listed.length) await checkGetEnabled(name)
      const { passed, found } = passedBy(shown, listed)
      const rest = listed.slice(passed)
      const whole = listed.length < limit || limit === maxLimit
      const lost = !found && limit < shown.length + count + lookAhead
      if (!whole && (rest.length <= count || lost)) continue
      const firstWith = new Map<string, number>()
      listed.forEach(({ messageId }, i) => firstWith.has(messageId) || firstWith.set(messageId, i))
      const messages = rest.slice(0, count).map(({ messageId, format, correlationId }, i): MessageSummary => ({
        id: messageId,
        ...(format?.trim() && { format: format.trim() }),
        ...(correlationId && { correlationId }),
        // Read by its ID, it would show the payload of the first Message with it.
        ...(firstWith.get(messageId) !== passed + i && { details: { state: 'unreadable', message: 'An earlier Message has the same ID, and mqweb reads only the first' } })
      }))
      return { messages, ...(rest.length > count && { cursor: JSON.stringify([...shown, ...messages.map(({ id }) => id)]) }) }
    }
  }

  /** What one Message's payload is, read by its ID. */
  const detailsOf = async (queue: string, id: string): Promise<MessageDetails> => {
    const answer = await request(`${queue}/message?messageId=${encodeURIComponent(id)}`, { head: previewBytes, accept: 'text/plain, application/json' })
    if (answer.status === 200) return { state: 'read', size: answer.length, preview: previewOf(answer.body) }
    if (answer.status === 204) return { state: 'gone' }
    const failure = peekError(answer.status, errorIn(answer), target)
    // Only this Message's failure, not the Queue's: not text, or more than mqweb is set to read.
    if (failure.code === 'UNKNOWN') return { state: 'unreadable', message: failure.message }
    throw failure
  }

  const peekDetails = async (path: SourcePath, messageIds: string[]) => {
    const name = queueAt(path)
    const queue = await messagingPath(name)
    const details: MessageDetails[] = []
    const waiting = messageIds.entries()
    const readOn = async () => {
      for (const [i, id] of waiting) details[i] = await detailsOf(queue, id)
    }
    await Promise.all(Array.from({ length: detailsAtOnce }, readOn))
    // mqweb finds no message on a queue that's been disabled since either.
    if (details.some(({ state }) => state === 'gone')) await checkGetEnabled(name)
    return details
  }

  return {
    capabilities: { queueDepth: true, messageTime: false },
    peek,
    peekDetails,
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
