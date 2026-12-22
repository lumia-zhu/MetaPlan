/**
 * ReflectionChat —— AI 反思对话窗
 *
 * 开放式反思对话，围绕元认知四个方向自然推进
 * 对话历史在组件内管理
 */

import { useState, useEffect, useRef, useCallback, useImperativeHandle, forwardRef } from 'react'
import { tracker } from '../services/tracker'
import type { ReflectionSuggestion, AIConfig, ReflectionMemoryRelation, ReflectionMessage, MessageContentPart, ReflectionStyle, VisualTarget } from '../services/ai'
import { chatReflectionStream, generateSuggestions, getReflectionTagBank, selectReflectionMemoryRelations, selectReflectionVisualFocus } from '../services/ai'
import { finishReflection, type RawReflection } from '../services/reflection-memory'

interface ChatBubble {
  role: 'user' | 'assistant'
  content: string
  timestamp: number
  visualRef?: VisualRef | null
}

/**
 * 图表 ID 映射表
 *
 * AI 在输出中使用 【chart:xxx】 格式引用图表，前端解析 ID 后：
 * - 用 domId 找到对应的 DOM 元素进行滚动/高亮
 * - 用 label 替换为用户友好的中文名显示
 *
 * 这样匹配逻辑是精确的英文 ID 比对，不依赖中文模糊匹配，成功率接近 100%
 */
const CHART_ID_MAP: Record<string, { domId: string; label: string }> = {
  // 日视图图表
  'completion-rate': { domId: 'chart-completion-rate', label: 'Completion rate' },
  'metrics':         { domId: 'chart-key-metrics',     label: 'Key metrics' },
  'task-duration':   { domId: 'chart-task-duration',   label: 'Task time' },
  'activity':        { domId: 'chart-activity-heatmap', label: 'Activity distribution' },
  'rhythm':          { domId: 'chart-rhythm',           label: 'Computer activity' },
  'app-usage':       { domId: 'chart-app-usage',        label: 'App usage' },
  // 周视图图表
  'week-completion': { domId: 'chart-week-completion', label: 'Daily task completion' },
  'week-metrics':    { domId: 'chart-week-metrics',    label: 'Weekly summary metrics' },
  'week-ranking':    { domId: 'chart-week-ranking',    label: 'Task ranking' },
  'week-heatmap':    { domId: 'chart-week-heatmap',    label: 'Activity heatmap' },
  'week-rhythm':     { domId: 'chart-week-rhythm',     label: 'Computer activity' },
  'week-app-usage':  { domId: 'chart-week-app-usage',  label: 'Weekly app usage' },
}

const STREAM_CHART_FALLBACK_DELAY_MS = 700
const SUGGESTIONS_PER_PAGE = 3

const FALLBACK_SUGGESTIONS: Record<'daily' | 'weekly', string[]> = {
  daily: ['What worked today that I could reuse?', 'Which tasks are still only plans?', 'What was I doing while my computer was active?'],
  weekly: ['What is worth keeping?', 'Which tasks stayed on the list only?', 'What was I doing while my computer was active?'],
}

type ReflectionAction =
  | 'compare'
  | 'suggest'
  | 'guide'
  | 'close'
  | 'comfort'
  | 'soften_stuck'
  | 'extract_strategy'
  | 'probe_strategy'
  | 'explain_topic'
  | 'open'

type ReflectionTopic =
  | 'overall'
  | 'task'
  | 'time'
  | 'mood'
  | 'stuck'
  | 'strategy'
  | 'unknown'

type ReflectionScope =
  | 'today_vs_yesterday'
  | 'today_vs_recent_days'
  | 'this_week_days'
  | 'current_period'
  | 'unspecified'

interface ReflectionTurnFrame {
  action: ReflectionAction
  topic: ReflectionTopic
  scope: ReflectionScope
  source: 'input' | 'suggestion'
  constraints: string[]
}

function hasAny(text: string, keywords: string[]): boolean {
  return keywords.some(keyword => text.includes(keyword))
}

function detectFreeReflectionFrame(
  text: string,
  source: 'input' | 'suggestion',
  mode: 'daily' | 'weekly',
): ReflectionTurnFrame {
  const normalized = text.trim().toLowerCase()

  const hasYesterday = hasAny(normalized, ['yesterday', '昨天'])
  const hasRecentDays = hasAny(normalized, ['recent days', 'last few days', 'past few days', '前几天', '最近几天', '这几天', '这两天'])
  const hasComparisonTopic = hasAny(normalized, ['different', 'difference', 'change', 'compare', 'comparison', 'yesterday', 'recent days', 'last few days', '前几天', '昨天', '不同', '变化', '对比', '最近几天', '这几天', '这两天'])
  const hasMoodTopic = hasAny(normalized, ['mood', 'state', 'emotion', 'feeling', '心情', '状态', '情绪'])
  const hasMoodBehaviorTopic = hasAny(normalized, ['in this mood', 'in this state', 'easier to start', 'easier to stop', '这种心情下', '这种状态下', '心情下', '状态下', '更容易开始', '更容易中断'])
  const hasMoodRhythmTopic = hasMoodTopic && (
    hasAny(normalized, ['different moods', 'different states', 'days with different moods', '不同心情', '不同状态', '心情不同', '状态不同', '不同心情的日子', '不同状态的日子'])
    || (hasAny(normalized, ['task rhythm', 'how tasks changed', 'rhythm differences', 'task differences', '任务节奏', '任务怎么变', '节奏有什么不同', '任务有什么不同']) && hasComparisonTopic)
  )
  const hasTimeTopic = hasAny(normalized, ['time', 'active', 'busiest', 'peak', 'computer was on', 'when', 'what hour', '时间', '最活跃', '最忙', '高峰', '电脑开着', '哪段', '几点'])
  const hasTaskTopic = hasAny(normalized, ['task', 'progress', 'continue', 'plan', 'finish', 'complete', '任务', '推进', '连续', '停在计划', '没写进计划', '做完', '完成'])
  const hasStuckTopic = hasAny(normalized, ['stuck', 'interrupt', 'stopped', 'could not continue', 'too hard', 'overwhelmed', '卡住', '中断', '停下来', '做不下去', '压力大', '太难', '接不上'])
  const hasStrategyTopic = hasAny(normalized, ['subtask', 'small task', 'break down', 'open first', 'start', '子任务', '小任务', '拆', '先打开', '先做', '启动'])
  const hasProposedStrategy = hasAny(normalized, [
    'i could', 'i might', 'maybe i', 'next time', 'i should', 'i want to try', 'what if i',
    'i could try', 'perhaps i', 'maybe start',
    '我可以', '下次', '也许我', '要不我', '我想试试',
  ])
  const hasEmotion = hasAny(normalized, ['emotion', 'mood', 'state', 'annoyed', 'tired', 'anxious', 'low', 'upset', 'pressure', 'unmotivated', '情绪', '心情', '状态', '烦', '累', '焦虑', '低落', '难受', '压力', '不想做', '没动力', '崩'])

  const topic: ReflectionTopic = hasMoodTopic
    ? 'mood'
    : hasTimeTopic
      ? 'time'
      : hasTaskTopic
        ? 'task'
        : hasStuckTopic
          ? 'stuck'
          : hasStrategyTopic
            ? 'strategy'
            : hasComparisonTopic
              ? 'overall'
              : 'unknown'

  const scope: ReflectionScope = hasYesterday
    ? 'today_vs_yesterday'
    : hasRecentDays
      ? 'today_vs_recent_days'
      : mode === 'weekly' && hasComparisonTopic
        ? 'this_week_days'
        : source === 'suggestion'
          ? 'current_period'
          : 'unspecified'

  const constraints: string[] = []
  if (scope === 'today_vs_yesterday') {
    constraints.push('The user explicitly asked about yesterday. Compare only the current date with yesterday.')
    constraints.push('Do not expand the comparison to recent days, previous sessions, a 13-day average, or long-term patterns.')
    constraints.push('If yesterday has no data, state that clearly instead of forcing a comparison.')
  } else if (scope === 'today_vs_recent_days') {
    constraints.push('The user asked about changes over recent days. A multi-day comparison is allowed; do not frame it as only yesterday.')
  } else if (scope === 'this_week_days') {
    constraints.push('In weekly view, compare dates within the week rather than framing this as a daily today/yesterday comparison.')
  }

  if (topic === 'mood') {
    constraints.push('Mood or state is background only. Do not claim that mood caused completion or interruption.')
    if (hasMoodRhythmTopic) {
      constraints.push('The user asked how task rhythm differs across mood or state records. Group or compare by daily mood first, then examine completion, task count, focus time, starts, and interruptions for those dates.')
      constraints.push('Do not replace daily mood records with stuck counts, memories, or vague labels such as "a bad state." Stuck moments are supporting rhythm evidence only.')
    }
    if (hasMoodBehaviorTopic) constraints.push('The user asked about task rhythm in the context of mood. Do not ask what caused the mood.')
  }
  if (topic === 'time') constraints.push('Computer activity does not equal task completion. Do not guess specific content.')
  if (topic === 'task') constraints.push('Prioritize task status, duration, and activity rather than only overall completion rate.')
  if (topic === 'stuck') constraints.push('Do not default to asking why the user got stuck; make the question lighter first.')

  if (hasAny(normalized, ['done', "that's all", 'stop', 'enough', 'no more', '差不多', '结束', '先这样', '可以了', '不用了', '没了'])) {
    return { action: 'close', topic, scope, source, constraints }
  }
  if (hasAny(normalized, ['what can i do', 'how should i', 'any ideas', 'suggest', 'advice', '怎么办', '怎么做', '有什么办法', '有啥办法', '建议', '小招'])) {
    constraints.push('The user asked for an approach. Offer one small, low-pressure experiment they can try.')
    return { action: 'suggest', topic, scope, source, constraints }
  }
  if (hasAny(normalized, ["don't know what to talk about", "don't know what to say", "i don't know", 'anything', 'no idea', '不知道聊什么', '不知道说什么', '不知道', '随便', '都行', '没想法'])) {
    constraints.push('The user has no clear topic or may have low energy. Do not make them choose a topic.')
    constraints.push('Choose the lightest, easiest data angle: something that progressed, resumed later, or changed without requiring an explanation.')
    return { action: 'guide', topic, scope, source, constraints }
  }

  if (hasComparisonTopic) {
    constraints.push('Answer what is different first; do not only describe the current date.')
    return { action: 'compare', topic, scope, source, constraints }
  }
  if (hasProposedStrategy) {
    constraints.push('The user already named a possible approach. Do not restate, praise, or formalize it.')
    return { action: 'probe_strategy', topic: topic === 'unknown' ? 'strategy' : topic, scope, source, constraints }
  }
  if (hasMoodBehaviorTopic || hasTimeTopic || hasTaskTopic) {
    return { action: 'explain_topic', topic, scope, source, constraints }
  }
  if (source === 'suggestion') {
    constraints.push('The user selected an exploration direction. Explain why it is worth examining; do not ask whether they want to discuss it.')
    return { action: 'explain_topic', topic, scope, source, constraints }
  }

  if (hasEmotion) {
    const hasSource = hasAny(normalized, ['because', 'from', 'reason', 'before i started', 'while doing', '因为', '来自', '原因', '就是', '从', '开始前', '做着做着'])
    constraints.push(hasSource
      ? 'The user gave some context for the emotion. Acknowledge their words, then gently connect one data point.'
      : 'The user is expressing an emotion or state. Acknowledge it before praising completion, analyzing efficiency, or offering advice.')
    return { action: 'comfort', topic, scope, source, constraints }
  }

  if (hasStuckTopic) return { action: 'soften_stuck', topic, scope, source, constraints }
  if (hasStrategyTopic || hasAny(normalized, ['finished', 'completed', '做完', '完成'])) return { action: 'extract_strategy', topic, scope, source, constraints }
  return { action: 'open', topic, scope, source, constraints }
}

