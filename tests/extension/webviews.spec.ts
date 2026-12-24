// What the Extension Copy's webviews show, which suite.ts can't see through VS Code's API: VS Code run from its download
// with the built extension, driven as its user would.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Frame, type Locator, type Page } from '@playwright/test'
import { downloadAndUnzipVSCode } from '@vscode/test-electron'
import { startTestMqweb } from '../../src/main/core/mqweb-test-server'
import { installTestSolclient, testClientUser } from '../../src/main/core/solclient-test-package'

const root = resolve(__dirname, '..', '..')

let dir: string
let app: ElectronApplication | undefined

test.beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'polyscope-webviews-'))
})

test.afterEach(async () => {
  await app?.close()
  app = undefined
  await rm(dir, { recursive: true, force: true, maxRetries: 5 })
})

/** Starts VS Code with the extension, and gives its window. */
async function startVsCode(): Promise<Page> {
  const userData = join(dir, 'user-data')
  await mkdir(join(userData, 'User'), { recursive: true })
  await mkdir(join(dir, 'workspace'))
  const settings = { 'workbench.startupEditor': 'none', 'workbench.secondarySideBar.defaultVisibility': 'hidden', 'chat.disableAIFeatures': true, 'telemetry.telemetryLevel': 'off' }
  await writeFile(join(userData, 'User', 'settings.json'), JSON.stringify(settings))
  const started = await electron.launch({
    executablePath: await downloadAndUnzipVSCode({ cachePath: join(root, '.vscode-test') }),
    args: [
      join(dir, 'workspace'),
      `--user-data-dir=${userData}`,
      `--extensions-dir=${join(dir, 'extensions')}`,
      `--extensionDevelopmentPath=${join(root, 'extension')}`,
      '--disable-workspace-trust',
      '--skip-welcome',
      '--disable-updates',
      // Rather than the keychain of whoever runs it.
      '--password-store=basic',
      '--use-mock-keychain',
      '--no-sandbox'
    ]
  })
  app = started
  let window: Page | undefined
  await expect(async () => {
    for (const page of started.windows()) if (await page.getByRole('tab', { name: /^Polyscope/ }).count()) window = page
    expect(window).toBeTruthy()
  }).toPass({ timeout: 60_000 })
  window!.setDefaultTimeout(10_000)
  return window!
}

/** The webview's page showing `selector`: VS Code hosts each in iframes of its own. */
async function pageShowing(window: Page, selector: string): Promise<Frame> {
  let found: Frame | undefined
  await expect(async () => {
    found = undefined
    for (const frame of window.frames()) {
      const shown = await frame.locator(selector).first().isVisible().catch(() => false)
      if (shown) found = frame
    }
    expect(found).toBeTruthy()
  }).toPass({ timeout: 30_000 })
  return found!
}

/** Opens the Polyscope sidebar. */
async function openSidebar(window: Page) {
  await window.getByRole('tab', { name: /^Polyscope/ }).click()
  return pageShowing(window, 'nav.sidebar')
}

/** Opens the Add Source dialog on a Source Type. */
async function addSource(sidebar: Frame, type: string) {
  await sidebar.getByRole('button', { name: 'Add Source' }).first().click()
  const dialog = sidebar.getByRole('dialog', { name: 'Add Source' })
  await dialog.getByLabel('Source Type').selectOption(type)
  return dialog
}

/** Fills in fields by their labels, which a field's hint follows in its name. */
async function fillIn(dialog: Locator, fields: Record<string, string>) {
  for (const [label, value] of Object.entries(fields)) await dialog.getByRole('textbox', { name: new RegExp(`^${label}`) }).first().fill(value)
}

const viewerTabs = (window: Page) => window.locator('.tabs-container .tab')

