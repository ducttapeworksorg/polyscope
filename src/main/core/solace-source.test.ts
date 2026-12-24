import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { FollowEvent, NewSolaceSource, QueueNode, TreeNode } from '@shared/core-api'
import { queuePathOf, queuesPath, topicPathOf, topicsPath } from '@shared/core-api'
import { createCore } from './core'
import { createSecretStore } from './secret-store'
import { sempUnauthorized, startTestSemp, type TestSemp, type TestSempOptions } from './semp-test-server'
import { realSolclient, testSolaceBroker } from './solace-test-broker'
import { installTestSolclient, testClientUser, type TestSolaceState } from './solclient-test-package'
import { ignoreAmbientProxy, startMutualTlsFront, startProxy, startTlsFront } from './test-network'

let dir: string
let semp: TestSemp | undefined

beforeEach(async () => {
  ignoreAmbientProxy()
  dir = await mkdtemp(join(tmpdir(), 'polyscope-solace-'))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(dir, { recursive: true, force: true })
  if (!semp) return
  // ADR 0011: whatever was called, nothing but reads ever reaches the broker.
  const { requests } = semp
  await semp.close()
  semp = undefined
  expect(requests.filter(({ method }) => method !== 'GET')).toEqual([])
})

const sempWith = async (options: TestSempOptions = {}) => (semp = await startTestSemp({ queues: [{ name: 'orders.in', depth: 3 }], ...options }))

/** Settings signing in to the stand-in SEMP with its password. */
const settings = (changes: Partial<NewSolaceSource> = {}): NewSolaceSource => ({
  type: 'solace',
  name: 'Orders',
  host: semp?.url ?? 'http://127.0.0.1:1',
  messageVpn: 'default',
  user: 'viewer',
  password: 'passw0rd',
  ...changes
})

const namesOf = (nodes: TreeNode[]) => nodes.map((node) => (node.kind === 'more' ? '…more' : node.kind === 'error' ? node.code : node.name))

const secretsInMemory = () => createSecretStore({ cipher: { encrypt: (text) => Buffer.from(text), decrypt: (encrypted) => encrypted.toString() } })

describe('adding a Solace Source', () => {
  it('trims its settings, and keeps its password in the secret store alone', async () => {
    const secrets = secretsInMemory()
    const core = createCore({ secrets })

    const added = await core.addSource(settings({ host: ' solace.internal:1943/SEMP/v2/config ', messageVpn: ' orders ', user: ' viewer ' }))

    const expected = {
      id: added.id,
      type: 'solace',
      name: 'Orders',
      host: 'https://solace.internal:1943',
      messageVpn: 'orders',
      queueList: 'semp',
      queueNames: [],
      topics: [],
      auth: 'password',
      user: 'viewer',
      passwordSet: true,
      certFile: '',
      keyFile: '',
      passphraseSet: false,
      verifyTls: true,
      caBundlePath: '',
      proxyUrl: ''
    }
    expect(added).toEqual(expected)
    expect(await core.listSources()).toEqual([expected])
    expect(await secrets.get(added.id, 'password')).toBe('passw0rd')
  })

  it.each([
    ['https://gateway.corp/solace/SEMP/v2/monitor/', 'https://gateway.corp/solace'],
    ['https://solace.internal:1943/#/msg-vpns/b3JkZXJz/queues', 'https://solace.internal:1943'],
    ['https://solace.internal:1943/@home?as=a@b', 'https://solace.internal:1943/@home']
  ])('takes an address copied from elsewhere: %s', async (host, kept) => {
    expect(await createCore().addSource(settings({ host }))).toMatchObject({ host: kept })
  })

  it.each([
    ['SEMP’s', 'https://viewer:hunter2@solace.internal:1943/', {}],
    ['SEMP’s, without a scheme', 'viewer:hunter2@solace.internal', {}],
    ['SEMP’s that isn’t one besides', 'https://viewer:hunter2@solace:port', {}],
    ['messaging’s', undefined, { messaging: { host: 'tcps://reader:hunter2@solace.internal', user: 'reader', password: 'x' } }]
  ])('refuses an address holding a user or password, without repeating it: %s', async (_, host, changes) => {
    const core = createCore()
    const refused = { code: 'ADDRESS_HOLDS_LOGIN', message: expect.not.stringContaining('hunter2') }
    await expect(core.addSource(settings({ ...(host !== undefined && { host }), ...changes }))).rejects.toMatchObject(refused)
    expect(await core.listSources()).toEqual([])
  })

  it('needs an address, a Message VPN, and a user and password', async () => {
    const core = createCore()

    await expect(core.addSource(settings({ host: ' ' }))).rejects.toMatchObject({ code: 'HOST_REQUIRED' })
    await expect(core.addSource(settings({ host: 'tcps://solace' }))).rejects.toMatchObject({ code: 'INVALID_HOST' })
    await expect(core.addSource(settings({ messageVpn: ' ' }))).rejects.toMatchObject({ code: 'MESSAGE_VPN_REQUIRED' })
    await expect(core.addSource(settings({ user: '' }))).rejects.toMatchObject({ code: 'USERNAME_REQUIRED' })
    await expect(core.addSource(settings({ password: '' }))).rejects.toMatchObject({ code: 'PASSWORD_REQUIRED' })
    await expect(core.addSource(settings({ auth: 'certificate' }))).rejects.toMatchObject({ code: 'CERTIFICATE_REQUIRED' })
  })

  it('keeps an Environment, and is there again after a restart', async () => {
    const dataDir = join(dir, 'data')
    const core = createCore({ dataDir })
    const [prod] = await core.listEnvironments()
    const added = await core.addSource(settings({ environmentId: prod!.id }))

    const [source] = await createCore({ dataDir }).listSources()
    expect(source).toMatchObject({ id: added.id, type: 'solace', environmentId: prod!.id, messageVpn: 'default' })
  })
})

