import { execFileSync } from 'node:child_process'
import { createPrivateKey } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { NewIbmMqSource, QueueNode, TreeNode } from '@shared/core-api'
import { queuesPath } from '@shared/core-api'
import { createCore } from './core'
import { testMqBroker } from './mq-test-broker'
import { isMqRead, startTestMqweb, type TestMqweb, type TestMqwebOptions } from './mqweb-test-server'
import { createSecretStore } from './secret-store'
import { ignoreAmbientProxy, startMutualTlsFront, startProxy, startTlsFront } from './test-network'

let dir: string
let mqweb: TestMqweb | undefined

beforeEach(async () => {
  ignoreAmbientProxy()
  dir = await mkdtemp(join(tmpdir(), 'polyscope-ibm-mq-'))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(dir, { recursive: true, force: true })
  if (!mqweb) return
  // ADR 0011: whatever was called, nothing but reads ever reaches the broker.
  const { requests } = mqweb
  await mqweb.close()
  mqweb = undefined
  expect(requests.filter((request) => !isMqRead(request))).toEqual([])
})

const mqwebWith = async (options: TestMqwebOptions = {}) => (mqweb = await startTestMqweb({ queues: [{ name: 'ORDERS.IN', depth: 3 }], ...options }))

/** Settings signing in to the stand-in mqweb with its password. */
const settings = (changes: Partial<NewIbmMqSource> = {}): NewIbmMqSource => ({
  type: 'ibmMq',
  name: 'Orders',
  host: mqweb?.url ?? 'http://127.0.0.1:1',
  queueManager: 'QM1',
  user: 'mquser',
  password: 'passw0rd',
  ...changes
})

const namesOf = (nodes: TreeNode[]) => nodes.map((node) => (node.kind === 'more' ? '…more' : node.kind === 'error' ? node.code : node.name))

const secretsInMemory = () => createSecretStore({ cipher: { encrypt: (text) => Buffer.from(text), decrypt: (encrypted) => encrypted.toString() } })

