// Pretty-printing JSON and XML by moving only the whitespace between their tokens: nothing is parsed into values and
// written back, which would round a number over 2^53, or drop a repeated name.

import type { LanguageId } from '@shared/core-api'

/** The deepest lines are indented, so text nested thousands deep doesn't become mostly spaces. */
const deepestIndent = 100

const lineAt = (depth: number, text: string) => '  '.repeat(Math.min(depth, deepestIndent)) + text

/** JSON's text, reformatted; undefined for what isn't JSON. */
function prettyJson(text: string): string | undefined {
  try {
    JSON.parse(text)
  } catch {
    return undefined
  }
  // It's JSON, so its tokens can be told apart by their first characters alone.
  const lines: string[] = []
  let line = ''
  let depth = 0
  const endLine = () => {
    lines.push(lineAt(depth, line))
    line = ''
  }
  const skipSpace = (at: number) => {
    while (at < text.length && ' \t\r\n'.includes(text[at]!)) at++
    return at
  }
  for (let at = skipSpace(0); at < text.length; at = skipSpace(at)) {
    const start = at
    const char = text[at++]!
    if (char === '{' || char === '[') {
      line += char
      const next = skipSpace(at)
      if (text[next] === '}' || text[next] === ']') {
        line += text[next]
        at = next + 1
      } else {
        endLine()
        depth++
      }
    } else if (char === '}' || char === ']') {
      endLine()
      depth--
      line = char
    } else if (char === ',') {
      line += char
      endLine()
    } else if (char === ':') line += ': '
    else {
      if (char === '"') {
        while (text[at] !== '"') at += text[at] === '\\' ? 2 : 1
        at++
      } else while (at < text.length && !' \t\r\n,]}'.includes(text[at]!)) at++
      line += text.slice(start, at)
    }
  }
  endLine()
  return lines.join('\n')
}

interface XmlToken {
  /** `other` is what has no bearing on the elements around it: a comment, a processing instruction or a DOCTYPE. */
  kind: 'open' | 'close' | 'empty' | 'text' | 'other'
  start: number
  end: number
  /** An element's closing tag, by its place among the tokens, when the element is kept as written: it holds text, or nothing. */
  keptTo?: number
}

/** Where a tag or a DOCTYPE that starts at `start` ends, past any '>' it quotes or has in brackets; -1 if it doesn't. */
function markupEnd(xml: string, start: number): number {
  let brackets = 0
  for (let at = start + 1; at < xml.length; at++) {
    const char = xml[at]!
    if (char === '"' || char === "'") {
      at = xml.indexOf(char, at + 1)
      if (at === -1) return -1
    } else if (brackets && xml.startsWith('<!--', at)) {
      at = xml.indexOf('-->', at + 4)
      if (at === -1) return -1
      at += 2
    } else if (char === '[') brackets++
    else if (char === ']') brackets--
    else if (char === '>' && brackets <= 0) return at + 1
  }
  return -1
}

/** What starts at `start` in XML: undefined if it doesn't end. */
function xmlTokenAt(xml: string, start: number): XmlToken | undefined {
  if (xml[start] !== '<') {
    const next = xml.indexOf('<', start)
    return { kind: 'text', start, end: next === -1 ? xml.length : next }
  }
  const upTo = (kind: XmlToken['kind'], ending: string, from: number): XmlToken | undefined => {
    const found = xml.indexOf(ending, from)
    return found === -1 ? undefined : { kind, start, end: found + ending.length }
  }
  if (xml.startsWith('<!--', start)) return upTo('other', '-->', start + 4)
  if (xml.startsWith('<![CDATA[', start)) return upTo('text', ']]>', start + 9)
  if (xml.startsWith('<?', start)) return upTo('other', '?>', start + 2)
  if (xml.startsWith('</', start)) return upTo('close', '>', start + 2)
  const end = markupEnd(xml, start)
  if (end === -1) return undefined
  return { kind: xml[start + 1] === '!' ? 'other' : xml[end - 2] === '/' ? 'empty' : 'open', start, end }
}

/** XML's text, reformatted: only elements holding no text of their own have their content moved. Undefined for what isn't well-formed enough to. */
function prettyXml(xml: string): string | undefined {
  const tokens: XmlToken[] = []
  const open: { token: XmlToken; name: string; kept: boolean; hasChild: boolean }[] = []
  const textOf = ({ start, end }: XmlToken) => xml.slice(start, end)
  let roots = 0
  for (let at = 0; at < xml.length; ) {
    const token = xmlTokenAt(xml, at)
    if (!token) return undefined
    at = token.end
    const text = textOf(token)
    const parent = open.at(-1)
    if (token.kind === 'text') {
      if (!/[^ \t\r\n]/.test(text)) continue
      if (!parent) return undefined
      parent.kept = true
    } else if (token.kind === 'close') {
      open.pop()
      if (parent?.name !== text.slice(2, -1).trimEnd()) return undefined
      if (parent.kept || !parent.hasChild) parent.token.keptTo = tokens.length
    } else {
      if (parent) parent.hasChild = true
      else if (token.kind !== 'other') roots++
      if (token.kind === 'open') {
        const name = /^<([^\s/>]+)/.exec(text)?.[1]
        if (!name) return undefined
        open.push({ token, name, kept: /\sxml:space\s*=\s*["']preserve["']/.test(text), hasChild: false })
      }
    }
    tokens.push(token)
  }
  if (open.length || roots !== 1) return undefined

  const lines: string[] = []
  let depth = 0
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.keptTo !== undefined) {
      i = token.keptTo
      lines.push(lineAt(depth, xml.slice(token.start, tokens[i]!.end)))
      continue
    }
    if (token.kind === 'close') depth--
    lines.push(lineAt(depth, textOf(token)))
    if (token.kind === 'open') depth++
  }
  return lines.join('\n')
}

/** A text in `language` with a line for each of its parts, indented; undefined if it isn't JSON or XML, or isn't well-formed. */
export function prettyPrint(text: string, language: LanguageId): string | undefined {
  if (language === 'json') return prettyJson(text)
  if (language === 'xml') return prettyXml(text)
  return undefined
}
