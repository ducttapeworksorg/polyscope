import { Disposable, Hover, languages, MarkdownString, workspace, type TextDocument, type Uri } from 'vscode'
import type { OpenedMessage } from '@shared/core-api'
import { t } from '../renderer/src/i18n'
import { formatDateTimeInZone } from '../renderer/src/i18n/format'
import { propertiesShown, type PropertyShown } from '../renderer/src/message-properties'
import { polyscopeScheme } from './polyscope-uri'

/** What VS Code's editor shows of Messages beside their payloads. */
export interface MessageDocuments {
  /** Notes a Message as it was read for the document at `uri`. */
  noteRead(uri: Uri, message: OpenedMessage): void
  dispose(): void
}

/** What's kept of a Message for its document: all but its payload, which the document has. */
type Noted = Pick<OpenedMessage, 'properties' | 'peekedAt' | 'idShared'> & { language?: string }

/** A Message's properties, as Markdown; what its application wrote is shown as it is, never as Markdown. */
function hoverOf({ properties, peekedAt, idShared }: Noted): MarkdownString {
  const markdown = new MarkdownString()
  const list = (shown: PropertyShown[]) => {
    for (const { name, value } of shown) markdown.appendMarkdown('- **').appendText(name).appendMarkdown('**: ').appendText(value).appendMarkdown('\n')
  }
  const paragraph = (text: string) => markdown.appendMarkdown('\n\n').appendText(text).appendMarkdown('\n\n')
  // In the time zone of the machine the extension runs on, which under a remote may not be the user's: so named.
  list(propertiesShown(properties, formatDateTimeInZone))
  if (properties.userProperties?.length) {
    paragraph(t('message.userProperties'))
    list(properties.userProperties)
  }
  paragraph(t('message.peekedAt', { time: formatDateTimeInZone(peekedAt) }))
  if (idShared) paragraph(t('message.idShared'))
  return markdown
}

/**
 * Shows the properties of the Messages open in VS Code's editor when their payloads are hovered over, and highlights
 * payloads as what they are, which their names don't tell VS Code.
 */
export function registerMessageDocuments(): MessageDocuments {
  // Kept for the session: a document is closed and opened again as its language is set, and they're small.
  const noted = new Map<string, Noted>()

  /** Highlights a document as its payload's language, once each time it's read, so one picked by hand after that stays. */
  const highlight = (document: TextDocument) => {
    const message = noted.get(document.uri.toString())
    if (!message?.language) return
    const { language } = message
    delete message.language
    if (document.languageId !== language) void languages.setTextDocumentLanguage(document, language)
  }

  const registered = Disposable.from(
    workspace.onDidOpenTextDocument(highlight),
    languages.registerHoverProvider(
      { scheme: polyscopeScheme },
      {
        provideHover(document) {
          const message = noted.get(document.uri.toString())
          return message && new Hover(hoverOf(message))
        }
      }
    )
  )

  return {
    noteRead(uri, { properties, peekedAt, idShared, payload }) {
      noted.set(uri.toString(), { properties, peekedAt, ...(idShared && { idShared }), ...(payload.state === 'read' && { language: payload.language }) })
    },
    dispose: () => registered.dispose()
  }
}
