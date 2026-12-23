import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { NewSolaceSource, QueueNode, TreeNode } from '@shared/core-api'
import { queuePathOf, queuesPath } from '@shared/core-api'
import { createCore } from './core'
import { createSecretStore } from './secret-store'
import { sempUnauthorized, startTestSemp, type TestSemp, type TestSempOptions } from './semp-test-server'
import { testSolaceBroker } from './solace-test-broker'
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
    ['https://user:secret@solace.internal:1943/', 'https://solace.internal:1943']
  ])('takes an address copied from elsewhere: %s', async (host, kept) => {
    expect(await createCore().addSource(settings({ host }))).toMatchObject({ host: kept })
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

  it('can’t Peek a Queue yet, saying it takes Solace’s client, and stays Connected', async () => {
    const { core, id } = await connected({})

    await expect(core.peekQueue(id, queuePathOf('orders.in'))).rejects.toMatchObject({ code: 'SOLACE_CLIENT_REQUIRED' })
    expect(await core.connectionState(id)).toEqual({ state: 'connected' })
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
})