test('an IBM MQ Source added in the sidebar opens its Queue’s Messages, and a Message with its properties, in viewer tabs', async () => {
  const id = '414d5120514d312020202020202020200000000000000001'
  const mqweb = await startTestMqweb({ queues: [{ name: 'ORDERS.IN', type: 'local', depth: 2, messages: [{ id, payload: '{"order":1}', replyTo: 'REPLIES@QM1' }] }] })
  try {
    const window = await startVsCode()
    const sidebar = await openSidebar(window)
    const dialog = await addSource(sidebar, 'ibmMq')
    await fillIn(dialog, { 'mqweb address': mqweb.url, 'Queue manager': 'QM1', User: mqweb.user, Password: mqweb.password })
    await dialog.getByRole('button', { name: 'Add Source' }).click()
    await expect(dialog).toBeHidden()

    // A double-click asks for the Queue more than once, but it has one tab.
    await sidebar.getByRole('treeitem', { name: /^QM1/ }).click()
    await sidebar.getByRole('treeitem', { name: 'Queues' }).click()
    await sidebar.getByRole('treeitem', { name: /^ORDERS\.IN/ }).dblclick()
    const list = await pageShowing(window, '.message-list')
    await expect(list.getByRole('row').nth(1)).toContainText('{"order":1}')
    await expect(list.getByText('1 of 2 shown')).toBeVisible()
    await expect(viewerTabs(window)).toHaveCount(1)

    await list.getByText('{"order":1}').dblclick()
    const message = await pageShowing(window, '.message-properties')
    const properties = message.getByRole('group', { name: 'Properties' })
    for (const shown of [id, 'REPLIES@QM1']) await expect(properties).toContainText(shown)
    await expect(message.locator('.view-lines')).toContainText('"order"')
    await expect(viewerTabs(window)).toHaveCount(2)
  } finally {
    await mqweb.close()
  }
})

test('a Topic Subscription typed in the sidebar is Followed in a viewer tab, through an edit of those saved, and what it catches opens in another', async () => {
  const solclient = await installTestSolclient(join(dir, 'solace'), { queues: [{ name: 'orders.in' }] })
  const window = await startVsCode()
  const sidebar = await openSidebar(window)
  await sidebar.getByRole('button', { name: 'Settings' }).click()
  const settings = sidebar.getByRole('dialog', { name: 'Settings' })
  await settings.getByLabel('Solace client (solclientjs)').fill(solclient.folder)
  await settings.getByRole('button', { name: 'Save' }).click()
  await expect(settings).toBeHidden()

  const dialog = await addSource(sidebar, 'solace')
  await dialog.getByText('Name them').click()
  await fillIn(dialog, {
    'Message VPN': 'default',
    'Queue names': 'orders.in',
    'Messaging address': 'tcp://solace.test:55555',
    'Client username': testClientUser.user,
    'Client password': testClientUser.password
  })
  await dialog.getByRole('button', { name: 'Add Source' }).click()
  await expect(dialog).toBeHidden()

  const source = sidebar.getByRole('treeitem', { name: 'default' })
  await source.click()
  const topics = sidebar.getByRole('treeitem', { name: 'Topics' })
  await topics.click()
  // Listed, it moves no more under the pointer; its note, though it wraps, leaves the button above it alone.
  const note = sidebar.getByText('No saved Topic Subscriptions')
  await expect(note).toBeVisible()
  const [row, below] = [await topics.boundingBox(), await note.boundingBox()]
  expect(below!.y).toBeGreaterThanOrEqual(row!.y + row!.height)
  await topics.getByRole('button', { name: 'Follow a topic…' }).click()
  const ask = sidebar.getByRole('dialog', { name: 'Follow a topic' })
  await ask.getByRole('textbox').fill('orders/>')
  await ask.getByRole('button', { name: 'Follow' }).click()
  const list = await pageShowing(window, '.log-toolbar')
  await expect(list.getByText('No Messages yet')).toBeVisible()

  // Saving one lists it, and leaves the one being Followed alone.
  await source.hover()
  await source.getByRole('button', { name: 'Edit…' }).click()
  const edit = sidebar.getByRole('dialog', { name: 'Edit default' })
  await edit.getByRole('textbox', { name: 'Topic Subscriptions' }).fill('payments/>')
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(edit).toBeHidden()
  await expect(sidebar.getByRole('treeitem', { name: 'payments/>' })).toBeVisible()

  solclient.publish('orders/new', { payload: '{"order":1}', contentType: 'application/json', correlationId: 'C-1' })
  await list.getByText('{"order":1}').dblclick()
  const message = await pageShowing(window, '.message-properties')
  await expect(message.getByRole('group', { name: 'Properties' })).toContainText('C-1')
  await expect(message.locator('.view-lines')).toContainText('"order"')
  await expect(viewerTabs(window)).toHaveCount(2)
  expect(solclient.taken()).toEqual([])
})