function buildFreeReflectionDirectorInstruction(
  text: string,
  source: 'input' | 'suggestion',
  mode: 'daily' | 'weekly',
): string {
  const frame = detectFreeReflectionFrame(text, source, mode)
  const nextLabel = mode === 'weekly' ? 'next week' : 'next time'
  const dataLabel = mode === 'weekly' ? 'weekly data' : "the day's data"

  const actionInstructionMap: Record<ReflectionAction, string> = {
    compare: 'The user is asking about differences. Explain what differs first, then decide whether one open question is useful. Do not rush into advice.',
    suggest: 'The user explicitly asked what to do. Offer one low-pressure experiment that is small, specific, and optional—not a full system.',
    guide: `The user has no clear topic or may have low energy. Start with a light acknowledgment such as "That's okay—we don't have to make this a big conversation." Then choose one easy angle from ${dataLabel}, preferably something that progressed, resumed, or went better than expected. Ask at most one easy question. Keep the tone natural and light without exaggerated gamification.`,
    close: 'The user may want to end. Close with one small observation in one or two sentences. Do not retain them or introduce a new question.',
    comfort: 'The user is expressing an emotion or state. Acknowledge it before praising completion, analyzing efficiency, or offering advice.',
    soften_stuck: `The user is describing difficulty or being stuck. Do not ask "why did you get stuck?" Make it lighter by focusing on how ${nextLabel} could take less effort or which part could become smaller.`,
    extract_strategy: `The user described something they already did. Do not explain why it worked or turn it into a next-time plan. Ask one short question about the condition that made it useful, or whether a nearby difficulty was actually a different problem.`,
    probe_strategy: `The user already proposed an approach. Do not restate it in nicer words, do not praise it as a plan, and do not schedule it as an experiment. Ask one short question that helps them see which difficulty it would change, or what from ${dataLabel} would confirm it.`,
    explain_topic: `The user selected or raised an exploration direction. Use one clue from ${dataLabel} to explain why it is worth examining. If context is still missing, ask only one gentle question and do not offer advice too early.`,
    open: `The user is adding context freely. Default to one short take-up and one process question. Do not summarize a pattern for them unless they asked what it means.`,
  }

  return [
    '[Free reflection routing]',
    `User's words: ${text}`,
    'Structured interpretation:',
    `- action: ${frame.action}`,
    `- topic: ${frame.topic}`,
    `- scope: ${frame.scope}`,
    `- source: ${frame.source}`,
    'Constraints for this turn:',
    ...frame.constraints.map(item => `- ${item}`),
    `- ${actionInstructionMap[frame.action]}`,
    "- If this interpretation conflicts with the user's explicit subject, time range, or limits, follow the user's words.",
    '- This is an internal conversation-management instruction. Do not mention action/topic/scope/source in the response.',
    '- Choose only one core action for this turn. Do not force a fixed acknowledgment + data + advice + encouragement structure.',
    '- Keep the visible reply to at most 2 short paragraphs. Do not recap two task durations or lecture about why a strategy works.',
  ].join('\n')
}

function buildMemoryRelationInstruction(relations: ReflectionMemoryRelation[]): string {
  if (relations.length === 0) return ''
  const relation = relations[0]
  const styleText = relation.useStyle === 'suggestion'
    ? 'Do not turn this memory into a scheduled experiment unless the user asked what to do. Prefer one question about whether this time was the same friction or a different one.'
    : relation.relation === 'similar_pattern' || relation.relation === 'reuse_strategy' || relation.relation === 'positive_change'
      ? 'Do not retell this memory as a conclusion. If you use it, ask whether this time was the same difficulty or a different one.'
      : 'Mention it lightly only if it is naturally relevant; otherwise omit it.'

  return [
    '[Available memory relationship]',
    `Relationship: ${relation.relation}`,
    `Past memory: ${relation.memoryText}`,
    `Current evidence: ${relation.currentEvidence}`,
    relation.reason ? `Why it is relevant: ${relation.reason}` : '',
    `How to use it: ${styleText}`,
    "Boundary: cite at most this one memory per turn. Follow the user's words, scope, and evidence priority in [Free reflection routing]. Use memory alongside current data, never instead of it.",
    'Do not open with "This resembles something you mentioned earlier" and then explain the pattern for the user.',
    'Never say "You did this again..." or "Last time you clearly..." and do not ask whether the user followed through before.',
  ].filter(Boolean).join('\n')
}

function buildSuggestionPool(items: ReflectionSuggestion[], mode: 'daily' | 'weekly'): ReflectionSuggestion[] {
  const standardTags = mode === 'daily' ? FALLBACK_SUGGESTIONS.daily : getReflectionTagBank(mode)
  const pool = new Map<string, ReflectionSuggestion>()
  for (const { label: raw, source } of items) {
    const label = cleanSuggestionLabel(raw)
    if (!label || pool.has(label) || (mode === 'daily' && /[\u4e00-\u9fff]/.test(label))) continue
    if (standardTags.includes(label) || isSafeCustomSuggestion(label)) pool.set(label, { label, source })
  }
  if (pool.size > 0) {
    for (const label of standardTags) {
      if (pool.size >= 9) break
      if (!pool.has(label)) pool.set(label, { label, source: 'preset' })
    }
  }
  return Array.from(pool.values()).slice(0, 9)
}

function getSuggestionPage(pool: ReflectionSuggestion[], page: number): ReflectionSuggestion[] {
  if (pool.length === 0) return []
  const pageCount = Math.max(Math.ceil(pool.length / SUGGESTIONS_PER_PAGE), 1)
  const start = (page % pageCount) * SUGGESTIONS_PER_PAGE
  const batch = pool.slice(start, start + SUGGESTIONS_PER_PAGE)
  return batch.length > 0 ? batch : pool.slice(0, SUGGESTIONS_PER_PAGE)
}

function getInitialSuggestionPage(pool: ReflectionSuggestion[], seed: string): number {
  const pageCount = Math.max(Math.ceil(pool.length / SUGGESTIONS_PER_PAGE), 1)
  if (pageCount <= 1) return 0

  const dateMatch = seed.match(/\d{4}-\d{2}-(\d{2})/)
  if (dateMatch) return (Number(dateMatch[1]) - 1) % pageCount

  let hash = 0
  for (const char of seed) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  }
  return hash % pageCount
}

export type VisualFocusType = 'activity-hour' | 'activity-range' | 'task-duration' | 'metric' | 'app-usage'

export type VisualFocusRef = Extract<VisualRef, { kind: 'focus' }>

export type VisualRef =
  | { kind: 'chart'; chartId: string; label: string }
  | { kind: 'focus'; focusType: VisualFocusType; value: string; label: string; chartId?: string; targetId?: string; startHour?: number; endHour?: number }
  /** 同一图表内多项并列（当前用于多条应用时长） */
  | { kind: 'multi-focus'; chartId: string; label: string; refs: VisualFocusRef[] }

