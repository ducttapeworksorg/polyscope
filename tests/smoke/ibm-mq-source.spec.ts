import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { isMqRead, startTestMqweb, type TestMqweb } from '../../src/main/core/mqweb-test-server'

let dir: string
let app: ElectronApplication
let mqweb: TestMqweb

const payment = (number: number) => ({ payload: `{"payment": ${number}}` })

test.beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'polyscope-smoke-'))
  mqweb = await startTestMqweb({
    deadLetterQueue: 'ORDERS.DEAD',
    queues: [
      { name: 'SYSTEM.ADMIN.COMMAND.QUEUE' },
      { name: 'ORDERS.IN', depth: 1234 },
      { name: 'ORDERS.ALIAS', type: 'alias', target: 'ORDERS.IN' },
      { name: 'ORDERS.DEAD', messages: [{ payload: 'x', format: 'MQDEAD' }] },
      { name: 'PAYMENTS.EMPTY' },
      { name: 'PAYMENTS.IN', messages: Array.from({ length: 230 }, (_, i) => payment(i + 1)) },
      { name: 'PAYMENTS.OFF', inhibitGet: true }
    ]
  })
  app = await electron.launch({
    args: [join(__dirname, '..', '..', 'out', 'main', 'index.js'), `--user-data-dir=${join(dir, 'user-data')}`],
    env: process.env as Record<string, string>
  })
})

test.afterEach(async () => {
  await app.close()
  await mqweb.close()
  await rm(dir, { recursive: true, force: true })
  // ADR 0011: nothing but reads ever reaches the broker.
  expect(mqweb.requests.filter((request) => !isMqRead(request))).toEqual([])
})

/** Opens the Add Source dialog with the stand-in mqweb's settings filled in. */
async function fillInMqSource(window: Page) {
  await window.getByRole('navigation').getByRole('button', { name: 'Add Source' }).first().click()
  const dialog = window.getByRole('dialog', { name: 'Add Source' })
  await dialog.getByLabel('Source Type').selectOption('ibmMq')
  await dialog.getByLabel('mqweb address').fill(mqweb.url)
  await dialog.getByLabel('Queue manager', { exact: true }).fill('QM1')
  await dialog.getByLabel('User', { exact: true }).fill(mqweb.user)
  await dialog.getByRole('textbox', { name: 'Password' }).fill(mqweb.password)
  return dialog
}

test('an IBM MQ Source is named after its queue manager, tests, and lists its Queues with their depths', async () => {
  const window = await app.firstWindow()
  const dialog = await fillInMqSource(window)
  await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('QM1')
  await dialog.getByRole('button', { name: 'Test connection' }).click()
  await expect(dialog.getByRole('status')).toHaveText('Connection succeeded.')
  await dialog.getByRole('button', { name: 'Add Source' }).click()

  await window.getByRole('treeitem', { name: 'QM1' }).click()
  await window.getByRole('treeitem', { name: 'Queues' }).click()

  const orders = window.getByRole('treeitem', { name: /^ORDERS\.IN/ })
  await expect(orders).toContainText('1,234')
  await expect(window.getByRole('treeitem', { name: /^ORDERS\.ALIAS/ })).toContainText('1,234')
  await expect(window.getByRole('treeitem', { name: /^ORDERS\.DEAD/ })).toContainText('Dead-letter')
  await expect(orders).not.toContainText('Dead-letter')
  await expect(window.getByRole('treeitem', { name: /SYSTEM/ })).toHaveCount(0)

  // Refreshing the Source reads the depths again.
  mqweb.queues.find(({ name }) => name === 'ORDERS.IN')!.depth = 7
  await window.getByRole('treeitem', { name: 'QM1' }).hover()
  await window.getByRole('button', { name: 'Refresh' }).click()
  await expect(orders).toContainText('7')
  await expect(orders).not.toContainText('1,234')
})

test('testing an IBM MQ Source says when the user’s role is missing, and it can sign in with a certificate', async () => {
  mqweb.failing = { status: 403, msgId: 'MQWB0118E', message: 'Not authorized to open the queue.' }
  const window = await app.firstWindow()
  const dialog = await fillInMqSource(window)

  await dialog.getByRole('button', { name: 'Test connection' }).click()
  await expect(dialog.getByRole('status')).toContainText('the user needs mqweb’s MQWebAdminRO role')

  await dialog.locator('label.segmented__option', { hasText: 'Client certificate' }).click()
  await expect(dialog.getByLabel('User', { exact: true })).toHaveCount(0)
  await dialog.getByLabel('Certificate file').fill(join(dir, 'missing.p12'))
  await dialog.getByRole('button', { name: 'Test connection' }).click()
  await expect(dialog.getByRole('status')).toContainText('The client certificate can’t be used')
})

