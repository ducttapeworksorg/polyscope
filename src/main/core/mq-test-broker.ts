// Test support: the real IBM MQ the integration tests run against, started and seeded by tests/mq/broker.sh, which prints
// the settings read here. Without them, its tests are skipped.

import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import type { IbmMqTarget } from './ibm-mq-message-source'

const { POLYSCOPE_TEST_MQ_URL: url, POLYSCOPE_TEST_MQ_PASSWORD: password = '', POLYSCOPE_TEST_MQ_CA: caPath = '', POLYSCOPE_TEST_MQ_CONTAINER: container = '' } = process.env

/** The broker's mqweb: its address, the password of each of its users, and its certificate's PEM file; undefined without it. */
export const testMqBroker = url ? { url, password, caPath } : undefined

/**
 * What the broker says of a queue's messages with its own tools, as mqweb never tells how many times one has been backed
 * out: how many there are, and each one's backout count. dmpmqmsg's `-i` browses, leaving them as they are.
 */
export async function brokerStateOf(queue: string) {
  const { stdout } = await promisify(execFile)('docker', ['exec', container, 'dmpmqmsg', '-m', 'QM1', '-i', queue, '-f', 'stdout'])
  const deliveries = [...stdout.matchAll(/^A BOC (\d+)/gm)].map(([, count]) => Number(count))
  return { depth: deliveries.length, deliveries }
}

/** Reaches the broker as `peek`, whose roles are MQWebAdminRO and MQWebUser; undefined without it. */
export const testMqTarget =
  testMqBroker &&
  (async (): Promise<IbmMqTarget> => ({
    host: testMqBroker.url,
    queueManager: 'QM1',
    signIn: { user: 'peek', password: testMqBroker.password },
    verifyTls: true,
    caBundle: await readFile(testMqBroker.caPath, 'utf8'),
    proxyUrl: ''
  }))
