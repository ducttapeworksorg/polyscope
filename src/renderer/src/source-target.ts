import type { SourceInfo } from '@shared/core-api'

/**
 * Where a Source points, as a string that changes whenever anything but its name, label, secrets, saved Topic
 * Subscriptions (what they caught is worth keeping as one is saved) or remembered view choices does: a Source whose target changed is a different place, with nothing loaded from the old one carrying over.
 */
export function targetOf(source: SourceInfo) {
  const { id: _, name: __, environmentId: ___, lastNLines: _____, firstNMessages: ______, ...settings } = source
  // Whether a secret is stored (`secretKeySet`, `passwordSet`…) isn't where it points.
  return JSON.stringify(Object.entries(settings).filter(([key]) => !key.endsWith('Set') && key !== 'topics').sort())
}
