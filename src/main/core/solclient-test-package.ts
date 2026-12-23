// Test support: a stand-in for the `solclientjs` a user installs, written to a folder as `npm i solclientjs` leaves the real
// one, for Settings to point at: just enough of it to sign in to one Message VPN and browse its queues, answering as the
// real one does with PubSub+ 10.26. What its broker holds is a file beside it, read afresh each time, so that it works from
// another process too (the app's, or VS Code's), and a test can change it. It notes every call that would take a
// Message. The real client is tested against a real broker (see tests/solace/broker.sh).

import { existsSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface TestSolaceMessage {
  id: string
  /** Text makes a text Message; bytes, a binary one. */
  payload: string | Uint8Array
  contentType?: string
  time?: number
  correlationId?: string
  applicationMessageId?: string
  replyTo?: string
  priority?: number
  expiresAt?: number
  redelivered?: boolean
  /** Told only by a queue that counts them. */
  deliveries?: number
  userProperties?: Record<string, string>
}

export interface TestSolaceQueue {
  name: string
  messages?: TestSolaceMessage[]
  /** Set when the client username may not browse it. */
  forbidden?: boolean
}

export interface TestSolaceState {
  messageVpn?: string
  queues: TestSolaceQueue[]
  /** How long each Message takes to come, in milliseconds. */
  slowness?: number
  /** Ends the session as a Queue is next browsed, as a broker restarting does. */
  dropping?: boolean
  /** How many times it's too slow to answer a round trip. */
  timeouts?: number
  /** Set when the client username's profile doesn't let it receive guaranteed Messages. */
  directOnly?: boolean
}

/** The client username, and its password, that the stand-in's broker knows. */
export const testClientUser = { user: 'reader', password: 'passw0rd' }

const source = String.raw`
const { EventEmitter } = require('node:events')
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const read = () => JSON.parse(readFileSync(join(__dirname, 'broker.json'), 'utf8'))
const note = (file, line) => appendFileSync(join(__dirname, file), line + '\n')
const SessionEventCode = { UP_NOTICE: 0, DOWN_ERROR: 1, CONNECT_FAILED_ERROR: 2, PROPERTY_UPDATE_OK: 10, PROPERTY_UPDATE_ERROR: 11, DISCONNECTED: 14 }
const QueueBrowserEventName = { UP: 'up', DOWN: 'down', DOWN_ERROR: 'downError', CONNECT_FAILED_ERROR: 'connectFailedError', GM_DISABLED: 'disabled', MESSAGE: 'message' }
const ErrorSubcode = { TIMEOUT: 4, MESSAGE_VPN_NOT_ALLOWED: 5, LOGIN_FAILURE: 13, COMMUNICATION_ERROR: 25, CONNECTION_ERROR: 44, UNKNOWN_QUEUE_NAME: 114, PERMISSION_NOT_ALLOWED: 125 }

function messageOf(m) {
  const text = m.text !== undefined
  return {
    getType: () => (text ? 3 : 0),
    getBinaryAttachment: () => (text ? Buffer.from('\x1c' + m.text) : Buffer.from(m.bytes, 'base64')),
    getXmlContent: () => null,
    getSdtContainer: () => (text ? { getType: () => 10, getValue: () => m.text } : null),
    getHttpContentType: () => m.contentType ?? null,
    getReplicationGroupMessageId: () => ({ toString: () => m.id }),
    getGuaranteedMessageId: () => null,
    getApplicationMessageId: () => m.applicationMessageId ?? null,
    getCorrelationId: () => m.correlationId ?? null,
    getReplyTo: () => (m.replyTo ? { getName: () => m.replyTo } : null),
    getPriority: () => m.priority,
    getGMExpiration: () => m.expiresAt,
    getSenderTimestamp: () => m.time ?? null,
    getDeliveryMode: () => 1,
    getDeliveryCount() {
      if (m.deliveries === undefined) throw new Error('Endpoint does not report delivery count')
      return m.deliveries
    },
    isRedelivered: () => m.redelivered === true,
    getUserPropertyMap: () => m.userProperties ? { getKeys: () => Object.keys(m.userProperties), getField: (key) => ({ getType: () => 10, getValue: () => m.userProperties[key] }) } : null
  }
}

class Browser extends EventEmitter {
  constructor(session, { queueDescriptor }) { super(); this.session = session; this.queue = queueDescriptor.name }
  connect() {
    const broker = read()
    if (broker.directOnly) throw Object.assign(new Error('Consumer is not supported by the broker for this client'), { subcode: 2 })
    if (broker.dropping) {
      writeFileSync(join(__dirname, 'broker.json'), JSON.stringify({ ...broker, dropping: false }))
      return void setImmediate(() => this.session.emit(SessionEventCode.DOWN_ERROR, { infoStr: 'Connection reset by the broker', errorSubcode: 25 }))
    }
    const queue = broker.queues.find(({ name }) => name === this.queue)
    const refuse = (message, subcode) => setImmediate(() => this.emit('connectFailedError', { message, subcode }))
    if (!queue) return void refuse('Unknown Queue', 114)
    if (queue.forbidden) return void refuse('Permission Not Allowed', 125)
    this.session.send(() => this.emit('up'))
    // Taken in turn by the one connection, as everything the broker sends is.
    for (const message of queue.messages) this.session.send(() => this.over || this.emit('message', messageOf(message)), () => (this.over ? 0 : broker.slowness ?? 0))
  }
  disconnect() { this.over = true }
  removeMessageFromQueue() { note('taken', 'removeMessageFromQueue') }
}

class Session extends EventEmitter {
  constructor(properties) { super(); this.properties = properties; this.sent = Promise.resolve() }
  send(deliver, delay = () => 0) {
    this.sent = this.sent.then(() => new Promise((resolve) => setTimeout(resolve, delay()))).then(() => this.disposed || deliver())
  }
  connect() {
    const { vpnName, userName, password, ...rest } = this.properties
    note('sessions', JSON.stringify({ vpnName, userName, ...rest }))
    const refuse = (infoStr, errorSubcode) => setImmediate(() => this.emit(SessionEventCode.CONNECT_FAILED_ERROR, { infoStr, errorSubcode }))
    if (vpnName !== (read().messageVpn ?? 'default')) return void refuse('Message VPN Not Allowed', 5)
    if (rest.authenticationScheme === 'basic' && (userName !== 'reader' || password !== 'passw0rd')) return void refuse('Unauthorized', 13)
    this.send(() => this.emit(SessionEventCode.UP_NOTICE, {}))
  }
  updateProperty(property, value, timeout, correlationKey) {
    const { timeouts = 0, ...broker } = read()
    if (!timeouts) return void this.send(() => this.emit(SessionEventCode.PROPERTY_UPDATE_OK, { correlationKey }))
    writeFileSync(join(__dirname, 'broker.json'), JSON.stringify({ ...broker, timeouts: timeouts - 1 }))
    // The real one doesn't say which question went unanswered.
    this.send(() => this.emit(SessionEventCode.PROPERTY_UPDATE_ERROR, { correlationKey: null, errorSubcode: 4, infoStr: 'Update property timeout' }))
  }
  createQueueBrowser(properties) { return new Browser(this, properties) }
  createMessageConsumer() { note('taken', 'createMessageConsumer'); return new EventEmitter() }
  disconnect() { setImmediate(() => this.emit(SessionEventCode.DISCONNECTED, {})) }
  dispose() { this.disposed = true }
}

module.exports = {
  Version: { version: '10.18.0', summary: 'SolclientJS, 10.18.0, RELEASE', target: { node: true } },
  SolclientFactory: { init() { note('inits', 'init') }, createSession: (properties) => new Session(properties) },
  SolclientFactoryProperties: class {},
  SolclientFactoryProfiles: { version10: {} },
  LogLevel: { FATAL: 0 },
  SessionEventCode,
  QueueBrowserEventName,
  MutableSessionProperty: { CLIENT_DESCRIPTION: 2 },
  AuthenticationScheme: { BASIC: 'basic', CLIENT_CERTIFICATE: 'certificate' },
  QueueType: { QUEUE: 'QUEUE' },
  MessageType: { BINARY: 0, MAP: 1, STREAM: 2, TEXT: 3 },
  MessageDeliveryModeType: { DIRECT: 0, PERSISTENT: 1 },
  SDTFieldType: { STRING: 10 },
  ErrorSubcode
}
`

/** Installs the stand-in in `folder`, as `npm i solclientjs` run there would, its broker holding `state`. */
export async function installTestSolclient(folder: string, state: TestSolaceState) {
  const dir = join(folder, 'node_modules', 'solclientjs')
  const hold = async ({ queues, ...rest }: TestSolaceState) => {
    const held = queues.map(({ messages = [], ...queue }) => ({
      ...queue,
      messages: messages.map(({ payload, ...message }) => ({ ...message, ...(typeof payload === 'string' ? { text: payload } : { bytes: Buffer.from(payload).toString('base64') }) }))
    }))
    await writeFile(join(dir, 'broker.json'), JSON.stringify({ ...rest, queues: held }))
  }
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'solclientjs', version: '10.18.0', main: './index.js' }))
  await writeFile(join(dir, 'index.js'), source)
  await hold(state)
  const notes = (file: string) => (existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8').trim().split('\n') : [])
  return {
    /** The folder it was installed in, and its own. */
    folder,
    dir,
    /** Changes what its broker holds. */
    hold,
    /** Every call that would have taken a Message: none, ever (ADR 0011). */
    taken: () => notes('taken'),
    /** What each session was made with, but its password. */
    sessions: () => notes('sessions').map((line) => JSON.parse(line) as Record<string, unknown>)
  }
}
