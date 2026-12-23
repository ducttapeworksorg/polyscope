// The messages between an Extension Copy's webviews and its extension host, standing in for the desktop app's IPC.
// Everything here crosses `postMessage`, so must survive JSON.

import type { ConnectionEvent, FollowEvent, LargeFileEvent, LargeFileSearchEvent, SaveCopyEvent, SourcePath } from '@shared/core-api'
import type { Settings } from '@shared/settings'
import type { UpdateStatus } from '@shared/updates'
import type { PolyscopeBridge } from '../../preload/bridge'

/** What a webview asks the extension host to open, and where it was in the tree. */
export interface OpenRequest {
  /** A file, a Log Stream, a Followed file, a Queue, to Peek, a Topic Subscription, to Follow, or a Message on a Queue or caught by a Topic Subscription. */
  kind: 'file' | 'log' | 'follow' | 'queue' | 'topic' | 'message' | 'caughtMessage'
  sourceId: string
  /** A Queue's Message's is as messagePathOf gives it; a caught one's, its Topic Subscription's. */
  path: SourcePath
  /** The file's name, the container's for a Log Stream, the Queue's or Topic Subscription's, or the Message's ID, cut short. */
  name: string
  /** Opened in a tab of its own rather than the preview tab. */
  pinned: boolean
  /** A file opened in VS Code's editor even if it's a Large File, as the Large File Viewer's "open anyway" asks. */
  inEditor?: boolean
  /** A caught Message: the list that keeps it, and its ID there. */
  caught?: { topicListId: string; messageId: string }
}

/** `window.polyscope` in a webview: the desktop app's bridge, plus asking the extension host to open things. */
export interface ExtensionBridge extends PolyscopeBridge {
  /** Opens the extension's VS Code settings, such as `polyscope.ownViewer`. */
  openExtensionSettings(): Promise<void>
  /** Opens a file, Log Stream, Follow, Queue, Topic Subscription or Message wherever the extension host decides. */
  open(request: OpenRequest): Promise<void>
  /** Names a viewer tab anew, say once its log view switches to a Previous Log; the sidebar has no title of its own to change. */
  retitle(title: string): Promise<void>
  /** Says a viewer tab couldn't open what it's for, and so shows only why. */
  openFailed(): Promise<void>
  /** Whether `polyscope.ownViewer` is on: Follows, Log Streams, Messages and Large Files open in Polyscope's viewer tabs. */
  ownViewer(): Promise<boolean>
  /** Tells `listener` whenever `polyscope.ownViewer` changes; returns what unsubscribes it. */
  onOwnViewerChanged(listener: (on: boolean) => void): () => void
  /** Tells `listener` when the Topic Subscription a viewer tab shows is opened again, to be Followed again if it's stopped; returns what unsubscribes it. */
  onOpenedAgain(listener: () => void): () => void
}

/** The bridge's calls: everything but its subscriptions and what it says about itself. */
export type BridgeCall = Exclude<keyof ExtensionBridge, `on${string}` | 'copy'>

/** What each of the bridge's events carries. */
export interface BridgeEvents {
  settingsChanged: Settings
  connectionEvent: ConnectionEvent
  followEvent: FollowEvent
  largeFileEvent: LargeFileEvent
  largeFileSearchEvent: LargeFileSearchEvent
  saveCopyEvent: SaveCopyEvent
  updateStatus: UpdateStatus
  ownViewerChanged: boolean
  openedAgain: null
}

export type BridgeEvent = keyof BridgeEvents

/** A webview calling the extension host; answered by a reply with the same id. */
export interface CallMessage {
  kind: 'call'
  id: number
  method: BridgeCall
  args: unknown[]
}

/** The extension host answering a call. A core call's failure is a value; `ok: false` means the call itself failed. */
export type ReplyMessage = { kind: 'reply'; id: number; ok: true; value?: unknown } | { kind: 'reply'; id: number; ok: false; message: string }

export type EventMessage = { [E in BridgeEvent]: { kind: 'event'; event: E; payload: BridgeEvents[E] } }[BridgeEvent]

export type ToHost = CallMessage
export type ToWebview = ReplyMessage | EventMessage
