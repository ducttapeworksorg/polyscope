import { useState } from 'react'
import { textEncodings, type Environment, type LanguageId, type LargeFileEncoding, type TextEncoding } from '@shared/core-api'
import { canApply, type UpdateStatus } from '@shared/updates'
import { environmentStyle } from '../environments'
import { t } from '../i18n'
import { formatCount, formatDateTime, formatSize } from '../i18n/format'
import { allLanguages, languageName } from '../monaco'
import { uiFor } from '../source-types'
import { editorTextOf, isLog, type OpenTab } from '../workspace'
import { QuickPick, type PickOption } from './QuickPick'

interface Props {
  activeTab: OpenTab | null
  /** The active tab's Source's Environment, leading the bar in its colour. */
  environment?: Environment
  /** Reopens the active tab's file in `encoding`, or as detected when null. */
  onPickEncoding(encoding: TextEncoding | null): void
  onPickLanguage(language: LanguageId): void
  /** How many lines a followed log's tab holds now, once lines have been added to it. */
  logLineCount?: number
  update: UpdateStatus
  /** The running app's version, last on the bar, once known. */
  version: string | null
}

/** Picked in the encoding list to go back to whatever the core detects. */
const autoDetect = 'auto'

const encodingLabel = (encoding: TextEncoding) => t(`encoding.${encoding}`)

const largeFileEncodings: readonly LargeFileEncoding[] = ['utf-8', 'latin1']

interface OpenPicker {
  kind: 'encoding' | 'language'
  /** The tab it was opened for; switching tabs leaves it behind. */
  tabKey: string
  /** The status bar item it was opened from, which gets focus back when it closes. */
  anchor: HTMLElement
}

/**
 * Facts about the active tab: its Environment and where it's from, then a file's size, modified time,
 * encoding and language, a Message's payload's size, encoding and language, or how many lines of a Log Stream, or Messages of a Queue or Topic Subscription, are shown. The app's own update and version end it.
 */
export function StatusBar({ activeTab, environment, onPickEncoding, onPickLanguage, logLineCount, update, version }: Props) {
  const [picker, setPicker] = useState<OpenPicker | null>(null)
  const closePicker = () => {
    setPicker(null)
    picker?.anchor.focus()
  }

  if (!activeTab) {
    return (
      <footer className="statusbar">
        <span className="statusbar__item statusbar__item--end">{t('status.readOnly')}</span>
        <UpdateItem status={update} />
        <VersionItem version={version} />
      </footer>
    )
  }
  const { source, file, openAs } = activeTab
  const { Icon, fullPath } = uiFor(source.type)
  // The ID its application gave a caught Message, which has no other, isn't in its path.
  const caughtId = file.view === 'message' && file.queuePath === undefined ? file.properties.applicationMessageId : undefined
  const where = [fullPath(source, file.path), caughtId].filter(Boolean).join(' ')
  const messageCount = file.view === 'messages' ? file.messages.length : file.view === 'topic' ? file.rows.filter(({ kind }) => kind === 'message').length : undefined
  const text = editorTextOf(file)
  const language = text ? (activeTab.language ?? text.language) : null
  const size = file.view === 'message' ? (file.payload.state === 'unreadable' ? undefined : file.payload.size) : 'size' in file ? file.size : undefined
  const shownPicker = picker?.tabKey === activeTab.key ? picker : null

  // A Large File's lines are found by their line feed bytes, which UTF-16 doesn't have.
  const encodings = file.view === 'large' ? largeFileEncodings : textEncodings
  const encodingOptions: PickOption[] = [
    { value: autoDetect, label: t('encoding.auto') },
    ...encodings.map((encoding) => ({
      value: encoding,
      label: encodingLabel(encoding),
      ...((text ?? (file.view === 'large' ? file : undefined))?.encoding === encoding && { detail: t('encoding.current') })
    }))
  ]
  const languageOptions = (): PickOption[] =>
    allLanguages().map(({ id, name }) => ({
      value: id,
      label: name,
      ...(text?.language === id && { detail: t('language.detected') })
    }))

  return (
    <footer className="statusbar">
      {environment && (
        <span className="statusbar__item statusbar__environment" style={environmentStyle(environment)} title={t('environments.status')}>
          {environment.name}
        </span>
      )}
      <span className="statusbar__item">
        <Icon />
        {source.name}
      </span>
      {/* Where the file really is, like user@host:/var/log/app.log for an SSH Files Source. */}
      <span className="statusbar__item statusbar__item--path">{where}</span>
      {isLog(file) ? (
        <>
          <span className="statusbar__item statusbar__item--end">{file.view === 'log' && (logLineCount === undefined ? lineCount(file.content) : lineCountLabel(logLineCount))}</span>
          <span className="statusbar__item">{languageName('log')}</span>
        </>
      ) : file.view === 'messages' || file.view === 'topic' ? (
        <span className="statusbar__item statusbar__item--end">
          {messageCount === 1 ? t('status.oneMessage') : t('status.messages', { count: formatCount(messageCount ?? 0) })}
        </span>
      ) : (
        <>
          <span className="statusbar__item statusbar__item--end" title={t(file.view === 'message' ? 'status.payloadSize' : 'status.size')}>
            {size !== undefined && formatSize(size)}
            {file.view !== 'message' && file.compression && ` (${t(`compression.${file.compression}`)})`}
          </span>
          {file.view !== 'message' && (
            <span className="statusbar__item" title={t('status.modified')}>
              {formatDateTime(file.modifiedTime)}
            </span>
          )}
          {file.view === 'large' && (
            <span className="statusbar__item" title={t('status.largeFile.tooltip')}>
              {t('status.largeFile')}
            </span>
          )}
          {(file.view !== 'message' || file.payload.state !== 'unreadable') && (
            <button
              type="button"
              className="statusbar__item statusbar__button"
              title={t('status.reopenWithEncoding')}
              aria-label={t('status.encodingLabel', { encoding: statusEncoding(activeTab) })}
              onClick={(event) => setPicker({ kind: 'encoding', tabKey: activeTab.key, anchor: event.currentTarget })}
            >
              {statusEncoding(activeTab)}
            </button>
          )}
          {language && (
            <button
              type="button"
              className="statusbar__item statusbar__button"
              title={t('status.selectLanguage')}
              aria-label={t('status.languageLabel', { language: languageName(language) })}
              onClick={(event) => setPicker({ kind: 'language', tabKey: activeTab.key, anchor: event.currentTarget })}
            >
              {languageName(language)}
            </button>
          )}
        </>
      )}
      <span className="statusbar__item">{t('status.readOnly')}</span>
      <UpdateItem status={update} />
      <VersionItem version={version} />

      {shownPicker?.kind === 'encoding' && (
        <QuickPick
          label={t('status.reopenWithEncoding')}
          placeholder={t('status.encodingPlaceholder')}
          options={encodingOptions}
          selected={openAs?.encoding ?? autoDetect}
          anchor={shownPicker.anchor}
          onPick={(value) => onPickEncoding(value === autoDetect ? null : (value as TextEncoding))}
          onClose={closePicker}
        />
      )}
      {shownPicker?.kind === 'language' && language && (
        <QuickPick
          label={t('status.selectLanguage')}
          placeholder={t('status.languagePlaceholder')}
          options={languageOptions()}
          selected={language}
          anchor={shownPicker.anchor}
          onPick={onPickLanguage}
          onClose={closePicker}
        />
      )}
    </footer>
  )
}

