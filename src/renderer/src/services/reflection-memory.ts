import { extractMemoryFromChat, type AIConfig } from './ai'
import { recordReflectionMemory, resetMemoryCache } from './memory-manager'

export interface RawReflection {
  date: string
  mode: 'daily' | 'weekly'
  status: 'in_progress' | 'processed'
  startedAt: number
  messages: { role: 'user' | 'assistant'; content: string; ts: number }[]
}

let owner = 0
const jobs = new Map<string, { snapshot: RawReflection; done: Promise<void> }>()

export function resetReflectionWork(): void {
  owner++
  jobs.clear()
  resetMemoryCache()
}

function sameSession(a: RawReflection | null, b: RawReflection): boolean {
  return !!a && a.status === 'in_progress' && a.startedAt === b.startedAt && a.date === b.date &&
    a.mode === b.mode && a.messages.length === b.messages.length &&
    a.messages.every((m, i) => m.ts === b.messages[i].ts && m.role === b.messages[i].role && m.content === b.messages[i].content)
}

async function processSnapshot(key: string, snapshot: RawReflection, config: AIConfig, scope: number) {
  const api = window.electronAPI
  const active = () => scope === owner && jobs.get(key)?.snapshot === snapshot
  const current = async () => {
    if (!active()) return false
    const stored = await api.loadRawSession(key) as RawReflection | null
    return active() && sameSession(stored, snapshot)
  }
  const messages = snapshot.messages.filter(m => m.content.trim())
  if (messages.length < 2 || !messages.some(m => m.role === 'user')) return
  if (!config.enabled || !config.apiUrl) return

  // An unavailable model and a valid response with no reusable memory are distinct.
  let saved = false
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 2000))
      if (!await current()) return
      if (!saved) {
        const result = await extractMemoryFromChat(messages, config)
        if (!result) continue
        if (!await current()) return
        if (result.summary || result.commitments.length) {
          await recordReflectionMemory(result, { date: snapshot.date, mode: snapshot.mode })
        }
        saved = true
      }
      if (!await current()) return
      const ok = await api.saveAIConversation({
        conversationId: `reflection-${key}`, conversationType: 'reflection',
        date: snapshot.date, logicalDate: snapshot.date, mode: snapshot.mode,
        status: 'processed', startedAt: snapshot.startedAt, endedAt: messages[messages.length - 1].ts,
        savedAt: Date.now(), messages: snapshot.messages, metadata: { storageKey: key },
      })
      if (!ok || !await current()) continue
      if (await api.saveRawSession(key, { ...snapshot, status: 'processed' })) return
    } catch {
      // Keep the original session pending when the model or local storage is unavailable.
    }
  }
  if (active()) console.warn('[Memory] Reflection pending. Will retry on the next visit.')
}

function schedule(key: string, snapshot: RawReflection, config: AIConfig): Promise<void> {
  const running = jobs.get(key)
  if (running && sameSession(running.snapshot, snapshot)) return running.done
  const scope = owner
  const done = Promise.resolve().then(() => processSnapshot(key, snapshot, config, scope)).finally(() => {
    if (jobs.get(key)?.snapshot === snapshot) jobs.delete(key)
  })
  jobs.set(key, { snapshot, done })
  return done
}

// Only wait for local persistence on close. Network work survives panel unmount.
export async function finishReflection(key: string, session: RawReflection, config: AIConfig): Promise<void> {
  const scope = owner
  const snapshot = { ...session, messages: session.messages.slice() }
  if (!await window.electronAPI.saveRawSession(key, snapshot)) throw new Error('Could not save reflection')
  if (owner === scope) void schedule(key, snapshot, config)
}

export async function retryPendingReflections(config: AIConfig): Promise<void> {
  const scope = owner
  const api = window.electronAPI
  for (const key of await api.listRawSessionKeys()) {
    if (scope !== owner) return
    try {
      const raw = await api.loadRawSession(key) as RawReflection | null
      if (scope !== owner) return
      if (raw?.status !== 'in_progress' || !Array.isArray(raw.messages)) continue
      await schedule(key, raw, config)
    } catch {
      console.warn('[Memory] Could not load pending reflection')
    }
  }
}
