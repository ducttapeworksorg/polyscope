import { join, resolve } from 'node:path'
import { defineConfig } from '@playwright/test'

// What the Extension Copy's webviews show, in real VS Code (webviews.spec.ts). `npm run test:extension` builds the
// extension first.
export default defineConfig({
  testDir: '.',
  outputDir: join(resolve(__dirname, '..', '..'), 'test-results', 'extension'),
  timeout: 120_000,
  workers: 1,
  reporter: 'list',
  expect: { timeout: 15_000 }
})
