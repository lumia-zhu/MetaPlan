/**
 * Electron 启动 fixture —— 为每个测试提供隔离的 Electron 实例。
 */

import { expect, test as base, type ElectronApplication, type Page } from '@playwright/test'
import { _electron as electron } from 'playwright'
import path from 'path'
import fs from 'fs'
import os from 'os'

interface ElectronFixtures {
  electronApp: ElectronApplication
  window: Page
  demo: boolean
  tmpDir: string
}

export const test = base.extend<ElectronFixtures>({
  demo: [false, { option: true }],
  tmpDir: async ({}, use) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-'))
    await use(dir)
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  },

  electronApp: async ({ tmpDir, demo }, use) => {
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ELECTRON_RENDERER_URL
    const app = await electron.launch({
      args: [path.join(__dirname, '../../out/main/index.js'), ...(demo ? ['--metaplan-demo'] : [])],
      env: {
        ...env,
        TEST_USER_DATA_DIR: tmpDir,
      },
      timeout: 20_000,
    })

    await use(app)

    try {
      await Promise.race([
        app.close(),
        new Promise<void>(r => setTimeout(r, 8000)),
      ])
    } catch {}
  },

  window: async ({ electronApp, demo }, use) => {
    const win = await electronApp.firstWindow()
    await win.waitForLoadState('domcontentloaded')
    await win.getByTitle('Settings', { exact: true }).waitFor({ timeout: 15000 })
    if (!demo) {
      await win.getByTitle('Calm', { exact: true }).click({ timeout: 8000 })
      await win.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(win.getByLabel('Mood check-in overlay')).toHaveCount(0)
    }
    await use(win)
  },
})

export async function expandToMainView(window: Page) {
  const expand = window.getByTitle('Open main view')
  if (await expand.isVisible()) await expand.click()
  await expect(window.getByTitle('Settings', { exact: true })).toBeVisible()
}

export { expect }
