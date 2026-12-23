// Test support: the real Solace broker the integration tests run against, started and seeded by tests/solace/broker.sh,
// which prints the settings read here. Without them, its tests are skipped.

import { join } from 'node:path'
import * as solace from 'solclientjs'
import type { SempTarget } from './solace-message-source'
import type { SolaceMessagingTarget } from './solace-messaging'

const { POLYSCOPE_TEST_SOLACE_URL: url, POLYSCOPE_TEST_SOLACE_MESSAGING: messaging = '', POLYSCOPE_TEST_SOLACE_PASSWORD: password = '' } = process.env

/** The broker's SEMP and messaging addresses, and the password of each of its users; undefined without it. */
export const testSolaceBroker = url ? { url, messaging, password } : undefined

/** The real `solclientjs`, a dev dependency for these tests alone: it may never be bundled (ADR 0013). */
export const realSolclient = join(__dirname, '..', '..', '..', 'node_modules', 'solclientjs')

/** What the broker's admin is told of a queue's messages: how many there are, and how many times each has been delivered, which only a queue counting them tells past once. */
export async function solaceStateOf(queue: string) {
  const authorization = `Basic ${Buffer.from(`admin:${password}`).toString('base64')}`
  const response = await fetch(`${url}/SEMP/v2/monitor/msgVpns/default/queues/${encodeURIComponent(queue)}/msgs?count=100&select=redeliveryCount,undelivered`, { headers: { authorization } })
  const { data } = (await response.json()) as { data: { redeliveryCount: number; undelivered: boolean }[] }
  return { depth: data.length, deliveries: data.map(({ redeliveryCount, undelivered }) => (undelivered ? 0 : redeliveryCount + 1)) }
}

/** What the broker's admin is told of what's connected to it: Polyscope's clients, and the flows bound to a queue. */
export async function solaceClientsOf(queue: string) {
  const authorization = `Basic ${Buffer.from(`admin:${password}`).toString('base64')}`
  const ask = async (path: string) => ((await (await fetch(`${url}/SEMP/v2/monitor/msgVpns/default/${path}`, { headers: { authorization } })).json()) as { data: { clientName?: string }[] }).data
  const [clients, flows] = await Promise.all([ask('clients?count=100&select=clientName'), ask(`queues/${encodeURIComponent(queue)}/txFlows?count=100`)])
  return { clients: clients.map(({ clientName = '' }) => clientName).filter((name) => name.startsWith('polyscope/')), flows: flows.length }
}

/** Has `app`, who owns the queue, take its first Message without settling it, and hang up, as no part of Polyscope may. */
export async function takeAndGiveBack(queue: string) {
  const session = solace.SolclientFactory.createSession({ url: messaging, vpnName: 'default', userName: 'app', password })
  await new Promise<void>((resolve, reject) => {
    session.on(solace.SessionEventCode.CONNECT_FAILED_ERROR, () => reject(new Error('app can’t sign in')))
    session.on(solace.SessionEventCode.UP_NOTICE, () => {
      const consumer = session.createMessageConsumer({
        queueDescriptor: { name: queue, type: solace.QueueType.QUEUE, durable: true },
        acknowledgeMode: solace.MessageConsumerAcknowledgeMode.CLIENT
      })
      consumer.on(solace.MessageConsumerEventName.MESSAGE, () => consumer.disconnect())
      consumer.on(solace.MessageConsumerEventName.DOWN, () => resolve())
      consumer.connect()
    })
    session.connect()
  }).finally(() => session.disconnect())
}

/** Reads the Message VPN through SEMP as `viewer`, who may only read it; undefined without the broker. */
export const testSempTarget: SempTarget | undefined = testSolaceBroker && {
  host: testSolaceBroker.url,
  messageVpn: 'default',
  signIn: { user: 'viewer', password: testSolaceBroker.password },
  verifyTls: true,
  proxyUrl: ''
}

/** Signs in to the Message VPN as `reader`, who may only browse its Queues; undefined without the broker. */
export const testMessagingTarget: SolaceMessagingTarget | undefined = testSolaceBroker && {
  host: testSolaceBroker.messaging,
  messageVpn: 'default',
  signIn: { user: 'reader', password: testSolaceBroker.password },
  verifyTls: true
}
