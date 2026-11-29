import { defineConfig } from '@playwright/test'

// PROTOTYPE (#134), never merged: screenshots of the Message list and Message tab beside a log tab. `npm run build`,
// then `npx playwright test --config scripts/prototype/playwright.config.ts`.
export default defineConfig({ testDir: '.', timeout: 180_000, workers: 1, reporter: 'list' })
