// Test support: a stand-in for IBM MQ's mqweb server, in the test process, over plain HTTP: just enough of its
// administrative REST API to list a queue manager's queues and tell which is its Dead-letter Queue, and of its messaging
// REST API to browse their messages, answering as MQ 9.4.2's does (its replies were copied from one). It records every request, so tests can check nothing but reads is ever
// asked for. It runs anywhere, with no broker; CI also runs the tests against a real one (see tests/mq/broker.sh).

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/** A message on a queue: text, unless its format says otherwise. */
export interface TestMqMessage {
  payload: string | Uint8Array
  /** What it's sent as; `text/plain;charset=utf-8`, the only thing mqweb itself ever sends, unless given. */
  contentType?: string
  /** Made up unless given. */
  id?: string
  /** `MQSTR`, text, unless given; mqweb can read no other. */
  format?: string
  correlationId?: string
  /** As mqweb gives it, e.g. `REPLIES@QM1`; none unless given. */
  replyTo?: string
  /** 0 unless given. */
  priority?: number
  /** How many milliseconds are left before it expires; it never does unless given. */
  expiry?: number
  persistent?: boolean
  /** Its user properties as version 3 of the API writes them, e.g. `tenant;"eu";string,version;3;integer`; none unless given. */
  usr?: string
  /** How many times it has been backed out, which mqweb never tells; 0 unless given. */
  backouts?: number
}

export interface TestMqQueue {
  name: string
  /** `local` unless given. */
  type?: 'local' | 'alias' | 'remote' | 'model'
  /** How many messages are waiting on a local queue, when that's all a test needs of them; as many as `messages` unless given. */
  depth?: number
  /** The messages waiting on a local queue, in delivery order; none unless given. */
  messages?: TestMqMessage[]
  /** GET(DISABLED): it lets nothing read its messages, which mqweb doesn't say when browsing it. */
  inhibitGet?: boolean
  /** What an alias queue stands for. */
  target?: string
  /** What kind of thing that is; `queue` unless given. */
  targetType?: 'queue' | 'topic'
}

/** A reply mqweb fails with: its HTTP status, and the error it names, if it's one of mqweb's own. */
export interface TestMqFailure {
  status: number
  msgId?: string
  message?: string
  reasonCode?: number
}

export interface TestMqwebOptions {
  /** `QM1` unless given. */
  queueManager?: string
  queues?: TestMqQueue[]
  /** The queue manager's DEADQ; none, as MQ says it, unless given. */
  deadLetterQueue?: string
  /** Whether it asks for a username and password (`mquser`, `passw0rd`), rather than leaving signing in to a TLS front; it does unless told. */
  basicAuth?: boolean
  /** The version of MQ it comes with; `9.4.2.0` unless given. Before 9.1.3 it can't browse, before 9.1.5 its API has no version 2, and before 9.3.0 no version 3. */
  version?: string
}

export interface TestMqweb {
  /** e.g. `http://127.0.0.1:41234`. */
  url: string
  port: number
  user: string
  password: string
  /** Its queues, to change as a test goes on. */
  queues: TestMqQueue[]
  /** While set, every signed-in request for queues fails with it. */
  failing?: TestMqFailure
  /** While set, every signed-in MQSC command fails with it. */
  failingMqsc?: TestMqFailure
  /** While set, every signed-in request to browse messages fails with it. */
  failingMessaging?: TestMqFailure
  /** While set, asking which version it is fails with it. */
  failingVersion?: TestMqFailure
  /** Every request, in order. */
  requests: { method: string; path: string; body: string }[]
  close(): Promise<void>
}

/** Whether a request reads only: a GET, or an MQSC command that displays. */
export const isMqRead = ({ method, body }: TestMqweb['requests'][number]) =>
  method === 'GET' || (method === 'POST' && (JSON.parse(body) as { type?: string; command?: string }).type === 'runCommandJSON' && (JSON.parse(body) as { command?: string }).command === 'display')

