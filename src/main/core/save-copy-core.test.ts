import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MessageCopy, MessageProperties, SaveCopyEvent } from '@shared/core-api'
import { createCore, type Core } from './core'
import { largeFileReading } from './large-file'

let dir: string
let saves: string
let core: Core
let sourceId: string
let events: SaveCopyEvent[]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'polyscope-save-source-'))
  saves = await mkdtemp(join(tmpdir(), 'polyscope-saves-'))
  await mkdir(join(dir, 'logs'))
  core = createCore()
  sourceId = (await core.addSource({ type: 'local', name: 'Logs', rootPath: dir })).id
  await core.connect(sourceId)
  events = []
  core.onSaveCopyEvent((event) => events.push(event))
})

afterEach(async () => {
  await core.disconnect(sourceId)
  await rm(dir, { recursive: true, force: true })
  await rm(saves, { recursive: true, force: true })
})

/** The last status told of a save, once it's done. */
async function outcome(saveId: string) {
  await vi.waitFor(() => expect(events.find((e) => e.saveId === saveId && e.state !== 'saving')).toBeDefined(), { timeout: 10_000 })
  return events.findLast((e) => e.saveId === saveId)
}

describe('saving a copy of a file', () => {
  it('saves the file’s bytes where it was asked to, telling its progress under the id it returns', async () => {
    await writeFile(join(dir, 'logs', 'app.log'), 'INFO started\n')
    const target = join(saves, 'app.log')

    const { saveId, target: savedTo } = await core.saveCopy(sourceId, 'logs/app.log', target)

    expect(savedTo).toBe(target)
    expect(await outcome(saveId)).toEqual({ saveId, state: 'saved', savedBytes: 13 })
    expect(await readFile(target, 'utf8')).toBe('INFO started\n')
  })

  it('saves a compressed file as stored, not decompressed', async () => {
    const compressed = gzipSync('INFO started\n'.repeat(1000))
    await writeFile(join(dir, 'logs', 'app.log.gz'), compressed)
    const target = join(saves, 'app.log.gz')

    const { saveId } = await core.saveCopy(sourceId, 'logs/app.log.gz', target)

    expect(await outcome(saveId)).toMatchObject({ state: 'saved', savedBytes: compressed.length })
    expect((await readFile(target)).equals(compressed)).toBe(true)
  })

  it('stops a save when it’s cancelled, leaving nothing of it behind', async () => {
    await writeFile(join(dir, 'logs', 'big.log'), Buffer.alloc(20 * largeFileReading.cacheChunk, 'x'))

    const { saveId } = await core.saveCopy(sourceId, 'logs/big.log', join(saves, 'big.log'))
    await core.cancelSaveCopy(saveId)

    expect(await outcome(saveId)).toEqual({ saveId, state: 'cancelled' })
    expect(await readdir(saves)).toEqual([])
  })

  it('fails a save when its Source is disconnected meanwhile, leaving nothing of it behind', async () => {
    await writeFile(join(dir, 'logs', 'big.log'), Buffer.alloc(20 * largeFileReading.cacheChunk, 'x'))

    const { saveId } = await core.saveCopy(sourceId, 'logs/big.log', join(saves, 'big.log'))
    await core.disconnect(sourceId)

    expect(await outcome(saveId)).toMatchObject({ state: 'failed', code: 'SOURCE_DISCONNECTED' })
    expect(await readdir(saves)).toEqual([])
  })

  it('refuses to save a copy of a Local file over the file itself', async () => {
    await writeFile(join(dir, 'logs', 'app.log'), 'INFO started\n')

    await expect(core.saveCopy(sourceId, 'logs/app.log', join(dir, 'logs', 'app.log'))).rejects.toMatchObject({ code: 'SAVE_OVER_SOURCE' })
    expect(await readFile(join(dir, 'logs', 'app.log'), 'utf8')).toBe('INFO started\n')
  })

  it('refuses a place to save to that isn’t an absolute path', async () => {
    await writeFile(join(dir, 'logs', 'app.log'), 'x')
    await expect(core.saveCopy(sourceId, 'logs/app.log', 'app.log')).rejects.toMatchObject({ code: 'INVALID_PATH' })
  })

  it('refuses a file that isn’t there, and a Source that isn’t connected', async () => {
    await expect(core.saveCopy(sourceId, 'logs/missing.log', join(saves, 'missing.log'))).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(core.saveCopy(sourceId, 'logs', join(saves, 'logs'))).rejects.toMatchObject({ code: 'NOT_A_FILE' })
    await core.disconnect(sourceId)
    await expect(core.saveCopy(sourceId, 'logs/app.log', join(saves, 'app.log'))).rejects.toMatchObject({ code: 'SOURCE_DISCONNECTED' })
  })

  it('does nothing when cancelling a save that’s done or never was', async () => {
    await expect(core.cancelSaveCopy('no-such-save')).resolves.toBeUndefined()
  })
})

