// Peeks the queues of a Solace Message VPN with Solace's own client (solclient.ts), signed in as a client username, over
// one session kept open between Peeks. Only ever through a queue browser, which leaves every Message where it is and
// needs no more than the queue's `read-only` permission: never through a consumer, whose Messages are taken (ADR 0011).

import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getCACertificates } from 'node:tls'
import type { MessageProperties, UserProperty } from '@shared/core-api'
import { CoreError } from './core-error'
import type { Solclient, SolaceBrowser, SolaceEvent, SolaceField, SolaceMessage, SolaceSession } from './solclient'

/** What signing in to a Message VPN to Peek takes: a Source's settings, with its secrets read in. */
export interface SolaceMessagingTarget {
  /** The broker's messaging address, like `tcps://solace.internal:55443`. */
  host: string
  messageVpn: string
  signIn: { user: string; password: string } | { certFile: string; keyFile: string; passphrase?: string; pkcs12: boolean }
  verifyTls: boolean
  /** PEM CA certificates to trust as well as Node's own and the OS trust store. */
  caBundle?: string
}

/** A Message as it was Peeked. */
export interface SolaceRead {
  properties: MessageProperties
  bytes: Uint8Array
  contentType?: string
}

/** How long the broker may take to connect, or to answer, in milliseconds. */
const timeout = 15_000

/** How long a browser goes without a Message before the broker is asked whether there are more, in milliseconds. */
const quiet = 250

/** The most Messages a browser may be sent ahead, which is the most the client takes. */
const maxWindow = 255

/** The name one of the client's enums, which map only from names, has for a value. */
const nameIn = (names: Record<string, unknown>, value: unknown) => Object.keys(names).find((name) => names[name] === value)

/** The error by its name in the client's ErrorSubcode. */
const nameOf = (client: Solclient, { errorSubcode, subcode }: SolaceEvent) => nameIn(client.ErrorSubcode, errorSubcode ?? subcode)

const describe = ({ infoStr, message }: SolaceEvent) => (infoStr || message || 'no reason given').trim()

/** A failure to sign in, as a CoreError. */
function signInError(client: Solclient, event: SolaceEvent, { host, messageVpn, signIn }: SolaceMessagingTarget): CoreError {
  const message = describe(event)
  switch (nameOf(client, event)) {
    case 'LOGIN_FAILURE':
    case 'CLIENT_USERNAME_IS_SHUTDOWN':
    case 'CLIENT_ACL_DENIED':
    case 'BASIC_AUTHENTICATION_IS_SHUTDOWN':
    case 'CLIENT_CERTIFICATE_AUTHENTICATION_IS_SHUTDOWN':
      return new CoreError('SOLACE_SIGN_IN_REFUSED', message)
    case 'MESSAGE_VPN_NOT_ALLOWED':
      return new CoreError('MESSAGE_VPN_NOT_FOUND', `${messageVpn}: ${message}`)
    case 'PROTOCOL_ERROR':
      return new CoreError('NOT_SOLACE_MESSAGING', `${host}: ${message}`)
    case 'FAILED_LOADING_CERTIFICATE_AND_KEY':
      return new CoreError('CERTIFICATE_UNREADABLE', message)
  }
  // Node's own words are all that tells what went wrong with TLS.
  if (/self.signed|unable to (verify|get)|certificate has expired|not yet valid|altnames|certificate revoked/i.test(message)) {
    return new CoreError('CERTIFICATE_UNTRUSTED', `${host}: ${message}`)
  }
  if (/SSL routines|EPROTO|ssl3|tlsv1|\balert\b/i.test(message)) {
    const why = !/alert/i.test(message) ? 'it may not be serving TLS there' : 'user' in signIn ? 'it may want a client certificate' : 'it may not trust the client certificate'
    return new CoreError('TLS_FAILED', `${host} refused the TLS connection; ${why} (${message})`)
  }
  return new CoreError('UNREACHABLE', `${host}: ${message}`)
}