describe('editing and removing a Solace Source', () => {
  it('keeps the stored password when it’s left blank, and forgets it with the Source', async () => {
    await sempWith()
    const secrets = secretsInMemory()
    const core = createCore({ secrets })
    const { id } = await core.addSource(settings())

    expect(await core.editSource(id, settings({ name: 'Renamed', password: '' }))).toMatchObject({ name: 'Renamed', passwordSet: true })
    expect(namesOf(await core.connect(id))).toEqual(['queues'])
    await expect(core.testConnection(settings({ password: '' }), id)).resolves.toEqual({})

    await core.deleteSource(id)
    expect(await core.listSources()).toEqual([])
    expect(await secrets.get(id, 'password')).toBeUndefined()
  })

  it('forgets the password, and the user, once it signs in with a certificate', async () => {
    const secrets = secretsInMemory()
    const core = createCore({ secrets })
    const { id } = await core.addSource(settings())

    const edited = await core.editSource(id, settings({ auth: 'certificate', certFile: '/certs/solace.p12', passphrase: 'open sesame' }))

    expect(edited).toMatchObject({ auth: 'certificate', user: '', passwordSet: false, certFile: '/certs/solace.p12', passphraseSet: true })
    expect(await secrets.get(id, 'password')).toBeUndefined()
    expect(await secrets.get(id, 'passphrase')).toBe('open sesame')
  })

  it('is disconnected by a change of Message VPN', async () => {
    await sempWith()
    const core = createCore()
    const { id } = await core.addSource(settings())
    await core.connect(id)

    await core.editSource(id, settings({ messageVpn: 'other', password: '' }))
    expect(await core.connectionState(id)).toEqual({ state: 'disconnected' })
  })
})

/** Adds a Source with `changes`, and expects connecting it to put it in Error with `code`, as testing its settings fails. */
async function expectError(changes: Partial<NewSolaceSource>, code: string, message: RegExp) {
  const core = createCore()
  await expect(core.testConnection(settings(changes))).rejects.toMatchObject({ code, message: expect.stringMatching(message) })
  const { id } = await core.addSource(settings(changes))
  await expect(core.connect(id)).rejects.toMatchObject({ code })
  expect(await core.connectionState(id)).toMatchObject({ state: 'error', code, message: expect.stringMatching(message) })
}

describe('connecting a Solace Source', () => {
  it('starts Disconnected, connects to its group of Queues, and disconnects', async () => {
    await sempWith()
    const core = createCore()
    const { id } = await core.addSource(settings())
    expect(await core.connectionState(id)).toEqual({ state: 'disconnected' })

    expect(await core.connect(id)).toEqual([{ kind: 'messageGroup', of: 'queues', name: 'queues', path: 'queues' }])
    expect(await core.connectionState(id)).toEqual({ state: 'connected' })

    await core.disconnect(id)
    await expect(core.expand(id, queuesPath)).rejects.toMatchObject({ code: 'SOURCE_DISCONNECTED' })
  })

  it('tests a connection, saving nothing, without reading every Queue of a large Message VPN', async () => {
    const { requests } = await sempWith({ queues: Array.from({ length: 1_000 }, (_, i) => ({ name: `app.${i}` })) })
    const core = createCore()

    await expect(core.testConnection(settings())).resolves.toEqual({})
    expect(await core.listSources()).toEqual([])
    expect(requests.length).toBeLessThanOrEqual(2)
  })

  it('says a server that isn’t there can’t be reached', () => expectError({}, 'UNREACHABLE', /ECONNREFUSED/))

  it('says a password SEMP doesn’t know is refused', async () => {
    await sempWith()
    await expectError({ password: 'wrong' }, 'AUTH_FAILED', /Authorization failed/)
  })

  it('says when the user may not read the Message VPN', async () => {
    ;(await sempWith()).failing = sempUnauthorized
    await expectError({}, 'SEMP_ACCESS_REQUIRED', /prohibited/)
  })

  it('says a Message VPN the broker doesn’t have isn’t there, though SEMP lists its queues as none', async () => {
    await sempWith()
    await expectError({ messageVpn: 'nope' }, 'MESSAGE_VPN_NOT_FOUND', /nope/)
  })

  it('says a server that isn’t SEMP isn’t', async () => {
    const other = await sempWith()
    await expectError({ host: `${other.url}/elsewhere` }, 'NOT_SEMP', /HTTP 404/)
  })

  it('says a certificate isn’t trusted, until its CA is or it isn’t checked', async () => {
    const front = await startTlsFront((await sempWith()).url)
    onTestFinished(front.close)
    await expectError({ host: front.url }, 'CERTIFICATE_UNTRUSTED', /certificate/)

    const core = createCore()
    await expect(core.testConnection(settings({ host: front.url, caBundlePath: front.caPath }))).resolves.toEqual({})
    await expect(core.testConnection(settings({ host: front.url, verifyTls: false }))).resolves.toEqual({})
  })

  it('says a server that doesn’t speak TLS doesn’t', async () => {
    const { port } = await sempWith()
    await expectError({ host: `https://127.0.0.1:${port}` }, 'TLS_FAILED', /may not be serving https/)
  })

  it('goes through its proxy', async () => {
    const proxy = await startProxy({ hosts: { 'solace.polyscope.test': '127.0.0.1' } })
    onTestFinished(proxy.close)
    const { port } = await sempWith()

    await expect(createCore().testConnection(settings({ host: `http://solace.polyscope.test:${port}`, proxyUrl: proxy.url }))).resolves.toEqual({})
    expect(proxy.forwards).not.toEqual([])
  })

  it('signs in with a client certificate, and says when one is wanted or can’t be used', async () => {
    const front = await startMutualTlsFront((await sempWith({ basicAuth: false })).port)
    onTestFinished(front.close)
    const files = { ca: join(dir, 'ca.pem'), cert: join(dir, 'cert.pem'), key: join(dir, 'key.pem') }
    await Promise.all([writeFile(files.ca, front.ca), writeFile(files.cert, front.cert), writeFile(files.key, front.key)])
    const host = `https://127.0.0.1:${front.port}`
    const withCertificate = settings({ host, auth: 'certificate', certFile: files.cert, keyFile: files.key, caBundlePath: files.ca, user: '', password: '' })
    const core = createCore()

    await expect(core.testConnection(withCertificate)).resolves.toEqual({})
    await expect(core.testConnection({ ...withCertificate, certFile: join(dir, 'nope.pem') })).rejects.toMatchObject({ code: 'CERTIFICATE_UNREADABLE' })
    await expect(core.testConnection(settings({ host, caBundlePath: files.ca }))).rejects.toMatchObject({ code: 'TLS_FAILED', message: expect.stringMatching(/may want a client certificate/) })
  })

  it('reports a listing that fails once Connected, staying Connected', async () => {
    const server = await sempWith()
    const core = createCore()
    const { id } = await core.addSource(settings())
    await core.connect(id)
    server.failing = sempUnauthorized

    expect(await core.expand(id, queuesPath)).toMatchObject([{ kind: 'error', path: queuesPath, code: 'SEMP_ACCESS_REQUIRED' }])
    expect(await core.connectionState(id)).toEqual({ state: 'connected' })

    delete server.failing
    expect(namesOf(await core.expand(id, queuesPath))).toEqual(['orders.in'])
  })
})

