import type { StuckReasonRecord } from './memory-manager'

export type StuckInputSource = 'self' | 'common_chip' | 'memory_chip'

export const STUCK_COMMON_REASONS = [
  'I am not sure what to do next',
  'This feels too hard or complex to start',
  'I do not know where to find the information',
  'Other things keep distracting me',
  'I am worried it will not be good enough',
  'I feel low and do not want to work on it',
]

const commonLabels = [
  ...STUCK_COMMON_REASONS,
  '不确定下一步该做什么', '这一步太难/复杂了，不知道从哪开始', '不确定去哪找需要的信息',
  '总是被其他事情分心', '担心做出来不够好', '心情不好，不太想做',
]

function key(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

// Match the task, never just a generic action such as "open the file".
export function previousStuckReasons(records: readonly StuckReasonRecord[], task: string, step: string): string[] {
  const title = key(task)
  if (!title) return []
  const action = key(step)
  const seen = new Set(commonLabels.map(key))
  const matches = records.slice().reverse().filter(r => key(r.taskTitle) === title)
  if (action) matches.sort((a, b) => Number(key(b.microAction) === action) - Number(key(a.microAction) === action))
  const reasons: string[] = []
  for (const item of matches) {
    const reason = item.reason.trim()
    const id = key(reason)
    if (!id || seen.has(id)) continue
    seen.add(id)
    reasons.push(reason)
    if (reasons.length === 2) break
  }
  return reasons
}
