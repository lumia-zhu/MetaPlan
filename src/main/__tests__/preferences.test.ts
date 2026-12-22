import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localDefaults, presets, type SettingsInput } from '../../shared/settings'

let dir: string
const fake = vi.hoisted(() => ({
  canEncrypt: vi.fn(() => true),
  encrypt: vi.fn((value: string) => Buffer.from(value.split('').reverse().join(''))),
  decrypt: vi.fn((value: Buffer) => value.toString().split('').reverse().join('')),
}))
vi.mock('electron', () => ({
  app: { getPath: () => dir, isPackaged: false },
  safeStorage: { isEncryptionAvailable: fake.canEncrypt, encryptString: fake.encrypt, decryptString: fake.decrypt },
  powerMonitor: {},
}))

import { loadPreferences, savePreferences, sendCompletion } from '../preferences'
import { seedDemo } from '../demo'

const input: SettingsInput = {
  ...localDefaults, provider: 'compatible', apiUrl: 'https://model.invalid/v1/chat/completions',
  apiKey: 'test-only-value', modelId: 'chat', smallModelId: 'small',
}
const body = JSON.stringify({ model: 'small', messages: [{ role: 'user', content: 'test' }], thinking: { type: 'disabled' } })
const transport = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ choices: [] }))

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'metaplan-private-test-'))
  vi.stubGlobal('fetch', transport)
})
afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  rmSync(dir, { recursive: true, force: true })
})

it('starts offline with no monitoring or background login', async () => {
  expect(loadPreferences(false)).toEqual(localDefaults)
  await expect(sendCompletion(body, false, false)).rejects.toThrow()
  expect(transport).not.toHaveBeenCalled()
})
it('only the main process uses the protected key, and local mode forgets it', async () => {
  const result = savePreferences(input)
  expect(fake.encrypt).toHaveBeenCalledWith(input.apiKey)
  expect(readFileSync(join(dir, 'preferences.json'), 'utf8')).not.toContain(input.apiKey!)
  expect(result).not.toHaveProperty('apiKey')
  expect(result).not.toHaveProperty('encryptedKey')
  await sendCompletion(body, false, false)
  expect(transport.mock.calls[0][0]).toBe(input.apiUrl)
  const opts = transport.mock.calls[0][1]
  expect(opts.redirect).toBe('error')
  expect(opts.headers).toMatchObject({ Authorization: 'Bearer ' + input.apiKey })
  expect(JSON.parse(String(opts.body))).toEqual({ messages: JSON.parse(body).messages, model: 'small', stream: false })
  savePreferences(localDefaults)
  expect(readFileSync(join(dir, 'preferences.json'), 'utf8')).not.toContain('encryptedKey')
  await expect(sendCompletion(body, false, false)).rejects.toThrow()
  expect(transport).toHaveBeenCalledTimes(1)
})
it('requires a new key when changing providers or URLs', () => {
  savePreferences(input)
  expect(() => savePreferences({ ...input, apiUrl: 'https://other.invalid/chat/completions', apiKey: '' })).toThrow()
  expect(() => savePreferences({ ...input, provider: 'doubao', apiKey: '' })).toThrow()
  expect(loadPreferences(false).apiUrl).toBe(input.apiUrl)
})
it('fails closed if the OS cannot protect a key', () => {
  fake.canEncrypt.mockReturnValueOnce(false)
  expect(() => savePreferences(input)).toThrow()
  expect(readdirSync(dir)).toEqual([])
})
it('preserves provider-specific options only for Doubao', async () => {
  savePreferences({ ...input, provider: 'doubao', ...presets.doubao })
  await sendCompletion(body, false, true)
  expect(JSON.parse(String(transport.mock.calls[0][1].body))).toMatchObject({
    model: presets.doubao.modelId, stream: true, thinking: { type: 'disabled' },
  })
})
it.each(['http://provider.invalid/chat/completions', 'https://user@host.invalid/chat/completions',
  'https://host.invalid/chat/completions?key=value', 'file:///tmp/chat/completions'])('rejects invalid endpoint %s', apiUrl => {
  expect(() => savePreferences({ ...input, apiUrl })).toThrow()
})
it('creates 14 distinct synthetic days, including month boundaries, without duplicating sessions', () => {
  const date = new Date(2026, 2, 4, 12)
  seedDemo(date)
  const day = join(dir, 'tracker-2026-02-28.json')
  const original = readFileSync(day, 'utf8')
  seedDemo(date)
  expect(readdirSync(dir).filter(f => f.startsWith('tasks-'))).toHaveLength(14)
  expect(readFileSync(day, 'utf8')).toBe(original)
})
it('simulates first steps and chat offline even if the personal profile has a key', async () => {
  savePreferences(input)
  const steps = await sendCompletion(JSON.stringify({ messages: [{ content: 'tiny, concrete physical actions' }] }), true, false)
  const response = JSON.parse(await steps.text())
  expect(JSON.parse(response.choices[0].message.content)).toHaveLength(2)
  const stream = await sendCompletion(body, true, true)
  expect(await stream.text()).toContain('[DONE]')
  expect(transport).not.toHaveBeenCalled()
})
