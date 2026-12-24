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
  // Its hint is part of its name.
  await dialog.getByRole('textbox', { name: /^Password/ }).fill(semp.password)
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

/** Adds a Solace Source with Solace's client set, two saved Topic Subscriptions and a messaging login, and opens its Topics. */
async function addSourceWithTopics(window: Page, solclient: Awaited<ReturnType<typeof installSolclient>>) {
  const dialog = await fillInSolaceSource(window)
  await fillInPeeking(dialog)
  await dialog.getByLabel('Topic Subscriptions').fill('orders/>\npayments/*/failed\n')
  await dialog.getByRole('button', { name: 'Add Source' }).click()
  await expect(await setSolclientjs(window, solclient.dir)).toHaveCount(0)
  await window.getByRole('treeitem', { name: 'orders-vpn' }).click()
  await window.getByRole('treeitem', { name: 'Topics' }).click()
}

test('a saved Topic Subscription is Followed live, pausing, resuming and stopping with a mark, and Followed again', async () => {
  const solclient = await installSolclient()
  const window = await app.firstWindow()
  await addSourceWithTopics(window, solclient)
  await expect(window.getByRole('treeitem', { name: 'payments/*/failed' })).toBeVisible()
  await window.getByRole('treeitem', { name: 'orders/>' }).dblclick()
  await expect(window.getByRole('tab', { name: 'orders/>' })).toHaveAttribute('aria-selected', 'true')
  await expect(window.getByText('A topic keeps no history: only Messages')).toBeVisible()

  solclient.publish('orders/new', { payload: 'first' })
  solclient.publish('payments/eu/failed', { payload: 'elsewhere' })
  solclient.publish('orders/eu/new', { payload: 'second' })
  const list = window.getByRole('grid', { name: 'Messages caught from orders/>' })
  const rows = list.getByRole('row')
  // The header is one.
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(1)).toContainText('orders/new')
  await expect(rows.nth(1)).toContainText('first')
  await expect(rows.nth(2)).toContainText('second')

  await window.getByRole('button', { name: 'Pause' }).click()
  solclient.publish('orders/new', { payload: 'third' })
  await window.waitForTimeout(300)
  await expect(rows).toHaveCount(3)
  await window.getByRole('button', { name: 'Resume' }).click()
  await expect(rows.nth(3)).toContainText('third')

  const follow = window.getByRole('button', { name: 'Follow', exact: true })
  await follow.click()
  await expect(rows.nth(4)).toContainText('Follow stopped')
  await expect(follow).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(() => solclient.heldForClients()).toEqual([])
  await follow.click()
  await expect(follow).toHaveAttribute('aria-pressed', 'true')
  solclient.publish('orders/new', { payload: 'fourth' })
  await expect(rows.nth(5)).toContainText('fourth')
  expect(solclient.taken()).toEqual([])
})

test('a caught Message opens in a new tab every time, and stays once its Source is disconnected', async () => {
  const solclient = await installSolclient()
  const window = await app.firstWindow()
  await addSourceWithTopics(window, solclient)
  await window.getByRole('treeitem', { name: 'orders/>' }).click()
  await expect.poll(() => solclient.heldForClients()).toEqual(['orders/>'])
  solclient.publish('orders/new', { payload: '{"order":1}', contentType: 'application/json', applicationMessageId: 'app-1' })

  const caught = window.getByRole('row').filter({ hasText: '{"order":1}' })
  const list = window.getByRole('tab', { name: 'orders/>' })
  const opened = window.getByRole('tab', { name: 'app-1' })
  await caught.dblclick()
  await expect(opened).toHaveCount(1)
  await expect(window.getByRole('group', { name: 'Properties' })).toContainText('orders/new')
  await expect(window.getByRole('button', { name: 'Refresh' }).filter({ hasText: 'Refresh' })).toHaveCount(0)
  await expect(window.getByRole('contentinfo')).toContainText('orders-vpn: orders/> app-1')
  await list.click()
  await caught.click()
  await expect(opened).toHaveCount(2)

  await window.getByRole('treeitem', { name: 'orders-vpn' }).hover()
  await window.getByRole('button', { name: 'Disconnect' }).click()
  await expect(opened).toHaveCount(2)
  await list.click()
  await expect(window.getByText('Source disconnected, Follow stopped')).toBeVisible()
  await caught.click()
  await expect(opened).toHaveCount(3)
})

test('a one-off Topic Subscription is Followed without being saved, only the latest Messages kept, until its connection drops', async () => {
  const solclient = await installSolclient()
  const window = await app.firstWindow()
  await addSourceWithTopics(window, solclient)
  await window.getByRole('button', { name: 'Settings' }).click()
  const settings = window.getByRole('dialog', { name: 'Settings' })
  await settings.getByLabel('Followed Messages kept').fill('3')
  await settings.getByRole('button', { name: 'Save' }).click()

  await window.getByRole('treeitem', { name: 'Topics' }).hover()
  await window.getByRole('button', { name: 'Follow a topic…' }).click()
  const dialog = window.getByRole('dialog', { name: 'Follow a topic' })
  await dialog.getByLabel('Topic Subscription').fill('#share/app/stock')
  await dialog.getByRole('button', { name: 'Follow' }).click()
  await expect(window.getByRole('alert').filter({ hasText: 'shared subscription' })).toContainText('would take Messages from the applications')

  await window.getByRole('button', { name: 'Follow a topic…' }).click()
  await dialog.getByLabel('Topic Subscription').fill('stock/*')
  await dialog.getByRole('button', { name: 'Follow' }).click()
  await expect(window.getByRole('tab', { name: 'stock/*' })).toBeVisible()
  await expect(window.getByRole('treeitem', { name: 'stock/*' })).toHaveCount(0)
  for (let i = 1; i <= 5; i++) solclient.publish('stock/a', { payload: `level ${i}` })
  const rows = window.getByRole('grid').getByRole('row')
  await expect(rows.last()).toContainText('level 5')
  await expect(rows).toHaveCount(4)
  await expect(rows.nth(1)).toContainText('level 3')

  solclient.dropFollows()
  await expect(window.getByText('Connection to the broker dropped, Follow stopped')).toBeVisible()
  await expect(rows.nth(3)).toContainText('level 5')
  // Typed in again, it's Followed again, in the same list.
  await window.getByRole('treeitem', { name: 'Topics' }).hover()
  await window.getByRole('button', { name: 'Follow a topic…' }).click()
  await dialog.getByLabel('Topic Subscription').fill('stock/*')
  await dialog.getByRole('button', { name: 'Follow' }).click()
  await expect.poll(() => solclient.heldForClients()).toEqual(['stock/*'])
  solclient.publish('stock/a', { payload: 'level 6' })
  await expect(rows.last()).toContainText('level 6')
  await expect(window.getByRole('tab', { name: 'stock/*' })).toHaveCount(1)
})
