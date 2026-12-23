import { randomUUID } from 'node:crypto'
import { ViewColumn, window, type WebviewPanel } from 'vscode'
import { targetOf } from '../renderer/src/source-target'
import type { HostShell } from './bridge/host'
import type { OpenRequest } from './bridge/protocol'
import { servePage, type WebviewOptions } from './webview-page'

/** The view type of Polyscope's viewer tabs. */
export const viewerViewType = 'polyscope.viewer'

/** Polyscope's viewer tabs. */
export interface ViewerTabs {
  /** Opens a viewer tab for `request`, or shows the one it has if it's a Queue's, a Topic Subscription's or a Queue's Message's. A caught Message opens in a new one each time. */
  open(request: OpenRequest): void
  /** Sources changed: the tabs of Queues, Topic Subscriptions and Messages whose Source is gone, or now points somewhere else, close. */
  sourcesChanged(): Promise<void>
}

/** A Queue's, a Topic Subscription's or a Message's viewer tab. */
interface MessagingTab {
  panel: WebviewPanel
  sourceId: string
  /** Where its Source pointed when it was opened. */
  target: Promise<string | undefined>
  /** Set once it couldn't open what it's for, and so shows only why. */
  failed: boolean
}

/**
 * Opens Polyscope viewer tabs: each a webview tab hosting the desktop app's viewer for one Followed file, Log Stream,
 * Large File, Queue, Topic Subscription or Message, its `window.polyscope` bridged to the core here. Closing it stops its Follow and lets
 * its Large File, or the Messages it caught, go. It's kept alive while hidden, so a Follow goes on behind other tabs, but isn't restored after a
 * reload: no serializer is registered for it.
 */
export function createViewerTabs(options: WebviewOptions): ViewerTabs {
  // By Source and path.
  const messagingTabs = new Map<string, MessagingTab>()

  /** Where each Source points, by its id. */
  const targets = async () => new Map((await options.core.listSources()).map((source) => [source.id, targetOf(source)]))

  return {
    open(request) {
      const { kind, sourceId, path } = request
      if (kind === 'file' || kind === 'log' || kind === 'follow') return void openPanel(options, request)
      const key = kind === 'caughtMessage' ? randomUUID() : `${sourceId}/${path}`
      const shown = messagingTabs.get(key)
      if (shown && !shown.failed) return shown.panel.reveal()
      const panel = openPanel(options, request, () => {
        tab.failed = true
      })
      const tab: MessagingTab = { panel, sourceId, target: targets().then((now) => now.get(sourceId)), failed: false }
      messagingTabs.set(key, tab)
      panel.onDidDispose(() => {
        if (messagingTabs.get(key) === tab) messagingTabs.delete(key)
      })
      // One that failed is tried again in its place.
      shown?.panel.dispose()
    },

    async sourcesChanged() {
      const now = await targets()
      for (const { panel, sourceId, target } of [...messagingTabs.values()]) {
        if ((await target) !== now.get(sourceId) || !now.has(sourceId)) panel.dispose()
      }
    }
  }
}

/** Opens a viewer tab for `request`, calling `onFailed` if it couldn't open what it's for. */
function openPanel(options: WebviewOptions, request: OpenRequest, onFailed = () => {}): WebviewPanel {
  // Named by the viewer once it's open, as its log view switches to a Previous Log and back.
  const panel = window.createWebviewPanel(viewerViewType, request.name, ViewColumn.Active, {
    enableScripts: true,
    localResourceRoots: [options.webviewRoot],
    retainContextWhenHidden: true
  })
  const shell: HostShell = {
    ...options.shell,
    // A Large File opened in VS Code's editor anyway takes the place of its viewer tab, as it does in the desktop app.
    async open(opened) {
      await options.shell.open(opened)
      if (opened.inEditor) panel.dispose()
    },
    async retitle(title) {
      panel.title = title
    },
    async openFailed() {
      onFailed()
    }
  }
  servePage(panel.webview, panel.onDidDispose, { ...options, shell }, 'viewer', request)
  return panel
}