/** Adds the stand-in mqweb's Source and opens a Queue of it from the tree. */
async function openQueue(window: Page, name: string) {
  const queue = window.getByRole('treeitem', { name: new RegExp(`^${name.replaceAll('.', '\\.')}`) })
  if (!(await queue.isVisible())) {
    const dialog = await fillInMqSource(window)
    await dialog.getByRole('button', { name: 'Add Source' }).click()
    await window.getByRole('treeitem', { name: 'QM1' }).click()
    await window.getByRole('treeitem', { name: 'Queues' }).click()
  }
  await queue.click()
}

test('opening a Queue Peeks it: its first Messages, more of them, and those there now once refreshed', async () => {
  const window = await app.firstWindow()
  await openQueue(window, 'PAYMENTS.IN')

  const list = window.getByRole('table', { name: 'Messages on PAYMENTS.IN' })
  const rows = list.getByRole('row')
  const count = window.locator('.statusbar')
  await expect(count).toContainText('100 Messages')
  await expect(rows.nth(1)).toContainText('…0000000000000001')
  await expect(rows.nth(1)).toContainText('{"payment": 1}')
  await expect(rows.nth(1)).toContainText('14 B')
  await expect(rows.nth(2)).toContainText('{"payment": 2}')
  // Only the Messages in view have been read.
  expect(mqweb.requests.filter(({ path }) => path.includes('/message?')).length).toBeLessThan(100)

  const loadMore = window.getByRole('button', { name: 'Load more' })
  await loadMore.click()
  await expect(count).toContainText('200 Messages')
  await loadMore.click()
  await expect(count).toContainText('230 Messages')
  await expect(loadMore).toBeDisabled()
  await window.locator('.message-list').evaluate((element) => element.scrollTo(0, element.scrollHeight))
  await expect(rows.last()).toContainText('{"payment": 230}')

  // A snapshot: what has been taken and put since shows only once it's Peeked again.
  mqweb.queues.find(({ name }) => name === 'PAYMENTS.IN')!.messages = [payment(231), payment(232)]
  await expect(count).toContainText('230 Messages')
  await window.getByRole('tabpanel').locator('..').getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(count).toContainText('2 Messages')
  await expect(rows.nth(1)).toContainText('{"payment": 231}')
  await expect(loadMore).toBeDisabled()
})

test('a Queue’s First N Messages is remembered for its Source', async () => {
  const window = await app.firstWindow()
  await openQueue(window, 'PAYMENTS.IN')

  const typed = window.getByRole('textbox', { name: 'Number of Messages' })
  await typed.fill('7')
  await typed.press('Enter')
  await expect(window.locator('.statusbar')).toContainText('7 Messages')

  await window.getByRole('tab', { name: 'PAYMENTS.IN' }).press('Delete')
  await openQueue(window, 'PAYMENTS.IN')
  await expect(window.locator('.statusbar')).toContainText('7 Messages')
  await expect(typed).toHaveValue('7')
})

test('a Queue says when it’s empty, its Messages can’t be read, or it can’t be Peeked', async () => {
  const window = await app.firstWindow()
  await openQueue(window, 'PAYMENTS.EMPTY')
  await expect(window.getByRole('tabpanel')).toContainText('This Queue is empty.')

  await openQueue(window, 'ORDERS.DEAD')
  const message = window.getByRole('table', { name: 'Messages on ORDERS.DEAD' }).getByRole('row').nth(1)
  await expect(message).toContainText('MQDEAD')
  await expect(message).toContainText('Payload can’t be read')

  await openQueue(window, 'PAYMENTS.OFF')
  await expect(window.getByRole('alert').filter({ hasText: 'Queue' })).toContainText('getting Messages from it is disabled')
})

test('sizes and payloads that couldn’t be read are read once its Source is Connected again', async () => {
  mqweb.queues.find(({ name }) => name === 'PAYMENTS.IN')!.messages = Array.from({ length: 300 }, (_, i) => payment(i + 1))
  const window = await app.firstWindow()
  await openQueue(window, 'PAYMENTS.IN')
  const rows = window.getByRole('table', { name: 'Messages on PAYMENTS.IN' }).getByRole('row')
  await expect(rows.nth(1)).toContainText('{"payment": 1}')

  mqweb.failingMessaging = { status: 500, msgId: 'MQWB0009E', message: 'Could not query the queue manager.' }
  await window.locator('.message-list').evaluate((element) => element.scrollTo(0, element.scrollHeight))
  await expect(window.getByRole('alert').filter({ hasText: 'queue manager' })).toBeVisible()
  await expect(rows.last()).not.toContainText('payment')

  mqweb.failingMessaging = undefined
  const source = window.getByRole('treeitem', { name: 'QM1', exact: true })
  await source.hover()
  await source.getByRole('button', { name: 'Disconnect' }).click()
  await window.getByRole('button', { name: 'Reconnect' }).click()
  await expect(rows.last()).toContainText('{"payment": 100}')
})
