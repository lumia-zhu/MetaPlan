import type { TrackEvent } from './types'

// A new trigger supersedes a dismissed prompt. Each submission consumes at most one trigger.
export function pairStuckEvents(events: readonly TrackEvent[]) {
  const pending = new Map<string, TrackEvent>()
  const triggerByReason = new Map<TrackEvent, TrackEvent>()
  const reasonByTrigger = new Map<TrackEvent, string>()
  const relevant = events.filter(e => e.type === 'stuck.triggered' || e.type === 'stuck.reason')
  for (const event of relevant.sort((a, b) => a.timestamp - b.timestamp)) {
    const { sessionId, reason } = event.payload as { sessionId: string; reason?: string }
    if (!sessionId) continue
    if (event.type === 'stuck.triggered') {
      pending.set(sessionId, event)
      continue
    }
    const trigger = pending.get(sessionId)
    if (!trigger) continue
    pending.delete(sessionId)
    triggerByReason.set(event, trigger)
    reasonByTrigger.set(trigger, reason ?? '')
  }
  return { triggerByReason, reasonByTrigger }
}
