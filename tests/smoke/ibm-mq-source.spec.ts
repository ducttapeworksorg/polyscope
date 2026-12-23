import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { isMqRead, startTestMqweb, type TestMqweb } from '../../src/main/core/mqweb-test-server'

let dir: string
let app: ElectronApplication
let mqweb: TestMqweb

test.beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'polyscope-smoke-'))
  mqweb = await startTestMqweb({
    deadLetterQueue: 'ORDERS.DEAD',
    queues: [
      { name: 'SYSTEM.ADMIN.COMMAND.QUEUE' },
      { name: 'ORDERS.IN', depth: 1234 },
      { name: 'ORDERS.ALIAS', type: 'alias', target: 'ORDERS.IN' },
      { name: 'ORDERS.DEAD', depth: 1 }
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