describe('a Solace Source’s tree', () => {
  const connected = async (options: TestSempOptions) => {
    const server = await sempWith(options)
    const core = createCore()
    const { id } = await core.addSource(settings())
    await core.connect(id)
    return { core, id, server }
  }

  it('lists Queues with their depths, marking those others dead-letter to, without temporary and system ones', async () => {
    const { core, id } = await connected({
      queues: [
        { name: '#DEAD_MSG_QUEUE', depth: 4 },
        { name: '#P2P/QTMP/v:solace/abc', depth: 1, durable: false },
        { name: '#internal/audit' },
        { name: 'orders.dead', depth: 1 },
        { name: 'orders.in', depth: 7, deadMsgQueue: 'orders.dead' },
        { name: 'payments/eu' },
        { name: 'scratch', durable: false }
      ]
    })

    expect(await core.expand(id, queuesPath)).toEqual([
      { kind: 'queue', name: '#DEAD_MSG_QUEUE', path: 'queues/%23DEAD_MSG_QUEUE', depth: 4, deadLetter: true, unpeekable: true },
      { kind: 'queue', name: 'orders.dead', path: 'queues/orders.dead', depth: 1, deadLetter: true, unpeekable: true },
      { kind: 'queue', name: 'orders.in', path: 'queues/orders.in', depth: 7, unpeekable: true },
      { kind: 'queue', name: 'payments/eu', path: 'queues/payments%2Feu', depth: 0, unpeekable: true }
    ])
  })

  it('marks a Dead-letter Queue on the first page that only a Queue on SEMP’s last names', async () => {
    const others = Array.from({ length: 450 }, (_, i) => ({ name: `b.${i}` }))
    const { core, id } = await connected({ queues: [{ name: 'a.dead' }, ...others, { name: 'z.in', deadMsgQueue: 'a.dead' }] })

    expect((await core.expand(id, queuesPath))[0]).toMatchObject({ name: 'a.dead', deadLetter: true })
  })

  it('pages through thousands of Queues, each once, in order, however many temporary ones come first', async () => {
    const all = Array.from({ length: 2_345 }, (_, i) => `app.${i + 1}`)
    const temporary = Array.from({ length: 500 }, (_, i) => ({ name: `#P2P/QTMP/${i}`, durable: false }))
    const { core, id } = await connected({ queues: [...temporary, ...all.map((name) => ({ name }))] })

    const listed: string[] = []
    let cursor: string | undefined
    do {
      const nodes = await core.expand(id, queuesPath, cursor)
      cursor = nodes.find((node) => node.kind === 'more')?.cursor
      const queues = nodes.filter((node): node is QueueNode => node.kind === 'queue')
      expect(queues.length).toBeLessThanOrEqual(100)
      expect(queues.length).toBeGreaterThan(0)
      listed.push(...queues.map(({ name }) => name))
    } while (cursor !== undefined)

    expect(listed).toEqual(all)
  })

  it('tells the depths as they are now when it’s listed again', async () => {
    const { core, id, server } = await connected({ queues: [{ name: 'orders.in', depth: 3 }] })
    expect(await core.expand(id, queuesPath)).toMatchObject([{ name: 'orders.in', depth: 3 }])

    server.queues[0]!.depth = 0
    expect(await core.expand(id, queuesPath)).toMatchObject([{ name: 'orders.in', depth: 0 }])
  })

  it('can’t Peek a Queue without Solace’s client, saying so, and stays Connected', async () => {
    const { core, id } = await connected({})

    await expect(core.peekQueue(id, queuePathOf('orders.in'))).rejects.toMatchObject({ code: 'SOLACE_CLIENT_REQUIRED' })
    expect(await core.connectionState(id)).toEqual({ state: 'connected' })
  })
})

