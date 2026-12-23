import type { CoreApi, CoreEvents, CoreMethod, CoreResult, MessageCopy, SaveCopyStarted, SourcePath } from '@shared/core-api'
import { isRecord } from '@shared/settings'
import type { AppLog } from '../../main/app-log'
import { callCore } from '../../main/core-call'
import type { BridgeCall, BridgeEvent, BridgeEvents, CallMessage, ExtensionBridge, OpenRequest, ToWebview } from './protocol'

/** What only the extension host can do for a webview, through VS Code. */
export interface HostShell {
  pickFolder(): Promise<string | null>
  pickFile(filters: { name: string; extensions: string[] }[]): Promise<string | null>
  copyDiagnostics(): Promise<void>
  copyText(text: string): Promise<void>
  /** "Save a copy…" of a file: asks where with VS Code's Save dialog, then saves it there, showing how in a notification. */
  saveCopy(sourceId: string, path: SourcePath): Promise<CoreResult<SaveCopyStarted | null>>
  /** "Save a copy…" of a log view's lines, suggesting `name`, as saveCopy saves a file. */
  saveLogCopy(name: string, text: string): Promise<CoreResult<SaveCopyStarted | null>>
  /** "Save a copy…" of a Message's payload, suggesting `name`, and its properties if `copy` has them, as saveCopy saves a file. */
  saveMessageCopy(name: string, copy: MessageCopy): Promise<CoreResult<SaveCopyStarted | null>>
  appVersion(): Promise<string>
  openExtensionSettings(): Promise<void>
  open(request: OpenRequest): Promise<void>
  /** Names the webview's tab anew; nothing happens for a view that has no tab. */
  retitle(title: string): Promise<void>
  /** The webview's tab couldn't open what it's for; nothing happens for a view that has no tab. */
  openFailed(): Promise<void>
  /** Tells `listener` when what a viewer tab shows is opened again; returns what unsubscribes it. */
  onOpenedAgain(listener: () => void): () => void
  /** A Source or an Environment was added, edited or deleted, changing what labels and tints its tabs. */
  sourcesChanged(): void
  /** Whether `polyscope.ownViewer` is on. */
  ownViewer(): Promise<boolean>
  /** Tells `listener` whenever `polyscope.ownViewer` changes; returns what unsubscribes it. */
  onOwnViewerChanged(listener: (on: boolean) => void): () => void
}

interface Options {
  core: CoreApi & CoreEvents
  log: Pick<AppLog, 'warn' | 'error'>
  shell: HostShell
  /** Sends a message to the webview. */
  post(message: ToWebview): void
}

/** The core calls that change Sources or their Environments. */
const changingSources: ReadonlySet<string> = new Set<CoreMethod>([
  'addSource',
  'editSource',
  'duplicateSource',
  'deleteSource',
  'addEnvironment',
  'editEnvironment',
  'deleteEnvironment'
])

const isCall = (value: unknown): value is CallMessage =>
  typeof value === 'object' &&
  value !== null &&
  (value as CallMessage).kind === 'call' &&
  typeof (value as CallMessage).id === 'number' &&
  Array.isArray((value as CallMessage).args)

/**
 * Serves one webview's bridge: answers its calls with the core and the host's shell, and forwards every core
 * event it has a use for, and `polyscope.ownViewer` changing, to it until disposed. Like the desktop app's IPC, a core call's errors
 * come back as values with their code.
 */
