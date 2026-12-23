import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { sempUnauthorized, startTestSemp, type TestSemp } from '../../src/main/core/semp-test-server'

let dir: string
let app: ElectronApplication
let semp: TestSemp

test.beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'polyscope-smoke-'))
  semp = await startTestSemp({
    messageVpn: 'orders-vpn',
    queues: [
      { name: '#DEAD_MSG_QUEUE' },
      { name: '#P2P/QTMP/v:solace/abc', durable: false },
      { name: 'orders.dead', depth: 1 },
      { name: 'orders.in', depth: 1234, deadMsgQueue: 'orders.dead' },
      ...Array.from({ length: 120 }, (_, i) => ({ name: `payments.${i + 1}` }))
    ]
  })
  app = await electron.launch({
    args: [join(__dirname, '..', '..', 'out', 'main', 'index.js'), `--user-data-dir=${join(dir, 'user-data')}`],
    env: process.env as Record<string, string>
  })
})

test.afterEach(async () => {
  await app.close()
  await semp.close()
  await rm(dir, { recursive: true, force: true })
  // ADR 0011: nothing but reads ever reaches the broker.
  expect(semp.requests.filter(({ method }) => method !== 'GET')).toEqual([])
})

/** Opens the Add Source dialog with the stand-in SEMP's settings filled in. */
async function fillInSolaceSource(window: Page) {
  await window.getByRole('navigation').getByRole('button', { name: 'Add Source' }).first().click()
  const dialog = window.getByRole('dialog', { name: 'Add Source' })
  await dialog.getByLabel('Source Type').selectOption('solace')
  await dialog.getByLabel('SEMP URL').fill(semp.url)
  await dialog.getByLabel('Message VPN', { exact: true }).fill('orders-vpn')
  await dialog.getByLabel('User', { exact: true }).fill(semp.user)
  await dialog.getByRole('textbox', { name: 'Password' }).fill(semp.password)
  return dialog
}

test('a Solace Source is named after its Message VPN, tests, and lists its Queues, which it can’t Peek yet', async () => {
  const window = await app.firstWindow()
  const dialog = await fillInSolaceSource(window)
  await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('orders-vpn')
  await dialog.getByRole('button', { name: 'Test connection' }).click()
  await expect(dialog.getByRole('status')).toHaveText('Connection succeeded.')
  await dialog.getByRole('button', { name: 'Add Source' }).click()

  await window.getByRole('treeitem', { name: 'orders-vpn' }).click()
  await window.getByRole('treeitem', { name: 'Queues' }).click()

  const orders = window.getByRole('treeitem', { name: /^orders\.in/ })
  await expect(orders).toContainText('1,234')
  await expect(orders).not.toContainText('Dead-letter')
  await expect(window.getByRole('treeitem', { name: /^orders\.dead/ })).toContainText('Dead-letter')
  await expect(window.getByRole('treeitem', { name: /^#DEAD_MSG_QUEUE/ })).toContainText('Dead-letter')
  await expect(window.getByRole('treeitem', { name: /QTMP/ })).toHaveCount(0)

  await expect(window.getByRole('treeitem', { name: /^payments\.120/ })).toHaveCount(0)
  await window.getByText('Load more…').click()
  await expect(window.getByRole('treeitem', { name: /^payments\.120/ })).toBeVisible()

  await orders.click()
  await expect(window.getByRole('alert').filter({ hasText: 'Peeking' })).toContainText('needs Solace’s own messaging client')
  await expect(window.getByRole('tab')).toHaveCount(0)
  await orders.click({ button: 'right' })
  await expect(window.getByRole('menuitem', { name: 'Copy name' })).toBeVisible()
  await expect(window.getByRole('menuitem', { name: 'Open to the Side' })).toHaveCount(0)
})

test('testing a Solace Source says when its user may not read the Message VPN', async () => {
  semp.failing = sempUnauthorized
  const window = await app.firstWindow()
  const dialog = await fillInSolaceSource(window)

  await dialog.getByRole('button', { name: 'Test connection' }).click()
  await expect(dialog.getByRole('status')).toContainText('at least read-only access to the Message VPN. Check its name too')
})
