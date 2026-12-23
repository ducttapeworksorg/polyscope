import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { messagePathOf, queuePathOf, queuesPath, type NewIbmMqSource } from '@shared/core-api'
import { createCore } from './core'
import { testMqBroker } from './mq-test-broker'
import { isMqRead, startTestMqweb, type TestMqMessage, type TestMqweb, type TestMqwebOptions } from './mqweb-test-server'
import { ignoreAmbientProxy } from './test-network'

let mqweb: TestMqweb | undefined

beforeEach(() => ignoreAmbientProxy())

afterEach(async () => {
  if (!mqweb) return
  // ADR 0011: whatever was called, nothing but reads ever reaches the broker.
  const { requests } = mqweb
  await mqweb.close()
  mqweb = undefined
  expect(requests.filter((request) => !isMqRead(request))).toEqual([])
})

const orders = queuePathOf('ORDERS.IN')

const settings = (host: string, changes: Partial<NewIbmMqSource> = {}): NewIbmMqSource => ({ type: 'ibmMq', name: 'Orders', host, queueManager: 'QM1', user: 'mquser', password: 'passw0rd', ...changes })

/** A core Connected to a stand-in mqweb, with the Queue ORDERS.IN holding `messages`. */
async function connected(messages: TestMqMessage[], options: TestMqwebOptions = {}) {
  const server = (mqweb = await startTestMqweb({ queues: [{ name: 'ORDERS.IN', messages }], ...options }))
  const core = createCore()
  const { id } = await core.addSource(settings(server.url))
  await core.connect(id)
  return { core, id, server }
}

const base64 = (text: string) => Buffer.from(text).toString('base64')

