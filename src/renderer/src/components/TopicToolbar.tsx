import { t } from '../i18n'
import { formatCount, formatDateTime } from '../i18n/format'
import type { FollowState, TopicList } from '../workspace'
import { Toggle } from './LogToolbar'

interface Props {
  list: TopicList
  /** Its Follow, while it goes on. */
  follow?: FollowState | undefined
  onToggleFollow(): void
  onTogglePause(): void
}

/** The controls at the top of a Topic Subscription's list: since when it has been Followed, as a topic keeps no history, and Follow, with pause and resume, as a log's. */
export function TopicToolbar({ list, follow, onToggleFollow, onTogglePause }: Props) {
  return (
    <div className="log-toolbar">
      <span className="log-toolbar__label" title={t('topicList.since.tooltip', { count: formatCount(list.lastNMessages) })}>
        {t('topicList.since', { time: formatDateTime(list.startedAt) })}
      </span>
      <div className="log-toolbar__toggles">
        <Toggle pressed={Boolean(follow)} tooltip={t('topicList.follow.tooltip')} onToggle={onToggleFollow}>
          {t('logView.follow')}
        </Toggle>
        <Toggle pressed={follow?.paused ?? false} disabled={!follow} tooltip={t('topicList.pause.tooltip')} onToggle={onTogglePause}>
          {t(follow?.paused ? 'logView.resume' : 'logView.pause')}
        </Toggle>
      </div>
    </div>
  )
}
