import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { queuePathOf, queuesPath, topicPathOf } from '@shared/core-api'
import type { CaughtMessage, MessageSource } from './message-source'
import { describeMessageSourceContract } from './message-source-contract'
import { startTestSemp, type TestSemp } from './semp-test-server'
import { createSolaceMessageSource, type SempTarget, type SolaceTarget } from './solace-message-source'
import { publishToSolace, realSolclient, serveSolaceTls, solaceClientsOf, solaceHeldForClients, solaceStateOf, subscribeToSolace, takeAndGiveBack, testMessagingTarget, testSempTarget, testSolaceBroker } from './solace-test-broker'
import { loadSolclient } from './solclient'
import { installTestSolclient, testClientUser, type TestSolaceMessage } from './solclient-test-package'
import { startMutualTlsFront, startTlsFront } from './test-network'

const listing = { peek: false, follow: false, queueDepth: true, messageTime: true }
const peeking = { ...listing, peek: true, follow: true }
const naming = { ...peeking, queueDepth: false }
/** The Queues tests/solace/broker.sh seeds, which the stand-in has too. */
const seeded = {
  queue: 'orders.in',
  payloads: ['one', 'two', 'three'],
  properties: { correlationId: 'c-1', format: 'TEXT', persistent: true },
  missingMessage: 'rmid1:00000-00000000000-00000000-ffffffff',
  emptyQueue: 'orders.empty',
  deadLetterQueue: 'orders.dead',
  systemPrefix: '#'
}
/** The Topic Subscriptions the contract's Source has saved, and those it Follows. */
const followed = {
  saved: ['orders/eu', 'contract/>'],
  pattern: 'contract/>',
  covered: ['contract/new', 'contract/eu/new'] as [string, string],
  other: 'elsewhere/new',
  shared: ['#share/app/contract/>', '#noexport/#share/app/contract/>']
}
/** So few that SEMP takes several pages to tell of them all. */
const pageSize = 2

const noClient: SolaceTarget['client'] = { isSet: () => false, load: () => Promise.reject(new Error('Never loaded')) }
const clientIn = (folder: string): SolaceTarget['client'] => ({ isSet: () => true, load: () => loadSolclient(folder) })

/** The same broker's Queues as a user with no SEMP login names them. */
const named = { named: ['#DEAD_MSG_QUEUE', 'orders.in', 'orders.empty'] }
const seededNamed = { ...seeded, deadLetterQueue: '#DEAD_MSG_QUEUE' }

