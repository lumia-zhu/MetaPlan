import { test, expect } from './fixtures/launch'
import fs from 'node:fs'
import path from 'node:path'

test.use({ demo: true })

test('opens an independent 14-day demo and returns scripted replies', async ({ window, tmpDir }) => {
  await expect(window.getByText(/Demo · Synthetic tasks/)).toBeVisible()
  const parent = path.join(tmpDir, 'MetaPlan Desktop')
  const dir = path.join(parent, 'demo')
  expect(fs.existsSync(path.join(parent, 'personal'))).toBe(false)
  expect(fs.readdirSync(dir).filter(file => file.startsWith('tasks-'))).toHaveLength(14)
  await window.getByRole('button', { name: 'Reflect', exact: true }).click()
  await expect(window.getByText(/Demo · Simulated replies/)).toBeVisible({ timeout: 10000 })
  await expect(window.getByText(/Think about the tasks/)).toBeVisible()
})
