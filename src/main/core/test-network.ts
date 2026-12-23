// Test support: stand-ins for what lies between Polyscope and a backend (an S3 store, a cluster, a Docker Engine) in a corporate network — a TLS front
// whose certificate comes from a private CA, and a proxy. The CA and certificate are made afresh for each test run
// and only ever held in memory, bar the CAs' certificates (no keys) in temp files for Sources to trust.

import { webcrypto } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer as createHttpServer, request as httpRequest, type Server as HttpServer } from 'node:http'
import { connect, isIP, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect as connectTls, createServer as createTlsServer } from 'node:tls'
// @peculiar/x509 needs the Reflect metadata API, and leaves providing it to its users.
import 'reflect-metadata'
import { vi } from 'vitest'
import {
  BasicConstraintsExtension,
  ExtendedKeyUsage,
  ExtendedKeyUsageExtension,
  KeyUsageFlags,
  KeyUsagesExtension,
  PemConverter,
  SubjectAlternativeNameExtension,
  X509CertificateGenerator
} from '@peculiar/x509'

const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' }
const generateKeys = () => webcrypto.subtle.generateKey(algorithm, true, ['sign', 'verify'])

const caExtensions = () => [
  new BasicConstraintsExtension(true, undefined, true),
  new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true)
]

/**
 * A private root CA, an issuing CA it signed, and a certificate that one signed for 127.0.0.1, localhost,
 * *.polyscope.test (names only a test proxy knows) and login.microsoftonline.com (for a test proxy to reach a stand-in
 * for Microsoft Entra ID by), as PEM: the chain a company's own CA gives its servers.
 */
async function createCertificates() {
  const notBefore = new Date(Date.now() - 60 * 60_000)
  const notAfter = new Date(Date.now() + 24 * 60 * 60_000)
  const caKeys = await generateKeys()
  const ca = await X509CertificateGenerator.createSelfSigned(
    { name: 'CN=Polyscope Test CA', keys: caKeys, notBefore, notAfter, signingAlgorithm: algorithm, extensions: caExtensions() },
    webcrypto
  )
  const issuingCaKeys = await generateKeys()
  const issuingCa = await X509CertificateGenerator.create(
    {
      subject: 'CN=Polyscope Test Issuing CA',
      issuer: ca.subject,
      publicKey: issuingCaKeys.publicKey,
      signingKey: caKeys.privateKey,
      notBefore,
      notAfter,
      signingAlgorithm: algorithm,
      extensions: caExtensions()
    },
    webcrypto
  )
  const serverKeys = await generateKeys()
  const server = await X509CertificateGenerator.create(
    {
      subject: 'CN=localhost',
      issuer: issuingCa.subject,
      publicKey: serverKeys.publicKey,
      signingKey: issuingCaKeys.privateKey,
      notBefore,
      notAfter,
      signingAlgorithm: algorithm,
      extensions: [
        new SubjectAlternativeNameExtension([
          { type: 'dns', value: 'localhost' },
          { type: 'dns', value: '*.polyscope.test' },
          { type: 'dns', value: 'login.microsoftonline.com' },
          { type: 'ip', value: '127.0.0.1' }
        ]),
        new BasicConstraintsExtension(false),
        new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
        new ExtendedKeyUsageExtension([ExtendedKeyUsage.serverAuth])
      ]
    },
    webcrypto
  )
  const key = PemConverter.encode(await webcrypto.subtle.exportKey('pkcs8', serverKeys.privateKey), 'PRIVATE KEY')
  // A client's, as a Docker Engine run with --tlsverify asks its clients for.
  const clientKeys = await generateKeys()
  const client = await X509CertificateGenerator.create(
    {
      subject: 'CN=Polyscope Test Client',
      issuer: issuingCa.subject,
      publicKey: clientKeys.publicKey,
      signingKey: issuingCaKeys.privateKey,
      notBefore,
      notAfter,
      signingAlgorithm: algorithm,
      extensions: [
        new BasicConstraintsExtension(false),
        new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
        new ExtendedKeyUsageExtension([ExtendedKeyUsage.clientAuth])
      ]
    },
    webcrypto
  )
  const clientKey = PemConverter.encode(await webcrypto.subtle.exportKey('pkcs8', clientKeys.privateKey), 'PRIVATE KEY')
  return {
    ca: ca.toString('pem'),
    issuingCa: issuingCa.toString('pem'),
    cert: server.toString('pem'),
    key,
    clientCert: client.toString('pem'),
    clientKey
  }
}

// Made once per test run: generating keys is quick, but not free.
let certificates: ReturnType<typeof createCertificates> | undefined

/** The CA, server and client certificates the tests share, made once. */
export const testCertificates = () => (certificates ??= createCertificates())

/** Joins two sockets both ways; either failing or closing closes the other. */
function splice(a: Socket, b: Socket) {
  a.pipe(b).pipe(a)
  a.on('error', () => b.destroy())
  b.on('error', () => a.destroy())
}

