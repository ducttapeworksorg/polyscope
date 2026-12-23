import type { MessageCapabilities, MessageDetails, MessageNode, MessageProperties, MessageSummary, SourcePath, UnreadablePayload } from '@shared/core-api'

/** A page of the nodes under a node, with where the next page starts if there are more. */
export interface MessagePage {
  nodes: MessageNode[]
  /** Lists the next page; left out on the last. */
  cursor?: string
}

/** A page of the Messages waiting on a Queue, with where the next page starts if there are more. */
export interface PeekedPage {
  messages: MessageSummary[]
  /** Peeks the next page; left out on the last. */
  cursor?: string
}

/** One Message, read whole. */
export interface ReadMessage {
  properties: MessageProperties
  /** Its bytes, with what it says they are, if it does; or why they can't be read. */
  payload: { state: 'read'; bytes: Uint8Array; contentType?: string } | UnreadablePayload
  /** Set when others on its Queue have the same ID, which reads only the first of them. */
  idShared?: true
}

/**
 * The contract every Message Source Type implements, checked by the shared suite in message-source-contract.ts, which
 * checks what it offers beyond that only as far as its `capabilities` say.
 * Paths are Source-relative ('/'-separated, '' for the root); implementations throw CoreError on failure.
 *
 * It only ever Peeks (ADR 0011): no method may consume, acknowledge, remove, move, requeue or publish a Message, nor
 * change anything else on the broker.
 */
export interface MessageSource {
  readonly capabilities: MessageCapabilities
  /**
   * A page of the nodes under a node, from where `cursor` says (the first page when left out): under the root, the group
   * of Queues; under that, the Queues by name, without the broker's own system ones. A first page asks the broker
   * afresh. Fails with NOT_FOUND for a path that isn't in the tree, NOT_A_FOLDER for a Queue's.
   */
  listPage(path: SourcePath, cursor?: string): Promise<MessagePage>
  /**
   * Peeks at most `count` of the Messages waiting on a Queue, in the order the broker would deliver them: the first, or
   * those after the page `cursor` came with. The pages of one Peek don't show a Message twice, and leave out those that have
   * since come in ahead of the ones shown, as far as the broker lets it tell. Fails with NOT_A_QUEUE for a path that isn't a Queue's, NOT_FOUND for a Queue that
   * isn't there, and, rather than showing none, with QUEUE_NOT_PEEKABLE or QUEUE_PEEKING_DISABLED for one whose
   * Messages can't be seen. One whose `capabilities` say it can't Peek always fails, saying what it would take.
   */
  peek(path: SourcePath, options: { count: number; cursor?: string }): Promise<PeekedPage>
  /**
   * The details of Messages on a Queue, by ID, in the order asked: only from a Source Type whose `peek` leaves them out,
   * as it reads each Message on its own to tell them.
   */
  peekDetails?(path: SourcePath, messageIds: string[]): Promise<MessageDetails[]>
  /**
   * Reads one Message on a Queue by its ID, the first with it, leaving it there. Fails with MESSAGE_GONE for one that
   * isn't on the Queue, and otherwise as `peek` does. A payload that can't be read doesn't fail it.
   */
  readMessage(path: SourcePath, messageId: string): Promise<ReadMessage>
  /** Lets go of what the Message Source holds open, once it's no longer used. */
  close?(): void
}
