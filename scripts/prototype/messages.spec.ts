// PROTOTYPE (#134), never merged: a Docker log in one Pane, a Peeked Queue and a Message in the other.

import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { startDockerEngine } from '../screenshots/samples'

const out = process.env.PROTOTYPE_SHOTS ?? join(tmpdir(), 'polyscope-prototype-shots')
let dir: string
let app: ElectronApplication
let window: Page
let docker: Awaited<ReturnType<typeof startDockerEngine>>

const shot = async (name: string) => {
  await window.waitForTimeout(700)
  await window.screenshot({ path: join(out, `${name}.png`) })
}
const row = (name: string | RegExp) => window.getByRole('treeitem', { name: typeof name === 'string' ? new RegExp(`^${name}`) : name })

test.beforeAll(async () => {
  await mkdir(out, { recursive: true })
  dir = await mkdtemp(join(tmpdir(), 'polyscope-prototype-'))
  docker = await startDockerEngine()
  app = await electron.launch({
    args: [join(__dirname, '..', '..'), `--user-data-dir=${join(dir, 'user-data')}`],
    env: { ...process.env, HOME: dir, SSH_AUTH_SOCK: '', ...docker.env }
  })
  window = await app.firstWindow()
  await window.waitForTimeout(1_500)
  await app.evaluate(({ BrowserWindow }) => {
    const [main] = BrowserWindow.getAllWindows()
    main!.unmaximize()
    main!.setContentSize(1600, 900)
  })
  await window.waitForTimeout(500)
})

test.afterAll(async () => {
  await app?.close()
  await docker?.close()
  await rm(dir, { recursive: true, force: true })
})

test('message views beside a log', async () => {
  await window.getByRole('navigation').getByRole('button', { name: 'Add Source' }).first().click()
  const dialog = window.getByRole('dialog', { name: 'Add Source' })
  await dialog.getByLabel('Source Type').selectOption('dockerLogs')
  await dialog.getByLabel('Environment').selectOption({ label: 'prod' })
  await dialog.getByRole('button', { name: 'Add Source' }).click()
  await expect(dialog).toBeHidden()
  await row('Docker').click()
  await row('shop').click()
  await row('checkout').dblclick()
  await window.getByRole('button', { name: 'Timestamps' }).click()
  await expect(window.getByRole('tab', { name: /checkout/ })).toBeVisible()

  await window.evaluate(() => window.__prototype!.openQueue({ environmentOf: 'Docker' }))
  await expect(window.getByRole('tab', { name: /ORDERS\.IN/ })).toBeVisible()
  await shot('message-list')

  await window.getByRole('row').nth(4).click()
  await shot('message-tab-raw')
  await window.getByRole('button', { name: 'Pretty-print' }).click()
  await shot('message-tab-pretty')

  // An XML one, and a binary one as hex.
  await window.getByRole('tab', { name: /ORDERS\.IN/ }).click()
  await window.getByRole('row').nth(5).dblclick()
  await window.getByRole('button', { name: 'Pretty-print' }).click()
  await shot('message-tab-xml-pretty')
  await window.getByRole('tab', { name: /ORDERS\.IN/ }).click()
  await window.getByRole('row').nth(8).click()
  await shot('message-tab-hex')

  // Load more, then back to the list.
  await window.getByRole('tab', { name: /ORDERS\.IN/ }).click()
  await window.getByRole('button', { name: 'Load more', exact: true }).click()
  await window.locator('.proto-messages__scroller').evaluate((el) => (el.scrollTop = el.scrollHeight))
  await shot('message-list-load-more')
})
