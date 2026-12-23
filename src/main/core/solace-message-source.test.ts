import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { queuePathOf, queuesPath } from '@shared/core-api'
import { describeMessageSourceContract } from './message-source-contract'
import { startTestSemp, type TestSemp } from './semp-test-server'
import { createSolaceMessageSource, type SolaceTarget } from './solace-message-source'
import { solaceStateOf, testSolaceTarget } from './solace-test-broker'

const capabilities = { peek: false, follow: false, queueDepth: true, messageTime: false }
/** The Queues tests/solace/broker.sh seeds, which the stand-in has too. */
const seeded = { queue: 'orders.in', payloads: ['one', 'two', 'three'], properties: {}, missingMessage: 'none', emptyQueue: 'orders.empty', deadLetterQueue: 'orders.dead', systemPrefix: '#' }
/** So few that SEMP takes several pages to tell of them all. */
const pageSize = 2

describe('Solace against a stand-in SEMP', () => {
  let semp: TestSemp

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
  })

  afterAll(async () => {
    await semp.close()
    expect(semp.requests.filter(({ method }) => method !== 'GET')).toEqual([])
  })

  const target = (): SolaceTarget => ({ host: semp.url, messageVpn: 'default', signIn: { user: semp.user, password: semp.password }, verifyTls: true, proxyUrl: '' })
  // SEMP tells how deep a queue is, and a read of it changes nothing, as the requests are checked to be.
  const untouched = async () => ({ depth: semp.queues.find(({ name }) => name === seeded.queue)?.depth ?? 0, deliveries: [0, 0, 0] })
  describeMessageSourceContract('Solace', capabilities, async () => ({ messageSource: createSolaceMessageSource(target(), { pageSize }), untouched, ...seeded }))
})

describe.skipIf(!testSolaceTarget)('Solace against the test broker', { timeout: 20_000 }, () => {
  const untouched = () => solaceStateOf(seeded.queue)
  describeMessageSourceContract('Solace', capabilities, async () => ({ messageSource: createSolaceMessageSource(testSolaceTarget!, { pageSize }), untouched, ...seeded }))

  it('lists the VPN’s Queues in order, without the broker’s own but its default Dead-letter Queue', async () => {
    expect((await createSolaceMessageSource(testSolaceTarget!).listPage(queuesPath)).nodes).toEqual([
      { kind: 'queue', name: '#DEAD_MSG_QUEUE', path: queuePathOf('#DEAD_MSG_QUEUE'), depth: 0, deadLetter: true },
      { kind: 'queue', name: 'orders.dead', path: queuePathOf('orders.dead'), depth: 0, deadLetter: true },
      { kind: 'queue', name: 'orders.empty', path: queuePathOf('orders.empty'), depth: 0 },
      { kind: 'queue', name: 'orders.in', path: queuePathOf('orders.in'), depth: 3 },
      { kind: 'queue', name: 'payments/eu%1', path: queuePathOf('payments/eu%1'), depth: 0 }
    ])
  })
})
