/**
 * E2E: date navigation + carry-over flow
 */

import { test, expect, expandToMainView } from './fixtures/launch'

function getDateLabel(date: Date): string {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(date)
}

function getTodayLabel(): string {
  return getDateLabel(new Date())
}

function getYesterdayLabel(): string {
  const d = new Date()
  d.setDate(d.getDate() - 1)
  return getDateLabel(d)
}

const taskInput = 'input[placeholder="Add your first task..."], input[placeholder="New task..."]'

test.describe('Date navigation', () => {

  test('moves to yesterday with the left arrow', async ({ window }) => {
    await expandToMainView(window)

    const todayLabel = getTodayLabel()
    await expect(window.getByText(todayLabel).first()).toBeVisible({ timeout: 8000 })

    await window.locator('button[title="Previous day"]').click()
    await window.waitForTimeout(800)

    const yesterdayLabel = getYesterdayLabel()
    await expect(window.getByText(yesterdayLabel).first()).toBeVisible()
  })

  test('keeps today and yesterday tasks separate', async ({ window }) => {
    await expandToMainView(window)

    const getInput = () => window.locator(taskInput).last()

    const i1 = getInput()
    await i1.waitFor({ state: 'visible', timeout: 8000 })
    await i1.click()
    await i1.fill('Today task')
    await i1.press('Enter')
    await window.waitForTimeout(500)

    await window.locator('button[title="Previous day"]').click()
    await window.waitForTimeout(1000)

    const i2 = getInput()
    await i2.click()
    await i2.fill('Yesterday task')
    await i2.press('Enter')
    await window.waitForTimeout(500)

    await expect(window.locator('input[value="Yesterday task"]')).toBeVisible()

    await window.locator('button[title="Next day"]').click()
    await window.waitForTimeout(1000)

    await expect(window.locator('input[value="Today task"]')).toBeVisible()
    await expect(window.locator('input[value="Yesterday task"]')).toHaveCount(0)
  })
})

test.describe('Carry-over flow', () => {

  test('shows carry-over prompt when yesterday has unfinished tasks', async ({ window }) => {
    await expandToMainView(window)

    const getInput = () => window.locator(taskInput).last()

    await window.locator('button[title="Previous day"]').click()
    await window.waitForTimeout(1000)

    const i1 = getInput()
    await i1.waitFor({ state: 'visible', timeout: 8000 })
    await i1.click()
    await i1.fill('Carry-over test task')
    await i1.press('Enter')
    await window.waitForTimeout(800)

    await window.locator('button[title="Next day"]').click()
    await window.waitForTimeout(1500)

    const banner = window.getByText(/unfinished/i)
    await expect(banner.first()).toBeVisible({ timeout: 8000 })
  })

  test('moves selected tasks to today', async ({ window }) => {
    await expandToMainView(window)

    const getInput = () => window.locator(taskInput).last()

    await window.locator('button[title="Previous day"]').click()
    await window.waitForTimeout(1000)

    const i1 = getInput()
    await i1.waitFor({ state: 'visible', timeout: 8000 })
    await i1.click()
    await i1.fill('Task to carry over')
    await i1.press('Enter')
    await window.waitForTimeout(800)

    await window.locator('button[title="Next day"]').click()
    await window.waitForTimeout(1500)

    const banner = window.getByText(/unfinished/i)
    await expect(banner.first()).toBeVisible({ timeout: 8000 })
    await banner.first().click()
    await window.waitForTimeout(500)

    await window.getByRole('checkbox', { name: 'Task to carry over' }).check()
    const confirmBtn = window.getByRole('button', { name: /Add to today/i })
    await expect(confirmBtn).toBeVisible({ timeout: 5000 })
    await confirmBtn.click()
    await window.waitForTimeout(1500)

    await expect(window.locator('input[value="Task to carry over"]')).toBeVisible({ timeout: 5000 })
  })

  test('dismisses carry-over prompt', async ({ window }) => {
    await expandToMainView(window)

    const getInput = () => window.locator(taskInput).last()

    await window.locator('button[title="Previous day"]').click()
    await window.waitForTimeout(1000)

    const i1 = getInput()
    await i1.waitFor({ state: 'visible', timeout: 8000 })
    await i1.click()
    await i1.fill('Ignore carry-over test')
    await i1.press('Enter')
    await window.waitForTimeout(800)

    await window.locator('button[title="Next day"]').click()
    await window.waitForTimeout(1500)

    const banner = window.getByText(/unfinished/i)
    await expect(banner.first()).toBeVisible({ timeout: 8000 })

    await banner.first().hover()
    const dismissBtn = window.getByTitle('Dismiss', { exact: true })
    await dismissBtn.click()
    await window.waitForTimeout(500)

    await expect(banner.first()).not.toBeVisible()
  })
})
