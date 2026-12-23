// Test support: the real Solace broker the integration tests run against, started and seeded by tests/solace/broker.sh,
// which prints the settings read here. Without them, its tests are skipped.

import type { SolaceTarget } from './solace-message-source'

const { POLYSCOPE_TEST_SOLACE_URL: url, POLYSCOPE_TEST_SOLACE_PASSWORD: password = '' } = process.env

/** The broker's SEMP address, and the password of each of its users; undefined without it. */
export const testSolaceBroker = url ? { url, password } : undefined

/** What the broker's admin is told of a queue's messages: how many there are, and how many times each has been redelivered. */
export async function solaceStateOf(queue: string) {
  const authorization = `Basic ${Buffer.from(`admin:${password}`).toString('base64')}`
  const response = await fetch(`${url}/SEMP/v2/monitor/msgVpns/default/queues/${encodeURIComponent(queue)}/msgs?count=100&select=redeliveryCount`, { headers: { authorization } })
  const { data } = (await response.json()) as { data: { redeliveryCount: number }[] }
  return { depth: data.length, deliveries: data.map(({ redeliveryCount }) => redeliveryCount) }
}

/** Reaches the broker as `viewer`, who may only read its Message VPN; undefined without it. */
export const testSolaceTarget: SolaceTarget | undefined = testSolaceBroker && {
  host: testSolaceBroker.url,
  messageVpn: 'default',
  signIn: { user: 'viewer', password: testSolaceBroker.password },
  verifyTls: true,
  proxyUrl: ''
}