export async function startTestMqweb({ queueManager = 'QM1', queues = [], deadLetterQueue = '', basicAuth = true, version = '9.4.2.0' }: TestMqwebOptions = {}): Promise<TestMqweb> {
  const user = 'mquser'
  const password = 'passw0rd'
  const requests: TestMqweb['requests'] = []

  const send = (response: ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  }
  const fail = (response: ServerResponse, { status, msgId, message = '', reasonCode = 0 }: TestMqFailure) => {
    if (!msgId) return response.writeHead(status, { 'content-type': 'text/html' }).end('<html><body><h1>Not mqweb</h1></body></html>')
    send(response, status, { error: [{ msgId, action: 'Resubmit the request.', completionCode: 0, reasonCode, type: 'rest', message: `${msgId}: ${message}`, explanation: 'It failed.' }] })
  }

  const queueJson = ({ name, type = 'local', messages = [], depth = messages.length, target = '', targetType = 'queue', inhibitGet = false }: TestMqQueue, asked: URLSearchParams) => ({
    name,
    type,
    ...(type === 'local' && asked.get('status') === 'status.currentDepth' && { status: { currentDepth: depth } }),
    ...(type === 'alias' && { alias: { targetName: target, ...(asked.get('attributes')?.includes('alias.targetType') && { targetType }) } }),
    ...(asked.get('attributes')?.includes('general.inhibitGet') && { general: { inhibitGet } })
  })

  const noInterface: TestMqFailure = { status: 404, msgId: 'MQWB0116E', message: 'The URI cannot be invoked as it does not correspond to an existing REST interface.' }
  const noQueue = (name: string): TestMqFailure => ({ status: 404, msgId: 'MQWB0037E', message: `Cannot find the queue '${name}'.`, reasonCode: 2085 })
  const isBefore = (minor: number, fix: number) => {
    const [major = 0, itsMinor = 0, itsFix = 0] = version.split('.').map(Number)
    return major < 9 || (major === 9 && (itsMinor < minor || (itsMinor === minor && itsFix < fix)))
  }

  /** Answers a request of the messaging REST API: a list of a queue's messages, or one browsed by its ID. */
  const browse = (response: ServerResponse, api: string, name: string, what: string, asked: URLSearchParams) => {
    if (isBefore(1, 3) || (api !== 'v1' && isBefore(1, 5)) || (api === 'v3' && isBefore(3, 0))) return fail(response, noInterface)
    if (server.failingMessaging) return fail(response, server.failingMessaging)
    const asNamed = server.queues.find((queue) => queue.name === name)
    if (!asNamed) return fail(response, noQueue(name))
    const queue = asNamed.type === 'alias' && asNamed.targetType !== 'topic' ? server.queues.find((other) => other.name === asNamed.target) : asNamed
    if (!queue || (queue.type ?? 'local') !== 'local') return fail(response, { status: 400, msgId: 'MQWB0312E', message: `The queue type '${name}' is unsupported for this type of request.`, reasonCode: 2045 })
    const waiting = asNamed.inhibitGet || queue.inhibitGet ? [] : (queue.messages ?? [])
    // Version 3 writes IDs with a prefix, and takes them only so.
    const prefix = api === 'v3' ? 'ID:' : ''
    const askedId = asked.get('messageId')
    if (askedId !== null && !askedId.startsWith(prefix)) return fail(response, { status: 400, msgId: 'MQWB0300E', message: `The message ID '${askedId}' is invalid.` })
    const withId = waiting.filter((message) => askedId === null || prefix + idOf(message) === askedId)
    if (what === 'messagelist') {
      const limit = Number(asked.get('limit') ?? 10)
      const listed = withId.slice(0, limit).map((message) => ({ format: message.format ?? 'MQSTR', messageId: prefix + idOf(message), ...(message.correlationId && { correlationId: prefix + message.correlationId }) }))
      return send(response, 200, { messages: listed })
    }
    const [message] = withId
    if (!message) return response.writeHead(204, { 'content-type': 'text/plain; charset=utf-8' }).end()
    if ((message.format ?? 'MQSTR') !== 'MQSTR') return fail(response, { status: 501, msgId: 'MQWB0309E', message: 'The received or browsed message type is unsupported by the mqweb server.' })
    const payload = Buffer.from(message.payload)
    response
      .writeHead(200, {
        'content-type': message.contentType ?? 'text/plain;charset=utf-8',
        'content-length': payload.length,
        'ibm-mq-md-messageid': prefix + idOf(message),
        'ibm-mq-md-expiry': message.expiry ?? 'unlimited',
        'ibm-mq-md-persistence': message.persistent ? 'persistent' : 'nonPersistent',
        ...(message.correlationId && { 'ibm-mq-md-correlationid': prefix + message.correlationId }),
        ...(message.replyTo && { 'ibm-mq-md-replyto': message.replyTo }),
        ...(api === 'v3' && { 'ibm-mq-md-priority': message.priority ?? 0, ...(message.usr && { 'ibm-mq-usr': message.usr }) })
      })
      .end(payload)
  }

  // Every ID a queue manager makes starts with the same 16 bytes.
  const ids = new Map<TestMqMessage, string>()
  const idOf = (message: TestMqMessage) => {
    const id = message.id ?? ids.get(message) ?? `414d5120514d31202020202020202020${(ids.size + 1).toString(16).padStart(16, '0')}`
    ids.set(message, id)
    return id
  }

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const { method = 'GET', url: path = '/' } = request
    requests.push({ method, path, body: Buffer.concat(chunks).toString() })
    const { pathname, searchParams } = new URL(path, 'http://mqweb')
    if (!pathname.startsWith('/ibmmq/rest/')) return fail(response, { status: 404 })
    if (basicAuth) {
      const { authorization } = request.headers
      if (!authorization) return fail(response, { status: 401, msgId: 'MQWB0104E', message: `The REST API request to '${path}' is not authenticated.` })
      if (authorization !== `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`) {
        return fail(response, { status: 401, msgId: 'MQWB0105E', message: 'HTTP basic authentication failed.' })
      }
    }
    const [, api, itsQmgr, browsed, browsing] = /^\/ibmmq\/rest\/(v[123])\/messaging\/qmgr\/([^/]+)\/queue\/([^/]+)\/(messagelist|message)$/.exec(pathname) ?? []
    if (api && browsed && browsing && itsQmgr === queueManager && method === 'GET') return browse(response, api, decodeURIComponent(browsed), browsing, searchParams)
    if (pathname === '/ibmmq/rest/v1/admin/installation') {
      return server.failingVersion ? fail(response, server.failingVersion) : send(response, 200, { installation: [{ name: 'Installation1', version, platform: 'unix' }] })
    }
    const [, askedOf, what, one] = /^\/ibmmq\/rest\/v1\/admin\/(?:action\/)?qmgr\/([^/]+)\/(queue|mqsc)(?:\/([^/]+))?$/.exec(pathname) ?? []
    if (!askedOf || (what === 'mqsc') !== pathname.includes('/action/')) return fail(response, noInterface)
    if (what === 'mqsc' && !('ibm-mq-rest-csrf-token' in request.headers)) return fail(response, { status: 403, msgId: 'MQWB0108E', message: 'No CSRF token.' })
    const failure = what === 'mqsc' ? server.failingMqsc : server.failing
    if (failure) return fail(response, failure)
    if (askedOf !== queueManager) {
      return fail(response, { status: 404, msgId: 'MQWB0009E', message: `Could not query the queue manager '${askedOf}'.`, reasonCode: 2058 })
    }
    if (what === 'mqsc') {
      const parameters = { qmname: queueManager, deadq: deadLetterQueue }
      return send(response, 200, { commandResponse: [{ completionCode: 0, reasonCode: 0, parameters }], overallReasonCode: 0, overallCompletionCode: 0 })
    }
    const named = one === undefined ? undefined : decodeURIComponent(one)
    const asked = server.queues.filter((queue) => named === undefined || queue.name === named)
    if (named !== undefined && !asked.length) return fail(response, noQueue(named))
    send(response, 200, { queue: asked.map((queue) => queueJson(queue, searchParams)) })
  }

  const http = createServer((request, response) => void handle(request, response))
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const { port } = http.address() as AddressInfo
  const server: TestMqweb = {
    url: `http://127.0.0.1:${port}`,
    port,
    user,
    password,
    queues,
    requests,
    close: () =>
      new Promise((resolve) => {
        http.closeAllConnections()
        http.close(() => resolve())
      })
  }
  return server
}
