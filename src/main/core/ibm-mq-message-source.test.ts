import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { queuePathOf, queuesPath, type QueueNode } from '@shared/core-api'
import { createIbmMqMessageSource, type IbmMqTarget } from './ibm-mq-message-source'
import { describeMessageSourceContract } from './message-source-contract'
import { isMqRead, startTestMqweb, type TestMqweb } from './mqweb-test-server'
import { brokerStateOf, testMqTarget } from './mq-test-broker'

const capabilities = { peek: true, follow: false, queueDepth: true, messageTime: false }
/** The Queues tests/mq/broker.sh seeds, which the stand-in has too. */
const seeded = { queue: 'ORDERS.IN', payloads: ['one', 'two', 'three'], properties: { priority: 0, persistent: false, expiresAt: 'never' as const, format: 'MQSTR' }, missingMessage: `${'0'.repeat(47)}1`, emptyQueue: 'ORDERS.EMPTY', deadLetterQueue: 'DEV.DEAD.LETTER.QUEUE', systemPrefix: 'SYSTEM.' }

const targetOf = ({ url, user, password }: TestMqweb): IbmMqTarget => ({ host: url, queueManager: 'QM1', signIn: { user, password }, verifyTls: true, proxyUrl: '' })

describe('IBM MQ against a stand-in mqweb', () => {
  let mqweb: TestMqweb

  beforeAll(async () => {
    mqweb = await startTestMqweb({
      deadLetterQueue: 'DEV.DEAD.LETTER.QUEUE',
      queues: [
        { name: 'SYSTEM.ADMIN.COMMAND.QUEUE' },
        { name: 'ORDERS.IN', messages: seeded.payloads.map((payload) => ({ payload })) },
        { name: 'ORDERS.EMPTY' },
        { name: 'ORDERS.ALIAS', type: 'alias', target: 'ORDERS.IN' },
        { name: 'ORDERS.REMOTE', type: 'remote' },
        { name: 'ORDERS.REMOTE.ALIAS', type: 'alias', target: 'ORDERS.REMOTE' },
        { name: 'ORDERS.MODEL', type: 'model' },
        { name: 'DEV.DEAD.LETTER.QUEUE' },
        { name: 'orders/in%1' }
      ]
    })
  })

  afterAll(async () => {
    await mqweb.close()
    expect(mqweb.requests.filter((request) => !isMqRead(request))).toEqual([])
  })

  const untouched = async () => {
    const messages = mqweb.queues.find(({ name }) => name === seeded.queue)?.messages ?? []
    return { depth: messages.length, deliveries: messages.map(({ backouts = 0 }) => backouts) }
  }
  describeMessageSourceContract('IBM MQ', capabilities, async () => ({ messageSource: createIbmMqMessageSource(targetOf(mqweb)), untouched, ...seeded }))
})

// Its certificate is its own, so the checks go over TLS with it trusted, signed in as a user with only the roles it takes.
describe.skipIf(!testMqTarget)('IBM MQ against the test broker', { timeout: 20_000 }, () => {
  const untouched = () => brokerStateOf(seeded.queue)
  describeMessageSourceContract('IBM MQ', capabilities, async () => ({ messageSource: createIbmMqMessageSource(await testMqTarget!()), untouched, ...seeded }))

  it('lists local and alias queues alone, an alias as deep as the queue it stands for', async () => {
    const { nodes } = await createIbmMqMessageSource(await testMqTarget!()).listPage(queuesPath)
    const ours = nodes.filter((node): node is QueueNode => node.kind === 'queue' && /^orders/i.test(node.name))

    expect(ours).toEqual([
      { kind: 'queue', name: 'ORDERS.ALIAS', path: queuePathOf('ORDERS.ALIAS'), depth: 3 },
      { kind: 'queue', name: 'ORDERS.BINARY', path: queuePathOf('ORDERS.BINARY'), depth: 1 },
      { kind: 'queue', name: 'ORDERS.EMPTY', path: queuePathOf('ORDERS.EMPTY'), depth: 0 },
      { kind: 'queue', name: 'ORDERS.IN', path: queuePathOf('ORDERS.IN'), depth: 3 },
      { kind: 'queue', name: 'ORDERS.NOGET', path: queuePathOf('ORDERS.NOGET'), depth: 1 },
      { kind: 'queue', name: 'ORDERS.NOGET.ALIAS', path: queuePathOf('ORDERS.NOGET.ALIAS'), depth: 1 },
      { kind: 'queue', name: 'ORDERS.PRIORITY', path: queuePathOf('ORDERS.PRIORITY'), depth: 2 },
      { kind: 'queue', name: 'ORDERS.REMOTE.ALIAS', path: queuePathOf('ORDERS.REMOTE.ALIAS') },
      { kind: 'queue', name: 'ORDERS.TOPIC.ALIAS', path: queuePathOf('ORDERS.TOPIC.ALIAS') },
      { kind: 'queue', name: 'orders/in%1', path: queuePathOf('orders/in%1'), depth: 0 }
    ])
  })
})