async function listen(server: Server | HttpServer) {
  const sockets = new Set<Socket>()
  server.on('connection', (socket: Socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Not listening on a port')
  return {
    port: address.port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy()
        server.close(() => resolve())
      })
  }
}

/**
 * Serves `endpoint` over https on 127.0.0.1, with a certificate a private test CA issued through its issuing CA (both
 * sent); `caPath` is a PEM file of the root CA's certificate and `issuingCaPath` of the issuing CA's, both gone once the
 * front is closed. An https `endpoint` (Azurite's, say) is reached over TLS in turn, trusting what Node trusts.
 */
export async function startTlsFront(endpoint: string) {
  const { ca, issuingCa, cert, key } = await testCertificates()
  const dir = await mkdtemp(join(tmpdir(), 'polyscope-ca-'))
  const caPath = join(dir, 'ca.pem')
  const issuingCaPath = join(dir, 'issuing-ca.pem')
  await writeFile(caPath, ca)
  await writeFile(issuingCaPath, issuingCa)
  const { protocol, hostname, port } = new URL(endpoint)
  const upstream = () =>
    protocol === 'https:'
      ? connectTls({ host: hostname, port: Number(port || 443), ...(!isIP(hostname) && { servername: hostname }) })
      : connect(Number(port || 80), hostname)
  const server = createTlsServer({ cert: [cert, issuingCa].join('\n'), key }, (socket) => splice(socket, upstream()))
  const listening = await listen(server)
  return {
    url: `https://127.0.0.1:${listening.port}`,
    caPath,
    issuingCaPath,
    close: async () => {
      await listening.close()
      await rm(dir, { recursive: true, force: true })
    }
  }
}

/**
 * Serves the HTTP server on `upstream`, a Unix socket (or named pipe) or a port of 127.0.0.1, over TLS on 127.0.0.1, as a
 * Docker Engine run with --tlsverify serves its API: only to clients showing a certificate the private test CA issued.
 * Gives the PEM a client needs, as a Docker context keeps it: the CA to trust (`ca`), and its certificate and key
 * (`cert`, `key`).
 */
export async function startMutualTlsFront(upstream: string | number) {
  const { ca, issuingCa, cert, key, clientCert, clientKey } = await testCertificates()
  const server = createTlsServer({ cert: [cert, issuingCa].join('\n'), key, ca: [ca], requestCert: true, rejectUnauthorized: true }, (socket) =>
    splice(socket, typeof upstream === 'number' ? connect(upstream, '127.0.0.1') : connect(upstream))
  )
  const listening = await listen(server)
  return {
    port: listening.port,
    ca,
    cert: [clientCert, issuingCa].join('\n'),
    key: clientKey,
    close: listening.close
  }
}

/**
 * An HTTP proxy that tunnels with CONNECT, and forwards plain http requests asked for by their full URL; `tunnels` holds
 * the `host:port` of each tunnel asked for, and `forwards` the URL of each request forwarded. It looks names up in
 * `hosts` first, so it can reach servers by names that only it knows: an address, or an address and the port to reach
 * there whatever port is asked for (`127.0.0.1:41000`).
 */
export async function startProxy({ hosts = {} }: { hosts?: Record<string, string> } = {}) {
  /** Where to reach `host` at `port`, as `hosts` says. */
  const reach = (host: string, port: string) => {
    const [address = host, mappedPort = port] = (hosts[host] ?? host).split(/:(?=\d+$)/)
    return { address, port: Number(mappedPort) }
  }
  const tunnels: string[] = []
  const forwards: string[] = []
  const server = createHttpServer((request, response) => {
    if (!request.url?.startsWith('http://')) return response.writeHead(405).end()
    forwards.push(request.url)
    const { hostname, port, pathname, search } = new URL(request.url)
    const { address, port: reachedPort } = reach(hostname, port || '80')
    const upstream = httpRequest(
      { host: address, port: reachedPort, path: `${pathname}${search}`, method: request.method, headers: request.headers },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers)
        answer.pipe(response)
      }
    )
    upstream.on('error', () => response.writeHead(502).end())
    request.pipe(upstream)
  })
  server.on('connect', (request, client: Socket, head: Buffer) => {
    const target = request.url ?? ''
    tunnels.push(target)
    const [host = '', port = '443'] = target.split(/:(?=\d+$)/)
    const { address, port: reachedPort } = reach(host, port)
    const upstream = connect(reachedPort, address, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.write(head)
      splice(client, upstream)
    })
    upstream.on('error', () => client.destroy())
  })
  const listening = await listen(server)
  return { url: `http://127.0.0.1:${listening.port}`, tunnels, forwards, close: listening.close }
}

/**
 * Keeps the proxy settings of wherever the tests run out of the way, so a test sees only those it sets. Both spellings,
 * as either is read when the other is unset. ALL_PROXY too, which Polyscope ignores but would show up a request
 * going out without its agents.
 */
export const ignoreAmbientProxy = () => {
  const names = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy']
  for (const name of names) {
    vi.stubEnv(name, undefined)
  }
}