/** How many lines a Log Stream's snapshot shows. */
const lineCount = (content: string) => lineCountLabel(content ? content.split('\n').length : 0)

function lineCountLabel(count: number) {
  return count === 1 ? t('status.oneLine') : t('status.lines', { count: formatCount(count) })
}

/** Offers an update once one is found: its download page, or a restart into it once downloaded. */
function UpdateItem({ status }: { status: UpdateStatus }) {
  if (status.state === 'downloading') {
    return <span className="statusbar__item">{t('status.update.downloading', { percent: status.percent })}</span>
  }
  if (!canApply(status)) return null
  return (
    <button
      type="button"
      className="statusbar__item statusbar__button statusbar__update"
      title={
        status.state === 'ready' && status.installFailed
          ? t('status.update.installFailed.tooltip', { ...status })
          : t(`status.update.${status.state}.tooltip`, { version: status.version })
      }
      onClick={() => void window.polyscope.applyUpdate()}
    >
      {t(`status.update.${status.state}`)}
    </button>
  )
}

/** The running app's version. */
function VersionItem({ version }: { version: string | null }) {
  if (!version) return null
  return (
    <span className="statusbar__item" title={t('status.version.tooltip', { version })}>
      {t('status.version', { version })}
    </span>
  )
}

/** What the encoding item says: the encoding text was decoded with, or how undecoded bytes are shown. */
function statusEncoding({ file }: OpenTab) {
  const text = editorTextOf(file)
  if (text) return encodingLabel(text.encoding)
  if (file.view === 'message' && file.payload.state === 'hex') return hexLabel(file.payload.shownLength, file.payload.size)
  if (isLog(file) || file.view === 'messages' || file.view === 'topic' || file.view === 'message' || file.view === 'editor') return ''
  if (file.view === 'large') return encodingLabel(file.encoding)
  if (file.view === 'binary') return t('encoding.binary')
  return hexLabel(file.shownLength, file.contentLength)
}

/** A large file's dump stops short of its end, and says so; a Large compressed file's length isn't known, so it may. */
const hexLabel = (shownLength: number, length: number | undefined) =>
  length === undefined || shownLength < length ? t('encoding.hexPartial', { size: formatSize(shownLength) }) : t('encoding.hex')
