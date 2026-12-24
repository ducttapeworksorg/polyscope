import { useEffect, useRef, useState } from 'react'
import type { MessageSummary, PeekedQueue } from '@shared/core-api'
import { t } from '../i18n'
import { formatCount, formatDateTime, formatSize } from '../i18n/format'
import { shortId } from '../message-properties'
import { MessageGrid, type MessageListPlace } from './MessageGrid'

interface Props {
  queue: PeekedQueue
  /** Whether its Source is Connected, so Messages' details can be read. */
  connected: boolean
  /** Reads the details of Messages listed without them, by ID; they come in a new `queue`. Gives whether it could. */
  onDetailsNeeded(messageIds: string[]): Promise<boolean>
  /** Opens a Message in a tab of its own, as the preview tab unless `pinned`. */
  onOpen(messageId: string, options: { pinned: boolean }): void
  /** Where the list was left when last shown, to come back to. */
  place?: MessageListPlace | undefined
  onPlace(place: MessageListPlace): void
}

/** How long the rows in view stay put before their details are read, so scrolling past thousands doesn't read them all. */
const settleTime = 100

/**
 * A Peeked Queue's Messages, in delivery order: each one's ID, and what its broker tells of it, with its size and a
 * preview of its payload, read as it comes into view if they weren't listed with it.
 */
export function MessageList({ queue, connected, onDetailsNeeded, onOpen, place, onPlace }: Props) {
  const { messages, peekedAt } = queue
  const [inView, setInView] = useState({ first: 0, end: 0 })
  // The Messages whose details have been asked for since the Queue was Peeked, whether or not they've come; not those that failed.
  const asked = useRef({ peekedAt, ids: new Set<string>() })

  useEffect(() => {
    if (!connected) return
    if (asked.current.peekedAt !== peekedAt) asked.current = { peekedAt, ids: new Set() }
    const { ids } = asked.current
    const needed = () => [...new Set(messages.slice(inView.first, inView.end).flatMap(({ id, details }) => (details || ids.has(id) ? [] : [id])))]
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
  }, [connected, peekedAt, messages, inView])

  if (!messages.length) {
    return (
      <div className="viewer__empty viewer__binary" role="status">
        <p>{t(queue.depth ? 'messageList.nonePeekable' : 'messageList.empty')}</p>
      </div>
    )
  }

  const has = { format: messages.some(({ format }) => format), correlationId: messages.some(({ correlationId }) => correlationId), time: queue.offersTime }
  return (
    <MessageGrid
      label={t('messageList.label', { name: queue.name })}
      count={messages.length}
      columns={['5ch', '18ch', has.format && '10ch', has.correlationId && '18ch', has.time && '24ch', '8ch', 'minmax(24ch, 1fr)'].filter(Boolean).join(' ')}
      readAt={peekedAt}
      onOpen={(index, options) => onOpen(messages[index]!.id, options)}
      onView={(first, end) => setInView({ first, end })}
      place={place}
      onPlace={onPlace}
      head={
        <>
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
        </>
      }
      row={(index) => {
        const message = messages[index]!
        return (
          <>
            <span role="gridcell" className="message-list__number">
              {formatCount(index + 1)}
            </span>
            <span role="gridcell" className="message-list__id" title={message.id}>
              {shortId(message.id)}
            </span>
            {has.format && <span role="gridcell">{message.format}</span>}
            {has.correlationId && <IdCell id={message.correlationId} />}
            {has.time && <span role="gridcell">{message.time !== undefined && formatDateTime(message.time)}</span>}
            <DetailCells details={message.details} />
          </>
        )
      }}
    />
  )
}

/** An ID its application gave, cut short; blank without one. */
export const IdCell = ({ id }: { id: string | undefined }) => (
  <span role="gridcell" title={id}>
    {id && shortId(id)}
  </span>
)

/** A Message's size and payload preview, or why there's none; blank until they've been read. */
export function DetailCells({ details }: Pick<MessageSummary, 'details'>) {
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
