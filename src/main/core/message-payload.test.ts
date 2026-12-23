import { describe, expect, it } from 'vitest'
import { queuePathOf } from '@shared/core-api'
import { createCore } from './core'
import { createFakeMessageSource } from './fake-message-source'
import { hexDumpLimit } from './file-content'

const given = queuePathOf('orders.given')

/** A core Connected to a fake Message Source, with one Message, `m`, on its Queue orders.given, and that Message opened. */
async function opened(payload: string | Uint8Array, contentType?: string) {
  const messageSource = createFakeMessageSource({
    capabilities: { peek: true, follow: false, queueDepth: true, messageTime: true },
    detailsWithPeek: true,
    given: [{ id: 'm', payload, ...(contentType !== undefined && { contentType }) }]
  })
  const core = createCore({ openMessageSource: async () => messageSource })
  const { id } = await core.addSource({ type: 'ibmMq', name: 'Orders', host: 'http://127.0.0.1:1', queueManager: 'QM1', user: 'u', password: 'p' })
  await core.connect(id)
  const message = await core.openMessage(id, given, 'm')
  if (message.payload.state === 'unreadable') throw new Error('unread')
  return { core, message, payload: message.payload }
}

describe('a binary payload', () => {
  const bytes = Uint8Array.from([0x00, 0x01, 0x41, 0x42, 0xff])

  it('shows as hex', async () => {
    const { payload } = await opened(bytes)
    expect(payload).toEqual({
      state: 'hex',
      size: 5,
      content: '00000000  00 01 41 42 ff                                    |..AB.|',
      shownLength: 5,
      bytes: 'AAFBQv8='
    })
  })

  it.each([
    ['UTF-8 but for its control characters', [0x08, 0x01, 0x12, 0x03]],
    ['Latin-1 but for them', [0x08, 0x96, 0x01, 0xff, 0x12, 0x03]]
  ])('shows as hex without a NUL byte too: one that could be %s', async (_, bytes) => {
    expect((await opened(Uint8Array.from(bytes))).payload).toMatchObject({ state: 'hex' })
  })

  it('isn’t what text with tabs, line breaks or colour codes in it is', async () => {
    const text = 'a\tb\r\n\u001b[31mred\u001b[0m\n'
    expect((await opened(text)).payload).toMatchObject({ state: 'read', content: text })
  })

  it('shows as text in an encoding picked for it, and as hex again without one', async () => {
    const { core, payload } = await opened(bytes, 'application/octet-stream')
    const latin1 = await core.decodePayload(payload, 'latin1')
    expect(latin1).toMatchObject({ state: 'read', content: '\u0000\u0001ABÿ', encoding: 'latin1', contentType: 'application/octet-stream' })
    expect(await core.decodePayload(latin1)).toEqual(payload)
  })

  it('shows only its start when it’s large, keeping all its bytes', async () => {
    const { payload } = await opened(new Uint8Array(hexDumpLimit + 32))
    expect(payload).toMatchObject({ state: 'hex', size: hexDumpLimit + 32, shownLength: hexDumpLimit })
    expect(payload.content.split('\n')).toHaveLength(hexDumpLimit / 16)
    expect(Buffer.from(payload.bytes, 'base64')).toHaveLength(hexDumpLimit + 32)
  })

  it.each(['text/plain;charset=utf-8', 'application/json', 'application/soap+xml'])('is text all the same, NUL bytes and all, when its broker says it’s %s', async (contentType) => {
    const { payload } = await opened('ORDER\u0000\u0000', contentType)
    expect(payload).toMatchObject({ state: 'read', content: 'ORDER\u0000\u0000', encoding: 'utf-8' })
  })
})

