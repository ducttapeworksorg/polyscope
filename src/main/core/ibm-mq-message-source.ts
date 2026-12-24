import { messagePreviewLength, queueNameOf, queuePathOf, type MessageDetails, type MessageProperties, type MessageSummary, type QueueNode, type SourcePath, type UnreadablePayload, type UserProperty } from '@shared/core-api'
import { createBrokerHttp, objectOf, type Answer, type BrokerHttpTarget, type BrokerRequest } from './broker-http'
import { CoreError } from './core-error'
import type { MessageSource, PeekedPage, ReadMessage } from './message-source'
import { previewOf } from './payload-preview'
import { createQueueTree, queuePageSize } from './queue-tree'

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

/** What an IBM MQ Message Source needs to reach its queue manager, `host` being mqweb's address. */
export interface IbmMqTarget extends BrokerHttpTarget {
  queueManager: string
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

/** An ID without the prefix version 3 of the messaging API gives one of 24 bytes; an application's own correlation ID has none. */
const bareId = (id: string) => id.replace(/^ID:(?=[0-9a-f]{48}$)/i, '')

/**
 * The user properties in mqweb's `ibm-mq-usr` header, `name;value;type` between commas, a string's value in quotes. MQ
 * doesn't document how it writes a quote inside one, so a string ends at a quote only where its type follows. Whatever
 * can't be read is kept as it came, as a property named for the header.
 */
function userPropertiesIn(header: string): UserProperty[] {
  const property = /\s*([^;,]+);(?:"([^]*?)"|([^;"]*));(boolean|byte|short|integer|long|float|double|string)\s*(?:,|$)/y
  const properties: UserProperty[] = []
  let read = 0
  for (let found = property.exec(header); found; found = property.exec(header)) {
    const [, name, quoted, plain, type] = found
    properties.push({ name: name!.trim(), value: quoted ?? plain!, type: type! })
    read = property.lastIndex
  }
  const rest = header.slice(read).trim()
  return rest ? [...properties, { name: 'ibm-mq-usr', value: rest }] : properties
}

/**
 * A header's value as it was sent. Node reads one as Latin-1; MQ doesn't document how it sends other characters, so what
 * is valid UTF-8 is read as that.
 */
function headerText(value: string) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(value, 'latin1'))
  } catch {
    return value
  }
}

/** What the headers a Message's payload comes with say of it, `now` being when it came. */
function propertiesIn(headers: Answer['headers'], now: number): Omit<MessageProperties, 'id'> {
  const header = (name: string) => {
    const value = headers[name]
    return headerText((Array.isArray(value) ? value.join() : value) ?? '').trim() || undefined
  }
  const [correlationId, replyTo, expiry, persistence, priority, usr] = ['correlationid', 'replyto', 'expiry', 'persistence', 'priority']
    .map((name) => header(`ibm-mq-md-${name}`))
    .concat(header('ibm-mq-usr'))
  // Told as the milliseconds it has left.
  const expiresAt = expiry === 'unlimited' ? 'never' : expiry !== undefined && /^\d+$/.test(expiry) ? now + Number(expiry) : undefined
  return {
    ...(correlationId && { correlationId: bareId(correlationId) }),
    ...(replyTo && { replyTo }),
    ...(priority !== undefined && /^\d+$/.test(priority) && { priority: Number(priority) }),
    ...(expiresAt !== undefined && { expiresAt }),
    ...((persistence === 'persistent' || persistence === 'nonPersistent') && { persistent: persistence === 'persistent' }),
    ...(usr && { userProperties: userPropertiesIn(usr) })
  }
}

/** Whether a version of MQ, like `9.1.3.0`, is `major.minor.fix` or later. */
function isFrom(version: string, ...wanted: [number, number, number]) {
  const parts = version.split('.').map(Number)
  const differs = wanted.findIndex((part, i) => (parts[i] ?? 0) !== part)
  return differs < 0 || (parts[differs] ?? 0) > wanted[differs]!
}

/**
 * A Message Source over a queue manager's local and alias queues, through its mqweb server (ADR 0012), only ever read:
 * a GET, and the MQSC command DISPLAY QMGR, which is a POST but changes nothing. Queues are listed with version 1 of the
 * administrative REST API, the only one with a list of queues. They're Peeked with the messaging REST API, only ever
 * with GET, which browses: its DELETE takes a message.
 */
export function createIbmMqMessageSource(target: IbmMqTarget, { pageSize = queuePageSize } = {}): MessageSource {
  const { host, queueManager } = target
  const http = createBrokerHttp(target)

  /** Sends mqweb's REST API a request for `path`. */
  const request = (path: string, { headers, ...options }: BrokerRequest = {}) =>
    // mqweb asks for the header on anything but a GET, whatever its value.
    http.request(`/ibmmq/rest/${path}`, { ...options, headers: { ...headers, ...(options.json && { 'ibm-mq-rest-csrf-token': 'polyscope' }) } })

  /** The error an answer names, if it's one of mqweb's own. */
  const errorIn = (answer: Answer) => {
    const errors = objectOf(answer)?.['error']
    return Array.isArray(errors) ? (errors[0] as MqwebError) : undefined
  }

  /** An answer's JSON object, if it succeeded; or else fails as `failure` says. */
  const objectIn = (answer: Answer, failure = answerError) => {
    const object = answer.status === 200 ? objectOf(answer) : undefined
    if (object) return object
    throw failure(answer.status, errorIn(answer), target)
  }

  /** Asks mqweb's administrative API for `path`: a GET, or a POST of `command`. */
  const ask = async (path: string, command?: object) => objectIn(await request(`v1/admin/${path}`, command && { json: command }))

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

  /** Every Queue there is to show, as they are now. */
  const readQueues = async (): Promise<QueueNode[]> => {
    const [answer, deadLetter] = await Promise.all([ask(`${qmgr}/queue?status=status.currentDepth&attributes=alias.targetName,alias.targetType`), deadLetterQueue()])
    if (!Array.isArray(answer['queue'])) throw new CoreError('NOT_MQWEB', `No list of queues from ${host}`)
    const queues = answer['queue'] as MqwebQueue[]
    const depths = new Map(queues.filter(({ type }) => type === 'local').map(({ name, status }) => [name, status?.currentDepth]))
    return queues
      .filter(({ name, type }) => (type === 'local' || type === 'alias') && (!name.startsWith('SYSTEM.') || name === deadLetter))
      .map(({ name, type, alias }) => {
        // An alias holds nothing itself: what's waiting is on the queue it stands for, if that's a local one, not a topic.
        const holder = type === 'local' ? name : alias?.targetType === 'topic' ? undefined : alias?.targetName
        const depth = holder === undefined ? undefined : depths.get(holder)
        return { kind: 'queue', name, path: queuePathOf(name), ...(depth !== undefined && { depth }), ...(name === deadLetter && { deadLetter: true }) }
      })
  }

  /**
   * The messaging API's versions to Peek with, once it's clear this mqweb can: one to list Messages and tell their details
   * with, and one to read a Message with, version 3 where there is one, which tells more of its properties. It isn't used to
   * list them, as it writes their IDs otherwise.
   */
  let messagingApis: { list: 'v1' | 'v2'; read: 'v1' | 'v2' | 'v3' } | undefined

  const messagingApiVersions = async () => {
    if (messagingApis) return messagingApis
    let version: string | undefined
    try {
      const { installation } = await ask('installation')
      version = Array.isArray(installation) ? (installation[0] as { version?: string }).version : undefined
    } catch (error) {
      // Turned away, say by a proxy: version 1 is tried, as any mqweb that can Peek has it.
      if (!(error instanceof CoreError) || error.code === 'UNREACHABLE') throw error
    }
    if (version !== undefined && !isFrom(version, 9, 1, 3)) throw new CoreError('PEEK_UNSUPPORTED', `This is IBM MQ ${version}`)
    const list = version !== undefined && isFrom(version, 9, 1, 5) ? 'v2' : 'v1'
    return (messagingApis = { list, read: version !== undefined && isFrom(version, 9, 3, 0) ? 'v3' : list })
  }

  /** The name of the Queue at `path`. */
  const queueAt = (path: SourcePath) => {
    const name = queueNameOf(path)
    if (name === undefined) throw new CoreError('NOT_A_QUEUE', `Not a Queue: ${path}`)
    return name
  }

  /** Where a Queue's Messages are Peeked, to `list` or `read` them: its `messagelist`, and each `message`. */
  const messagingPath = async (name: string, to: 'list' | 'read' = 'list') => `${(await messagingApiVersions())[to]}/messaging/${qmgr}/queue/${encodeURIComponent(name)}`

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

  /** How many messages are waiting on a local queue, or on the one an alias stands for; undefined if mqweb doesn't tell. */
  const depthOf = async (name: string): Promise<number | undefined> => {
    const ofQueue = async (queue: string) => {
      const { queue: found } = await ask(`${qmgr}/queue/${encodeURIComponent(queue)}?status=status.currentDepth&attributes=alias.targetName`)
      return Array.isArray(found) ? (found as MqwebQueue[]).find(({ type }) => type === 'local' || type === 'alias') : undefined
    }
    try {
      const queue = await ofQueue(name)
      const holding = queue?.type === 'alias' && queue.alias?.targetName ? await ofQueue(queue.alias.targetName) : queue
      return holding?.type === 'local' ? holding.status?.currentDepth : undefined
    } catch {
      // Its Messages are worth showing without it, and what's wrong is for Peeking them to say.
      return undefined
    }
  }

  /**
   * mqweb lists a queue's first messages, however many it's asked for, but not those after one: so a later page is cut from
   * a longer list. `cursor` is the IDs of the Messages on the pages before it.
   */
  const peek = async (path: SourcePath, { count, cursor }: { count: number; cursor?: string }): Promise<PeekedPage> => {
    const name = queueAt(path)
    const shown = cursor === undefined ? [] : (JSON.parse(cursor) as string[])
    const list = `${await messagingPath(name)}/messagelist`
    // Told with the first page alone: the pages after it go on with the Queue as it stood then.
    const asked = cursor === undefined ? depthOf(name) : undefined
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
      const depth = await asked
      return { messages, ...(depth !== undefined && { depth }), ...(rest.length > count && { cursor: JSON.stringify([...shown, ...messages.map(({ id }) => id)]) }) }
    }
  }

