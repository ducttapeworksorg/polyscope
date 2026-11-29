// PROTOTYPE (#134), never merged: the Message list and Message tab, roughly, fed by hard-coded Messages.

import { useEffect, useRef, useState } from 'react'
import { formatCount, formatSize } from '../i18n/format'
import { editorFontFamily, monaco } from '../monaco'
import { SaveCopyButton } from '../components/FileToolbar'
import { Toggle } from '../components/LogToolbar'
import { hexDump, languageOf, prettyPrinted, previewOf, type FakeMessage, type MessageContent, type MessageListContent } from './messages'

const shortTime = (iso: string) => iso.slice(11, 23)
const shortId = (id: string) => `…${id.slice(-16)}`

export function MessageListView({ content, onOpen, onLoadMore, onRefresh }: { content: MessageListContent; onOpen(message: FakeMessage, pinned: boolean): void; onLoadMore(): void; onRefresh(): void }) {
  const { messages, shown, depth } = content
  const rows = messages.slice(0, shown)
  const [selected, setSelected] = useState<string | null>(null)
  return (
    <div className="proto-messages">
      <div className="log-toolbar">
        <span className="proto-messages__summary">
          {formatCount(depth)} on the Queue · showing the oldest {formatCount(rows.length)} · Peeked at {shortTime(content.peekedAt)}
        </span>
        <div className="log-toolbar__toggles">
          <button type="button" className="log-toolbar__toggle" disabled={rows.length >= depth} onClick={onLoadMore}>
            Load more
          </button>
          <button type="button" className="log-toolbar__toggle" title="Peek the Queue again" onClick={onRefresh}>
            Refresh
          </button>
        </div>
      </div>
      <div className="proto-messages__scroller" role="grid" aria-label={`Messages on ${content.name}`}>
        <div className="proto-messages__row proto-messages__row--head" role="row">
          <span role="columnheader">#</span>
          <span role="columnheader">Message ID</span>
          <span role="columnheader">Put time</span>
          <span role="columnheader" className="proto-messages__size">
            Size
          </span>
          <span role="columnheader">Payload</span>
        </div>
        {rows.map((message, index) => (
          <div
            key={message.id}
            role="row"
            className={`proto-messages__row ${selected === message.id ? 'is-selected' : ''}`}
            aria-selected={selected === message.id}
            onClick={() => {
              setSelected(message.id)
              onOpen(message, false)
            }}
            onDoubleClick={() => onOpen(message, true)}
          >
            <span className="proto-messages__index">{index + 1}</span>
            <span className="proto-messages__id" title={message.id}>
              {shortId(message.id)}
            </span>
            <span>{shortTime(message.time)}</span>
            <span className="proto-messages__size">{formatSize(message.size)}</span>
            <span className={`proto-messages__preview ${message.text === null ? 'is-binary' : ''}`}>{previewOf(message)}</span>
          </div>
        ))}
        {rows.length < depth && (
          <div className="proto-messages__more">
            <button type="button" className="button button--quiet" onClick={onLoadMore}>
              Load {formatCount(Math.min(100, depth - rows.length))} more
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

export function MessageTabView({ content }: { content: MessageContent }) {
  const { message } = content
  const language = languageOf(message)
  const [pretty, setPretty] = useState(false)
  const [wrap, setWrap] = useState(false)
  const [open, setOpen] = useState(true)
  const hostRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const canPretty = language === 'json' || language === 'xml'
  const text = message.text === null ? hexDump(message.bytes!) : pretty ? (prettyPrinted(message.text, language) ?? message.text) : message.text

  useEffect(() => {
    const editor = monaco.editor.create(hostRef.current!, {
      readOnly: true,
      domReadOnly: true,
      automaticLayout: true,
      fontFamily: editorFontFamily,
      fontSize: 13,
      lineHeight: 21,
      padding: { top: 10 },
      scrollBeyondLastLine: false,
      minimap: { enabled: false },
      stickyScroll: { enabled: false },
      model: null
    })
    editorRef.current = editor
    return () => {
      editor.getModel()?.dispose()
      editor.dispose()
    }
  }, [])

  useEffect(() => {
    const editor = editorRef.current!
    const old = editor.getModel()
    editor.setModel(monaco.editor.createModel(text, message.text === null ? 'plaintext' : language))
    old?.dispose()
    editor.updateOptions({ wordWrap: wrap && message.text !== null ? 'on' : 'off' })
  }, [text, wrap])

  return (
    <div className="proto-message">
      <div className="log-toolbar">
        <span className="proto-messages__summary">
          {message.text === null ? 'Binary payload, shown as hex' : `${language.toUpperCase()} payload`} · {formatSize(message.size)} · Peeked at {shortTime(content.peekedAt)}
        </span>
        <div className="log-toolbar__toggles">
          <SaveCopyButton tooltip="Save the payload's exact bytes, and its properties beside it if you ask" onSaveCopy={() => {}} />
          <Toggle pressed={pretty} disabled={!canPretty} tooltip="Show the payload pretty-printed; the bytes themselves are unchanged" onToggle={() => setPretty((p) => !p)}>
            Pretty-print
          </Toggle>
          <Toggle pressed={wrap} disabled={message.text === null} tooltip="Wrap long lines" onToggle={() => setWrap((w) => !w)}>
            Wrap
          </Toggle>
          <button type="button" className="log-toolbar__toggle" title="Peek this Message again">
            Refresh
          </button>
        </div>
      </div>
      <details className="proto-message__properties" open={open} onToggle={(event) => setOpen((event.target as HTMLDetailsElement).open)}>
        <summary>Properties</summary>
        <dl className="proto-message__grid">
          {message.properties.map(([name, value]) => (
            <div key={name} className="proto-message__pair">
              <dt>{name}</dt>
              <dd title={value}>{value}</dd>
            </div>
          ))}
        </dl>
        {message.userProperties.length > 0 && (
          <>
            <h3 className="proto-message__heading">User properties</h3>
            <dl className="proto-message__grid">
              {message.userProperties.map(([name, value]) => (
                <div key={name} className="proto-message__pair">
                  <dt>{name}</dt>
                  <dd title={value}>{value}</dd>
                </div>
              ))}
            </dl>
          </>
        )}
      </details>
      <div className="proto-message__payload">
        <div ref={hostRef} className="viewer__editor" />
      </div>
    </div>
  )
}
