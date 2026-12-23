// Test support: a stand-in for IBM MQ's mqweb server, in the test process, over plain HTTP: just enough of its
// administrative REST API to list a queue manager's queues and tell which is its Dead-letter Queue, answering as MQ
// 9.4.2's does (its replies were copied from one). It records every request, so tests can check nothing but reads is ever
// asked for. It runs anywhere, with no broker; CI also runs the tests against a real one (see tests/mq/broker.sh).

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface TestMqQueue {
  name: string
  /** `local` unless given. */
  type?: 'local' | 'alias' | 'remote' | 'model'
  /** How many messages are waiting on a local queue; 0 unless given. */
  depth?: number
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
  /** Every request, in order. */
  requests: { method: string; path: string; body: string }[]
  close(): Promise<void>
}

/** Whether a request reads only: a GET, or an MQSC command that displays. */
export const isMqRead = ({ method, body }: TestMqweb['requests'][number]) =>
  method === 'GET' || (method === 'POST' && (JSON.parse(body) as { type?: string; command?: string }).type === 'runCommandJSON' && (JSON.parse(body) as { command?: string }).command === 'display')

export async function startTestMqweb({ queueManager = 'QM1', queues = [], deadLetterQueue = '', basicAuth = true }: TestMqwebOptions = {}): Promise<TestMqweb> {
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

  const queueJson = ({ name, type = 'local', depth = 0, target = '', targetType = 'queue' }: TestMqQueue, asked: URLSearchParams) => ({
    name,
    type,
    ...(type === 'local' && asked.get('status') === 'status.currentDepth' && { status: { currentDepth: depth } }),
    ...(type === 'alias' && { alias: { targetName: target, ...(asked.get('attributes')?.includes('alias.targetType') && { targetType }) } })
  })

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
    const [, askedOf, what] = /^\/ibmmq\/rest\/v1\/admin\/(?:action\/)?qmgr\/([^/]+)\/(queue|mqsc)$/.exec(pathname) ?? []
    if (!askedOf || (what === 'mqsc') !== pathname.includes('/action/')) {
      return fail(response, { status: 404, msgId: 'MQWB0116E', message: 'The URI cannot be invoked as it does not correspond to an existing REST interface.' })
    }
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
    send(response, 200, { queue: server.queues.map((queue) => queueJson(queue, searchParams)) })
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
