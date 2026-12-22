import { useEffect, useState } from 'react'
import { presets, type Settings, type SettingsInput } from '../../../shared/settings'

interface Props {
  visible: boolean
  config: Settings
  onSave: (input: SettingsInput) => Promise<void>
  onClose: () => void
}

const field = 'block w-full mt-1 px-3 py-2 rounded-lg border border-gray-200 bg-gray-50 text-sm focus:ring-2 focus:ring-indigo-300 outline-none'

export default function AISettings({ visible, config, onSave, onClose }: Props) {
  const [form, setForm] = useState<SettingsInput>(config)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setForm(config)
    setError('')
  }, [visible, config])
  if (!visible) return null
  const demo = config.provider === 'demo'
  const cloud = form.provider === 'compatible' || form.provider === 'doubao'
  const needsKey = !config.enabled || form.apiUrl !== config.apiUrl || form.provider !== config.provider
  const close = () => { setForm(config); onClose() }
  const update = (change: Partial<SettingsInput>) => { setError(''); setForm(prev => ({ ...prev, ...change })) }

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/30 flex items-center justify-center p-4">
      <form role="dialog" aria-modal="true" aria-label="AI and privacy" className="bg-white shadow-xl w-full max-w-md max-h-full flex flex-col rounded-2xl text-slate-800 text-sm"
        onSubmit={async event => {
          event.preventDefault()
          if (busy || demo) return
          setBusy(true)
          try { await onSave(form); close() }
          catch { setError('Could not save. Check the endpoint, model ID and key, and make sure Windows can protect the key.') }
          finally { setBusy(false) }
        }}>
        <h2 className="font-semibold text-lg px-6 py-4 border-b border-gray-100">AI &amp; Privacy</h2>
        <div className="px-6 py-4 overflow-y-auto flex flex-col gap-4">
          {demo ? (
            <p>Demo mode runs offline with synthetic tasks and scripted replies. Close the app and launch normally to return to your personal workspace.</p>
          ) : <>
            <label className="font-medium">Assistant
              <select className={field} value={form.provider} onChange={e => {
                const provider = e.target.value as 'local' | 'doubao' | 'compatible'
                update({ provider, apiKey: '', ...(provider === 'local' ? {} : presets[provider]) })
              }}>
                <option value="local">Local only · AI off</option>
                <option value="compatible">OpenAI-compatible</option>
                <option value="doubao">Doubao</option>
              </select>
            </label>
            {cloud ? <>
              <p className="text-xs leading-5 text-slate-600">Saving enables AI, including automatic first-step suggestions and reflection summaries. Tasks, activity summaries, moods, memories and chat text may be sent to your provider. Usage may cost money.</p>
              <label>Chat Completions URL
                <input type="url" required className={field} value={form.apiUrl} onChange={e => update({ apiUrl: e.target.value, apiKey: '' })} />
              </label>
              <label>API key
                <input autoComplete="off" type="password" required={needsKey} className={field} placeholder={needsKey ? 'Enter your key' : 'Leave blank to keep the saved key'} value={form.apiKey || ''} onChange={e => update({ apiKey: e.target.value })} />
              </label>
              <label>Chat model ID
                <input required className={field} value={form.modelId} onChange={e => update({ modelId: e.target.value })} />
              </label>
              <label>Suggestion and summary model (optional)
                <input className={field} value={form.smallModelId} placeholder="Use the chat model" onChange={e => update({ smallModelId: e.target.value })} />
              </label>
            </> : <p className="text-xs leading-5 text-slate-600">
              Tasks, notes, moods and reflection history stay on this device. {config.enabled && 'Saving local mode removes your saved API key.'}
            </p>}
            <div className="border-t pt-4 space-y-3">
              <label className="flex gap-2 items-start"><input className="mt-1" type="checkbox" checked={form.trackActivity} onChange={e => update({ trackActivity: e.target.checked })} />
                <span>Record computer activity<span className="block text-xs text-slate-500 mt-1 leading-5">Sample foreground app names and idle time every two seconds while MetaPlan runs, including in the tray. Turning this off stops future samples.</span></span>
              </label>
              {config.canAutoLaunch && <label className="flex gap-2 items-center"><input type="checkbox" checked={form.autoLaunch} onChange={e => update({ autoLaunch: e.target.checked })} />Start MetaPlan when I sign in to Windows</label>}
            </div>
          </>}
          {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
        </div>
        <div className="border-t border-gray-100 p-4 flex justify-end gap-3">
          <button type="button" disabled={busy} onClick={close} className="px-4 py-2 rounded-lg text-slate-600 hover:bg-gray-100">{demo ? 'Close' : 'Cancel'}</button>
          {!demo && <button type="submit" className="px-5 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>}
        </div>
      </form>
    </div>
  )
}
