import { readFile } from 'node:fs/promises'
import { createSecureContext } from 'node:tls'
import { CoreError } from './core-error'
import type { ClientCertificate } from './network-agents'

/** How OpenSSL (Node's) and BoringSSL (Electron's) say a private key or PKCS #12 file doesn't open with its passphrase, or lack of one. */
const doesntOpen = /bad.?decrypt|mac verify failure|incorrect.?password|passphrase/i

const readIn = (path: string) =>
  readFile(path).catch((error: unknown) => {
    throw new CoreError('CERTIFICATE_UNREADABLE', error instanceof Error ? error.message : String(error))
  })

/**
 * Reads in a client certificate and its private key, checking they go together: `certFile` is PEM, its key in `keyFile`
 * or, if that's blank, in `certFile` too, or PKCS #12, holding both.
 */
export async function readClientCertificate({ certFile, keyFile, passphrase }: { certFile: string; keyFile: string; passphrase?: string }): Promise<ClientCertificate> {
  const cert = await readIn(certFile)
  let certificate: ClientCertificate
  if (cert.includes('-----BEGIN ')) {
    const key = keyFile ? await readIn(keyFile) : cert
    if (!key.includes('PRIVATE KEY-----')) throw new CoreError('CERTIFICATE_UNREADABLE', `There’s no private key in ${keyFile || certFile}`)
    certificate = { cert, key }
  } else certificate = { pfx: cert }
  if (passphrase) certificate.passphrase = passphrase
  try {
    createSecureContext(certificate)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!doesntOpen.test(message)) throw new CoreError('CERTIFICATE_UNREADABLE', `${certFile}: ${message}`)
    if (!passphrase) throw new CoreError('PASSPHRASE_REQUIRED', 'The certificate’s private key is encrypted: enter its passphrase')
    throw new CoreError('PASSPHRASE_WRONG', `The certificate’s passphrase is wrong: ${message}`)
  }
  return certificate
}
