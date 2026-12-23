import { ViewColumn, window, type WebviewPanel } from 'vscode'
import type { HostShell } from './bridge/host'
import type { OpenRequest } from './bridge/protocol'
import { servePage, type WebviewOptions } from './webview-page'

/** The view type of Polyscope's viewer tabs. */
export const viewerViewType = 'polyscope.viewer'

/** Polyscope's viewer tabs. */
export interface ViewerTabs {
  /** Opens a viewer tab for `request`, or shows the one it has if it's a Queue's or a Message's. */
  open(request: OpenRequest): void
  /**
   * A Source changed, maybe to point somewhere else: what's opened from now on gets a new tab, rather than one
   * showing what was there before.
   */
  sourcesChanged(): void
}

/**
 * Opens Polyscope viewer tabs: each a webview tab hosting the desktop app's viewer for one Followed file, Log Stream,
 * Large File, Queue or Message, its `window.polyscope` bridged to the core here. Closing it stops its Follow and lets its Large
 * File go. It's kept alive while hidden, so a Follow goes on behind other tabs, but isn't restored after a reload: no
 * serializer is registered for it.
 */
export function createViewerTabs(options: WebviewOptions): ViewerTabs {
  // The tab of each Queue and Message open in one, by its Source and path.
  const reusable = new Map<string, WebviewPanel>()

  return {
    open(request) {
      const key = request.kind === 'queue' || request.kind === 'message' ? `${request.sourceId}/${request.path}` : undefined
      const shown = key !== undefined && reusable.get(key)
      if (shown) return shown.reveal()
      const panel = openPanel(options, request)
      if (key === undefined) return
      reusable.set(key, panel)
      panel.onDidDispose(() => {
        if (reusable.get(key) === panel) reusable.delete(key)
      })
    },
    sourcesChanged: () => reusable.clear()
  }
}

function openPanel(options: WebviewOptions, request: OpenRequest): WebviewPanel {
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
    }
  }
  servePage(panel.webview, panel.onDidDispose, { ...options, shell }, 'viewer', request)
  return panel
}