/** A failure to browse a queue, told by an event or thrown, as a CoreError. */
function browseError(client: Solclient, event: SolaceEvent, queue: string): CoreError {
  if (event instanceof CoreError) return event
  const message = describe(event)
  // Thrown before the broker is asked, with a subcode that says only that it can't be done.
  if (/not supported by the broker for this client/i.test(message)) return new CoreError('SOLACE_GUARANTEED_REQUIRED', `${queue}: ${message}`)
  switch (nameOf(client, event)) {
    case 'UNKNOWN_QUEUE_NAME':
    case 'QUEUE_NOT_FOUND':
    case 'INVALID_QUEUE_NAME':
      return new CoreError('NOT_FOUND', `${queue}: ${message}`)
    case 'PERMISSION_NOT_ALLOWED':
      return new CoreError('SOLACE_PEEK_NOT_PERMITTED', `${queue}: ${message}`)
    case 'QUEUE_SHUTDOWN':
      return new CoreError('QUEUE_PEEKING_DISABLED', `${queue}: ${message}`)
    case 'PARTITIONED_QUEUE_BROWSING_NOT_SUPPORTED':
      return new CoreError('SOLACE_QUEUE_PARTITIONED', `${queue}: ${message}`)
    default:
      return new CoreError('UNKNOWN', `${queue}: ${message}`)
  }
}

/** Text the client holds a byte to a character. */
const bytesIn = (content: Uint8Array | string) => (typeof content === 'string' ? Buffer.from(content, 'latin1') : content)

/** A user property's value, written out. */
function written(value: unknown): string {
  if (value instanceof Uint8Array) return Buffer.from(value).toString('hex')
  if (typeof value === 'object' && value !== null && 'getName' in value) return (value as { getName(): string }).getName()
  return String(value)
}

/** What a Message's payload is: a text Message's text, not the encoding it's sent in, or else its bytes as they were sent. */
function payloadOf(client: Solclient, message: SolaceMessage): Pick<SolaceRead, 'bytes' | 'contentType'> {
  const contentType = message.getHttpContentType() || undefined
  const text = message.getType() === client.MessageType.TEXT ? message.getSdtContainer()?.getValue() : undefined
  if (typeof text === 'string') return { bytes: Buffer.from(text), contentType: contentType ?? 'text/plain' }
  const attached = message.getBinaryAttachment()
  const bytes = bytesIn(attached?.length ? attached : (message.getXmlContent() ?? ''))
  return { bytes, ...(contentType !== undefined && { contentType }) }
}

/** A Message's ID: the one that's the same on every broker holding a copy, or from an older broker, the one it alone gave it. */
const idOf = (message: SolaceMessage) => String(message.getReplicationGroupMessageId() ?? message.getGuaranteedMessageId() ?? '')

/** How many times a Message came back, as far as the broker says: only a queue set to count its deliveries has the number. */
function redeliveriesOf(message: SolaceMessage) {
  if (!message.isRedelivered()) return 0
  try {
    const deliveries = message.getDeliveryCount()
    return deliveries === undefined ? undefined : Math.max(deliveries - 1, 1)
  } catch {
    return undefined
  }
}

function userPropertiesOf(client: Solclient, message: SolaceMessage): UserProperty[] {
  const map = message.getUserPropertyMap()
  if (!map) return []
  return map.getKeys().map((name) => {
    const field: SolaceField = map.getField(name)
    const type = nameIn(client.SDTFieldType, field.getType())
    return { name, value: written(field.getValue()), ...(type !== undefined && { type: type.toLowerCase().replace(/type$/, '') }) }
  })
}

/** All a Message says, read out of the client's own. */
export function readOf(client: Solclient, message: SolaceMessage): SolaceRead {
  const correlationId = message.getCorrelationId()
  const applicationMessageId = message.getApplicationMessageId()
  const replyTo = message.getReplyTo()?.getName()
  const priority = message.getPriority()
  const expiresAt = message.getGMExpiration()
  const time = message.getSenderTimestamp()
  const redeliveryCount = redeliveriesOf(message)
  const format = nameIn(client.MessageType, message.getType())
  const userProperties = userPropertiesOf(client, message)
  return {
    properties: {
      id: idOf(message),
      ...(applicationMessageId && { applicationMessageId }),
      ...(correlationId && { correlationId }),
      ...(replyTo && { replyTo }),
      ...(typeof priority === 'number' && { priority }),
      // None is told as 0, or not at all: a queue may still drop it for its own limit.
      ...(expiresAt && { expiresAt }),
      persistent: message.getDeliveryMode() !== client.MessageDeliveryModeType.DIRECT,
      ...(redeliveryCount !== undefined && { redeliveryCount }),
      ...(time && { time }),
      ...(format && { format }),
      ...(userProperties.length && { userProperties })
    },
    ...payloadOf(client, message)
  }
}

