import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { installTestSolclient, testClientUser } from '../../src/main/core/solclient-test-package'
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
  await dialog.getByRole('textbox', { name: 'Password', exact: true }).fill(semp.password)
  return dialog
}

test('a Solace Source is named after its Message VPN, tests, and lists its Queues, saying what opening one takes', async () => {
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
  const alert = window.getByRole('alert').filter({ hasText: 'Opening a Solace Queue' })
  await expect(alert).toContainText('npm i solclientjs@10')
  await expect(alert).toContainText('in Settings, under Messages')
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

/** Installs a stand-in solclientjs whose broker has three Messages on `orders.in`, one of them binary. */
const installSolclient = () =>
  installTestSolclient(join(dir, 'solace'), {
    messageVpn: 'orders-vpn',
    queues: [
      {
        name: 'orders.in',
        messages: [
          { id: 'rmid1:order-1', payload: '{"order": 1}', contentType: 'application/json', correlationId: 'c-1', userProperties: { tenant: 'eu' } },
          { id: 'rmid1:order-2', payload: Uint8Array.of(0, 1, 2, 255) },
          { id: 'rmid1:order-3', payload: 'third' }
        ]
      }
    ]
  })

/** Has Settings use the solclientjs in `folder`, and gives what it says if it's refused. */
async function setSolclientjs(window: Page, folder: string) {
  await window.getByRole('button', { name: 'Settings' }).click()
  const dialog = window.getByRole('dialog', { name: 'Settings' })
  await dialog.getByLabel('Solace client (solclientjs)').fill(folder)
  await dialog.getByRole('button', { name: 'Save' }).click()
  return dialog
}

/** Fills in how to sign in to Peek. */
async function fillInPeeking(dialog: ReturnType<Page['getByRole']>) {
  await dialog.getByLabel('Messaging address').fill('tcp://solace.test:55555')
  await dialog.getByLabel('Client username').fill(testClientUser.user)
  await dialog.getByLabel('Client password').fill(testClientUser.password)
}

test('without a SEMP login, a Solace Source needs Solace’s client, then Peeks the Queues it names', async () => {
  const solclient = await installSolclient()
  const window = await app.firstWindow()
  await window.getByRole('navigation').getByRole('button', { name: 'Add Source' }).first().click()
  const dialog = window.getByRole('dialog', { name: 'Add Source' })
  const fillIn = async () => {
    await dialog.getByLabel('Source Type').selectOption('solace')
    await dialog.getByLabel('Message VPN', { exact: true }).fill('orders-vpn')
    await dialog.getByText('Name them').click()
    await expect(dialog.getByLabel('SEMP URL')).toHaveCount(0)
    await dialog.getByLabel('Queue names').fill('orders.in\norders.gone\n')
    await fillInPeeking(dialog)
  }
  await fillIn()
  await expect(dialog.getByText('this Source can’t do anything yet')).toBeVisible()
  await dialog.getByRole('button', { name: 'Add Source' }).click()
  await expect(dialog.getByRole('alert')).toContainText('needs a SEMP login to list Queues, or Solace’s own client')
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  const settings = await setSolclientjs(window, join(dir, 'nowhere'))
  await expect(settings.getByRole('alert')).toContainText('There’s no solclientjs in')
  await settings.getByLabel('Solace client (solclientjs)').fill(solclient.folder)
  await settings.getByRole('button', { name: 'Save' }).click()
  await expect(settings).toHaveCount(0)

  await window.getByRole('navigation').getByRole('button', { name: 'Add Source' }).first().click()
  await fillIn()
  await expect(dialog.getByText('this Source can’t do anything yet')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Test connection' }).click()
  await expect(dialog.getByRole('status')).toHaveText('Connection succeeded.')
  await dialog.getByRole('button', { name: 'Add Source' }).click()

  await window.getByRole('treeitem', { name: 'orders-vpn' }).click()
  await window.getByRole('treeitem', { name: 'Queues' }).click()
  await expect(window.getByRole('treeitem', { name: 'orders.in' })).toHaveText('orders.in')
  await window.getByRole('treeitem', { name: 'orders.in' }).click()
  await expect(window.getByText('{"order": 1}')).toBeVisible()
  await expect(window.getByText('00 01 02 ff')).toBeVisible()
  expect(solclient.taken()).toEqual([])
})

test('a Solace Source with a SEMP login opens Messages once Settings has Solace’s client, a binary one as hex', async () => {
  const solclient = await installSolclient()
  const window = await app.firstWindow()
  const dialog = await fillInSolaceSource(window)
  await fillInPeeking(dialog)
  await dialog.getByRole('button', { name: 'Add Source' }).click()
  await expect(await setSolclientjs(window, solclient.dir)).toHaveCount(0)

  await window.getByRole('treeitem', { name: 'orders-vpn' }).click()
  await window.getByRole('treeitem', { name: 'Queues' }).click()
  await window.getByRole('treeitem', { name: /^orders\.in/ }).click()
  await window.getByText('{"order": 1}').dblclick()
  await expect(window.getByRole('tab', { name: 'rmid1:order-1' })).toHaveAttribute('aria-selected', 'true')
  await expect(window.getByText('tenant')).toBeVisible()

  await window.getByRole('tab', { name: 'orders.in' }).click()
  await window.getByText('00 01 02 ff').dblclick()
  await expect(window.getByRole('tab', { name: 'rmid1:order-2' })).toHaveAttribute('aria-selected', 'true')
  await expect(window.locator('.view-lines').filter({ hasText: '00000000' })).toBeVisible()
  expect(solclient.taken()).toEqual([])
})
