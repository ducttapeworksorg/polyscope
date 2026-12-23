import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react'
import type { MessageSummary, PeekedQueue } from '@shared/core-api'
import { t } from '../i18n'
import { formatCount, formatDateTime, formatSize } from '../i18n/format'
import { shortId } from '../message-properties'

interface Props {
  queue: PeekedQueue
  /** Whether its Source is Connected, so Messages' details can be read. */
  connected: boolean
  /** Reads the details of Messages listed without them, by ID; they come in a new `queue`. Gives whether it could. */
  onDetailsNeeded(messageIds: string[]): Promise<boolean>
  /** Opens a Message in a tab of its own, as the preview tab unless `pinned`. */
  onOpen(messageId: string, options: { pinned: boolean }): void
  /** Where the list was left when last shown, to come back to. */
  place?: MessageListPlace
  onPlace(place: MessageListPlace): void
}

/** Where a Message list was left: how far it was scrolled, and the row last selected, in the Queue as Peeked at `peekedAt`. */
export interface MessageListPlace {
  peekedAt: number
  top: number
  selected: number | null
}

/** The height of a row, and of the header, in pixels. */
const rowHeight = 26

/** Rows drawn above and below those in view, so scrolling a little shows no gap. */
const overscan = 10

/** How long the rows in view stay put before their details are read, so scrolling past thousands doesn't read them all. */
const settleTime = 100

/** How soon, in milliseconds, and how near, in pixels, a second click has to follow a first to make a double-click. */
const doubleClick = { time: 500, distance: 5 }

/**
 * A Peeked Queue's Messages, in delivery order: each one's ID, and what its broker tells of it, with its size and a
 * preview of its payload, read as it comes into view if they weren't listed with it. Only the rows in view are drawn. Clicking a row opens its
 * Message, and so do Space and Enter, from the row the arrow keys are at.
 */
export function MessageList({ queue, connected, onDetailsNeeded, onOpen, place, onPlace }: Props) {
  const { messages, peekedAt } = queue
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ top: 0, height: 0 })
  const left = place?.peekedAt === peekedAt ? place : undefined
  const [selection, setSelection] = useState({ peekedAt, index: left?.selected ?? null })
  // By place in the list, so none once it's Peeked again.
  const selected = selection.peekedAt === peekedAt ? selection.index : null
  const listId = useId()
  const rowId = (index: number) => `${listId}-${index}`
  // The Messages whose details have been asked for since the Queue was Peeked, whether or not they've come; not those that failed.
  const asked = useRef({ peekedAt, ids: new Set<string>() })

  const measure = () => {
    const scroller = scrollerRef.current
    if (scroller) setView({ top: scroller.scrollTop, height: scroller.clientHeight })
  }
  const keepPlace = (index = selected) => onPlace({ peekedAt, top: scrollerRef.current?.scrollTop ?? 0, selected: index })
  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    measure()
    return () => observer.disconnect()
  }, [messages.length === 0])

  // Peeked again, it's read from the first Message; shown again, from where it was left.
  useLayoutEffect(() => {
    if (scrollerRef.current) scrollerRef.current.scrollTop = left?.top ?? 0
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

  const select = (index: number) => {
    setSelection({ peekedAt, index })
    keepPlace(index)
  }

  /**
   * Previews the Message clicked, and pins it if a second click follows, wherever that lands: by then the Message may have
   * opened in the list's place, so the list wouldn't be told of a double-click.
   */
  const onRowClick = (first: MouseEvent, index: number) => {
    const { id } = messages[index]!
    select(index)
    onOpen(id, { pinned: false })
    const onNext = (next: globalThis.MouseEvent) => {
      const near = Math.hypot(next.clientX - first.clientX, next.clientY - first.clientY) <= doubleClick.distance
      if (next.button === 0 && near && next.timeStamp - first.timeStamp <= doubleClick.time) onOpen(id, { pinned: true })
    }
    window.addEventListener('mousedown', onNext, { capture: true, once: true })
  }

  /** Up, Down, Page Up, Page Down, Home and End move the selection, scrolling it into view; Space previews its Message, and Enter opens it in a tab of its own. */
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const scroller = scrollerRef.current!
    // The header stays on top of the rows.
    const room = scroller.clientHeight - rowHeight
    const page = Math.max(1, Math.floor(room / rowHeight))
    // With none selected, they start from the first row in view.
    const step = (by: number) => (selected === null ? Math.ceil(scroller.scrollTop / rowHeight) : selected + by)
    const moves: Record<string, number | undefined> = { ArrowDown: step(1), ArrowUp: step(-1), PageDown: step(page), PageUp: step(-page), Home: 0, End: messages.length - 1 }
    const to = moves[event.key]
    const opens = event.key === 'Enter' || event.key === ' '
    if (to === undefined && !opens) return
    event.preventDefault()
    if (to === undefined) {
      if (selected !== null) onOpen(messages[selected]!.id, { pinned: event.key === 'Enter' })
      return
    }
    const index = Math.min(messages.length - 1, Math.max(0, to))
    const top = index * rowHeight
    if (top < scroller.scrollTop) scroller.scrollTop = top
    else if (top + rowHeight > scroller.scrollTop + room) scroller.scrollTop = top + rowHeight - room
    measure()
    select(index)
  }

  const has = { format: messages.some(({ format }) => format), correlationId: messages.some(({ correlationId }) => correlationId), time: queue.offersTime }
  const columns = ['5ch', '18ch', has.format && '10ch', has.correlationId && '18ch', has.time && '24ch', '8ch', 'minmax(24ch, 1fr)'].filter(Boolean).join(' ')
  const from = Math.max(0, firstInView - overscan)
  const shown = messages.slice(from, endInView + overscan)

  return (
    <div
      ref={scrollerRef}
      className="message-list"
      role="grid"
      aria-label={t('messageList.label', { name: queue.name })}
      aria-rowcount={messages.length + 1}
      aria-activedescendant={selected !== null && selected >= from && selected < from + shown.length ? rowId(selected) : undefined}
      tabIndex={0}
      onScroll={() => {
        measure()
        keepPlace()
      }}
      onKeyDown={onKeyDown}
      style={{ '--columns': columns, '--row-height': `${rowHeight}px` } as CSSProperties}
    >
      <div role="presentation" className="message-list__table">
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
            <div
              key={from + i}
              id={rowId(from + i)}
              role="row"
              aria-rowindex={from + i + 2}
              aria-selected={from + i === selected}
              className={`message-list__row ${from + i === selected ? 'is-selected' : ''}`}
              onClick={(event) => onRowClick(event, from + i)}
            >
              <span role="gridcell" className="message-list__number">
                {formatCount(from + i + 1)}
              </span>
              <span role="gridcell" className="message-list__id" title={message.id}>
                {shortId(message.id)}
              </span>
              {has.format && <span role="gridcell">{message.format}</span>}
              {has.correlationId && (
                <span role="gridcell" title={message.correlationId}>
                  {message.correlationId && shortId(message.correlationId)}
                </span>
              )}
              {has.time && <span role="gridcell">{message.time !== undefined && formatDateTime(message.time)}</span>}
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
      <span role="gridcell" className="message-list__number">
        {details?.state === 'read' && formatSize(details.size)}
      </span>
      {note ? (
        <span role="gridcell" className="message-list__note" title={note.title}>
          {note.text}
        </span>
      ) : (
        <span role="gridcell">{details?.state === 'read' && details.preview}</span>
      )}
    </>
  )
}