/** How to sign in to the stand-in client's broker. */
const messaging = { host: 'tcp://solace.test:55555', ...testClientUser }
/** Settings for a Source whose user has no SEMP login. */
const named = (changes: Partial<NewSolaceSource> = {}) => settings({ host: '', user: '', password: '', queueList: 'named', queueNames: ['orders.in', 'orders.empty'], messaging, ...changes })

const ordersIn = queuePathOf('orders.in')
const numbered = (count: number, from = 1) => Array.from({ length: count }, (_, i) => ({ id: `m-${from + i}`, payload: `order ${from + i}` }))

/** A core whose Settings point at a stand-in solclientjs, its broker holding `state`; checked to have taken no Message. */
async function withClient(state: Partial<TestSolaceState> = {}, secrets = secretsInMemory()) {
  const solclient = await installTestSolclient(join(dir, 'solace'), { queues: [{ name: 'orders.in', messages: numbered(3) }, { name: 'orders.empty' }], ...state })
  onTestFinished(() => expect(solclient.taken()).toEqual([]))
  const core = createCore({ secrets, dataDir: join(dir, 'data') })
  await core.updateSettings({ solclientjsPath: solclient.folder })
  const connected = async (input: NewSolaceSource) => {
    const { id } = await core.addSource(input)
    await core.connect(id)
    onTestFinished(() => core.disconnect(id))
    return id
  }
  return { core, solclient, secrets, connected }
}

describe('a Solace Source with no SEMP login', () => {
  it('is refused without Solace’s client too, and taken once Settings has it', async () => {
    const core = createCore()
    await expect(core.addSource(named())).rejects.toMatchObject({ code: 'SOLACE_ACCESS_REQUIRED' })
    await expect(core.testConnection(named())).rejects.toMatchObject({ code: 'SOLACE_ACCESS_REQUIRED' })
    expect(await core.listSources()).toEqual([])

    const { core: withIt } = await withClient()
    await expect(withIt.addSource(named())).resolves.toMatchObject({ queueList: 'named' })
  })

  it('keeps its Queues’ names, each once, and what it signs in with, but no SEMP login', async () => {
    const { core, secrets } = await withClient()
    const added = await core.addSource(named({ host: 'https://left.over', user: 'left', password: 'over', queueNames: [' orders.in ', '', 'Orders.In', 'orders.in'], messaging: { ...messaging, host: 'solace.test' } }))

    expect(added).toMatchObject({
      host: '',
      user: '',
      passwordSet: false,
      queueNames: ['orders.in', 'Orders.In'],
      messaging: { host: 'tcps://solace.test:55443', auth: 'password', user: 'reader', passwordSet: true, certFile: '', keyFile: '', passphraseSet: false }
    })
    expect(JSON.stringify(added)).not.toContain('passw0rd')
    expect(await secrets.get(added.id, 'messagingPassword')).toBe('passw0rd')
    expect(await secrets.get(added.id, 'password')).toBeUndefined()
  })

  it('needs its Queues’ names, an address, and a client username and password', async () => {
    const { core } = await withClient()
    await expect(core.addSource(named({ queueNames: [' '] }))).rejects.toMatchObject({ code: 'QUEUE_NAMES_REQUIRED' })
    await expect(core.addSource(named({ messaging: { ...messaging, host: ' ' } }))).rejects.toMatchObject({ code: 'HOST_REQUIRED' })
    await expect(core.addSource(named({ messaging: { ...messaging, host: 'ftp://solace' } }))).rejects.toMatchObject({ code: 'INVALID_MESSAGING_HOST' })
    await expect(core.addSource(named({ messaging: { ...messaging, user: '' } }))).rejects.toMatchObject({ code: 'USERNAME_REQUIRED' })
    await expect(core.addSource(named({ messaging: { ...messaging, password: '' } }))).rejects.toMatchObject({ code: 'PASSWORD_REQUIRED' })
    await expect(core.addSource(named({ messaging: { host: 'solace', auth: 'certificate' } }))).rejects.toMatchObject({ code: 'CERTIFICATE_REQUIRED' })
  })

  it('lists the Queues named, with no depths, and Peeks them', async () => {
    const { core, connected } = await withClient()
    const id = await connected(named({ queueNames: ['orders.in', '#DEAD_MSG_QUEUE'] }))

    expect(await core.expand(id, queuesPath)).toEqual([
      { kind: 'queue', name: '#DEAD_MSG_QUEUE', path: 'queues/%23DEAD_MSG_QUEUE', deadLetter: true },
      { kind: 'queue', name: 'orders.in', path: 'queues/orders.in' }
    ])
    expect((await core.peekQueue(id, ordersIn)).messages).toHaveLength(3)
    await expect(core.peekQueue(id, queuePathOf('#DEAD_MSG_QUEUE'))).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(await core.connectionState(id)).toEqual({ state: 'connected' })
  })

  it.each([
    ['a password the broker refuses', { messaging: { ...messaging, password: 'wrong' } }, 'SOLACE_SIGN_IN_REFUSED'],
    ['a Message VPN it doesn’t have', { messageVpn: 'nope' }, 'MESSAGE_VPN_NOT_FOUND']
  ])('says so of %s', async (_, changes, code) => {
    const { core } = await withClient()
    await expect(core.testConnection(named(changes))).rejects.toMatchObject({ code })
    const { id } = await core.addSource(named(changes))
    await expect(core.connect(id)).rejects.toMatchObject({ code })
    expect(await core.connectionState(id)).toMatchObject({ state: 'error', code })
  })

  it('says its client is gone if it’s been moved since', async () => {
    const { core, solclient } = await withClient()
    const { id } = await core.addSource(named())
    await rm(solclient.folder, { recursive: true })
    await expect(core.connect(id)).rejects.toMatchObject({ code: 'SOLACE_CLIENT_NOT_FOUND' })
  })
})

