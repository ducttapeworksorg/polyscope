import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { messagePreviewLength, queuePathOf, queuesPath, type NewIbmMqSource, type PeekedQueue } from '@shared/core-api'
import { createCore } from './core'
import { testMqBroker } from './mq-test-broker'
import { isMqRead, startTestMqweb, type TestMqMessage, type TestMqweb, type TestMqwebOptions } from './mqweb-test-server'
import { ignoreAmbientProxy } from './test-network'

let dir: string
let mqweb: TestMqweb | undefined

beforeEach(async () => {
  ignoreAmbientProxy()
  dir = await mkdtemp(join(tmpdir(), 'polyscope-ibm-mq-peek-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
  if (!mqweb) return
  // ADR 0011: whatever was called, nothing but reads ever reaches the broker.
  const { requests } = mqweb
  await mqweb.close()
  mqweb = undefined
  expect(requests.filter((request) => !isMqRead(request))).toEqual([])
})

const settings = (changes: Partial<NewIbmMqSource> = {}): NewIbmMqSource => ({
  type: 'ibmMq',
  name: 'Orders',
  host: mqweb?.url ?? 'http://127.0.0.1:1',
  queueManager: 'QM1',
  user: 'mquser',
  password: 'passw0rd',
  ...changes
})

const orders = queuePathOf('ORDERS.IN')

/** `count` Messages, `order 1` on, whose IDs are `id-1` on. */
const numbered = (count: number, from = 1): TestMqMessage[] => Array.from({ length: count }, (_, i) => ({ id: `id-${from + i}`, payload: `order ${from + i}` }))

/** A core Connected to a stand-in mqweb, with the Queue ORDERS.IN holding `messages`. */
async function connected(messages: TestMqMessage[] = [], options: TestMqwebOptions = {}) {
  const server = (mqweb = await startTestMqweb({ queues: [{ name: 'ORDERS.IN', messages }], ...options }))
  const core = createCore()
  const { id } = await core.addSource(settings())
  await core.connect(id)
  return { core, id, server }
}

const idsOf = ({ messages }: PeekedQueue) => messages.map(({ id }) => id)
const idRange = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `id-${from + i}`)

describe('Peeking an IBM MQ Queue', () => {
  it('shows its first Messages in delivery order, with what mqweb lists of each', async () => {
    const { core, id } = await connected([{ id: 'a1', payload: 'one', correlationId: 'c1' }, { id: 'a2', payload: 'x', format: 'MQHRF2' }, { id: 'a3', payload: 'x', format: '' }])
    const before = Date.now()

    const peeked = await core.peekQueue(id, orders)

    expect(peeked).toEqual({
      view: 'messages',
      path: orders,
      name: 'ORDERS.IN',
      firstNMessages: 100,
      offersTime: false,
      peekedAt: expect.any(Number),
      messages: [{ id: 'a1', format: 'MQSTR', correlationId: 'c1' }, { id: 'a2', format: 'MQHRF2' }, { id: 'a3' }],
      depth: 3
    })
    expect(peeked.peekedAt).toBeGreaterThanOrEqual(before)
  })

  it('tells how many Messages are waiting, an alias’s being its target’s, though not all can be Peeked, and without it if mqweb won’t say', async () => {
    const { core, id, server } = await connected([], {
      queues: [
        { name: 'ORDERS.IN', messages: numbered(1), depth: 4 },
        { name: 'ALIAS', type: 'alias', target: 'ORDERS.IN' }
      ]
    })
    for (const name of ['ORDERS.IN', 'ALIAS']) expect(await core.peekQueue(id, queuePathOf(name))).toMatchObject({ messages: [{ id: 'id-1' }], depth: 4 })

    server.failing = { status: 500 }
    const peeked = await core.peekQueue(id, orders)
    expect(idsOf(peeked)).toEqual(['id-1'])
    expect(peeked).not.toHaveProperty('depth')
  })

  it('shows 100 at first, and goes on a page at a time to the last', async () => {
    const { core, id } = await connected(numbered(250))

    const first = await core.peekQueue(id, orders)
    const second = await core.peekQueue(id, orders, { cursor: first.cursor! })
    const third = await core.peekQueue(id, orders, { cursor: second.cursor! })

    expect(idsOf(first)).toEqual(idRange(1, 100))
    expect(idsOf(second)).toEqual(idRange(101, 200))
    expect(idsOf(third)).toEqual(idRange(201, 250))
    expect(third.cursor).toBeUndefined()
  })

  it('has no more to show when the page ends with the last Message', async () => {
    const { core, id } = await connected(numbered(4))

    const first = await core.peekQueue(id, orders, { firstNMessages: 2 })
    const second = await core.peekQueue(id, orders, { firstNMessages: 2, cursor: first.cursor! })

    expect(idsOf(second)).toEqual(['id-3', 'id-4'])
    expect(second.cursor).toBeUndefined()
  })

  it('goes on after the Messages shown, though some have been taken since', async () => {
    const { core, id, server } = await connected(numbered(10))
    const first = await core.peekQueue(id, orders, { firstNMessages: 4 })

    server.queues[0]!.messages = numbered(8, 3)
    expect(idsOf(await core.peekQueue(id, orders, { firstNMessages: 4, cursor: first.cursor! }))).toEqual(idRange(5, 8))

    // All of those shown, and one that wasn't.
    server.queues[0]!.messages = numbered(5, 6)
    expect(idsOf(await core.peekQueue(id, orders, { firstNMessages: 4, cursor: first.cursor! }))).toEqual(idRange(6, 9))
  })

  it('leaves out Messages that came in ahead of those shown, however many, until it’s Peeked again', async () => {
    const { core, id, server } = await connected(numbered(4))
    const first = await core.peekQueue(id, orders, { firstNMessages: 2 })
    const urgent = Array.from({ length: 50 }, (_, i) => ({ id: `urgent-${i}`, payload: 'now' }))

    server.queues[0]!.messages = [...urgent, ...numbered(4)]

    expect(idsOf(await core.peekQueue(id, orders, { firstNMessages: 2, cursor: first.cursor! }))).toEqual(['id-3', 'id-4'])
    expect(idsOf(await core.peekQueue(id, orders, { firstNMessages: 2 }))).toEqual(['urgent-0', 'urgent-1'])
  })

  it('leaves out those that came in among the ones shown, as higher priorities do', async () => {
    const high = Array.from({ length: 3 }, (_, i) => ({ id: `high-${i}`, payload: 'now' }))
    const later = Array.from({ length: 60 }, (_, i) => ({ id: `later-${i}`, payload: 'now' }))
    const { core, id, server } = await connected([...high, ...numbered(6)])
    const first = await core.peekQueue(id, orders, { firstNMessages: 5 })

    server.queues[0]!.messages = [...high, ...later, ...numbered(6)]
    expect(idsOf(await core.peekQueue(id, orders, { firstNMessages: 5, cursor: first.cursor! }))).toEqual(idRange(3, 6))
  })

  it('goes on after the last one shown, though an earlier one was put back at the end', async () => {
    const { core, id, server } = await connected(numbered(4))
    const first = await core.peekQueue(id, orders, { firstNMessages: 2 })

    server.queues[0]!.messages = [...numbered(3, 2), ...numbered(1)]
    expect(idsOf(await core.peekQueue(id, orders, { firstNMessages: 2, cursor: first.cursor! }))).toEqual(['id-3', 'id-4'])
  })

  it('says the payload of a Message with an earlier one’s ID can’t be read, as mqweb would give the earlier one’s', async () => {
    const { core, id } = await connected([{ id: 'same', payload: 'one' }, { id: 'same', payload: 'two' }, { id: 'other', payload: 'three' }])
    const { messages } = await core.peekQueue(id, orders)
    expect(messages.map(({ details }) => details?.state)).toEqual([undefined, 'unreadable', undefined])
  })

  it('shows every Message once, though an application gave them all the same ID', async () => {
    const { core, id } = await connected(Array.from({ length: 5 }, () => ({ id: 'same', payload: 'x' })))

    const first = await core.peekQueue(id, orders, { firstNMessages: 3 })
    const second = await core.peekQueue(id, orders, { firstNMessages: 3, cursor: first.cursor! })

    expect([first.messages.length, second.messages.length, second.cursor]).toEqual([3, 2, undefined])
  })

  it('shows an empty Queue as empty, and what has come since once it’s Peeked again', async () => {
    const { core, id, server } = await connected()
    expect(await core.peekQueue(id, orders)).toMatchObject({ messages: [] })

    server.queues[0]!.messages = numbered(1)
    expect(idsOf(await core.peekQueue(id, orders))).toEqual(['id-1'])
  })

  it('shows an alias’s target’s Messages', async () => {
    const { core, id } = await connected([], { queues: [{ name: 'IN', messages: numbered(1) }, { name: 'ALIAS', type: 'alias', target: 'IN' }] })
    expect(await core.peekQueue(id, queuePathOf('ALIAS'))).toMatchObject({ name: 'ALIAS', messages: [{ id: 'id-1' }] })
  })

  it('Peeks a Queue whose name means something in a path', async () => {
    const { core, id } = await connected([], { queues: [{ name: 'orders/in%1', messages: numbered(1) }] })
    expect(await core.peekQueue(id, queuePathOf('orders/in%1'))).toMatchObject({ name: 'orders/in%1', messages: [{ id: 'id-1' }] })
  })
})

describe('the First N Messages of a Source', () => {
  it('is the Settings default until the Source remembers its own, and again once that’s forgotten', async () => {
    const { core, id } = await connected(numbered(5))
    await core.updateSettings({ defaultFirstNMessages: 3 })
    expect(await core.peekQueue(id, orders)).toMatchObject({ firstNMessages: 3, messages: { length: 3 } })

    await core.rememberFirstNMessages(id, 2)
    expect(await core.connectionState(id)).toEqual({ state: 'connected' })
    expect(await core.peekQueue(id, orders)).toMatchObject({ firstNMessages: 2, messages: { length: 2 } })

    await core.rememberFirstNMessages(id, null)
    expect((await core.listSources())[0]).not.toHaveProperty('firstNMessages')
    expect(await core.peekQueue(id, orders)).toMatchObject({ firstNMessages: 3 })
  })

  it('outlives a restart, editing the Source, and comes along when it’s duplicated', async () => {
    const dataDir = join(dir, 'user-data')
    const core = createCore({ dataDir })
    const { id } = await core.addSource(settings())
    await core.rememberFirstNMessages(id, 500)
    await core.editSource(id, settings({ queueManager: 'QM2' }))
    await core.duplicateSource(id)

    expect((await createCore({ dataDir }).listSources()).map((source) => source.firstNMessages)).toEqual([500, 500])
  })

  it('must be a whole number greater than zero', async () => {
    const { core, id } = await connected(numbered(1))
    for (const count of [0, -5, 1.5, Number.NaN, 'all' as unknown as number]) {
      await expect(core.rememberFirstNMessages(id, count)).rejects.toMatchObject({ code: 'INVALID_MESSAGE_COUNT' })
      await expect(core.peekQueue(id, orders, { firstNMessages: count })).rejects.toMatchObject({ code: 'INVALID_MESSAGE_COUNT' })
      await expect(core.updateSettings({ defaultFirstNMessages: count })).rejects.toMatchObject({ code: 'INVALID_SETTINGS' })
    }
  })
})

describe('the details of an IBM MQ Queue’s Messages', () => {
  const detailsOf = async (...messages: TestMqMessage[]) => {
    const { core, id } = await connected(messages.map((message, i) => ({ id: `id-${i}`, ...message })))
    return core.peekDetails(id, orders, messages.map((_, i) => `id-${i}`))
  }

  it('are the size and start of each payload, on one line', async () => {
    const long = '€'.repeat(5_000)
    expect(await detailsOf({ payload: '\n{\n\t"order": 1\u0000\r\n}' }, { payload: '' }, { payload: long })).toEqual([
      { state: 'read', size: 18, preview: '{ "order": 1 }' },
      { state: 'read', size: 0, preview: '' },
      { state: 'read', size: 15_000, preview: `${'€'.repeat(messagePreviewLength - 1)}…` }
    ])
  })

  it('say which payloads can’t be read, and which Messages have gone, telling the rest', async () => {
    const { core, id } = await connected([{ id: 'binary', payload: 'x', format: 'MQDEAD' }, ...numbered(1)])
    expect(await core.peekDetails(id, orders, ['binary', 'taken', 'id-1'])).toEqual([
      { state: 'unreadable', message: expect.stringMatching(/MQWB0309E/) },
      { state: 'gone' },
      { state: 'read', size: 7, preview: 'order 1' }
    ])
  })

  it('say a Queue whose Messages can no longer be got can’t be Peeked, not that they’ve gone', async () => {
    const { core, id, server } = await connected(numbered(2))
    server.queues[0]!.inhibitGet = true
    await expect(core.peekDetails(id, orders, ['id-1', 'id-2'])).rejects.toMatchObject({ code: 'QUEUE_PEEKING_DISABLED' })
  })

  it('are told of many Messages in the order asked, but not of any number at once', async () => {
    const { core, id } = await connected(numbered(101))
    const details = await core.peekDetails(id, orders, idRange(1, 100))
    expect(details).toMatchObject(idRange(1, 100).map((_, i) => ({ preview: `order ${i + 1}` })))
    await expect(core.peekDetails(id, orders, idRange(1, 101))).rejects.toMatchObject({ code: 'TOO_MANY_MESSAGES' })
  })
})

describe('a Queue that can’t be Peeked', () => {
  const unpeekable: TestMqwebOptions = {
    queues: [
      { name: 'REMOTE', type: 'remote' },
      { name: 'MODEL', type: 'model' },
      { name: 'REMOTE.ALIAS', type: 'alias', target: 'REMOTE' },
      { name: 'TOPIC.ALIAS', type: 'alias', target: 'NEWS', targetType: 'topic' },
      { name: 'NOGET', inhibitGet: true, messages: numbered(1) },
      { name: 'NOGET.ALIAS', type: 'alias', target: 'NOGET' },
      { name: 'IN', messages: numbered(1) },
      { name: 'ALIAS.NOGET', type: 'alias', target: 'IN', inhibitGet: true }
    ]
  }

  it.each([
    ['REMOTE', 'QUEUE_NOT_PEEKABLE'],
    ['MODEL', 'QUEUE_NOT_PEEKABLE'],
    ['REMOTE.ALIAS', 'QUEUE_NOT_PEEKABLE'],
    ['TOPIC.ALIAS', 'QUEUE_NOT_PEEKABLE'],
    ['NOGET', 'QUEUE_PEEKING_DISABLED'],
    ['NOGET.ALIAS', 'QUEUE_PEEKING_DISABLED'],
    ['ALIAS.NOGET', 'QUEUE_PEEKING_DISABLED'],
    ['NO.SUCH.QUEUE', 'NOT_FOUND']
  ])('says why: %s, %s', async (name, code) => {
    const { core, id } = await connected([], unpeekable)
    await expect(core.peekQueue(id, queuePathOf(name))).rejects.toMatchObject({ code })
    expect(await core.connectionState(id)).toEqual({ state: 'connected' })
  })

  it('says so when getting from it is disabled between its pages', async () => {
    const { core, id, server } = await connected(numbered(4))
    const first = await core.peekQueue(id, orders, { firstNMessages: 2 })
    server.queues[0]!.inhibitGet = true
    await expect(core.peekQueue(id, orders, { firstNMessages: 2, cursor: first.cursor! })).rejects.toMatchObject({ code: 'QUEUE_PEEKING_DISABLED' })
  })

  it.each([
    ['the MQWebUser role', { status: 403, msgId: 'MQWB0108E', message: "The authenticated principal 'ro' is not granted access to any of the required roles: 'MQWebUser'." }],
    ['MQ’s authority to browse it', { status: 403, msgId: 'MQWB0103E', reasonCode: 2035, message: "Not authorized to browse from 'ORDERS.IN'." }]
  ])('says when the user lacks %s', async (_, failure) => {
    const { core, id, server } = await connected(numbered(1))
    server.failingMessaging = failure
    await expect(core.peekQueue(id, orders)).rejects.toMatchObject({ code: 'PEEK_NOT_PERMITTED', message: expect.stringContaining(failure.msgId) })
    await expect(core.peekDetails(id, orders, ['id-1'])).rejects.toMatchObject({ code: 'PEEK_NOT_PERMITTED' })
  })

  it('is anything but a Queue of a Connected Message Source', async () => {
    const { core, id } = await connected()
    const local = await core.addSource({ type: 'local', name: 'Disk', rootPath: dir })
    await core.connect(local.id)

    await expect(core.peekQueue(id, queuesPath)).rejects.toMatchObject({ code: 'NOT_A_QUEUE' })
    await expect(core.peekQueue(local.id, orders)).rejects.toMatchObject({ code: 'NOT_A_QUEUE' })
    await core.disconnect(id)
    await expect(core.peekQueue(id, orders)).rejects.toMatchObject({ code: 'SOURCE_DISCONNECTED' })
  })
})

describe('the version of MQ', () => {
  const messagingPaths = (server: TestMqweb) => server.requests.map(({ path }) => path).filter((path) => path.includes('/messaging/'))

  it.each(['9.0.5.0', '9.1.0.11', '9.1.2.0'])('has to be 9.1.3 or later to Peek, though %s lists Queues', async (version) => {
    const { core, id, server } = await connected(numbered(1), { version })

    expect(await core.expand(id, queuesPath)).toMatchObject([{ name: 'ORDERS.IN', depth: 1 }])
    await expect(core.peekQueue(id, orders)).rejects.toMatchObject({ code: 'PEEK_UNSUPPORTED', message: expect.stringContaining(version) })
    expect(messagingPaths(server)).toEqual([])
  })

  it.each([
    ['9.1.3.0', 'v1'],
    ['9.1.4.0', 'v1'],
    ['9.1.5.0', 'v2'],
    ['9.2.0.0', 'v2'],
    ['10.0.1.0', 'v2']
  ])('decides the API’s: %s is asked with %s', async (version, api) => {
    const { core, id, server } = await connected(numbered(1), { version })

    expect(idsOf(await core.peekQueue(id, orders))).toEqual(['id-1'])
    expect(await core.peekDetails(id, orders, ['id-1'])).toMatchObject([{ preview: 'order 1' }])
    const paths = messagingPaths(server)
    expect(paths).toHaveLength(2)
    for (const path of paths) expect(path).toContain(`/rest/${api}/messaging/`)
  })

  it('needn’t be known: a mqweb that won’t tell is Peeked if it can be', async () => {
    const failure = { status: 403, msgId: 'MQWB0108E', message: 'Not granted.' }
    const { core, id, server } = await connected(numbered(1))
    server.failingVersion = failure
    expect(idsOf(await core.peekQueue(id, orders))).toEqual(['id-1'])
  })

  it('says a mqweb that won’t tell, and can’t Peek, can’t', async () => {
    const { core, id, server } = await connected(numbered(1), { version: '9.1.0.0' })
    server.failingVersion = { status: 403, msgId: 'MQWB0108E', message: 'Not granted.' }
    await expect(core.peekQueue(id, orders)).rejects.toMatchObject({ code: 'PEEK_UNSUPPORTED' })
  })
})

describe.skipIf(!testMqBroker)('Peeking on the test broker', { timeout: 20_000 }, () => {
  const broker = async (user = 'peek') => {
    const core = createCore()
    const { id } = await core.addSource(settings({ host: testMqBroker!.url, user, password: testMqBroker!.password, caBundlePath: testMqBroker!.caPath }))
    await core.connect(id)
    return { core, id }
  }

  it('lists Messages as MQ delivers them, a higher priority first', async () => {
    const { core, id } = await broker()
    const path = queuePathOf('ORDERS.PRIORITY')
    const { messages } = await core.peekQueue(id, path)
    expect(await core.peekDetails(id, path, messages.map((message) => message.id))).toMatchObject([{ preview: 'urgent' }, { preview: 'routine' }])
  })

  it('says a payload that isn’t text can’t be read, and that a Message isn’t there', async () => {
    const { core, id } = await broker()
    const path = queuePathOf('ORDERS.BINARY')
    const { messages } = await core.peekQueue(id, path)
    expect(messages).toEqual([{ id: expect.stringMatching(/^[0-9a-f]{48}$/) }])
    expect(await core.peekDetails(id, path, [messages[0]!.id, '0'.repeat(47) + '1'])).toMatchObject([{ state: 'unreadable' }, { state: 'gone' }])
  })

  it.each([
    ['ORDERS.NOGET', 'QUEUE_PEEKING_DISABLED'],
    ['ORDERS.NOGET.ALIAS', 'QUEUE_PEEKING_DISABLED'],
    ['ORDERS.REMOTE', 'QUEUE_NOT_PEEKABLE'],
    ['ORDERS.MODEL', 'QUEUE_NOT_PEEKABLE'],
    ['ORDERS.TOPIC.ALIAS', 'QUEUE_NOT_PEEKABLE'],
    ['orders/in%1', 'PEEK_NOT_PERMITTED']
  ])('says why %s can’t be Peeked: %s', async (name, code) => {
    const { core, id } = await broker()
    await expect(core.peekQueue(id, queuePathOf(name))).rejects.toMatchObject({ code })
  })

  it('says a user with only MQWebAdminRO can’t Peek', async () => {
    const { core, id } = await broker('ro')
    await expect(core.peekQueue(id, orders)).rejects.toMatchObject({ code: 'PEEK_NOT_PERMITTED', message: expect.stringContaining('MQWebUser') })
  })
})
