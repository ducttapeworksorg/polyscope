import { useEffect, useRef, useState } from 'react'
import { messageDetailsLimit, messagePathOf, type EntryNode, type LastNLines, type LogStreamNode, type OpenLogOptions, type OpenOptions, type QueueNode, type SourceInfo, type SourcePath, type TopicNode } from '@shared/core-api'
import { core, CoreCallError, describeError } from '../core-client'
import { createFollowFeed } from '../follow-feed'
import type { LogLevel } from '../log-level'
import { shortId } from '../message-properties'
import { targetOf } from '../source-target'
import { sinceTimeOf, type SinceChoice } from '../since'
import {
  activateTab,
  addCaughtMessages,
  addEarlierLines,
  addMessageDetails,
  addPeekedPage,
  dropEarlier,
  earlierOf,
  activePaneOf,
  activeTabOf,
  emptyWorkspace,
  endFollow,
  endTopicFollow,
  findTab,
  followIdsOf,
  followTopicAgain,
  isLog,
  isSameMessage,
  largeFileIdsOf,
  reviseTabs,
  logShownBy,
  logToShow,
  markLogStreamGone,
  markMessageGone,
  markPodGone,
  noteRestart,
  noteSlowed,
  offersPodEvents,
  openTab,
  openToSide,
  pinTab,
  reopenLogTab,
  reopenTab,
  setLogView,
  setOpenAs,
  showPayload,
  toggleLevel as toggleTabLevel,
  topicListIdsOf,
  topicListOf,
  topicFollowIdsOf,
  type LogFailed,
  type LogShown,
  type LogTooLarge,
  type ShownAs,
  type TabContent,
  type Workspace
} from '../workspace'
import type { MessageListPlace } from './MessageGrid'
import { nodeKey } from './SourceTree'

interface Options {
  /** A Source's settings were changed from a tab (its "Last N lines"); the caller reloads the Sources. */
  onSourcesChanged(): Promise<void>
}

/** How a file or Log Stream is opened: pinned, or as the preview tab; in the active Pane, or to the side. */
interface OpenInTabOptions {
  pinned?: boolean
  /** Opens it in a new Pane beside the active one, or in the other Pane if there's no room for one. */
  toSide?: boolean
}

/** Whether two versions of a Source point at the same place, whatever they are called. */
const sameTarget = (a: SourceInfo, b: SourceInfo) => targetOf(a) === targetOf(b)

/**
 * The open tabs and what each shows: opening files and Log Streams into them, Following, and their
 * toolbars' actions. A Follow or Large File no tab has any more is stopped or let go.
 */
