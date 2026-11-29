// PROTOTYPE (#134), never merged: hard-coded Messages to judge the Message list and Message tab by eye.

import type { SourcePath } from '@shared/core-api'

export interface FakeMessage {
  id: string
  /** ISO time it was put or published. */
  time: string
  size: number
  /** The payload as text, or null for a binary one, whose bytes are `bytes`. */
  text: string | null
  bytes?: Uint8Array
  contentType?: string
  properties: [string, string][]
  userProperties: [string, string][]
}

/** A Peeked Queue's list. */
export interface MessageListContent {
  view: 'messageList'
  of: 'queue'
  path: SourcePath
  name: string
  depth: number
  peekedAt: string
  messages: FakeMessage[]
  /** How many are shown: the first N, then more with Load more. */
  shown: number
}

/** A Message's own tab. */
export interface MessageContent {
  view: 'message'
  path: SourcePath
  name: string
  queue: string
  message: FakeMessage
  peekedAt: string
}

const mqId = (n: number) => `414D5120514D31202020202020202020${(0x66a1c3e0 + n).toString(16).toUpperCase()}${(0x2c5a10 + n * 7).toString(16).toUpperCase().padStart(8, '0')}`

const customers = ['C-10442', 'C-20917', 'C-31077', 'C-48812', 'C-55023']
const skus = ['SKU-7781', 'SKU-1022', 'SKU-3390', 'SKU-0045']

function order(n: number) {
  return JSON.stringify({
    orderId: `ORD-2026-${String(118_400 + n).padStart(7, '0')}`,
    customer: customers[n % customers.length],
    placedAt: new Date(Date.UTC(2026, 10, 28, 7, 2, 11) + n * 4_100).toISOString(),
    currency: 'EUR',
    lines: [
      { sku: skus[n % skus.length], qty: 1 + (n % 3), price: 19.99 + (n % 5) * 5 },
      ...(n % 2 ? [{ sku: skus[(n + 1) % skus.length], qty: 1, price: 4.5 }] : [])
    ],
    payment: { method: n % 4 ? 'card' : 'invoice', status: n === 3 ? 'DECLINED' : 'AUTHORIZED' }
  })
}

const xml = (n: number) =>
  `<?xml version="1.0" encoding="UTF-8"?><shipment xmlns="urn:shop:shipping:v2"><id>SHP-${88_100 + n}</id><order>ORD-2026-${String(118_400 + n).padStart(7, '0')}</order><carrier code="DHL"/><parcels><parcel weight="1.4" unit="kg"/></parcels></shipment>`

function binary(n: number) {
  const bytes = new Uint8Array(212)
  bytes.set([0x0a, 0x0d, 0x4f, 0x52, 0x44, 0x2d, 0x32, 0x30, 0x32, 0x36, 0x2d, 0x31, 0x31, 0x38, 0x12, 0x07])
  for (let i = 16; i < bytes.length; i++) bytes[i] = (i * 37 + n * 11) & 0xff
  return bytes
}

export function fakeMessages(count: number): FakeMessage[] {
  return Array.from({ length: count }, (_, n) => {
    const kind = n % 9 === 4 ? 'xml' : n % 13 === 7 ? 'binary' : 'json'
    const text = kind === 'json' ? order(n) : kind === 'xml' ? xml(n) : null
    const bytes = kind === 'binary' ? binary(n) : undefined
    const time = new Date(Date.UTC(2026, 10, 28, 7, 2, 11) + n * 4_100).toISOString()
    return {
      id: mqId(n),
      time,
      size: text ? new TextEncoder().encode(text).length : bytes!.length,
      text,
      ...(bytes && { bytes }),
      contentType: kind === 'json' ? 'application/json' : kind === 'xml' ? 'application/xml' : 'application/octet-stream',
      properties: [
        ['Message ID', mqId(n)],
        ['Correlation ID', n % 3 ? `414D5120514D3120202020202020202066A1B2${String(n).padStart(10, '0')}` : '—'],
        ['Reply-to', n % 3 ? 'ORDERS.REPLY @ QM1' : '—'],
        ['Priority', String(n % 5 === 0 ? 9 : 4)],
        ['Persistence', 'Persistent'],
        ['Expiry', n % 6 === 0 ? '2026-11-29 07:00:00' : 'Never'],
        ['Backout count', String(n === 3 ? 2 : 0)],
        ['Put time', time.replace('T', ' ').replace('Z', ' UTC')],
        ['Put application', 'checkout-api'],
        ['Format', kind === 'binary' ? 'MQHRF2 (none)' : 'MQSTR'],
        ['Character set', kind === 'binary' ? '—' : '1208 (UTF-8)']
      ],
      userProperties: [
        ['traceparent', `00-4bf92f3577b34da6a3ce929d0e0e${(4736 + n).toString(16)}-00f067aa0ba902b7-01`],
        ['tenant', 'eu-shop'],
        ...(kind === 'json' ? ([['schemaVersion', '3']] as [string, string][]) : [])
      ]
    }
  })
}

/** Pretty-printed JSON or XML; null if it's neither, or doesn't parse. */
export function prettyPrinted(text: string, language: string): string | null {
  if (language === 'json') {
    try {
      return JSON.stringify(JSON.parse(text), null, 2)
    } catch {
      return null
    }
  }
  if (language === 'xml') {
    let depth = 0
    return text
      .replace(/>\s*</g, '>\n<')
      .split('\n')
      .map((line) => {
        if (/^<\//.test(line)) depth--
        const out = '  '.repeat(Math.max(0, depth)) + line
        if (/^<[^!?/][^>]*[^/]>$/.test(line) && !/<\/[^>]+>$/.test(line)) depth++
        return out
      })
      .join('\n')
  }
  return null
}

export const languageOf = (message: FakeMessage) =>
  message.text === null ? 'plaintext' : message.contentType?.includes('json') ? 'json' : message.contentType?.includes('xml') ? 'xml' : 'plaintext'

/** One line of a payload for the list: whitespace collapsed, cut short. */
export const previewOf = (message: FakeMessage) =>
  message.text === null
    ? [...message.bytes!.subarray(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join(' ') + ' …'
    : message.text.replace(/\s+/g, ' ').slice(0, 160)

export function hexDump(bytes: Uint8Array): string {
  const hex = (b: number) => b.toString(16).padStart(2, '0')
  const printable = (b: number) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')
  const lines: string[] = []
  for (let offset = 0; offset < bytes.length; offset += 16) {
    const row = [...bytes.subarray(offset, offset + 16)]
    const groups = [row.slice(0, 8), row.slice(8)].map((group) => group.map(hex).join(' ')).filter(Boolean)
    lines.push(`${offset.toString(16).padStart(8, '0')}  ${groups.join('  ').padEnd(48)}  |${row.map(printable).join('')}|`)
  }
  return lines.join('\n')
}
