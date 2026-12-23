import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'

/** The height of a row, and of the header, in pixels. */
const rowHeight = 26

/** Rows drawn above and below those in view, so scrolling a little shows no gap. */
const overscan = 10

/** How soon, in milliseconds, and how near, in pixels, a second click has to follow a first to make a double-click. */
const doubleClick = { time: 500, distance: 5 }

/** Where a Message list was left: how far it was scrolled, and the row last selected, in the list as it was read at `readAt`. */
export interface MessageListPlace {
  readAt: number
  top: number
  /** Counted from the first row the list ever had. */
  selected: number | null
  /** How many rows had been dropped from the list's start. */
  dropped: number
  /** Whether it was at its end, where a live list stays as more comes. */
  atEnd: boolean
}

interface Props {
  label: string
  /** How many rows there are. */
  count: number
  /** The widths of its columns, as CSS gives a grid's. */
  columns: string
  /** The header's cells. */
  head: ReactNode
  /** A row's cells. */
  row(index: number): ReactNode
  /** Whether a row is only a note, with nothing to open. */
  isNote?(index: number): boolean
  /** When what it lists was read; read again, it starts afresh from the first row. */
  readAt: number
  /** Set for one that rows are added to as they come: it stays at its end if it's there, and in place if rows are dropped from its start, as many as `dropped` in all. */
  live?: { dropped: number }
  /** Opens a row's Message; a second click soon after the first asks again, `pinned`, unless each opening is its own. */
  onOpen(index: number, options: { pinned: boolean }): void
  /** Whether every opening makes a tab of its own, so that a double-click may ask only once. */
  opensAnew?: boolean
  /** Told of the rows in view, from the first to before `end`. */
  onView?(first: number, end: number): void
  /** Where it was left when last shown, to come back to. */
  place?: MessageListPlace | undefined
  onPlace(place: MessageListPlace): void
}

/** A list of Messages as rows, only those in view drawn. Clicking a row opens its Message, and so do Space and Enter, from the row the arrow keys are at. */
export function MessageGrid({ label, count, columns, head, row, isNote = () => false, readAt, live, onOpen, opensAnew = false, onView, place, onPlace }: Props) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ top: 0, height: 0 })
  const dropped = live?.dropped ?? 0
  const left = place?.readAt === readAt ? place : undefined
  const [selection, setSelection] = useState({ readAt, row: left?.selected ?? null })
  // By place in the list, so none once it's read again, or the row is dropped.
  const selected = selection.readAt === readAt && selection.row !== null && selection.row >= dropped ? selection.row - dropped : null
  const listId = useId()
  // By how many rows came before it, so that a row keeps its id as those are dropped.
  const rowId = (index: number) => `${listId}-${dropped + index}`
  const atEnd = useRef(live !== undefined && (left?.atEnd ?? true))
  const droppedBefore = useRef(left?.dropped ?? dropped)

  const measure = () => {
    const scroller = scrollerRef.current
    if (scroller) setView({ top: scroller.scrollTop, height: scroller.clientHeight })
  }
  const keepPlace = (index = selected) =>
    onPlace({ readAt, top: scrollerRef.current?.scrollTop ?? 0, selected: index === null ? null : index + dropped, dropped, atEnd: atEnd.current })
  useLayoutEffect(() => {
    const scroller = scrollerRef.current!
    const observer = new ResizeObserver(() => {
      if (atEnd.current) scroller.scrollTop = scroller.scrollHeight
      measure()
    })
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [])

  // Read again, it's shown from the first row; shown again, from where it was left.
  useLayoutEffect(() => {
    scrollerRef.current!.scrollTop = left?.top ?? 0
    measure()
  }, [readAt])

  // More has come, or the oldest have gone: it stays at its end, or with the same rows in view.
  useLayoutEffect(() => {
    if (!live) return
    const scroller = scrollerRef.current!
    const gone = dropped - droppedBefore.current
    droppedBefore.current = dropped
    if (atEnd.current) scroller.scrollTop = scroller.scrollHeight
    else if (gone) scroller.scrollTop -= gone * rowHeight
    measure()
  }, [count, dropped])

  const firstInView = Math.floor(view.top / rowHeight)
  const endInView = Math.min(count, Math.ceil((view.top + view.height) / rowHeight))
  useLayoutEffect(() => onView?.(firstInView, endInView), [firstInView, endInView])

  const select = (index: number) => {
    setSelection({ readAt, row: index + dropped })
    keepPlace(index)
  }

  /**
   * Previews the Message clicked, and pins it if a second click follows, wherever that lands: by then the Message may have
   * opened in the list's place, so the list wouldn't be told of a double-click.
   */
  const onRowClick = (first: MouseEvent, index: number) => {
    select(index)
    if (isNote(index)) return
    if (opensAnew) {
      if (first.detail <= 1) onOpen(index, { pinned: true })
      return
    }
    onOpen(index, { pinned: false })
    const onNext = (next: globalThis.MouseEvent) => {
      const near = Math.hypot(next.clientX - first.clientX, next.clientY - first.clientY) <= doubleClick.distance
      if (next.button === 0 && near && next.timeStamp - first.timeStamp <= doubleClick.time) onOpen(index, { pinned: true })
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
    const moves: Record<string, number | undefined> = { ArrowDown: step(1), ArrowUp: step(-1), PageDown: step(page), PageUp: step(-page), Home: 0, End: count - 1 }
    const to = moves[event.key]
    const opens = event.key === 'Enter' || event.key === ' '
    if (to === undefined && !opens) return
    event.preventDefault()
    if (to === undefined) {
      if (selected !== null && !isNote(selected) && !(opensAnew && event.repeat)) onOpen(selected, { pinned: event.key === 'Enter' })
      return
    }
    const index = Math.min(count - 1, Math.max(0, to))
    const top = index * rowHeight
    if (top < scroller.scrollTop) scroller.scrollTop = top
    else if (top + rowHeight > scroller.scrollTop + room) scroller.scrollTop = top + rowHeight - room
    measure()
    select(index)
  }

  const from = Math.max(0, firstInView - overscan)
  const drawn = Array.from({ length: Math.max(0, Math.min(count, endInView + overscan) - from) }, (_, i) => from + i)

  return (
    <div
      ref={scrollerRef}
      className="message-list"
      role="grid"
      aria-label={label}
      aria-rowcount={count + 1}
      aria-activedescendant={selected !== null && drawn.includes(selected) ? rowId(selected) : undefined}
      tabIndex={0}
      onScroll={(event) => {
        const { scrollTop, clientHeight, scrollHeight } = event.currentTarget
        atEnd.current = live !== undefined && scrollTop + clientHeight >= scrollHeight - rowHeight / 2
        measure()
        keepPlace()
      }}
      onKeyDown={onKeyDown}
      style={{ '--columns': columns, '--row-height': `${rowHeight}px` } as CSSProperties}
    >
      <div role="presentation" className="message-list__table">
        <div role="row" aria-rowindex={1} className="message-list__row message-list__row--head">
          {head}
        </div>
        <div role="rowgroup" className="message-list__rows" style={{ height: count * rowHeight, paddingTop: from * rowHeight }}>
          {drawn.map((index) => (
            // By place: an ID needn't be unique.
            <div
              key={dropped + index}
              id={rowId(index)}
              role="row"
              aria-rowindex={index + 2}
              aria-selected={index === selected}
              className={`message-list__row ${index === selected ? 'is-selected' : ''} ${isNote(index) ? 'message-list__row--mark' : ''}`}
              onClick={(event) => onRowClick(event, index)}
            >
              {row(index)}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
