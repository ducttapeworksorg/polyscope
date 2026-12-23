import { describe } from 'vitest'
import { createFakeMessageSource } from './fake-message-source'
import { describeMessageSourceContract } from './message-source-contract'

// The contract checks only what a Source Type says it offers: a fake offering nothing, telling its Messages' details only
// when asked, and one offering everything, telling them as it Peeks.
describe('a fake Message Source', () => {
  for (const offers of [false, true]) {
    const capabilities = { queueDepth: offers, messageTime: offers }
    describeMessageSourceContract(`A fake offering ${offers ? 'everything' : 'nothing more'}`, capabilities, async () => {
      const messageSource = createFakeMessageSource({ capabilities, detailsWithPeek: offers })
      return {
        messageSource,
        queue: 'orders.in',
        payloads: ['first', 'second', 'third'],
        emptyQueue: 'payments/eu',
        untouched: async () => messageSource.stateOf('orders.in'),
        deadLetterQueue: 'orders.dead',
        systemPrefix: '#'
      }
    })
  }
})
