// PROTOTYPE (#134), never merged: `npm run extension:build`, then
// node scripts/prototype/vscode-probe.mts /tmp/user-solclient [bad:dirs]
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runTests } from '@vscode/test-electron'
const root = resolve(import.meta.dirname, '..', '..')
const dir = await mkdtemp(join(tmpdir(), 'polyscope-vscode-probe-'))
const out = join(dir, 'probe.json')
try {
  await runTests({
    extensionDevelopmentPath: join(root, 'extension'),
    extensionTestsPath: join(root, 'scripts', 'prototype', 'vscode-probe-suite.cjs'),
    launchArgs: ['--disable-extensions', '--disable-workspace-trust', `--user-data-dir=${join(dir, 'user-data')}`],
    extensionTestsEnv: { POLYSCOPE_PROTOTYPE_SOLCLIENT: process.argv[2]!, POLYSCOPE_PROTOTYPE_BAD: process.argv[3] ?? '', POLYSCOPE_PROTOTYPE_OUT: out }
  })
  console.log('VSCODE', await readFile(out, 'utf8'))
} finally {
  await rm(dir, { recursive: true, force: true })
}
