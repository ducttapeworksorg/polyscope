import { describe, expect, it } from 'vitest'
import { queuePathOf, topicPathOf, topicsPath, type CaughtMessageSummary, type FollowEvent, type NewSource } from '@shared/core-api'
import { createCore } from './core'
import { createFakeMessageSource } from './fake-message-source'
import { createIbmMqMessageSource } from './ibm-mq-message-source'

const newSource: NewSource = { type: 'solace', name: 'Orders', host: 'http://solace.test', messageVpn: 'default', user: 'viewer', password: 'passw0rd', topics: ['payments/eu', 'orders/>'] }
const orders = topicPathOf('orders/>')
const everything = { peek: true, follow: true, queueDepth: true, messageTime: true }

/** A Connected Source over the fake, and what its Follows tell. */
const connected = async ({ lastNMessages, capabilities = everything }: { lastNMessages?: number; capabilities?: typeof everything } = {}) => {
  const broker = createFakeMessageSource({ capabilities, detailsWithPeek: true })
  const core = createCore({ openMessageSource: async () => broker })
  if (lastNMessages !== undefined) await core.updateSettings({ lastNMessages })
  const { id } = await core.addSource(newSource)
  await core.connect(id)
  const events: FollowEvent[] = []
  core.onFollowEvent((event) => events.push(event))
  const caught = (): CaughtMessageSummary[] => events.flatMap((event) => (event.kind === 'messages' ? event.messages : []))
  const previews = () => caught().map(({ details }) => details.preview)
  /** Waits until all that's been published has been told of. */
  const settled = async (last: string) => expect.poll(() => previews().at(-1)).toBe(last)
  return { broker, core, id, events, caught, previews, settled }
}

describe('Following a Topic Subscription', () => {
  it('starts an empty list, of a topic no Source has saved too, that Messages arrive in, in order', async () => {
    const { broker, core, id, caught, previews, settled } = await connected()
    broker.publish('orders/new', 'before')
    const followed = await core.followTopic(id, orders)
    expect(followed).toMatchObject({ view: 'topic', path: orders, name: 'orders/>', lastNMessages: 1_000 })

    broker.publish('orders/new', 'one')
    broker.publish('payments/eu', 'elsewhere')
    broker.publish('orders/eu/new', 'two')
    await settled('two')
    expect(previews()).toEqual(['one', 'two'])
    expect(caught()[0]).toMatchObject({ topic: 'orders/new', correlationId: 'c-orders/new', details: { state: 'read', size: 3 } })
    expect(caught()[0]!.caughtAt).toBeGreaterThanOrEqual(followed.startedAt)
    expect(new Set(caught().map(({ id }) => id)).size).toBe(2)
  })

  it('says why it can’t: what isn’t one, a shared one, a Source Type without any, or a Source not connected', async () => {
    const { core, id } = await connected()
    await expect(core.followTopic(id, queuePathOf('orders.in'))).rejects.toMatchObject({ code: 'NOT_A_TOPIC_SUBSCRIPTION' })
    await expect(core.followTopic(id, topicPathOf('#share/app/orders'))).rejects.toMatchObject({ code: 'TOPIC_SUBSCRIPTION_SHARED' })
    await core.disconnect(id)
    await expect(core.followTopic(id, orders)).rejects.toMatchObject({ code: 'SOURCE_DISCONNECTED' })

    const local = await core.addSource({ type: 'local', name: 'Files', rootPath: '/' })
    await expect(core.followTopic(local.id, orders)).rejects.toMatchObject({ code: 'NOT_FOLLOWABLE' })
  })

  it('isn’t offered by IBM MQ', async () => {
    const mq = createIbmMqMessageSource({ host: 'http://mq.test', queueManager: 'QM1', signIn: { user: 'u', password: 'p' }, verifyTls: true, proxyUrl: '' })
    const core = createCore({ openMessageSource: async () => ({ ...mq, capabilities: mq.capabilities, listPage: async () => ({ nodes: [] }) }) })
    const { id } = await core.addSource({ type: 'ibmMq', name: 'QM1', host: 'http://mq.test', queueManager: 'QM1', user: 'u', password: 'p' })
    await core.connect(id)
    await expect(core.followTopic(id, orders)).rejects.toMatchObject({ code: 'NOT_FOLLOWABLE' })
  })

  it('is offered of those saved, listed in their group', async () => {
    const { core, id } = await connected()
    expect(await core.expand(id, topicsPath)).toEqual([
      { kind: 'topic', name: 'payments/eu', path: topicPathOf('payments/eu') },
      { kind: 'topic', name: 'orders/>', path: orders }
    ])
  })

  it('holds Messages back while paused, no more than the list keeps, and tells of them once resumed', async () => {
    const { broker, core, id, caught, previews, settled } = await connected({ lastNMessages: 3 })
    const { followId } = await core.followTopic(id, orders)
    broker.publish('orders/new', 'one')
    await settled('one')
    await core.pauseFollow(followId)
    for (const payload of ['two', 'three', 'four', 'five']) broker.publish('orders/new', payload)
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(previews()).toEqual(['one'])
    await core.resumeFollow(followId)
    await settled('five')
    expect(previews()).toEqual(['one', 'three', 'four', 'five'])
    // Numbered as they came, so that a gap shows where some went untold.
    expect(caught().map(({ number }) => number)).toEqual([1, 3, 4, 5])
  })

  it('stops, telling of what it had caught, and gets nothing more', async () => {
    const { broker, core, id, previews, events } = await connected()
    const { followId } = await core.followTopic(id, orders)
    await core.pauseFollow(followId)
    broker.publish('orders/new', 'held')
    await core.stopFollow(followId)
    expect(previews()).toEqual(['held'])
    expect(broker.heldForClients()).toEqual([])
    broker.publish('orders/new', 'late')
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(previews()).toEqual(['held'])
    expect(events.filter(({ kind }) => kind === 'ended')).toEqual([])
  })

  it('ends as the Source is disconnected, or its connection drops, saying which, after what it had caught', async () => {
    const { broker, core, id, events } = await connected()
    const first = await core.followTopic(id, orders)
    broker.publish('orders/new', 'one')
    broker.drop()
    await expect.poll(() => events).toEqual([
      expect.objectContaining({ followId: first.followId, kind: 'messages' }),
      { followId: first.followId, kind: 'ended', reason: 'connectionLost' }
    ])

    // The next one connects again by itself.
    const second = await core.followTopic(id, orders)
    await core.disconnect(id)
    expect(events.at(-1)).toEqual({ followId: second.followId, kind: 'ended', reason: 'disconnected' })
    expect(broker.heldForClients()).toEqual([])
  })
})