describe('saving a copy of a log', () => {
  it('saves the lines it’s given where it was asked to, telling how it went under the id it returns', async () => {
    const target = join(saves, 'app.log')
    const text = '2026-10-18T12:00:00Z INFO started\n2026-10-18T12:00:01Z INFO ready — ok\n'

    const { saveId, target: savedTo } = await core.saveLogCopy(text, target)

    expect(savedTo).toBe(target)
    expect(await outcome(saveId)).toEqual({ saveId, state: 'saved', savedBytes: Buffer.byteLength(text) })
    expect(await readFile(target, 'utf8')).toBe(text)
    expect(await readdir(saves)).toEqual(['app.log'])
  })

  it('saves an empty log as an empty file', async () => {
    const { saveId } = await core.saveLogCopy('', join(saves, 'empty.log'))

    expect(await outcome(saveId)).toMatchObject({ state: 'saved', savedBytes: 0 })
    expect(await readFile(join(saves, 'empty.log'), 'utf8')).toBe('')
  })

  it('refuses a place to save to that isn’t an absolute path', async () => {
    await expect(core.saveLogCopy('x', 'app.log')).rejects.toMatchObject({ code: 'INVALID_PATH' })
  })
})

describe('saving a copy of a Message', () => {
  const bytes = Uint8Array.from([0x7b, 0x20, 0x00, 0xff, 0x7d])
  const properties: MessageProperties = {
    id: 'order-1',
    correlationId: 'corr-1',
    priority: 7,
    time: Date.UTC(2026, 11, 1, 9, 5),
    expiresAt: 'never',
    userProperties: [{ name: 'tenant', value: 'eu-shop', type: 'string' }]
  }

  it('saves exactly its payload’s bytes, and nothing beside them unless asked', async () => {
    const target = join(saves, 'order-1.bin')

    const { saveId, target: savedTo } = await core.saveMessageCopy({ bytes: Buffer.from(bytes).toString('base64') }, target)

    expect(savedTo).toBe(target)
    expect(await outcome(saveId)).toEqual({ saveId, state: 'saved', savedBytes: 5 })
    expect(new Uint8Array(await readFile(target))).toEqual(bytes)
    expect(await readdir(saves)).toEqual(['order-1.bin'])
  })

  it('saves the payload of a Message shown pretty-printed as it came', async () => {
    const payload = '{"id":12345678901234567891}'
    const pretty = await core.decodePayload({ bytes: Buffer.from(payload).toString('base64') }, undefined, { pretty: true })
    expect(pretty).toMatchObject({ pretty: true })

    const { saveId } = await core.saveMessageCopy(pretty, join(saves, 'm.json'))

    await outcome(saveId)
    expect(await readFile(join(saves, 'm.json'), 'utf8')).toBe(payload)
  })

  it('saves its properties beside it when asked, with times anyone can read', async () => {
    const { saveId } = await core.saveMessageCopy({ bytes: '', properties: { ...properties, expiresAt: Date.UTC(2027, 0, 1) } }, join(saves, 'order-1.txt'))

    expect(await outcome(saveId)).toMatchObject({ state: 'saved', savedBytes: 0 })
    expect(await readFile(join(saves, 'order-1.txt'), 'utf8')).toBe('')
    expect(JSON.parse(await readFile(join(saves, 'order-1.txt.properties.json'), 'utf8'))).toEqual({
      ...properties,
      time: '2026-12-01T09:05:00.000Z',
      expiresAt: '2027-01-01T00:00:00.000Z'
    })
    expect((await readdir(saves)).sort()).toEqual(['order-1.txt', 'order-1.txt.properties.json'])
  })

  it('leaves neither behind when its properties can’t be saved', async () => {
    await mkdir(join(saves, 'order-1.txt.properties.json', 'in-the-way'), { recursive: true })
    await writeFile(join(saves, 'order-1.txt'), 'before')

    const { saveId } = await core.saveMessageCopy({ bytes: 'eA==', properties }, join(saves, 'order-1.txt'))

    expect(await outcome(saveId)).toMatchObject({ state: 'failed', code: 'SAVE_UNWRITABLE' })
    expect(await readFile(join(saves, 'order-1.txt'), 'utf8')).toBe('before')
    expect((await readdir(saves)).sort()).toEqual(['order-1.txt', 'order-1.txt.properties.json'])
  })

  it('keeps the properties saved before when the payload can’t be put in place', async () => {
    await mkdir(join(saves, 'order-1.txt', 'in-the-way'), { recursive: true })
    await writeFile(join(saves, 'order-1.txt.properties.json'), 'before')

    const { saveId } = await core.saveMessageCopy({ bytes: 'eA==', properties }, join(saves, 'order-1.txt'))

    expect(await outcome(saveId)).toMatchObject({ state: 'failed', code: 'SAVE_UNWRITABLE' })
    expect(await readFile(join(saves, 'order-1.txt.properties.json'), 'utf8')).toBe('before')
    expect((await readdir(saves)).sort()).toEqual(['order-1.txt', 'order-1.txt.properties.json'])
  })

  it('leaves a file where its properties would go alone, unless it’s replacing the copy too', async () => {
    await writeFile(join(saves, 'order-1.txt.properties.json'), 'before')
    const message = { bytes: 'eA==', properties }
    await expect(core.saveMessageCopy(message, join(saves, 'order-1.txt'))).rejects.toMatchObject({ code: 'SIDECAR_EXISTS', message: join(saves, 'order-1.txt.properties.json') })
    expect(await readFile(join(saves, 'order-1.txt.properties.json'), 'utf8')).toBe('before')
    expect(await readdir(saves)).toEqual(['order-1.txt.properties.json'])

    // The payload alone is saved, as that writes nothing there.
    const { saveId } = await core.saveMessageCopy({ bytes: 'eA==' }, join(saves, 'order-1.txt'))
    expect(await outcome(saveId)).toMatchObject({ state: 'saved' })
    expect(await readFile(join(saves, 'order-1.txt.properties.json'), 'utf8')).toBe('before')
  })

  it('replaces the properties saved before along with the payload', async () => {
    await writeFile(join(saves, 'order-1.txt'), 'before')
    await writeFile(join(saves, 'order-1.txt.properties.json'), 'before')
    const { saveId } = await core.saveMessageCopy({ bytes: 'eA==', properties }, join(saves, 'order-1.txt'))
    expect(await outcome(saveId)).toMatchObject({ state: 'saved' })
    expect(JSON.parse(await readFile(join(saves, 'order-1.txt.properties.json'), 'utf8'))).toMatchObject({ id: 'order-1' })
    expect((await readdir(saves)).sort()).toEqual(['order-1.txt', 'order-1.txt.properties.json'])
  })

  it('refuses what isn’t a Message', async () => {
    for (const copy of [null, {}, { bytes: 1 }, { bytes: '', properties: 'x' }]) {
      await expect(core.saveMessageCopy(copy as unknown as MessageCopy, join(saves, 'm'))).rejects.toMatchObject({ code: 'UNKNOWN' })
    }
    expect(await readdir(saves)).toEqual([])
  })

  it('refuses a place to save to that isn’t an absolute path', async () => {
    await expect(core.saveMessageCopy({ bytes: '' }, 'order-1.txt')).rejects.toMatchObject({ code: 'INVALID_PATH' })
  })
})
