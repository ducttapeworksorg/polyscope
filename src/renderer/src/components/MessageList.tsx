import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import type { MessageSummary, PeekedQueue } from '@shared/core-api'
import { t } from '../i18n'
import { formatCount, formatDateTime, formatSize } from '../i18n/format'

interface Props {
  queue: PeekedQueue
  /** Whether its Source is Connected, so Messages' details can be read. */
  connected: boolean
  /** Reads the details of Messages listed without them, by ID; they come in a new `queue`. Gives whether it could. */
  onDetailsNeeded(messageIds: string[]): Promise<boolean>
}

/** The height of a row, and of the header, in pixels. */
const rowHeight = 26

/** Rows drawn above and below those in view, so scrolling a little shows no gap. */
const overscan = 10

/** How long the rows in view stay put before their details are read, so scrolling past thousands doesn't read them all. */
const settleTime = 100

/** The end of a long ID, whose start may be the same for every Message: a queue manager's always is. */
const shortId = (id: string) => (id.length > 20 ? `…${id.slice(-16)}` : id)

/**
 * A Peeked Queue's Messages, in delivery order: each one's ID, and what its broker tells of it, with its size and a
 * preview of its payload, read as it comes into view if they weren't listed with it. Only the rows in view are drawn.
 */
export function MessageList({ queue, connected, onDetailsNeeded }: Props) {
  const { messages, peekedAt } = queue
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ top: 0, height: 0 })
  // The Messages whose details have been asked for since the Queue was Peeked, whether or not they've come; not those that failed.
  const asked = useRef({ peekedAt, ids: new Set<string>() })

  const measure = () => {
    const scroller = scrollerRef.current
    if (scroller) setView({ top: scroller.scrollTop, height: scroller.clientHeight })
  }
  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    measure()
    return () => observer.disconnect()
  }, [messages.length === 0])

  // Peeked again, it's read from the first Message.
  useLayoutEffect(() => {
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0
    measure()
  }, [peekedAt])

  const firstInView = Math.floor(view.top / rowHeight)
  const endInView = Math.min(messages.length, Math.ceil((view.top + view.height) / rowHeight))

  useEffect(() => {
    if (!connected) return
    if (asked.current.peekedAt !== peekedAt) asked.current = { peekedAt, ids: new Set() }
    const { ids } = asked.current
    const needed = () => [...new Set(messages.slice(firstInView, endInView).flatMap(({ id, details }) => (details || ids.has(id) ? [] : [id])))]
    if (!needed().length) return
    const timer = setTimeout(() => {
      const wanted = needed()
      for (const id of wanted) ids.add(id)
      // Failed, say as the connection dropped, they're asked for again once it's back, or they're scrolled to.
      void onDetailsNeeded(wanted).then((read) => {
        if (!read) for (const id of wanted) ids.delete(id)
      })
    }, settleTime)
    return () => clearTimeout(timer)
  }, [connected, peekedAt, messages, firstInView, endInView])

  if (!messages.length) {
    return (
      <div className="viewer__empty viewer__binary" role="status">
        <p>{t('messageList.empty')}</p>
      </div>
    )
  }

  const has = { format: messages.some(({ format }) => format), correlationId: messages.some(({ correlationId }) => correlationId), time: queue.offersTime }
  const columns = ['5ch', '18ch', has.format && '10ch', has.correlationId && '18ch', has.time && '24ch', '8ch', 'minmax(24ch, 1fr)'].filter(Boolean).join(' ')
  const from = Math.max(0, firstInView - overscan)
  const shown = messages.slice(from, endInView + overscan)

  return (
    <div ref={scrollerRef} className="message-list" tabIndex={0} onScroll={measure} style={{ '--columns': columns, '--row-height': `${rowHeight}px` } as CSSProperties}>
      <div role="table" aria-label={t('messageList.label', { name: queue.name })} aria-rowcount={messages.length + 1}>
        <div role="row" aria-rowindex={1} className="message-list__row message-list__row--head">
          <span role="columnheader" className="message-list__number" aria-label={t('messageList.column.number')}>
            #
          </span>
          <span role="columnheader">{t('messageList.column.id')}</span>
          {has.format && <span role="columnheader">{t('messageList.column.format')}</span>}
          {has.correlationId && <span role="columnheader">{t('messageList.column.correlationId')}</span>}
          {has.time && <span role="columnheader">{t('messageList.column.time')}</span>}
          <span role="columnheader" className="message-list__number">
            {t('messageList.column.size')}
          </span>
          <span role="columnheader">{t('messageList.column.payload')}</span>
        </div>
        <div role="rowgroup" className="message-list__rows" style={{ height: messages.length * rowHeight, paddingTop: from * rowHeight }}>
          {shown.map((message, i) => (
            // By place: an ID needn't be unique.
            <div key={from + i} role="row" aria-rowindex={from + i + 2} className="message-list__row">
              <span role="cell" className="message-list__number">
                {formatCount(from + i + 1)}
              </span>
              <span role="cell" className="message-list__id" title={message.id}>
                {shortId(message.id)}
              </span>
              {has.format && <span role="cell">{message.format}</span>}
              {has.correlationId && (
                <span role="cell" title={message.correlationId}>
                  {message.correlationId && shortId(message.correlationId)}
                </span>
              )}
              {has.time && <span role="cell">{message.time !== undefined && formatDateTime(message.time)}</span>}
              <DetailCells details={message.details} />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/** A Message's size and payload preview, or why there's none; blank until they've been read. */
function DetailCells({ details }: Pick<MessageSummary, 'details'>) {
  const note =
    details?.state === 'unreadable' ? { text: t('messageList.unreadable'), title: details.message }
    : details?.state === 'gone' ? { text: t('messageList.gone'), title: t('messageList.gone.tooltip') }
    : details?.preview === '' ? { text: t('messageList.noPayload') }
    : undefined
  return (
    <>
      <span role="cell" className="message-list__number">
        {details?.state === 'read' && formatSize(details.size)}
      </span>
      {note ? (
        <span role="cell" className="message-list__note" title={note.title}>
          {note.text}
        </span>
      ) : (
        <span role="cell">{details?.state === 'read' && details.preview}</span>
      )}
    </>
  )
}
