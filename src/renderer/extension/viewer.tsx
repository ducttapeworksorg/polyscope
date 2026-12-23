import '@fontsource-variable/atkinson-hyperlegible-next'
import '@fontsource-variable/red-hat-mono'
import '../src/styles/app.css'
import './webview.css'
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { messageAt, messagePathOf, type ConnectionState, type SourceInfo } from '@shared/core-api'
import type { OpenRequest } from '../../extension/bridge/protocol'
import { ApertureMark } from '../src/components/icons'
import { TabView } from '../src/components/TabView'
import { useSettings } from '../src/components/use-settings'
import { useTabs } from '../src/components/use-tabs'
import { core } from '../src/core-client'
import { t } from '../src/i18n'
import { logCopyOf } from '../src/log-copy'
import { messageCopyOf } from '../src/message-copy'
import { shortId } from '../src/message-properties'
import { tabName } from '../src/workspace'
import { bridge } from './bridge'

// A webview can't start a worker from its resources, which are of another origin, but can start one from a blob that
// loads them: so the editor's workers (see monaco.ts) are started that way.
const ResourceWorker = window.Worker
window.Worker = class extends ResourceWorker {
  constructor(url: string | URL, options?: WorkerOptions) {
    const href = new URL(url, document.baseURI).href
    if (new URL(href).origin === location.origin) {
      super(url, options)
      return
    }
    // Vite builds the workers as classic scripts, whatever type they ask for, and a classic worker can load them
    // from another origin without CORS.
    const load = `importScripts(${JSON.stringify(href)})`
    super(URL.createObjectURL(new Blob([load], { type: 'text/javascript' })), { ...options, type: 'classic' })
  }
}

/** What the extension host opened this tab for. */
const request = JSON.parse(document.getElementById('root')!.dataset['polyscope']!) as OpenRequest

const viewerPanelId = 'viewer-panel'

/** A Polyscope viewer tab in VS Code: the desktop app's viewer and toolbars for one Followed file, Log Stream, Large File, Queue, Topic Subscription or Message. */
function ViewerTab() {
  const { settings } = useSettings()
  const tabs = useTabs({ onSourcesChanged: async () => {} })
  const [source, setSource] = useState<SourceInfo | null>(null)
  // Deleted since the tab was asked for.
  const [sourceGone, setSourceGone] = useState(false)
  const [connection, setConnection] = useState<ConnectionState>({ state: 'connected' })
  const { sourceId, path, name } = request

  const syncConnection = async () => {
    const state = await core.connectionState(sourceId).catch(() => null)
    if (state) setConnection(state)
  }

  // Opens what the tab is for, the way the desktop app opens it in a tab of its own.
  useEffect(() => {
    void core.listSources().then((sources) => {
      const found = sources.find(({ id }) => id === sourceId)
      if (!found) return setSourceGone(true)
      setSource(found)
      if (request.kind === 'follow') void tabs.followFile(found, { path, name })
      else if (request.kind === 'queue') void tabs.openQueue(found, { path, name }, { pinned: true })
      else if (request.kind === 'topic') void tabs.openTopic(found, { path, name }, { pinned: true })
      else if (request.kind === 'caughtMessage') void tabs.openCaughtMessageIn(found, request.caught!.topicListId, request.caught!.messageId, { path, name })
      else if (request.kind === 'message') {
        const { queuePath, messageId } = messageAt(path)!
        void tabs.openMessageOn(found, queuePath, messageId, { pinned: true })
      } else if (request.kind === 'file') void tabs.openFile(found, { path, name }, { pinned: true })
      else void tabs.openLog(found, { path, name }, { pinned: true })
    })
    void syncConnection()
  }, [])

  // Afresh each time, as what it calls has the tabs as they were when rendered.
  useEffect(() => bridge.onOpenedAgain(() => source && request.kind === 'topic' && void tabs.openTopic(source, { path, name }, { pinned: true })))

  // Named as the desktop app names its tab, marked while the log view shows the Previous Log.
  const title = tabs.activeTab && tabName(tabs.activeTab)
  useEffect(() => {
    if (title) void bridge.retitle(title)
  }, [title])

  // Opened again, it's then read again in a new tab, rather than this one shown.
  const failed = !tabs.activeTab && tabs.openError !== null
  useEffect(() => {
    if (failed) void bridge.openFailed()
  }, [failed])

  // The sidebar connects and disconnects the Source; a Follow ending on its own says it may have.
  useEffect(() => core.onFollowEvent((event) => event.kind === 'ended' && void syncConnection()), [])
  // The Source can go to Error by itself, when connecting it again after its connection dropped fails.
  useEffect(() => core.onConnectionEvent(({ sourceId: changed, ...state }) => changed === sourceId && setConnection(state)), [])

  if (!settings) return null

  const reconnect = async () => {
    if (!source) return
    setConnection({ state: 'connecting' })
    await core.connect(source.id).catch(() => undefined)
    await syncConnection()
  }

  return (
    <main className="workbench">
      <TabView
        model={tabs}
        tabs={tabs.tabs}
        activeTab={tabs.activeTab}
        settings={settings}
        connection={connection}
        onReconnect={() => void reconnect()}
        panelId={viewerPanelId}
        // In VS Code's editor rather than this tab's, which then closes.
        onOpenAnyway={() => void bridge.open({ ...request, kind: 'file', pinned: true, inEditor: true })}
        // In a tab of its own, or in VS Code's editor, as the extension host decides.
        onOpenMessage={({ file }, messageId, { pinned }) =>
          void bridge.open(
            file.view === 'topic'
              ? { kind: 'caughtMessage', sourceId, path: file.path, name: shortId(file.name), pinned, caught: { topicListId: file.topicListId, messageId } }
              : { kind: 'message', sourceId, path: messagePathOf(file.path, messageId), name: shortId(messageId), pinned }
          )
        }
        // Saved as the desktop app saves them, VS Code's notification showing how it goes.
        onSaveCopy={(tab) => void bridge.saveCopy(tab.source.id, tab.file.path)}
        onSaveLogCopy={(tab, lines) => {
          const copy = logCopyOf(tab, lines, new Date())
          if (copy) void bridge.saveLogCopy(copy.name, copy.text)
        }}
        onSaveMessageCopy={(message, withProperties) => {
          const saving = messageCopyOf(message, withProperties)
          if (saving) void bridge.saveMessageCopy(saving.name, saving.copy)
        }}
      >
        <div className="viewer__empty">
          <ApertureMark />
          {sourceGone && <p>{t('error.SOURCE_NOT_FOUND')}</p>}
          {tabs.opening && <p>{t('viewer.opening', { name: tabs.opening })}</p>}
        </div>
      </TabView>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ViewerTab />
  </StrictMode>
)
