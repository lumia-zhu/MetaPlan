const EXCLUDED_APP_NAMES = new Set([
  'electron',
  'metaplan',
  'task-manager',
  '任务管理器',
  'explorer',
  'explorer.exe',
  'windows explorer',
  'file explorer',
  '资源管理器',
  'windows 资源管理器',
  'windows terminal',
  'terminal',
  'powershell',
  'windows powershell',
  'command prompt',
  'cmd',
  'conhost',
  'openconsole',
])

const APP_DISPLAY_ALIASES: Record<string, string> = {
  weixin: 'WeChat',
  'weixin.exe': 'WeChat',
  wechat: 'WeChat',
  'wechat.exe': 'WeChat',
  微信: 'WeChat',
}

export function displayAppName(name: string): string {
  const trimmed = name.trim()
  return APP_DISPLAY_ALIASES[trimmed.toLowerCase()] ?? trimmed
}

export function isUtilityAppName(name: string): boolean {
  const n = name.trim().toLowerCase().replace(/\s+/g, ' ')
  if (EXCLUDED_APP_NAMES.has(n)) return true
  if (/资源管|資源管/.test(n)) return true
  if (n.includes('file explorer') || n.includes('windows explorer')) return true
  if (/(^| )explorer(\.exe)?$/.test(n)) return true
  return false
}

export function shouldShowAppName(name: string): boolean {
  return !isUtilityAppName(name)
}
