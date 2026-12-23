import type { MessageCapabilities, MessageNode, SourcePath } from '@shared/core-api'

/** A page of the nodes under a node, with where the next page starts if there are more. */
export interface MessagePage {
  nodes: MessageNode[]
  /** Lists the next page; left out on the last. */
  cursor?: string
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
  /** Lets go of what the Message Source holds open, once it's no longer used. */
  close?(): void
}
