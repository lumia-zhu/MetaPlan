import { test, expect } from './fixtures/launch'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

test('protects a provider key, sends a test request over loopback and disables it again', async ({ window, tmpDir }) => {
  const key = 'fictional-key-for-loopback-test'
  const requests: Array<{ url: string | undefined; authorized: boolean; model: string }> = []
  const server = createServer(async (req, res) => {
    let data = ''
    for await (const chunk of req) data += chunk
    requests.push({ url: req.url, authorized: req.headers.authorization === 'Bearer ' + key, model: JSON.parse(data).model })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content: 'Local test response' } }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Loopback listener unavailable')
    const url = `http://127.0.0.1:${address.port}/v1/chat/completions`
    const file = join(tmpDir, 'MetaPlan Desktop', 'personal', 'preferences.json')
    const dialog = window.getByRole('dialog', { name: 'AI and privacy' })
    const open = async () => {
      await window.getByTitle('Settings', { exact: true }).click()
      await window.getByText('AI & Privacy', { exact: true }).click()
      await expect(dialog).toBeVisible()
    }
    const save = async () => {
      await dialog.getByRole('button', { name: 'Save' }).click()
      await expect(dialog).not.toBeVisible({ timeout: 8000 })
    }
    const send = () => window.evaluate(() => globalThis.window.electronAPI.aiRequest({
      body: JSON.stringify({ model: 'example-model', messages: [{ role: 'user', content: 'Hello' }] }),
    }))
    await open()
    await dialog.getByRole('combobox').selectOption('compatible')
    await dialog.getByLabel('Chat Completions URL').fill(url)
    await dialog.getByLabel('API key').fill(key)
    await dialog.getByLabel('Chat model ID').fill('example-model')
    await save()
    const stored = readFileSync(file, 'utf8')
    expect(JSON.parse(stored).encryptedKey).toBeTruthy()
    expect(stored).not.toContain(key)
    const settings = await window.evaluate(() => globalThis.window.electronAPI.loadAIConfig())
    expect(settings).not.toHaveProperty('apiKey')
    expect(settings).not.toHaveProperty('encryptedKey')
    expect((await send()).body).toContain('Local test response')
    expect(requests).toContainEqual({ url: '/v1/chat/completions', authorized: true, model: 'example-model' })
    await open()
    await expect(dialog.getByLabel('API key')).toHaveValue('')
    await dialog.getByRole('combobox').selectOption('local')
    await save()
    expect(JSON.parse(readFileSync(file, 'utf8'))).not.toHaveProperty('encryptedKey')
    const count = requests.length
    expect((await send()).ok).toBe(false)
    expect(requests).toHaveLength(count)
  } finally {
    server.close()
    server.closeAllConnections()
  }
})