const FOCUS_TYPE_LABELS: Record<VisualFocusType, string> = {
  'activity-hour': 'Computer activity',
  'activity-range': 'Computer activity',
  'task-duration': 'Task',
  metric: 'Metric',
  'app-usage': 'App',
}

const METRIC_LABELS: Record<string, string> = {
  'completed-tasks': 'Tasks completed',
  'computer-usage': 'Computer use',
  'focus-minutes': 'Task time',
}

function chartIdToRef(chartId: string): Extract<VisualRef, { kind: 'chart' }> | null {
  const normalized = chartId.trim()
  if (!normalized) return null

  const direct = Object.entries(CHART_ID_MAP).find(([, entry]) => entry.domId === normalized)
  if (direct) {
    const [, entry] = direct
    return { kind: 'chart', chartId: entry.domId, label: entry.label }
  }

  const byKey = CHART_ID_MAP[normalized.replace(/^chart-/, '')] ?? CHART_ID_MAP[normalized]
  if (!byKey) return null
  return { kind: 'chart', chartId: byKey.domId, label: byKey.label }
}

function visualRefKey(ref: VisualRef): string {
  if (ref.kind === 'chart') return `chart:${ref.chartId}`
  if (ref.kind === 'multi-focus') return `multi:${ref.refs.map(r => r.targetId ?? `${r.focusType}:${r.value}`).join('|')}`
  return `focus:${ref.targetId ?? `${ref.focusType}:${ref.value}`}`
}

/** 轻量解析 Markdown 加粗：只支持 **重点文本**，避免引入完整 Markdown 渲染器 */
function parseBoldText(text: string, keyPrefix: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*)/g)
  return parts.map((part, i) => {
    const match = part.match(/^\*\*([^*]+)\*\*$/)
    if (!match) return <span key={`${keyPrefix}-${i}`}>{part}</span>
    return (
      <strong key={`${keyPrefix}-${i}`} className="font-semibold text-gray-800">
        {match[1]}
      </strong>
    )
  })
}

/** 把编号行里位于句子中间的图表引用移动到编号后，形成稳定扫读结构 */
function normalizeNumberedChartRefs(text: string): string {
  return text.split('\n').map((line) => {
    const match = line.match(/^(\s*[1-3]️⃣\s+)(?!【\s*chart:)(.*?)(【\s*chart:[^】]+】)(.*)$/i)
    if (!match) return line

    const [, prefix, before, chartRef, after] = match
    const sentence = `${before.trim()}${after.trimStart()}`
    return `${prefix}${chartRef}${sentence ? ` ${sentence}` : ''}`
  }).join('\n')
}

/** 清理 AI 流式输出里不该展示给用户的控制语法 */
function sanitizeAssistantDisplayText(text: string): string {
  let cleaned = text

  cleaned = cleaned
    .replace(/<!--\s*VISUAL_REF:[\s\S]*?-->/gi, '')
    .replace(/<!--\s*VISUAL_REF:[\s\S]*$/gi, '')
    .replace(/<!--\s*VISUAL_[\s\S]*$/gi, '')
    .replace(/<!--\s*VIS[\s\S]*$/gi, '')
    .replace(/<!--\s*V[\s\S]*$/gi, '')

  const suggestionStart = cleaned.search(/<!--\s*SUGGESTIONS:/i)
  if (suggestionStart >= 0) {
    cleaned = cleaned.slice(0, suggestionStart)
  }

  // 模型偶尔会把隐藏注释写坏，例如 "<!--SUG这周前半段GESTIONS..."。
  // 只要控制注释开始泄漏到正文，就从显示文本中截掉，避免暴露协议细节。
  const commentStart = cleaned.search(/<!--|<!|<\s*!--/i)
  if (commentStart >= 0) {
    cleaned = cleaned.slice(0, commentStart)
  }

  const brokenSuggestionsStart = cleaned.search(/SUG[\s\S]{0,80}?GESTIONS\s*:/i)
  if (brokenSuggestionsStart >= 0) {
    cleaned = cleaned.slice(0, brokenSuggestionsStart)
  }

  cleaned = cleaned
    .replace(/<!--\s*SUGGESTIONS:[\s\S]*?-->/gi, '')
    .replace(/^\s*.*SUGGESTIONS\s*:.*$/gim, '')
    .replace(/^\s*.*VISUAL_REF\s*:.*$/gim, '')
    .replace(/^\s*【\s*chart(?::[A-Za-z-]*)?\s*$/gim, '')
    .replace(/【\s*chart(?::[A-Za-z-]*)?$/gim, '')
    .replace(/^\s*【\s*focus(?::[^】]*)?\s*$/gim, '')
    .replace(/【\s*focus(?::[^】]*)?$/gim, '')

  // 把 3 个及以上连续换行压缩为 2 个，保证段落间距统一
  cleaned = normalizeNumberedChartRefs(cleaned).replace(/\n{3,}/g, '\n\n')
  return normalizeChatTypography(cleaned.trimEnd())
}

/** 统一弯引号/缩写空格，避免 It's 被排成 It' s */
function normalizeChatTypography(text: string): string {
  return text
    .replace(/[\u2018\u2019\u02BC\u2032]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u00A0/g, ' ')
    .replace(/(\w)'\s+(s|t|re|ll|ve|d|m)\b/gi, "$1'$2")
    .replace(/(\w)\s+'\s*(s|t|re|ll|ve|d|m)\b/gi, "$1'$2")
}

function sanitizeFocusValue(value: string): string | null {
  const cleaned = value
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned || cleaned.length > 40) return null
  if (/[<>【】]/.test(cleaned)) return null
  return cleaned
}

function buildFocusLabel(focusType: VisualFocusType, value: string): string {
  if (focusType === 'activity-hour') {
    const hour = Number(value)
    return Number.isInteger(hour) ? `Focus: computer activity ${hour}:00-${hour + 1}:00` : 'Focus: computer activity'
  }

  if (focusType === 'activity-range') {
    const match = value.match(/^(\d{1,2})-(\d{1,2})$/)
    if (match) return `Focus: computer activity ${Number(match[1])}:00-${Number(match[2])}:00`
    return 'Focus: computer activity'
  }

  if (focusType === 'metric') {
    return `Focus: ${METRIC_LABELS[value] ?? FOCUS_TYPE_LABELS[focusType]}`
  }

  return `Focus: ${FOCUS_TYPE_LABELS[focusType]} ${value}`
}

function visualTargetToRef(target: VisualTarget | null): VisualRef | null {
  if (!target) return null

  if (target.type === 'activity_hour') {
    const hour = target.startHour ?? Number(target.value)
    if (!Number.isInteger(hour)) return null
    return {
      kind: 'focus',
      focusType: 'activity-hour',
      value: String(hour),
      label: target.label,
      chartId: target.chartId,
      targetId: target.targetId,
      startHour: hour,
      endHour: hour + 1,
    }
  }

  if (target.type === 'activity_range') {
    if (!Number.isInteger(target.startHour) || !Number.isInteger(target.endHour)) return null
    return {
      kind: 'focus',
      focusType: 'activity-range',
      value: `${target.startHour}-${target.endHour}`,
      label: target.label,
      chartId: target.chartId,
      targetId: target.targetId,
      startHour: target.startHour,
      endHour: target.endHour,
    }
  }

  const focusTypeMap = {
    task_duration: 'task-duration',
    metric: 'metric',
    app_usage: 'app-usage',
  } as const
  const focusType = focusTypeMap[target.type as keyof typeof focusTypeMap]
  if (!focusType) return null

  return {
    kind: 'focus',
    focusType,
    value: target.value ?? target.label,
    label: target.label,
    chartId: target.chartId,
    targetId: target.targetId,
  }
}

/** 将结构化解析出的多个 VisualTarget 转为气泡引用（仅并列多条应用时合成 multi-focus） */
function visualTargetsToVisualRef(targets: VisualTarget[]): VisualRef | null {
  if (targets.length === 0) return null

  const pairs = targets
    .map(t => ({ t, ref: visualTargetToRef(t) }))
    .filter((p): p is { t: VisualTarget; ref: VisualFocusRef } => Boolean(p.ref))

  if (pairs.length === 0) return null
  if (pairs.length === 1) return pairs[0].ref

  const allApps = pairs.every(p => p.t.type === 'app_usage')
  if (!allApps) return pairs[0].ref

  const chartId = pairs[0].t.chartId
  const aligned = pairs.filter(p => p.t.chartId === chartId)
  if (aligned.length <= 1) return aligned[0]?.ref ?? pairs[0].ref

  return {
    kind: 'multi-focus',
    chartId,
    label: aligned.map(p => p.t.label).join('、'),
    refs: aligned.map(p => p.ref),
  }
}

function visualTextContainsCandidate(text: string, candidate?: string): boolean {
  const normalizedText = text.trim().toLowerCase()
  const normalizedCandidate = candidate?.trim().toLowerCase()
  if (!normalizedText || !normalizedCandidate) return false

  return normalizedText.includes(normalizedCandidate) ||
    normalizedText.replace(/\s+/g, '').includes(normalizedCandidate.replace(/\s+/g, ''))
}

function visualRefMatchesAssistantText(ref: VisualRef, text: string): boolean {
  const visibleText = sanitizeAssistantDisplayText(text)
  if (ref.kind === 'multi-focus') {
    return ref.refs.every(item => visualRefMatchesAssistantText(item, visibleText))
  }
  if (ref.kind !== 'focus') return true
  if (ref.focusType !== 'app-usage' && ref.focusType !== 'task-duration') return true

  return visualTextContainsCandidate(visibleText, ref.value) ||
    visualTextContainsCandidate(visibleText, ref.label)
}

function parseVisualRefMarkers(text: string, visualTargets: VisualTarget[]): VisualRef[] {
  const refs: VisualRef[] = []
  const targetMap = new Map(visualTargets.map(target => [target.targetId, target]))
  const markerRe = /<!--\s*VISUAL_REF:\s*([\s\S]*?)\s*-->/gi

  for (const match of text.matchAll(markerRe)) {
    try {
      const payload = JSON.parse(match[1]) as { targetIds?: unknown; chartId?: unknown }
      if (Array.isArray(payload.targetIds)) {
        const targets = payload.targetIds
          .filter((id): id is string => typeof id === 'string')
          .map(id => targetMap.get(id))
          .filter((target): target is VisualTarget => Boolean(target))
        const ref = visualTargetsToVisualRef(targets)
        if (ref && visualRefMatchesAssistantText(ref, text)) refs.push(ref)
        continue
      }

      if (typeof payload.chartId === 'string') {
        const ref = chartIdToRef(payload.chartId)
        if (ref && hasLocalVisualTargets(ref.chartId, visualTargets)) continue
        if (ref) refs.push(ref)
      }
    } catch (e) {
      console.warn('[ReflectionChat] VISUAL_REF 标记解析失败:', e, match[1])
    }
  }

  return refs
}

function hasLocalVisualTargets(chartId: string, visualTargets: VisualTarget[]): boolean {
  return visualTargets.some(target => target.chartId === chartId)
}

function cleanSuggestionLabel(label: unknown): string | null {
  const cleaned = normalizeSuggestionDirection(String(label)
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/【\s*chart:[^】]*】/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/SUGGESTIONS\s*:.*$/gi, '')
    .replace(/\s+/g, ' ')
    .trim())

  if (!cleaned) return null
  if (cleaned.length < 4 || cleaned.length > 80) return null
  if (/chart:|SUGGESTIONS|<!--|\*\*/i.test(cleaned)) return null
  return cleaned
}

