// Test support: the real IBM MQ the integration tests run against, started and seeded by tests/mq/broker.sh, which prints
// the settings read here. Without them, its tests are skipped.

import { readFile } from 'node:fs/promises'
import type { IbmMqTarget } from './ibm-mq-message-source'

const { POLYSCOPE_TEST_MQ_URL: url, POLYSCOPE_TEST_MQ_PASSWORD: password = '', POLYSCOPE_TEST_MQ_CA: caPath = '' } = process.env

/** The broker's mqweb: its address, the password of each of its users, and its certificate's PEM file; undefined without it. */
export const testMqBroker = url ? { url, password, caPath } : undefined

/** Reaches the broker as `ro`, whose only role is MQWebAdminRO; undefined without it. */
export const testMqTarget =
  testMqBroker &&
  (async (): Promise<IbmMqTarget> => ({
    host: testMqBroker.url,
    queueManager: 'QM1',
    signIn: { user: 'ro', password: testMqBroker.password },
    verifyTls: true,
    caBundle: await readFile(testMqBroker.caPath, 'utf8'),
    proxyUrl: ''
  }))
