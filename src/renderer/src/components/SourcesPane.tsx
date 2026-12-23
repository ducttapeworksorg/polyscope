import type { Ref } from 'react'
import type { EntryNode, LogStreamNode, QueueNode, SourceInfo, TopicNode } from '@shared/core-api'
import type { UpdateStatus } from '@shared/updates'
import { isExtensionCopy } from '../copy'
import { EnvironmentsDialog } from './EnvironmentsDialog'
import { SettingsDialog } from './SettingsDialog'
import { Sidebar } from './Sidebar'
import type { SourcesModel } from './use-sources'

interface Props {
  ref?: Ref<HTMLElement>
  /** From useSources, once its settings have loaded. */
  model: SourcesModel & { settings: NonNullable<SourcesModel['settings']> }
  update: UpdateStatus
  /** Opens a file in the preview tab, or in a tab of its own when pinned. */
  onOpenFile(source: SourceInfo, node: EntryNode, options?: { pinned: boolean }): void
  /** Opens a Log Stream in the preview tab, or in a tab of its own when pinned. */
  onOpenLog(source: SourceInfo, node: LogStreamNode, options?: { pinned: boolean }): void
  /** Opens a Queue, Peeking it, in the preview tab, or in a tab of its own when pinned; without it, Queues don't open. */
  onOpenQueue?(source: SourceInfo, node: QueueNode, options?: { pinned: boolean }): void
  /** Opens a Topic Subscription, saved or not, Following it, in the preview tab, or in a tab of its own when pinned; without it, they don't open. */
  onOpenTopic?(source: SourceInfo, node: TopicNode, options?: { pinned: boolean }): void
  /** Opens a file, Log Stream, Queue or Topic Subscription to the side, in another Pane; without it, the tree offers no "Open to the Side". */
  onOpenToSide?(source: SourceInfo, node: EntryNode | LogStreamNode | QueueNode | TopicNode): void
  /** Follows a file of a Local, Kubernetes Files or SSH Files Source in a log view; without it, files offer no Follow. */
  onFollowFile?(source: SourceInfo, node: EntryNode): void
  /** Saves a copy of a file, asking where; without it, files offer no "Save a copy…". */
  onSaveFile?(source: SourceInfo, node: EntryNode): void
  /** Opens the extension's VS Code settings, from the Settings dialog of an Extension Copy. */
  onOpenExtensionSettings?(): void
}

/** The Sources sidebar, with the Settings and Environments dialogs it opens. */
export function SourcesPane({ ref, model, update, onOpenFile, onOpenLog, onOpenQueue, onOpenTopic, onOpenToSide, onFollowFile, onSaveFile, onOpenExtensionSettings }: Props) {
  const { settings, sources, environments } = model
  return (
    <>
      <Sidebar
        ref={ref}
        sources={sources}
        environments={environments}
        onManageEnvironments={() => model.setEnvironmentsOpen(true)}
        connections={model.connections}
        onConnect={model.connect}
        onDisconnect={(source) => void model.disconnect(source)}
        onSourcesChanged={() => void model.reloadSources()}
        onOpenFile={onOpenFile}
        onOpenLog={onOpenLog}
        onOpenQueue={onOpenQueue}
        onOpenTopic={onOpenTopic}
        onOpenToSide={onOpenToSide}
        onFollowFile={onFollowFile}
        onSaveFile={onSaveFile}
        onOpenSettings={() => model.setSettingsOpen(true)}
        showDetails={settings.showTreeDetails}
        onToggleDetails={() => void model.toggleTreeDetails()}
        collapsedGroups={settings.collapsedSourceGroups}
        onToggleGroup={(type) => void model.toggleSourceGroup(type)}
        theme={model.theme ?? settings.theme}
        // An Extension Copy shows VS Code's theme.
        onToggleTheme={isExtensionCopy() ? undefined : () => void model.toggleTheme()}
      />

      {model.settingsOpen && (
        <SettingsDialog
          settings={settings}
          update={update}
          onPreviewTheme={model.setPreviewTheme}
          onManageEnvironments={() => model.setEnvironmentsOpen(true)}
          onOpenExtensionSettings={onOpenExtensionSettings}
          onSaved={model.settingsSaved}
          onClose={() => model.setSettingsOpen(false)}
        />
      )}

      {model.environmentsOpen && (
        <EnvironmentsDialog
          environments={environments}
          sources={sources}
          onChanged={() => {
            // Deleting an Environment unlabels its Sources, so both are read again.
            void model.reloadEnvironments()
            void model.reloadSources()
          }}
          onClose={() => model.setEnvironmentsOpen(false)}
        />
      )}
    </>
  )
}