  /** The answer holding one Message's payload, or `head` bytes of it, asked for by its ID; or why there's none. */
  const payloadOf = async (queue: string, id: string, head?: number): Promise<{ state: 'read'; answer: Answer } | UnreadablePayload | { state: 'gone' }> => {
    const answer = await request(`${queue}/message?messageId=${encodeURIComponent(id)}`, { ...(head !== undefined && { head }), headers: { accept: 'text/plain, application/json' } })
    if (answer.status === 200) return { state: 'read', answer }
    if (answer.status === 204) return { state: 'gone' }
    const error = errorIn(answer)
    const failure = peekError(answer.status, error, target)
    // Only this Message's failure, not the Queue's: not text, or more than mqweb is set to read.
    if (failure.code === 'UNKNOWN') return { state: 'unreadable', ...(error?.msgId === 'MQWB0309E' && { notText: true }), message: failure.message }
    throw failure
  }

  /** What one Message's payload is, read by its ID. */
  const detailsOf = async (queue: string, id: string): Promise<MessageDetails> => {
    const payload = await payloadOf(queue, id, previewBytes)
    if (payload.state === 'read') return { state: 'read', size: payload.answer.length, preview: previewOf(payload.answer.body) }
    return payload.state === 'unreadable' ? { state: 'unreadable', message: payload.message } : payload
  }