describe('a Solace Source with a SEMP login that Peeks', () => {
  it('is Peeked with Solace’s client from when Settings has it, without connecting again', async () => {
    await sempWith()
    const core = createCore()
    const { id } = await core.addSource(settings({ messaging }))
    await core.connect(id)
    expect(await core.expand(id, queuesPath)).toMatchObject([{ name: 'orders.in', depth: 3, unpeekable: true }])
    await expect(core.peekQueue(id, ordersIn)).rejects.toMatchObject({ code: 'SOLACE_CLIENT_REQUIRED' })

    const { folder } = await installTestSolclient(join(dir, 'later'), { queues: [{ name: 'orders.in', messages: numbered(3) }] })
    await core.updateSettings({ solclientjsPath: folder })
    expect(await core.expand(id, queuesPath)).toEqual([{ kind: 'queue', name: 'orders.in', path: ordersIn, depth: 3 }])
    expect((await core.peekQueue(id, ordersIn)).messages).toHaveLength(3)
    await core.disconnect(id)
  })

  it('says it needs a client username if it has none', async () => {
    await sempWith()
    const { core, connected } = await withClient()
    const id = await connected(settings({ messaging: { host: ' ', auth: 'password', user: '', password: '' } }))
    expect(await core.listSources()).toMatchObject([expect.not.objectContaining({ messaging: expect.anything() })])
    await expect(core.peekQueue(id, ordersIn)).rejects.toMatchObject({ code: 'SOLACE_MESSAGING_REQUIRED' })
  })

  it('only lists its Queues once its messaging address is cleared, forgetting the client password', async () => {
    await sempWith()
    const { core, secrets, connected } = await withClient()
    const id = await connected(settings({ messaging }))
    await core.editSource(id, settings({ password: '', messaging: { ...messaging, host: '', password: '' } }))
    expect(await core.listSources()).toMatchObject([expect.not.objectContaining({ messaging: expect.anything() })])
    expect(await secrets.get(id, 'messagingPassword')).toBeUndefined()
    await core.connect(id)
    await expect(core.peekQueue(id, ordersIn)).rejects.toMatchObject({ code: 'SOLACE_MESSAGING_REQUIRED' })
  })

  it('goes on listing when it can’t Peek, which testing it says', async () => {
    await sempWith()
    const { core, connected } = await withClient()
    const wrong = settings({ messaging: { ...messaging, password: 'wrong' } })
    await expect(core.testConnection(wrong)).rejects.toMatchObject({ code: 'SOLACE_SIGN_IN_REFUSED' })
    const id = await connected(wrong)
    expect(namesOf(await core.expand(id, queuesPath))).toEqual(['orders.in'])
    await expect(core.peekQueue(id, ordersIn)).rejects.toMatchObject({ code: 'SOLACE_SIGN_IN_REFUSED' })
    expect(await core.connectionState(id)).toEqual({ state: 'connected' })
  })

  it('goes on listing when the certificate it Peeks with is gone', async () => {
    await sempWith()
    const { core, connected } = await withClient()
    const id = await connected(settings({ messaging: { host: 'solace.test', auth: 'certificate', certFile: join(dir, 'gone.pem') } }))
    expect(namesOf(await core.expand(id, queuesPath))).toEqual(['orders.in'])
    await expect(core.peekQueue(id, ordersIn)).rejects.toMatchObject({ code: 'CERTIFICATE_UNREADABLE' })
  })

  it('keeps each of its passwords apart, as each is edited or no longer used', async () => {
    const { core, secrets } = await withClient()
    const { id } = await core.addSource(settings({ messaging }))
    const both = async () => [await secrets.get(id, 'password'), await secrets.get(id, 'messagingPassword')]
    expect(await both()).toEqual(['passw0rd', 'passw0rd'])

    await core.editSource(id, settings({ password: '', messaging: { ...messaging, password: 'new' } }))
    expect(await both()).toEqual(['passw0rd', 'new'])
    const { id: copy } = await core.duplicateSource(id)
    expect(await secrets.get(copy, 'messagingPassword')).toBe('new')
    await core.editSource(id, named({ messaging: { ...messaging, password: '' } }))
    expect(await both()).toEqual([undefined, 'new'])
    await core.editSource(id, settings({ messaging: { host: 'solace', auth: 'certificate', certFile: '/certs/app.p12', passphrase: 'open sesame' } }))
    expect(await both()).toEqual(['passw0rd', undefined])
    expect(await secrets.get(id, 'messagingPassphrase')).toBe('open sesame')
  })

  it('signs in to Peek with a client certificate, and the CAs trusted', async () => {
    const front = await startMutualTlsFront((await sempWith()).port)
    onTestFinished(front.close)
    const files = { ca: join(dir, 'ca.pem'), cert: join(dir, 'cert.pem'), key: join(dir, 'key.pem') }
    await Promise.all([writeFile(files.ca, front.ca), writeFile(files.cert, front.cert), writeFile(files.key, front.key)])
    const { core, solclient, connected } = await withClient()
    const withCertificate = named({ caBundlePath: files.ca, messaging: { host: 'solace.test', auth: 'certificate', certFile: files.cert, keyFile: files.key } })
    await connected(withCertificate)

    expect(solclient.sessions()).toMatchObject([
      { url: 'tcps://solace.test:55443', authenticationScheme: 'certificate', sslCertificate: files.cert, sslPrivateKey: files.key, sslValidateCertificate: true, sslTrustStores: [expect.any(String)] }
    ])
    expect(solclient.sessions()[0]!['clientName']).toMatch(/^polyscope\/[0-9a-f-]+$/)
    await expect(core.testConnection({ ...withCertificate, messaging: { ...withCertificate.messaging!, keyFile: files.ca } })).rejects.toMatchObject({ code: 'CERTIFICATE_UNREADABLE' })
  })
})

