// Solace's messaging client for Node, `solclientjs`, loaded from a copy the user installed, as its licence doesn't let
// Polyscope bundle it (ADR 0013): a build check fails if it's ever in a bundle (scripts/check-bundles.mts). Its types are
// written out here, not imported, and hold only what Polyscope uses: nothing that takes, settles or publishes a Message,
// or makes an endpoint that would outlive its session.

import { readFile, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { CoreError } from './core-error'

type Listener<E> = (event: E) => void

export interface SolaceEvent {
  infoStr?: string
  message?: string
  errorSubcode?: number
  subcode?: number
  correlationKey?: unknown
}

export interface SolaceField {
  getType(): number
  getValue(): unknown
}

/** A Message as the client gives it; a getter gives null or undefined for what the Message doesn't say. */
export interface SolaceMessage {
  getType(): number
  /** The topic, or queue, it was published to. */
  getDestination(): SolaceDestination | null | undefined
  getBinaryAttachment(): Uint8Array | string | null | undefined
  getXmlContent(): string | null | undefined
  getSdtContainer(): SolaceField | null | undefined
  getHttpContentType(): string | null | undefined
  getReplicationGroupMessageId(): { toString(): string } | null | undefined
  getGuaranteedMessageId(): { toString(): string } | null | undefined
  getApplicationMessageId(): string | null | undefined
  getCorrelationId(): string | null | undefined
  getReplyTo(): SolaceDestination | null | undefined
  getPriority(): number | null | undefined
  getGMExpiration(): number | null | undefined
  getSenderTimestamp(): number | null | undefined
  getDeliveryMode(): number
  /** Throws for a queue that doesn't count deliveries. */
  getDeliveryCount(): number | undefined
  isRedelivered(): boolean
  getUserPropertyMap(): { getKeys(): string[]; getField(key: string): SolaceField } | null | undefined
}

/** A queue browser, less its `removeMessageFromQueue`, the one call of its that takes a Message (ADR 0011). */
export interface SolaceBrowser {
  on(event: string, listener: Listener<SolaceEvent>): unknown
  on(event: string, listener: Listener<SolaceMessage>): unknown
  connect(): void
  disconnect(): void
}

/** A topic, or a pattern of them, or a queue. */
export interface SolaceDestination {
  getName(): string
}

export interface SolaceSession {
  on(event: number, listener: Listener<SolaceEvent>): unknown
  on(event: number, listener: Listener<SolaceMessage>): unknown
  connect(): void
  disconnect(): void
  dispose(): void
  /** Subscribes directly, for as long as the session lasts: no endpoint is made for it. */
  subscribe(topic: SolaceDestination, requestConfirmation: true, correlationKey: unknown, timeout: number): void
  createQueueBrowser(properties: { queueDescriptor: { name: string; type: string; durable: boolean }; connectAttempts: number; windowSize: number }): SolaceBrowser
  updateProperty(property: number, value: string, timeout: number, correlationKey: unknown): void
}

export interface Solclient {
  Version: { version: string; summary: string; target?: { node?: boolean } }
  SolclientFactory: { init(properties: object): unknown; createSession(properties: object): SolaceSession; createTopicDestination(topic: string): SolaceDestination }
  SolclientFactoryProperties: new () => { profile?: unknown; logLevel?: unknown }
  SolclientFactoryProfiles: { version10: unknown }
  LogLevel: { FATAL: unknown }
  SessionEventCode: Record<'UP_NOTICE' | 'DOWN_ERROR' | 'CONNECT_FAILED_ERROR' | 'DISCONNECTED' | 'PROPERTY_UPDATE_OK' | 'PROPERTY_UPDATE_ERROR' | 'MESSAGE' | 'SUBSCRIPTION_OK' | 'SUBSCRIPTION_ERROR', number>
  QueueBrowserEventName: Record<'UP' | 'DOWN_ERROR' | 'CONNECT_FAILED_ERROR' | 'MESSAGE', string>
  MutableSessionProperty: { CLIENT_DESCRIPTION: number }
  AuthenticationScheme: { BASIC: string; CLIENT_CERTIFICATE: string }
  QueueType: { QUEUE: string }
  MessageType: Record<'BINARY' | 'MAP' | 'STREAM' | 'TEXT', number>
  MessageDeliveryModeType: { DIRECT: number }
  SDTFieldType: Record<string, number>
  ErrorSubcode: Record<string, number>
}

/** The versions Polyscope has been tried with. */
const supported = /^10\.\d+\.\d+$/

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** The package at `folder`: its own folder, or the one `npm i` was run in; found, and told what it is, without running any of its code. */
async function findPackage(folder: string) {
  let other: string | undefined
  for (const candidate of [join(folder, 'node_modules', 'solclientjs'), folder]) {
    let manifest: { name?: unknown; version?: unknown } | null
    try {
      manifest = JSON.parse(await readFile(join(candidate, 'package.json'), 'utf8')) as typeof manifest
    } catch {
      continue
    }
    if (manifest?.name !== 'solclientjs') {
      other = typeof manifest?.name === 'string' ? manifest.name : 'another package'
      continue
    }
    const version = String(manifest.version)
    if (!supported.test(version)) throw new CoreError('SOLACE_CLIENT_UNSUPPORTED', `${candidate} holds version ${version}`)
    return { dir: await realpath(candidate), version }
  }
  if (other !== undefined) throw new CoreError('SOLACE_CLIENT_WRONG', `${folder} holds ${other}`)
  throw new CoreError('SOLACE_CLIENT_NOT_FOUND', folder)
}

/** Whether what a package gave is the client it said it is, for Node. */
function isSolclient(module: unknown, version: string): module is Solclient {
  const { Version, SolclientFactory } = (module ?? {}) as Partial<Solclient>
  return (
    String(Version?.summary).startsWith('SolclientJS') &&
    Version?.version === version &&
    Version.target?.node === true &&
    typeof SolclientFactory?.createSession === 'function'
  )
}

// Those readied: the client is set up once in a process, whichever Sources use it.
const readied = new WeakSet<Solclient>()

/**
 * Loads the `solclientjs` in `folder`, the package's own folder or the one `npm i solclientjs` was run in, once it's
 * clear it says it's one Polyscope supports, and then that it is. That stops a wrong path, not a package made to deceive.
 */
export async function loadSolclient(folder: string): Promise<Solclient> {
  const { dir, version } = await findPackage(folder)
  let module: unknown
  try {
    // Required from its own folder, so that what it needs is found there too, and never bundled.
    module = createRequire(join(dir, 'package.json'))(dir)
  } catch (error) {
    throw new CoreError('SOLACE_CLIENT_WRONG', `${dir} couldn’t be loaded: ${messageOf(error)}`)
  }
  // Updated in place since, its package.json tells of a copy that only a restart would load.
  if (readied.has(module as Solclient)) return module as Solclient
  if (!isSolclient(module, version)) throw new CoreError('SOLACE_CLIENT_WRONG', `${dir} doesn’t behave as solclientjs ${version} for Node`)
  const properties = new module.SolclientFactoryProperties()
  properties.profile = module.SolclientFactoryProfiles.version10
  // Its warnings and errors go to the console with the bytes it was reading, which may be a Message's; what fails, its events tell too.
  properties.logLevel = module.LogLevel.FATAL
  module.SolclientFactory.init(properties)
  readied.add(module)
  return module
}