export function serveBridge({ core, log, shell, post }: Options) {
  // The Follows, Large Files and lists of caught Messages the webview started, to let go of with it: it can't, once it's gone.
  const follows = new Set<string>()
  const topicLists = new Set<string>()
  const largeFiles = new Set<string>()
  let disposed = false

  const stopFollow = (followId: string) => void core.stopFollow(followId).catch(() => undefined)
  const closeLargeFile = (largeFileId: string) => void core.closeLargeFile(largeFileId).catch(() => undefined)

  const closeTopicList = (topicListId: string) => void core.closeTopicList(topicListId).catch(() => undefined)

  /**
   * Calls the core, noting the Follows (whichever call starts one), Large Files and lists of caught Messages the webview starts, and forgetting
   * those it stops or closes itself. One that starts after the webview is gone is let go of at once. Tells the host
   * when Sources or Environments changed.
   */
  const invokeCore = async (...[method, args]: Parameters<ExtensionBridge['invokeCore']>) => {
    const result = await callCore(core, log, method, args)
    const [id] = args
    if (method === 'stopFollow') follows.delete(String(id))
    if (method === 'closeLargeFile') largeFiles.delete(String(id))
    if (method === 'closeTopicList') topicLists.delete(String(id))
    if (result.ok && changingSources.has(method)) shell.sourcesChanged()
    if (!result.ok || !isRecord(result.value)) return result
    const { followId, largeFileId, topicListId } = result.value
    if (typeof topicListId === 'string') {
      if (disposed) closeTopicList(topicListId)
      else topicLists.add(topicListId)
    }
    if (typeof followId === 'string') {
      if (disposed) stopFollow(followId)
      else follows.add(followId)
    }
    if (typeof largeFileId === 'string' && method === 'openFile') {
      if (disposed) closeLargeFile(largeFileId)
      else largeFiles.add(largeFileId)
    }
    return result
  }

  const calls: { [M in BridgeCall]: (...args: Parameters<ExtensionBridge[M]>) => Promise<unknown> } = {
    invokeCore,
    pickFolder: () => shell.pickFolder(),
    pickFile: (filters) => shell.pickFile(filters),
    // VS Code's SecretStorage is backed by the OS keychain, or by its own encryption where there's none.
    secretStorageIsWeak: async () => false,
    copyDiagnostics: () => shell.copyDiagnostics(),
    copyText: (text) => shell.copyText(text),
    saveCopy: (sourceId, path) => shell.saveCopy(sourceId, path),
    saveLogCopy: (name, text) => shell.saveLogCopy(name, text),
    saveMessageCopy: (name, copy) => shell.saveMessageCopy(name, copy),
    appVersion: () => shell.appVersion(),
    openExtensionSettings: () => shell.openExtensionSettings(),
    // The editor's marketplace updates an Extension Copy.
    getUpdateStatus: async () => ({ state: 'off' }),
    checkForUpdates: async () => {},
    applyUpdate: async () => {},
    open: (request) => shell.open(request),
    retitle: (title) => shell.retitle(title),
    openFailed: () => shell.openFailed(),
    ownViewer: () => shell.ownViewer()
  }

  const send = <E extends BridgeEvent>(event: E) => (payload: BridgeEvents[E]) => post({ kind: 'event', event, payload } as ToWebview)
  const unsubscribes = [
    core.onSettingsChanged(send('settingsChanged')),
    core.onConnectionEvent(send('connectionEvent')),
    // Of caught Messages, only its own lists': a busy topic's would pile up in every other webview.
    core.onFollowEvent((event) => (event.kind !== 'messages' || follows.has(event.followId)) && send('followEvent')(event)),
    core.onLargeFileEvent(send('largeFileEvent')),
    core.onLargeFileSearchEvent(send('largeFileSearchEvent')),
    core.onSaveCopyEvent(send('saveCopyEvent')),
    shell.onOwnViewerChanged(send('ownViewerChanged')),
    shell.onOpenedAgain(() => send('openedAgain')(null))
  ]

  return {
    /** Handles a message from the webview; anything that isn't a call is ignored. */
    async receive(message: unknown): Promise<void> {
      if (!isCall(message)) return
      const { id, method, args } = message
      const call = Object.hasOwn(calls, method) ? (calls[method] as (...a: unknown[]) => Promise<unknown>) : null
      try {
        if (!call) throw new Error(`Unknown call: ${String(method)}`)
        post({ kind: 'reply', id, ok: true, value: await call(...args) })
      } catch (error) {
        log.error(`${String(method)} failed`, error)
        post({ kind: 'reply', id, ok: false, message: error instanceof Error ? error.message : String(error) })
      }
    },

    /** Stops forwarding core events, and stops the webview's Follows and closes its Large Files and lists of caught Messages, once it's gone. */
    dispose(): void {
      for (const unsubscribe of unsubscribes) unsubscribe()
      disposed = true
      follows.forEach(stopFollow)
      largeFiles.forEach(closeLargeFile)
      topicLists.forEach(closeTopicList)
      follows.clear()
      largeFiles.clear()
      topicLists.clear()
    }
  }
}
