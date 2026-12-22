import { test, expect, expandToMainView } from './fixtures/launch'

test('starts in the main view without a login and returns from the widget', async ({ window }) => {
  await expect(window.getByPlaceholder('Add your first task...')).toBeVisible()
  await window.getByRole('button', { name: 'Use desktop widget' }).click()
  await expect(window.getByTitle('Open main view')).toBeVisible()
  await expandToMainView(window)
  await expect(window.getByPlaceholder('Add your first task...')).toBeVisible()
})

test('local mode starts with no AI or application tracking', async ({ window }) => {
  await window.getByTitle('Settings', { exact: true }).click()
  await window.getByText('AI & Privacy', { exact: true }).click()
  const dialog = window.getByRole('dialog', { name: 'AI and privacy' })
  await expect(dialog.getByRole('combobox')).toHaveValue('local')
  await expect(dialog.getByRole('checkbox')).not.toBeChecked()
  await dialog.getByRole('combobox').selectOption('compatible')
  await expect(dialog.getByLabel('API key')).toHaveValue('')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).not.toBeVisible()
})
