/**
 * E2E: task CRUD + persistence
 */

import { test, expect, expandToMainView } from './fixtures/launch'

const firstTaskInput = 'input[placeholder="Add your first task..."]'
const taskInput = 'input[placeholder="Add your first task..."], input[placeholder="New task..."]'
const subtaskInput = 'input[placeholder="New subtask..."]'

test.describe('Task CRUD', () => {

  test('creates a task when pressing Enter', async ({ window }) => {
    await expandToMainView(window)

    const input = window.locator(firstTaskInput)
    await input.waitFor({ state: 'visible', timeout: 8000 })
    await input.click()
    await input.fill('Test task one')
    await input.press('Enter')
    await window.waitForTimeout(500)

    await expect(window.locator('input[value="Test task one"]')).toBeVisible()
  })

  test('creates multiple tasks', async ({ window }) => {
    await expandToMainView(window)

    const getInput = () => window.locator(taskInput).last()

    const i1 = getInput()
    await i1.waitFor({ state: 'visible', timeout: 8000 })
    await i1.click()
    await i1.fill('Task Alpha')
    await i1.press('Enter')
    await window.waitForTimeout(400)

    const i2 = getInput()
    await i2.click()
    await i2.fill('Task Beta')
    await i2.press('Enter')
    await window.waitForTimeout(400)

    await expect(window.locator('input[value="Task Alpha"]')).toBeVisible()
    await expect(window.locator('input[value="Task Beta"]')).toBeVisible()
  })

  test('creates a subtask with Tab indent', async ({ window }) => {
    await expandToMainView(window)

    const getInput = () => window.locator(taskInput).last()

    const i1 = getInput()
    await i1.waitFor({ state: 'visible', timeout: 8000 })
    await i1.click()
    await i1.fill('Parent task')
    await i1.press('Enter')
    await window.waitForTimeout(400)

    const i2 = getInput()
    await i2.click()
    await i2.press('Tab')
    await window.waitForTimeout(300)

    const subInput = window.locator(subtaskInput).last()
    await subInput.fill('Subtask one')
    await subInput.press('Enter')
    await window.waitForTimeout(400)

    await expect(window.locator('input[value="Subtask one"]')).toBeVisible()
  })

  test('deletes an empty task row with Backspace', async ({ window }) => {
    await expandToMainView(window)

    const getInput = () => window.locator(taskInput).last()

    const i1 = getInput()
    await i1.waitFor({ state: 'visible', timeout: 8000 })
    await i1.click()
    await i1.fill('Keep this task')
    await i1.press('Enter')
    await window.waitForTimeout(400)

    const i2 = getInput()
    await i2.click()
    await i2.fill('Delete this task')
    await i2.press('Enter')
    await window.waitForTimeout(400)

    const taskInputToDelete = window.locator('input[value="Delete this task"]')
    const rows = window.getByRole('button', { name: 'Focus on task' })
    await expect(rows).toHaveCount(2)
    await taskInputToDelete.click()
    await taskInputToDelete.fill('')
    await window.keyboard.press('Backspace')
    await expect(rows).toHaveCount(1)

    await expect(window.locator('input[value="Delete this task"]')).toHaveCount(0)
    await expect(window.locator('input[value="Keep this task"]')).toBeVisible()
  })
})