describe('Solace against stand-ins', () => {
  let semp: TestSemp
  let dir: string
  let solclient: Awaited<ReturnType<typeof installTestSolclient>>

  beforeAll(async () => {
    semp = await startTestSemp({
      queues: [
        { name: '#DEAD_MSG_QUEUE' },
        { name: '#internal/audit' },
        { name: 'orders.dead' },
        { name: 'orders.in', depth: 3, deadMsgQueue: 'orders.dead' },
        { name: 'orders.empty' },
        { name: 'payments/eu%1' }
      ]
    })
    dir = await mkdtemp(join(tmpdir(), 'polyscope-solclient-'))
    const messages = seeded.payloads.map((payload, i): TestSolaceMessage => ({ id: `rmid1:0-0-0-${i + 1}`, payload, time: Date.UTC(2026, 11, 1, 9, i), correlationId: 'c-1' }))
    solclient = await installTestSolclient(dir, { queues: [{ name: 'orders.in', messages }, { name: 'orders.empty' }, { name: 'orders.dead' }], forbiddenTopics: ['secret/x'] })
  })

  afterAll(async () => {
    await semp.close()
    expect(semp.requests.filter(({ method }) => method !== 'GET')).toEqual([])
    expect(solclient.taken()).toEqual([])
    await rm(dir, { recursive: true, force: true })
  })

  const sempTarget = (): SempTarget => ({ host: semp.url, messageVpn: 'default', signIn: { user: semp.user, password: semp.password }, verifyTls: true, proxyUrl: '' })
  const messaging = async () => ({ host: 'tcp://solace.test:55555', messageVpn: 'default', signIn: testClientUser, verifyTls: true })
  const topics = { ...followed, publish: async (topic: string, payload: string) => solclient.publish(topic, { payload }), heldForClients: async () => solclient.heldForClients() }
  // SEMP tells how deep a queue is, and a read of it changes nothing, as the requests are checked to be; the client's calls are too.
  const untouched = async () => ({ depth: semp.queues.find(({ name }) => name === seeded.queue)?.depth ?? 0, deliveries: [0, 0, 0] })
  const subject = (target: Omit<SolaceTarget, 'client'>, client: SolaceTarget['client']) => createSolaceMessageSource({ ...target, client }, { pageSize })

  describeMessageSourceContract('Solace with only SEMP', listing, async () => ({ messageSource: subject({ queues: { semp: sempTarget() } }, noClient), untouched, ...seeded }))
  describeMessageSourceContract('Solace with SEMP and its client', peeking, async () => ({ messageSource: subject({ queues: { semp: sempTarget() }, messaging, topics: followed.saved }, clientIn(dir)), untouched, topics, ...seeded }))
  describeMessageSourceContract('Solace with only its client', naming, async () => ({ messageSource: subject({ queues: named, messaging, topics: followed.saved }, clientIn(dir)), untouched, topics, ...seededNamed }))

  /** A Topic Subscription Followed with the stand-in, and what it catches. */
  const following = async (topic: string) => {
    const source = subject({ queues: named, messaging }, clientIn(dir))
    onTestFinished(() => source.close())
    const caught: CaughtMessage[] = []
    const follow = await source.followTopic(topicPathOf(topic), (message) => caught.push(message))
    return { source, caught, follow }
  }

  it('gives a caught Message all its publisher said, but no ID, nor anything a direct Message doesn’t tell', async () => {
    const { caught } = await following('told/*')
    solclient.publish('told/x', { payload: '{"order":1}', contentType: 'application/json', correlationId: 'c-9', applicationMessageId: 'app-1', time: 1_000, userProperties: { tenant: 'eu' } })
    await expect.poll(() => caught.length).toBe(1)
    expect(caught[0]).toEqual({
      topic: 'told/x',
      properties: { correlationId: 'c-9', applicationMessageId: 'app-1', time: 1_000, format: 'TEXT', userProperties: [{ name: 'tenant', value: 'eu', type: 'string' }] },
      bytes: Buffer.from('{"order":1}'),
      contentType: 'application/json'
    })
  })

  it('subscribes at the lowest priority, so that a Message for one subscriber goes to an application', async () => {
    await following('any')
    expect(solclient.sessions().at(-1)).toMatchObject({ subscriberLocalPriority: 4, subscriberNetworkPriority: 4, reconnectRetries: 0 })
  })

  it('ends a Follow whose connection drops, and Follows again over a new one', async () => {
    const { source, follow, caught } = await following('dropped')
    solclient.dropFollows()
    await follow.ended
    await source.followTopic(topicPathOf('dropped'), (message) => caught.push(message))
    solclient.publish('dropped', { payload: 'again' })
    await expect.poll(() => caught.length).toBe(1)
  })

  it.each([
    ['one the client username may not subscribe to', 'secret/x', 'SOLACE_SUBSCRIBE_NOT_PERMITTED'],
    ['one that’s no topic', 'a//b', 'INVALID_TOPIC_SUBSCRIPTION']
  ])('says what’s wrong with %s, leaving no connection open', async (_, topic, code) => {
    await expect(following(topic)).rejects.toMatchObject({ code })
    await expect.poll(() => solclient.heldForClients()).toEqual([])
  })
})

