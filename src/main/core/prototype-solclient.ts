// PROTOTYPE (#134), never merged: loads a user-supplied solclientjs from a folder outside the app, as the Electron
// main process and the VS Code extension host would, checks what it is, and Peeks a Queue with it.

import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

interface Checked {
  dir: string
  version: string
  main: string
}

/** Finds the package and checks its package.json before running any of its code. */
function checkPackage(dir: string): Checked {
  // The folder `npm i solclientjs` was run in, or the package's own folder.
  let other: unknown
  for (const candidate of [join(dir, 'node_modules', 'solclientjs'), dir]) {
    let pkg: { name?: unknown; version?: unknown; main?: unknown }
    try {
      pkg = JSON.parse(readFileSync(join(candidate, 'package.json'), 'utf8'))
    } catch {
      continue
    }
    if (pkg.name !== 'solclientjs') {
      other = pkg.name
      continue
    }
    const version = String(pkg.version)
    if (!/^10\.\d+\.\d+$/.test(version)) throw new Error(`solclientjs ${version} isn't a version Polyscope supports (10.x)`)
    return { dir: realpathSync(candidate), version, main: typeof pkg.main === 'string' ? pkg.main : 'index.js' }
  }
  throw new Error(other ? `${dir} holds ${String(other)}, not solclientjs` : `No solclientjs found in ${dir}`)
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export function loadSolclient(dir: string): { solace: any; version: string; summary: string } {
  const pkg = checkPackage(dir)
  // A require of the user's folder's own, so its dependencies resolve there, never from the app's bundle.
  const requireThere = createRequire(join(pkg.dir, 'package.json'))
  const solace = requireThere(join(pkg.dir, pkg.main))
  const v = solace?.Version
  if (!v || !String(v.summary).startsWith('SolclientJS') || v.version !== pkg.version || v.target?.node !== true || typeof solace.SolclientFactory?.createSession !== 'function') {
    throw new Error(`${pkg.dir} doesn't behave as solclientjs ${pkg.version} for Node`)
  }
  const props = new solace.SolclientFactoryProperties()
  props.profile = solace.SolclientFactoryProfiles.version10
  props.logLevel = solace.LogLevel.WARN
  solace.SolclientFactory.init(props)
  return { solace, version: pkg.version, summary: v.summary }
}

/** Loads it, and Peeks orders.in as the read-only client username; what happened, to print. */
export async function probeSolclient(dir: string, where: string): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = { where, node: process.versions.node, electron: process.versions.electron ?? null }
  try {
    const { solace, summary } = loadSolclient(dir)
    result.loaded = summary
    const session = solace.SolclientFactory.createSession({ url: 'tcp://127.0.0.1:55555', vpnName: 'default', userName: 'reader', password: 'reader-pass', connectRetries: 0, reconnectRetries: 0 })
    await new Promise<void>((resolve, reject) => {
      session.on(solace.SessionEventCode.UP_NOTICE, () => resolve())
      session.on(solace.SessionEventCode.CONNECT_FAILED_ERROR, (e: any) => reject(new Error(e.infoStr)))
      session.connect()
    })
    const ids: string[] = []
    await new Promise<void>((resolve, reject) => {
      const browser = session.createQueueBrowser({ queueDescriptor: { name: 'orders.in', type: solace.QueueType.QUEUE } })
      let idle: ReturnType<typeof setTimeout> | undefined
      const settle = () => {
        clearTimeout(idle)
        idle = setTimeout(() => {
          browser.disconnect()
          resolve()
        }, 800)
      }
      browser.on(solace.QueueBrowserEventName.UP, settle)
      browser.on(solace.QueueBrowserEventName.MESSAGE, (m: any) => {
        ids.push(m.getReplicationGroupMessageId().toString())
        settle()
      })
      browser.on(solace.QueueBrowserEventName.CONNECT_FAILED_ERROR, (e: any) => reject(new Error(e.message)))
      browser.connect()
    })
    result.peeked = ids
    await new Promise<void>((resolve) => {
      session.on(solace.SessionEventCode.DISCONNECTED, () => resolve())
      session.disconnect()
    })
    session.dispose()
  } catch (error) {
    result.error = (error as Error).message
  }
  return result
}

/** What loading says for folders that aren't a supported solclientjs. */
export function probeRefusals(dirs: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const dir of dirs) {
    try {
      loadSolclient(dir)
      out[dir] = 'loaded (!)'
    } catch (error) {
      out[dir] = (error as Error).message
    }
  }
  return out
}