describe('opening a Message a Topic Subscription caught', () => {
  it('shows what it said and its payload, still once its Source is disconnected', async () => {
    const { broker, core, id, caught, settled } = await connected()
    const { topicListId } = await core.followTopic(id, orders)
    broker.publish('orders/new', '{"order":1}', 'application/json')
    await settled('{"order":1}')
    await core.disconnect(id)

    const [{ id: messageId, caughtAt }] = caught() as [CaughtMessageSummary]
    const opened = await core.openCaughtMessage(topicListId, messageId)
    expect(opened).toMatchObject({
      view: 'message',
      name: 'orders/new',
      readAt: caughtAt,
      properties: { topic: 'orders/new', correlationId: 'c-orders/new' },
      payload: { state: 'read', content: '{"order":1}', language: 'json' }
    })
    expect(opened).not.toHaveProperty('queuePath')
    expect(opened.properties).not.toHaveProperty('id')
  })

  it('opens any its list still shows, however many are held back, and says when one is kept no longer', async () => {
    const { broker, core, id, caught, settled } = await connected({ lastNMessages: 2 })
    const { followId, topicListId } = await core.followTopic(id, orders)
    for (const payload of ['one', 'two', 'three']) broker.publish('orders/new', payload)
    await settled('three')
    await core.pauseFollow(followId)
    for (const payload of ['four', 'five', 'six']) broker.publish('orders/new', payload)

    const shown = caught().map(({ id }) => id).slice(-2)
    for (const messageId of shown) await expect(core.openCaughtMessage(topicListId, messageId)).resolves.toMatchObject({ view: 'message' })
    await core.resumeFollow(followId)
    await settled('six')
    await expect(core.openCaughtMessage(topicListId, shown[0]!)).rejects.toMatchObject({ code: 'CAUGHT_MESSAGE_DROPPED' })
  })

  it('keeps no more than 256 MB of payloads, telling which is the oldest it does', async () => {
    const { broker, core, id, events, caught } = await connected()
    const { topicListId } = await core.followTopic(id, orders)
    const large = new Uint8Array(100 * 1024 * 1024)
    for (let i = 0; i < 3; i++) {
      broker.publish('orders/new', large)
      await expect.poll(() => caught().length).toBe(i + 1)
    }
    expect(events.map((event) => event.kind === 'messages' && event.oldestKept)).toEqual([1, 1, 2])
    await expect(core.openCaughtMessage(topicListId, caught()[0]!.id)).rejects.toMatchObject({ code: 'CAUGHT_MESSAGE_DROPPED' })
  })

  it('goes on adding to a list whose Follow is over, and forgets it all once it’s closed', async () => {
    const { broker, core, id, caught, settled } = await connected()
    const first = await core.followTopic(id, orders)
    broker.publish('orders/new', 'one')
    await settled('one')
    await core.stopFollow(first.followId)
    const again = await core.followTopic(id, orders, { topicListId: first.topicListId })
    expect(again).toMatchObject({ topicListId: first.topicListId, startedAt: first.startedAt })
    expect(again.followId).not.toBe(first.followId)
    broker.publish('orders/new', 'two')
    await settled('two')

    const ids = caught().map(({ id }) => id)
    for (const messageId of ids) await expect(core.openCaughtMessage(first.topicListId, messageId)).resolves.toBeDefined()
    await core.closeTopicList(first.topicListId)
    expect(broker.heldForClients()).toEqual([])
    await expect(core.openCaughtMessage(first.topicListId, ids[0]!)).rejects.toMatchObject({ code: 'CAUGHT_MESSAGE_DROPPED' })
  })
})
