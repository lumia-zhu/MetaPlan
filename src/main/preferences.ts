import { app, safeStorage } from 'electron'
import fs from 'node:fs'
import { join } from 'node:path'
import { localDefaults, type Settings, type SettingsInput } from '../shared/settings'
import { safeWriteJSON } from './storage'
import { demoResponse } from './demo'

const path = () => join(app.getPath('userData'), 'preferences.json')
const canAutoLaunch = () => app.isPackaged && process.platform === 'win32' && !process.env.TEST_USER_DATA_DIR
const defaults = (): Settings => ({ ...localDefaults, canAutoLaunch: canAutoLaunch() })

type Stored = Omit<SettingsInput, 'apiKey'> & { encryptedKey?: string }

function read(): Stored | undefined {
  try {
    return JSON.parse(fs.readFileSync(path(), 'utf8')) as Stored
  } catch { return undefined }
}

function validateURL(value: string) {
  const endpoint = new URL(value)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)
  if ((endpoint.protocol !== 'https:' && !(loopback && endpoint.protocol === 'http:')) ||
    endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
    !endpoint.pathname.endsWith('/chat/completions')) {
    throw new Error('Enter an HTTPS Chat Completions endpoint without credentials or query parameters.')
  }
  return endpoint.href
}

export function loadPreferences(demo: boolean): Settings {
  if (demo) return {
    ...localDefaults, enabled: true, provider: 'demo', apiUrl: 'demo://local',
    modelId: 'simulated', smallModelId: 'simulated',
  }
  const raw = read()
  if (!raw) return defaults()
  const settings = { ...defaults(), trackActivity: raw.trackActivity === true, autoLaunch: canAutoLaunch() && raw.autoLaunch === true }
  if (!raw.encryptedKey || !raw.modelId || !['doubao', 'compatible'].includes(raw.provider)) return settings
  try {
    return { ...settings, provider: raw.provider, enabled: true, apiUrl: validateURL(raw.apiUrl),
      modelId: raw.modelId, smallModelId: raw.smallModelId || raw.modelId }
  } catch { return settings }
}

export function savePreferences(input: SettingsInput): Settings {
  const provider = input.provider
  if (!['local', 'doubao', 'compatible'].includes(provider)) throw new Error('Unsupported mode')
  const saved: Stored = {
    provider, trackActivity: input.trackActivity === true, autoLaunch: canAutoLaunch() && input.autoLaunch === true,
    apiUrl: '', modelId: '', smallModelId: '',
  }
  if (provider !== 'local') {
    saved.apiUrl = validateURL(input.apiUrl.trim())
    saved.modelId = input.modelId.trim()
    saved.smallModelId = input.smallModelId.trim() || saved.modelId
    if (!saved.modelId) throw new Error('Enter a model ID.')
    if (!safeStorage.isEncryptionAvailable()) throw new Error('System key protection is unavailable.')
    const key = input.apiKey?.trim()
    const old = read()
    if (key) {
      saved.encryptedKey = safeStorage.encryptString(key).toString('base64')
    } else if (old?.encryptedKey && old.apiUrl === saved.apiUrl && old.provider === provider) {
      saved.encryptedKey = old.encryptedKey
    } else {
      throw new Error('Enter a key for this endpoint.')
    }
  }
  const before = loadPreferences(false)
  safeWriteJSON(path(), saved)
  if (canAutoLaunch() && saved.autoLaunch !== before.autoLaunch) {
    app.setLoginItemSettings({ openAtLogin: saved.autoLaunch })
  }
  return loadPreferences(false)
}

// The renderer supplies conversation data only. Destination and credentials stay paired here.
export async function sendCompletion(body: string, demo: boolean, stream: boolean): Promise<Response> {
  const settings = loadPreferences(demo)
  if (!settings.enabled) throw new Error('AI is off')
  const request = JSON.parse(body)
  if (!Array.isArray(request.messages)) throw new Error('Expected Chat Completions messages')
  if (demo) return demoResponse(request.messages, stream)
  const stored = read()
  if (!stored?.encryptedKey || stored.apiUrl !== settings.apiUrl) throw new Error('No key for this endpoint')
  const secret = safeStorage.decryptString(Buffer.from(stored.encryptedKey, 'base64'))
  const model = request.model === settings.smallModelId ? settings.smallModelId : settings.modelId
  const payload: Record<string, unknown> = {
    model, messages: request.messages, stream,
    temperature: request.temperature, max_tokens: request.max_tokens,
  }
  if (settings.provider === 'doubao') {
    payload.thinking = request.thinking
    payload.response_format = request.response_format
  }
  return fetch(settings.apiUrl, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(stream ? 60000 : 30000),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
    body: JSON.stringify(payload),
  })
}