describe('pretty-printing a payload', () => {
  /** What a payload shows pretty-printed; undefined if it shows as it is. */
  const prettyOf = async (text: string, contentType?: string) => {
    const { core, payload } = await opened(text, contentType)
    const pretty = await core.decodePayload(payload, undefined, { pretty: true })
    if (pretty.state !== 'read' || !pretty.pretty) {
      expect(pretty).toEqual(payload.state === 'read' && payload.language !== 'plaintext' ? { ...payload, notWellFormed: true } : payload)
      return undefined
    }
    expect(pretty).toEqual({ ...payload, content: pretty.content, pretty: true })
    return pretty.content
  }

  it('is off until asked for, and leaves the payload’s bytes as they are', async () => {
    const { core, payload } = await opened('{"a":1}')
    expect(payload).toMatchObject({ content: '{"a":1}' })
    expect(payload).not.toHaveProperty('pretty')
    const pretty = await core.decodePayload(payload, undefined, { pretty: true })
    expect(pretty).toMatchObject({ content: '{\n  "a": 1\n}', pretty: true, size: 7, bytes: payload.bytes })
    expect(await core.decodePayload(pretty)).toEqual(payload)
  })

  it('reformats JSON’s text, keeping its numbers, escapes and repeated names as written', async () => {
    expect(await prettyOf('{"id":12345678901234567891,"price":1.10,"e":1E5,"s":"a\\u00e9\\"{,:}\\\\","s":[true,null, []],"o":{ }}')).toBe(
      [
        '{',
        '  "id": 12345678901234567891,',
        '  "price": 1.10,',
        '  "e": 1E5,',
        '  "s": "a\\u00e9\\"{,:}\\\\",',
        '  "s": [',
        '    true,',
        '    null,',
        '    []',
        '  ],',
        '  "o": {}',
        '}'
      ].join('\n')
    )
  })

  it('reformats XML’s elements, leaving alone any that hold text', async () => {
    expect(
      await prettyOf('<?xml version="1.0"?><!DOCTYPE o [<!ENTITY gt2 ">">]><o a="x>y"><!-- c --><id>1</id>\n\n<p>Hi <b>there</b> you</p><e></e><s> </s><n/><d><![CDATA[<x>]]></d><g><i>2</i></g></o>\n')
    ).toBe(
      [
        '<?xml version="1.0"?>',
        '<!DOCTYPE o [<!ENTITY gt2 ">">]>',
        '<o a="x>y">',
        '  <!-- c -->',
        '  <id>1</id>',
        '  <p>Hi <b>there</b> you</p>',
        '  <e></e>',
        '  <s> </s>',
        '  <n/>',
        '  <d><![CDATA[<x>]]></d>',
        '  <g>',
        '    <i>2</i>',
        '  </g>',
        '</o>'
      ].join('\n')
    )
  })

  it('reads a DOCTYPE to its end, whatever its comments and instructions quote', async () => {
    const doctype = "<!DOCTYPE a [<!-- isn't > --><?p don't > ?>]>"
    expect(await prettyOf(`${doctype}<a><b/></a>`)).toBe(`${doctype}\n<a>\n  <b/>\n</a>`)
  })

  it('leaves the spaces of XML that asks for them to be kept', async () => {
    expect(await prettyOf('<o><p xml:space="preserve"> <b/> </p></o>')).toBe('<o>\n  <p xml:space="preserve"> <b/> </p>\n</o>')
  })

  it.each([
    ['JSON', '{"a":1', 'application/json'],
    ['XML whose tags don’t match', '<a><b></a></b>', undefined],
    ['XML that isn’t closed', '<a><b/>', undefined],
    ['XML with two roots', '<a/><b/>', undefined],
    ['XML with text outside its root', '<a/>x<!---->', undefined],
    ['plain text', 'a  b', undefined]
  ])('shows as it is what it can’t reformat: %s', async (_, text, contentType) => {
    expect(await prettyOf(text, contentType)).toBeUndefined()
  })

  it('shows a binary payload as hex still', async () => {
    const { core, payload } = await opened(Uint8Array.from([0, 1, 2]))
    expect(await core.decodePayload(payload, undefined, { pretty: true })).toEqual(payload)
  })

  it('reformats it in the encoding picked', async () => {
    const { core, payload } = await opened('{"a":"ë"}')
    expect(await core.decodePayload(payload, 'latin1', { pretty: true })).toMatchObject({ content: '{\n  "a": "Ã«"\n}', encoding: 'latin1' })
  })

  it('copes with a payload nested very deep, or holding a very long string', async () => {
    const deep = 5_000
    const arrays = await prettyOf('['.repeat(deep) + ']'.repeat(deep))
    expect(arrays?.replace(/\s/g, '')).toBe('['.repeat(deep) + ']'.repeat(deep))
    expect(arrays!.length).toBeLessThan(deep * 2 * 250)
    const elements = await prettyOf('<a>'.repeat(deep) + '<b/>' + '</a>'.repeat(deep))
    expect(elements?.replace(/\s/g, '')).toBe('<a>'.repeat(deep) + '<b/>' + '</a>'.repeat(deep))
    const long = `"${'x\\n'.repeat(3_000_000)}"`
    expect(await prettyOf(`[${long}]`)).toBe(`[\n  ${long}\n]`)
  })
})
