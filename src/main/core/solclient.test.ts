import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createCore } from './core'
import { realSolclient } from './solace-test-broker'
import { installTestSolclient } from './solclient-test-package'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'polyscope-solclient-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

/** A folder with a package in it: its package.json's `manifest`, and its code. */
async function packageIn(folder: string, manifest: object, code = '') {
  await mkdir(folder, { recursive: true })
  await Promise.all([writeFile(join(folder, 'package.json'), JSON.stringify(manifest)), writeFile(join(folder, 'index.js'), code)])
  return folder
}

describe('pointing Settings at solclientjs', () => {
  it('takes the folder npm i was run in, or the package’s own, and keeps it over a restart', async () => {
    const { folder, dir: own } = await installTestSolclient(join(dir, 'solace'), { queues: [] })
    const dataDir = join(dir, 'data')
    const core = createCore({ dataDir })

    expect(await core.updateSettings({ solclientjsPath: ` ${folder} ` })).toMatchObject({ solclientjsPath: folder })
    expect(await core.updateSettings({ solclientjsPath: own })).toMatchObject({ solclientjsPath: own })
    expect(await createCore({ dataDir }).getSettings()).toMatchObject({ solclientjsPath: own })
    expect(await core.updateSettings({ solclientjsPath: '' })).toMatchObject({ solclientjsPath: '' })
  })

  it('takes the real one', async () => {
    await expect(createCore().updateSettings({ solclientjsPath: realSolclient })).resolves.toMatchObject({ solclientjsPath: realSolclient })
  })

  it('refuses what isn’t one, saying so and keeping the path there was', async () => {
    const { folder } = await installTestSolclient(join(dir, 'solace'), { queues: [] })
    const core = createCore()
    await core.updateSettings({ solclientjsPath: folder })
    const refusal = async (solclientjsPath: string) => core.updateSettings({ solclientjsPath }).then(() => 'taken', ({ code, message }: { code: string; message: string }) => ({ code, message }))

    expect(await refusal(join(dir, 'nowhere'))).toEqual({ code: 'SOLACE_CLIENT_NOT_FOUND', message: join(dir, 'nowhere') })
    expect(await refusal(await packageIn(join(dir, 'react'), { name: 'react', version: '10.0.0' }))).toMatchObject({ code: 'SOLACE_CLIENT_WRONG', message: expect.stringContaining('holds react') })
    expect(await refusal(await packageIn(join(dir, 'fake'), { name: 'solclientjs', version: '10.1.0' }, 'module.exports = {}'))).toMatchObject({ code: 'SOLACE_CLIENT_WRONG' })
    expect(await refusal(await packageIn(join(dir, 'broken'), { name: 'solclientjs', version: '10.1.0' }, 'throw new Error("no good")'))).toMatchObject({
      code: 'SOLACE_CLIENT_WRONG',
      message: expect.stringContaining('no good')
    })
    expect(await refusal('relative/path')).toMatchObject({ code: 'INVALID_SETTINGS' })
    expect(await core.getSettings()).toMatchObject({ solclientjsPath: folder })
  })

  it('goes on using the copy it has loaded once that’s updated in place, until a restart', async () => {
    const { folder, dir: own } = await installTestSolclient(join(dir, 'solace'), { queues: [] })
    const core = createCore()
    await core.updateSettings({ solclientjsPath: folder })
    await writeFile(join(own, 'package.json'), JSON.stringify({ name: 'solclientjs', version: '10.19.0', main: './index.js' }))
    await expect(core.updateSettings({ solclientjsPath: own })).resolves.toMatchObject({ solclientjsPath: own })
  })

  it('refuses a version it doesn’t support without running any of its code', async () => {
    const ran = join(dir, 'ran')
    const old = await packageIn(join(dir, 'old'), { name: 'solclientjs', version: '9.0.0' }, `require('node:fs').writeFileSync(${JSON.stringify(ran)}, '')`)
    await expect(createCore().updateSettings({ solclientjsPath: old })).rejects.toMatchObject({ code: 'SOLACE_CLIENT_UNSUPPORTED', message: expect.stringContaining('9.0.0') })
    await expect(import('node:fs/promises').then(({ access }) => access(ran))).rejects.toThrow()
  })
})
