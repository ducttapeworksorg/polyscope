import { t } from '../i18n'
import { formatCount, formatDateTime } from '../i18n/format'
import type { TopicList } from '../workspace'
import { MessageGrid, type MessageListPlace } from './MessageGrid'
import { DetailCells, IdCell } from './MessageList'

interface Props {
  list: TopicList
  /** Whether it's being Followed now. */
  following: boolean
  /** Opens a caught Message in a tab of its own. */
  onOpen(messageId: string): void
  /** Where the list was left when last shown, to come back to. */
  place?: MessageListPlace | undefined
  onPlace(place: MessageListPlace): void
}

/**
 * The Messages a Followed Topic Subscription caught, newest last: each one's topic and when it was caught, with its size
 * and a preview of its payload, and a mark where each Follow stopped. It stays at its end while it's there.
 */
export function TopicListView({ list, following, onOpen, place, onPlace }: Props) {
  const { rows } = list
  if (!rows.length) {
    return (
      <div className="viewer__empty viewer__binary" role="status">
        <p>{t(following ? 'topicList.waiting' : 'topicList.empty')}</p>
        <p>{t('topicList.noHistory')}</p>
      </div>
    )
  }

  const messages = rows.flatMap((row) => (row.kind === 'message' ? [row.message] : []))
  const has = {
    applicationMessageId: messages.some(({ applicationMessageId }) => applicationMessageId),
    correlationId: messages.some(({ correlationId }) => correlationId)
  }
  return (
    <MessageGrid
      label={t('topicList.label', { name: list.name })}
      count={rows.length}
      columns={['7ch', '24ch', 'minmax(20ch, 40ch)', has.applicationMessageId && '18ch', has.correlationId && '18ch', '8ch', 'minmax(24ch, 1fr)'].filter(Boolean).join(' ')}
      readAt={list.startedAt}
      live={{ dropped: list.droppedRows }}
      opensAnew
      isNote={(index) => rows[index]?.kind === 'mark'}
      onOpen={(index) => {
        const row = rows[index]!
        if (row.kind === 'message') onOpen(row.message.id)
      }}
      place={place}
      onPlace={onPlace}
      head={
        <>
          <span role="columnheader" className="message-list__number" aria-label={t('topicList.column.number')}>
            #
          </span>
          <span role="columnheader">{t('topicList.column.caught')}</span>
          <span role="columnheader">{t('topicList.column.topic')}</span>
          {has.applicationMessageId && <span role="columnheader">{t('message.applicationMessageId')}</span>}
          {has.correlationId && <span role="columnheader">{t('messageList.column.correlationId')}</span>}
          <span role="columnheader" className="message-list__number">
            {t('messageList.column.size')}
          </span>
          <span role="columnheader">{t('messageList.column.payload')}</span>
        </>
      }
      row={(index) => {
        const row = rows[index]!
        if (row.kind === 'mark') return <span role="gridcell">{t(`topicList.mark.${row.reason}`, { time: formatDateTime(row.at) })}</span>
        const { number, message } = row
        return (
          <>
            <span role="gridcell" className="message-list__number">
              {formatCount(number)}
            </span>
            <span role="gridcell">{formatDateTime(message.caughtAt)}</span>
            <span role="gridcell" className="message-list__id" title={message.topic}>
              {message.topic}
            </span>
            {has.applicationMessageId && <IdCell id={message.applicationMessageId} />}
            {has.correlationId && <IdCell id={message.correlationId} />}
            <DetailCells details={message.details} />
          </>
        )
      }}
    />
  )
}
