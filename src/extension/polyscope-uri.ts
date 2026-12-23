import { Uri } from 'vscode'
import { messageAt, type SourcePath } from '@shared/core-api'
import { shortId } from '../renderer/src/message-properties'

/** The URI scheme of files opened from Polyscope in VS Code's editor. */
export const polyscopeScheme = 'polyscope'

/**
 * What a `polyscope` URI's query says, as JSON: the Source's name, for the manifest's label formatter to describe
 * its tabs by (`${query.source}`), and whether it's a Log Stream's snapshot, or which Message it is, rather than a file.
 */
interface Query {
  source?: string
  log?: true
  /** The Message's whole ID. */
  message?: string
}

const queryOf = (uri: Uri): Query => {
  try {
    const query: unknown = JSON.parse(uri.query)
    return typeof query === 'object' && query !== null ? (query as Query) : {}
  } catch {
    return {}
  }
}

const withQuery = (uri: Uri, query: Query) => {
  const json = JSON.stringify(query)
  return json === '{}' ? uri : uri.with({ query: json })
}

const uriOf = (sourceId: string, path: SourcePath) => Uri.from({ scheme: polyscopeScheme, authority: sourceId, path: `/${path}` })

/**
 * A file of a Source as VS Code's editor sees it: `polyscope://<Source id>/<path in the Source>`, with the Source's
 * name in its query to label its tab by. A URI without the name still names the file.
 */
export const polyscopeUri = (sourceId: string, path: SourcePath, sourceName?: string) =>
  withQuery(uriOf(sourceId, path), { source: sourceName })

/** A snapshot of a Log Stream as VS Code's editor sees it: a file's URI, marked as a log's in its query. */
export const polyscopeLogUri = (sourceId: string, path: SourcePath, sourceName?: string) =>
  withQuery(uriOf(sourceId, path), { source: sourceName, log: true })

/**
 * A Message's payload as VS Code's editor sees it, given its path as messagePathOf gives it: under its Queue's path, named
 * by its ID cut short, as Polyscope's own tabs are, so its tab is too. Its query has the whole ID.
 */
export function polyscopeMessageUri(sourceId: string, path: SourcePath, sourceName?: string): Uri {
  const message = messageAt(path)
  if (!message) throw new Error(`Not a Message's path: ${path}`)
  const name = shortId(message.messageId).replaceAll('/', '_')
  return withQuery(uriOf(sourceId, `${message.queuePath}/${name}`), { source: sourceName, message: message.messageId })
}

/** What a `polyscope` URI names: a path in a Source, whether it's a log's snapshot, and if it's a Message, which, on the Queue at `path`. */
export function locationOf(uri: Uri): { sourceId: string; path: SourcePath; log: boolean; messageId?: string } {
  const { log, message } = queryOf(uri)
  const path = uri.path.replace(/^\/+/, '')
  const location = { sourceId: uri.authority, log: log === true }
  return typeof message === 'string' ? { ...location, path: path.slice(0, path.lastIndexOf('/')), messageId: message } : { ...location, path }
}
