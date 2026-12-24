import { useState } from 'react'
import { firstNMessagesChoices, type PeekedQueue } from '@shared/core-api'
import { t } from '../i18n'
import { formatCount, formatDateTime } from '../i18n/format'
import { CountControl } from './CountControl'

interface Props {
  queue: PeekedQueue
  onChangeFirstNMessages(value: number): void
  /** Peeks the Messages after those shown. */
  onLoadMore(): Promise<void>
  /** Peeks the Queue again. */
  onRefresh(): Promise<void>
}

/**
 * The controls at the top of a Queue's Message list: its "First N Messages", when it was Peeked, as it's a snapshot, how
 * many of the Messages waiting it shows, loading the Messages after those shown, and Peeking it again.
 */
export function MessageToolbar({ queue, onChangeFirstNMessages, onLoadMore, onRefresh }: Props) {
  const [busy, setBusy] = useState(false)
  const { depth, messages } = queue
  const shown = formatCount(messages.length)
  const run = (action: () => Promise<void>) => {
    setBusy(true)
    void action().finally(() => setBusy(false))
  }
  return (
    <div className="log-toolbar">
      <CountControl
        label={t('messageList.firstN')}
        typedLabel={t('messageList.typed')}
        inputClassName="log-toolbar__input--messages"
        choices={firstNMessagesChoices}
        value={queue.firstNMessages}
        onChange={onChangeFirstNMessages}
      />
      <span className="log-toolbar__label" title={t('messageList.peekedAt.tooltip')}>
        {t('messageList.peekedAt', { time: formatDateTime(queue.peekedAt) })}
      </span>
      <span className="log-toolbar__label" title={depth === undefined ? undefined : t('messageList.shownOf.tooltip')}>
        {/* More may be shown than were waiting then, once those put since are loaded too. */}
        {depth === undefined || depth < messages.length ? t('messageList.shown', { shown }) : t('messageList.shownOf', { shown, depth: formatCount(depth) })}
      </span>
      <div className="log-toolbar__toggles">
        <button type="button" className="log-toolbar__toggle" disabled={busy || queue.cursor === undefined} title={t('messageList.loadMore.tooltip')} onClick={() => run(onLoadMore)}>
          {t('messageList.loadMore')}
        </button>
        <button type="button" className="log-toolbar__toggle" disabled={busy} title={t('messageList.refresh.tooltip')} onClick={() => run(onRefresh)}>
          {t('messageList.refresh')}
        </button>
      </div>
    </div>
  )
}
