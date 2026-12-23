import type { MessageProperties, UnreadablePayload } from '@shared/core-api'
import { t } from './i18n'
import { formatCount, formatDateTime } from './i18n/format'

/** The end of a long Message ID, whose start may be the same for every Message: a queue manager's always is. */
export const shortId = (id: string) => (id.length > 20 ? `…${id.slice(-16)}` : id)

/** One of a Message's properties, as it's shown. */
export interface PropertyShown {
  name: string
  value: string
  tooltip?: string
}

/**
 * What a Message's broker told of it beside its payload, in the order it's shown; nothing for what it didn't tell.
 * Its user properties are apart, in `userProperties`. `formatTime` writes its times.
 */
export function propertiesShown(properties: MessageProperties, formatTime = formatDateTime): PropertyShown[] {
  const { id, topic, applicationMessageId, correlationId, replyTo, priority, expiresAt, persistent, redeliveryCount, time, format } = properties
  const shown: { name: string; value: string | undefined; tooltip?: string }[] = [
    { name: t('message.topic'), value: topic },
    { name: t('message.id'), value: id },
    { name: t('message.applicationMessageId'), value: applicationMessageId },
    { name: t('message.correlationId'), value: correlationId },
    { name: t('message.replyTo'), value: replyTo },
    { name: t('message.time'), value: time === undefined ? undefined : formatTime(time) },
    { name: t('message.priority'), value: priority === undefined ? undefined : formatCount(priority) },
    { name: t('message.expiresAt'), value: expiresAt === 'never' ? t('message.expiresAt.never') : expiresAt === undefined ? undefined : formatTime(expiresAt) },
    { name: t('message.redeliveryCount'), value: redeliveryCount === undefined ? undefined : formatCount(redeliveryCount), tooltip: t('message.redeliveryCount.tooltip') },
    { name: t('message.persistent'), value: persistent === undefined ? undefined : t(persistent ? 'message.persistent.yes' : 'message.persistent.no') },
    { name: t('message.format'), value: format }
  ]
  return shown.filter((property): property is PropertyShown => property.value !== undefined)
}

/** Why a Message's payload can't be read, as it's told to the user. */
export const describeUnreadable = ({ notText, message }: UnreadablePayload) => t(notText ? 'message.notText' : 'message.unreadable', { message })
