import { describe, expect, it } from 'vitest'
import { queuePathOf, queuesPath, topicPathOf, topicsPath, type MessageCapabilities, type MessageNode, type MessageProperties, type MessageSummary, type QueueNode, type SourcePath } from '@shared/core-api'
import type { CaughtMessage, MessageSource } from './message-source'

export interface MessageContractSubject {
  messageSource: MessageSource
  /** The name of a Queue with exactly three Messages waiting on it, which isn't a Dead-letter Queue. */
  queue: string
  /** Their payloads, short lines of text, in the order the broker would deliver them. */
  payloads: string[]
  /** What the first of them says beside its ID and, from a Source Type whose Messages tell, its time. */
  properties: Partial<MessageProperties>
  /** An ID no Message on `queue` has, though one could. */
  missingMessage: string
  /** The name of a Queue with nothing waiting on it. */
  emptyQueue: string
  /**
   * What the broker itself, not the Message Source, says of `queue`: how many Messages are on it, and how many times each
   * has been delivered or backed out. Reading it changes neither.
   */
  untouched(): Promise<{ depth: number; deliveries: number[] }>
  /** The name of a Dead-letter Queue. */
  deadLetterQueue: string
  /** What the names of the broker's own system queues, which it has some of, start with. */
  systemPrefix: string
  /** Needed from one that can Follow Topic Subscriptions. */
  topics?: {
    /** Those saved on the Source. */
    saved: string[]
    /** One with a wildcard, saved or not, that nothing but `publish` publishes to; two topics it covers, and one it doesn't. */
    pattern: string
    covered: [string, string]
    other: string
    /** Topic Subscriptions that would share Messages with an application, so take some from it. */
    shared: string[]
    /** Publishes text, as an application does; settled once the broker has it. */
    publish(topic: string, payload: string): Promise<void>
    /** What the broker holds for the clients connected to it: their connections, subscriptions, and any endpoint made for one. */
    heldForClients(): Promise<string[]>
  }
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

/** Every Message on a Queue, Peeked `count` at a time, each with its details. */
async function peekAll(source: MessageSource, path: SourcePath, count: number) {
  const pages: MessageSummary[][] = []
  let cursor: string | undefined
  do {
    const page = await source.peek(path, { count, ...(cursor !== undefined && { cursor }) })
    pages.push(page.messages)
    cursor = page.cursor
  } while (cursor !== undefined)
  const messages = pages.flat()
  const details = source.peekDetails ? await source.peekDetails(path, messages.map(({ id }) => id)) : messages.map((message) => message.details)
  return { pages, messages, details }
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

    it('changes nothing on the broker by listing: no Message is taken or delivered', async () => {
      const { messageSource, untouched } = await subject()
      const before = await untouched()
      expect(before).toMatchObject({ depth: 3, deliveries: [expect.any(Number), expect.any(Number), expect.any(Number)] })
      await listAll(messageSource, queuesPath)
      messageSource.close?.()
      expect(await untouched()).toEqual(before)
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

    if (!capabilities.follow) {
      it('offers no Topic Subscriptions, and refuses to Follow one, if it has any', async () => {
        const { messageSource } = await subject()
        expect((await listAll(messageSource, '')).filter((node) => node.kind === 'messageGroup' && node.of === 'topics')).toEqual([])
        if (messageSource.followTopic) await expect(messageSource.followTopic(topicPathOf('any'), () => undefined)).rejects.toMatchObject({ code: expect.stringMatching(/./) })
      })
    } else {
      const following = async () => {
        const { messageSource, topics } = await subject()
        const caught: CaughtMessage[] = []
        return { messageSource, topics: topics!, caught, payloads: () => caught.map(({ bytes }) => new TextDecoder().decode(bytes)), follow: (topic: string) => messageSource.followTopic!(topicPathOf(topic), (message) => caught.push(message)) }
      }

      it('has a group of its saved Topic Subscriptions under its root, as they were saved', async () => {
        const { messageSource, topics } = await following()
        expect(await listAll(messageSource, '')).toContainEqual({ kind: 'messageGroup', of: 'topics', name: 'topics', path: 'topics' })
        expect(await listAll(messageSource, topicsPath)).toEqual(topics.saved.map((name) => ({ kind: 'topic', name, path: topicPathOf(name) })))
        await expect(messageSource.listPage(topicPathOf(topics.saved[0]!))).rejects.toMatchObject({ code: 'NOT_A_FOLDER' })
        await expect(messageSource.listPage(topicPathOf('no/such'))).rejects.toMatchObject({ code: 'NOT_FOUND' })
      })

      it('Follows a Topic Subscription: what’s published to it from then on, in order, with its topic, and nothing else', async () => {
        const { messageSource, topics, caught, payloads, follow } = await following()
        const [first, second] = topics.covered
        await topics.publish(first, 'before')
        const { stop } = await follow(topics.pattern)
        await topics.publish(topics.other, 'elsewhere')
        for (let i = 1; i <= 20; i++) await topics.publish(i % 2 ? first : second, `message ${i}`)

        await expect.poll(payloads, { timeout: 5_000 }).toEqual(Array.from({ length: 20 }, (_, i) => `message ${i + 1}`))
        expect(caught.slice(0, 2).map(({ topic }) => topic)).toEqual([first, second])
        stop()
        messageSource.close?.()
      })

      it('really stops: a stopped Follow gets nothing more, while another goes on', async () => {
        const { messageSource, topics, payloads, follow } = await following()
        const [topic] = topics.covered
        const others: string[] = []
        const { stop } = await follow(topics.pattern)
        await messageSource.followTopic!(topicPathOf(topic), ({ bytes }) => others.push(new TextDecoder().decode(bytes)))
        await topics.publish(topic, 'one')
        await expect.poll(payloads, { timeout: 5_000 }).toEqual(['one'])
        stop()
        await topics.publish(topic, 'two')
        await expect.poll(() => others, { timeout: 5_000 }).toEqual(['one', 'two'])
        expect(payloads()).toEqual(['one'])
        messageSource.close?.()
      })

      it('leaves no subscription or endpoint on the broker once it’s stopped, or closed, which ends its Follows', async () => {
        const { messageSource, topics, follow } = await following()
        const before = await topics.heldForClients()
        const added = async () => (await topics.heldForClients()).filter((held) => !before.includes(held))
        const stopped = await follow(topics.pattern)
        expect(await added()).not.toEqual([])
        stopped.stop()
        await expect.poll(added, { timeout: 10_000 }).toEqual([])

        const { ended } = await follow(topics.pattern)
        messageSource.close?.()
        await ended
        await expect.poll(added, { timeout: 10_000 }).toEqual([])
      })

      it('lists other Topic Subscriptions once they’re saved, those being Followed going on', async () => {
        const { messageSource, topics, caught, follow } = await following()
        const { stop } = await follow(topics.pattern)
        messageSource.saveTopics!(['saved/since'])
        expect((await messageSource.listPage(topicsPath)).nodes).toEqual([{ kind: 'topic', name: 'saved/since', path: topicPathOf('saved/since') }])
        await topics.publish(topics.covered[0], 'still')
        await expect.poll(() => caught.length, { timeout: 5_000 }).toBe(1)
        stop()
      })

      it('refuses a Topic Subscription shared among applications, and what isn’t one', async () => {
        const { messageSource, topics, follow } = await following()
        for (const shared of topics.shared) await expect(follow(shared), shared).rejects.toMatchObject({ code: 'TOPIC_SUBSCRIPTION_SHARED' })
        for (const path of ['', topicsPath, queuesPath, queuePathOf('any'), 'nope']) {
          await expect(messageSource.followTopic!(path, () => undefined), path).rejects.toMatchObject({ code: 'NOT_A_TOPIC_SUBSCRIPTION' })
        }
      })
    }

    if (!capabilities.peek) {
      it('refuses to Peek, rather than showing no Messages', async () => {
        const { messageSource, queue, emptyQueue } = await subject()
        for (const name of [queue, emptyQueue]) {
          await expect(messageSource.peek(queuePathOf(name), { count: 2 }), name).rejects.toMatchObject({ code: expect.stringMatching(/./) })
          await expect(messageSource.readMessage(queuePathOf(name), 'any'), name).rejects.toMatchObject({ code: expect.stringMatching(/./) })
        }
      })
      return
    }

    it('Peeks a Queue’s Messages in delivery order, a page at a time, with their sizes and previews', async () => {
      const { messageSource, queue, payloads } = await subject()
      const { pages, messages, details } = await peekAll(messageSource, queuePathOf(queue), 2)
      expect(pages.map((page) => page.length)).toEqual([2, 1])
      expect(new Set(messages.map(({ id }) => id)).size).toBe(3)
      expect(details).toEqual(payloads.map((payload) => ({ state: 'read', size: Buffer.byteLength(payload), preview: payload })))
    })

    it('ends with the page the last Message is on', async () => {
      const { messageSource, queue } = await subject()
      const whole = await messageSource.peek(queuePathOf(queue), { count: 3 })
      expect(whole.messages).toHaveLength(3)
      expect(whole.cursor).toBeUndefined()
    })

    it('tells how many Messages are waiting in all, however few are asked for, if it tells depths', async () => {
      const { messageSource, queue } = await subject()
      expect((await messageSource.peek(queuePathOf(queue), { count: 1 })).depth).toBe(capabilities.queueDepth ? 3 : undefined)
    })

    it('tells when its Messages were put, if its Source Type does', async () => {
      const { messageSource, queue } = await subject()
      const { messages } = await messageSource.peek(queuePathOf(queue), { count: 3 })
      expect(messages.map(({ time }) => typeof time)).toEqual(messages.map(() => (capabilities.messageTime ? 'number' : 'undefined')))
    })

    it('Peeks an empty Queue as empty', async () => {
      const { messageSource, emptyQueue } = await subject()
      expect(await messageSource.peek(queuePathOf(emptyQueue), { count: 2 })).toEqual({ messages: [], ...(capabilities.queueDepth && { depth: 0 }) })
    })

    it('Peeks only Queues that are there', async () => {
      const { messageSource } = await subject()
      await expect(messageSource.peek(queuePathOf('NO.SUCH.QUEUE'), { count: 2 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
      for (const path of ['', queuesPath, 'nope']) await expect(messageSource.peek(path, { count: 2 }), path).rejects.toMatchObject({ code: 'NOT_A_QUEUE' })
    })

    it('reads one Message by its ID: its properties, and its whole payload', async () => {
      const { messageSource, queue, payloads, properties } = await subject()
      const { messages } = await messageSource.peek(queuePathOf(queue), { count: 3 })
      const read = await Promise.all(messages.map(({ id }) => messageSource.readMessage(queuePathOf(queue), id)))

      expect(read.map((message) => message.properties.id)).toEqual(messages.map(({ id }) => id))
      expect(read.map((message) => message.properties.time)).toEqual(messages.map(({ time }) => time))
      expect(read.map(({ payload }) => payload.state === 'read' && new TextDecoder().decode(payload.bytes))).toEqual(payloads)
      expect(read[0]!.properties).toMatchObject(properties)
    })

    it('says a Message that isn’t on the Queue is gone, and a Queue that isn’t there not found', async () => {
      const { messageSource, queue, emptyQueue, missingMessage } = await subject()
      const { messages } = await messageSource.peek(queuePathOf(queue), { count: 1 })
      await expect(messageSource.readMessage(queuePathOf(queue), missingMessage)).rejects.toMatchObject({ code: 'MESSAGE_GONE' })
      await expect(messageSource.readMessage(queuePathOf(emptyQueue), messages[0]!.id)).rejects.toMatchObject({ code: 'MESSAGE_GONE' })
      await expect(messageSource.readMessage(queuePathOf('NO.SUCH.QUEUE'), messages[0]!.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
      for (const path of ['', queuesPath, 'nope']) await expect(messageSource.readMessage(path, messages[0]!.id), path).rejects.toMatchObject({ code: 'NOT_A_QUEUE' })
    })

    it('only ever Peeks: whatever it’s asked, no Message is taken or delivered', async () => {
      const { messageSource, queue, untouched } = await subject()
      const before = await untouched()
      expect(before).toMatchObject({ depth: 3, deliveries: [expect.any(Number), expect.any(Number), expect.any(Number)] })

      const first = await peekAll(messageSource, queuePathOf(queue), 1)
      await listAll(messageSource, queuesPath)
      for (const { id } of first.messages) await messageSource.readMessage(queuePathOf(queue), id)
      const second = await peekAll(messageSource, queuePathOf(queue), 2)
      messageSource.close?.()

      expect(second.messages).toEqual(first.messages)
      expect(await untouched()).toEqual(before)
    })
  })
}
