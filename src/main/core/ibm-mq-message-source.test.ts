import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { queuePathOf, queuesPath, type QueueNode } from '@shared/core-api'
import { createIbmMqMessageSource, type IbmMqTarget } from './ibm-mq-message-source'
import { describeMessageSourceContract } from './message-source-contract'
import { isMqRead, startTestMqweb, type TestMqweb } from './mqweb-test-server'
import { testMqTarget } from './mq-test-broker'

const capabilities = { queueDepth: true }
/** The Queues tests/mq/broker.sh seeds, which the stand-in has too. */
const seeded = { queue: 'ORDERS.IN', deadLetterQueue: 'DEV.DEAD.LETTER.QUEUE', systemPrefix: 'SYSTEM.' }

const targetOf = ({ url, user, password }: TestMqweb): IbmMqTarget => ({ host: url, queueManager: 'QM1', signIn: { user, password }, verifyTls: true, proxyUrl: '' })

describe('IBM MQ against a stand-in mqweb', () => {
  let mqweb: TestMqweb

  beforeAll(async () => {
    mqweb = await startTestMqweb({
      deadLetterQueue: 'DEV.DEAD.LETTER.QUEUE',
      queues: [
        { name: 'SYSTEM.ADMIN.COMMAND.QUEUE' },
        { name: 'ORDERS.IN', depth: 3 },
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

  describeMessageSourceContract('IBM MQ', capabilities, async () => ({ messageSource: createIbmMqMessageSource(targetOf(mqweb)), ...seeded }))
})

// Its certificate is its own, so the checks go over TLS with it trusted, signed in as a user with only MQWebAdminRO.
describe.skipIf(!testMqTarget)('IBM MQ against the test broker', { timeout: 20_000 }, () => {
  describeMessageSourceContract('IBM MQ', capabilities, async () => ({ messageSource: createIbmMqMessageSource(await testMqTarget!()), ...seeded }))

  it('lists local and alias queues alone, an alias as deep as the queue it stands for', async () => {
    const { nodes } = await createIbmMqMessageSource(await testMqTarget!()).listPage(queuesPath)
    const ours = nodes.filter((node): node is QueueNode => node.kind === 'queue' && /^orders/i.test(node.name))

    expect(ours).toEqual([
      { kind: 'queue', name: 'ORDERS.ALIAS', path: queuePathOf('ORDERS.ALIAS'), depth: 3 },
      { kind: 'queue', name: 'ORDERS.IN', path: queuePathOf('ORDERS.IN'), depth: 3 },
      { kind: 'queue', name: 'ORDERS.REMOTE.ALIAS', path: queuePathOf('ORDERS.REMOTE.ALIAS') },
      { kind: 'queue', name: 'ORDERS.TOPIC.ALIAS', path: queuePathOf('ORDERS.TOPIC.ALIAS') },
      { kind: 'queue', name: 'orders/in%1', path: queuePathOf('orders/in%1'), depth: 0 }
    ])
  })
})
