// Fails if Solace's client, whose licence doesn't let Polyscope hand it on (ADR 0013), is in what's built: run after each
// build with the folders it wrote. It's a dev dependency, for the tests, so an import of it by mistake would be bundled.
// It looks for text only the library holds, in what each of its files leaves in a bundle, minified or not: its name alone
// would find Polyscope's own check that a copy is the library.

import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const markers = ['QueueBrowserEventName_', 'Invalid smf version in smf header', 'solclientjs-exports', 'Solace Messaging API for JavaScript']
const folders = process.argv.slice(2)
if (!folders.length) throw new Error('Usage: check-bundles.mts <folder>…')

const problems: string[] = []
for (const folder of folders) {
  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
  // A build that wrote elsewhere would pass unseen.
  if (!files.length) problems.push(`${folder} is empty: nothing was checked`)
  for (const { parentPath, name } of files) {
    const path = join(parentPath, name)
    const content = readFileSync(path)
    const marker = markers.find((marker) => content.includes(marker))
    if (marker) problems.push(`${path} holds solclientjs (“${marker}”)`)
  }
}

// What the app depends on is packaged beside its bundles, as it is.
const { dependencies = {} } = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', 'package.json'), 'utf8')) as { dependencies?: Record<string, string> }
if ('solclientjs' in dependencies) problems.push('package.json has solclientjs among its dependencies, which are packaged: it may only be a dev dependency')

if (problems.length) {
  console.error(`Solace’s client can’t be shipped with Polyscope (ADR 0013):\n${problems.map((problem) => `- ${problem}`).join('\n')}`)
  process.exit(1)
}