describe('opening an IBM MQ Message', () => {
  const hexId = '414d5120514d31202020202020202020000000000000002a'
  const correlationId = '414d5120514d312020202020202020200000000000000001'
  const full: TestMqMessage = {
    id: hexId,
    payload: '{"order": 1}',
    correlationId,
    replyTo: 'REPLIES@QM1',
    priority: 7,
    expiry: 60_000,
    persistent: true,
    usr: 'tenant;"eu-shop";string,schemaVersion;3;integer, note;"a, "b"; c";string,urgent;true;boolean'
  }

  it('shows its payload and every property mqweb tells', async () => {
    const { core, id } = await connected([{ payload: 'other' }, full])
    const before = Date.now()

    const opened = await core.openMessage(id, orders, hexId)

    expect(opened).toEqual({
      view: 'message',
      path: messagePathOf(orders, hexId),
      name: hexId,
      queuePath: orders,
      peekedAt: expect.any(Number),
      properties: {
        id: hexId,
        correlationId,
        replyTo: 'REPLIES@QM1',
        priority: 7,
        expiresAt: expect.any(Number),
        persistent: true,
        format: 'MQSTR',
        userProperties: [
          { name: 'tenant', value: 'eu-shop', type: 'string' },
          { name: 'schemaVersion', value: '3', type: 'integer' },
          { name: 'note', value: 'a, "b"; c', type: 'string' },
          { name: 'urgent', value: 'true', type: 'boolean' }
        ]
      },
      payload: { state: 'read', size: 12, content: '{"order": 1}', encoding: 'utf-8', language: 'json', bytes: base64('{"order": 1}'), contentType: 'text/plain;charset=utf-8' }
    })
    expect(opened.peekedAt).toBeGreaterThanOrEqual(before)
    const expiresAt = opened.properties.expiresAt as number
    expect(expiresAt).toBeGreaterThanOrEqual(before + 60_000)
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 60_000)
  })

  it('shows what it can’t read of the user properties as it came, rather than leave it out', async () => {
    const { core, id } = await connected([{ id: 'a', payload: 'x', usr: 'tenant;"eu";string,odd' }])
    const { properties } = await core.openMessage(id, orders, 'a')
    expect(properties.userProperties).toEqual([{ name: 'tenant', value: 'eu', type: 'string' }, { name: 'ibm-mq-usr', value: 'odd' }])
  })

  it.each([
    ['UTF-8', Buffer.from('Zoë €').toString('latin1'), 'Zoë €'],
    ['Latin-1', 'Zoë', 'Zoë']
  ])('reads user properties that aren’t ASCII, sent as %s', async (_, sent, value) => {
    const { core, id } = await connected([{ id: 'a', payload: 'x', usr: `name;"${sent}";string` }])
    expect((await core.openMessage(id, orders, 'a')).properties.userProperties).toEqual([{ name: 'name', value, type: 'string' }])
  })

  it.each([
    ['9.1.3.0', 'v1'],
    ['9.2.0.0', 'v2'],
    ['9.3.0.0', 'v3'],
    ['10.0.1.0', 'v3']
  ])('reads it with the newest API there is: %s with %s, before v3 without priority or user properties', async (version, api) => {
    const { core, id, server } = await connected([full], { version })
    const { properties, payload } = await core.openMessage(id, orders, hexId)

    expect(payload).toMatchObject({ content: '{"order": 1}' })
    expect(properties).toMatchObject({ id: hexId, correlationId, replyTo: 'REPLIES@QM1', persistent: true })
    expect([properties.priority, properties.userProperties?.length]).toEqual(api === 'v3' ? [7, 4] : [undefined, undefined])
    expect(server.requests.some(({ path }) => path.includes(`/rest/${api}/messaging/`) && path.includes('/message?'))).toBe(true)
  })

  it.each([
    ['json', ' [1, 2]\n'],
    ['xml', '<?xml version="1.0"?>\n<order id="1"/>\n'],
    ['xml', '<order><id>1</id></order>'],
    ['plaintext', '{"order": 1'],
    ['plaintext', '42'],
    ['plaintext', '<- not markup'],
    ['plaintext', '']
  ])('picks its payload’s language by what’s in it: %s for %j', async (language, payload) => {
    const { core, id } = await connected([{ id: 'a', payload }])
    expect(await core.openMessage(id, orders, 'a')).toMatchObject({ payload: { state: 'read', content: payload, language } })
  })

  it('shows its payload in another encoding without asking the broker, even once it’s gone', async () => {
    const { core, id, server } = await connected([{ id: 'a', payload: '{"name": "Zoë"}' }])
    const { payload } = await core.openMessage(id, orders, 'a')
    if (payload.state !== 'read') throw new Error('unread')
    server.queues[0]!.messages = []
    const asked = server.requests.length

    const latin1 = await core.decodePayload(payload, 'latin1')
    expect(latin1).toEqual({ ...payload, content: '{"name": "ZoÃ«"}', encoding: 'latin1' })
    expect(await core.decodePayload(latin1)).toEqual(payload)
    await expect(core.decodePayload(payload, 'ebcdic' as 'latin1')).rejects.toMatchObject({ code: 'INVALID_ENCODING' })
    expect(server.requests).toHaveLength(asked)
  })

  it('reads it again in the encoding asked for', async () => {
    const { core, id } = await connected([{ id: 'a', payload: 'Zoë' }])
    expect(await core.openMessage(id, orders, 'a', { encoding: 'latin1' })).toMatchObject({ payload: { content: 'ZoÃ«', encoding: 'latin1' } })
  })

  it.each(['MQDEAD', ''])('shows what the list tells of one that isn’t text, format %j, and why its payload can’t be read', async (format) => {
    const { core, id } = await connected([{ id: 'a', payload: 'x', format, correlationId: 'c1', priority: 5 }])
    const opened = await core.openMessage(id, orders, 'a')
    expect(opened.properties).toEqual({ id: 'a', correlationId: 'c1', ...(format && { format }) })
    expect(opened.payload).toEqual({ state: 'unreadable', notText: true, message: expect.stringContaining('MQWB0309E') })
  })

  it('says so when others on the Queue have its ID, as only the first can be read', async () => {
    const { core, id } = await connected([{ id: 'same', payload: 'one' }, { id: 'same', payload: 'two' }, { id: 'other', payload: 'three' }])
    expect(await core.openMessage(id, orders, 'same')).toMatchObject({ idShared: true, payload: { content: 'one' } })
    expect(await core.openMessage(id, orders, 'other')).not.toHaveProperty('idShared')
  })

  it('says it’s no longer on the Queue once something has taken it', async () => {
    const { core, id, server } = await connected([full])
    await core.openMessage(id, orders, hexId)
    server.queues[0]!.messages = []
    await expect(core.openMessage(id, orders, hexId)).rejects.toMatchObject({ code: 'MESSAGE_GONE' })
    expect(await core.connectionState(id)).toEqual({ state: 'connected' })
  })

  it('says a Queue that can’t be Peeked can’t, rather than that the Message is gone', async () => {
    const { core, id, server } = await connected([full])
    server.queues[0]!.inhibitGet = true
    await expect(core.openMessage(id, orders, hexId)).rejects.toMatchObject({ code: 'QUEUE_PEEKING_DISABLED' })
    server.queues[0]!.inhibitGet = false
    server.failingMessaging = { status: 403, msgId: 'MQWB0103E', message: 'Not authorized to browse.' }
    await expect(core.openMessage(id, orders, hexId)).rejects.toMatchObject({ code: 'PEEK_NOT_PERMITTED' })
  })

  it('needs a Queue of a Connected Message Source', async () => {
    const { core, id } = await connected([full])
    await expect(core.openMessage(id, queuesPath, hexId)).rejects.toMatchObject({ code: 'NOT_A_QUEUE' })
    await expect(core.openMessage(id, queuePathOf('NO.SUCH.QUEUE'), hexId)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await core.disconnect(id)
    await expect(core.openMessage(id, orders, hexId)).rejects.toMatchObject({ code: 'SOURCE_DISCONNECTED' })
  })
})

describe.skipIf(!testMqBroker)('opening a Message on the test broker', { timeout: 20_000 }, () => {
  it('shows a text one whole, and says why a binary one’s payload can’t be read', async () => {
    const core = createCore()
    const { id } = await core.addSource(settings(testMqBroker!.url, { user: 'peek', password: testMqBroker!.password, caBundlePath: testMqBroker!.caPath }))
    await core.connect(id)
    const openFirst = async (name: string) => {
      const { messages } = await core.peekQueue(id, queuePathOf(name))
      return core.openMessage(id, queuePathOf(name), messages[0]!.id)
    }

    expect(await openFirst('ORDERS.PRIORITY')).toMatchObject({ properties: { priority: 9, expiresAt: 'never' }, payload: { content: 'urgent', language: 'plaintext' } })
    expect(await openFirst('ORDERS.BINARY')).toMatchObject({ payload: { state: 'unreadable', notText: true } })
  })
})
