import { useState, type ReactNode } from 'react'
import type { MessageProperties, OpenedMessage } from '@shared/core-api'
import { t } from '../i18n'
import { formatCount, formatDateTime } from '../i18n/format'
import { editorTextOf, offersPretty, type OpenTab } from '../workspace'
import { SaveCopyButton } from './FileToolbar'
import { Toggle } from './LogToolbar'

interface ToolbarProps {
  tab: OpenTab
  message: OpenedMessage
  onToggleWrap(): void
  onTogglePretty(): void
  /** Saves a copy of its payload, and of its properties beside it if asked, asking where; without it, the toolbar offers neither. */
  onSaveCopy?(withProperties: boolean): void
  /** Peeks the Message again. */
  onRefresh(): Promise<void>
}

/** The controls at the top of a Message's tab: when it was Peeked, as it's a snapshot, saving a copy, pretty-printing, wrapping, and Peeking it again. */
export function OpenedMessageToolbar({ tab, message, onToggleWrap, onTogglePretty, onSaveCopy, onRefresh }: ToolbarProps) {
  const [busy, setBusy] = useState(false)
  const text = editorTextOf(message) !== undefined
  const pretty = offersPretty(message)
  const unreadable = message.payload.state === 'unreadable'
  return (
    <div className="log-toolbar">
      <span className="log-toolbar__label" title={t('message.peekedAt.tooltip')}>
        {t('message.peekedAt', { time: formatDateTime(message.peekedAt) })}
      </span>
      <div className="log-toolbar__toggles">
        {onSaveCopy && (
          <>
            <SaveCopyButton tooltip={t('saveCopy.message.tooltip')} disabled={unreadable} onSaveCopy={() => onSaveCopy(false)} />
            <SaveCopyButton label={t('saveCopy.withProperties')} tooltip={t('saveCopy.withProperties.tooltip')} disabled={unreadable} onSaveCopy={() => onSaveCopy(true)} />
          </>
        )}
        <Toggle pressed={pretty && (tab.openAs?.pretty ?? false)} disabled={!pretty} tooltip={t('message.pretty.tooltip')} onToggle={onTogglePretty}>
          {t('message.pretty')}
        </Toggle>
        <Toggle pressed={text && (tab.wrap ?? false)} disabled={!text} tooltip={t('logView.wrap.tooltip')} onToggle={onToggleWrap}>
          {t('logView.wrap')}
        </Toggle>
        <button
          type="button"
          className="log-toolbar__toggle"
          disabled={busy}
          title={t('message.refresh.tooltip')}
          onClick={() => {
            setBusy(true)
            void onRefresh().finally(() => setBusy(false))
          }}
        >
          {t('messageList.refresh')}
        </button>
      </div>
    </div>
  )
}

/** What a Message says beside its payload, above it: what its broker told, and its user properties under their own heading. */
export function MessagePropertiesPanel({ properties }: { properties: MessageProperties }) {
  const { id, correlationId, replyTo, priority, expiresAt, persistent, redeliveryCount, time, format, userProperties = [] } = properties
  return (
    <details className="message-properties" role="group" aria-label={t('message.properties')} open>
      <summary>{t('message.properties')}</summary>
      <div className="message-properties__body">
        <dl className="message-properties__grid">
          <Property name={t('message.id')}>{id}</Property>
          <Property name={t('message.correlationId')}>{correlationId}</Property>
          <Property name={t('message.replyTo')}>{replyTo}</Property>
          <Property name={t('message.time')}>{time !== undefined && formatDateTime(time)}</Property>
          <Property name={t('message.priority')}>{priority !== undefined && formatCount(priority)}</Property>
          <Property name={t('message.expiresAt')}>{expiresAt === 'never' ? t('message.expiresAt.never') : expiresAt !== undefined && formatDateTime(expiresAt)}</Property>
          <Property name={t('message.redeliveryCount')} tooltip={t('message.redeliveryCount.tooltip')}>
            {redeliveryCount !== undefined && formatCount(redeliveryCount)}
          </Property>
          <Property name={t('message.persistent')}>{persistent !== undefined && t(persistent ? 'message.persistent.yes' : 'message.persistent.no')}</Property>
          <Property name={t('message.format')}>{format}</Property>
        </dl>
        {userProperties.length > 0 && (
          <>
            <h3 className="message-properties__heading">{t('message.userProperties')}</h3>
            <dl className="message-properties__grid">
              {userProperties.map(({ name, value, type }, i) => (
                // By place: a name needn't be unique.
                <Property key={i} name={name} {...(type && { tooltip: type })}>
                  {value}
                </Property>
              ))}
            </dl>
          </>
        )}
      </div>
    </details>
  )
}

/** One property; nothing for one the broker doesn't tell. */
function Property({ name, tooltip, children }: { name: string; tooltip?: string; children: ReactNode }) {
  if (children === undefined || children === false) return null
  return (
    <div className="message-properties__pair">
      <dt title={tooltip}>{name}</dt>
      <dd>{children}</dd>
    </div>
  )
}
