// Test support: a stand-in for a Solace broker's SEMP v2 monitor API, in the test process, over plain HTTP: just enough
// of it to look a Message VPN up and list its queues a page at a time, answering as PubSub+ 10.26's does (its replies
// were copied from one). It records every request, so tests can check nothing but reads is ever asked for. It runs
// anywhere, with no broker; CI also runs the tests against a real one (see tests/solace/broker.sh).

import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface TestSempQueue {
  name: string
  /** How many messages are waiting on it; none unless given. */
  depth?: number
  /** The queue its failed messages move to; `#DEAD_MSG_QUEUE`, as the broker has it, unless given. */
  deadMsgQueue?: string
  /** It outlives the client that made it; it does unless told. */
  durable?: boolean
}

/** A reply SEMP fails with: its HTTP status, and the error it names, if it's one of SEMP's own. */
export interface TestSempFailure {
  status: number
  error?: { code: number; status: string; description: string }
}

export interface TestSempOptions {
  /** `default` unless given. */
  messageVpn?: string
  queues?: TestSempQueue[]
  /** Whether it asks for a username and password (`viewer`, `passw0rd`), rather than leaving signing in to a TLS front; it does unless told. */
  basicAuth?: boolean
}

export interface TestSemp {
  /** e.g. `http://127.0.0.1:41234`. */
  url: string
  port: number
  user: string
  password: string
  /** Its queues, to change as a test goes on. */
  queues: TestSempQueue[]
  /** While set, every signed-in request fails with it. */
  failing?: TestSempFailure
  /** Every request, in order. */
  requests: { method: string; path: string }[]
  close(): Promise<void>
}

/** What a management user with no access to the Message VPN is told, whether or not there's such a VPN. */
export const sempUnauthorized: TestSempFailure = {
  status: 400,
  error: { code: 72, status: 'UNAUTHORIZED', description: 'Problem with GET: Command prohibited due to Authorization Access Level.' }
}

export async function startTestSemp({ messageVpn = 'default', queues = [], basicAuth = true }: TestSempOptions = {}): Promise<TestSemp> {
  const user = 'viewer'
  const password = 'passw0rd'
  const requests: TestSemp['requests'] = []

  const send = (response: ServerResponse, status: number, body: { meta?: object; [key: string]: unknown }) => {
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ ...body, meta: { ...body.meta, responseCode: status } }))
  }
  const fail = (response: ServerResponse, { status, error }: TestSempFailure) => {
    if (error) return send(response, status, { meta: { error } })
    response.writeHead(status, { 'content-type': 'text/html' }).end('<html><body><h1>Not SEMP</h1></body></html>')
  }

  const listQueues = (response: ServerResponse, pathname: string, asked: URLSearchParams) => {
    const count = Number(asked.get('count') ?? 10)
    const select = asked.get('select') ?? ''
    const from = Number(asked.get('cursor') ?? 0)
    const all = server.queues.toSorted((a, b) => (a.name < b.name ? -1 : 1))
    const page = all.slice(from, from + count)
    const chosen = select.split(',')
    // The address the broker knows itself by, which needn't be one it can be reached at from here.
    const nextPageUri = `http://broker.internal:8080${pathname}?cursor=${from + count}&count=${count}&select=${select}`
    send(response, 200, {
      data: page.map(({ name, durable = true, deadMsgQueue = '#DEAD_MSG_QUEUE' }) =>
        Object.fromEntries(Object.entries({ deadMsgQueue, durable, queueName: name }).filter(([key]) => chosen.includes(key)))
      ),
      collections: page.map(({ depth = 0 }) => (chosen.includes('msgs') ? { msgs: { count: depth } } : {})),
      links: page.map(() => ({})),
      meta: { count: all.length, ...(from + count < all.length && { paging: { cursorQuery: '<rpc/>', nextPageUri } }) }
    })
  }

  const http = createServer((request, response) => {
    const { method = 'GET', url: path = '/' } = request
    requests.push({ method, path })
    const { pathname, searchParams } = new URL(path, 'http://semp')
    if (!pathname.startsWith('/SEMP/v2/')) return fail(response, { status: 404 })
    if (basicAuth && request.headers.authorization !== `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`) {
      return fail(response, { status: 401, error: { code: 72, status: 'UNAUTHORIZED', description: 'Authorization failed' } })
    }
    if (server.failing) return fail(response, server.failing)
    const [, askedOf, under, one] = /^\/SEMP\/v2\/monitor\/msgVpns\/([^/]+)(\/queues(?:\/([^/]+))?)?$/.exec(pathname) ?? []
    if (askedOf === undefined) return fail(response, { status: 400, error: { code: 535, status: 'INVALID_PATH', description: `No paths found for ${pathname}` } })
    const vpn = decodeURIComponent(askedOf)
    if (one !== undefined) {
      const queue = vpn === messageVpn ? server.queues.find(({ name }) => name === decodeURIComponent(one)) : undefined
      if (!queue) return fail(response, { status: 400, error: { code: 6, status: 'NOT_FOUND', description: `Could not find match for queue ${one}` } })
      return send(response, 200, { data: {}, collections: { msgs: { count: queue.depth ?? 0 } }, links: {} })
    }
    // As the broker does: a Message VPN it doesn't have has no queues, and it's only an error to ask for the VPN itself.
    if (under) return vpn === messageVpn ? listQueues(response, pathname, searchParams) : send(response, 200, { data: [], collections: [], links: [] })
    if (vpn !== messageVpn) return fail(response, { status: 400, error: { code: 6, status: 'NOT_FOUND', description: `Could not find match for msgVpn ${vpn}` } })
    send(response, 200, { data: { msgVpnName: vpn }, collections: {}, links: {} })
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const { port } = http.address() as AddressInfo
  const server: TestSemp = {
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
