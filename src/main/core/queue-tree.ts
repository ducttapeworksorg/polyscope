import { queueNameOf, queuesPath, type QueueNode, type SourcePath } from '@shared/core-api'
import { CoreError } from './core-error'
import type { MessagePage } from './message-source'

/** How many Queues are listed at a time. */
export const queuePageSize = 100

const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
/** Orders Queues by name, as the sidebar does, telling apart names that differ only in case, which brokers allow. */
const byName = (a: string, b: string) => natural.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0)

/**
 * The tree of a Message Source whose broker's Queues are read all at once, by `readQueues`, in any order: its `listPage`,
 * whose pages of the group of Queues are cut from the list the first one read.
 */
export function createQueueTree(readQueues: () => Promise<QueueNode[]>, pageSize = queuePageSize) {
  const readInOrder = async () => (await readQueues()).sort((a, b) => byName(a.name, b.name))
  let listed: QueueNode[] | undefined

  const listQueues = async (cursor?: string): Promise<MessagePage> => {
    const queues = cursor !== undefined && listed ? listed : (listed = await readInOrder())
    // A page goes on from the last name before it, so that it's right even if the list has been read again since.
    const rest = cursor === undefined ? queues : queues.filter(({ name }) => byName(name, cursor) > 0)
    const nodes = rest.slice(0, pageSize)
    return { nodes, ...(rest.length > pageSize && { cursor: nodes.at(-1)!.name }) }
  }

  return async (path: SourcePath, cursor?: string): Promise<MessagePage> => {
    if (!path) return { nodes: [{ kind: 'messageGroup', of: 'queues', name: queuesPath, path: queuesPath }] }
    if (path === queuesPath) return listQueues(cursor)
    const name = queueNameOf(path)
    if (name !== undefined && (await readQueues()).some((queue) => queue.name === name)) {
      throw new CoreError('NOT_A_FOLDER', `A Queue has nothing under it: ${name}`)
    }
    throw new CoreError('NOT_FOUND', `Nothing at ${path}`)
  }
}