describe('a Solace Source’s Topic Subscriptions', () => {
  it('are kept as given, each once, and listed in a group that Following them needs Solace’s client for', async () => {
    await sempWith()
    const solclient = await installTestSolclient(dir, { queues: [] })
    const core = createCore()
    const source = await core.addSource(settings({ messaging: { host: 'tcp://solace.test:55555', ...testClientUser }, topics: [' orders/> ', '', 'payments/*/failed', 'orders/>'] }))
    expect(source).toMatchObject({ topics: ['orders/>', 'payments/*/failed'] })

    expect(namesOf(await core.connect(source.id))).toEqual(['queues', 'topics'])
    const orders = { kind: 'topic', name: 'orders/>', path: topicPathOf('orders/>') }
    expect((await core.expand(source.id, topicsPath))[0]).toEqual({ ...orders, unfollowable: true })
    await expect(core.followTopic(source.id, orders.path)).rejects.toMatchObject({ code: 'SOLACE_CLIENT_REQUIRED' })

    await core.updateSettings({ solclientjsPath: solclient.folder })
    expect((await core.expand(source.id, topicsPath))[0]).toEqual(orders)
    const updates: FollowEvent[] = []
    core.onFollowEvent((event) => updates.push(event))
    const { followId } = await core.followTopic(source.id, orders.path)
    solclient.publish('orders/new', { payload: 'one' })
    await expect.poll(() => updates).toEqual([{ followId, kind: 'messages', oldestKept: 1, messages: [expect.objectContaining({ topic: 'orders/new', details: { state: 'read', size: 3, preview: 'one' } })] }])
    solclient.dropFollows()
    await expect.poll(() => updates.at(-1)).toEqual({ followId, kind: 'ended', reason: 'connectionLost' })

    await core.followTopic(source.id, orders.path)
    await core.disconnect(source.id)
    await expect.poll(() => solclient.heldForClients()).toEqual([])
    expect(solclient.taken()).toEqual([])
  })

  it('can be edited while one is Followed, which goes on, over the same connection', async () => {
    await sempWith()
    const { core, solclient, connected } = await withClient()
    const input = settings({ messaging, topics: ['orders/>'] })
    const id = await connected(input)
    const updates: FollowEvent[] = []
    core.onFollowEvent((event) => updates.push(event))
    await core.followTopic(id, topicPathOf('orders/>'))

    await core.editSource(id, { ...input, password: '', messaging: { ...messaging, password: '' }, topics: ['payments/>'] })
    expect(await core.connectionState(id)).toEqual({ state: 'connected' })
    expect(namesOf(await core.expand(id, topicsPath))).toEqual(['payments/>'])
    solclient.publish('orders/new', { payload: 'one' })
    await expect.poll(() => updates).toMatchObject([{ kind: 'messages', messages: [{ topic: 'orders/new' }] }])
    expect(solclient.heldForClients()).toEqual(['orders/>'])

    // Anything else edited along with them still takes connecting again.
    await core.editSource(id, { ...input, messageVpn: 'other', password: '', messaging: { ...messaging, password: '' } })
    expect(await core.connectionState(id)).toEqual({ state: 'disconnected' })
    await expect.poll(() => solclient.heldForClients()).toEqual([])
  })

  it('are listed as saved last, though edited while the Source was connecting', async () => {
    await sempWith()
    const core = createCore()
    const input = settings({ messaging, topics: ['orders/>'] })
    const { id } = await core.addSource(input)
    const connecting = core.connect(id)
    await core.editSource(id, { ...input, password: '', messaging: { ...messaging, password: '' }, topics: ['payments/>'] })
    await connecting
    expect(namesOf(await core.expand(id, topicsPath))).toEqual(['payments/>'])
  })

  it.each([
    ['an empty level', 'a//b', 'INVALID_TOPIC_SUBSCRIPTION'],
    ['more bytes than a broker takes', 'é'.repeat(126), 'INVALID_TOPIC_SUBSCRIPTION'],
    ['sharing among applications', '#share/app/orders/>', 'TOPIC_SUBSCRIPTION_SHARED'],
    ['sharing, not exported', '#noexport/#share/app/orders/>', 'TOPIC_SUBSCRIPTION_SHARED']
  ])('aren’t saved with %s', async (_, topic, code) => {
    const core = createCore()
    await expect(core.addSource(settings({ topics: ['orders/>', topic] }))).rejects.toMatchObject({ code, message: topic })
    expect(await core.listSources()).toEqual([])
  })

  it('may be anything the broker takes, wildcards or not', async () => {
    const topics = ['>', '*', 'é'.repeat(125), 'orders*/eu', 'a*b', '!orders/eu', '#noexport/orders']
    expect(await createCore().addSource(settings({ topics }))).toMatchObject({ topics })
  })

  it('have no group while there are none, and none can be Followed', async () => {
    await sempWith()
    const core = createCore()
    const { id } = await core.addSource(settings())
    expect(namesOf(await core.connect(id))).toEqual(['queues'])
  })
})

