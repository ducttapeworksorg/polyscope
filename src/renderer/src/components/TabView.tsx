import { useCallback, useRef, useState, type ReactNode } from 'react'
import type { ConnectionState, OpenedMessage } from '@shared/core-api'
import type { Settings } from '@shared/settings'
import { describeFailure } from '../core-client'
import { t } from '../i18n'
import type { LevelCounts } from '../log-entries'
import { logLevels } from '../log-level'
import { hiddenLevelsOf, isLog, noEventsNote, offersLevelFilter, tabName, type OpenTab } from '../workspace'
import { FileToolbar } from './FileToolbar'
import { LogToolbar } from './LogToolbar'
import { MessageList } from './MessageList'
import { MessageToolbar } from './MessageToolbar'
import { MessagePropertiesPanel, OpenedMessageToolbar } from './MessageView'
import { TopicListView } from './TopicListView'
import { TopicToolbar } from './TopicToolbar'
import type { TabsModel } from './use-tabs'
import { Viewer, type ShownLines } from './Viewer'

interface Props {
  /** From useTabs. */
  model: TabsModel
  /** The tabs of the Pane it shows, and its active tab. */
  tabs: OpenTab[]
  activeTab: OpenTab | null
  /**
   * Whether its Pane is the active one, by default it is: only the active Pane shows an error opening a file or Log
   * Stream, as that's where it was opened, and only its Large File Viewer takes the keyboard shortcuts.
   */
  paneActive?: boolean
  settings: Settings
  /** The active tab's Source's connection state. */
  connection: ConnectionState
  /** Connects the active tab's Source again. */
  onReconnect(): void
  /** The viewer's id, for the tabs it's the panel of. */
  panelId: string
  /** Opens a Large File in an editor anyway; by default, in the tab's own. */
  onOpenAnyway?(key: string): void
  /** Opens a Message from the list of a tab's Queue or Topic Subscription; by default, in a tab of the model's. */
  onOpenMessage?(tab: OpenTab, messageId: string, options: { pinned: boolean }): void
  /** Saves a copy of a tab's file, asking where; without it, files offer no "Save a copy…". */
  onSaveCopy?(tab: OpenTab): void
  /** Saves a copy of a log tab's lines, as shown, one per line, asking where; without it, logs offer no "Save a copy…". */
  onSaveLogCopy?(tab: OpenTab, lines: string[]): void
  /** Saves a copy of a Message's payload, and of its properties beside it if asked, asking where; without it, Messages offer no "Save a copy…". */
  onSaveMessageCopy?(message: OpenedMessage, withProperties: boolean): void
  /** Shown in the viewer when no tab is active. */
  children?: ReactNode
}

/**
 * What a Pane's active tab shows: any error opening it, banners for a Disconnected Source, a pod or Log Stream that's gone or
 * a slowed Follow, its toolbar, and the viewer.
 */
