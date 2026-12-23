// Requests to a broker's HTTP management API (mqweb, SEMP), shared by the Message Source Types read through one: signing
// in with a password or a client certificate, over the Source's own trust and proxy settings.

import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { CoreError } from './core-error'
import { networkAgents, type ClientCertificate, type NetworkSettings } from './network-agents'
import { certificateCodes } from './network-errors'

/** How long a broker may go quiet before it's given up on. */
const timeout = 60_000

/** The most an answer's headers may hold, in bytes: mqweb tells a Message's user properties in them, past Node's own 16 KB. */
const maxHeaderSize = 1024 * 1024

/** What reaching a broker's HTTP API takes: a Source's settings, with its secrets and files read in. */
export interface BrokerHttpTarget extends Omit<NetworkSettings, 'clientCertificate'> {
  /** The API's address, a URL without a trailing '/'. */
  host: string
  signIn: { user: string; password: string } | { certificate: ClientCertificate }
}

/** What a broker answered a request with. */
export interface Answer {
  status: number
  /** By name, in lower case. */
  headers: IncomingHttpHeaders
  /** Its body, or as much of it as was asked for. */
  body: Buffer
  /** How long its whole body is, in bytes. */
  length: number
}

export interface BrokerRequest {
  /** Sent as JSON in a POST; a GET without it. */
  json?: object
  headers?: Record<string, string>
  /** Reads no more of a long answer than its first `head` bytes take. */
  head?: number
}

/** A failure to reach a broker at all, by the code Node gives, as a CoreError. */
function reachError(error: NodeJS.ErrnoException, { host, signIn }: BrokerHttpTarget): CoreError {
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
  return { status: response.statusCode ?? 500, headers: response.headers, body: Buffer.concat(chunks), length: read < said ? said : read }
}

/** The JSON object an answer holds; undefined for anything else, like a web page. */
export function objectOf({ body }: Answer): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(body.toString())
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

/** Sends a broker's HTTP API requests, keeping connections open between them until closed. */
export function createBrokerHttp(target: BrokerHttpTarget) {
  const { host, signIn, verifyTls, caBundle, proxyUrl } = target
  const secure = host.startsWith('https:')
  const agents = networkAgents({ verifyTls, proxyUrl, ...(caBundle !== undefined && { caBundle }), ...('certificate' in signIn && { clientCertificate: signIn.certificate }) })
  const signInHeaders = 'user' in signIn ? { authorization: `Basic ${Buffer.from(`${signIn.user}:${signIn.password}`).toString('base64')}` } : {}
  return {
    /** Asks for `path`, which starts with a '/', under the API's address. Fails only when no answer comes. */
    request(path: string, { json, headers = {}, head }: BrokerRequest = {}) {
      const body = json && JSON.stringify(json)
      const sentHeaders = {
        accept: 'application/json',
        ...signInHeaders,
        ...headers,
        ...(body && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) })
      }
      return new Promise<Answer>((resolve, reject) => {
        const fail = (error: Error) => reject(reachError(error, target))
        const options = { method: body ? 'POST' : 'GET', headers: sentHeaders, timeout, maxHeaderSize }
        const onResponse = (response: IncomingMessage) => void answerOf(response, head).then(resolve, fail)
        const url = `${host}${path}`
        const sent = secure ? httpsRequest(url, { ...options, agent: agents.httpsAgent }, onResponse) : httpRequest(url, { ...options, agent: agents.httpAgent }, onResponse)
        sent.on('error', fail)
        sent.on('timeout', () => sent.destroy(new Error(`no answer in ${timeout / 1000} s`)))
        sent.end(body)
      })
    },
    close() {
      agents.httpAgent.destroy()
      agents.httpsAgent.destroy()
    }
  }
}
