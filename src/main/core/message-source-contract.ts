import { describe, expect, it } from 'vitest'
import { queuePathOf, queuesPath, type MessageCapabilities, type MessageNode, type QueueNode, type SourcePath } from '@shared/core-api'
import type { MessageSource } from './message-source'

export interface MessageContractSubject {
  messageSource: MessageSource
  /** The name of a Queue with exactly three Messages waiting on it, which isn't a Dead-letter Queue. */
  queue: string
  /** The name of a Dead-letter Queue. */
  deadLetterQueue: string
  /** What the names of the broker's own system queues, which it has some of, start with. */
  systemPrefix: string
}

/** Every node under a node, listed a page at a time. */
async function listAll(source: MessageSource, path: SourcePath) {
  const nodes: MessageNode[] = []
  let cursor: string | undefined
  do {
    const page = await source.listPage(path, cursor)
    nodes.push(...page.nodes)
    cursor = page.cursor
  } while (cursor !== undefined)
  return nodes
}

const listQueues = async (source: MessageSource) => (await listAll(source, queuesPath)).filter((node): node is QueueNode => node.kind === 'queue')

/**
 * The behaviour every Message Source must show, and what it offers beyond that as far as its Source Type's
 * `capabilities` say, which it must declare. A Source Type's tests call this with a function returning a Message Source
 * whose broker holds the Queues described in MessageContractSubject.
 */
export function describeMessageSourceContract(name: string, capabilities: MessageCapabilities, subject: () => Promise<MessageContractSubject>) {
  describe(`${name} as a Message Source`, () => {
    it('declares its capabilities', async () => {
      const { messageSource } = await subject()
      expect(messageSource.capabilities).toEqual(capabilities)
    })

    it('has a group of Queues under its root', async () => {
      const { messageSource } = await subject()
      expect(await listAll(messageSource, '')).toContainEqual({ kind: 'messageGroup', of: 'queues', name: 'queues', path: 'queues' })
    })

    it('lists its Queues, each once, at the path of its name', async () => {
      const { messageSource, queue, deadLetterQueue } = await subject()
      const all = await listAll(messageSource, queuesPath)
      const names = all.map((node) => node.name)
      expect(all.every((node) => node.kind === 'queue')).toBe(true)
      expect(names).toEqual(expect.arrayContaining([queue, deadLetterQueue]))
      expect(new Set(names).size).toBe(names.length)
      for (const node of all) expect(node.path).toBe(queuePathOf(node.name))
    })

    it('tells how many Messages are waiting on a Queue, if its Source Type does', async () => {
      const { messageSource, queue } = await subject()
      const queues = await listQueues(messageSource)
      if (capabilities.queueDepth) expect(queues.find((node) => node.name === queue)?.depth).toBe(3)
      else expect(queues.filter((node) => node.depth !== undefined)).toEqual([])
    })

    it('marks a Dead-letter Queue, and no ordinary one', async () => {
      const { messageSource, queue, deadLetterQueue } = await subject()
      const queues = await listQueues(messageSource)
      expect(queues.find((node) => node.name === deadLetterQueue)?.deadLetter).toBe(true)
      expect(queues.find((node) => node.name === queue)?.deadLetter).toBeUndefined()
    })

    it('leaves out the broker’s own system queues', async () => {
      const { messageSource, systemPrefix } = await subject()
      expect((await listQueues(messageSource)).filter((node) => node.name.startsWith(systemPrefix) && !node.deadLetter)).toEqual([])
    })

    it('changes nothing by listing: the same Queues, as deep, are listed again', async () => {
      const { messageSource } = await subject()
      const before = await listQueues(messageSource)
      expect(await listQueues(messageSource)).toEqual(before)
    })

    it('has nothing under a Queue', async () => {
      const { messageSource, queue } = await subject()
      await expect(messageSource.listPage(queuePathOf(queue))).rejects.toMatchObject({ code: 'NOT_A_FOLDER' })
    })

    it('fails with NOT_FOUND for what isn’t there', async () => {
      const { messageSource } = await subject()
      for (const path of ['nope', queuePathOf('NO.SUCH.QUEUE'), `${queuesPath}/`, `${queuesPath}/%`]) {
        await expect(messageSource.listPage(path), path).rejects.toMatchObject({ code: 'NOT_FOUND' })
      }
    })
  })
}
