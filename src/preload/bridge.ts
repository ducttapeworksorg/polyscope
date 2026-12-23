import type { ConnectionEvent, CoreMethod, CoreResult, FollowEvent, LargeFileEvent, LargeFileSearchEvent, MessageCopy, SaveCopyEvent, SaveCopyStarted, SourcePath } from '@shared/core-api'
import type { Settings } from '@shared/settings'
import type { UpdateStatus } from '@shared/updates'

/** What the preload script exposes to the renderer as `window.polyscope`. */
export interface PolyscopeBridge {
  /** Which copy of Polyscope this is: the desktop app, or an Extension Copy, which leaves out what VS Code does itself. */
  copy: 'desktop' | 'extension'
  invokeCore(method: CoreMethod, args: unknown[]): Promise<CoreResult<unknown>>
  pickFolder(): Promise<string | null>
  /** Asks for a file, offering to show those matching each filter in turn (`*` for any); null if none was picked. */
  pickFile(filters: { name: string; extensions: string[] }[]): Promise<string | null>
  /** Whether secrets would only be obfuscated at rest, as on Linux with no keyring running. */
  secretStorageIsWeak(): Promise<boolean>
  /** Copies the versions, OS and recent app log, with secrets redacted, to the clipboard. */
  copyDiagnostics(): Promise<void>
  /** Puts text on the clipboard, such as a pod's name. */
  copyText(text: string): Promise<void>
  /**
   * "Save a copy…": asks where to save a Connected File Source's file, suggesting its name, then starts saving a copy
   * of it there, telling how it goes through `onSaveCopyEvent`; null if no place was picked. An Extension Copy shows
   * how it goes in a VS Code notification instead.
   */
  saveCopy(sourceId: string, path: SourcePath): Promise<CoreResult<SaveCopyStarted | null>>
  /**
   * "Save a copy…" of a log: asks where to save `text`, the lines its view shows, suggesting `name`, then starts saving
   * it there as saveCopy does.
   */
  saveLogCopy(name: string, text: string): Promise<CoreResult<SaveCopyStarted | null>>
  /**
   * "Save a copy…" of a Message: asks where to save its payload, suggesting `name`, then starts saving it there as
   * saveCopy does, with its properties beside it, in a `.properties.json`, if `copy` has them.
   */
  saveMessageCopy(name: string, copy: MessageCopy): Promise<CoreResult<SaveCopyStarted | null>>
  /** This copy's version, e.g. `0.1.0`. */
  appVersion(): Promise<string>
  getUpdateStatus(): Promise<UpdateStatus>
  /** Looks for a newer release now; the outcome arrives through `onUpdateStatus`. */
  checkForUpdates(): Promise<void>
  /** Restarts into the update downloaded, or opens the download page of the one found. */
  applyUpdate(): Promise<void>
  /** Subscribes to update status changes; returns a function that unsubscribes. */
  onUpdateStatus(listener: (status: UpdateStatus) => void): () => void
  /** Subscribes to the core's settings changes; returns a function that unsubscribes. */
  onSettingsChanged(listener: (settings: Settings) => void): () => void
  /** Subscribes to Sources' connections changing by themselves; returns a function that unsubscribes. */
  onConnectionEvent(listener: (event: ConnectionEvent) => void): () => void
  /** Subscribes to every Follow's updates; returns a function that unsubscribes. */
  onFollowEvent(listener: (event: FollowEvent) => void): () => void
  /** Subscribes to every Large File's status changes; returns a function that unsubscribes. */
  onLargeFileEvent(listener: (event: LargeFileEvent) => void): () => void
  /** Subscribes to every Large File search's updates; returns a function that unsubscribes. */
  onLargeFileSearchEvent(listener: (event: LargeFileSearchEvent) => void): () => void
  /** Subscribes to how every save of a copy is going; returns a function that unsubscribes. */
  onSaveCopyEvent(listener: (event: SaveCopyEvent) => void): () => void
}