export function TabView({ model, tabs, activeTab, paneActive = true, settings, connection, onReconnect, panelId, onOpenAnyway, onOpenMessage, onSaveCopy, onSaveLogCopy, onSaveMessageCopy, children }: Props) {
  const openError = paneActive && model.openError
  const shownLines = useRef<ShownLines | null>(null)
  // How many Log Entries of each Log Level each tab's log has, as its viewer last said.
  const [levelCounts, setLevelCounts] = useState<ReadonlyMap<string, LevelCounts>>(new Map())
  const noteLevelCounts = useCallback((key: string, counts: LevelCounts) => setLevelCounts((prev) => new Map(prev).set(key, counts)), [])
  const activeCounts = activeTab && levelCounts.get(activeTab.key)
  const noEvents = activeTab && noEventsNote(activeTab)
  return (
    <>
      {openError && (
        <p className="workbench__error" role="alert">
          {openError}
        </p>
      )}
      {activeTab && connection.state !== 'connected' && (
        <div className="workbench__banner" role="status">
          <span className="workbench__banner-text">
            {t('viewer.disconnected')}
            {connection.state === 'error' && <span className="workbench__banner-detail">{describeFailure(connection)}</span>}
          </span>
          <button type="button" className="button button--quiet" disabled={connection.state === 'connecting'} onClick={onReconnect}>
            {t(connection.state === 'connecting' ? 'viewer.reconnecting' : 'viewer.reconnect')}
          </button>
        </div>
      )}
      {activeTab?.messageGone && (
        <div className="workbench__banner" role="status">
          <span className="workbench__banner-text">{t('message.gone')}</span>
        </div>
      )}
      {activeTab?.file.view === 'message' && activeTab.file.idShared && (
        <div className="workbench__banner" role="status">
          <span className="workbench__banner-text">{t('message.idShared')}</span>
        </div>
      )}
      {activeTab?.file.view === 'message' && activeTab.file.payload.state === 'read' && activeTab.file.payload.notWellFormed && (
        <div className="workbench__banner" role="status">
          <span className="workbench__banner-text">{t('message.notWellFormed')}</span>
        </div>
      )}
      {activeTab?.logStreamGone && (
        <div className="workbench__banner" role="status">
          <span className="workbench__banner-text">{t('viewer.logStreamGone', { name: activeTab.file.name })}</span>
        </div>
      )}
      {activeTab?.follow?.slowed && (
        <div className="workbench__banner" role="status">
          <span className="workbench__banner-text">{t('viewer.followSlowed')}</span>
        </div>
      )}
      {noEvents && (
        <div className="workbench__banner" role="status">
          <span className="workbench__banner-text">{noEvents}</span>
        </div>
      )}
      {activeTab?.podGone && (
        <div className="workbench__banner" role="status">
          <span className="workbench__banner-text">{t('viewer.podGone', { pod: activeTab.podGone })}</span>
        </div>
      )}
      {activeTab && (activeTab.file.view === 'log' || activeTab.file.view === 'editor') && offersLevelFilter(activeTab) && hiddenLevelsOf(activeTab).length === logLevels.length && (
        <div className="workbench__banner" role="status">
          <span className="workbench__banner-text">{t('viewer.allLevelsHidden')}</span>
        </div>
      )}
      {activeTab && isLog(activeTab.file) && (
        <LogToolbar
          tab={activeTab}
          onChangeLastNLines={(lastNLines) => void model.changeLastNLines(activeTab.key, lastNLines)}
          onChangeSince={(since) => void model.changeSince(activeTab.key, since)}
          onToggleFollow={() => model.toggleFollow(activeTab.key)}
          onTogglePause={() => model.togglePause(activeTab.key)}
          onTogglePrevious={() => model.togglePrevious(activeTab.key)}
          onTogglePodEvents={() => model.togglePodEvents(activeTab.key)}
          onToggleTimestamps={() => model.toggleTimestamps(activeTab.key)}
          onToggleUtc={() => model.toggleUtc(activeTab.key)}
          onToggleWrap={() => model.toggleWrap(activeTab.key)}
          {...(activeCounts && { levelCounts: activeCounts })}
          onToggleLevel={(level) => model.toggleLevel(activeTab.key, level)}
          onLoadEarlier={() => void model.loadEarlier(activeTab.key)}
          {...(onSaveLogCopy && {
            onSaveCopy: () => {
              const lines = shownLines.current?.(activeTab.key)
              if (lines) onSaveLogCopy(activeTab, lines)
            }
          })}
        />
      )}
      {activeTab && (activeTab.file.view === 'editor' || activeTab.file.view === 'hex' || activeTab.file.view === 'binary') && (
        <FileToolbar
          tab={activeTab}
          onToggleWrap={() => model.toggleWrap(activeTab.key)}
          {...(activeCounts && { levelCounts: activeCounts })}
          onToggleLevel={(level) => model.toggleLevel(activeTab.key, level)}
          {...(onSaveCopy && { onSaveCopy: () => onSaveCopy(activeTab) })}
        />
      )}
      {activeTab?.file.view === 'messages' && (
        <MessageToolbar
          key={activeTab.key}
          queue={activeTab.file}
          onChangeFirstNMessages={(count) => void model.changeFirstNMessages(activeTab.key, count)}
          onLoadMore={() => model.loadMoreMessages(activeTab.key)}
          onRefresh={() => model.reopenTabAs(activeTab.key)}
        />
      )}
      {activeTab?.file.view === 'topic' && (
        <TopicToolbar
          key={activeTab.key}
          list={activeTab.file}
          follow={activeTab.follow}
          onToggleFollow={() => model.toggleFollow(activeTab.key)}
          onTogglePause={() => model.togglePause(activeTab.key)}
        />
      )}
      {activeTab?.file.view === 'message' && (
        <>
          <OpenedMessageToolbar
            key={`${activeTab.key} toolbar`}
            tab={activeTab}
            message={activeTab.file}
            onToggleWrap={() => model.toggleWrap(activeTab.key)}
            onTogglePretty={() => model.togglePretty(activeTab.key)}
            {...(onSaveMessageCopy && { onSaveCopy: (withProperties: boolean) => activeTab.file.view === 'message' && onSaveMessageCopy(activeTab.file, withProperties) })}
            {...(activeTab.file.queuePath !== undefined && { onRefresh: () => model.reopenTabAs(activeTab.key) })}
          />
          <MessagePropertiesPanel properties={activeTab.file.properties} />
        </>
      )}
      <div
        id={panelId}
        className="viewer"
        role={activeTab ? 'tabpanel' : undefined}
        aria-label={activeTab ? tabName(activeTab) : undefined}
      >
        <Viewer
          tabs={tabs}
          activeTab={activeTab}
          onShowHex={(key) => void model.reopenTabAs(key, { hex: true })}
          onShowWholeLog={(key) => void model.reopenLog(key, { lastNLines: 'all', allowLarge: true })}
          largeFileThreshold={settings.largeFileThreshold}
          openAnywayLimit={settings.openAnywayLimit}
          onOpenAnyway={onOpenAnyway ?? ((key) => void model.reopenTabAs(key, { inEditor: true }))}
          {...(onSaveCopy && activeTab && { onSaveCopy: () => onSaveCopy(activeTab) })}
          followFeed={model.followFeed}
          onLineCount={model.noteLineCount}
          onDroppedLines={model.noteDroppedLines}
          minimap={settings.showMinimap}
          shownLinesRef={shownLines}
          onLevelCounts={noteLevelCounts}
          paneActive={paneActive}
        />
        {activeTab?.file.view === 'messages' && (
          <MessageList
            key={activeTab.key}
            queue={activeTab.file}
            connected={connection.state === 'connected'}
            onOpen={(messageId, options) => (onOpenMessage ? onOpenMessage(activeTab, messageId, options) : void model.openMessage(activeTab.key, messageId, options))}
            place={model.messageListPlaces.get(activeTab.key)}
            onPlace={(place) => void model.messageListPlaces.set(activeTab.key, place)}
            onDetailsNeeded={(messageIds) => model.loadMessageDetails(activeTab.key, messageIds)}
          />
        )}
        {activeTab?.file.view === 'topic' && (
          <TopicListView
            key={activeTab.key}
            list={activeTab.file}
            following={activeTab.follow !== undefined}
            onOpen={(messageId) => (onOpenMessage ? onOpenMessage(activeTab, messageId, { pinned: true }) : void model.openCaughtMessage(activeTab.key, messageId))}
            place={model.messageListPlaces.get(activeTab.key)}
            onPlace={(place) => void model.messageListPlaces.set(activeTab.key, place)}
          />
        )}
        {!activeTab && children}
      </div>
    </>
  )
}
