import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { appendActivityRecords, appendTrackerEvents, getUserDir, saveMoodRecord, saveTasks, safeWriteJSON } from './storage'

const subjects = ['Read the design paper', 'Outline a seminar talk', 'Review lecture notes', 'Prepare a study guide', 'Draft two discussion questions']
const pad = (n: number) => String(n).padStart(2, '0')

export function seedDemo(now = new Date()): void {
  const marker = join(getUserDir(), 'synthetic-v1.json')
  if (existsSync(marker)) return
  for (let day = 13; day >= 0; day--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - day, 8)
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    const events: object[] = []
    const activity = []
    const tasks = []
    const at = (minutes: number) => d.getTime() + minutes * 60000
    for (let i = 0; i < 3; i++) {
      const title = subjects[(day + i) % subjects.length]
      const id = `demo-${date}-${i}`
      const completed = day > 0 ? i !== 2 || day % 3 !== 0 : i === 0 && now.getHours() >= 10
      tasks.push({ id, title, note: '', priority: ['medium','high','low'][i], completed, createdAt: Math.min(at(i), now.getTime()) })
      if (!completed) continue
      const start = 30 + i * 170 + (day % 4) * 15
      const duration = 20 + (day * 7 + i * 11) % 31
      const info = { taskId: id, taskTitle: title, sessionId: id + '-s' }
      const add = (type: string, minute: number, fields: object = {}) => {
        events.push({ type, id: id + '-' + type, date, logicalDate: date, timestamp: at(minute), payload: { ...info, ...fields } })
      }
      add('session.started', start)
      add('plan.first_micro', start, { microAction: 'Open my notes', source: 'self' })
      if (i === 1 && day % 2) {
        add('stuck.triggered', start + 10, { microAction: 'Draft the outline', elapsedSeconds: 600 })
        add('stuck.reason', start + 11, { microAction: 'Draft the outline', reason: 'I need a concrete example', reasonSource: 'self' })
      }
      add('exec.micro_completed', start + duration, { microAction: 'Review the first section', actualSeconds: duration * 60 })
      add('session.ended', start + duration, { totalDurationSeconds: duration * 60, completedMicroSteps: 1, endReason: 'task_done' })
      add('session.macro_completed', start + duration, { completedVia: 'manual' })
      for (let j = 0; j < duration * 2; j++) {
        const active = 10 + j % 6
        activity.push({ ts: at(start + j / 2), idle: 0, totalSamples: 15, activeSamples: active, activeRatio: active / 15,
          appUsage: { [i === 0 ? 'PDF Reader' : 'Notes']: active } })
      }
    }
    if (!saveTasks(date, tasks) || !saveMoodRecord({ date, mood: day % 3 === 0 ? 3 : 4, note: '', updatedAt: Math.min(at(0), now.getTime()) })
      || !appendActivityRecords(date, activity) || !appendTrackerEvents(date, events)) throw new Error('Demo initialization failed')
  }
  safeWriteJSON(marker, { synthetic: true })
}

export function demoResponse(messages: { role: string; content: unknown }[], stream: boolean): Response {
  const system = String(messages[0]?.content ?? '')
  const transcript = JSON.stringify(messages)
  let content: string
  if (system.includes('tiny, concrete physical actions')) {
    content = JSON.stringify([{ action: 'Open the relevant document', note: 'Just get it ready' },
      { action: 'Write a rough first line', note: 'You can change it later' }])
  } else if (system.includes('extract reusable reflection memory')) {
    content = JSON.stringify({ summary: '', commitments: [] })
  } else if (/\[INITIAL STUCK REFLECTION\]/.test(transcript)) {
    content = messages.length > 2 ? 'Would it help to try just one example and then decide what comes next?'
      : 'What part of this step feels most difficult to begin?'
  } else if (!stream) {
    content = '[]'
  } else {
    content = messages.length > 2
      ? 'What is one small change you would like to try next time?'
      : 'Think about the tasks you started this week. What made one easier to begin? <!-- SUGGESTIONS: ["Which tasks were easier to start?", "What interrupted my progress?"] -->'
  }
  if (!stream) return Response.json({ choices: [{ message: { role: 'assistant', content } }] })
  const frame = JSON.stringify({ choices: [{ delta: { content } }] })
  return new Response(`data: ${frame}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
}