describe.skipIf(!testSempTarget)('Solace against the test broker', { timeout: 30_000 }, () => {
  const untouched = () => solaceStateOf(seeded.queue)
  const opened: MessageSource[] = []
  const subject = (target: Omit<SolaceTarget, 'client'>, client = clientIn(realSolclient)) => {
    const source = createSolaceMessageSource({ ...target, client }, { pageSize })
    opened.push(source)
    return source
  }
  const whole = () => subject({ queues: { semp: testSempTarget! }, messaging: async () => testMessagingTarget!, topics: followed.saved })
  const topics = { ...followed, publish: publishToSolace, heldForClients: solaceHeldForClients }
  afterAll(() => opened.forEach((source) => source.close?.()))

  describeMessageSourceContract('Solace with only SEMP', listing, async () => ({ messageSource: subject({ queues: { semp: testSempTarget! } }, noClient), untouched, ...seeded }))
  describeMessageSourceContract('Solace with SEMP and its client', peeking, async () => ({ messageSource: whole(), untouched, topics, ...seeded }))
  describeMessageSourceContract('Solace with only its client', naming, async () => ({ messageSource: subject({ queues: named, messaging: async () => testMessagingTarget!, topics: followed.saved }), untouched, topics, ...seededNamed }))

  it('lists the VPN’s Queues in order, without the broker’s own but its default Dead-letter Queue', async () => {
    const queue = (name: string, depth = 0, deadLetter = false) => ({ kind: 'queue', name, path: queuePathOf(name), depth, ...(deadLetter && { deadLetter }) })
    expect((await createSolaceMessageSource({ queues: { semp: testSempTarget! }, client: noClient }).listPage(queuesPath)).nodes).toEqual([
      queue('#DEAD_MSG_QUEUE', 0, true),
      queue('orders.dead', 0, true),
      queue('orders.empty'),
      queue('orders.in', 3),
      queue('orders.mixed', 2),
      queue('orders.returned', 1),
      queue('payments/eu%1'),
      queue('secret.in')
    ])
  })

  it('reads a binary payload as its bytes, and one saying what it is as that, with what the publisher said', async () => {
    const source = whole()
    const path = queuePathOf('orders.mixed')
    const { messages } = await source.peek(path, { count: 5 })
    expect(messages.map(({ details }) => details)).toEqual([
      { state: 'read', size: 4, preview: '00 01 02 ff' },
      { state: 'read', size: 11, preview: '{"order":7}' }
    ])
    const [binary, json] = await Promise.all(messages.map(({ id }) => source.readMessage(path, id)))
    expect(binary!.payload).toMatchObject({ state: 'read', bytes: Buffer.from([0, 1, 2, 255]) })
    // Which the client throws for, rather than give.
    expect(binary!.properties.userProperties).toContainEqual({ name: 'orderNo', value: '≈ 1.23456789012346e+18', type: 'int64' })
    expect(json!.payload).toMatchObject({ state: 'read', contentType: 'application/json' })
    expect(json!.properties).toMatchObject({ redeliveryCount: 0, userProperties: [{ name: 'tenant', value: 'eu', type: 'string' }] })
  })

  it('says a Queue the client username may not browse is refused', async () => {
    await expect(whole().peek(queuePathOf('secret.in'), { count: 1 })).rejects.toMatchObject({ code: 'SOLACE_PEEK_NOT_PERMITTED' })
  })

  it('would be told of by the broker if it did take a Message, even to give it back, unlike Peeking', async () => {
    const path = queuePathOf('orders.returned')
    const before = await solaceStateOf('orders.returned')
    const source = whole()
    const { messages } = await source.peek(path, { count: 1 })
    await source.readMessage(path, messages[0]!.id)
    expect(await solaceStateOf('orders.returned')).toEqual(before)

    await takeAndGiveBack('orders.returned')
    await expect.poll(async () => (await solaceStateOf('orders.returned')).deliveries[0]).toBe(before.deliveries[0]! + 1)
    expect((await source.readMessage(path, messages[0]!.id)).properties.redeliveryCount).toBeGreaterThan(0)
  })

  it('leaves nothing on the broker once it’s closed', async () => {
    const before = await solaceClientsOf('orders.in')
    const source = whole()
    await source.peek(queuePathOf('orders.in'), { count: 1 })
    expect((await solaceClientsOf('orders.in')).clients.length).toBe(before.clients.length + 1)
    source.close()
    await expect.poll(() => solaceClientsOf('orders.in'), { timeout: 10_000 }).toEqual(before)
  })

  it.each([
    ['a wrong password', { signIn: { user: 'reader', password: 'wrong' } }, 'SOLACE_SIGN_IN_REFUSED'],
    ['a Message VPN that isn’t there', { messageVpn: 'nope' }, 'MESSAGE_VPN_NOT_FOUND'],
    ['an address that’s SEMP’s', { host: testSempTarget?.host.replace('http:', 'tcp:') ?? '' }, 'NOT_SOLACE_MESSAGING']
  ])('says what’s wrong with %s', async (_, changes, code) => {
    await expect(subject({ queues: named, messaging: async () => ({ ...testMessagingTarget!, ...changes }) }).checkAccess()).rejects.toMatchObject({ code })
  })

  it('says a client username that may not receive guaranteed Messages needs to', async () => {
    const source = subject({ queues: named, messaging: async () => ({ ...testMessagingTarget!, signIn: { user: 'direct', password: testSolaceBroker!.password } }) })
    await source.checkAccess()
    await expect(source.peek(queuePathOf('orders.in'), { count: 1 })).rejects.toMatchObject({ code: 'SOLACE_GUARANTEED_REQUIRED' })
  })

  it('catches a Message for only one subscriber just when no application would get it', async () => {
    const applications: string[] = []
    const [stopApp, source, caught] = [await subscribeToSolace('one/only', (payload) => applications.push(payload)), whole(), [] as string[]]
    onTestFinished(stopApp)
    await source.followTopic(topicPathOf('one/>'), ({ bytes }) => caught.push(Buffer.from(bytes).toString()))
    for (let i = 0; i < 10; i++) await publishToSolace('one/only', `${i}`, { deliverToOne: true })
    await publishToSolace('one/other', 'last')
    await expect.poll(() => caught.at(-1), { timeout: 5_000 }).toBe('last')
    expect(caught).toEqual(['last'])
    await expect.poll(() => applications.length).toBe(10)
  })

  it('says what’s wrong with a Topic Subscription the broker can’t take, or the client username may not make', async () => {
    const follow = (topic: string, source = whole()) => source.followTopic(topicPathOf(topic), () => undefined)
    await expect(follow('a//b')).rejects.toMatchObject({ code: 'INVALID_TOPIC_SUBSCRIPTION' })
    await expect(follow('x'.repeat(251))).rejects.toMatchObject({ code: 'INVALID_TOPIC_SUBSCRIPTION' })
    await expect(follow('secret/x')).rejects.toMatchObject({ code: 'SOLACE_SUBSCRIBE_NOT_PERMITTED' })
  })

  it('Peeks over TLS once the broker’s CA is trusted, with a password or a client certificate', async () => {
    const { ca, cert, key } = await serveSolaceTls()
    const dir = await mkdtemp(join(tmpdir(), 'polyscope-solace-tls-'))
    onTestFinished(() => rm(dir, { recursive: true }))
    const [certFile, keyFile] = [join(dir, 'cert.pem'), join(dir, 'key.pem')]
    await Promise.all([writeFile(certFile, cert), writeFile(keyFile, key)])
    const over = (changes: object) => subject({ queues: named, messaging: async () => ({ ...testMessagingTarget!, host: testSolaceBroker!.messagingTls, ...changes }) })
    const payloads = async (changes: object) => (await over(changes).peek(queuePathOf('orders.in'), { count: 5 })).messages.map(({ details }) => details)
    const all = ['one', 'two', 'three'].map((preview) => expect.objectContaining({ preview }))

    await expect(over({}).checkAccess()).rejects.toMatchObject({ code: 'CERTIFICATE_UNTRUSTED' })
    expect(await payloads({ caBundle: ca })).toEqual(all)
    expect(await payloads({ verifyTls: false })).toEqual(all)
    expect(await payloads({ caBundle: ca, signIn: { certFile, keyFile, pkcs12: false } })).toEqual(all)
  })

  it('says when a broker over TLS wants a client certificate, or its CA isn’t trusted', async () => {
    const front = await startMutualTlsFront(Number(new URL(testMessagingTarget!.host).port))
    onTestFinished(front.close)
    const host = `tcps://127.0.0.1:${front.port}`
    await expect(subject({ queues: named, messaging: async () => ({ ...testMessagingTarget!, host }) }).checkAccess()).rejects.toMatchObject({ code: 'CERTIFICATE_UNTRUSTED' })
    // This front wants a client certificate, which signing in with a password shows none of.
    await expect(subject({ queues: named, messaging: async () => ({ ...testMessagingTarget!, host, caBundle: front.ca }) }).checkAccess()).rejects.toMatchObject({ code: 'TLS_FAILED' })
  })
})

