export type Provider = 'local' | 'doubao' | 'compatible' | 'demo'

// Credentials are accepted only on save. They are never exposed by the read API.
export interface Settings {
  provider: Provider
  apiUrl: string
  modelId: string
  smallModelId: string
  enabled: boolean
  trackActivity: boolean
  autoLaunch: boolean
  canAutoLaunch: boolean
}
export type SettingsInput = Omit<Settings, 'enabled' | 'canAutoLaunch'> & { apiKey?: string }

export const localDefaults: Settings = {
  provider: 'local', enabled: false, trackActivity: false, autoLaunch: false,
  canAutoLaunch: false, apiUrl: '', modelId: '', smallModelId: '',
}

export const presets = {
  doubao: {
    apiUrl: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
    modelId: 'doubao-seed-2-0-pro-260215',
    smallModelId: 'doubao-seed-2-0-mini-260215',
  },
  compatible: { apiUrl: 'https://api.openai.com/v1/chat/completions', modelId: '', smallModelId: '' },
}