  /** Its payload comes with its properties but its format, and for one that isn't text, with none: the list tells those it has. */
  const readMessage = async (path: SourcePath, id: string): Promise<ReadMessage> => {
    const name = queueAt(path)
    const [listPath, readPath] = await Promise.all([messagingPath(name), messagingPath(name, 'read')])
    const { read: version } = await messagingApiVersions()
    const [listing, payload] = await Promise.all([
      // Two, to tell whether it's the only one with its ID.
      request(`${listPath}/messagelist?limit=2&messageId=${encodeURIComponent(id)}`),
      payloadOf(readPath, version === 'v3' ? `ID:${id}` : id)
    ])
    const { messages: listed } = objectIn(listing, peekError) as { messages?: MqwebMessage[] }
    if (!Array.isArray(listed)) throw new CoreError('NOT_MQWEB', `No list of messages from ${host}`)
    if (payload.state === 'gone' || (payload.state === 'unreadable' && !listed.length)) {
      await checkGetEnabled(name)
      throw new CoreError('MESSAGE_GONE', `No Message ${id} on ${name}`)
    }
    // It may have been taken between the two, leaving its payload alone read.
    const { format, correlationId } = listed[0] ?? {}
    const contentType = payload.state === 'read' ? payload.answer.headers['content-type'] : undefined
    return {
      properties: {
        id,
        ...(correlationId && { correlationId }),
        ...(format?.trim() && { format: format.trim() }),
        ...(payload.state === 'read' && propertiesIn(payload.answer.headers, Date.now()))
      },
      payload: payload.state === 'read' ? { state: 'read', bytes: payload.answer.body, ...(contentType && { contentType }) } : payload,
      ...(listed.length > 1 && { idShared: true })
    }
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
    capabilities: { peek: true, follow: false, queueDepth: true, messageTime: false },
    // mqweb gives every queue at once.
    listPage: createQueueTree(readQueues, pageSize),
    peek,
    peekDetails,
    readMessage,
    close: http.close
  }
}