describe('Solace’s own client, with no broker', () => {
  const reach = (host: string) =>
    createSolaceMessageSource({ queues: named, messaging: async () => ({ host, messageVpn: 'default', signIn: testClientUser, verifyTls: true }), client: clientIn(realSolclient) }).checkAccess()

  it('says a broker that isn’t there can’t be reached', async () => {
    await expect(reach('tcp://127.0.0.1:1')).rejects.toMatchObject({ code: 'UNREACHABLE', message: expect.stringContaining('ECONNREFUSED') })
  })

  it('says a certificate isn’t trusted, and a server that doesn’t speak TLS doesn’t', async () => {
    const semp = await startTestSemp()
    onTestFinished(semp.close)
    const front = await startTlsFront(semp.url)
    onTestFinished(front.close)
    await expect(reach(front.url.replace('https:', 'tcps:'))).rejects.toMatchObject({ code: 'CERTIFICATE_UNTRUSTED' })
    await expect(reach(`tcps://127.0.0.1:${semp.port}`)).rejects.toMatchObject({ code: 'TLS_FAILED' })
    await expect(reach(`tcp://127.0.0.1:${semp.port}`)).rejects.toMatchObject({ code: expect.stringMatching(/NOT_SOLACE_MESSAGING|UNREACHABLE/) })
  })
})
