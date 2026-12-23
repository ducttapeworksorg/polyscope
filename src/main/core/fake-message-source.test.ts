import { describe } from 'vitest'
import { createFakeMessageSource } from './fake-message-source'
import { describeMessageSourceContract } from './message-source-contract'

// The contract checks only what a Source Type says it offers: a fake that only lists, one that Peeks too, telling its
// Messages' details only when asked, and one offering everything, telling them as it Peeks.
describe('a fake Message Source', () => {
  const offered = [
    ['no more than listing', { peek: false, follow: false, queueDepth: true, messageTime: false }],
    ['only Peeking', { peek: true, follow: false, queueDepth: false, messageTime: false }],
    ['everything', { peek: true, follow: true, queueDepth: true, messageTime: true }]
  ] as const
  for (const [what, capabilities] of offered) {
    describeMessageSourceContract(`A fake offering ${what}`, capabilities, async () => {
      const messageSource = createFakeMessageSource({ capabilities, detailsWithPeek: capabilities.messageTime })
      return {
        messageSource,
        queue: 'orders.in',
        payloads: ['first', 'second', 'third'],
        properties: { correlationId: 'c-first', userProperties: [{ name: 'tenant', value: 'eu', type: 'string' }] },
        missingMessage: 'id-other',
        emptyQueue: 'payments/eu',
        untouched: async () => messageSource.stateOf('orders.in'),
        deadLetterQueue: 'orders.dead',
        systemPrefix: '#',
        topics: {
          saved: ['payments/eu', 'orders/>'],
          pattern: 'orders/>',
          covered: ['orders/new', 'orders/eu/new'],
          other: 'payments/eu',
          shared: ['#share/app/orders/>'],
          publish: async (topic, payload) => messageSource.publish(topic, payload),
          heldForClients: async () => messageSource.heldForClients()
        }
      }
    })
  }
})
