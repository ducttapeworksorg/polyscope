import { CoreError } from './core-error'

/** The longest topic or pattern a Solace broker takes, in bytes. */
const longest = 250

/**
 * A subscription shared among those that make it, each Message going to just one of them: Following it would take Messages
 * from the applications sharing it (ADR 0011).
 */
const shared = /^(#noexport\/)*#share(\/|$)/

/**
 * Fails for a Topic Subscription that can never be Followed: a shared one, or one no Solace broker takes. Checked as one is
 * saved too, so that it's told while it's being typed. A `*` that isn't at the end of a level is let through: the broker
 * takes it, as that character.
 */
export function checkTopicSubscription(topic: string) {
  if (shared.test(topic)) throw new CoreError('TOPIC_SUBSCRIPTION_SHARED', topic)
  if (!topic || topic.split('/').includes('') || Buffer.byteLength(topic) > longest) throw new CoreError('INVALID_TOPIC_SUBSCRIPTION', topic)
}