describe('Peeking a Solace Queue', () => {
  it('shows its Messages first to last, a page at a time, with sizes and previews', async () => {
    const messages = [
      { id: 'm-1', payload: '{"order":\n 1}', contentType: 'application/json', time: 1_796_000_000_000, correlationId: 'c-1' },
      { id: 'm-2', payload: Uint8Array.from({ length: 40 }, (_, i) => i) },
      { id: 'm-3', payload: '' }
    ]
    const { core, connected } = await withClient({ queues: [{ name: 'orders.in', messages }, { name: 'orders.empty' }] })
    const id = await connected(named())

    const first = await core.peekQueue(id, ordersIn, { firstNMessages: 2 })
    expect(first).toMatchObject({ offersTime: true, cursor: expect.any(String) })
    expect(first.messages).toEqual([
      { id: 'm-1', format: 'TEXT', time: 1_796_000_000_000, correlationId: 'c-1', details: { state: 'read', size: 13, preview: '{"order": 1}' } },
      { id: 'm-2', format: 'BINARY', details: { state: 'read', size: 40, preview: expect.stringMatching(/^00 01 02 .* 1f …$/) } }
    ])
    const second = await core.peekQueue(id, ordersIn, { firstNMessages: 2, cursor: first.cursor! })
    expect(second.messages).toMatchObject([{ id: 'm-3', details: { size: 0 } }])
    expect(second.cursor).toBeUndefined()
    expect((await core.peekQueue(id, queuePathOf('orders.empty'))).messages).toEqual([])
  })

  it('goes on after the last Message shown that’s still there, without any that came in ahead of it', async () => {
    const { core, solclient, connected } = await withClient({ queues: [{ name: 'orders.in', messages: numbered(6) }] })
    const id = await connected(named())
    const { cursor } = await core.peekQueue(id, ordersIn, { firstNMessages: 3 })

    // The third is taken, and one of a higher priority put.
    await solclient.hold({ queues: [{ name: 'orders.in', messages: [{ id: 'urgent', payload: 'now' }, ...numbered(2), ...numbered(3, 4)] }] })
    expect((await core.peekQueue(id, ordersIn, { firstNMessages: 3, cursor: cursor! })).messages.map((message) => message.id)).toEqual(['m-4', 'm-5', 'm-6'])
  })

  it('tells how many are waiting, and ends with the last of them without waiting for more, when SEMP says', async () => {
    await sempWith({ queues: [{ name: 'orders.in', depth: 3 }, { name: 'orders.empty' }] })
    const { core, solclient, connected } = await withClient()
    const id = await connected(settings({ messaging }))
    // Kept from answering whether there are more, which Peeking then never needs asked.
    await solclient.hold({ queues: [{ name: 'orders.in', messages: numbered(3) }, { name: 'orders.empty' }], timeouts: 1_000 })

    const first = await core.peekQueue(id, ordersIn, { firstNMessages: 2 })
    expect(first).toMatchObject({ messages: [{ id: 'm-1' }, { id: 'm-2' }], depth: 3 })
    expect((await core.peekQueue(id, ordersIn, { firstNMessages: 2, cursor: first.cursor! })).messages).toMatchObject([{ id: 'm-3' }])
    expect(await core.peekQueue(id, queuePathOf('orders.empty'))).toMatchObject({ messages: [], depth: 0 })
  })

  it('shows what’s there, though SEMP counts more or can’t say', async () => {
    const server = await sempWith({ queues: [{ name: 'orders.in', depth: 5 }] })
    const { core, connected } = await withClient()
    const id = await connected(settings({ messaging }))
    expect(await core.peekQueue(id, ordersIn)).toMatchObject({ messages: [{}, {}, {}], depth: 5 })

    server.failing = sempUnauthorized
    const peeked = await core.peekQueue(id, ordersIn)
    expect(peeked.messages).toHaveLength(3)
    expect(peeked).not.toHaveProperty('depth')
  })

  it('shows a user property too big for the client to give, exactly up to 2^53, and past it as approximate', async () => {
    const userProperties = { tenant: 'eu', micros: { int64: '1796000000000000' }, below: { int64: '-1796000000000000' }, nanos: { int64: '1234567890123456789' } }
    const { core, connected } = await withClient({ queues: [{ name: 'orders.in', messages: [...numbered(1), { id: 'big', payload: 'x', userProperties }, ...numbered(1, 3)] }] })
    const id = await connected(named())
    expect((await core.peekQueue(id, ordersIn)).messages.map((message) => message.id)).toEqual(['m-1', 'big', 'm-3'])
    expect((await core.openMessage(id, ordersIn, 'big')).properties.userProperties).toEqual([
      { name: 'tenant', value: 'eu', type: 'string' },
      { name: 'micros', value: '1796000000000000', type: 'int64' },
      { name: 'below', value: '-1796000000000000', type: 'int64' },
      { name: 'nanos', value: '≈ 1.23456789012346e+18', type: 'int64' }
    ])
  })

  it('waits for Messages that are slow to come, rather than take the Queue to end before them', async () => {
    const { core, connected } = await withClient({ queues: [{ name: 'orders.in', messages: numbered(3) }], slowness: 700 })
    const id = await connected(named())
    expect((await core.peekQueue(id, ordersIn)).messages).toHaveLength(3)
  })

  it('asks again when the broker is too slow to say there are no more Messages', async () => {
    const { core, solclient, connected } = await withClient({ timeouts: 2 })
    const id = await connected(named())
    expect((await core.peekQueue(id, ordersIn)).messages).toHaveLength(3)
    expect(solclient.taken()).toEqual([])
  })

  it('says a client username that may not receive guaranteed Messages needs to', async () => {
    const { core, connected } = await withClient({ directOnly: true })
    const id = await connected(named())
    await expect(core.peekQueue(id, ordersIn)).rejects.toMatchObject({ code: 'SOLACE_GUARANTEED_REQUIRED' })
  })

  it('opens a Message with what its publisher and broker said of it', async () => {
    const message = { id: 'm-1', payload: 'grüße', applicationMessageId: 'app-1', correlationId: 'c-1', replyTo: 'replies', priority: 4, expiresAt: 1_800_000_000_000, redelivered: true, deliveries: 3, userProperties: { tenant: 'eu' } }
    const { core, connected } = await withClient({ queues: [{ name: 'orders.in', messages: [message, { id: 'm-2', payload: Uint8Array.of(0, 1, 255), redelivered: true }] }] })
    const id = await connected(named())

    const text = await core.openMessage(id, ordersIn, 'm-1')
    expect(text.properties).toEqual({
      id: 'm-1',
      applicationMessageId: 'app-1',
      correlationId: 'c-1',
      replyTo: 'replies',
      priority: 4,
      expiresAt: 1_800_000_000_000,
      persistent: true,
      redeliveryCount: 2,
      format: 'TEXT',
      userProperties: [{ name: 'tenant', value: 'eu', type: 'string' }]
    })
    // Its text, not the encoding the client sends it in.
    expect(text.payload).toMatchObject({ state: 'read', content: 'grüße', size: 7 })

    const binary = await core.openMessage(id, ordersIn, 'm-2')
    expect(binary.payload).toMatchObject({ state: 'hex', size: 3, bytes: 'AAH/' })
    // Redelivered, but how many times isn't told.
    expect(binary.properties).not.toHaveProperty('redeliveryCount')
  })

  it('says a Message since taken is gone, and a Queue it may not browse is refused', async () => {
    const { core, solclient, connected } = await withClient({ queues: [{ name: 'orders.in', messages: numbered(1) }, { name: 'secret.in', forbidden: true }] })
    const id = await connected(named())
    await solclient.hold({ queues: [{ name: 'orders.in' }] })
    await expect(core.openMessage(id, ordersIn, 'm-1')).rejects.toMatchObject({ code: 'MESSAGE_GONE' })
    await solclient.hold({ queues: [{ name: 'orders.in', forbidden: true }] })
    await expect(core.peekQueue(id, ordersIn)).rejects.toMatchObject({ code: 'SOLACE_PEEK_NOT_PERMITTED' })
  })

  it('says the connection dropped, and signs in again for the next Peek', async () => {
    const { core, solclient, connected } = await withClient({ dropping: true })
    const id = await connected(named())
    await expect(core.peekQueue(id, ordersIn)).rejects.toMatchObject({ code: 'UNREACHABLE', message: expect.stringContaining('reset by the broker') })
    expect((await core.peekQueue(id, ordersIn)).messages).toHaveLength(3)
    expect(solclient.sessions()).toHaveLength(2)
  })
})