describe('adding an IBM MQ Source', () => {
  it('is listed with its settings normalised, keeping only whether a password is set', async () => {
    const secrets = secretsInMemory()
    const core = createCore({ secrets })

    const added = await core.addSource(settings({ host: ' mq.internal:9443/ibmmq/console/ ', queueManager: ' QM1 ', user: ' app ' }))

    const expected = {
      id: added.id,
      type: 'ibmMq',
      name: 'Orders',
      host: 'https://mq.internal:9443',
      queueManager: 'QM1',
      auth: 'password',
      user: 'app',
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

  it('keeps a path a reverse proxy adds before mqweb’s own', async () => {
    const core = createCore()

    expect(await core.addSource(settings({ host: 'https://gateway.corp/mq/ibmmq/rest/v1/' }))).toMatchObject({ host: 'https://gateway.corp/mq' })
    expect(await core.addSource(settings({ host: 'https://gateway.corp/mq/' }))).toMatchObject({ host: 'https://gateway.corp/mq' })
  })

  it('needs an address, a queue manager, and a user and password', async () => {
    const core = createCore()

    await expect(core.addSource(settings({ host: ' ' }))).rejects.toMatchObject({ code: 'HOST_REQUIRED' })
    await expect(core.addSource(settings({ host: 'ftp://mq' }))).rejects.toMatchObject({ code: 'INVALID_HOST' })
    await expect(core.addSource(settings({ host: 'mquser:hunter2@mq' }))).rejects.toMatchObject({ code: 'ADDRESS_HOLDS_LOGIN', message: expect.not.stringContaining('hunter2') })
    await expect(core.addSource(settings({ queueManager: ' ' }))).rejects.toMatchObject({ code: 'QUEUE_MANAGER_REQUIRED' })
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
    expect(source).toMatchObject({ id: added.id, type: 'ibmMq', environmentId: prod!.id, queueManager: 'QM1' })
  })
})

describe('editing and removing an IBM MQ Source', () => {
  it('keeps the stored password when it’s left blank, and forgets it with the Source', async () => {
    await mqwebWith()
    const secrets = secretsInMemory()
    const core = createCore({ secrets })
    const { id } = await core.addSource(settings())

    const edited = await core.editSource(id, settings({ name: 'Renamed', password: '' }))

    expect(edited).toMatchObject({ name: 'Renamed', passwordSet: true })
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

    const edited = await core.editSource(id, settings({ auth: 'certificate', certFile: '/certs/mq.p12', passphrase: 'open sesame' }))

    expect(edited).toMatchObject({ auth: 'certificate', user: '', passwordSet: false, certFile: '/certs/mq.p12', passphraseSet: true })
    expect(await secrets.get(id, 'password')).toBeUndefined()
    expect(await secrets.get(id, 'passphrase')).toBe('open sesame')
  })

  it('is disconnected by a change of queue manager, but not of name', async () => {
    await mqwebWith()
    const core = createCore()
    const { id } = await core.addSource(settings())
    await core.connect(id)

    await core.editSource(id, settings({ name: 'Renamed', password: '' }))
    expect(await core.connectionState(id)).toEqual({ state: 'connected' })

    await core.editSource(id, settings({ queueManager: 'QM2', password: '' }))
    expect(await core.connectionState(id)).toEqual({ state: 'disconnected' })
  })
})

/** Adds a Source with `changes`, and expects connecting it to put it in Error with `code`, as testing its settings fails. */
async function expectError(changes: Partial<NewIbmMqSource>, code: string, message: RegExp) {
  const core = createCore()
  await expect(core.testConnection(settings(changes))).rejects.toMatchObject({ code, message: expect.stringMatching(message) })
  const { id } = await core.addSource(settings(changes))
  expect(await core.connectionState(id)).toEqual({ state: 'disconnected' })
  await expect(core.connect(id)).rejects.toMatchObject({ code })
  expect(await core.connectionState(id)).toMatchObject({ state: 'error', code, message: expect.stringMatching(message) })
}

describe('connecting an IBM MQ Source', () => {
  it('starts Disconnected, connects to its group of Queues, and disconnects', async () => {
    await mqwebWith()
    const core = createCore()
    const { id } = await core.addSource(settings())
    expect(await core.connectionState(id)).toEqual({ state: 'disconnected' })

    expect(await core.connect(id)).toEqual([{ kind: 'messageGroup', of: 'queues', name: 'queues', path: 'queues' }])
    expect(await core.connectionState(id)).toEqual({ state: 'connected' })

    await core.disconnect(id)
    expect(await core.connectionState(id)).toEqual({ state: 'disconnected' })
    await expect(core.expand(id, queuesPath)).rejects.toMatchObject({ code: 'SOURCE_DISCONNECTED' })
  })

  it('tests a connection by listing Queues, saving nothing', async () => {
    await mqwebWith()
    const core = createCore()

    await expect(core.testConnection(settings())).resolves.toEqual({})
    expect(await core.listSources()).toEqual([])
    expect(mqweb!.requests.map(({ path }) => path)).toContain('/ibmmq/rest/v1/admin/qmgr/QM1/queue?status=status.currentDepth&attributes=alias.targetName,alias.targetType')
  })

  it('says a server that isn’t there can’t be reached', () => expectError({}, 'UNREACHABLE', /ECONNREFUSED/))

  it('says a password mqweb doesn’t know is refused', async () => {
    await mqwebWith()
    await expectError({ password: 'wrong' }, 'AUTH_FAILED', /MQWB0105E/)
  })

  it.each([
    ['only MQWebUser', 'MQWB0118E', 'Not authorized to open \'SYSTEM.ADMIN.COMMAND.QUEUE\'.'],
    ['no role at all', 'MQWB0108E', 'The authenticated principal is not granted access.'],
    ['a role that doesn’t permit it', 'MQWB0113E', 'User does not have a suitable role.']
  ])('says which role is missing, for a user with %s', async (_, msgId, message) => {
    const failing = { status: 403, msgId, message }
    Object.assign(await mqwebWith(), { failing, failingMqsc: failing })
    await expectError({}, 'MQ_ROLE_REQUIRED', new RegExp(msgId))
  })

  it('says a queue manager mqweb doesn’t know isn’t there', async () => {
    await mqwebWith()
    await expectError({ queueManager: 'QM2' }, 'QUEUE_MANAGER_NOT_FOUND', /MQWB0009E.*QM2/)
  })

  it('says a queue manager that isn’t running can’t be reached, though mqweb can', async () => {
    const failing = { status: 503, msgId: 'MQWB0055E', reasonCode: 2059, message: 'MQRC_Q_MGR_NOT_AVAILABLE.' }
    Object.assign(await mqwebWith(), { failing, failingMqsc: failing })
    await expectError({}, 'UNREACHABLE', /QM1 isn’t running/)
  })

  it('says an mqweb without version 1 of the API can’t list Queues', async () => {
    const failing = { status: 404, msgId: 'MQWB0116E', message: 'The URI cannot be invoked as it does not correspond to an existing REST interface.' }
    Object.assign(await mqwebWith(), { failing, failingMqsc: failing })
    await expectError({}, 'QUEUE_LIST_UNAVAILABLE', /MQWB0116E/)
  })

  it('says a server that isn’t mqweb isn’t', async () => {
    const other = await mqwebWith()
    await expectError({ host: `${other.url}/elsewhere` }, 'NOT_MQWEB', /HTTP 404/)
  })

  it('says a certificate isn’t trusted, until its CA is or it isn’t checked', async () => {
    const front = await startTlsFront((await mqwebWith()).url)
    onTestFinished(front.close)
    await expectError({ host: front.url }, 'CERTIFICATE_UNTRUSTED', /certificate/)

    const core = createCore()
    await expect(core.testConnection(settings({ host: front.url, caBundlePath: front.caPath }))).resolves.toEqual({})
    await expect(core.testConnection(settings({ host: front.url, verifyTls: false }))).resolves.toEqual({})
  })

  it('says a server that doesn’t speak TLS doesn’t', async () => {
    const { port } = await mqwebWith()
    await expectError({ host: `https://127.0.0.1:${port}` }, 'TLS_FAILED', /may not be serving https/)
  })

  it('goes through its proxy', async () => {
    const proxy = await startProxy({ hosts: { 'mq.polyscope.test': '127.0.0.1' } })
    onTestFinished(proxy.close)
    const { port } = await mqwebWith()

    await expect(createCore().testConnection(settings({ host: `http://mq.polyscope.test:${port}`, proxyUrl: proxy.url }))).resolves.toEqual({})
    expect(proxy.forwards).not.toEqual([])
  })

  it('reports a listing that fails once Connected, staying Connected', async () => {
    const server = await mqwebWith()
    const core = createCore()
    const { id } = await core.addSource(settings())
    await core.connect(id)
    server.failing = { status: 403, msgId: 'MQWB0118E', message: 'Not authorized.' }

    expect(await core.expand(id, queuesPath)).toMatchObject([{ kind: 'error', path: queuesPath, code: 'MQ_ROLE_REQUIRED' }])
    expect(await core.connectionState(id)).toEqual({ state: 'connected' })

    delete server.failing
    expect(namesOf(await core.expand(id, queuesPath))).toEqual(['ORDERS.IN'])
  })
})

describe('signing in to mqweb with a client certificate', () => {
  /** An mqweb that takes only a client certificate, and that certificate in files, its key encrypted and not. */
  const mutual = async () => {
    const front = await startMutualTlsFront((await mqwebWith({ basicAuth: false })).port)
    onTestFinished(front.close)
    const write = async (name: string, content: string) => {
      const path = join(dir, name)
      await writeFile(path, content)
      return path
    }
    const encrypted = createPrivateKey(front.key).export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'open sesame' }) as string
    return {
      settings: (changes: Partial<NewIbmMqSource>) =>
        settings({ host: `https://127.0.0.1:${front.port}`, auth: 'certificate', caBundlePath: join(dir, 'ca.pem'), user: '', password: '', ...changes }),
      ca: await write('ca.pem', front.ca),
      cert: await write('cert.pem', front.cert),
      key: await write('key.pem', front.key),
      encryptedKey: await write('encrypted-key.pem', encrypted),
      both: await write('both.pem', `${front.cert}\n${front.key}`),
      otherKey: await write('other-key.pem', execFileSync('openssl', ['genpkey', '-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-256']).toString())
    }
  }

  it('signs in with a PEM certificate and its key, in one file or two, or as PKCS #12', async () => {
    const files = await mutual()
    const core = createCore()
    const p12 = join(dir, 'mq.p12')
    execFileSync('openssl', ['pkcs12', '-export', '-in', files.cert, '-inkey', files.key, '-out', p12, '-passout', 'pass:open sesame'])

    await expect(core.testConnection(files.settings({ certFile: files.cert, keyFile: files.key }))).resolves.toEqual({})
    await expect(core.testConnection(files.settings({ certFile: files.both }))).resolves.toEqual({})
    await expect(core.testConnection(files.settings({ certFile: files.cert, keyFile: files.encryptedKey, passphrase: 'open sesame' }))).resolves.toEqual({})
    await expect(core.testConnection(files.settings({ certFile: p12, passphrase: 'open sesame' }))).resolves.toEqual({})
    await expect(core.testConnection(files.settings({ certFile: p12 }))).rejects.toMatchObject({ code: 'PASSPHRASE_REQUIRED' })
  })

  it('takes a certificate replaced by one that isn’t encrypted, though a passphrase is still stored', async () => {
    const files = await mutual()
    const p12 = join(dir, 'open.p12')
    execFileSync('openssl', ['pkcs12', '-export', '-in', files.cert, '-inkey', files.key, '-out', p12, '-passout', 'pass:'])

    await expect(createCore().testConnection(files.settings({ certFile: p12, passphrase: 'open sesame' }))).resolves.toEqual({})
  })

  it('says what’s wrong with a certificate it can’t use', async () => {
    const files = await mutual()
    const core = createCore()
    const failing = (changes: Partial<NewIbmMqSource>) => expect(core.testConnection(files.settings(changes))).rejects

    await failing({ certFile: join(dir, 'nope.pem') }).toMatchObject({ code: 'CERTIFICATE_UNREADABLE' })
    await failing({ certFile: files.cert, keyFile: join(dir, 'nope.pem') }).toMatchObject({ code: 'CERTIFICATE_UNREADABLE' })
    await failing({ certFile: files.cert }).toMatchObject({ code: 'CERTIFICATE_UNREADABLE', message: expect.stringMatching(/no private key/) })
    await failing({ certFile: files.cert, keyFile: files.otherKey }).toMatchObject({ code: 'CERTIFICATE_UNREADABLE' })
    await failing({ certFile: files.cert, keyFile: files.encryptedKey }).toMatchObject({ code: 'PASSPHRASE_REQUIRED' })
    await failing({ certFile: files.cert, keyFile: files.encryptedKey, passphrase: 'wrong' }).toMatchObject({ code: 'PASSPHRASE_WRONG' })
  })

  it('says a server asking for a certificate refused a connection without one', async () => {
    const files = await mutual()
    await expect(createCore().testConnection(files.settings({ auth: 'password', user: 'mquser', password: 'passw0rd' }))).rejects.toMatchObject({
      code: 'TLS_FAILED',
      message: expect.stringMatching(/may want a client certificate/)
    })
  })
})

describe('an IBM MQ Source’s tree', () => {
  const connected = async (options: TestMqwebOptions) => {
    await mqwebWith(options)
    const core = createCore()
    const { id } = await core.addSource(settings())
    await core.connect(id)
    return { core, id }
  }

  it('lists local and alias Queues with their depths, marking the Dead-letter Queue', async () => {
    const { core, id } = await connected({
      deadLetterQueue: 'ORDERS.DEAD',
      queues: [
        { name: 'SYSTEM.ADMIN.COMMAND.QUEUE', depth: 2 },
        { name: 'ORDERS.IN', depth: 7 },
        { name: 'ORDERS.DEAD', depth: 1 },
        { name: 'ORDERS.ALIAS', type: 'alias', target: 'ORDERS.IN' },
        { name: 'ORDERS.REMOTE.ALIAS', type: 'alias', target: 'ORDERS.REMOTE' },
        // Its topic shares a queue's name, but holds nothing.
        { name: 'ORDERS.TOPIC.ALIAS', type: 'alias', target: 'ORDERS.IN', targetType: 'topic' },
        { name: 'ORDERS.REMOTE', type: 'remote' },
        { name: 'ORDERS.MODEL', type: 'model' },
        { name: 'payments/eu' }
      ]
    })

    expect(await core.expand(id, queuesPath)).toEqual([
      { kind: 'queue', name: 'ORDERS.ALIAS', path: 'queues/ORDERS.ALIAS', depth: 7 },
      { kind: 'queue', name: 'ORDERS.DEAD', path: 'queues/ORDERS.DEAD', depth: 1, deadLetter: true },
      { kind: 'queue', name: 'ORDERS.IN', path: 'queues/ORDERS.IN', depth: 7 },
      { kind: 'queue', name: 'ORDERS.REMOTE.ALIAS', path: 'queues/ORDERS.REMOTE.ALIAS' },
      { kind: 'queue', name: 'ORDERS.TOPIC.ALIAS', path: 'queues/ORDERS.TOPIC.ALIAS' },
      { kind: 'queue', name: 'payments/eu', path: 'queues/payments%2Feu', depth: 0 }
    ])
  })

  it('shows a system queue only when it’s the Dead-letter Queue', async () => {
    const { core, id } = await connected({
      deadLetterQueue: 'SYSTEM.DEAD.LETTER.QUEUE',
      queues: [{ name: 'SYSTEM.DEAD.LETTER.QUEUE', depth: 4 }, { name: 'SYSTEM.DEFAULT.LOCAL.QUEUE' }, { name: 'ORDERS.IN' }]
    })

    expect(await core.expand(id, queuesPath)).toMatchObject([{ name: 'ORDERS.IN' }, { name: 'SYSTEM.DEAD.LETTER.QUEUE', depth: 4, deadLetter: true }])
  })

  it.each([
    ['an mqweb too old to tell', { status: 400, msgId: 'MQWB0019E', message: 'The type is not valid.' }],
    ['a user refused the command', { status: 403, msgId: 'MQWB0113E', message: 'No suitable role.' }],
    ['a reverse proxy letting only GETs through', { status: 405 }]
  ])('still lists Queues, marking none, when the Dead-letter Queue can’t be told: %s', async (_, failure) => {
    const { core, id } = await connected({ deadLetterQueue: 'ORDERS.IN' })
    mqweb!.failingMqsc = failure

    expect(await core.expand(id, queuesPath)).toEqual([{ kind: 'queue', name: 'ORDERS.IN', path: 'queues/ORDERS.IN', depth: 3 }])
  })

  it('pages through thousands of Queues, each once, in order, asking mqweb once', async () => {
    const all = Array.from({ length: 2_345 }, (_, i) => `APP.${i + 1}`)
    const { core, id } = await connected({ queues: all.toReversed().map((name) => ({ name })) })
    mqweb!.requests.length = 0

    const listed: string[] = []
    let cursor: string | undefined
    do {
      const nodes = await core.expand(id, queuesPath, cursor)
      const more = nodes.find((node) => node.kind === 'more')
      cursor = more?.cursor
      const queues = nodes.filter((node): node is QueueNode => node.kind === 'queue')
      expect(queues.length).toBeLessThanOrEqual(100)
      listed.push(...queues.map(({ name }) => name))
    } while (cursor !== undefined)

    expect(listed).toEqual(all)
    expect(mqweb!.requests.filter(({ method }) => method === 'GET')).toHaveLength(1)
  })

  it('tells the depths as they are now when it’s listed again', async () => {
    const { core, id } = await connected({ queues: [{ name: 'ORDERS.IN', depth: 3 }] })
    expect(await core.expand(id, queuesPath)).toMatchObject([{ name: 'ORDERS.IN', depth: 3 }])

    mqweb!.queues[0]!.depth = 0
    expect(await core.expand(id, queuesPath)).toMatchObject([{ name: 'ORDERS.IN', depth: 0 }])
  })

  it('has no files or logs to open', async () => {
    const { core, id } = await connected({})

    await expect(core.openFile(id, 'queues/ORDERS.IN')).rejects.toMatchObject({ code: 'NOT_A_FILE' })
    await expect(core.openLog(id, 'queues/ORDERS.IN')).rejects.toMatchObject({ code: 'NOT_A_LOG_STREAM' })
  })
})

describe.skipIf(!testMqBroker)('an IBM MQ Source on the test broker', { timeout: 20_000 }, () => {
  const broker = (changes: Partial<NewIbmMqSource> = {}) =>
    settings({ host: testMqBroker!.url, user: 'ro', password: testMqBroker!.password, caBundlePath: testMqBroker!.caPath, ...changes })

  it('connects with only MQWebAdminRO, and lists the seeded Queues', async () => {
    const core = createCore()
    const { id } = await core.addSource(broker())
    await core.connect(id)

    expect(await core.expand(id, queuesPath)).toEqual(
      expect.arrayContaining([
        { kind: 'queue', name: 'ORDERS.IN', path: 'queues/ORDERS.IN', depth: 3 },
        expect.objectContaining({ name: 'DEV.DEAD.LETTER.QUEUE', deadLetter: true })
      ])
    )
  })

  it.each([
    ['a wrong password', { password: 'wrong' }, 'AUTH_FAILED'],
    ['a user with only MQWebUser', { user: 'app' }, 'MQ_ROLE_REQUIRED'],
    ['an unknown queue manager', { queueManager: 'NOPE' }, 'QUEUE_MANAGER_NOT_FOUND'],
    ['a name no queue manager can have', { queueManager: 'not a name' }, 'QUEUE_MANAGER_NOT_FOUND'],
    ['a certificate it doesn’t trust', { caBundlePath: '' }, 'CERTIFICATE_UNTRUSTED']
  ])('reports %s', async (_, changes, code) => {
    await expect(createCore().testConnection(broker(changes))).rejects.toMatchObject({ code })
  })
})
