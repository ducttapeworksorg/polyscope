import { describe, expect, it } from 'vitest'
import type { OpenedMessage, PayloadText } from '@shared/core-api'
import { messageCopyOf } from './message-copy'

const text: PayloadText = { state: 'read', size: 7, content: '{\n  "a": 1\n}', encoding: 'utf-8', language: 'json', bytes: 'eyJhIjoxfQ==', pretty: true }
const message = (name: string, payload: OpenedMessage['payload'] = text): OpenedMessage => ({ view: 'message', path: `queues/q/${name}`, name, queuePath: 'queues/q', peekedAt: 0, properties: { id: name }, payload })
const nameOf = (id: string, payload?: OpenedMessage['payload']) => messageCopyOf(message(id, payload), false)?.name

describe('a copy of a Message', () => {
  it('is its payload’s bytes, however they’re shown, with its properties only if asked', () => {
    expect(messageCopyOf(message('order-1'), false)).toEqual({ name: 'order-1.json', copy: { bytes: 'eyJhIjoxfQ==' } })
    expect(messageCopyOf(message('order-1'), true)).toEqual({ name: 'order-1.json', copy: { bytes: 'eyJhIjoxfQ==', properties: { id: 'order-1' } } })
  })

  it('is named after its ID and what its payload is', () => {
    expect(nameOf('a', { ...text, language: 'xml' })).toBe('a.xml')
    expect(nameOf('a', { ...text, language: 'plaintext' })).toBe('a.txt')
    expect(nameOf('a', { state: 'hex', size: 1, content: '', shownLength: 1, bytes: 'AA==' })).toBe('a.bin')
  })

  it('has a name a file can have, whatever its ID', () => {
    expect(nameOf('rmid1:a/b')).toBe('rmid1_a_b.json')
    expect(nameOf('')).toBe('message.json')
    expect(nameOf('x'.repeat(500))).toBe(`${'x'.repeat(100)}.json`)
  })

  it('can’t be saved when its payload can’t be read', () => {
    expect(messageCopyOf(message('a', { state: 'unreadable', message: 'no' }), true)).toBeNull()
  })
})
