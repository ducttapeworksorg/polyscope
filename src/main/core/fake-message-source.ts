import { queuePathOf, queuesPath, type MessageCapabilities, type QueueNode } from '@shared/core-api'
import { CoreError } from './core-error'
import { queueNameOf, type MessageSource } from './message-source'

/** What the fake's broker holds: its Queues, by name, with how many Messages are waiting on each. */
const queues: { name: string; depth: number; deadLetter?: true }[] = [
  { name: '#SYS/admin', depth: 0 },
  { name: 'orders.dead', depth: 1, deadLetter: true },
  { name: 'orders.in', depth: 3 },
  { name: 'payments/eu', depth: 0 }
]

const pageSize = 2

/**
 * An in-memory Message Source: the Queues `orders.in`, with three Messages waiting, the Dead-letter Queue `orders.dead`,
 * and `payments/eu`, listed two at a time, and a system queue that isn't.
 */
export function createFakeMessageSource({ capabilities }: { capabilities: MessageCapabilities }): MessageSource {
  const nodes = queues
    .filter(({ name }) => !name.startsWith('#'))
    .map(({ name, depth, deadLetter }): QueueNode => ({
      kind: 'queue',
      name,
      path: queuePathOf(name),
      ...(capabilities.queueDepth && { depth }),
      ...(deadLetter && { deadLetter })
    }))
  return {
    capabilities,
    async listPage(path, cursor) {
      if (!path) return { nodes: [{ kind: 'messageGroup', of: 'queues', name: queuesPath, path: queuesPath }] }
      if (path === queuesPath) {
        const from = Number(cursor ?? 0)
        const next = from + pageSize
        return { nodes: nodes.slice(from, next), ...(next < nodes.length && { cursor: String(next) }) }
      }
      const name = queueNameOf(path)
      if (nodes.some((node) => node.name === name)) throw new CoreError('NOT_A_FOLDER', `A Queue has nothing under it: ${path}`)
      throw new CoreError('NOT_FOUND', `Nothing at ${path}`)
    }
  }
}