function isSafeCustomSuggestion(label: string): boolean {
  const normalized = label.trim()
  if (normalized.length < 6 || normalized.length > 80) return false
  if (/[\r\n"'“”‘’`]/.test(normalized)) return false
  if (/[a-z]:\\|\/|\\|\.\w{2,5}\b/i.test(normalized)) return false
  if (/\d{1,2}\s*[:：点]\s*\d{0,2}/.test(normalized)) return false
  if (/(cursor|edge|chrome|weixin|wechat|微信|word|excel|powerpoint|vscode|visual studio code)/i.test(normalized)) return false
  if (/(拖延|浪费|懒|自控|效率低|失败|糟糕|不够努力)/.test(normalized)) return false
  if (/(试试|建议|应该|必须|需要你|不如|可以先|记得|马上)/.test(normalized)) return false
  if (/(哪里需要变小|只收一个小发现|值得保留|顺的地方|小发现)/.test(normalized)) return false
  if (/^(完成率|指标卡片|任务用时|活动分布|电脑活动|应用使用时长|周汇总指标|任务排行)$/.test(normalized)) return false

  const hasTaskManagementAnchor = /(task|plan|start|progress|interrupt|stuck|rhythm|time|computer|mood|state|strategy|pattern|resume|stop|complete|duration|change|different|任务|计划|开始|推进|中断|卡住|节奏|时间|电脑|心情|状态|策略|规律|接上|停下|完成|用时|顺|不顺|变化|不同)/i.test(normalized)
  if (!hasTaskManagementAnchor) return false

  return /[？?]$/.test(normalized)
    || /^(what|which|where|when|why|how|is|are|today|this week|different|easier|always|computer|task|state|mood|哪些|哪里|哪段|什么|为什么|怎么|有没有|和|今天|这周|不同|更容易|总是|一直|列了|电脑|任务|状态|心情)/i.test(normalized)
}

function extractSuggestions(rawText: string): string[] {
  const match = rawText.match(/<!--\s*SUGGESTIONS:\s*(\[[\s\S]*?\])\s*-->/i)
  if (!match) return []

  try {
    const parsed = JSON.parse(match[1])
    if (!Array.isArray(parsed)) return []
    return parsed
      .map(cleanSuggestionLabel)
      .filter((item): item is string => Boolean(item))
      .slice(0, 3)
  } catch (e) {
    console.warn('[ReflectionChat] 解析探索方向失败:', e, match[1])
    return []
  }
}

function hasSuggestionMarkerIntent(rawText: string): boolean {
  return /<!--\s*SUG/i.test(rawText) || /SUG[\s\S]{0,80}?GESTIONS\s*:/i.test(rawText)
}

function normalizeSuggestionDirection(label: string): string {
  let normalized = label
    .replace(/^和前几天相比$/g, '和前几天的区别')
    .replace(/^停下来的是哪一步$/g, '分析卡顿情况')
    .replace(/^卡住后怎么继续的$/g, '分析卡顿情况')
    .replace(/^类似的一次卡住$/g, '分析卡顿情况')
    .replace(/(总被留到后面的|被留到后面的|一直没碰的|这几天都没动的|反复出现在计划里的)(学习|论文|英语|数学|课程|作业|复习|考试|编程|代码|项目|阅读|写作|实验|报告|文献|研究|开发|工作|课堂|学校|专业|实习)任务/g, '$1任务')
    .replace(/(列了但没开始的|计划里没写的|做了但没计划的|很快勾掉的|花最久的|顺手做完的|真正开始的)(学习|论文|英语|数学|课程|作业|复习|考试|编程|代码|项目|阅读|写作|实验|报告|文献|研究|开发|工作|课堂|学校|专业|实习)任务/g, '$1任务')
    .replace(/^(论文|英语|数学|课程|作业|复习|考试|编程|代码|项目|阅读|写作|实验|报告|文献|研究|开发|学习)任务(一直没开始|没开始|没推进|总被留下|总被留到后面)$/g, '列了但没开始的任务')
    .replace(/^(Cursor|Edge|Chrome|浏览器|Weixin|WeChat|微信|Word|Excel|PowerPoint|VS Code|Visual Studio Code).*(使用|时长|占用)$/i, '电脑开着时在做什么')
    .replace(/^\d{1,2}[点:：].*(学习|任务|推进|效率).*$/g, '哪些时间效率较高？')
    .replace(/^(上午|中午|下午|晚上|夜里).*(学习|任务|推进).*$/g, '更容易动起来的时间')

  normalized = normalized.replace(/\s+/g, ' ').trim()
  return normalized
}

function findFallbackChartRef(text: string): Extract<VisualRef, { kind: 'chart' }> | null {
  const chartMatch = text.match(/【\s*chart:([^】\s]+)\s*】/i)
  if (chartMatch) {
    const ref = chartIdToRef(chartMatch[1].trim().toLowerCase())
    if (ref) return ref
  }

  const keywordRules: [string[], string][] = [
    [['完成率', 'completion'],                       'completion-rate'],
    [['指标', '卡片', 'metrics'],                    'metrics'],
    [['用时', '时长', 'duration'],                   'task-duration'],
    [['应用使用', '应用时长', 'app-usage'],           'app-usage'],
    [['活动', '热力', '分布', '电脑活动', 'activity', 'heatmap', 'atmap'], 'activity'],
    [['节奏', '曲线', 'rhythm'],                     'rhythm'],
    [['week-completion', '每日任务', '日完成'],        'week-completion'],
    [['week-metrics', '周汇总', '周指标'],            'week-metrics'],
    [['week-ranking', '排行'],                       'week-ranking'],
    [['week-heatmap', '周热力', '周活动'],            'week-heatmap'],
    [['week-rhythm', '周节奏'],                      'week-rhythm'],
    [['week-app-usage', '周应用', '本周应用'],         'week-app-usage'],
  ]

  const bracketTexts = [...text.matchAll(/【([^】]+)】/g)].map(match => match[1].toLowerCase())
  for (const inner of bracketTexts) {
    for (const [keywords, id] of keywordRules) {
      if (keywords.some(kw => inner.includes(kw))) {
        const entry = CHART_ID_MAP[id]
        if (entry) return { kind: 'chart', chartId: entry.domId, label: entry.label }
      }
    }
  }

  return null
}

/**
 * 解析 AI 回复中的图表引用标签，返回 React 节点数组
 *
 * 支持两种格式（优先匹配新 ID 格式，兼容旧中文格式）：
 * - 新格式：【chart:rhythm】   → 精确 ID 匹配（推荐，成功率 ~100%）
 * - 旧格式：【节奏曲线】       → 关键词模糊匹配（兜底）
 */
function parseChartRefs(
  text: string,
  onRef: (ref: VisualRef) => void,
  focusState: { rendered: boolean },
  bubbleVisualRef?: VisualRef | null,
): React.ReactNode[] {
  // 匹配所有 【xxx】 模式（包括 【chart:xxx】 和 【中文】）
  const parts = text.split(/(【[^】]+】)/g)
  return parts.map((part, i) => {
    const match = part.match(/^【([^】]+)】$/)
    if (!match) return <span key={i}>{parseBoldText(part, `text-${i}`)}</span>

    const inner = match[1]

    const getRefForChartButton = (entry: { domId: string; label: string }): VisualRef => {
      if (bubbleVisualRef?.kind === 'multi-focus') {
        if (bubbleVisualRef.chartId === entry.domId) return bubbleVisualRef
      }
      if (bubbleVisualRef?.kind === 'focus') {
        const isExactChart = bubbleVisualRef.chartId === entry.domId
        const isActivityChart = bubbleVisualRef.chartId === 'chart-activity-heatmap' &&
          (entry.domId === 'chart-rhythm' || entry.domId === 'chart-activity-heatmap')
        if (isExactChart || isActivityChart) return bubbleVisualRef
      }
      return { kind: 'chart', chartId: entry.domId, label: entry.label }
    }

    const chartRefTitle = (entry: { label: string }) => {
      if (bubbleVisualRef?.kind === 'multi-focus') return `Click to highlight: ${bubbleVisualRef.label}`
      if (bubbleVisualRef?.kind === 'focus') return `Click to highlight ${bubbleVisualRef.label}`
      return `Click to view the ${entry.label} chart`
    }

    const renderChartButton = (entry: { domId: string; label: string }) => (
      <button
        key={i}
        onClick={() => onRef(getRefForChartButton(entry))}
        className="inline-flex items-center gap-0.5 text-blue-600 hover:text-blue-700
                   underline underline-offset-2 decoration-blue-300 hover:decoration-blue-500
                   transition-colors cursor-pointer font-medium"
        title={chartRefTitle(entry)}
      >
        📊 {entry.label}
      </button>
    )

    const renderFocusButton = (ref: Extract<VisualRef, { kind: 'focus' }>) => (
      <button
        key={i}
        onClick={() => onRef(ref)}
        className="inline-flex items-center gap-1 text-amber-700 hover:text-amber-800
                   underline underline-offset-2 decoration-amber-300 hover:decoration-amber-500
                   transition-colors cursor-pointer font-semibold"
        title={`Click to highlight ${ref.label}`}
      >
        ◉ {ref.label}
      </button>
    )

    // ---- 1. 重点局部高亮：【focus:activity-hour:14】 ----
    const focusMatch = inner.match(/^focus:([^:]+):(.+)$/i)
    if (focusMatch) {
      const focusType = focusMatch[1].trim() as VisualFocusType
      const value = sanitizeFocusValue(focusMatch[2])
      const isKnownType = Object.prototype.hasOwnProperty.call(FOCUS_TYPE_LABELS, focusType)

      if (isKnownType && value) {
        const label = buildFocusLabel(focusType, value)
        if (!focusState.rendered) {
          focusState.rendered = true
          return renderFocusButton({ kind: 'focus', focusType, value, label })
        }

        return <strong key={i} className="text-gray-700 font-semibold">{label.replace(/^Focus:\s*/, '')}</strong>
      }
    }

    // ---- 2. 精确 ID 匹配：【chart:week-heatmap】 ----
    const idMatch = inner.match(/^chart:(.+)$/)
    if (idMatch) {
      const entry = CHART_ID_MAP[idMatch[1]]
      if (entry) return renderChartButton(entry)
    }

    // ---- 3. 模糊 ID 匹配：AI 输出乱码时，在内容中搜索已知 chart ID ----
    const allChartIds = Object.keys(CHART_ID_MAP)
    for (const cid of allChartIds) {
      if (inner.includes(cid)) {
        return renderChartButton(CHART_ID_MAP[cid])
      }
    }

    // ---- 4. 中文 + 英文关键词兜底匹配 ----
    const keywordRules: [string[], string][] = [
      [['完成率', 'completion'],                       'completion-rate'],
      [['指标', '卡片', 'metrics'],                    'metrics'],
      [['用时', '时长', 'duration'],                   'task-duration'],
      [['应用使用', '应用时长', 'app-usage'],           'app-usage'],
      [['活动', '热力', '分布', 'activity', 'heatmap', 'atmap'], 'activity'],
      [['节奏', '曲线', 'rhythm'],                     'rhythm'],
      [['week-completion', '每日任务', '日完成'],        'week-completion'],
      [['week-metrics', '周汇总', '周指标'],            'week-metrics'],
      [['week-ranking', '排行'],                       'week-ranking'],
      [['week-heatmap', '周热力', '周活动'],            'week-heatmap'],
      [['week-rhythm', '周节奏'],                      'week-rhythm'],
      [['week-app-usage', '周应用', '本周应用'],         'week-app-usage'],
    ]
    for (const [keywords, id] of keywordRules) {
      if (keywords.some(kw => inner.toLowerCase().includes(kw))) {
        const entry = CHART_ID_MAP[id]
        if (entry) return renderChartButton(entry)
      }
    }

    // ---- 5. 都没匹配上：去掉【】，渲染为加粗文字 ----
    return <strong key={i} className="text-gray-700 font-semibold">{inner}</strong>
  })
}

function parseAssistantContent(
  text: string,
  onRef: (ref: VisualRef) => void,
  bubbleVisualRef?: VisualRef | null,
): React.ReactNode[] {
  const blocks = sanitizeAssistantDisplayText(text)
    .split(/\n{2,}/)
    .map(block => block.trim())
    .filter(Boolean)
  const focusState = { rendered: false }

  return blocks.map((block, i) => {
    const lines = block.split('\n')
    const isQuote = lines.every(line => /^>\s?/.test(line))

    if (isQuote) {
      return (
        <div
          key={i}
          className="reflection-quote border-l-2 border-gray-200 pl-3 py-0.5 text-gray-500"
        >
          {lines.map((line, j) => (
            <span key={j}>
              {j > 0 ? ' ' : null}
              {parseChartRefs(line.replace(/^>\s?/, ''), onRef, focusState, bubbleVisualRef)}
            </span>
          ))}
        </div>
      )
    }

    return (
      <p key={i}>
        {lines.map((line, j) => {
          const quoteMatch = line.match(/^>\s?(.*)$/)
          if (quoteMatch) {
            return (
              <span key={j} className="block border-l-2 border-gray-200 pl-3 py-0.5 text-gray-500">
                {parseChartRefs(quoteMatch[1], onRef, focusState, bubbleVisualRef)}
              </span>
            )
          }
          return (
            <span key={j}>
              {j > 0 ? ' ' : null}
              {parseChartRefs(line, onRef, focusState, bubbleVisualRef)}
            </span>
          )
        })}
      </p>
    )
  })
}

/** 持久化存储的聊天数据结构 */
interface SavedReflectionChat {
  bubbles: ChatBubble[]
  messages: ReflectionMessage[]
  step: number
  savedAt: number
}

export interface ReflectionChatHandle {
  /** 外部触发结束反思收尾流程（保存记忆等），完成后 resolve */
  triggerEnd: () => Promise<void>
}

interface ReflectionChatProps {
  /** 由 buildReflectionSystemPrompt 构建的系统提示词 */
  systemPrompt: string
  /** AI 配置 */
  aiConfig: AIConfig
  /** 反思模式：日反思 or 周反思，用于生成不同风格的探索方向 */
  mode?: 'daily' | 'weekly'
  /** 对话结构：默认采用自由反思；三段式切换暂时下线，保留类型方便恢复 */
  reflectionStyle?: ReflectionStyle
  /** 切换对话结构（暂时不在 UI 暴露） */
  onReflectionStyleChange?: (style: ReflectionStyle) => void
  /** 仪表板截图 base64（data:image/jpeg;base64,...） */
  screenshotBase64?: string | null
  /** 当前反思的日期 YYYY-MM-DD（用于截图消息中标注日期） */
  selectedDate?: string
  /** 存储标识，如 "2026-03-20" 或 "week-2026-03-20"，用于持久化聊天记录 */
  storageKey?: string
  /** 当前左侧真实可高亮目标，供结构化输出从中选择 */
  visualTargets?: VisualTarget[]
  /** 当前反思页数据摘要，供 memory matcher 判断记忆是否和本轮相关 */
  memoryMatchContext?: string
  /** 候选记忆胶囊，供 memory matcher 从中挑选关系线索 */
  memoryContext?: string
  /** 图表/重点位置引用回调：当用户点击 AI 消息中的引用标签时触发 */
  onVisualRef?: (ref: VisualRef) => void
  /** 反思完成回调（用于埋点） */
  onComplete?: (summary: string) => void
  /** 结束反思并关闭侧边栏 */
  onEndChat?: () => void
}

const ReflectionChat = forwardRef<ReflectionChatHandle, ReflectionChatProps>(function ReflectionChat({
  systemPrompt,
  aiConfig,
  mode = 'daily',
  reflectionStyle = 'free',
  // onReflectionStyleChange,
  screenshotBase64,
  selectedDate,
  storageKey,
  visualTargets = [],
  memoryMatchContext = '',
  memoryContext = '',
  onVisualRef,
  onComplete,
  onEndChat,
}, ref) {
  const [bubbles, setBubbles] = useState<ChatBubble[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [streaming, setStreaming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [chatActive, setChatActive] = useState(false) // false=等待AI首条, true=对话中
  const [restored, setRestored] = useState(false)
  const [restoredCount, setRestoredCount] = useState(0)
  const [storageReady, setStorageReady] = useState(false)
  const [restartKey, setRestartKey] = useState(0)
  const [suggestions, setSuggestions] = useState<ReflectionSuggestion[]>([])
  const [suggestionPool, setSuggestionPool] = useState<ReflectionSuggestion[]>([])
  const [suggestionPage, setSuggestionPage] = useState(0)
  const [endingState, setEndingState] = useState<'idle' | 'saving' | 'saved'>('idle')
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const messagesRef = useRef<ReflectionMessage[]>([])
  const initCalledRef = useRef(false)
  const streamCleanupRef = useRef<(() => void) | null>(null)
  const triggeredVisualRefKeysRef = useRef<Set<string>>(new Set())
  const sessionChanged = useRef(false)
  const rawSessionRef = useRef<RawReflection>({
    date: selectedDate || new Date().toISOString().slice(0, 10),
    mode,
    status: 'in_progress',
    startedAt: Date.now(),
    messages: [],
  })

  /** 追加消息到 raw session 并持久化 */
  const persistRawMessage = useCallback((role: 'user' | 'assistant', content: string) => {
    const session = rawSessionRef.current
    sessionChanged.current = true
    session.messages.push({ role, content, ts: Date.now() })
    const key = storageKey || session.date
    window.electronAPI.saveRawSession(key, session).catch(e =>
      console.warn('[Memory] raw session 保存失败:', e)
    )
    window.electronAPI.saveAIConversation({
      conversationId: `reflection-${key}`,
      conversationType: 'reflection',
      date: session.date,
      logicalDate: session.date,
      mode: session.mode,
      status: session.status,
      startedAt: session.startedAt,
      savedAt: Date.now(),
      messages: session.messages,
      metadata: { storageKey: key },
    }).catch(e => console.warn('[Conversation] 反思对话保存失败:', e))
  }, [storageKey])

  const suggestionGeneration = useRef(0)
  const applySuggestionPool = useCallback((items: ReflectionSuggestion[]) => {
    const pool = buildSuggestionPool(items, mode)
    const initialPage = getInitialSuggestionPage(pool, `${storageKey ?? rawSessionRef.current.date}:${mode}:${restartKey}`)
    setSuggestionPool(pool)
    setSuggestionPage(initialPage)
    setSuggestions(getSuggestionPage(pool, initialPage))
  }, [mode, restartKey, storageKey])

  const clearSuggestions = useCallback(() => {
    suggestionGeneration.current++
    setSuggestionPool([])
    setSuggestionPage(0)
    setSuggestions([])
  }, [])

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      scrollRef.current?.scrollTo({
        top: scrollRef.current.scrollHeight,
        behavior: 'smooth',
      })
    })
  }, [])

  useEffect(() => {
    return () => { streamCleanupRef.current?.() }
  }, [])

  const sendToAI = useCallback((
    newMessages: ReflectionMessage[],
    options: { suppressSuggestions?: boolean } = {},
  ): Promise<string | null> => {
    setLoading(true)
    setStreaming(false)
    setError(null)
    triggeredVisualRefKeysRef.current.clear()

    return new Promise((resolve) => {
      const placeholder: ChatBubble = {
        role: 'assistant',
        content: '',
        timestamp: Date.now(),
      }
      setBubbles(prev => [...prev, placeholder])

      let settled = false
      let gotActivity = false
      let streamedText = ''
      let pendingChartFallback: {
        timer: number
        ref: Extract<VisualRef, { kind: 'chart' }>
      } | null = null
      const TIMEOUT_MS = 60_000
      const startTime = Date.now()

      const clearPendingChartFallback = () => {
        if (pendingChartFallback) {
          window.clearTimeout(pendingChartFallback.timer)
          pendingChartFallback = null
        }
      }

      const flushPendingChartFallback = () => {
        const pending = pendingChartFallback
        clearPendingChartFallback()
        if (pending && triggeredVisualRefKeysRef.current.size === 0) {
          triggerVisualRef(pending.ref, 0)
        }
      }

      const timeoutId = setTimeout(() => {
        if (settled || gotActivity) return
        settled = true
        clearPendingChartFallback()
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1)
        console.warn(`[ReflectionChat] ${elapsed}s 超时，未收到任何 AI 响应。消息数: ${newMessages.length}`)
        streamCleanupRef.current?.()
        setStreaming(false)
        setLoading(false)
        setError('The AI response timed out. Please try again.')
        setBubbles(prev => prev.slice(0, -1))
        resolve(null)
      }, TIMEOUT_MS)

      const finishAssistantMessage = (
        rawContent: string,
        visualRef: VisualRef | null,
        source: 'structured' | 'stream',
      ): string | null => {
        const content = sanitizeAssistantDisplayText(rawContent).trim()
        if (!content) return null

        if (source === 'stream' && !options.suppressSuggestions) {
          const generation = ++suggestionGeneration.current
          const cleanedSuggestions = extractSuggestions(rawContent)
          if (cleanedSuggestions.length > 0) {
            console.log('[ReflectionChat] 内嵌探索方向:', cleanedSuggestions)
            applySuggestionPool(cleanedSuggestions.map(label => ({ label, source: 'model' })))
          } else {
            const shouldFallbackOnEmpty = hasSuggestionMarkerIntent(rawContent)
            const fallback: ReflectionSuggestion[] = shouldFallbackOnEmpty && reflectionStyle === 'structured'
              ? FALLBACK_SUGGESTIONS[mode].map(label => ({ label, source: 'fallback' }))
              : []
            void generateSuggestions(
              [
                ...newMessages,
                { role: 'assistant', content },
              ],
              aiConfig,
              mode,
              reflectionStyle,
            ).then(generated => {
              if (generation === suggestionGeneration.current) applySuggestionPool(generated.length ? generated : fallback)
            }).catch(() => {
              if (generation === suggestionGeneration.current) applySuggestionPool(fallback)
            })
          }
        }

        setBubbles(prev => {
          const updated = [...prev]
          const last = updated[updated.length - 1]
          if (last?.role === 'assistant') {
            updated[updated.length - 1] = { ...last, content, visualRef }
          }
          return updated
        })

        messagesRef.current = [
          ...newMessages,
          { role: 'assistant', content },
        ]
        persistRawMessage('assistant', content)
        return content
      }

      const attachVisualRefToBubble = (visualRef: VisualRef) => {
        setBubbles(prev => prev.map(bubble =>
          bubble.role === 'assistant' && bubble.timestamp === placeholder.timestamp
            ? { ...bubble, visualRef }
            : bubble
        ))
      }

      const triggerVisualRef = (visualRef: VisualRef, delayMs = 300): boolean => {
        const key = visualRefKey(visualRef)
        if (triggeredVisualRefKeysRef.current.has(key)) return false
        triggeredVisualRefKeysRef.current.add(key)

        attachVisualRefToBubble(visualRef)
        if (onVisualRef) {
          window.setTimeout(() => onVisualRef(visualRef), delayMs)
        }
        return true
      }

      const scheduleChartFallback = (chartRef: Extract<VisualRef, { kind: 'chart' }>) => {
        if (hasLocalVisualTargets(chartRef.chartId, visualTargets)) return
        if (pendingChartFallback || triggeredVisualRefKeysRef.current.size > 0) return
        pendingChartFallback = {
          ref: chartRef,
          timer: window.setTimeout(() => {
            const pending = pendingChartFallback
            pendingChartFallback = null
            if (pending && triggeredVisualRefKeysRef.current.size === 0) {
              triggerVisualRef(pending.ref, 0)
            }
          }, STREAM_CHART_FALLBACK_DELAY_MS),
        }
      }

      const selectVisualFocusAfterStream = async (content: string, fallbackChartRef: Extract<VisualRef, { kind: 'chart' }> | null) => {
        const hasStreamTriggeredRef = triggeredVisualRefKeysRef.current.size > 0
        let visualRef: VisualRef | null = null

        if (!hasStreamTriggeredRef && visualTargets.length > 0) {
          const selected = await selectReflectionVisualFocus(content, aiConfig, visualTargets)
          visualRef = visualTargetsToVisualRef(selected.result?.visualFocusTargets ?? [])
          if (visualRef && !visualRefMatchesAssistantText(visualRef, content)) {
            visualRef = null
          }
        }

        if (visualRef) {
          triggerVisualRef(visualRef)
          return
        }

        if (!hasStreamTriggeredRef && fallbackChartRef) {
          triggerVisualRef(fallbackChartRef)
        }
      }

      void (async () => {
        chatReflectionStream(
        newMessages,
        aiConfig,
        (delta) => {
          gotActivity = true
          streamedText += delta
          const explicitRefs = parseVisualRefMarkers(streamedText, visualTargets)
          if (explicitRefs.length > 0) {
            clearPendingChartFallback()
          }
          for (const ref of explicitRefs) {
            triggerVisualRef(ref, 0)
          }
          if (triggeredVisualRefKeysRef.current.size === 0) {
            const fallbackChartRef = findFallbackChartRef(streamedText)
            if (fallbackChartRef) scheduleChartFallback(fallbackChartRef)
          }
          setStreaming(true)
          setLoading(false)
          setBubbles(prev => {
            const updated = [...prev]
            const last = updated[updated.length - 1]
            if (last?.role === 'assistant') {
              updated[updated.length - 1] = { ...last, content: sanitizeAssistantDisplayText(streamedText) }
            }
            return updated
          })
        },
        (fullText) => {
          if (settled) return
          settled = true
          clearTimeout(timeoutId)
          flushPendingChartFallback()
          const elapsed = ((Date.now() - startTime) / 1000).toFixed(1)
          console.log(`[ReflectionChat] AI 回复完成，耗时 ${elapsed}s，长度 ${fullText.length}`)
          setStreaming(false)
          setLoading(false)

          const rawContent = fullText.trim()
          if (!rawContent) {
            console.warn('[ReflectionChat] AI 回复为空')
            setError('The AI returned an empty response.')
            setBubbles(prev => prev.slice(0, -1))
            resolve(null)
          } else {
            const content = finishAssistantMessage(rawContent, null, 'stream')
            if (content) {
              void selectVisualFocusAfterStream(content, findFallbackChartRef(rawContent))
            }
            resolve(content)
          }
        },
        (errMsg) => {
          if (settled) return
          settled = true
          clearTimeout(timeoutId)
          clearPendingChartFallback()
          const elapsed = ((Date.now() - startTime) / 1000).toFixed(1)
          console.warn(`[ReflectionChat] AI 出错，耗时 ${elapsed}s:`, errMsg)
          setStreaming(false)
          setLoading(false)
          setError(errMsg)
          setBubbles(prev => prev.slice(0, -1))
          resolve(null)
        },
        ).then(cleanup => {
          streamCleanupRef.current = cleanup
        })
      })()
    })
  }, [aiConfig, applySuggestionPool, mode, onVisualRef, reflectionStyle, visualTargets])

  useEffect(() => {
    if (messagesRef.current[0]?.role === 'system') {
      messagesRef.current = [
        { role: 'system', content: systemPrompt },
        ...messagesRef.current.slice(1),
      ]
    }
  }, [systemPrompt])

  // ---- 加载历史聊天记录 ----
  useEffect(() => {
    if (!storageKey) { setStorageReady(true); return }

    if (typeof window.electronAPI.loadReflectionChat !== 'function') {
      setStorageReady(true)
      return
    }

    window.electronAPI.loadReflectionChat(storageKey)
      .then((raw) => {
        const saved = raw as SavedReflectionChat | null
        if (saved && Array.isArray(saved.bubbles) && saved.bubbles.length > 0) {
          let cleaned = saved.bubbles
          while (cleaned.length > 0) {
            const last = cleaned[cleaned.length - 1]
            if (last.role === 'assistant' && !last.content) {
              cleaned = cleaned.slice(0, -1)
            } else break
          }
          if (cleaned.length > 0) {
            // Restore visible turns only. Never store internal prompts as user messages.
            rawSessionRef.current.messages = cleaned.map(({ role, content, timestamp }) => ({ role, content, ts: timestamp }))
            rawSessionRef.current.startedAt = cleaned[0].timestamp
            setBubbles(cleaned)
            messagesRef.current = saved.messages || []
            setChatActive((saved.step ?? 0) > 0)
            setRestored(true)
            setRestoredCount(cleaned.length)
            initCalledRef.current = true
          }
        }
        setStorageReady(true)
      })
      .catch(() => setStorageReady(true))
  }, [storageKey])

  // ---- 自动保存聊天记录 ----
  useEffect(() => {
    if (!storageKey || bubbles.length === 0) return
    if (loading || streaming) return
    if (typeof window.electronAPI.saveReflectionChat !== 'function') return
    const timer = setTimeout(() => {
      window.electronAPI.saveReflectionChat(storageKey, {
        bubbles,
        messages: messagesRef.current,
        step: chatActive ? 1 : 0,
        savedAt: Date.now(),
      } satisfies SavedReflectionChat)
    }, 500)
    return () => clearTimeout(timer)
  }, [bubbles, chatActive, storageKey, loading, streaming])

  // ---- 重新开始对话 ----
  const handleRestart = useCallback(() => {
    if (storageKey && typeof window.electronAPI.saveReflectionChat === 'function') {
      window.electronAPI.saveReflectionChat(storageKey, null)
    }
    streamCleanupRef.current?.()
    setBubbles([])
    rawSessionRef.current = { ...rawSessionRef.current, messages: [], startedAt: Date.now(), status: 'in_progress' }
    sessionChanged.current = false
    messagesRef.current = []
    setChatActive(false)
    setRestored(false)
    setRestoredCount(0)
    setError(null)
    setLoading(false)
    setStreaming(false)
    clearSuggestions()
    initCalledRef.current = false
    setRestartKey(k => k + 1)
  }, [clearSuggestions, storageKey])

  // ---- 核心收尾逻辑（保存记忆、标记 session） ----
  const doEndChat = useCallback(async () => {
    if (endingState !== 'idle') return
    setEndingState('saving')

    const session = rawSessionRef.current
    tracker.track('reflect.ended', {
      date: session.date,
      mode: session.mode,
      messageCount: bubbles.length,
      durationMs: Date.now() - session.startedAt,
    }, {
      date: session.date,
      logicalDate: session.date,
    })

    try {
      const lastAssistant = bubbles.filter(b => b.role === 'assistant').pop()
      if (onComplete && lastAssistant?.content) {
        onComplete(lastAssistant.content)
      }

      if (sessionChanged.current) {
        await finishReflection(storageKey || session.date, session, aiConfig)
      }
      setEndingState('saved')
    } catch (e) {
      console.error('[ReflectionChat] 结束反思收尾失败:', e)
    }
  }, [endingState, bubbles, onComplete, aiConfig, mode, selectedDate, storageKey])

  // ---- 按钮点击：收尾 + 延迟关闭侧边栏 ----
  const handleEndChat = useCallback(async () => {
    await doEndChat()
    setTimeout(() => { onEndChat?.() }, 600)
  }, [doEndChat, onEndChat])

  // ---- 暴露给父组件的 ref 方法 ----
  useImperativeHandle(ref, () => ({
    triggerEnd: doEndChat,
  }), [doEndChat])

  // 初始化：发送第一条 AI 消息
  useEffect(() => {
    if (!storageReady) return
    if (initCalledRef.current || chatActive || bubbles.length > 0) return
    if (!systemPrompt) return
    initCalledRef.current = true
    console.log('[ReflectionChat Init] 启动对话, systemPrompt包含记忆:', systemPrompt.includes('对话记忆'), ', prompt长度:', systemPrompt.length)

    const initMessages: ReflectionMessage[] = [
      { role: 'system', content: systemPrompt },
    ]

    if (screenshotBase64) {
      const todayStr = new Date().toISOString().slice(0, 10)
      const dateIsToday = !selectedDate || selectedDate === todayStr
      const dateLabel = dateIsToday ? 'today' : `on ${selectedDate ?? todayStr}`
      const multimodalContent: MessageContentPart[] = [
        { type: 'image_url', image_url: { url: screenshotBase64 } },
        { type: 'text', text: `The image above is my data dashboard for ${dateLabel}. It includes ${dateIsToday ? 'task completion, ' : ''}key metrics, task duration, activity distribution, and computer activity. Please use this visual data to begin our reflection conversation.` },
      ]
      initMessages.push({ role: 'user', content: multimodalContent })
    }

    messagesRef.current = initMessages

    sendToAI(initMessages).then(content => {
      if (content) setChatActive(true)
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [systemPrompt, screenshotBase64, storageReady, restartKey])

  useEffect(() => {
    scrollToBottom()
  }, [bubbles, loading, streaming, suggestions, scrollToBottom])

  const isBusy = loading || streaming
  const canSend = chatActive && !isBusy
  const canRerollSuggestions = suggestionPool.length > SUGGESTIONS_PER_PAGE

  const handleRerollSuggestions = useCallback(() => {
    if (suggestionPool.length <= SUGGESTIONS_PER_PAGE) return
    const nextPage = suggestionPage + 1
    setSuggestionPage(nextPage)
    setSuggestions(getSuggestionPage(suggestionPool, nextPage))
  }, [suggestionPage, suggestionPool])

  // 发送一条用户消息；displayText 给用户看，aiText 可以携带不展示的流程语义
  const sendUserMessage = useCallback(async (
    displayText: string,
    aiText = displayText,
    source: 'input' | 'suggestion' = 'input',
    suggestionSource?: ReflectionSuggestion['source'],
  ) => {
    const text = displayText.trim()
    if (!text || !canSend) return

    const msgIdx = bubbles.filter(b => b.role === 'user').length
    tracker.track('reflect.message_sent', {
      date: rawSessionRef.current.date,
      mode: rawSessionRef.current.mode,
      messageIndex: msgIdx,
      charCount: text.length,
      source,
      ...(suggestionSource ? { suggestionSource } : {}),
    }, {
      date: rawSessionRef.current.date,
      logicalDate: rawSessionRef.current.date,
    })

    clearSuggestions()
    persistRawMessage('user', text)
    const userBubble: ChatBubble = { role: 'user', content: text, timestamp: Date.now() }
    setBubbles(prev => [...prev, userBubble])

    let messageForAI = aiText
    if (reflectionStyle === 'free') {
      const directorInstruction = buildFreeReflectionDirectorInstruction(text, source, mode)
      let memoryRelationInstruction = ''
      if (memoryContext.trim() && memoryMatchContext.trim()) {
        try {
          const relations = await selectReflectionMemoryRelations({
            userText: text,
            turnInstruction: directorInstruction,
            currentContext: memoryMatchContext,
            candidateMemoryContext: memoryContext,
            config: aiConfig,
          })
          memoryRelationInstruction = buildMemoryRelationInstruction(relations)
        } catch (e) {
          console.warn('[MemoryMatcher] 本轮记忆关系匹配失败:', e)
        }
      }

      messageForAI = [
        aiText,
        directorInstruction,
        memoryRelationInstruction,
      ].filter(Boolean).join('\n\n')
    }

    const newMessages: ReflectionMessage[] = [
      ...messagesRef.current,
      { role: 'user', content: messageForAI },
    ]

    await sendToAI(newMessages, { suppressSuggestions: source === 'suggestion' })
    inputRef.current?.focus()
  }, [aiConfig, canSend, clearSuggestions, memoryContext, memoryMatchContext, mode, reflectionStyle, sendToAI, persistRawMessage])

  const sendSuggestionMessage = useCallback(({ label, source }: ReflectionSuggestion) => {
    const scopeText = mode === 'weekly' ? "this week's behavior patterns and historical records" : "the user's daily behavior patterns and historical records"
    const aiText = reflectionStyle === 'free'
      ? [
        `The user wants to explore this topic: ${label}`,
        `This topic comes from an explorable cue in ${scopeText}. Respond naturally. If the user has not provided context, explain one relevant data pattern and ask one light question. If they ask what to do or enough context is available, offer one low-pressure experiment. If there is already a clear insight, close gently. Take only one core action this turn; do not treat this as a fixed second step.`,
      ].join('\n')
      : [
        `The user selected this analysis angle: ${label}`,
        `This is a task-management entry point identified from ${scopeText}. Use relevant charts, behavior records, or recent memory to explain the possible pattern, then ask one open contextual question that helps the user notice their task, state, or strategy. Do not jump directly to advice or ask whether they want to discuss it. Wait for context this turn; do not output a SUGGESTIONS comment or generate new directions.`,
      ].join('\n')
    sendUserMessage(label, aiText, 'suggestion', source)
  }, [mode, reflectionStyle, sendUserMessage])

  const handleSend = () => {
    const text = input.trim()
    if (!text) return
    setInput('')
    sendUserMessage(text)
  }

  const endButtonLabel = endingState === 'saving' ? 'Saving reflection...'
    : endingState === 'saved' ? 'Saved' : 'End reflection'

  return (
    <div className="reflection-chat flex h-full flex-col" lang="en">
      {/* 顶栏：结束复盘按钮 */}
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-gray-100 flex-shrink-0">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-gray-500">
            {aiConfig.provider === 'demo' ? 'Demo · Simulated replies' : 'AI Assistant'}
          </span>
          {/*
            三段式/自由反思切换暂时下线。需要恢复时，放开 onReflectionStyleChange
            prop 和下面这个按钮即可。
          */}
          {/*
          <button
            type="button"
            onClick={() => onReflectionStyleChange?.(reflectionStyle === 'free' ? 'structured' : 'free')}
            className={`group relative inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
              reflectionStyle === 'free'
                ? 'bg-indigo-50 text-indigo-600 hover:bg-indigo-100'
                : 'bg-gray-50 text-gray-400 hover:bg-gray-100 hover:text-gray-600'
            }`}
            title="关闭时按稳定三段式复盘；打开后 AI 会更自由地判断什么时候追问、建议或继续给新方向。"
          >
            <span className={`h-1.5 w-1.5 rounded-full ${reflectionStyle === 'free' ? 'bg-indigo-500' : 'bg-gray-300'}`} />
            自由反思
          </button>
          */}
        </div>
        <button
          onClick={handleEndChat}
          disabled={endingState !== 'idle'}
          className={`flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-semibold
                     transition-all active:scale-95
                     ${endingState === 'saved'
                       ? 'text-emerald-600 bg-emerald-50'
                       : endingState === 'saving'
                         ? 'text-gray-400 bg-gray-50 cursor-wait'
                         : 'text-blue-600 bg-blue-50 hover:bg-blue-100'
                     }`}
        >
          {endingState === 'saving' ? (
            <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
            </svg>
          ) : (
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
          )}
          {endButtonLabel}
        </button>
      </div>


      {/* 聊天区域 */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto px-4 py-3 space-y-3"
      >
        {bubbles.map((b, i) => {
          const isLastEmpty = b.role === 'assistant' && !b.content && i === bubbles.length - 1
          const showRestoredBanner = restored && restoredCount > 0 && i === restoredCount - 1 && bubbles.length > restoredCount
          return (
            <div key={i}>
              <div className={`flex ${b.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`reflection-bubble w-fit rounded-2xl px-3.5 py-2.5 text-[13px] leading-[1.55] ${
                    b.role === 'user'
                      ? 'max-w-[min(20rem,80%)] bg-blue-400/80 text-white rounded-br-md'
                      : 'max-w-[min(22rem,88%)] bg-gray-50 text-gray-700 border border-gray-100 rounded-bl-md'
                  }`}
                >
                  {isLastEmpty ? (
                    <div className="flex gap-1.5">
                      <span className="w-2 h-2 bg-gray-300 rounded-full animate-bounce" style={{ animationDelay: '0ms' }} />
                      <span className="w-2 h-2 bg-gray-300 rounded-full animate-bounce" style={{ animationDelay: '150ms' }} />
                      <span className="w-2 h-2 bg-gray-300 rounded-full animate-bounce" style={{ animationDelay: '300ms' }} />
                    </div>
                  ) : b.role === 'assistant'
                    ? parseAssistantContent(b.content, onVisualRef ?? (() => {}), b.visualRef)
                    : normalizeChatTypography(b.content)}
                </div>
              </div>
              {showRestoredBanner && (
                <div className="flex items-center gap-3 my-3">
                  <div className="flex-1 h-px bg-amber-200" />
                  <div className="flex items-center gap-2 bg-amber-50 border border-amber-200/60 text-amber-600 text-xxs px-3 py-1.5 rounded-full flex-shrink-0">
                    <span>📋 Above is your previous conversation</span>
                    <button
                      onClick={handleRestart}
                      className="text-amber-500 hover:text-amber-700 font-medium underline underline-offset-2 transition-colors"
                    >
                      Start over
                    </button>
                  </div>
                  <div className="flex-1 h-px bg-amber-200" />
                </div>
              )}
            </div>
          )
        })}

        {/* 没有新消息时，在底部显示恢复提示 */}
        {restored && restoredCount > 0 && bubbles.length <= restoredCount && (
          <div className="flex justify-center">
            <div className="flex items-center gap-2 bg-amber-50 border border-amber-200/60 text-amber-600 text-xxs px-3 py-1.5 rounded-full">
              <span>📋 This is your previous conversation</span>
              <button
                onClick={handleRestart}
                className="text-amber-500 hover:text-amber-700 font-medium underline underline-offset-2 transition-colors"
              >
                Start over
              </button>
            </div>
          </div>
        )}

        {/* 备选反思问题 */}
        {suggestions.length > 0 && !isBusy && (
          <div className="space-y-2 pt-0.5">
            <div className="flex items-center gap-1.5 text-[11px] leading-none text-gray-400">
              <span>You could explore:</span>
              {canRerollSuggestions && (
                <button
                  type="button"
                  onClick={handleRerollSuggestions}
                  className="inline-flex h-5 w-5 items-center justify-center rounded-full text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600"
                  title="Show different directions"
                  aria-label="Show different directions"
                >
                  <svg className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 6.5A6.5 6.5 0 0 0 5.1 4.3L3.5 6" />
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3.5 3.5V6h2.5" />
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3.5 13.5a6.5 6.5 0 0 0 11.4 2.2L16.5 14" />
                    <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 16.5V14H14" />
                  </svg>
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {suggestions.map((q, i) => (
                <button
                  key={i}
                  onClick={() => sendSuggestionMessage(q)}
                  className="text-xs px-3 py-1.5 rounded-full border border-gray-200
                             bg-white text-gray-600 hover:bg-gray-50 hover:border-gray-300
                             hover:text-gray-800 transition-all cursor-pointer
                             leading-snug text-left"
                >
                  {q.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 错误提示 */}
        {error && (
          <div className="flex justify-center">
            <span className="text-xs text-red-400 bg-red-50 px-3 py-1.5 rounded-full">
              ⚠️ {error}
            </span>
          </div>
        )}
      </div>

      {/* 输入区域 */}
      <div className="flex-shrink-0 border-t border-gray-100 bg-white">
        <div className="px-4 py-3">
          <div className="flex gap-2">
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleSend() }}
              placeholder={canSend ? 'Share what you’re thinking…' : 'Waiting for the AI…'}
              disabled={!canSend}
              maxLength={500}
              className="flex-1 px-4 py-2.5 text-sm rounded-xl border border-gray-200
                         focus:ring-2 outline-none bg-gray-50 focus:bg-white transition-all
                         disabled:opacity-50 disabled:cursor-not-allowed
                         placeholder-gray-400"
              style={{ '--tw-ring-color': 'rgba(37,99,235,0.3)' } as React.CSSProperties}
              onFocus={e => (e.currentTarget.style.borderColor = '#2563eb')}
              onBlur={e => (e.currentTarget.style.borderColor = '')}
            />
            <button
              onClick={handleSend}
              disabled={!input.trim() || !canSend}
              className="px-4 py-2.5 rounded-xl text-blue-600 bg-blue-50 hover:bg-blue-100 text-sm font-semibold
                         active:scale-95
                         disabled:opacity-40 disabled:cursor-not-allowed
                         transition-all flex-shrink-0"
            >
              Send
            </button>
          </div>
        </div>
      </div>
    </div>
  )
})

export default ReflectionChat
