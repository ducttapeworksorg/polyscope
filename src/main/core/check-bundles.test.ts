import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { realSolclient } from './solace-test-broker'

const guard = join(__dirname, '..', '..', '..', 'scripts', 'check-bundles.mts')
const check = (...folders: string[]) => spawnSync(process.execPath, [guard, ...folders], { encoding: 'utf8' })

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'polyscope-bundles-'))
  await mkdir(join(dir, 'main'))
  // As Polyscope's own check for the library names it.
  await writeFile(join(dir, 'main', 'index.js'), "String(Version.summary).startsWith('SolclientJS'); name !== 'solclientjs'")
})
afterEach(() => rm(dir, { recursive: true, force: true }))

it('passes bundles without Solace’s client, though they name it', () => {
  expect(check(dir)).toMatchObject({ status: 0, stderr: '' })
})

it.each(['solclientjs-exports.js', 'solclientjs.js', 'solclientjs-full.js', 'solclientjs-debug.js'])('fails one with its %s, however deep and whatever it’s called', async (file) => {
  await mkdir(join(dir, 'main', 'chunks'))
  await copyFile(join(realSolclient, 'lib', file), join(dir, 'main', 'chunks', 'a1b2.js'))
  expect(check(dir)).toMatchObject({ status: 1, stderr: expect.stringContaining('a1b2.js') })
})

it('fails when there’s nothing to check', async () => {
  await mkdir(join(dir, 'empty'))
  expect(check(join(dir, 'empty')).status).toBe(1)
})
