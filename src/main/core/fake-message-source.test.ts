import { describe } from 'vitest'
import { createFakeMessageSource } from './fake-message-source'
import { describeMessageSourceContract } from './message-source-contract'

// The contract checks only what a Source Type says it offers: a fake offering nothing, and one offering everything.
describe('a fake Message Source', () => {
  for (const queueDepth of [false, true]) {
    describeMessageSourceContract(`A fake ${queueDepth ? 'with' : 'without'} queue depths`, { queueDepth }, async () => ({
      messageSource: createFakeMessageSource({ capabilities: { queueDepth } }),
      queue: 'orders.in',
      deadLetterQueue: 'orders.dead',
      systemPrefix: '#'
    }))
  }
})
