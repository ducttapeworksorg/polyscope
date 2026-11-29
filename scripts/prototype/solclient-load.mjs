// PROTOTYPE (#134), never merged: loads a user-supplied solclientjs from a folder, checking what it is first.
import { createRequire } from 'node:module'
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'

/** `dir` is the folder holding node_modules/solclientjs, or the package folder itself. */
export function loadSolclient(dir) {
  const candidates = [dir, join(dir, 'node_modules', 'solclientjs')]
  const pkgDir = candidates.find((d) => { try { return JSON.parse(readFileSync(join(d, 'package.json'), 'utf8')).name === 'solclientjs' } catch { return false } })
  if (!pkgDir) throw new Error(`No solclientjs package.json under ${dir}`)
  const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
  // Checked before running any of its code: the name, and a version we support.
  const [major] = pkg.version.split('.').map(Number)
  if (major !== 10) throw new Error(`solclientjs ${pkg.version} is not a supported version (10.x)`)
  const require = createRequire(join(realpathSync(pkgDir), 'package.json'))
  const solace = require(join(realpathSync(pkgDir), pkg.main))
  // And after loading: what it says of itself.
  const v = solace?.Version
  if (!v || !String(v.summary).startsWith('SolclientJS') || v.version !== pkg.version || v.target?.node !== true || typeof solace.SolclientFactory?.createSession !== 'function') throw new Error('Not solclientjs for Node')
  const props = new solace.SolclientFactoryProperties()
  props.profile = solace.SolclientFactoryProfiles.version10
  props.logLevel = solace.LogLevel.WARN
  solace.SolclientFactory.init(props)
  return { solace, version: pkg.version, summary: v.summary }
}

export function connect(solace, { url = 'tcp://127.0.0.1:55555', vpn = 'default', user, password }) {
  const session = solace.SolclientFactory.createSession({ url, vpnName: vpn, userName: user, password, connectRetries: 0, reconnectRetries: 0 })
  return new Promise((resolve, reject) => {
    session.on(solace.SessionEventCode.UP_NOTICE, () => resolve(session))
    session.on(solace.SessionEventCode.CONNECT_FAILED_ERROR, (e) => reject(new Error(`${e.infoStr} (subcode ${e.errorSubcode})`)))
    session.connect()
  })
}

export const disconnect = (solace, session) => new Promise((resolve) => { session.on(solace.SessionEventCode.DISCONNECTED, () => { session.dispose(); resolve() }); session.disconnect() })