describe.skipIf(!testSolaceBroker)('a Solace Source on the test broker', { timeout: 20_000 }, () => {
  const broker = (changes: Partial<NewSolaceSource> = {}) => settings({ host: testSolaceBroker!.url, password: testSolaceBroker!.password, ...changes })

  it('connects with read-only access to its Message VPN alone, and lists the seeded Queues', async () => {
    const core = createCore()
    const { id } = await core.addSource(broker())
    await core.connect(id)

    expect(await core.expand(id, queuesPath)).toEqual(
      expect.arrayContaining([
        { kind: 'queue', name: 'orders.in', path: 'queues/orders.in', depth: 3, unpeekable: true },
        expect.objectContaining({ name: '#DEAD_MSG_QUEUE', deadLetter: true })
      ])
    )
  })

  it.each([
    ['a wrong password', { password: 'wrong' }, 'AUTH_FAILED'],
    ['a client username, which SEMP doesn’t know', { user: 'app' }, 'AUTH_FAILED'],
    ['a user with no access to the Message VPN', { user: 'outsider' }, 'SEMP_ACCESS_REQUIRED'],
    ['an unknown Message VPN', { messageVpn: 'nope' }, 'MESSAGE_VPN_NOT_FOUND'],
    ['a name no Message VPN can have', { messageVpn: 'a/b*' }, 'MESSAGE_VPN_NOT_FOUND'],
    ['an address that isn’t SEMP’s', { host: `${testSolaceBroker?.url}/elsewhere` }, 'NOT_SEMP']
  ])('reports %s', async (_, changes, code) => {
    await expect(createCore().testConnection(broker(changes))).rejects.toMatchObject({ code })
  })

  it('Peeks with only a client username, using the real solclientjs', async () => {
    const core = createCore()
    await core.updateSettings({ solclientjsPath: realSolclient })
    const input = named({ messaging: { host: testSolaceBroker!.messaging, user: 'reader', password: testSolaceBroker!.password } })
    await expect(core.testConnection(input)).resolves.toEqual({})
    const { id } = await core.addSource(input)
    await core.connect(id)

    const { messages } = await core.peekQueue(id, ordersIn)
    expect(messages.map(({ details }) => details)).toMatchObject([{ preview: 'one' }, { preview: 'two' }, { preview: 'three' }])
    expect((await core.openMessage(id, ordersIn, messages[1]!.id)).payload).toMatchObject({ state: 'read', content: 'two' })
    await core.disconnect(id)
  })
})
