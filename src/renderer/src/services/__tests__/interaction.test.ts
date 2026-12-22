import { localDefaults } from '../../../../shared/settings'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { classifyStuckReason, classifyStuckResponseMode, generateSuggestions, generateMicroActions } from '../ai'
import { mergeStartupSuggestions, findStartupMemoryMatches } from '../startup-memory'
import { previousStuckReasons, STUCK_COMMON_REASONS } from '../stuck-reasons'
import { pairStuckEvents } from '../tracker/stuck-pairs'
import { buildDailySummary, summaryToLLMContext } from '../tracker/summary'
import type { TrackEvent } from '../tracker/types'

const config = { ...localDefaults, enabled: true, apiUrl: 'https://test.invalid', modelId: 'mock' }
const date = '2026-05-01'
const title = 'Write abstract'
const action = 'Open draft'

function reply(value: unknown) {
  const body = JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) } }] })
  vi.stubGlobal('window', { electronAPI: { aiRequest: vi.fn().mockResolvedValue({ ok: true, body }) } })
}

afterEach(() => vi.unstubAllGlobals())

describe('First steps', () => {
  it('keeps distinct origins even when fallback, model and saved labels match', async () => {
    const preset = [{ action, note: 'Try it' }]
    reply(preset)
    const generated = await generateMicroActions(title, undefined, config)
    const memory = findStartupMemoryMatches(title, undefined, {
      firstSteps: [{ taskTitle: title, microAction: action, source: 'self', date: new Date().toISOString().slice(0, 10) }],
    })
    expect(mergeStartupSuggestions([], [], preset)[0].source).toBe('fallback_chip')
    expect(mergeStartupSuggestions([], generated.chips, preset)[0].source).toBe('ai_chip')
    expect(mergeStartupSuggestions(memory, generated.chips, preset).map(c => c.source)).toEqual(['memory_chip'])
    expect(preset[0]).not.toHaveProperty('source')
  })

  it('describes a preset correctly in the daily context', () => {
    const event: TrackEvent<'plan.first_micro'> = {
      id: 'p', type: 'plan.first_micro', timestamp: 100, date,
      payload: { taskId: 't', taskTitle: title, microAction: action, source: 'fallback_chip' },
    }
    expect(summaryToLLMContext(buildDailySummary(date, [event]))).toContain('Preset suggestion')
  })
})

describe('Stuck prompts', () => {
  it('retains six choices, excludes unrelated and duplicate entries, prioritizes the current step and limits history', () => {
    const record = (reason: string, taskTitle = title, microAction = action) => ({ taskTitle, microAction, reason, date })
    const records = [record('Need an example'), record('Earlier reason', title, 'Read'), record('Need an example!'),
      record('Recent reason', title, 'Read'), record('Private', 'Different task'), record(STUCK_COMMON_REASONS[0]),
      record('不确定下一步该做什么')]
    expect(STUCK_COMMON_REASONS).toHaveLength(6)
    expect(previousStuckReasons(records, '  WRITE   abstract ', action)).toEqual(['Need an example!', 'Recent reason'])
    expect(previousStuckReasons(records, 'New task', action)).toEqual([])
    expect(previousStuckReasons([], title, action)).toEqual([])
  })

  it.each([
    ['I am stressed about my creative writing', 'emotion_motivation', 'emotion_elaboration'],
    ['Create a section and repeat the process', 'task_understanding', 'reflective_question'],
    ['I should eat.', 'context_conflict', 'direct_action'],
    ['Eating lunch', 'context_conflict', 'direct_action'],
    ['I can’t find the file', 'context_conflict', 'direct_action'],
    ['Other things keep distracting me', 'attention', 'reflective_question'],
    ['I am a perfectionist', 'quality_pressure', 'reflective_question'],
    ['The instructions are too complex', 'task_load', 'reflective_question'],
  ])('matches whole words in %s', (text, category, mode) => {
    const result = classifyStuckReason(text)
    expect(result).toBe(category)
    expect(classifyStuckResponseMode(text, result)).toBe(mode)
  })

  it('pairs each reason with one nearest prior trigger in the same session, including a dismissed prompt', () => {
    const trigger = (sessionId: string, minute: number): TrackEvent<'stuck.triggered'> => ({
      id: String(minute), timestamp: minute * 60000, date, type: 'stuck.triggered',
      payload: { sessionId, taskId: 't', microAction: action, elapsedSeconds: minute * 60 },
    })
    const reason = (sessionId: string, minute: number): TrackEvent<'stuck.reason'> => ({
      id: String(minute), timestamp: minute * 60000, date, type: 'stuck.reason',
      payload: { sessionId, taskId: 't', microAction: action, reason: String(minute), reasonSource: 'memory_chip' },
    })
    const a = trigger('a', 1), b = trigger('b', 2), dismissed = trigger('a', 4), later = trigger('a', 5)
    const first = reason('a', 3), second = reason('a', 6), other = reason('b', 7), orphan = reason('a', 8)
    const events = [second, a, b, later, other, first, orphan, dismissed]
    const { triggerByReason, reasonByTrigger } = pairStuckEvents(events)
    expect(triggerByReason.get(first)).toBe(a)
    expect(triggerByReason.get(second)).toBe(later)
    expect(triggerByReason.get(other)).toBe(b)
    expect(reasonByTrigger.get(later)).toBe('6')
    expect(reasonByTrigger.has(dismissed)).toBe(false)
    expect(triggerByReason.has(orphan)).toBe(false)
    expect(events[0]).toBe(second)
    const summary = buildDailySummary(date, events)
    expect(summary.stuckEvents.find(x => x.reason === '6')?.triggeredAt)
      .toBe(new Date(later.timestamp).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }))
  })
})

describe('Reflection suggestion attribution', () => {
  const messages = [{ role: 'assistant' as const, content: 'What happened today?' }]
  it('distinguishes a model-selected label from a local fill even when both are in the tag bank', async () => {
    reply({ candidates: [{ label: 'What approach helped today?' }] })
    const result = await generateSuggestions(messages, config)
    expect(result[0]).toEqual({ label: 'What approach helped today?', source: 'model' })
    expect(result[1].source).toBe('preset')
  })
  it('identifies the local fallback on an empty model response', async () => {
    reply({ candidates: [] })
    const result = await generateSuggestions(messages, config)
    expect(result.length).toBeGreaterThan(0)
    expect(result.every(item => item.source === 'fallback')).toBe(true)
  })
})
