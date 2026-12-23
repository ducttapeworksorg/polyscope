import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { isMqRead, startTestMqweb, type TestMqweb } from '../../src/main/core/mqweb-test-server'

let dir: string
let app: ElectronApplication
let mqweb: TestMqweb

const payment = (number: number) => ({ payload: `{"payment": ${number}}` })

const bigOrder = '{"order":12345678901234567891,"lines":[1.10]}'
const scan = Uint8Array.from([0x00, 0x01, 0x41, 0x42, 0xff])

test.beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'polyscope-smoke-'))
  mqweb = await startTestMqweb({
    deadLetterQueue: 'ORDERS.DEAD',
    queues: [
      { name: 'SYSTEM.ADMIN.COMMAND.QUEUE' },
      { name: 'ORDERS.IN', depth: 1234 },
      { name: 'ORDERS.ALIAS', type: 'alias', target: 'ORDERS.IN' },
      { name: 'ORDERS.DEAD', messages: [{ payload: 'x', format: 'MQDEAD' }] },
      {
        name: 'ORDERS.MIXED',
        messages: [
          { id: 'order-1', payload: '{"name": "Zoë"}', correlationId: 'corr-1', replyTo: 'REPLIES@QM1', priority: 7, persistent: true, usr: 'tenant;"eu-shop";string' },
          { id: 'order-2', payload: '<order id="2"/>' }
        ]
      },
      {
        name: 'ORDERS.SHAPES',
        messages: [
          { id: 'big:1', payload: bigOrder, correlationId: 'corr-9' },
          { id: 'broken', payload: '<order><id></order>' },
          // mqweb itself never sends a binary one: this is how one from another broker shows.
          { id: 'scan', payload: scan, contentType: 'application/octet-stream' }
        ]
      },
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

  const list = window.getByRole('grid', { name: 'Messages on PAYMENTS.IN' })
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
  const message = window.getByRole('grid', { name: 'Messages on ORDERS.DEAD' }).getByRole('row').nth(1)
  await expect(message).toContainText('MQDEAD')
  await expect(message).toContainText('Payload can’t be read')

  await openQueue(window, 'PAYMENTS.OFF')
  await expect(window.getByRole('alert').filter({ hasText: 'Queue' })).toContainText('getting Messages from it is disabled')
})

test('sizes and payloads that couldn’t be read are read once its Source is Connected again', async () => {
  mqweb.queues.find(({ name }) => name === 'PAYMENTS.IN')!.messages = Array.from({ length: 300 }, (_, i) => payment(i + 1))
  const window = await app.firstWindow()
  await openQueue(window, 'PAYMENTS.IN')
  const rows = window.getByRole('grid', { name: 'Messages on PAYMENTS.IN' }).getByRole('row')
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

/** The Pane's Refresh button, as the Source's row has one too. */
const refreshButton = (window: Page) => window.locator('.log-toolbar').getByRole('button', { name: 'Refresh', exact: true })

test('opening a row shows its Message in a tab: its properties, and its payload highlighted, in any encoding', async () => {
  const window = await app.firstWindow()
  await openQueue(window, 'ORDERS.MIXED')
  const rows = window.getByRole('grid', { name: 'Messages on ORDERS.MIXED' }).getByRole('row')
  await rows.nth(1).click()

  // The list stays open beside it.
  await expect(window.getByRole('tab')).toHaveCount(2)
  await expect(window.getByRole('tab', { name: 'order-1' })).toHaveAttribute('aria-selected', 'true')
  const properties = window.getByRole('group', { name: 'Properties' })
  for (const text of ['order-1', 'corr-1', 'REPLIES@QM1', 'Never', 'tenant', 'eu-shop']) await expect(properties).toContainText(text)
  const editor = window.getByTestId('editor')
  await expect(editor).toContainText('"Zoë"')
  const statusBar = window.locator('.statusbar')
  for (const text of ['QM1', 'ORDERS.MIXED', 'order-1', '16 B', 'JSON', 'UTF-8']) await expect(statusBar).toContainText(text)

  // From what was Peeked, though it has been taken since.
  mqweb.queues.find(({ name }) => name === 'ORDERS.MIXED')!.messages!.shift()
  await window.getByRole('button', { name: /^Encoding/ }).click()
  await window.getByRole('option', { name: /ISO 8859-1|Latin/ }).click()
  await expect(editor).toContainText('ZoÃ«')
  await expect(window.getByText('no longer on the Queue')).toHaveCount(0)

  await refreshButton(window).click()
  await expect(window.getByRole('status').filter({ hasText: 'no longer on the Queue' })).toBeVisible()
  await expect(editor).toContainText('ZoÃ«')
})

test('a Message is open in one tab, whichever Pane it’s in, and its list keeps its place', async () => {
  const window = await app.firstWindow()
  await openQueue(window, 'PAYMENTS.IN')
  const list = window.locator('.message-list')
  await list.evaluate((element) => element.scrollTo(0, 1300))
  const row = window.getByRole('row').filter({ hasText: '{"payment": 55}' })
  await row.dblclick()
  const message = window.getByRole('tab', { name: '…0000000000000037' })
  await expect(message).toHaveAttribute('aria-selected', 'true')
  await window.keyboard.press('ControlOrMeta+Backslash')
  await expect(window.locator('.pane')).toHaveCount(2)

  await expect(row).toBeVisible()
  await row.click()
  await expect(message).toHaveCount(1)
  await expect(window.locator('.pane').nth(1)).toHaveAttribute('aria-current', 'true')

  // Moved to the other Pane, the list keeps its place too.
  await window.getByRole('tab', { name: 'PAYMENTS.IN' }).click()
  await window.getByRole('tab', { name: 'PAYMENTS.IN' }).click({ button: 'right' })
  await window.getByRole('menuitem', { name: 'Move to Other Pane' }).click()
  await expect(row).toBeInViewport()

  // Back in one Pane, the list is where it was left.
  await message.press('Delete')
  await expect(window.locator('.pane')).toHaveCount(1)
  await row.click()
  await expect(message).toHaveAttribute('aria-selected', 'true')
  await window.getByRole('tab', { name: 'PAYMENTS.IN' }).click()
  await expect(row).toBeInViewport()

  // From the keyboard too.
  await list.focus()
  await window.keyboard.press('ArrowDown')
  await window.keyboard.press('Enter')
  await expect(window.getByRole('tab', { name: '…0000000000000038' })).toHaveAttribute('aria-selected', 'true')
})

test('a Message that isn’t text shows its properties, and that mqweb can’t give its payload', async () => {
  const window = await app.firstWindow()
  await openQueue(window, 'ORDERS.DEAD')
  await window.getByRole('grid', { name: 'Messages on ORDERS.DEAD' }).getByRole('row').nth(1).click()
  await expect(window.getByRole('group', { name: 'Properties' })).toContainText('MQDEAD')
  await expect(window.getByRole('tabpanel')).toContainText('mqweb can’t return this Message’s payload')
  await expect(window.getByTestId('editor')).toBeHidden()
})

test('double-clicking a row keeps its Message open, though it had already opened by the second click', async () => {
  const window = await app.firstWindow()
  await openQueue(window, 'PAYMENTS.IN')
  const box = (await window.getByRole('row').filter({ hasText: '{"payment": 3}' }).boundingBox())!
  const message = window.getByRole('tab', { name: '…0000000000000003' })
  await window.mouse.click(box.x + 50, box.y + 10)
  await message.waitFor()
  await window.mouse.click(box.x + 50, box.y + 10)
  await expect(message).not.toHaveClass(/is-preview/)
})

test('a JSON or XML payload can be pretty-printed, and shows exactly as it came until then', async () => {
  const window = await app.firstWindow()
  await openQueue(window, 'ORDERS.SHAPES')
  const rows = window.getByRole('grid', { name: 'Messages on ORDERS.SHAPES' }).getByRole('row')
  await rows.nth(1).dblclick()
  const pretty = window.getByRole('button', { name: 'Pretty-print' })
  const lines = window.getByTestId('editor').locator('.view-line')
  await expect(pretty).toHaveAttribute('aria-pressed', 'false')
  await expect(lines).toHaveText([bigOrder])

  await pretty.click()
  await expect(pretty).toHaveAttribute('aria-pressed', 'true')
  await expect(lines).toHaveCount(6)
  await expect(lines.nth(1)).toContainText('12345678901234567891,')
  await expect(lines.nth(3)).toContainText('1.10')

  // It stays so in another encoding, and once Peeked again.
  await window.getByRole('button', { name: /^Encoding/ }).click()
  await window.getByRole('option', { name: /ISO 8859-1|Latin/ }).click()
  await expect(window.locator('.statusbar')).toContainText('Latin-1')
  await expect(lines).toHaveCount(6)
  await refreshButton(window).click()
  await expect(refreshButton(window)).toBeEnabled()
  await expect(lines).toHaveCount(6)

  await pretty.click()
  await expect(lines).toHaveText([bigOrder])

  // One that isn't well-formed shows as it is, and says so.
  await window.getByRole('tab', { name: 'ORDERS.SHAPES' }).click()
  await rows.nth(2).click()
  await expect(lines).toHaveText(['<order><id></order>'])
  await pretty.click()
  await expect(window.getByRole('status').filter({ hasText: 'isn’t well-formed' })).toBeVisible()
  await expect(lines).toHaveText(['<order><id></order>'])
})

test('a binary payload shows as hex, or as text in an encoding picked for it', async () => {
  const window = await app.firstWindow()
  await openQueue(window, 'ORDERS.SHAPES')
  await window.getByRole('grid', { name: 'Messages on ORDERS.SHAPES' }).getByRole('row').nth(3).click()

  const editor = window.getByTestId('editor')
  await expect(editor).toContainText('00 01 41 42 ff')
  await expect(editor).toContainText('|..AB.|')
  await expect(window.getByRole('button', { name: 'Pretty-print' })).toBeDisabled()
  const encoding = window.getByRole('button', { name: /^Encoding/ })
  await expect(encoding).toHaveText('Hex')
  await expect(window.locator('.statusbar')).toContainText('5 B')

  await encoding.click()
  await window.getByRole('option', { name: /ISO 8859-1|Latin/ }).click()
  await expect(editor).toContainText('ABÿ')
  await encoding.click()
  await window.getByRole('option', { name: /^Auto-detect/ }).click()
  await expect(editor).toContainText('00 01 41 42 ff')
})

test('Save a copy of a Message saves its payload’s bytes as they came, and its properties beside it when asked', async () => {
  const saves = await mkdtemp(join(dir, 'saves-'))
  // The Save dialog is the OS's: it answers with a place in `saves`, by the name it suggested.
  await app.evaluate(({ dialog }, saves) => {
    dialog.showSaveDialog = (async (...args: unknown[]) => {
      const { defaultPath = '' } = args.at(-1) as { defaultPath?: string }
      return { canceled: false, filePath: `${saves}/${defaultPath.split(/[\\/]/).at(-1)}` }
    }) as typeof dialog.showSaveDialog
  }, saves)
  const window = await app.firstWindow()
  await openQueue(window, 'ORDERS.SHAPES')
  const rows = window.getByRole('grid', { name: 'Messages on ORDERS.SHAPES' }).getByRole('row')
  const saved = window.getByRole('region', { name: 'Saved copies' })
  await rows.nth(1).dblclick()
  await window.getByRole('button', { name: 'Pretty-print' }).click()
  await expect(window.getByTestId('editor').locator('.view-line')).toHaveCount(6)

  await window.getByRole('button', { name: 'Save a copy…' }).click()
  await expect(saved).toContainText('Saved a copy of big:1')
  expect(await readdir(saves)).toEqual(['big_1.json'])
  expect(await readFile(join(saves, 'big_1.json'), 'utf8')).toBe(bigOrder)

  await window.getByRole('tab', { name: 'ORDERS.SHAPES' }).click()
  await rows.nth(3).click()
  await expect(window.getByTestId('editor')).toContainText('00 01 41 42 ff')
  await window.getByRole('button', { name: 'Save with properties…' }).click()
  await expect(saved).toContainText('Saved a copy of scan')
  expect((await readdir(saves)).sort()).toEqual(['big_1.json', 'scan.bin', 'scan.bin.properties.json'])
  expect(new Uint8Array(await readFile(join(saves, 'scan.bin')))).toEqual(scan)
  expect(JSON.parse(await readFile(join(saves, 'scan.bin.properties.json'), 'utf8'))).toMatchObject({ id: 'scan', format: 'MQSTR', expiresAt: 'never' })

  // There's nothing to save of a payload that can't be read.
  await openQueue(window, 'ORDERS.DEAD')
  await window.getByRole('grid', { name: 'Messages on ORDERS.DEAD' }).getByRole('row').nth(1).click()
  await expect(window.getByRole('button', { name: 'Save a copy…' })).toBeDisabled()
  await expect(window.getByRole('button', { name: 'Save with properties…' })).toBeDisabled()
})
