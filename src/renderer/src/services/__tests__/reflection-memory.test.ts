import { localDefaults } from '../../../../shared/settings'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { finishReflection, resetReflectionWork, retryPendingReflections, type RawReflection } from '../reflection-memory'
import { recordStuckReason } from '../memory-manager'

const config = { ...localDefaults, enabled: true, apiUrl: 'https://test.invalid', modelId: 'mock' }
const snapshot: RawReflection = {
  date: '2026-05-01', mode: 'weekly', status: 'in_progress', startedAt: 1,
  messages: [{ role: 'assistant', content: 'What helped?', ts: 2 }, { role: 'user', content: 'Open my notes first.', ts: 3 }],
}
const response = (value: unknown) => ({
  ok: true, body: JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) } }] }),
})
const valid = response({ summary: 'Opening the notes first makes drafting easier.', commitments: [] })

function fakeStorage() {
  let raw = structuredClone(snapshot)
  return {
    listRawSessionKeys: vi.fn(async () => ['key']),
    loadRawSession: vi.fn(async () => structuredClone(raw)),
    saveRawSession: vi.fn(async (_key: string, value: RawReflection) => { raw = structuredClone(value); return true }),
    saveAIConversation: vi.fn().mockResolvedValue(true),
    loadMemoryStore: vi.fn().mockResolvedValue({}),
    saveMemoryStore: vi.fn().mockResolvedValue(true),
    aiRequest: vi.fn().mockResolvedValue(valid),
  }
}

let api: ReturnType<typeof fakeStorage>
beforeEach(() => {
  vi.useFakeTimers()
  api = fakeStorage()
  vi.stubGlobal('window', { electronAPI: api })
})
afterEach(() => {
  resetReflectionWork()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('closes without waiting for the model and commits a slow response only once across concurrent visits', async () => {
  api.aiRequest.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(valid), 6000)))
  await finishReflection('key', snapshot, config)
  const nextVisit = retryPendingReflections(config)
  await vi.advanceTimersByTimeAsync(3001)
  expect((await api.loadRawSession()).status).toBe('in_progress')
  expect(api.saveMemoryStore).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(3000)
  await nextVisit
  expect(api.aiRequest).toHaveBeenCalledTimes(1)
  expect(api.saveMemoryStore.mock.calls[0][0].sessions[0]).toMatchObject({ mode: 'weekly', date: snapshot.date })
  expect((await api.loadRawSession()).status).toBe('processed')
  await retryPendingReflections(config)
  expect(api.aiRequest).toHaveBeenCalledTimes(1)
})

it('retries failed or malformed responses and keeps the raw session pending until recovery', async () => {
  api.aiRequest.mockResolvedValueOnce({ ok: false, status: 503 }).mockResolvedValueOnce(response({}))
  const pending = retryPendingReflections(config)
  await vi.advanceTimersByTimeAsync(2100)
  await pending
  expect(api.aiRequest).toHaveBeenCalledTimes(2)
  expect((await api.loadRawSession()).status).toBe('in_progress')
  expect(api.saveAIConversation).not.toHaveBeenCalled()
  await retryPendingReflections(config)
  expect((await api.loadRawSession()).status).toBe('processed')
})

it('accepts a valid empty result without inventing a memory', async () => {
  api.aiRequest.mockResolvedValue(response({ summary: '', commitments: [] }))
  await retryPendingReflections(config)
  expect(api.saveMemoryStore).not.toHaveBeenCalled()
  expect((await api.loadRawSession()).status).toBe('processed')
})

it('does not mark a session processed when the memory write fails', async () => {
  api.saveMemoryStore.mockResolvedValue(false)
  const pending = retryPendingReflections(config)
  await vi.advanceTimersByTimeAsync(2100)
  await pending
  expect((await api.loadRawSession()).status).toBe('in_progress')
  expect(api.saveAIConversation).not.toHaveBeenCalled()
})

it.each(['logout', 'new messages'])('discards a stale response after %s', async (change) => {
  api.aiRequest.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(valid), 5000)))
  const pending = retryPendingReflections(config)
  await vi.advanceTimersByTimeAsync(100)
  if (change === 'logout') resetReflectionWork()
  else await api.saveRawSession('key', { ...snapshot, messages: [...snapshot.messages, { role: 'user', content: 'More', ts: 4 }] })
  await vi.advanceTimersByTimeAsync(5000)
  await pending
  expect(api.saveMemoryStore).not.toHaveBeenCalled()
  expect(api.saveAIConversation).not.toHaveBeenCalled()
  expect((await api.loadRawSession()).status).toBe('in_progress')
})

it('keeps concurrent local memory edits instead of replacing one with the other', async () => {
  await Promise.all(['one', 'two'].map(reason =>
    recordStuckReason({ taskTitle: 'Task', microAction: 'Start', reason, date: snapshot.date })))
  expect(api.saveMemoryStore.mock.calls[1][0].stuckReasons).toHaveLength(2)
})
