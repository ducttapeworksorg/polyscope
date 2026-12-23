import type { CoreApi, CoreErrorCode, CoreEvents, CoreMethod, HostKey } from '@shared/core-api'
import { t } from './i18n'

export class CoreCallError extends Error {
  constructor(
    readonly code: CoreErrorCode,
    message: string,
    /** The host key a HOST_KEY_UNKNOWN failure offers to trust. */
    readonly hostKey?: HostKey
  ) {
    super(message)
  }
}

function call<M extends CoreMethod>(method: M) {
  return async (...args: Parameters<CoreApi[M]>): Promise<Awaited<ReturnType<CoreApi[M]>>> => {
    const result = await window.polyscope.invokeCore(method, args)
    if (!result.ok) throw new CoreCallError(result.code, result.message, result.hostKey)
    return result.value as Awaited<ReturnType<CoreApi[M]>>
  }
}

/** The core API as seen from the renderer: every call and event crosses IPC to the main process. */
export const core: CoreApi & CoreEvents = {
  listSources: call('listSources'),
  addSource: call('addSource'),
  editSource: call('editSource'),
  duplicateSource: call('duplicateSource'),
  deleteSource: call('deleteSource'),
  moveSource: call('moveSource'),
  moveSourceGroup: call('moveSourceGroup'),
  listEnvironments: call('listEnvironments'),
  addEnvironment: call('addEnvironment'),
  editEnvironment: call('editEnvironment'),
  deleteEnvironment: call('deleteEnvironment'),
  connectionState: call('connectionState'),
  connect: call('connect'),
  testConnection: call('testConnection'),
  disconnect: call('disconnect'),
  trustHostKey: call('trustHostKey'),
  expand: call('expand'),
  openFile: call('openFile'),
  largeFileStatus: call('largeFileStatus'),
  readLargeFileLines: call('readLargeFileLines'),
  searchLargeFile: call('searchLargeFile'),
  cancelLargeFileSearch: call('cancelLargeFileSearch'),
  closeLargeFile: call('closeLargeFile'),
  cancelSaveCopy: call('cancelSaveCopy'),
  openLog: call('openLog'),
  readEarlierLog: call('readEarlierLog'),
  followLog: call('followLog'),
  openFileLog: call('openFileLog'),
  followFile: call('followFile'),
  followTopic: call('followTopic'),
  openCaughtMessage: call('openCaughtMessage'),
  closeTopicList: call('closeTopicList'),
  pauseFollow: call('pauseFollow'),
  resumeFollow: call('resumeFollow'),
  stopFollow: call('stopFollow'),
  rememberLastNLines: call('rememberLastNLines'),
  peekQueue: call('peekQueue'),
  peekDetails: call('peekDetails'),
  openMessage: call('openMessage'),
  decodePayload: call('decodePayload'),
  rememberFirstNMessages: call('rememberFirstNMessages'),
  listAwsProfiles: call('listAwsProfiles'),
  awsProfileRegion: call('awsProfileRegion'),
  listSshHosts: call('listSshHosts'),
  listKubeContexts: call('listKubeContexts'),
  listKubeNamespaces: call('listKubeNamespaces'),
  listKubeWorkloads: call('listKubeWorkloads'),
  listDockerContexts: call('listDockerContexts'),
  platform: call('platform'),
  getSettings: call('getSettings'),
  updateSettings: call('updateSettings'),
  onSettingsChanged: (listener) => window.polyscope.onSettingsChanged(listener),
  onConnectionEvent: (listener) => window.polyscope.onConnectionEvent(listener),
  onFollowEvent: (listener) => window.polyscope.onFollowEvent(listener),
  onLargeFileEvent: (listener) => window.polyscope.onLargeFileEvent(listener),
  onLargeFileSearchEvent: (listener) => window.polyscope.onLargeFileSearchEvent(listener),
  onSaveCopyEvent: (listener) => window.polyscope.onSaveCopyEvent(listener)
}

/** A user-facing message for a failure the core reported, thrown or not. */
export const describeFailure = ({ code, message }: { code: CoreErrorCode; message: string }) =>
  t(`error.${code}`, { message })

/** A user-facing message for anything a core call threw. */
export function describeError(error: unknown): string {
  if (error instanceof CoreCallError) return describeFailure(error)
  return describeFailure({ code: 'UNKNOWN', message: error instanceof Error ? error.message : String(error) })
}