export function useTabs({ onSourcesChanged }: Options) {
  const [workspace, setWorkspace] = useState<Workspace>(emptyWorkspace)
  // As last rendered, for what a call finds changed once it's answered.
  const latestWorkspace = useRef(workspace)
  latestWorkspace.current = workspace
  // Where each Queue's or Topic Subscription's Message list was left, by tab, so coming back from a Message finds it there, in whichever Pane.
  const messageListPlaces = useRef(new Map<string, MessageListPlace>())
  // Files and logs being opened, by tab key, so a double-click's second click waits for the first instead of reading again.
  const pendingOpens = useRef(new Map<string, Promise<TabContent>>())
  // The file asked for last; a slower read of one asked for earlier doesn't take over from it.
  const latestOpen = useRef<string | null>(null)
  // The fetch of a log tab's lines, or Peek of a Queue's Messages, asked for last, by tab key.
  const latestFetch = useRef(new Map<string, object>())
  /** Notes a tab's fetch as its latest, giving whether it still is. */
  const startFetch = (key: string) => {
    const fetch = {}
    latestFetch.current.set(key, fetch)
    return () => latestFetch.current.get(key) === fetch
  }
  const [opening, setOpening] = useState<string | null>(null)
  const [openError, setOpenError] = useState<string | null>(null)
  // Hands each Follow's new lines to the log view showing it; made once, as it's subscribed for good.
  const [followFeed] = useState(() => createFollowFeed(core.onFollowEvent))
  // How many lines each followed log's view holds, by Follow, once lines have been added.
  const [followedLineCounts, setFollowedLineCounts] = useState<ReadonlyMap<string, number>>(new Map())
  const pendingLineCounts = useRef(new Map<string, number>())
  // The Follows the tabs had when last rendered, to stop those they no longer have.
  const shownFollows = useRef(new Set<string>())
  // Likewise the Large Files, to close those they no longer have.
  const shownLargeFiles = useRef(new Set<string>())

  // And the lists of caught Messages, to close those they no longer have.
  const shownTopicLists = useRef(new Set<string>())
  // The Follows whose caught Messages go to their tabs' lists, and the tabs whose Topic Subscription is being Followed again.
  const listedFollows = useRef(new Set<string>())
  const followingAgain = useRef(new Set<string>())

  const activeTab = activeTabOf(workspace)

  // A Follow that ends by itself (its container finished or is gone, its Source disconnected…) leaves its tab showing
  // what it got. One whose container restarts lets its tab switch to the Previous Log. One slowed down says so.
  useEffect(
    () =>
      core.onFollowEvent((event) => {
        if (event.kind === 'ended') setWorkspace((ws) => endFollow(ws, event.followId, event.reason))
        if (event.kind === 'restarted') setWorkspace((ws) => noteRestart(ws, event.followId))
        if (event.kind === 'slowed') setWorkspace((ws) => noteSlowed(ws, event.followId, event.slowed))
      }),
    []
  )

  // What a Followed Topic Subscription catches goes to its tab's list, whether or not the tab is shown, and so does a mark where it ends by itself.
  useEffect(() => {
    for (const followId of topicFollowIdsOf(workspace)) {
      if (listedFollows.current.has(followId)) continue
      listedFollows.current.add(followId)
      followFeed.attach(followId, (update) => {
        if (update.kind === 'messages') setWorkspace((ws) => addCaughtMessages(ws, followId, update.messages, update.oldestKept))
        if (update.kind === 'ended') setWorkspace((ws) => endTopicFollow(ws, followId, update.reason === 'connectionLost' ? 'connectionLost' : 'disconnected', Date.now()))
      })
    }
  }, [workspace, followFeed])

  // A Follow no tab has any more (its tab closed, turned off, replaced on reopening) is stopped.
  useEffect(() => {
    const current = followIdsOf(workspace)
    for (const followId of shownFollows.current) {
      if (current.has(followId)) continue
      void core.stopFollow(followId).catch(() => undefined)
      followFeed.forget(followId)
      setFollowedLineCounts((counts) => {
        const next = new Map(counts)
        next.delete(followId)
        return next
      })
    }
    shownFollows.current = current
  }, [workspace, followFeed])

  // A Large File no tab has any more (its tab closed, or reopened as another) is let go, stopping its caching.
  useEffect(() => {
    const current = largeFileIdsOf(workspace)
    for (const largeFileId of shownLargeFiles.current) {
      if (!current.has(largeFileId)) void core.closeLargeFile(largeFileId).catch(() => undefined)
    }
    shownLargeFiles.current = current
  }, [workspace])

  // A list of caught Messages no tab has any more is let go.
  useEffect(() => {
    const current = topicListIdsOf(workspace)
    for (const topicListId of shownTopicLists.current) {
      if (!current.has(topicListId)) void core.closeTopicList(topicListId).catch(() => undefined)
    }
    shownTopicLists.current = current
  }, [workspace])

  /** Tabs follow a rename of their Source, but close when it's deleted or now points somewhere else. */
  const sourcesReloaded = (sources: SourceInfo[]) => {
    const byId = new Map(sources.map((s) => [s.id, s]))
    // If a Pane's active tab closed along with its Source, its first remaining tab takes over.
    setWorkspace((prev) =>
      reviseTabs(prev, (tab) => {
        const source = byId.get(tab.source.id)
        return source && sameTarget(source, tab.source) ? { ...tab, source } : undefined
      })
    )
  }

  /** Notes how many lines a followed log's view holds, at most once a frame. */
  const noteLineCount = (followId: string, count: number) => {
    const pending = pendingLineCounts.current
    if (!pending.size) {
      requestAnimationFrame(() => {
        const counts = [...pending]
        pending.clear()
        setFollowedLineCounts((prev) => new Map([...prev, ...counts]))
      })
    }
    pending.set(followId, count)
  }

  /** Reads a file or log to open it, sharing the read with any other click opening the same one meanwhile. */
  const readForOpening = (key: string, read: () => Promise<TabContent>) => {
    let pending = pendingOpens.current.get(key)
    if (!pending) {
      pending = read().finally(() => pendingOpens.current.delete(key))
      pendingOpens.current.set(key, pending)
    }
    return pending
  }

  /**
   * Fetches a container's log (or, as `options` asks, its Previous Log), or a file's last lines, and Follows it when `following`.
   * When all of it is asked for but it's over the Large File threshold, the tab says so instead of showing
   * it, until the user goes ahead or picks fewer lines.
   */
  const readLog = async (sourceId: string, log: Omit<LogTooLarge, 'view'>, options: OpenLogOptions = {}, following = false): Promise<TabContent> => {
    const { of, path } = log
    try {
      if (of === 'logStream') return await (following ? core.followLog(sourceId, path, options) : core.openLog(sourceId, path, options))
      // A file's lines have no timestamps to show, nor a Previous Log, nor a Since.
      const { timestamps: _, previous: __, since: ___, ...fileOptions } = options
      return await (following ? core.followFile(sourceId, path, fileOptions) : core.openFileLog(sourceId, path, fileOptions))
    } catch (error) {
      if (!(error instanceof CoreCallError) || error.code !== 'LOG_TOO_LARGE') throw error
      return { view: 'logTooLarge', ...log }
    }
  }

  const openFile = (source: SourceInfo, node: Pick<EntryNode, 'path' | 'name'>, options?: OpenInTabOptions) =>
    openInTab(source, node, options, () => core.openFile(source.id, node.path))

  /** Opens a Log Stream Following it, as it's live. */
  const openLog = (source: SourceInfo, node: Pick<LogStreamNode, 'path' | 'name'>, options?: OpenInTabOptions) =>
    openInTab(source, node, options, () => readLog(source.id, { of: 'logStream', path: node.path, name: node.name, previous: false }, {}, true))

  /** Opens a Queue, Peeking its first Messages. */
  const openQueue = (source: SourceInfo, node: Pick<QueueNode, 'path' | 'name'>, options?: OpenInTabOptions) =>
    openInTab(source, node, options, () => core.peekQueue(source.id, node.path))

  /** Opens a Topic Subscription, saved or not, Following it: again, adding to its list, if it's open but its Follow has stopped. */
  const openTopic = async (source: SourceInfo, node: Pick<TopicNode, 'path' | 'name'>, options?: OpenInTabOptions) => {
    const key = nodeKey(source.id, node.path)
    const shown = findTab(workspace, key)
    await openInTab(source, node, options, async () => topicListOf(await core.followTopic(source.id, node.path)))
    if (shown && !shown.follow) await toggleTopicFollow(key)
  }

  /** Opens a Message the Topic Subscription a tab lists caught, pinning that tab, as the Messages it lists can't be got again. */
  const openCaughtMessage = async (listKey: string, messageId: string) => {
    const list = findTab(workspace, listKey)
    if (list?.file.view !== 'topic') return
    const { topicListId, path, name } = list.file
    setWorkspace((ws) => pinTab(ws, listKey))
    await openCaughtMessageIn(list.source, topicListId, messageId, { path, name })
  }

  /** Opens a Message from a list of those the Topic Subscription `topic` caught, whether or not a tab here lists it: in a tab of its own every time. */
  const openCaughtMessageIn = (source: SourceInfo, topicListId: string, messageId: string, topic: Pick<TopicNode, 'path' | 'name'>) =>
    openInTab(source, { path: `${topic.path}#${crypto.randomUUID()}`, name: topic.name }, { pinned: true }, () => core.openCaughtMessage(topicListId, messageId))

  /** Opens a Message of the Queue a tab lists, pinning that tab, as opening from it is working with it. */
  const openMessage = async (listKey: string, messageId: string, options?: OpenInTabOptions) => {
    const list = findTab(workspace, listKey)
    if (list?.file.view !== 'messages') return
    const { source, file } = list
    setWorkspace((ws) => pinTab(ws, listKey))
    await openMessageOn(source, file.path, messageId, options)
  }

  /** Opens a Message on the Queue at `queuePath`, whether or not a tab lists it. */
  const openMessageOn = (source: SourceInfo, queuePath: SourcePath, messageId: string, options?: OpenInTabOptions) =>
    openInTab(source, { path: messagePathOf(queuePath, messageId), name: shortId(messageId) }, options, () => core.openMessage(source.id, queuePath, messageId))

  /**
   * Follows a file in a log view, starting from its last lines: in its tab, if it's open (in the editor
   * or not), or else in a new one. Either way the tab is pinned, as following is working with it.
   */
  const followFile = (source: SourceInfo, node: { path: string; name: string }) => {
    const key = nodeKey(source.id, node.path)
    if (!findTab(workspace, key)) {
      const read = () => readLog(source.id, { of: 'file', path: node.path, name: node.name, previous: false }, {}, true)
      return openInTab(source, node, { pinned: true }, read)
    }
    setWorkspace((ws) => activateTab(ws, key))
    return reopenLog(key, {}, true)
  }

  const openInTab = async (
    source: SourceInfo,
    node: { path: string; name: string },
    { pinned = false, toSide = false }: OpenInTabOptions = {},
    read: () => Promise<TabContent>
  ) => {
    const openWhere = toSide ? openToSide : openTab
    const key = nodeKey(source.id, node.path)
    setOpenError(null)
    latestOpen.current = key
    const open = findTab(workspace, key)
    if (open) return setWorkspace((ws) => openWhere(ws, open, { pinned }))
    setOpening(node.name)
    try {
      const file = await readForOpening(key, read)
      if (latestOpen.current === key) setWorkspace((ws) => openWhere(ws, { key, source, file }, { pinned }))
      // Overtaken: its list is shown nowhere.
      else if (file.view === 'topic') void core.closeTopicList(file.topicListId).catch(() => undefined)
    } catch (error) {
      if (latestOpen.current === key) setOpenError(describeError(error))
    } finally {
      if (latestOpen.current === key) setOpening(null)
    }
  }

  /**
   * Reads a tab's file again, `openAs` the way asked (another encoding, as hex), or by default the
   * way it was read last. That counts as working with the tab, so it's pinned rather than left for
   * the next preview.
   */
  const reopenTabAs = async (key: string, openAs?: OpenOptions) => {
    const tab = findTab(workspace, key)
    if (!tab) return
    if (isLog(tab.file)) return reopenLog(key)
    if (tab.file.view === 'messages') return peekAgain(key)
    // It's live, and what it caught can't be got again.
    if (tab.file.view === 'topic') return
    if (tab.file.view === 'message') {
      if (!openAs) return readMessageAgain(key)
      const pretty = tab.openAs?.pretty
      return showMessageAs(key, { ...openAs, ...(pretty && { pretty }) })
    }
    const options = openAs ?? tab.openAs ?? {}
    setOpenError(null)
    setWorkspace((ws) => pinTab(ws, key))
    try {
      const file = await core.openFile(tab.source.id, tab.file.path, options)
      setWorkspace((ws) => reopenTab(ws, key, file, options))
    } catch (error) {
      // Replaced, say by a rollout: the tab keeps what it last read, saying where that came from.
      if (error instanceof CoreCallError && error.code === 'POD_GONE') {
        setWorkspace((ws) => markPodGone(ws, key, tab.file.path.split('/')[0]!))
      } else setOpenError(describeError(error))
    }
  }

  /**
   * Fetches a log tab's lines again: as many as `options` asks for, or else as many as it shows, with or
   * without timestamps likewise, of the container's current log, its Previous Log or its pod's Events as `show`
   * asks or else as it shows, and since the time
   * `options` asks for (any time, if it says `since: undefined`) or else the tab's Since. Following
   * goes on (from the new lines) if it was, unless `following` says otherwise. A file open in the editor moves
   * to a log view, with its Source's "Last N lines". Pins the tab.
   */
  const reopenLog = async (key: string, options: Omit<OpenLogOptions, 'previous'> = {}, following?: boolean, show?: LogShown) => {
    const tab = findTab(workspace, key)
    if (!tab) return
    const { file } = tab
    const wasShowing = logShownBy(tab)
    const showing = show ?? wasShowing
    const { podEventsOf, ...target } = logToShow(tab, showing)
    const { previous } = target
    const log = { of: isLog(file) ? file.of : ('file' as const), ...target }
    const shown = file.view === 'log' || file.view === 'logFailed' ? file.lastNLines : file.view === 'logTooLarge' ? 'all' : undefined
    const timestamps = (file.view === 'log' || file.view === 'logFailed') && file.timestamps
    const since = 'since' in options ? options.since : tab.since && sinceTimeOf(tab.since)
    // Only the latest fetch for a tab lands: picking 1K then 50K quickly must end on 50K, whichever answers first.
    const isLatest = startFetch(key)
    setOpenError(null)
    setWorkspace((ws) => pinTab(ws, key))
    const lines = shown === undefined ? {} : { lastNLines: shown }
    try {
      // A current log that failed to read had its Follow stopped; read again, it's Followed as when first opened.
      const retrying = file.view === 'logFailed' && !previous
      const { since: _, ...rest } = options
      const asked = { ...lines, timestamps, ...rest, previous, ...(since !== undefined && { since }) }
      const read = await readLog(tab.source.id, log, asked, following ?? (Boolean(tab.follow) || retrying))
      if (isLatest()) setWorkspace((ws) => reopenLogTab(ws, key, read, podEventsOf))
      // Overtaken by a later fetch: its Follow is shown nowhere.
      else if ('followId' in read) void core.stopFollow(read.followId).catch(() => undefined)
    } catch (error) {
      if (!isLatest()) return
      // Removed, say a container: the tab keeps what it last read, saying it's gone; unless it was switching to another
      // of its views, which then says why it can't.
      if (error instanceof CoreCallError && error.code === 'NOT_FOUND' && log.of === 'logStream' && isLog(file) && file.view === 'log' && showing === wasShowing) {
        return setWorkspace((ws) => markLogStreamGone(ws, key))
      }
      // Switching to or from the Previous Log or the pod's Events, or trying again after failing to: the tab says why,
      // and can switch back.
      const failsInTab = log.of === 'logStream' && (showing !== wasShowing || file.view === 'logFailed')
      if (!failsInTab) return setOpenError(describeError(error))
      const failed: LogFailed = { view: 'logFailed', of: 'logStream', path: log.path, name: log.name, previous, lastNLines: shown ?? 'all', timestamps, message: describeError(error) }
      setWorkspace((ws) => reopenLogTab(ws, key, failed, podEventsOf))
    }
  }

  /** Shows a Message's payload another way (in another encoding, pretty-printed), from what was Peeked: its broker isn't asked again. */
  const showMessageAs = async (key: string, { encoding, pretty }: ShownAs) => {
    const file = findTab(workspace, key)?.file
    if (file?.view !== 'message' || file.payload.state === 'unreadable') return
    const { bytes, contentType } = file.payload
    // Apart from reading it again, which goes on, and is then shown this way.
    const isLatest = startFetch(`${key} shown as`)
    setOpenError(null)
    setWorkspace((ws) => setOpenAs(ws, key, { ...(encoding && { encoding }), ...(pretty && { pretty }) }))
    try {
      const payload = await core.decodePayload({ bytes, ...(contentType !== undefined && { contentType }) }, encoding, { pretty: pretty ?? false })
      if (isLatest()) setWorkspace((ws) => showPayload(ws, key, payload))
    } catch (error) {
      if (isLatest()) setOpenError(describeError(error))
    }
  }

  /** Pretty-prints a Message's payload, or shows it as it came again. */
  const togglePretty = (key: string) => {
    const tab = findTab(workspace, key)
    if (tab) void showMessageAs(key, { ...tab.openAs, pretty: !tab.openAs?.pretty })
  }

  /** Peeks a tab's Message again, pinning the tab: once it has left its Queue, the tab keeps what it shows and says so. */
  const readMessageAgain = async (key: string) => {
    const tab = findTab(workspace, key)
    if (tab?.file.view !== 'message') return
    const { queuePath, name } = tab.file
    // One a Topic Subscription caught isn't anywhere to be Peeked again.
    if (queuePath === undefined) return
    const shown = tab.file
    const isLatest = startFetch(key)
    setOpenError(null)
    setWorkspace((ws) => pinTab(ws, key))
    try {
      const file = await core.openMessage(tab.source.id, queuePath, name)
      if (!isLatest()) return
      if (!isSameMessage(shown, file)) return setWorkspace((ws) => markMessageGone(ws, key))
      // The way picked by now, which may have been while it was read, or while it was being shown that way.
      const picked = () => findTab(latestWorkspace.current, key)?.openAs
      let openAs: ShownAs | undefined
      let { payload } = file
      do {
        openAs = picked()
        const { encoding, pretty = false } = openAs ?? {}
        payload = (encoding || pretty) && file.payload.state !== 'unreadable' ? await core.decodePayload(file.payload, encoding, { pretty }) : file.payload
      } while (isLatest() && picked() !== openAs)
      if (isLatest()) setWorkspace((ws) => reopenTab(ws, key, { ...file, payload }, openAs))
    } catch (error) {
      if (!isLatest()) return
      if (error instanceof CoreCallError && error.code === 'MESSAGE_GONE') setWorkspace((ws) => markMessageGone(ws, key))
      else setOpenError(describeError(error))
    }
  }

  /** Peeks a Queue's tab's first Messages again, as they are now: as many as asked for, or else as it was Peeked with. Pins the tab. */
  const peekAgain = async (key: string, firstNMessages?: number) => {
    const tab = findTab(workspace, key)
    if (tab?.file.view !== 'messages') return
    const { path, firstNMessages: shown } = tab.file
    // Only the latest Peek for a tab lands, as with a log's lines.
    const isLatest = startFetch(key)
    setOpenError(null)
    setWorkspace((ws) => pinTab(ws, key))
    try {
      const peeked = await core.peekQueue(tab.source.id, path, { firstNMessages: firstNMessages ?? shown })
      if (isLatest()) setWorkspace((ws) => reopenTab(ws, key, peeked))
    } catch (error) {
      if (isLatest()) setOpenError(describeError(error))
    }
  }

  /** Shows another number of a Queue's first Messages, and remembers it for the tab's Source. */
  const changeFirstNMessages = async (key: string, firstNMessages: number) => {
    const tab = findTab(workspace, key)
    if (!tab) return
    await Promise.all([
      peekAgain(key, firstNMessages),
      core.rememberFirstNMessages(tab.source.id, firstNMessages).then(onSourcesChanged, (error) => setOpenError(describeError(error)))
    ])
  }

  /** Peeks the Messages after those a Queue's tab shows, as many as it was Peeked with, and shows them below. */
  const loadMoreMessages = async (key: string) => {
    const tab = findTab(workspace, key)
    if (tab?.file.view !== 'messages' || tab.file.cursor === undefined) return
    const { path, firstNMessages, cursor } = tab.file
    setOpenError(null)
    try {
      const page = await core.peekQueue(tab.source.id, path, { firstNMessages, cursor })
      setWorkspace((ws) => addPeekedPage(ws, key, cursor, page))
    } catch (error) {
      setOpenError(describeError(error))
    }
  }

  /** Reads the details of Messages a Queue's tab shows without them, by ID; whether it could. */
  const loadMessageDetails = async (key: string, messageIds: string[]) => {
    const tab = findTab(workspace, key)
    if (tab?.file.view !== 'messages') return false
    const { path } = tab.file
    try {
      for (let from = 0; from < messageIds.length; from += messageDetailsLimit) {
        const ids = messageIds.slice(from, from + messageDetailsLimit)
        const details = await core.peekDetails(tab.source.id, path, ids)
        setWorkspace((ws) => addMessageDetails(ws, key, new Map(ids.map((id, i) => [id, details[i]!]))))
      }
      return true
    } catch (error) {
      setOpenError(describeError(error))
      return false
    }
  }

  /** Shows another number of a log tab's last lines, and remembers it for the tab's Source. */
  const changeLastNLines = async (key: string, lastNLines: LastNLines) => {
    const tab = findTab(workspace, key)
    if (!tab) return
    await Promise.all([
      reopenLog(key, { lastNLines }),
      core.rememberLastNLines(tab.source.id, lastNLines).then(onSourcesChanged, (error) => setOpenError(describeError(error)))
    ])
  }

  /** Shows a log tab's lines since another time, or from any time; a new tab starts at any time, so it isn't remembered. */
  const changeSince = (key: string, since: SinceChoice | undefined) => {
    if (!findTab(workspace, key)) return
    setWorkspace((ws) => setLogView(ws, key, { since }))
    return reopenLog(key, { since: since && sinceTimeOf(since) })
  }

  /** Follows a tab's file in a log view. */
  const followTab = (key: string) => {
    const tab = findTab(workspace, key)
    if (tab) void followFile(tab.source, tab.file)
  }

  /** Stops a tab's Topic Subscription's Follow, marking where in its list, or Follows it again, adding to the list. */
  const toggleTopicFollow = async (key: string) => {
    const tab = findTab(workspace, key)
    if (tab?.file.view !== 'topic') return
    const { source, follow, file } = tab
    setOpenError(null)
    if (follow) {
      // It first tells of what it had caught, held back or not.
      await core.stopFollow(follow.followId).catch(() => undefined)
      return setWorkspace((ws) => endTopicFollow(ws, follow.followId, 'stopped', Date.now()))
    }
    if (followingAgain.current.has(key)) return
    followingAgain.current.add(key)
    try {
      const followed = await core.followTopic(source.id, file.path, { topicListId: file.topicListId })
      // Closed meanwhile, even if opened again since, with another list: its own was let go of, so what this started isn't shown anywhere.
      const now = findTab(latestWorkspace.current, key)?.file
      if (now?.view !== 'topic' || now.topicListId !== file.topicListId) return void core.closeTopicList(followed.topicListId).catch(() => undefined)
      setWorkspace((ws) => followTopicAgain(ws, key, followed))
    } catch (error) {
      setOpenError(describeError(error))
    } finally {
      followingAgain.current.delete(key)
    }
  }

  /** Turns a tab's Follow on (fetching a log's lines afresh to follow on from) or off, keeping what it shows. */
  const toggleFollow = (key: string) => {
    const tab = findTab(workspace, key)
    if (tab?.file.view === 'topic') return void toggleTopicFollow(key)
    if (tab?.follow) setWorkspace((ws) => setLogView(ws, key, { follow: undefined }))
    else void reopenLog(key, {}, true)
  }

  /**
   * Switches a container's log tab to its Previous Log, which has ended so isn't followed, or back to its current
   * log, Following it as when first opened.
   */
  const togglePrevious = (key: string) => {
    const tab = findTab(workspace, key)
    if (!tab || !isLog(tab.file) || tab.file.of !== 'logStream') return
    const back = logShownBy(tab) === 'previous'
    void reopenLog(key, {}, back, back ? 'log' : 'previous')
  }

  /**
   * Switches a container's log tab, showing its log or its Previous Log, to its pod's Events, Following them, or back
   * to its current log, Following it as when first opened.
   */
  const togglePodEvents = (key: string) => {
    const tab = findTab(workspace, key)
    if (!tab || !offersPodEvents(tab)) return
    void reopenLog(key, {}, true, logShownBy(tab) === 'podEvents' ? 'log' : 'podEvents')
  }

  /** Pauses a tab's Follow, holding its new lines or Messages back, or resumes it, showing them. */
  const togglePause = (key: string) => {
    const follow = findTab(workspace, key)?.follow
    if (!follow) return
    const paused = !follow.paused
    void (paused ? core.pauseFollow(follow.followId) : core.resumeFollow(follow.followId)).catch((error) => setOpenError(describeError(error)))
    setWorkspace((ws) => setLogView(ws, key, { follow: { ...follow, paused } }))
  }

  /** Fetches a log tab's lines again, with or without their timestamps. */
  const toggleTimestamps = (key: string) => {
    const file = findTab(workspace, key)?.file
    if (file?.view === 'log') void reopenLog(key, { timestamps: !file.timestamps })
  }

  /** Shows a log tab's timestamps in UTC, or in local time again; the viewer reformats the lines it has. */
  const toggleUtc = (key: string) => {
    const tab = findTab(workspace, key)
    if (tab) setWorkspace((ws) => setLogView(ws, key, { utc: !tab.utc }))
  }

  /** Reads as many lines as a log tab shows from before its first, and shows them above it. */
  const loadEarlier = async (key: string) => {
    const tab = findTab(workspace, key)
    const earlier = tab && earlierOf(tab)
    if (!tab || earlier === undefined || tab.file.view !== 'log' || tab.file.lastNLines === 'all') return
    const { path, lastNLines, timestamps } = tab.file
    setOpenError(null)
    try {
      const read = await core.readEarlierLog(tab.source.id, path, { earlier, lines: lastNLines, timestamps })
      setWorkspace((ws) => addEarlierLines(ws, key, earlier, read))
    } catch (error) {
      // Removed, say a log group: the tab keeps what it read, saying it's gone, as when reading it again.
      if (error instanceof CoreCallError && error.code === 'NOT_FOUND') return setWorkspace((ws) => markLogStreamGone(ws, key))
      setOpenError(describeError(error))
    }
  }

  /** Notes that a log tab's Follow dropped its first lines, which leaves it reading no further back. */
  const noteDroppedLines = (key: string) => {
    const tab = findTab(workspace, key)
    if (tab && earlierOf(tab) !== undefined) setWorkspace((ws) => dropEarlier(ws, key))
  }

  /** Hides a Log Level in a log view, or shows it again. */
  const toggleLevel = (key: string, level: LogLevel) => setWorkspace((ws) => toggleTabLevel(ws, key, level))

  /** Wraps a log tab's (or an open file's) long lines, or stops wrapping them. */
  const toggleWrap = (key: string) => {
    const tab = findTab(workspace, key)
    if (tab) setWorkspace((ws) => setLogView(ws, key, { wrap: !tab.wrap }))
  }

  return {
    workspace,
    setWorkspace,
    /** The active Pane's tabs. */
    tabs: activePaneOf(workspace).tabs,
    activeTab,
    /** The name of the file or log being opened, if any. */
    opening,
    openError,
    followFeed,
    followedLineCounts,
    noteLineCount,
    sourcesReloaded,
    openFile,
    openLog,
    openQueue,
    openTopic,
    openCaughtMessage,
    openCaughtMessageIn,
    openMessage,
    openMessageOn,
    messageListPlaces: messageListPlaces.current,
    followFile,
    followTab,
    reopenTabAs,
    reopenLog,
    changeLastNLines,
    changeFirstNMessages,
    loadMoreMessages,
    loadMessageDetails,
    changeSince,
    toggleFollow,
    togglePrevious,
    togglePodEvents,
    togglePause,
    toggleTimestamps,
    toggleUtc,
    toggleWrap,
    togglePretty,
    toggleLevel,
    loadEarlier,
    noteDroppedLines
  }
}

export type TabsModel = ReturnType<typeof useTabs>