/** Every CA certificate trusted, in a file of its own for as long as `run` takes: the client reads them only from files. */
async function withTrustStore<T>(caBundle: string | undefined, run: (path: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'polyscope-ca-'))
  try {
    const path = join(dir, 'ca.pem')
    await writeFile(path, [...new Set([...getCACertificates('default'), ...getCACertificates('system')]), ...(caBundle ? [caBundle] : [])].join('\n'))
    return await run(path)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Signs in as `read` says when first needed, and again after the connection drops, with the client `load` gives then. */
export function createSolaceMessaging(read: () => Promise<SolaceMessagingTarget>, load: () => Promise<Solclient>) {
  interface Live {
    host: string
    client: Solclient
    session: SolaceSession
    /** Told once, when the session is over, of why. */
    ended: Set<(error: CoreError) => void>
    /** Waiting for the broker to answer a round trip, by its key. */
    answers: Map<string, (timedOut: boolean) => void>
  }
  let live: Promise<Live> | undefined
  let closed = false

  const connect = async (client: Solclient, target: SolaceMessagingTarget, trustStore?: string): Promise<Live> => {
    const { host, messageVpn, signIn, verifyTls } = target
    const properties = {
      url: host,
      vpnName: messageVpn,
      // The one it makes up tells the broker's admins this machine's operating system and Node versions.
      clientName: `polyscope/${randomUUID()}`,
      applicationDescription: 'Polyscope',
      connectRetries: 0,
      reconnectRetries: 0,
      connectTimeoutInMsecs: timeout,
      sslValidateCertificate: verifyTls,
      ...(trustStore !== undefined && { sslTrustStores: [trustStore] }),
      ...('user' in signIn
        ? { authenticationScheme: client.AuthenticationScheme.BASIC, userName: signIn.user, password: signIn.password }
        : {
            authenticationScheme: client.AuthenticationScheme.CLIENT_CERTIFICATE,
            ...(signIn.pkcs12
              ? { sslPfx: signIn.certFile, sslPfxPassword: signIn.passphrase ?? '' }
              : { sslCertificate: signIn.certFile, sslPrivateKey: signIn.keyFile || signIn.certFile, ...(signIn.passphrase !== undefined && { sslPrivateKeyPassword: signIn.passphrase }) })
          })
    }
    return new Promise<Live>((resolve, reject) => {
      const events = client.SessionEventCode
      let session: SolaceSession
      const fail = (event: SolaceEvent) => reject(signInError(client, event, target))
      try {
        session = client.SolclientFactory.createSession(properties)
        const ended: Live['ended'] = new Set()
        const answers: Live['answers'] = new Map()
        let over = false
        const end = (event: SolaceEvent) => {
          if (over) return
          over = true
          live = undefined
          fail(event)
          const error = new CoreError('UNREACHABLE', `${host}: ${closed ? 'disconnected' : describe(event)}`)
          for (const tell of ended) tell(error)
          session.dispose()
        }
        const answered = (event: SolaceEvent) => answers.get(String(event.correlationKey))?.(false)
        session.on(events.UP_NOTICE, () => resolve({ host, client, session, ended, answers }))
        session.on(events.CONNECT_FAILED_ERROR, end)
        session.on(events.DOWN_ERROR, end)
        session.on(events.DISCONNECTED, end)
        session.on(events.PROPERTY_UPDATE_OK, answered)
        // Refused is an answer too. One that never came isn't, and doesn't say which it was, so they're all asked again.
        session.on(events.PROPERTY_UPDATE_ERROR, (event) => {
          if (nameOf(client, event) !== 'TIMEOUT') return answered(event)
          for (const tell of [...answers.values()]) tell(true)
        })
        session.connect()
      } catch (error) {
        fail(error as SolaceEvent)
      }
    })
  }

  const open = async () => {
    const [client, target] = [await load(), await read()]
    const secure = /^(tcps|https|wss):/.test(target.host) && target.verifyTls
    return secure ? withTrustStore(target.caBundle, (trustStore) => connect(client, target, trustStore)) : connect(client, target)
  }

  const signedIn = () => {
    if (closed) return Promise.reject(new CoreError('UNREACHABLE', 'The Source was disconnected'))
    if (live) return live
    const kept = open().then((made) => {
      // Closed while it was signing in.
      if (closed) made.session.disconnect()
      return made
    })
    live = kept
    kept.catch(() => {
      if (live === kept) live = undefined
    })
    return kept
  }

  return {
    /** Fails unless the user can sign in to the Message VPN. */
    async signIn() {
      await signedIn()
    },

    /**
     * Shows `visit` the Messages on `queue` from the first on, in delivery order, until it returns true or there are no more.
     * At most `ahead` are sent before they're asked for. Fails with NOT_FOUND for a queue that isn't there.
     */
    async browse(queue: string, ahead: number, visit: (message: SolaceRead) => boolean): Promise<void> {
      const { host, client, session, ended, answers } = await signedIn()
      const events = client.QueueBrowserEventName
      let browser: SolaceBrowser | undefined
      let timer: NodeJS.Timeout | undefined
      let onEnded: ((error: CoreError) => void) | undefined
      let key = ''
      try {
        await new Promise<void>((resolve, reject) => {
          let over = false
          const finish = (error?: Error) => {
            over = true
            if (error) reject(error)
            else resolve()
          }
          ended.add((onEnded = finish))
          /**
           * The client never says that there are no more. A large Message still coming looks the same as none, so once it
           * goes quiet, the broker is asked something it answers down the same connection, after whatever it was sending:
           * quiet again after that, it has no more. What's asked sets the session's own description, and nothing else.
           */
          let sinceAnswer = false
          const wait = () => {
            clearTimeout(timer)
            timer = setTimeout(() => {
              if (over) return
              if (sinceAnswer) return finish()
              // One of its own, so that a late answer to a question before isn't taken for this one's.
              key = randomUUID()
              answers.set(key, (timedOut) => {
                answers.delete(key)
                if (over) return
                sinceAnswer = !timedOut
                wait()
              })
              try {
                session.updateProperty(client.MutableSessionProperty.CLIENT_DESCRIPTION, 'Polyscope', timeout, key)
              } catch (error) {
                finish(new CoreError('UNREACHABLE', `${host}: ${describe(error as SolaceEvent)}`))
              }
            }, quiet)
          }
          const fail = (event: SolaceEvent) => finish(browseError(client, event, queue))
          try {
            browser = session.createQueueBrowser({
              queueDescriptor: { name: queue, type: client.QueueType.QUEUE, durable: true },
              connectAttempts: 1,
              windowSize: Math.min(Math.max(ahead, 1), maxWindow)
            })
            browser.on(events.UP, wait)
            browser.on(events.CONNECT_FAILED_ERROR, fail)
            browser.on(events.DOWN_ERROR, fail)
            browser.on(events.MESSAGE, (message: SolaceMessage) => {
              if (over) return
              answers.delete(key)
              sinceAnswer = false
              try {
                if (visit(readOf(client, message))) return finish()
              } catch (error) {
                return fail(error as SolaceEvent)
              }
              wait()
            })
            browser.connect()
          } catch (error) {
            fail(error as SolaceEvent)
          }
        })
      } finally {
        clearTimeout(timer)
        answers.delete(key)
        if (onEnded) ended.delete(onEnded)
        try {
          browser?.disconnect()
        } catch {
          // It never bound, or its session is over: there's nothing left to let go of.
        }
      }
    },

    close() {
      closed = true
      void live?.then(
        ({ session }) => session.disconnect(),
        () => undefined
      )
    }
  }
}
