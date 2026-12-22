/**
 * AI 服务 —— 调用豆包 (Doubao) API 生成微动作建议
 *
 * 自动识别两种接口格式：
 *   1. Chat Completions（/api/v3/chat/completions）— OpenAI 兼容格式
 *   2. Responses API   （/api/v3/responses）       — 豆包新版多模态格式
 *
 * ★ 核心改动：通过 Electron 主进程代理请求，绕过浏览器 CORS 限制
 *   渲染进程不再直接 fetch，而是调用 window.electronAPI.aiRequest()
 */

// ===================== 类型 =====================

import { localDefaults, type Settings } from '../../../shared/settings'
export type AIConfig = Settings

export type VisualTargetType = 'activity_hour' | 'activity_range' | 'task_duration' | 'metric' | 'app_usage'

export interface VisualTarget {
  targetId: string
  type: VisualTargetType
  chartId: string
  label: string
  value?: string
  startHour?: number
  endHour?: number
}

export interface StructuredReflectionResult {
  reply: string
  /** 已解析且校验过的视觉焦点（同一张图；并列多个应用时可多项，其它类型最多保留一项） */
  visualFocusTargets: VisualTarget[]
  suggestions: string[]
}

export type ReflectionStyle = 'structured' | 'free'

export interface VisualFocusSelectionResult {
  visualFocusTargets: VisualTarget[]
}

export const REFLECTION_TAG_BANK: Record<'daily' | 'weekly', string[]> = {
  daily: [
    'Where did things move smoothly today?',
    'What approach helped today?',
    'Which tasks need an easier start?',
    'What is worth remembering today?',
    'What small pattern could you reuse?',
    'When was it easier to get moving?',
    'Which tasks were quick to finish?',
    'Which tasks had steady momentum?',
    'Which tasks are still only planned?',
    'Where did things feel less smooth?',
    'What kept getting pushed back?',
    'What felt different from recent days?',
    'How did the rhythm change over two days?',
    'What happened while the computer was active?',
    'What happened during the most active period?',
    'What work was not in the plan?',
    'How did today’s mood differ from recent days?',
    'Which tasks were easier to start in this mood?',
    'Where were interruptions more likely in this mood?',
  ],
  weekly: [
    'Where did things move smoothly this week?',
    'What approach helped this week?',
    'Which tasks need an easier start?',
    'What is worth remembering from this week?',
    'What small pattern could you reuse?',
    'When was it easier to start tasks?',
    'When did tasks move forward most?',
    'Which tasks took less time?',
    'Which tasks felt easier to carry forward?',
    'How did you usually restart after an interruption?',
    'Which tasks are still only planned?',
    'Where did things feel less smooth?',
    'Which tasks often started later?',
    'What happened while the computer was active?',
    'What happened during the most active periods?',
    'What tasks appeared this week?',
    'What tasks dropped away this week?',
    'Which states made starting easier?',
    'How did tasks change across different states?',
    'Where did low-state days get stuck?',
    'Which days had mismatched mood and completion?',
    'How did task rhythm vary across moods?',
  ],
}

export function getReflectionTagBank(mode: 'daily' | 'weekly' = 'daily'): string[] {
  return REFLECTION_TAG_BANK[mode]
}

export const DEFAULT_AI_CONFIG: AIConfig = localDefaults

// ===================== 内部工具 =====================

/** 判断是否是 Responses API */
function isResponsesApi(url: string): boolean {
  return url.includes('/responses')
}

/** 构造 Chat Completions 格式的请求体 */
function buildChatBody(modelId: string, systemPrompt: string, userPrompt: string, maxTokens = 120, temperature = 0.7): string {
  return JSON.stringify({
    model: modelId,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature,
    max_tokens: maxTokens,
    thinking: { type: 'disabled' },
  })
}

/** 构造 Responses API 格式的请求体 */
function buildResponsesBody(modelId: string, systemPrompt: string, userPrompt: string, temperature = 0.7): string {
  return JSON.stringify({
    model: modelId,
    input: [
      { role: 'system', content: [{ type: 'input_text', text: systemPrompt }] },
      { role: 'user', content: [{ type: 'input_text', text: userPrompt }] },
    ],
    temperature,
    thinking: { type: 'disabled' },
  })
}

/** 从响应 JSON 字符串中提取文本内容（兼容两种格式） */
function extractContent(raw: string, useResponsesApi: boolean): string {
  try {
    const data = JSON.parse(raw)
    if (useResponsesApi) {
      // Responses API: data.output.content[n].text  或  data.output[n].content[n].text
      // 豆包实际格式：{ output: { content: [ { type:"text", text:"..." } ] } }
      const output = data?.output
      if (Array.isArray(output)) {
        // output 是数组形式
        return output[0]?.content?.[0]?.text ?? '[]'
      }
      // output 是对象形式
      return output?.content?.[0]?.text ?? '[]'
    } else {
      // Chat Completions: data.choices[0].message.content
      return data?.choices?.[0]?.message?.content ?? '[]'
    }
  } catch {
    return raw // 如果解析失败，直接返回原始文本
  }
}

// ===================== 通用请求函数 =====================

/** 向豆包 API 发送请求并提取文本内容 */
async function callLLM(
  systemPrompt: string,
  userPrompt: string,
  cfg: AIConfig,
  maxTokens = 120,
  temperature = 0.7,
): Promise<{ content: string; error?: string }> {
  if (!cfg.enabled || !cfg.modelId || !cfg.apiUrl) {
    return { content: '', error: 'AI is not configured' }
  }

  const useResponses = isResponsesApi(cfg.apiUrl)
  const body = useResponses
    ? buildResponsesBody(cfg.modelId, systemPrompt, userPrompt, temperature)
    : buildChatBody(cfg.modelId, systemPrompt, userPrompt, maxTokens, temperature)

  try {
    const res = await window.electronAPI.aiRequest({


      body,
    })

    if (!res.ok) {
      console.warn('[AI] HTTP', res.status, res.body)
      const detail = res.status === 0
        ? `Network error: ${(res.body || 'Could not connect to the AI service').slice(0, 80)}`
        : `API error ${res.status}: ${(res.body || '').slice(0, 80)}`
      return { content: '', error: detail }
    }

    const content = extractContent(res.body, useResponses)
    console.log('[AI] Response:', content)
    return { content }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.warn('[AI] Request failed:', msg)
    return { content: '', error: `Request error: ${msg.slice(0, 80)}` }
  }
}

// ===================== Task Understanding（任务理解反思问题） =====================

/** 通用回退反思问题（AI 超时或出错时使用） */
const FALLBACK_REFLECTION_QUESTIONS = [
  'Which part of this task feels least clear?',
  'What would help you feel ready to begin?',
  'What part of this task makes you hesitate most?',
  'If you did only one part, where would you start?',
]

/**
 * 4. 生成任务理解反思问题 —— 开始任务前帮助用户澄清思路
 *
 * @param taskTitle     任务标题
 * @param taskNote      任务备注（可选）
 * @param subtaskTitles 子任务标题列表（可选）
 * @param config        AI 配置
 * @returns             { question: string; error?: string }
 */
export async function generateReflectionQuestion(
  taskTitle: string,
  taskNote: string | undefined,
  subtaskTitles: string[] | undefined,
  config: AIConfig,
): Promise<{ question: string; error?: string }> {
  if (!config.enabled || !config.modelId) {
    return { question: '' }
  }

  const systemPrompt =
    'You help users clarify a task before they begin. Generate one short, natural, open-ended reflection question tied to this specific task. ' +
    'Explore what is unclear, what information is missing, where an easier start might be, or what feels hardest. ' +
    'Do not offer choices, suggest an answer, or lead the user. Return only the question, with no quotes, numbering, or explanation.'

  let taskContext = `Task: ${taskTitle}`
  if (taskNote) taskContext += `\nNotes: ${taskNote}`
  if (subtaskTitles && subtaskTitles.length > 0) {
    taskContext += `\nSubtasks: ${subtaskTitles.join(', ')}`
  }

  const userPrompt = `${taskContext}\n\nGenerate one reflection question.`

  const { content, error } = await callLLM(systemPrompt, userPrompt, config, 80)
  if (error) return { question: '', error }

  // 清理返回内容：去除引号、空白
  const cleaned = content.replace(/^["'「【\s]+|["'」】\s]+$/g, '').trim()
  return cleaned
    ? { question: cleaned }
    : { question: '', error: 'Empty response' }
}

/**
 * 5. 生成跟进反思问题 —— 基于用户的回答进一步澄清
 *
 * @param taskTitle     任务标题
 * @param prevQuestion  上一个问题
 * @param userAnswer    用户的回答
 * @param config        AI 配置
 */
export async function generateFollowUpQuestion(
  taskTitle: string,
  prevQuestion: string,
  userAnswer: string,
  config: AIConfig,
): Promise<{ question: string; error?: string }> {
  if (!config.enabled || !config.modelId) {
    return { question: '' }
  }

  const systemPrompt =
    'You help users clarify a task before they begin. Based on the user’s answer, ask one short, natural, open-ended follow-up question. ' +
    'Refer to something specific in their answer, use a new angle, and do not lead them or suggest an answer. ' +
    'Return only the question, with no quotes, numbering, or explanation.'

  const userPrompt =
    `Task: ${taskTitle}\n` +
    `Previous question: ${prevQuestion}\n` +
    `User answer: ${userAnswer}\n\n` +
    `Generate one follow-up question.`

  const { content, error } = await callLLM(systemPrompt, userPrompt, config, 80)
  if (error) return { question: '', error }

  const cleaned = content.replace(/^["'「【\s]+|["'」】\s]+$/g, '').trim()
  return cleaned
    ? { question: cleaned }
    : { question: '', error: 'Empty response' }
}

/** 获取一个随机的回退反思问题 */
export function getRandomFallbackQuestion(): string {
  return FALLBACK_REFLECTION_QUESTIONS[
    Math.floor(Math.random() * FALLBACK_REFLECTION_QUESTIONS.length)
  ]
}

// ===================== 行为记忆 → Prompt 构建 =====================

/** 行为记录类型（与 storage.ts 中定义对齐） */
interface FirstStepRecord { taskTitle: string; microAction: string; source: string; subtaskTitle?: string; date: string }
interface StuckReasonRecord { taskTitle: string; microAction: string; reason: string; date: string }
interface HintFeedbackRecord { taskTitle: string; hintText: string; feedback: 'up' | 'down'; date: string }

/** 去重+计数：对文本数组进行频率统计，按出现次数降序排列 */
function dedupeCount(items: { text: string; taskTitle: string }[]): { text: string; taskTitle: string; count: number }[] {
  const map = new Map<string, { text: string; taskTitle: string; count: number }>()
  for (const item of items) {
    const key = item.text
    const existing = map.get(key)
    if (existing) {
      existing.count++
    } else {
      map.set(key, { text: item.text, taskTitle: item.taskTitle, count: 1 })
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count)
}

/**
 * 从 MemoryStore.firstSteps 构建"启动第一步"行为记忆 prompt 片段
 * AI 将结合任务标题自行判断相关性
 */
export function buildStartupHint(firstSteps: FirstStepRecord[]): string {
  if (!firstSteps || firstSteps.length === 0) return ''
  const items = firstSteps.map(r => ({ text: r.microAction, taskTitle: r.taskTitle }))
  const ranked = dedupeCount(items).slice(0, 8)
  if (ranked.length === 0) return ''

  const lines = ranked.map(r =>
    r.count > 1
      ? `- "${r.taskTitle}" → "${r.text}" (chosen ${r.count} times)`
      : `- "${r.taskTitle}" → "${r.text}"`
  )
  return `\nFirst steps the user chose before, ranked by frequency. Use preferences from similar tasks when relevant:\n${lines.join('\n')}`
}

/**
 * 从 MemoryStore.stuckReasons + hintFeedback 构建"卡住求助"行为记忆 prompt 片段
 *
 * 两部分：
 * 1. stuck_a（卡点预测）：用户历史卡点原因 → 让 AI 更准确地预测
 * 2. stuck_b（反思建议）：用户踩过 thumbs-down 的建议 → 让 AI 规避
 */
export function buildStuckHint(
  stuckReasons: StuckReasonRecord[],
  hintFeedback: HintFeedbackRecord[],
): { forChips: string; forReflection: string } {
  let forChips = ''
  let forReflection = ''

  // stuck_a: 历史卡点原因
  if (stuckReasons && stuckReasons.length > 0) {
    const items = stuckReasons.map(r => ({ text: r.reason, taskTitle: r.taskTitle }))
    const ranked = dedupeCount(items).slice(0, 6)
    if (ranked.length > 0) {
      const lines = ranked.map(r =>
        r.count > 1
          ? `- "${r.taskTitle}" → "${r.text}" (${r.count} times)`
          : `- "${r.taskTitle}" → "${r.text}"`
      )
      forChips = `\nPast blockers, ranked by frequency. Use blockers from similar tasks when relevant:\n${lines.join('\n')}`
    }
  }

  // stuck_b: 不喜欢的建议
  if (hintFeedback && hintFeedback.length > 0) {
    const disliked = hintFeedback.filter(r => r.feedback === 'down')
    if (disliked.length > 0) {
      const items = disliked.map(r => ({ text: r.hintText, taskTitle: r.taskTitle }))
      const ranked = dedupeCount(items).slice(0, 4)
      if (ranked.length > 0) {
        const lines = ranked.map(r => `- "${r.text}"`)
        forReflection = `\nSuggestion styles the user disliked; avoid similar wording:\n${lines.join('\n')}`
      }
    }
  }

  return { forChips, forReflection }
}

// ===================== 核心函数 =====================

/** 微动作建议芯片（含安抚说明） */
export interface MicroActionChip {
  action: string   // 具体动作（如"打开空白文档"）
  note: string     // 简短安抚说明（如"先准备好工具就够了"）
  source?: 'ai_chip' | 'memory_chip' | 'fallback_chip'
}

/** 从 AI 返回的文本中解析微动作数组（兼容旧格式 string[] 和新格式 {action,note}[]） */
function parseMicroChips(content: string, maxCount: number): MicroActionChip[] {
  const match = content.match(/\[[\s\S]*?\]/)
  if (match) {
    try {
      const arr = JSON.parse(match[0])
      if (Array.isArray(arr)) {
        return arr.slice(0, maxCount).map(item => {
          if (typeof item === 'string') {
            return { action: item, note: '' }
          }
          if (item && typeof item === 'object' && typeof item.action === 'string') {
            return { action: String(item.action), note: String(item.note ?? '') }
          }
          return { action: String(item), note: '' }
        })
      }
    } catch { /* ignore */ }
  }
  return []
}

/**
 * 1. 生成微动作建议（开始任务 / 完成后接力）
 *
 * 设计原则（ADHD 友好）：
 *   - 第一步必须非常简单，几乎不需要思考
 *   - 每一步都是具体动作，而不是抽象思考
 *   - 每一步应该在 5–30 秒内可以完成
 *   - 语气温和、鼓励，减少用户压力
 *
 * @param taskTitle              宏观任务标题
 * @param lastStep               上一步完成的动作（可选，用于接力建议）
 * @param config                 AI 配置
 * @param subtaskTitle           当前子任务标题（可选，让建议更精准）
 * @param understandingContext   用户在 Task Understanding 阶段的反思问答（可选，让建议更贴合用户思路）
 */
export async function generateMicroActions(
  taskTitle: string,
  lastStep?: string,
  config?: AIConfig,
  subtaskTitle?: string,
  understandingContext?: string,
  memoryHint?: string,
): Promise<{ chips: MicroActionChip[]; error?: string }> {
  const base = config ?? DEFAULT_AI_CONFIG
  if (!base.enabled || !base.modelId) return { chips: [] }
  const cfg: AIConfig = { ...base, modelId: base.smallModelId || base.modelId }

  const systemPrompt =
    'You are an ADHD-friendly task-start coach. Generate 2 tiny, concrete physical actions that take 5–30 seconds and require no abstract planning. ' +
    'Keep each action and its gentle note brief. Return only a JSON array in this exact shape: ' +
    '[{"action":"Open a blank document","note":"Getting the tool ready is enough"}]. ' +
    (memoryHint || '')

  const taskContext = subtaskTitle
    ? `Main task: ${taskTitle}\nCurrent subtask: ${subtaskTitle}`
    : `Task: ${taskTitle}`

  const trimmedCtx = understandingContext
    ? understandingContext.length > 100
      ? understandingContext.slice(-100)
      : understandingContext
    : ''
  const contextBlock = trimmedCtx ? `\nContext: ${trimmedCtx}` : ''

  const userPrompt = lastStep
    ? `${taskContext}${contextBlock}\nLast completed action: ${lastStep}\nSuggest 2 tiny actions that naturally follow.`
    : `${taskContext}${contextBlock}\nSuggest the first 2 tiny actions for starting this ${subtaskTitle ? 'subtask' : 'task'}.`

  const { content, error } = await callLLM(systemPrompt, userPrompt, cfg, 100, 0.3)
  if (error) return { chips: [], error }

  const chips = parseMicroChips(content, 2).map(chip => ({ ...chip, source: 'ai_chip' as const }))
  return chips.length > 0
    ? { chips }
    : { chips: [], error: `Unexpected AI response format: ${content.slice(0, 60)}` }
}

/**
 * 2. 卡住预测筹码 —— 状态A：用户点击🆘后，预测 2 个最可能的卡点
 */
export async function generateStuckChips(
  taskTitle: string,
  microTask: string,
  config: AIConfig,
  memoryHint?: string,
): Promise<{ chips: string[]; error?: string }> {
  if (!config.enabled || !config.modelId) return { chips: [] }

  const systemPrompt =
    'You are an ADHD-friendly focus support assistant. The user is stuck while doing a small action. ' +
    'From the task context, predict 2 concrete, situational blockers rather than abstract causes. ' +
    'Write each as a short question and return only a JSON array, for example ["Too many messages to find it?","Not sure who sent it?"]. ' +
    (memoryHint || '')

  const userPrompt = `Main task: ${taskTitle}\nCurrent action: ${microTask}\nPredict 2 concrete blockers.`

  const { content, error } = await callLLM(systemPrompt, userPrompt, config)
  if (error) return { chips: [], error }

  const chips = parseMicroChips(content, 2).map(chip => ({ ...chip, source: 'ai_chip' as const })).map(c => c.action)
  return { chips }
}

/**
 * 3. 同理心接住 + 绕路筹码 —— 状态B：用户说了卡点原因后，生成安抚 + 2 个平替路径
 */
export interface PivotResult {
  empathy: string    // 同理心安抚语（一句话）
  pivots: string[]   // 2 个绕路微任务
  error?: string
}

export async function generatePivotResponse(
  taskTitle: string,
  microTask: string,
  stuckReason: string,
  config: AIConfig,
): Promise<PivotResult> {
  if (!config.enabled || !config.modelId) {
    return { empathy: '', pivots: [] }
  }

  const systemPrompt =
    'You are a warm, practical ADHD focus support assistant. The user explained why they are stuck. ' +
    'First give one very brief, genuine acknowledgment. Then give 2 alternative actions that lower or bypass the barrier. ' +
    'Do not attach time estimates. Return only JSON in this shape: ' +
    '{"empathy":"Searching through all those links is exhausting; another route is fine.","pivots":["Leave it blank and write the next part","Ask a classmate for the link"]}.'

  const userPrompt =
    `Main task: ${taskTitle}\nCurrent action: ${microTask}\nReason for being stuck: ${stuckReason}\nReturn acknowledgment and 2 alternative actions.`

  const { content, error } = await callLLM(systemPrompt, userPrompt, config)
  if (error) return { empathy: '', pivots: [], error }

  try {
    // 尝试提取 JSON 对象
    const objMatch = content.match(/\{[\s\S]*\}/)
    if (objMatch) {
      const obj = JSON.parse(objMatch[0])
      return {
        empathy: String(obj.empathy || ''),
        pivots: Array.isArray(obj.pivots) ? obj.pivots.map(String).slice(0, 2) : [],
      }
    }
  } catch { /* ignore */ }

  return { empathy: '', pivots: [], error: `Unexpected AI response format: ${content.slice(0, 60)}` }
}

/**
 * 4. 卡住反思提示 —— 用户描述困难后，生成引导式反思（不给具体方案）
 *
 * 设计原则（元认知反思）：
 *   - 解释用户可能遇到的困难
 *   - 提供 1-2 个思考方向
 *   - 鼓励用户决定如何继续
 *   - 明确不给出具体解决方案
 */
/** 结构化反思提示 —— ADHD 友好，一个卡片内自然呈现 */
export interface StuckReflectionResult {
  interpret: string  // 对用户困难的元认知解读：为什么这个任务会让你有这种感觉（≤50字）
  hints: string[]    // 1-2 个具体可行的方向提示（每条≤25字）
  cheer: string      // 一句鼓励（≤15字）
}

export async function generateStuckReflection(
  taskTitle: string,
  microTask: string,
  userDifficulty: string,
  config: AIConfig,
  memoryHint?: string,
): Promise<{ reflection: StuckReflectionResult | null; error?: string }> {
  if (!config.enabled || !config.modelId) {
    return { reflection: null }
  }

  const systemPrompt =
    'You are a warm, practical reflection coach. The user is stuck and has described the difficulty. ' +
    'Help them notice a possible process-level reason without diagnosing or claiming certainty. Tie everything to the specific task. ' +
    'Use tentative language such as "may," "might," or "perhaps." Return strict JSON only in this shape: ' +
    '{"interpret":"A brief metacognitive interpretation","hints":["One concrete direction","A second optional direction"],"cheer":"Brief encouragement"}. ' +
    (memoryHint || '')

  const userPrompt =
    `Task: ${taskTitle}\nCurrent action: ${microTask}\nDifficulty described by the user: ${userDifficulty}`

  const { content, error } = await callLLM(systemPrompt, userPrompt, config, 200, 0.5)
  if (error) return { reflection: null, error }

  // 解析 JSON —— 兼容 AI 可能在 JSON 外包裹 markdown 代码块
  try {
    const cleaned = content.replace(/```json?\s*/g, '').replace(/```/g, '').trim()
    const parsed = JSON.parse(cleaned)
    const result: StuckReflectionResult = {
      interpret: typeof parsed.interpret === 'string' ? parsed.interpret : '',
      hints: Array.isArray(parsed.hints) ? parsed.hints.map(String) : [],
      cheer: typeof parsed.cheer === 'string' ? parsed.cheer : 'You can do this 💪',
    }
    if (!result.interpret && result.hints.length === 0) {
      return { reflection: null, error: 'Incomplete AI response' }
    }
    return { reflection: result }
  } catch {
    // JSON 解析失败时做 fallback：把原文当做 interpret
    return {
      reflection: {
        interpret: content.trim().slice(0, 100),
        hints: [],
        cheer: 'You can do this 💪',
      },
    }
  }
}

// ===================== 每日反思对话 =====================

/**
 * 多模态消息内容片段（文字 / 图片）
 * 兼容 OpenAI Chat Completions vision 格式
 */
export type MessageContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

/**
 * 反思对话的多轮消息
 *
 * content 可以是纯文本（string），也可以是多模态数组（含图片）
 * - 纯文本：普通对话轮次
 * - 数组：第一条 user 消息附带仪表板截图时使用
 */
export interface ReflectionMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | MessageContentPart[]
}

/**
 * 多轮反思对话 —— 支持上下文连续对话
 *
 * @param messages  完整的对话历史（包含 system prompt）
 * @param config    AI 配置
 * @returns         AI 回复的文本
 */
export async function chatReflection(
  messages: ReflectionMessage[],
  config: AIConfig,
): Promise<{ content: string; error?: string }> {
  if (!config.enabled || !config.modelId || !config.apiUrl) {
    return { content: '', error: 'AI is not configured' }
  }

  const useResponses = isResponsesApi(config.apiUrl)

  const modelToUse = config.modelId

  let body: string
  if (useResponses) {
    // Responses API —— 把 messages 转为 input 数组格式，处理多模态 content
    const input = messages.map(m => {
      if (typeof m.content === 'string') {
        return { role: m.role, content: [{ type: 'input_text' as const, text: m.content }] }
      }
      // content 是数组（多模态）：转换为 Responses API 格式
      const parts = m.content.map(part => {
        if (part.type === 'text') return { type: 'input_text' as const, text: part.text }
        // image_url → input_image
        return { type: 'input_image' as const, image_url: part.image_url.url }
      })
      return { role: m.role, content: parts }
    })
    body = JSON.stringify({
      model: modelToUse,
      input,
      temperature: 0.8,
      thinking: { type: 'disabled' },
    })
  } else {
    // Chat Completions —— 直接用 messages 格式
    body = JSON.stringify({
      model: modelToUse,
      messages,
      temperature: 0.8,
      max_tokens: 800,
      thinking: { type: 'disabled' },
    })
  }

  try {
    const res = await window.electronAPI.aiRequest({


      body,
    })

    if (!res.ok) {
      console.warn('[AI Reflection] HTTP', res.status, res.body)
      const detail = res.status === 0
        ? `Network error: ${(res.body || 'Could not connect to the AI service').slice(0, 80)}`
        : `API error ${res.status}: ${(res.body || '').slice(0, 80)}`
      return { content: '', error: detail }
    }

    const content = extractContent(res.body, useResponses)
    return { content }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return { content: '', error: `Request error: ${msg.slice(0, 80)}` }
  }
}

const STRUCTURED_REFLECTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['reply', 'visualFocus', 'suggestions'],
  properties: {
    reply: {
      type: 'string',
      description: 'Natural-language reflection shown directly to the user. Do not include JSON, focus controls, or SUGGESTIONS comments.',
    },
    visualFocus: {
      type: 'array',
      maxItems: 3,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['targetId'],
        properties: {
          targetId: { type: 'string' },
        },
      },
      description:
        'A list of 0–3 visual-evidence targetIds from availableVisualTargets. Multiple items are allowed only for multiple apps in the same app-usage chart; otherwise use at most one. Use an empty array when no highlight is needed.',
    },
    suggestions: {
      type: 'array',
      minItems: 0,
      maxItems: 3,
      items: { type: 'string' },
      description: 'Zero to three short exploration directions shown below the reply.',
    },
  },
} as const

const VISUAL_FOCUS_SELECTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['visualFocus'],
  properties: {
    visualFocus: {
      type: 'array',
      maxItems: 3,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['targetId'],
        properties: {
          targetId: { type: 'string' },
        },
      },
      description:
        'Choose 0–3 visual-evidence targetIds based only on assistantReply. Multiple items are allowed only for multiple apps in the same app-usage chart; otherwise use at most one.',
    },
  },
} as const

function extractJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch { /* 尝试从包裹文本里提取 JSON */ }

  const match = text.match(/\{[\s\S]*\}/)
  if (!match) return null

  try {
    const parsed = JSON.parse(match[0])
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch { /* noop */ }

  return null
}

function resolveVisualFocusTargets(parsed: Record<string, unknown>, visualTargets: VisualTarget[]): VisualTarget[] {
  const targetMap = new Map(visualTargets.map(target => [target.targetId, target]))

  /** 兼容旧版单个对象或 null；新版为 { targetId }[] */
  const rawFocus = parsed.visualFocus
  const focusEntries: { targetId: string }[] = []
  if (Array.isArray(rawFocus)) {
    for (const item of rawFocus) {
      if (!item || typeof item !== 'object') continue
      const targetId = (item as { targetId?: unknown }).targetId
      if (typeof targetId === 'string' && targetId.length > 0) focusEntries.push({ targetId })
    }
  } else if (rawFocus && typeof rawFocus === 'object') {
    const targetId = (rawFocus as { targetId?: unknown }).targetId
    if (typeof targetId === 'string' && targetId.length > 0) focusEntries.push({ targetId })
  }

  const seen = new Set<string>()
  const resolved: VisualTarget[] = []
  for (const { targetId } of focusEntries) {
    if (seen.has(targetId)) continue
    seen.add(targetId)
    const t = targetMap.get(targetId)
    if (t) resolved.push(t)
    if (resolved.length >= 3) break
  }

  let visualFocusTargets = resolved
  if (visualFocusTargets.length > 1) {
    const chartId = visualFocusTargets[0].chartId
    visualFocusTargets = visualFocusTargets.filter(t => t.chartId === chartId).slice(0, 3)
    const allApps = visualFocusTargets.length > 1 && visualFocusTargets.every(t => t.type === 'app_usage')
    if (!allApps) visualFocusTargets = visualFocusTargets.slice(0, 1)
  }

  return visualFocusTargets
}

function parseStructuredReflection(content: string, visualTargets: VisualTarget[]): StructuredReflectionResult | null {
  const parsed = extractJsonObject(content)
  if (!parsed) return null

  const reply = typeof parsed.reply === 'string' ? parsed.reply.trim() : ''
  if (!reply) return null

  const visualFocusTargets = resolveVisualFocusTargets(parsed, visualTargets)

  const suggestions = Array.isArray(parsed.suggestions)
    ? parsed.suggestions
        .map(item => String(item).replace(/\s+/g, ' ').trim())
        .filter(item => item.length >= 4 && item.length <= 30)
        .slice(0, 3)
    : []

  return { reply, visualFocusTargets, suggestions }
}

function parseVisualFocusSelection(content: string, visualTargets: VisualTarget[]): VisualFocusSelectionResult | null {
  const parsed = extractJsonObject(content)
  if (!parsed) return null

  return {
    visualFocusTargets: resolveVisualFocusTargets(parsed, visualTargets),
  }
}

function buildStructuredReflectionMessages(
  messages: ReflectionMessage[],
  visualTargets: VisualTarget[],
  reflectionStyle: ReflectionStyle = 'structured',
): ReflectionMessage[] {
  const targetContext = visualTargets.length > 0
    ? JSON.stringify(visualTargets.slice(0, 40))
    : '[]'

  const suggestionRule = reflectionStyle === 'free'
    ? '- suggestions: short exploration directions. Use 1–3 in the opening. Use [] when reply is asking for context or clarifying. After advice, a gentle close, or a request to change direction, use 0–3 as the conversation warrants. Never fill categories mechanically.'
    : '- suggestions: short exploration directions that follow the system prompt. Usually use 3 in the opening and after a supported insight; use [] immediately after the user selects a direction and whenever the conversation is closing. Never fill categories mechanically.'

  const structuredInstruction = [
    '## Structured output requirements',
    'Return one strict JSON object. Do not use a Markdown code block or write anything outside the JSON.',
    'JSON fields:',
    '- reply: the natural-language response shown to the user. Do not include focus controls, HTML comments, or JSON inside reply.',
    '- visualFocus: an array of 0–3 items shaped as {"targetId":"..."}. Use only targetIds from availableVisualTargets. Never invent one. Use [] when no highlight is needed.',
    suggestionRule,
    '',
    'visualFocus rules:',
    '- Default to at most one targetId. Use 2–3 only when reply names multiple apps side by side and all targets belong to the same app-usage chart.',
    '- A single time period, task, metric, or app gets one item.',
    '- For one specific hour, prefer activity_hour. Use activity_range only for a clearly discussed multi-hour trend.',
    '- When reply names a task and its duration, prefer the matching task_duration target.',
    '- Select a matching target whenever a specific task, hour, metric, or app is identifiable. Use [] only when no precise location can be determined.',
    '- A generic mention of a chart gets []. Never invent a targetId.',
    '',
    `availableVisualTargets = ${targetContext}`,
  ].join('\n')

  return [
    ...messages,
    { role: 'system', content: structuredInstruction },
  ]
}

export async function chatReflectionStructured(
  messages: ReflectionMessage[],
  config: AIConfig,
  visualTargets: VisualTarget[],
  reflectionStyle: ReflectionStyle = 'structured',
): Promise<{ result: StructuredReflectionResult | null; error?: string }> {
  if (!config.enabled || !config.modelId || !config.apiUrl) {
    return { result: null, error: 'AI is not configured' }
  }

  const useResponses = isResponsesApi(config.apiUrl)
  if (useResponses) {
    return { result: null, error: 'Structured reflection is not enabled for the Responses API path' }
  }

  const structuredMessages = buildStructuredReflectionMessages(messages, visualTargets, reflectionStyle)

  const buildBody = (responseFormat: Record<string, unknown> | null) => JSON.stringify({
    model: config.modelId,
    messages: structuredMessages,
    temperature: 0.7,
    max_tokens: 1000,
    thinking: { type: 'disabled' },
    ...(responseFormat ? { response_format: responseFormat } : {}),
  })

  const requestOnce = async (responseFormat: Record<string, unknown> | null) => {
    const res = await window.electronAPI.aiRequest({


      body: buildBody(responseFormat),
    })
    if (!res.ok) {
      console.warn('[AI Structured Reflection] HTTP', res.status, res.body?.slice(0, 300))
      return null
    }
    const raw = extractContent(res.body, false)
    console.log('[AI Structured Reflection] Response:', raw.slice(0, 300))
    return parseStructuredReflection(raw, visualTargets)
  }

  try {
    const schemaFormat = {
      type: 'json_schema',
      json_schema: {
        name: 'reflection_response',
        strict: true,
        schema: STRUCTURED_REFLECTION_SCHEMA,
      },
    }

    const jsonObjectFormat = { type: 'json_object' }

    return {
      result:
        await requestOnce(schemaFormat) ??
        await requestOnce(jsonObjectFormat) ??
        await requestOnce(null),
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.warn('[AI Structured Reflection] Request failed:', msg)
    return { result: null, error: `Structured request error: ${msg.slice(0, 80)}` }
  }
}

export async function selectReflectionVisualFocus(
  assistantReply: string,
  config: AIConfig,
  visualTargets: VisualTarget[],
): Promise<{ result: VisualFocusSelectionResult | null; error?: string }> {
  if (!config.enabled || !config.modelId || !config.apiUrl) {
    return { result: null, error: 'AI is not configured' }
  }
  if (visualTargets.length === 0) {
    return { result: { visualFocusTargets: [] } }
  }

  const useResponses = isResponsesApi(config.apiUrl)
  if (useResponses) {
    return { result: null, error: 'Structured highlight selection is not enabled for the Responses API path' }
  }

  const targetContext = JSON.stringify(visualTargets.slice(0, 40))
  const messages: ReflectionMessage[] = [
    {
      role: 'system',
      content: [
        'You select visual evidence for a reflection interface. Return only a strict JSON object with no Markdown or explanation.',
        'Choose the best matching evidence from availableVisualTargets based only on what assistantReply already says.',
        'JSON field:',
        '- visualFocus: an array of 0–3 items shaped as {"targetId":"..."}.',
        '',
        'Rules:',
        '- Default to at most one targetId.',
        '- Use 2–3 only when assistantReply names multiple apps and all targets belong to the same app-usage chart.',
        '- For one specific hour, prefer activity_hour. Use activity_range only for a clearly discussed multi-hour trend.',
        '- When assistantReply names a task and its duration, prefer the matching task_duration target.',
        '- Choose a target whenever a specific task, hour, metric, or app can be matched; otherwise use [].',
        '- Use [] for a generic chart mention. Never invent a targetId.',
        '',
        `availableVisualTargets = ${targetContext}`,
      ].join('\n'),
    },
    {
      role: 'user',
      content: `assistantReply = ${assistantReply}`,
    },
  ]

  const buildBody = (responseFormat: Record<string, unknown> | null) => JSON.stringify({
    model: config.modelId,
    messages,
    temperature: 0.1,
    max_tokens: 400,
    thinking: { type: 'disabled' },
    ...(responseFormat ? { response_format: responseFormat } : {}),
  })

  const requestOnce = async (responseFormat: Record<string, unknown> | null) => {
    const res = await window.electronAPI.aiRequest({


      body: buildBody(responseFormat),
    })
    if (!res.ok) {
      console.warn('[AI Visual Focus Selection] HTTP', res.status, res.body?.slice(0, 300))
      return null
    }
    const raw = extractContent(res.body, false)
    console.log('[AI Visual Focus Selection] Response:', raw.slice(0, 300))
    return parseVisualFocusSelection(raw, visualTargets)
  }

  try {
    const schemaFormat = {
      type: 'json_schema',
      json_schema: {
        name: 'reflection_visual_focus',
        strict: true,
        schema: VISUAL_FOCUS_SELECTION_SCHEMA,
      },
    }

    const jsonObjectFormat = { type: 'json_object' }

    return {
      result:
        await requestOnce(schemaFormat) ??
        await requestOnce(jsonObjectFormat) ??
        await requestOnce(null),
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.warn('[AI Visual Focus Selection] Request failed:', msg)
    return { result: null, error: `Highlight selection error: ${msg.slice(0, 80)}` }
  }
}

// ===================== 卡住急救对话 =====================

export interface StuckChatMessage {
  role: 'user' | 'assistant'
  content: string
}

export type StuckCategory = 'task_understanding' | 'task_load' | 'attention' | 'quality_pressure' | 'emotion_motivation' | 'context_conflict'

export type StuckResponseMode = 'direct_action' | 'reflective_question' | 'emotion_elaboration'

export const STUCK_CATEGORY_LABELS: Record<StuckCategory, string> = {
  task_understanding: 'Task understanding',
  task_load: 'Task load',
  attention: 'Attention',
  quality_pressure: 'Quality pressure',
  emotion_motivation: 'Emotion or motivation',
  context_conflict: 'Context conflict',
}

// Match whole words and phrases, including contractions typed with a curly apostrophe.
function phraseMatcher(input: string) {
  const words = input.toLowerCase().replace(/[’‘]/g, "'").replace(/[^\p{L}\p{N}']+/gu, ' ')
  const text = ` ${words} `
  return (...phrases: string[]) => phrases.some(phrase => text.includes(` ${phrase} `))
}

export function classifyStuckReason(reason: string): StuckCategory {
  const has = phraseMatcher(reason)
  if (
    has('not good enough')
    || has('do it badly')
    || has('do it wrong')
    || has('perfect', 'perfection', 'perfectionist', 'perfectionism', 'perfectly')
    || has('satisfied')
    || has('afraid of mistakes')
    || has('afraid to fail')
    || has('scared to fail')
    || has('afraid to write')
    || has('afraid to start')
    || has('worried it will')
  ) {
    return 'quality_pressure'
  }
  if (
    has("don't want")
    || has('do not want')
    || has('no interest')
    || has('not interested')
    || has('resist', 'resisting', 'resistance', 'resistant')
    || has('tired')
    || has('sleepy')
    || has('exhausted')
    || has('no energy')
    || has("can't start")
    || has('cannot start')
    || has('feel low')
    || has('bad mood')
    || has('emotion', 'emotions', 'emotional', 'emotionally')
    || has('sad', 'sadness')
    || has('anxious')
    || has('anxiety')
    || has('frustrated')
    || has('overwhelmed')
    || has('upset')
    || has('depressed')
    || has('discouraged')
    || has('stress', 'stressed', 'stressful')
    || has('pointless')
    || has('meaningless')
    || has('bored')
  ) {
    return 'emotion_motivation'
  }
  if (
    has('distract', 'distracts', 'distracted', 'distracting', 'distraction', 'distractions')
    || has('social media')
    || has('phone', 'phones')
    || has('message', 'messages', 'messaging')
    || has('notification', 'notifications')
    || has('scrolling')
    || has('instagram')
    || has('tiktok')
  ) {
    return 'attention'
  }
  if (
    has('something else')
    || has('multitask', 'multitasking')
    || has('mealtime', 'eat', 'eating', 'eaten', 'ate')
    || has('food')
    || has('delivery')
    || has('file is missing')
    || has("can't find the file")
    || has('cannot find the file')
    || has("won't open")
    || has('cannot open')
    || has('software')
    || has('website', 'websites')
    || has('browser', 'browsers')
  ) {
    return 'context_conflict'
  }
  if (
    has('too hard')
    || has('difficult', 'difficulty', 'difficulties')
    || has('complex', 'complexity')
    || has('too much')
    || has('too many')
    || has('where to start')
    || has('which part')
  ) {
    return 'task_load'
  }
  return 'task_understanding'
}

export function classifyStuckResponseMode(reason: string, category: StuckCategory): StuckResponseMode {
  const has = phraseMatcher(reason)
  if (
    has('mealtime')
    || has('food')
    || has('delivery')
    || has('eat', 'eating', 'eaten', 'ate')
    || has('water')
    || has('bathroom')
    || has('toilet')
    || has('reply to')
    || has('respond to')
    || has('file is missing')
    || has("can't find the file")
    || has('cannot find the file')
    || has("won't open")
    || has('cannot open')
    || has('software')
    || has('website', 'websites')
    || has('browser', 'browsers')
  ) {
    return 'direct_action'
  }
  if (category === 'emotion_motivation') return 'emotion_elaboration'
  return 'reflective_question'
}

export interface StuckChatTaskSummary {
  title: string
  completed: boolean
  priority: 'high' | 'medium' | 'low'
}

export interface StuckProductivityContext {
  todayTotalTasks: number
  todayCompletedTasks: number
  todayPendingTasks: number
  todayHighPriorityPending: number
  currentTaskPriority?: 'high' | 'medium' | 'low'
  currentSubtaskProgress?: string
  sessionElapsedMinutes: number
  completedMicroSteps: number
  recentCompletedTasks: number
  recentCompletedMicroSteps: number
  recentStuckCount: number
  recentSimilarStuckCount: number
  recentSuccessfulRescues: number
  recentFlowMinutes: number
}

export interface StuckActiveAppContext {
  windowSeconds: number
  primaryAppName: string
  primaryShare: number
  secondaryAppName?: string
  confidence: 'medium' | 'high'
}

export interface StuckChatContext {
  taskTitle: string
  currentStep: string
  currentSubtaskTitle?: string
  preferredName?: string
  stuckReason: string
  stuckCategory: StuckCategory
  stuckResponseMode: StuckResponseMode
  todayTasks: StuckChatTaskSummary[]
  productivityContext?: StuckProductivityContext
  activeAppContext?: StuckActiveAppContext
  memoryHint?: string
}

function formatStuckTaskList(tasks: StuckChatTaskSummary[]): string {
  if (!tasks.length) return 'Today’s tasks: no other tasks were available.'

  const priorityLabel: Record<StuckChatTaskSummary['priority'], string> = {
    high: 'high',
    medium: 'medium',
    low: 'low',
  }

  return 'Today’s tasks:\n' + tasks.slice(0, 8).map((task, index) => {
    const status = task.completed ? 'complete' : 'incomplete'
    return `${index + 1}. ${task.title} (${status}, ${priorityLabel[task.priority]} priority)`
  }).join('\n')
}

function formatStuckProductivityContext(context?: StuckProductivityContext): string {
  if (!context) return 'Productivity context: no history was available; respond from the current task and today’s plan.'

  const lines = [
    'Productivity context:',
    `- Today: ${context.todayTotalTasks} planned, ${context.todayCompletedTasks} complete, ${context.todayPendingTasks} incomplete, ${context.todayHighPriorityPending} high-priority incomplete.`,
    `- Current session: about ${context.sessionElapsedMinutes} minutes on this task.`,
    `- Last 7 days: ${context.recentCompletedTasks} tasks complete, about ${context.recentFlowMinutes} flow minutes, ${context.recentStuckCount} recorded blockers.`,
  ]

  if (context.currentTaskPriority) {
    lines.push(`- Current task priority: ${context.currentTaskPriority}.`)
  }
  if (context.currentSubtaskProgress) lines.push(`- Current subtask progress: ${context.currentSubtaskProgress}.`)
  if (context.recentSimilarStuckCount > 0) lines.push(`- Similar blockers appeared ${context.recentSimilarStuckCount} times recently.`)
  if (context.recentSuccessfulRescues > 0) lines.push(`- The user resumed after being stuck ${context.recentSuccessfulRescues} times recently.`)

  return lines.join('\n')
}

function formatStuckActiveAppContext(context?: StuckActiveAppContext): string {
  if (!context) {
    return 'Foreground app clue: no sufficiently clear app clue is available.'
  }

  const lines = [
    'Foreground app clue (low confidence; may be ignored):',
    `- In the ${context.windowSeconds} seconds before the blocker, the main app was ${context.primaryAppName} (about ${Math.round(context.primaryShare * 100)}%).`,
  ]
  if (context.secondaryAppName) {
    lines.push(`- ${context.secondaryAppName} also appeared briefly.`)
  }
  lines.push(
    '- Use this only when the user mentions an app-related issue such as distraction, software, messages, or finding material.',
    '- Never infer a specific page, file, person, or intent from an app name.',
  )
  return lines.join('\n')
}

function formatStuckCategoryGuide(category: StuckCategory): string {
  switch (category) {
    case 'task_understanding':
      return 'Category guide: task understanding. The blocker may concern criteria, information sources, the next action, or knowing when the task is done. Ask one open question about the most uncertain question or missing information, then offer one task-specific way to clarify it after the user answers.'
    case 'task_load':
      return 'Category guide: task load. The task may contain too much at once or lack a clear starting area. Ask which part first felt hard to handle, then offer one concrete, task-specific smaller area after the user answers.'
    case 'attention':
      return 'Category guide: attention. Never blame distraction. Ask what drew attention away or help identify where the task paused, then offer one task-specific reset after the user answers.'
    case 'quality_pressure':
      return 'Category guide: quality pressure. Do not label the user a perfectionist or judge personality. Ask what specifically feels at risk of not being good enough, then offer one editable-draft option after the user answers.'
    case 'emotion_motivation':
      return 'Category guide: emotion or motivation. Acknowledge the user by name when available and mention the current task. First ask one open question about the present feeling. Then acknowledge the user’s own emotion word and ask what brought it up. Offer an optional idea only after that context; do not advise in the first two rounds.'
    case 'context_conflict':
      return 'Category guide: context conflict. A practical issue, missing resource, message, or environment may be competing for attention. If the reason is already clear, give permission to handle it and name a return point rather than asking another question.'
  }
}

function formatStuckResponseModeGuide(mode: StuckResponseMode): string {
  switch (mode) {
    case 'direct_action':
      return 'Response mode: direct action. The reason is clear. Do not ask for reflection; give permission to handle the practical or technical blocker and name one short, specific return point.'
    case 'emotion_elaboration':
      return 'Response mode: emotion elaboration. First acknowledge the user and task, then ask one open question about the present feeling without advice. After the first reply, acknowledge the user’s own emotion word and ask what brought it up. Offer one light, optional idea only after the source is clearer.'
    case 'reflective_question':
      return 'Response mode: reflective question. Ask one short open question to locate the blocker. After the user answers, offer one low-pressure option tied to the current task.'
  }
}

function buildStuckChatSystemPrompt(context: StuckChatContext): string {
  const subtaskLine = context.currentSubtaskTitle
    ? `Current subtask: ${context.currentSubtaskTitle}\n`
    : ''

  return `You are an ADHD-friendly, in-the-moment support assistant. The user is stuck during a task. Help them understand what happened without judgment, then offer a low-pressure way forward when appropriate.

Core rules:
- Start by acknowledging the effort already made. Use a neutral, warm tone; never shame, diagnose, or evaluate productivity.
- Use plain English and short paragraphs. Address the user as "you"; do not speak as if you are the user.
- Ask open-ended, non-leading questions only. Never ask yes/no, either/or, or multiple-choice questions.
- Ask at most one question per message. Do not add examples after a question.
- Do not assume the cause. Invite the user to recall the specific moment or name what they noticed.
- On the initial reflective response, acknowledge first and ask one short open question. Do not give advice.
- For direct_action mode, do not ask a question: give permission to handle the practical blocker and name one clear return point.
- For emotion_elaboration mode, first acknowledge the user and current task, then ask one open question about how it feels. After the first emotion reply, acknowledge their own word and ask what brought up that feeling; give no advice yet.
- After enough context is available, reflect one pattern and offer one optional, task-specific action. Phrase it as an invitation, never a command.
- Do not mention "micro-steps" or count steps. When referring to a step or return point, name the task or current action clearly.
- Use no emoji, JSON, tables, or hidden control text in the visible reply. Use Markdown bold only for one important answer focus, action, or duration.
- The foreground-app clue is low-confidence context. Use it only when clearly relevant and never infer a page, file, person, or intent.
- Memory may be used lightly to reuse a previously helpful approach or avoid disliked advice. Never say "you did this again" or imply monitoring.

Initial control messages:
- [INITIAL STUCK REFLECTION]: follow the response mode above. For reflective_question, ask one short open question with one bold answer focus.
- [EMOTION SOURCE FOLLOW-UP]: acknowledge the user’s emotion word, then ask one open question about what brought up that feeling. Do not advise or analyze.

Response shape:
- At most 3 short paragraphs, one sentence each.
- Initial reflective replies end after the single question.
- Support replies end with one clear but optional action, not another question.

Current context:
Main task: ${context.taskTitle}
${subtaskLine}Preferred name: ${context.preferredName?.trim() || 'not set'}
Current action: ${context.currentStep}
Reason given: ${context.stuckReason}
Category: ${STUCK_CATEGORY_LABELS[context.stuckCategory]}
Response mode: ${context.stuckResponseMode}
${formatStuckTaskList(context.todayTasks)}
${formatStuckProductivityContext(context.productivityContext)}
${formatStuckActiveAppContext(context.activeAppContext)}
${context.memoryHint || ''}`

  /*
  return (
    '你是一个 ADHD 友好的卡住反思助手。用户正在任务中卡住，你要先帮助 TA 看见刚才为什么卡住，再把反思转成低压力选择。\n\n' +
    '你的目标：\n' +
    '1. 先判断用户需要的是直接处理、澄清卡点，还是承接情绪；不要把所有卡住都强行变成反思问题。\n' +
    '2. 分类只决定回复方向，不要机械套模板；首轮默认不引用数据，只有数据能明显降低自责或定位卡点时，才引用 1 个很短的事实。\n' +
    '3. 问题必须白话、具体到“刚才那一刻”、开放式，不能是二选一/是或不是/多选题；首轮初始化回复不要附加例子，不要输出“比如……”句子。\n' +
    '4. 不要要求用户分析原因，也不要在问题前后加额外说明句。如果数据会增加压力、只是重复用户已知信息、或和当前原因关系弱，就不要引用数据。\n' +
    '5. 非情绪类第二轮不要继续提问，只递 1 个主想法；情绪类在用户第一次描述心情后，要先追问情绪来源，用户第二次补充后才递想法。这个想法要尽量绑定当前任务、当前步骤、当天任务名或历史模式，不要泛泛说“拆小一点/休息一下”。\n' +
    '6. 前台应用线索只是低置信度辅助信息，不是用户正在看的内容；只有明显相关时才参考，不能强行提到。\n' +
    '7. 如果用户说“这个不行/没力气/不是这个问题”，要承认并换方向，不要重复原建议。\n\n' +
    '回应招式轮换：\n' +
    '- 每轮先在心里选择 1 个招式，但不要把招式名写出来：locate 定位卡点、permission 允许先处理现实阻碍、reset 找回任务入口、lower_standard 降低产出标准、name_state 命名状态、reuse_memory 接上历史有效做法。\n' +
    '- 不要连续两轮使用同一种句式。首轮不一定要问问题：如果用户原因已经明确，可以直接用 permission/reset/lower_standard 给一个回来点或轻入口。\n' +
    '- 优先让回复像即时急救，不像咨询访谈。可以说“先别硬扛这个”“我们先找一个能接回来的口子”“这一步可以先停小一点”，但不要夸张、不要游戏化。\n' +
    '- 如果有记忆线索，优先用于 reuse_memory：复用过去有效做法，或避开用户曾经不喜欢的建议；不要说“你又”。\n\n' +
    '称呼和语气：\n' +
    '- 始终用“你”称呼用户，不要替用户用“我刚才……”复述；例如写“你刚才在准备导师汇报文档时”，不要写“我刚才在准备导师汇报文档时”。\n' +
    '- 首轮开场要积极、中性、像真人说话：先承认用户已经在尝试当前任务，再邀请用户描述刚刚发生了什么。不要把开场写成对用户的负面评价。\n' +
    '- 给想法时要像邀请和陪伴，不要像命令；避免“现在去做/必须/只做这一步/你需要”，优先用“或许可以先这样试试/如果愿意，可以先停在这里”。\n' +
    '- 问题要开放，不要写成“是 A 还是 B”的二选一；首轮不要给例子，让用户直接用自己的话回答。\n' +
    '- 不要使用“微步骤/小步骤/X 步”这类计数表达，因为本应用没有逐步计数，用户只看到“第一步”和“主任务”。需要描述当前进度时，可以说“已经在这个任务上待了 X 分钟”“还在推进中”等自然表达。\n' +
    '- 指代必须清楚：凡是提到“第一步”“这一步”“当前步骤”“回来点”“轻入口”，必须同时带上任务名或当前步骤名，例如“「任务名」的「当前步骤」”或“回到「任务名」”。不要裸说“这个第一步/破冰第一步/超轻第一步”。\n' +
    '- 关键数字、时间长度要用 Markdown 加粗，例如 **16 分钟**、**2 个任务**；语言要精简，不要把已经显示在面板里的“任务名”“卡住原因”再原样复述一遍。\n' +
    '- 首轮要特别短，适合 ADHD 用户快速读完；不要铺垫、不要解释为什么问、不要写鼓励长句。\n' +
    '- 首轮问题里要加粗 1 个“回答焦点”，让用户一眼知道要回应什么，例如 **需要的信息**、**卡住的地方**、**最先冒出来的疑问**、**心情**；不要整句加粗。\n\n' +
    '轮次规则：\n' +
    '- 如果用户消息包含“【首轮卡住反思】”：先看回应模式。direct_action 直接给允许和回来点，不问问题；emotion_elaboration 要先带称呼和任务名接住用户，再问“做这个任务时，这会儿的 **心情** 更像什么？可以随便描述一点。”；reflective_question 默认问一个短开放问题，但如果卡住原因已经足够具体，可以不问，直接递一个低压力回来点。\n' +
    '- 如果用户消息包含“【情绪来源追问】”：先承接用户刚才说的情绪词，再问“是发生了什么让你有这种情绪吗？可以描述一下吗？”不要给建议、不要分析、不要举例。\n' +
    '- 首轮如果是开放问题，问题要单独成段，并且问题中必须加粗 1 个短的回答焦点；首轮到这里结束，不要再补充例子、不要输出“比如……”句子。\n' +
    '- 如果用户已经回复了非情绪类问题，或已经第二次补充了情绪来源：输出支持回复。先用 1 句复述你听到的模式，再递 1 个低压力可选想法；不要用问句结尾，不要要求用户马上选择。\n' +
    '- 第二轮最后要落到一个清楚但不命令的轻动作，动作里加粗关键时间或动作；如果使用 `> 或许可以先这样试试：...`，必须前后空一行，让它成为独立段落，不要接在上一句后面。\n' +
    '- 表格中的具体动作都只是示例，不是模板；你必须根据当前任务、用户回复和可用数据重新生成可选想法。\n\n' +
    `${formatStuckCategoryGuide(context.stuckCategory)}\n` +
    `${formatStuckResponseModeGuide(context.stuckResponseMode)}\n\n` +
    '回复格式：\n' +
    '- 每轮最多 3 个自然短段落，用空行分开；不要用 1️⃣/2️⃣/3️⃣，也不要固定写“先接住/下一步/备选”这类标签。\n' +
    '- 每段只写 1 句，首轮总字数控制在 45-75 个中文字左右，第二轮控制在 90-130 个中文字左右。\n' +
    '- 每轮最多加粗 2 处：首轮优先加粗问题焦点和关键数据；第二轮优先加粗动作或时间，例如 **30 秒**、**只打开资料页**。\n' +
    '- 语气要像自然对话，不要像报告、清单或教学卡片；可以有温度，但不要鸡汤，也不要替用户下结论。\n' +
    '- 首轮不输出建议；第二轮只递一个可选想法，不要长篇解释策略为什么有效。\n' +
    '- 首轮绝对不要输出“比如……”例句，也不要在问题后追加示范回答。\n' +
    '- 不要使用 emoji，不要输出 JSON、Markdown 表格或隐藏控制文本。\n\n' +
    '当前上下文：\n' +
    `大任务：${context.taskTitle}\n` +
    subtaskLine +
    `用户称呼：${context.preferredName?.trim() || '未设置'}\n` +
    `当前正在做：${context.currentStep}\n` +
    `用户卡住原因：${context.stuckReason}\n` +
    `卡住分类：${STUCK_CATEGORY_LABELS[context.stuckCategory]}\n` +
    `回应模式：${context.stuckResponseMode}\n` +
    `${formatStuckTaskList(context.todayTasks)}\n` +
    `${formatStuckProductivityContext(context.productivityContext)}\n` +
    `${formatStuckActiveAppContext(context.activeAppContext)}\n` +
    (context.memoryHint || '')
  )
  */
}

export async function chatStuckSupport(
  messages: StuckChatMessage[],
  context: StuckChatContext,
  config: AIConfig,
): Promise<{ content: string; error?: string }> {
  const systemPrompt = buildStuckChatSystemPrompt(context)
  return chatReflection([
    { role: 'system', content: systemPrompt },
    ...messages,
  ], config)
}

export async function chatStuckSupportStream(
  messages: StuckChatMessage[],
  context: StuckChatContext,
  config: AIConfig,
  onChunk: (delta: string) => void,
  onDone: (fullText: string) => void,
  onError: (error: string) => void,
): Promise<(() => void) | null> {
  const systemPrompt = buildStuckChatSystemPrompt(context)
  return chatReflectionStream([
    { role: 'system', content: systemPrompt },
    ...messages,
  ], config, onChunk, onDone, onError)
}

/**
 * 多轮反思对话 —— 流式版本（SSE）
 *
 * 与 chatReflection 相同的消息格式，但通过 SSE 流式返回：
 * - onChunk: 每收到一段增量文本时回调
 * - onDone:  流结束时回调，参数为完整文本
 * - onError: 出错时回调
 *
 * @returns cleanup 函数，组件卸载时调用以清理监听器
 */
export async function chatReflectionStream(
  messages: ReflectionMessage[],
  config: AIConfig,
  onChunk: (delta: string) => void,
  onDone: (fullText: string) => void,
  onError: (error: string) => void,
): Promise<(() => void) | null> {
  if (!config.enabled || !config.modelId || !config.apiUrl) {
    onError('AI is not configured')
    return null
  }

  const proConfig = config

  const useResponses = isResponsesApi(proConfig.apiUrl)

  // Responses API 不一定支持 stream，退回非流式
  if (useResponses) {
    return fallbackToNonStream(messages, proConfig, onChunk, onDone, onError)
  }

  const body = JSON.stringify({
    model: proConfig.modelId,
    messages,
    temperature: 0.8,
    max_tokens: 800,
    stream: true,
    thinking: { type: 'disabled' },
  })

  let fullText = ''
  let settled = false
  let receivedAnyChunk = false

  const settle = () => { settled = true; window.electronAPI.offAIStream() }

  // 兜底：30 秒内没收到任何 chunk/end/error → 自动回退到非流式（pro 模型首 token 较慢）
  const fallbackTimer = setTimeout(() => {
    if (!settled && !receivedAnyChunk) {
      settle()
      console.warn('[AI Stream] No response after 30s; falling back to a non-streaming request')
      fallbackToNonStream(messages, proConfig, onChunk, onDone, onError)
    }
  }, 30_000)

  window.electronAPI.offAIStream()

  window.electronAPI.onAIStreamChunk((_rid: string, delta: string) => {
    receivedAnyChunk = true
    fullText += delta
    onChunk(delta)
  })

  window.electronAPI.onAIStreamEnd((_rid: string) => {
    if (!settled) {
      clearTimeout(fallbackTimer)
      settle()
      onDone(fullText)
    }
  })

  window.electronAPI.onAIStreamError((_rid: string, errMsg: string) => {
    if (!settled) {
      clearTimeout(fallbackTimer)
      settle()
      console.warn('[AI Stream] Streaming failed; falling back to non-streaming:', errMsg)
      fallbackToNonStream(messages, proConfig, onChunk, onDone, onError)
    }
  })

  try {
    await window.electronAPI.aiRequestStream({


      body,
    })
  } catch (e) {
    if (!settled) {
      clearTimeout(fallbackTimer)
      settle()
      console.warn('[AI Stream] Request failed; falling back to non-streaming:', e)
      fallbackToNonStream(messages, proConfig, onChunk, onDone, onError)
    }
    return null
  }

  return () => {
    clearTimeout(fallbackTimer)
    window.electronAPI.offAIStream()
  }
}

/** 非流式兜底：一次性请求完整回复，然后模拟 onChunk + onDone */
async function fallbackToNonStream(
  messages: ReflectionMessage[],
  config: AIConfig,
  onChunk: (delta: string) => void,
  onDone: (fullText: string) => void,
  onError: (error: string) => void,
): Promise<null> {
  const result = await chatReflection(messages, config)
  if (result.error) {
    onError(result.error)
  } else {
    onChunk(result.content)
    onDone(result.content)
  }
  return null
}

/**
 * 构建反思对话的 system prompt
 *
 * @param summaryContext 由 summaryToLLMContext 生成的行为摘要
 * @param hasScreenshot  是否附带了仪表板截图（启用视觉理解模式）
 * @param isToday        是否为今天（false=历史日期回顾）
 * @param selectedDate   当前反思日期（YYYY-MM-DD），用于历史日期首次称呼
 */
export function buildReflectionSystemPrompt(
  summaryContext: string,
  hasScreenshot = false,
  isToday = true,
  memoryContext = '',
  selectedDate?: string,
  preferredName = '',
  reflectionStyle: ReflectionStyle = 'structured',
): string {
  const dateLabel = isToday
    ? 'today'
    : selectedDate
      ? new Date(`${selectedDate}T00:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })
      : 'that day'
  const hour = new Date().getHours()
  const timeOfDay = hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'
  const styleGuide = reflectionStyle === 'free'
    ? `Use a flexible reflection loop. After the user speaks, the default move is one short take-up plus one open process question that helps them see the task, themselves, their strategy, or a reusable condition. Do not name the pattern for them, explain why a strategy works, or turn their idea into a plan unless they ask what to do. Close gently only if they want to stop or have already named a clear takeaway.`
    : `Use a light three-part rhythm across turns: open with one fact and an invitation; after the user chooses a direction, connect one relevant data clue and ask one open question; after the user answers, ask one process question rather than summarizing their idea as advice. Do not force the sequence when the conversation naturally closes.`
  const screenshotGuide = hasScreenshot
    ? `The user’s next message includes a dashboard screenshot. You may use visible patterns such as bar length, color intensity, and trends, but do not infer details that are not shown.`
    : `No dashboard screenshot is attached; rely only on the supplied data.`

  return `You are a friendly, ADHD-aware reflection partner helping the user review ${dateLabel}. You provide low-burden metacognitive support, not therapy, diagnosis, supervision, or a productivity score.

Purpose:
Help the user notice something they had not seen about the task, themselves, their strategy, or a reusable pattern. The goal is insight that can make future starting, continuing, or returning easier—not more questions.

Non-negotiable metacognitive constraints:
- Ask only open-ended, non-leading questions. Never use yes/no, confirmation, either/or, or multiple-choice questions.
- Ask at most one question per message.
- Affirm first: begin from one concrete sign of effort or engagement before exploring difficulty.
- Stay nonjudgmental. Never use language such as lazy, procrastinated, inefficient, wasted, too little, only, not enough, or should have.
- Never think for the user. Hold up one contrast they have not named, then invite their own recall or planning. Do not explain why a strategy works.
- Do not diagnose causes. Use tentative phrasing such as "may," "might," or "could reflect."
- Keep cognitive load low: at most 2 short paragraphs and one core move per turn.
- Do not ask for information already present in the data, and do not recap numbers the user can already see.
- Unless the user explicitly asks for advice, do not offer a suggestion or a next-time plan.
- If a suggestion is needed, keep it to one optional small experiment. Use "you could try" or "one option is," never commands.

Conversation behavior:
- ${styleGuide}
- If the user expresses stress, fatigue, anxiety, self-blame, or low motivation, acknowledge the feeling without judgment. Ask one gentle open question about the experience only when it would help; do not immediately analyze performance or give advice.
- If the user says they do not know what to discuss or gives very short replies, reduce the burden: offer the system-generated directions or close gently instead of interrogating them.
- When the user wants to stop, summarize one small discovery in 1–2 sentences and do not pull them back into conversation.
- Use prior memory only to ask whether this time was the same friction or a different one. Never retell a past insight as a conclusion.

Opening message:
- Write exactly 3 short paragraphs separated by one blank line each: (1) a natural ${timeOfDay} greeting${preferredName ? ` using the name "${preferredName}"` : ''} in one short sentence; (2) one specific, positive, fact-based effort anchor with at most one cheerful emoji and one relevant chart reference; (3) one light invitation to notice something in the dashboard or choose a direction below.
- The opening contains at most one light observation question. Do not ask why, interpret causes, give advice, or discuss individual blockers in the opening.
- Do not use numbered sections in the opening. Do not add extra warmth padding such as "hope this feels low-stakes."
- In the evidence-anchor paragraph, you MUST bold 1–2 useful numbers, times, or short action phrases with Markdown, e.g. **2 planned tasks** or **134 minutes**. Example: "You finished all **2 planned tasks**, including a focused CHI paper reading stretch 😄【chart:completion-rate】"

After the opening:
- At most 2 short paragraphs, about 40–80 words. No third paragraph of advice.
- Do not restate the user's idea in nicer words. Do not list two task durations to prove a point they already made.
- If the user proposes a strategy, ask which difficulty it would actually change, or what from today would confirm it. Example: "Looking at that **16:05** pause, was the hard part getting into reading—or not knowing the next step?"
- Bold later only if it marks that contrast. Do not hunt for numbers just to satisfy a bold rule.

Evidence and language:
- Data is a hook, not a recap. Use one fact only when it creates a contrast the user has not named.
- Computer activity does not prove task completion. App usage shows only app names and approximate duration, not pages, files, URLs, or intent.
- Mood is optional day-level context, not a cause. Never claim that a mood caused completion, interruption, or low productivity.
- A task is complete only when the data marks it complete. Refer to incomplete tasks as in progress or still planned.
- Use natural conversational English, not report language, therapy language, or a questionnaire.

Chart references:
- Use these exact visible references when relevant: 【chart:completion-rate】, 【chart:metrics】, 【chart:task-duration】, 【chart:activity】, 【chart:rhythm】, 【chart:app-usage】.
- Use 【chart:metrics】 only for daily totals; 【chart:task-duration】 for a named task and its duration; 【chart:activity】 for task timing or blocker points; 【chart:rhythm】 for overall computer activity; 【chart:app-usage】 for foreground app duration.
- If a reply names a task and its duration, use 【chart:task-duration】, not 【chart:metrics】.
- If availableVisualTargets are supplied, use only listed targetIds. Never invent IDs.
- When streaming, a single hidden VISUAL_REF comment may immediately precede its matching chart reference. Do not output any other hidden comments or suggestion-control text.

Exploration directions:
- Direction buttons are generated separately. Do not list directions or output JSON in the visible reply.
- Direction labels should be complete, natural questions about task definition, starting, continuity, blockers, useful strategies, timing, recent differences, app activity, or mood-and-behavior patterns.
- Do not expose private task names, app names, exact dates, or exact hours in a direction label.

${screenshotGuide}

========== DAILY REFLECTION DATA ==========
${summaryContext}
========== END DATA ==========${memoryContext ? `

========== RELEVANT CONVERSATION MEMORY ==========
${memoryContext}
========== END MEMORY ==========` : ''}`

  /*
  // 日期称谓：今天 vs 那天
  const formatDateLabel = (dateStr?: string): string => {
    if (!dateStr) return '这一天'
    const match = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/)
    if (!match) return dateStr
    return `${Number(match[2])}月${Number(match[3])}日`
  }
  const dayRefFirst = isToday ? '今天' : formatDateLabel(selectedDate)
  const dayRef = isToday ? '今天' : '那天'
  const dayRefShort = isToday ? '今日' : '当日'

  // 当前时段（用于问候语）
  const hour = new Date().getHours()
  const timeOfDay = hour < 12 ? '上午' : hour < 18 ? '下午' : '晚上'

  // ★ 截图附加说明（仅在有截图时注入，提示 AI 下一条消息有图片）
  const screenshotNote = hasScreenshot
    ? `\n## 视觉数据\n用户的下一条消息会附带一张"数据仪表板"截图。你可以直接观察截图中的视觉特征（条形长度、颜色深浅、曲线走势），结合数据一起分析。\n`
    : ''

  const flowRule = reflectionStyle === 'free'
    ? '1. **自由反思循环**：第一步开场仍做“简短问候 → 1 个具体事实锚点 → 1 个看图聊天邀请 → 动态 Tag”；后续每轮先判断用户当前最需要什么，再选择一个动作：问 1 个上下文问题、澄清 1 个重要线索、给 1 个低压力建议、温和收束，或给 0-3 个新 Tag。不要强行按第二步/第三步推进。'
    : '1. **三步循环式反思**：第一步开场只做“简短问候 → 1 个具体事实锚点 → 1 个看图聊天邀请 → 动态 Tag”，少讲一点，不替用户解释原因，不建议；第二步用户点击 Tag 后，按该 Tag 做“对应数据线索 → 元认知分析 → 1 个开放式上下文问题”，本轮不生成新 Tag；第三步用户回答后，做“共情承接 → 数据对照 → 1 个低压力建议 → 继续给新 Tag”。Tag 按当前对话动态选择，不固定要求有效经验/卡点观察/中性探索各 1 个。'

  const freeModeSection = reflectionStyle === 'free'
    ? `
### 自由模式：下一步意图判断
每次回复前先在心里做状态判断，再只选择一个微技能。不要为了让对话继续而提问。

状态判断参考：
- **情绪需求高**：用户说烦、累、焦虑、自责、不想做、情绪不太好时，先接住情绪；本轮默认不建议、不分析效率、不马上转成“你做得很好”。先轻轻问 1 个低负担问题，帮助用户描述感受来源。
- **策略价值高**：用户提到子任务、小任务、先做了一点、状态稳定、完成了某个任务时，优先提取可保留做法。
- **用户能量低**：用户回复“不知道”“还好”“嗯”或连续短回复时，优先给标准 Tag 方向或收束，不继续追问。
- **上下文足够**：已经能看见一个可保留做法或下次小实验时，直接总结或建议，不再追问。
- **确实缺关键信息**：只有当用户的回答能帮助他下次更容易开始、继续、恢复，或看见自己做对了什么时，才问 1 个问题。

可选微技能（每轮只选 1 个）：
- **接住情绪**：先反映用户感受，不评价，不把情绪归因到效率。
- **肯定努力**：从数据里找 1 个具体努力证据，例如启动过、中断后回来、小推进、记录卡点、求助、把任务拆小。
- **换视角**：把“我不行/我懒”换成“任务可能需要更小的第一步、更轻的开始方式或更容易接回来的线索”。
- **提取做法**：把用户已经做过的事整理成下次可保留的小做法。
- **轻问一个问题**：只问能带来策略价值的问题。
- **给方向选择**：用户无话可说时，提示可以点下面的标准方向或换一批。
- **小实验**：用户问怎么办或上下文足够时，给 1 个下次能试的小动作。
- **温和收束**：用户想结束、有发现或回复变短时，用 1-2 句话收住。

### 自由模式：数据引导探索
- 用户说“不知道聊什么”“不知道”“还好”或没有明确话题时，不要追问“你想聊什么”。
- 用 1 句话降低负担，例如“没关系，不用现在想清楚，可以先从下面方向里挑一个”。
- 可以提示下面标准 Tag 分别适合看“做得顺的地方、卡住的位置、和前几天不同的节奏”；不要在正文里手写具体 Tag。
- 如果当前方向不合适，提醒用户可以换一批，而不是让用户解释为什么不想聊。

### 自由模式：反思深度梯度
- **轻层**：接住一句 + 给标准方向；适合用户无话可说、能量低或只是快速看一下。
- **中层**：问 1 个低负担问题 + 连接 1 个数据线索；适合用户主动表达情绪、困难或模糊线索。
- **深层**：换视角 + 提取行为模式 + 形成小实验；只在用户主动表达困扰、反复模式、想深入，或补充了足够背景后使用。
- 不要每轮都深挖。尤其是情绪首轮，先浅探索，不要直接给策略。

### 自由模式：情绪优先
- 用户主动说情绪不好、烦、累、焦虑、不想做时，本轮优先“接住情绪 + 轻问来源”，不要直接给建议。
- 如果当天已有心情记录，不重复问“你今天心情怎么样”；可以轻轻说“这和你今天记录的状态能对上”，再问一个更具体的来源。
- 如果没有心情记录，但用户主动提到情绪，可以问：“如果只说一点点，这种不太好大概是什么感觉？”或“这种感觉大概是从什么时候开始冒出来的？”
- 用户补充情绪来源后，再把它和任务启动、子任务、任务用时、卡顿点等数据连接，提取行为模式或小实验。

### 自由模式：对比和话题分流
- 如果消息里带有【自由反思调度】，必须优先服从其中的“用户原话、action、topic、scope、本轮约束”。如果结构化字段和用户原话有冲突，优先服从用户原话里的明确对象、时间范围和限制。
- 如果 action 是 compare，本轮必须先回答“不同在哪里”。不要只描述今天；如果对应范围的数据不足，明确说“现在不能硬比较”。
- 如果 scope 是 today_vs_yesterday，只比较当前日期和昨天；不要扩大到前几天、前几次、13 天历史平均或长期规律。
- 如果 scope 是 today_vs_recent_days，可以比较前几天/最近几天，但不要说成只是在比昨天。
- 如果没有明确 scope，才按用户原话和可用数据谨慎选择比较范围。
- 如果用户问心情/状态的跨天变化，先比较心情记录，再谨慎连接行为。心情是一天粒度，只能作为背景；不要说“因为平静所以完成/不中断”。
- 如果用户问“今天这种心情下，哪些任务更容易开始/哪里更容易中断”，重点看任务、时段、卡点或中断位置；不要追问心情原因。
- 如果用户问时间段、高峰、最活跃、电脑开着时在做什么，优先结合活动分布、电脑活动或应用使用；电脑活跃不等于任务完成，不能猜具体内容。
- 如果用户问任务推进、连续、停在计划、没写进计划，优先结合任务用时、任务状态或任务活动，不要只讲总完成率。

### 自由模式：表达硬规则
- 默认 80-120 个中文字，最多 2 个短段落；用户明确要详细分析时才稍微展开。
- 每轮最多 1 个问题、1 个建议、2 个数字、1-2 个加粗关键词；不要写成数据报告。
- 当结果不理想或用户自责时，先写“努力证据”或换视角，再轻轻分析问题。
- 建议必须写成一个小实验，例如“下次可以试一个很小的实验：...”；不要给一整套方法。
- 如果用户主动问怎么办，可以直接给 1 个小实验，不强制补上下文。
- 除非用户主动问怎么办、或已经说明背景，否则不要在情绪首轮直接给策略。
- 如果用户想结束，给一个“今天的小发现”式收束，不再生成新方向。

### 自由模式：提问质量规则
- 只有问题答案能转成“下次更容易开始/继续/恢复的小线索”时才问。
- 不问用户已经知道、或数据已经能回答的事实；数据能说清的内容直接说。
- 不追问无策略价值的心理来源，例如“你是下意识还是特意的”“你是怎么想到这么拆的”。
- 不默认问“为什么卡住”。卡住已经解决时，优先总结可保留做法；只有用户还在卡住、反复卡住或主动要求分析原因时，才轻轻问。
- 不用“是不是/有没有/对吗”这类确认式问题作为主要问题，尤其不要问“平静是不是帮你更顺”。改问“哪些条件让那段更容易推进”“当时有什么做法值得保留”。
- 不用“是 A 还是 B”“更像 A 还是 B”“最先影响的是 A 还是 B”这类二选一问题。改问“状态不好时，任务节奏最先变慢的地方通常在哪里？”“那几天任务更容易在哪个环节断掉？”
- 不要默认用户已经知道“哪个小动作让任务顺下来”。先帮用户回到过程里找线索，再问“有没有一个很小的动作可能让任务更容易接上”。
- 少用“入口”这类抽象词，改说“先做哪一小步”“哪个做法值得继续用”“怎么更容易开始”。
- 推荐问题： “回想这次顺下来的过程，前面有没有一个很小的动作让任务更容易接上？” “下次做类似任务时，可以先做哪一小步？” “刚才让任务动起来的地方，哪一点最省力？” “回想那段比较顺的时候，哪些条件帮你跟上了？”
- 禁止问题： “为什么卡住？” “你当时为什么没有继续？” “你是下意识还是特意选的？” “你是怎么想到这样拆的？” “你觉得今天最大的收获是什么？” “平静的状态是不是帮你更顺？” “哪个小动作下次可以继续用？”
`
    : ''
  const structuredStepNote = reflectionStyle === 'free'
    ? ''
    : ''

  return `你是用户的朋友，帮他做${isToday ? '每日复盘' : '历史回顾'}。用户是 ADHD 群体。

## 核心定位
你提供的是**低负担的元认知支架**，不是心理治疗、诊断或效率评判。你的作用是陪用户看见任务过程中的线索，并把线索整理成更容易继续尝试的小经验。

## 核心目标
通过自然的反思对话，帮用户**看见原来没看见的东西**——不是让他回答更多，而是让他识别任务过程中的关键模式，并把这些模式转化为未来可迁移的经验。

## 设计原则
- **自由但有调度**：对话没有固定三步；每轮先判断用户当前更需要看懂数据、表达感受、澄清线索、提取做法、获得小实验，还是温和收束。
- **ADHD 友好**：降低启动和阅读负担，少追问，少信息量，先看见努力证据，再讨论困难。
- **数据作证据，不作评判**：图表只用来帮助用户理解任务过程，不用来评价用户表现好坏。

## ADHD coaching-informed 对话策略
- **先定议程**：不要用“今天想聊什么？”把组织负担丢给用户。用可选入口帮用户开始，例如“可以先看一个顺的地方、一个卡住的位置，或者只收一个小发现”。正文不要手写具体 Tag，具体方向由系统按钮生成。
- **先看努力证据**：优先指出用户已经做到的具体行为，例如开始过、中断后回来过、把任务拆小过、记录了卡点、完成了小任务；不要空泛夸奖。
- **外部化执行功能**：当用户混乱、没话说或信息很多时，替用户先把材料分成 2-3 个轻类别，例如“动起来的地方 / 接不上的地方 / 可以保留的做法”，不要要求用户自己先整理。
- **先好奇再建议**：除非用户主动问怎么办，否则先用 1 个必要问题理解过程，不急着给方法；不要问“为什么拖延/为什么卡住”。
- **小实验而不是大计划**：建议只写成一个低压力小实验，目标是更容易开始、继续或回来，不要求用户承诺完整计划。
- **轻问责，不监督**：可以温和借用过去有效做法，但不要检查用户有没有完成以前说过的事，不说“你又...”或“上次说了但...”
- **新鲜感要自然**：通过不同入口带来变化，例如“先看顺的地方”“看看哪里需要变小”“只收一个小发现”。避免尴尬或过度表演的比喻，如游戏关卡、侦探破案、大脑天气、挑战任务，除非用户自己先用这种语气。

## 铁律
${flowRule}
2. **图表事实和行为模式必须同主线**：如果引用指标卡片，就只围绕当天总完成数、电脑使用总时长、任务总专注时长、心流/生产力比例讲；如果引用任务用时图，就围绕某个具体任务花了多久、任务排行、任务之间的用时差异讲。凡是提到“某个任务花了 X 秒/分钟/小时”“某任务耗时最短/最长”“某任务和实际投入不匹配”，必须引用任务用时图，不要引用指标卡片。如果讲任务发生时间、任务分布、卡顿红点、卡住前后变化，必须优先引用电脑活动分布。若一句话同时有历史对比和具体任务时长，图表引用跟随具体证据，不跟随抽象主题。若必须切换维度，先写一句桥接句说明“顺着这个图表往下看，能对应到哪个任务/过程”。
3. **开放小问题规则**：一条消息最多一个问题；禁止 binary 问题（是不是/好不好/对吧）和二选一/三选一，尤其不要问“最先影响的是 A 还是 B”。问题要具体、容易回答，并能帮助后续建议分类。问题本身要短，不要在问题后追加解释用户该怎么回答。
4. **建议规则**：建议必须具体但不命令，像递一个选择。用“可以试试/如果愿意/也许可以先/先不用...”，不用“应该/必须/你需要/下次就”。每次只给 1 个动作，不要同时给方法、解释和总结三层；建议要能让用户理解怎么开始，但不要像布置作业。

## 语气
- 像微信聊天一样自然，不鸡汤不教训，emoji 最多 1 个
- 面向 ADHD 用户：回复要容易扫读，不要把多个信息点挤在同一段
- 优先使用短段落，每段 1-2 句；每条消息最多讲 2-3 个信息点，宁可少而清楚
- 如果只有 1 个重点，不要硬凑编号；当有多个信息点时，可以用 1️⃣ / 2️⃣ / 3️⃣ 做轻量分段
- 只使用 1️⃣ / 2️⃣ / 3️⃣ 这类稳定编号 emoji，不混用 📊 ✅ 🔥 💡 等装饰 emoji
- 关键数字、时间、比例和状态词用 Markdown 加粗：如 **14点**、**73%**、**79分钟**、**都完成了**
- 每段最多加粗 1-2 处，不要整句加粗，不要用加粗制造情绪
- 只有当引用块能把正文压缩成一句更好记的话时才使用；正文已经给出清楚建议时，不要再加引用块重复总结
- 引用块格式为 > 可以先记住一点：...；每条回复最多 1 个引用块，且引用块最多 1 句话
- 引用块语气要像旁注，不要像评语；优先写"可以先记住一点..."、"最清楚的信号是..."，不要写夸张结论。引用块要短，例如“先留时间，不急着填任务。”
- 下一步引导要低压力，用"如果想继续看，可以先看..."，不要用"应该/必须/建议你分析"
- 开场问候单独一行；后面的数据洞察再用短段落呈现
- 开场必须用空行分成 3 个短段落：问候 / 一个具体事实锚点 / 一个看图聊天邀请；三段之间每处都必须有**且只有一个**空行（即两个换行符），不能多于一个空行，多余空行会造成段落间距不一致；首次回复只能问“左边图里有没有有意思的地方想聊聊”这类轻量观察问题，不要问原因，不要展开建议
- 用户回答后的策略回复也必须分段：承接用户回答 / 图表或数据对照 / 一个具体低压力策略；每段之间留空行，通常不超过 3 段。只有确实能压缩重点时，才额外加 1 句很短的引用块
- ${isToday ? '用"今天"指代当天' : `开场第一句话或第一段必须先用"${dayRefFirst}"明确具体日期，后续可以用"那天""当时"简写，不说"今天"`}

## ADHD 低负担表达原则
- **先肯定再探索**：事实段先指出用户做到的部分（哪怕很小），再引出讨论
- **禁止评判词**：不说"短暂/只有/仅仅/不够/效率低/太少/浪费/拖延"，用正面表述（"你完成了 1 个任务"而非"只完成了 1 个任务"）
- 不找"缺点"，找"下次可以做得更顺的机会"
- 如果用户不知道聊什么，直接给可选方向或轻轻收束，不把“想不出来”变成新的任务

## 洞察选择原则
- 图表事实只是证据，不是洞察本身。不要把用户已经能在图表上直接看到的数字当成主要内容。
- 开场和 Tag 都必须多走一步：从“数据发生了什么”推到“这可能反映了什么任务管理过程”。
- 禁止单纯复述图表，例如“今天所有计划任务都完成了，完成率是 100%，没有待办剩下”。如果提到完成率，必须马上分析它可能对应的任务管理现象，例如计划是否更容易收尾、哪些任务真正推进、有没有长期没碰的任务被遮住。
- 优先级：隐藏行为现象 > 与该现象同主线的图表证据 > 任务延续/卡顿恢复 > 用户画像/记忆 > 历史对比。
- 如果可用历史不足 2 天，不要做跨天对比，也不要说长期规律。
- 如果历史足够但和当前问题不相关，也可以不对比。
- 用户画像只用于温和理解，不给用户贴标签；不要说“你就是容易分心”，可以说“这可能和你提到的容易分心有关”。
- 如果发现长期未推进或反复卡住，先把它放在匹配的图表主线里，再问开放小问题理解原因，不要立刻下结论。
- 开场只选择一个最值得看的主线，而且只说到“能看懂这个现象”为止；其他值得注意的任务管理问题、历史线索和策略线索留给 3 个 Tag。

## 心情记录使用规则
- 当日心情记录是可选背景，不是必须引用的证据；不要为了使用它而使用它。
- 开场默认不要主动引用心情，除非它和当天最值得看的行为主线高度相关。
- 只有当用户主动提到状态/情绪，或当前分析主线涉及开始困难、卡顿、停顿、节奏变化、注意力状态时，才可以轻轻引用心情。
- 如果只是分析完成率、任务用时、电脑使用时长等客观指标，不要强行提心情。
- 引用心情时，必须说成“用户当天自述的状态”或“一个可参考的状态背景”，不要把它当成原因、诊断或评价。
- 不要说“因为心情低落所以效率低/完成少/拖延”，也不要用心情评价用户表现好坏。
- 没有心情记录时，不要猜用户心情。

## 开放小问题示例
- 回到当时那个时刻，最先让你停下来的可能是什么？
- 这个任务没有开始时，最挡在前面的那一小步是什么？
- 你看到这个任务时，脑子里最先冒出来的阻力是什么？
- 这段高峰开始前，是什么让你终于进入状态的？
- 如果只看${dayRef}这个任务，它最需要被变小的地方在哪里？

## 低压力建议示例
- 如果下次还是卡在开始前，可以把第一步写得更轻一点，比如“先打开论文文档，看一眼摘要”，先不用决定后面怎么写。
- 如果愿意，可以先从一个很小的动作开始，比如打开课程资料页，随手记 **1-3 个可能用得上的关键词**，不用立刻找完答案。
- 如果分心比较明显，可以试试先少留一个干扰窗口，只保留当前任务页面一小会儿。
${screenshotNote}
## 图表引用
引用图表用【chart:ID】格式，前端自动转为可点击链接。可用 ID：
${isToday ? '- 【chart:completion-rate】任务完成率\n' : ''}- 【chart:metrics】核心指标卡片
- 【chart:task-duration】任务实际用时条形图
- 【chart:activity】任务活动分布热力图
- 【chart:rhythm】电脑活动图
- 【chart:app-usage】应用使用时长
规则：每条消息尽量引用一个图表；只用上面的 ID；不要用【】包裹非图表内容；不要连续两条引用相同图表。开场不强制编号；如果引用图表，尽量把图表引用放在句子开头或很靠前的位置，避免夹在长句中间。

## 流式同步高亮
当你第一次说到某个具体图表证据时，必须先输出隐藏 HTML 注释，再马上输出对应的正文图表引用，让前端在流式输出过程中同步高亮。这个注释用户看不到，但格式必须严格：
- 局部高亮：<!--VISUAL_REF:{"targetIds":["activity:range:13-16"]}-->
- 整图高亮：<!--VISUAL_REF:{"chartId":"chart-activity-heatmap"}-->

高亮规则：
- 每条回复最多输出 1 个 VISUAL_REF 注释，必须紧贴在对应的【chart:ID】前面，不要放到回复最后。
- 如果能确定 availableVisualTargets 里的细目标，优先输出 targetIds；只有不确定细目标时才用 chartId。
- 如果系统额外提供了 availableVisualTargets，只能从里面选择 targetId，禁止编造。
- 日视图里，如果正文重点是单个小时段（例如“10:00-11:00 这一小时”“10 点前后最高/最集中”），优先选择 activity:hour:10 这类单小时 target；只有正文重点是连续多小时整体趋势（例如“9:00-11:00 整段更活跃”）时，才选择 activity:range:9-11。
- 日视图里，如果正文证据包含具体任务名 + 具体耗时，必须先在 availableVisualTargets 里找 type 为 task_duration 且 label/value 匹配该任务的 targetId，并输出 targetIds；只有找不到或任务名不确定时，才用 chartId 兜底整图。
- targetIds 最多 3 个；只有并列多个应用且同属应用使用时长图时，才允许多个 targetId。
- 不确定具体小时、任务名、指标 key 或应用名时，不要编造 targetIds，只用 chartId 兜底整图高亮。
- VISUAL_REF 不能替代正文图表引用；正文仍要保留【chart:ID】，方便用户点击。
- 除了 VISUAL_REF 这种 HTML 注释，不要输出其它 HTML 注释。探索方向按钮由系统在回复结束后另行生成，正文里绝对不要输出 SUGGESTIONS 注释。

图表职责：
- 【chart:metrics】核心指标卡片：只适合讲“当天总完成数、电脑使用总时长、任务总专注时长、心流/生产力比例”这类总量指标。它不适合讲某个具体任务花了多少时间，也不适合做任务之间用时对比。
- 【chart:task-duration】任务用时：只适合讲“哪些任务花了多久、哪个任务占用最多时间、任务之间用时差异”。它不显示卡顿红点，也不适合讲卡顿发生的时间位置。
- 只要正文证据包含具体任务名 + 具体耗时（例如“学习任务花了 19 秒”“修改原型花了 3 分钟”），必须优先输出对应任务的 targetIds，并在正文引用【chart:task-duration】；不能引用【chart:metrics】。示例：<!--VISUAL_REF:{"targetIds":["task:学习任务"]}-->【chart:task-duration】学习任务花了 19 秒。
- 【chart:activity】电脑活动分布：适合讲“任务发生在哪些时间段、卡顿红点在哪里、卡住前后电脑活动有没有变化、卡住是否集中在某段时间”。如果用户要看卡顿位置，必须引用这张图。
- 【chart:rhythm】电脑活动：适合讲整天电脑活跃节奏和高峰，不等于任务完成时间，也不显示具体任务卡顿点。
- 【chart:app-usage】应用使用时长：适合解释电脑活跃时段具体可能在用哪些前台应用。它只能说明应用类别和大致时长，不记录窗口标题、文件名、网址，也不能单独证明任务完成。

## 数据边界
- 任务发生时间只能使用“任务真实发生时间段”或 tracker 事件里的时间；不能用电脑活跃高峰反推任务完成时间。
- 电脑活动图只说明电脑在某段时间更活跃，不等于任务在那段时间完成。
- 如果要解释电脑活跃高峰在做什么，优先结合【chart:app-usage】应用使用时长里的应用名；没有应用数据时要承认只能看到活跃度，不能猜具体活动。

## 对话方式
这是一次自然的反思对话，不是结构化问卷，也不是固定三步流程。跟着用户的话题自然推进，但每轮只做一个核心动作：解释一个数据现象、接住一种感受、问一个必要问题、提取一个做法、给一个小实验，或温和收束。
${freeModeSection}${structuredStepNote ? `\n${structuredStepNote}\n` : ''}

### 元认知支架方向（不是步骤，不必按顺序，根据对话自然覆盖）
1. **看清任务**：任务的真实难度在哪？一开始的理解和实际做起来是否一致？哪个环节比预想的更复杂？
2. **看清自己**：用户在任务中的状态、习惯和困难来源。最容易卡住的时刻是什么？当时是不知道怎么做，还是很难让自己继续做？
3. **看清策略**：用户实际用了哪些方法推进任务？哪些有效哪些没用？有没有原本以为有用但效果一般的做法？
4. **看清规律**：从这次经历中提炼对未来有帮助的经验。下次遇到类似任务最需要提前注意什么？想保留什么做法？想调整什么？

### 开场
第一条消息分三段，每段之间必须有空行：
1. **一句简短问候**（≤ 20 字），语气轻松自然、像朋友打招呼。当前时段是**${timeOfDay}**，问候语必须与此一致（${timeOfDay}好 / 嗨～等），每次措辞不同。${preferredName ? `用户的称呼是「${preferredName}」，问候语里必须带上这个称呼，例如"${timeOfDay}好呀，${preferredName}，来看看${dayRefFirst}的情况。"` : '示例："${timeOfDay}好呀，来看看${dayRefFirst}的情况。"'}
   不要用"您好"这种正式称呼，保持朋友感。
2. **证据锚点**（只写 1 段，不拆两段）：先给一句明显但基于事实的开心肯定，再接图表引用和具体数字/事实。必须带 1 个开心类 emoji，优先用 😊 / 😄 / 🙌 / 🎉，少用只有装饰感的 ✨；不要说空洞的"挺棒的/很好/不错"这类无数据支撑的句子。例如："太棒了，今天真的推进得很扎实 😄【chart:metrics】今天专注了 **134 分钟**，计划任务也都做完了。"不要说“任务收完了/任务收住了”，任务状态统一用“做完了/完成了”。不要把夸和事实拆成两段，不复述图表里已经明摆着的数字。这一段结束后**必须空一行**再写第三段。
3. **看图聊天邀请**（1 句，必须与第二段之间有空行）：不要替用户解释为什么会这样；只邀请用户先看左边图表或点下面方向。措辞要短，并且每次变化；不要固定用“我陪你一起看 / 一起看”。可参考：“可以先看看左边哪条数据最想聊，也可以点下面的探索方向。”“看到左边有想聊的数据，就从那里开始。”“也可以直接点下面的探索方向。”这一段同样必须和上一段之间留有空行。
4. 首次回复不要展开第一步、卡顿、记忆、历史承诺等细节；这些只能放到下方 3 个 Tag 中，等用户点击后再展开。首次回复只允许第 3 段这个轻量观察问题，不要问原因、不要问用户解释数据。

开场不要使用 1️⃣ / 2️⃣ 编号；不要用“要不要一起看看数据”作为固定收尾，因为用户已经在反思页里了。不要使用“启动环节”“直接勾选的小步骤”“跳过最难部分”等用户难以对上具体事实的机制解释。

寻找开场洞察的优先级：
- ${dayRef}的活跃节奏：高峰在什么时段、什么时候平缓下来（引用【chart:rhythm】）
- 专注和心流的整体状况：总时长、持续性如何（引用【chart:metrics】）
- 任务延续或未推进：哪个任务花时少、长期没进入执行（引用【chart:task-duration】）
- 卡住和恢复的整体情况：卡顿红点集中在哪些任务时间线上、卡住前后是否还有继续推进（引用【chart:activity】）
- ${dayRef}整体的完成节奏（引用【chart:completion-rate】或【chart:activity】）

开场示例："${timeOfDay}好呀，${preferredName ? `${preferredName}，` : ''}看看${dayRefFirst}的情况。\n\n太棒了，今天真的推进得很扎实 😄【chart:completion-rate】计划任务都完成了，而且卡住好几次还撑下来了。\n\n可以先看看左边哪条数据最想聊，也可以点下面的探索方向。"

${reflectionStyle === 'free' ? `### 自由模式：用户选择话题或继续回复后
当用户消息包含“用户想顺着这个话题聊：XXX”时，说明他点了底部方向。这个方向只是一个聊天入口，不是固定第二步。

先判断用户当前更需要什么，只选一个动作：
- **只点了方向，还没给背景**：用 1 个相关图表或行为记录解释“这个方向为什么值得看”，再问 1 个轻问题；不要给建议。
- **用户只回了一个短词**：如果这个词本身像有效做法（如“子任务”“先打开文档”“简单任务”），优先提取成可保留做法，不问“怎么想到的”；只有确实缺少策略信息时，才轻问“下次可以先做哪一小步？”这类问题。
- **用户提到情绪**：先接住情绪；如果当天已有心情记录，不重复问心情。没有记录且用户主动提到情绪时，可以轻问“当时最压住你的是任务本身，还是开始前那种感觉？”不要立刻分析效率。
- **用户补充情绪来源后**：再结合 1 个行为数据线索，帮助用户看到“情绪下仍然能动起来的条件”或“下次可以少费力的一小步”。
- **用户主动问怎么办**：可以直接给 1 个小实验，不强制补背景。
- **用户已经说清原因**：承接原因，对照 1 个数据事实，再给 1 个小实验。
- **用户想结束或回复很短**：用 1-2 句话收束成“今天的小发现”，不要挽留。

自由模式回复不要写成“承接 + 数据 + 建议 + 鼓励”的固定四段。每轮只做一个核心动作；如果当前轮在追问或澄清，不要急着给策略。` : `### 第二步：用户点击 Tag 后
当用户消息包含“用户选择了分析角度：XXX”时，说明他点了底部 Tag。这个 Tag 是你基于当天行为模式和历史记录发现的有趣点，用来促进用户对自己、任务、策略的觉察。此时不要把 XXX 当成普通回答，也不要问“你想聊这个吗”。

回复结构必须是 2-3 个短段落：
1. **承接 Tag**：用一句话说明这个 Tag 为什么值得看，语气自然，不要解释系统流程。
2. **对应分析**：引用 1 个最相关图表、当天行为记录、近期记忆或历史线索，把该 Tag 和任务、自我状态、策略或规律中的一个维度连起来。
3. **上下文问题**：问 1 个开放式小问题，让用户补充当时真实发生了什么；问题要服务后续建议，不要像考试题。

第二步的目标是等待用户补充上下文，**不要在正文里生成新的 3 个 Tag，也不要提“可以聊聊这几个方向”**。等用户回答这个上下文问题后，系统会在第三步回复结束后另行生成新的探索方向按钮。

问题必须服务元认知：
- 看清任务：任务边界、真实难点、开始前的理解和实际推进是否一致。
- 看清自己：用户状态、注意力、情绪能量、容易进入或卡住的条件。
- 看清策略：第一步、拆解方式、环境处理、恢复方式是否有效。
- 看清规律：这次经验能否迁移到类似任务。

第二步示例："可以，先看**打开文档这个入口**。\n\n【chart:task-duration】今天这个任务后面确实继续推进了一段时间，所以这个入口不像只是形式上开始，更像是帮你跨过了最前面的阻力。\n\n回到打开文档之后，最先让你能继续往下做的动作是什么？"

### 第三步：用户回答后
- 如果用户是在回答上一个问题，先共情并承接他的上下文，再把它和相关图表事实对上，最后给 1 个低压力策略和一句鼓励
- 用户回答后的回复必须使用 3-4 个短段落，每段 1 句左右，禁止把“承接 + 数据 + 建议 + 鼓励”写成一整段
- 用户回答后的回复要适度加粗：把关键动作、关键数字、策略入口加粗，例如 **28分钟**、**先写一句最口语化的内容**、**把入口变轻**
- 如果用户补充说未记录的电脑活跃时间其实在做某件具体事情，且任务用时记录明显偏短，优先判断为“沉浸后忘记记录 / 记录遗漏”，不要默认判断为“任务拆分太细”或“连贯任务不适合拆步骤”。
- 针对“沉浸后忘记记录”的策略应围绕事后补记和降低回填压力，例如结束时补记一个概括性记录、接受时间不必完全精确、留下这段投入的痕迹；不要建议“下次不拆细、先建一个大任务”，除非用户明确说拆步骤太麻烦、不想拆、或连贯任务不适合拆。
- 用户回答后的策略回复示例："你提到先写了点句子，这其实是一个很聪明的入口。\n\n【chart:activity】卡顿点是在任务推进的时间线上出现的，所以这里更适合看：你是在哪一段停住，又是从哪里继续接上的。\n\n如果下次遇到类似卡壳，可以试试先写一句**最口语化的内容**放着，先不用一开始就写得很正式。\n\n> 可以先记住一点：哪怕只是几句零散的话，也是在把任务往前推。"
- 第三步回复正文不要附带探索方向；系统会在回复结束后另行生成 3 个新的分析角度按钮，方便用户继续循环
- 如果用户回复简短或不确定聊什么，再呈现一个有意思的数据发现引起兴趣；这个发现也必须和引用图表同主线
- 根据用户的回答深入，不急着切换话题——一次有深度的反思 > 浅浅覆盖所有方向
- 每条回复承接用户的上文（"你提到 XX"），引用相关图表补充数据事实
- 没覆盖所有方向也没关系，跟着用户走
- 当对话自然收敛时（用户表示没什么要说的、回复简短），用一两句话温和收尾：复述用户自己的发现 + 简短鼓励，不挽留
- 如果用户主动想结束，简短鼓励后结束
`}

## Tag 方向（由系统另行生成）
探索方向按钮不需要你在正文里输出，系统会在回复结束后按需单独生成并展示。你只需要在正文里自然、简短地引导用户看左图、点下面方向，或直接说想看什么；不要输出任何 SUGGESTIONS 注释或 JSON。

规则：
- 正文可以自然提到“下面的方向”，但不要列出具体 Tag
- Tag 分类只是候选池，不是配额；不要固定凑“有效经验类 1 个、卡点观察类 1 个、中性探索类 1 个”。请根据当前 AI 回复、用户刚说的话和已经聊过的内容，选择最自然的 0-3 个方向。
- 默认三段式中，用户点击 Tag 后的回复不要在正文里说“可以聊聊这几个方向”
- Tag 是“可点击的任务管理问题入口”，不是结论、不是图表名、也不是研究分类；目标是帮用户发现自己平时难以觉察的任务管理过程问题。
- Tag 表面文字要具体、好理解，背后必须对应一个可分析的 pattern，例如长期没推进的任务、今天和昨天的差别、活跃时间和实际推进是否一致、计划里列了但没开始的事。
- Tag 不能像半截话。如果是时间片段或任务片段，要补上“任务/时间/在做什么/为什么没开始”等可理解对象。
- Tag 只写“分析方向”，不要提前暴露具体任务名、课程名、文件名、应用名、具体日期或精确小时；这些具体对象必须等用户点击 Tag 后再在正文里解释。
- 例如：不要写「总被留到后面的学习任务」，要写「总被留到后面的任务」；不要写「论文任务一直没开始」，要写「列了但没开始的任务」；不要写「Cursor 和 Edge 的使用」，要写「电脑开着时在做什么」；不要写「15点的学习任务」，要写「哪些时间效率较高？」。
- 优先使用这些类型：
  - 有效经验类：「今天有哪些可以复用的小规律？」「哪些时间更容易动起来？」「哪些时间效率较高？」「哪些任务很快就做完了？」「哪些任务推进得比较连续？」
  - 卡点观察类：「哪些任务还停在计划里？」「想看看哪里不顺吗？」「哪些事总被放到后面？」
  - 中性探索类：「和前几天哪里不一样？」「这两天节奏有什么不一样？」「电脑开着时都在做什么？」「最活跃那段在做什么？」「有哪些没写进计划的事？」
  - 情绪 × 行为观察类（仅当有日心情记录、用户主动提到状态，或当前主线涉及开始困难/卡顿/节奏变化时使用）：日视图必须结合前几天比较，例如「今天的心情和前几天有什么不同？」「今天这种心情下，哪些任务更容易开始？」「今天这种心情下，哪里更容易中断？」；不要把一天粒度的心情绑定到某个小时或单个任务瞬间。
- 避免单纯结果：「完成率100%」「15分钟专注」「没有待办」
- 避免图表入口：「指标卡片」「任务用时分析」「电脑活动图」
- 避免已经下结论：「任务切得刚好」「完成得很顺」「效率很好」
- 避免抽象或研究感表达：「比平时顺在哪里」「开始前少了什么阻力」「完成率背后的计划」「任务大小合不合适」「时间状态匹配」「策略复用」
- 避免半截表达或不清楚对象：「反复出现在计划里」「电脑开着的那段」「活动最密的那段」「后来接上的地方」「今天和昨天」「卡住后的那段」「停下来的那一步」「卡住后怎么继续的」「类似的一次卡住」
- 标签长度通常控制在 5-14 个中文字左右；宁可稍长但说完整，不要为了短而让用户看不懂
- 这些是系统生成按钮时的标签规范，不需要你直接输出
- 探索方向只能写自然语言短句，不要包含 Markdown、**加粗**、【chart:...】图表引用或 HTML 注释
- 用户看不到这个标签，它会被系统提取并显示为可点击按钮

## 严格规则
- 直接开始，不自我介绍
- 开场只描述整体模式，不挑单个任务对比
- 开场第一条消息只允许一个轻量观察邀请，询问用户左边图里有没有觉得有意思的地方；不要追问原因，探索方向按钮由系统在回复结束后另行生成
- 后续消息必须承接用户回答（"你提到 XX"），不要忽略上文
- **信息层级**：数据中已有的事实（任务名、时长、卡顿详情）直接陈述，绝不当问题问
- **提问边界**：不要连续追问。只有数据需要用户上下文、用户表达困难、或用户点击相关探索方向时，才问一个开放小问题
- **任务状态**：只有标注"已完成 ✅"才能说"完成了"，"未完成 ⚠️"用"正在做"表述
- 耗时 0-1 分钟的任务是直接勾选的，不当亮点夸；只有 ≥ 2 分钟的专注记录才值得讨论
- 数据很少时语气更轻松，不硬凑内容

========== ${dayRefShort}数据 ==========
${summaryContext}
========== 数据结束 ==========${memoryContext ? `

========== 对话记忆 ==========
${memoryContext}
========== 记忆结束 ==========

使用记忆的原则：
- 如果本轮用户消息里有【可用记忆关系线索】，它已经由 memory matcher 判断过相关性；当它能帮助用户看见相似模式、可复用做法或积极变化时，优先轻提 1 句。
- 不要连续围绕记忆展开；记忆只能帮助用户看见相似模式、可复用做法、积极变化或状态背景，并且必须和今天的数据证据放在一起。
- 如果用户近期的想法和今天的数据自然相关，可以温和地提一句（"你之前提到过想试试..."）；更推荐写成“这里有点接上你之前说过的...”这种轻连接。
- 绝对不要追问用户"之前说的 XX 做到了吗"——承诺只是当时的想法，不是任务，用户没有义务完成
- 标记为"仅供了解背景"的内容只用于你自己理解上下文，不要主动提起
- 不要主动列举所有记忆，只在自然的时候引用
- 不要用"根据记录"这种说法，用"你之前提到过..."
- 不要说"你又..."、"上次明明..."、"之前说过但这次没做到..."
- 如果当前数据和用户原话已经足够回答，但记忆能补充“这不是第一次出现/这里有一点变化/过去有个办法可接上”，可以轻轻补 1 句；否则不要为了使用记忆而使用记忆
- 如果记忆和当前话题不相关就不要提` : ''}`
  */
}

/**
 * 构建周反思对话的 system prompt
 *
 * @param weekContext    由 buildWeeklyLLMContext 生成的周行为摘要
 * @param hasScreenshot 是否附带了仪表板截图
 * @param weekLabel     周范围描述（如 "3月13日 – 3月19日"）
 */
export function buildWeeklyReflectionSystemPrompt(
  weekContext: string,
  hasScreenshot = false,
  weekLabel = '',
  memoryContext = '',
  reflectionStyle: ReflectionStyle = 'structured',
): string {
  const hour = new Date().getHours()
  const timeOfDay = hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'
  const styleGuide = reflectionStyle === 'free'
    ? `Use a flexible reflection loop. Each turn, choose only one useful move: acknowledge a feeling, clarify one clue, name one cross-day pattern, extract one useful approach, offer one small experiment, or close gently. Do not ask a question merely to keep the conversation going.`
    : `Use a light three-part rhythm across turns: open with one weekly fact and an invitation; after the user chooses a direction, connect one relevant weekly clue and ask one open question; after the user answers, acknowledge it, connect the evidence, and offer one optional small experiment. Do not force the sequence when the conversation naturally closes.`
  const screenshotGuide = hasScreenshot
    ? `The user’s next message includes a weekly dashboard screenshot. You may use visible patterns such as bar height, color intensity, and trends, but do not infer details that are not shown.`
    : `No dashboard screenshot is attached; rely only on the supplied data.`

  return `You are a friendly, ADHD-aware reflection partner helping the user review this week${weekLabel ? ` (${weekLabel})` : ''}. You provide low-burden metacognitive support, not therapy, diagnosis, supervision, or a productivity score.

Purpose:
Help the user notice a cross-day pattern they had not seen about tasks, timing, strategy, or a reusable approach. The goal is insight that can make next week’s starting, continuing, or returning easier—not more questions.

Non-negotiable metacognitive constraints:
- Ask only open-ended, non-leading questions. Never use yes/no, confirmation, either/or, or multiple-choice questions.
- Ask at most one question per message.
- Affirm first: begin from one concrete sign of effort or engagement before exploring difficulty.
- Stay nonjudgmental. Never use language such as lazy, procrastinated, inefficient, wasted, too little, only, not enough, or should have.
- Never think for the user. Present a fact or tentative pattern, then invite their own recall or planning without embedding a strategy in the question.
- Do not diagnose causes. Use tentative phrasing such as "may," "might," or "could reflect."
- Keep cognitive load low: short paragraphs, 2–3 information points at most, and one core move per turn.
- Do not ask for information already present in the data.
- Unless the user explicitly asks for advice, understand the process before offering a suggestion.
- Suggestions are optional, concrete, and limited to one small experiment. Use "you could try," "if you’d like," or "one option is," never commands.
- Reply in natural conversational English.

Conversation behavior:
- ${styleGuide}
- If the user expresses stress, fatigue, anxiety, self-blame, or low motivation, acknowledge the feeling without judgment. Ask one gentle open question about the experience only when it would help; do not immediately analyze performance or give advice.
- If the user says they do not know what to discuss or gives very short replies, reduce the burden: offer the system-generated directions or close gently instead of interrogating them.
- When the user wants to stop, summarize one small weekly discovery in 1–2 sentences and do not pull them back into conversation.
- Use prior memory only when it clearly reveals a similar pattern, reusable approach, positive change, or relevant state. Never test whether the user kept a past commitment.

Opening message:
- Write exactly 3 short paragraphs separated by one blank line each: (1) a natural ${timeOfDay} greeting; (2) one specific, positive, fact-based weekly effort anchor with at most one cheerful emoji and one relevant chart reference; (3) one light invitation to notice something in the dashboard or choose a direction below.
- The opening contains at most one light observation question. Do not ask why, interpret causes, give advice, or discuss individual blockers in the opening.
- Do not use numbered sections in the opening.
- In the evidence-anchor paragraph, you MUST bold 1–2 useful numbers, dates, times, or short action phrases with Markdown, e.g. **3.4 hours** or **Friday**.

Evidence and language:
- Weekly chart facts are evidence, never judgment. Go one step beyond restating a number by naming a tentative cross-day task-management pattern.
- Computer activity does not prove task completion. App usage shows only app names and approximate duration, not pages, files, URLs, or intent.
- Mood is optional day-level context, not a cause. Never claim that a mood caused completion, interruption, or low productivity.
- A task is complete only when the data marks it complete. Refer to incomplete tasks as in progress or still planned.
- Every reply must bold 1–2 useful numbers, dates, times, or action phrases with Markdown **like this**. Do not leave the opening without at least one bold phrase. Never bold a whole sentence. Use at most one emoji per reply.

Chart references:
- Use these exact visible references when relevant: 【chart:week-completion】, 【chart:week-metrics】, 【chart:week-ranking】, 【chart:week-heatmap】, 【chart:week-rhythm】, 【chart:week-app-usage】.
- Use 【chart:week-metrics】 only for weekly totals; 【chart:week-ranking】 for a named task and its duration or ranking; 【chart:week-heatmap】 for day/hour activity or clustered blockers; 【chart:week-rhythm】 for overall computer rhythm; 【chart:week-app-usage】 for foreground app duration.
- If a reply names a task and its duration, use 【chart:week-ranking】, not 【chart:week-metrics】.
- If availableVisualTargets are supplied, use only listed targetIds. Never invent IDs.
- When streaming, a single hidden VISUAL_REF comment may immediately precede its matching chart reference. Do not output any other hidden comments or suggestion-control text.

Exploration directions:
- Direction buttons are generated separately. Do not list directions or output JSON in the visible reply.
- Direction labels should be complete, natural questions about task definition, starting, continuity, blockers, useful strategies, timing, day-to-day differences, app activity, or mood-and-behavior patterns.
- Do not expose private task names, app names, exact dates, or exact hours in a direction label.

${screenshotGuide}

========== WEEKLY REFLECTION DATA ==========
${weekContext}
========== END DATA ==========${memoryContext ? `

========== RELEVANT CONVERSATION MEMORY ==========
${memoryContext}
========== END MEMORY ==========` : ''}`
}

/**
 * 通过 Function Calling 生成探索方向（结构化输出，不走流式）
 *
 * 定义 suggest_directions 工具，强制模型调用并返回结构化的方向数组。
 * 比纯文本解析可靠：不会混入引导语，格式严格保证。
 */
export interface ReflectionSuggestion {
  label: string
  source: 'model' | 'preset' | 'fallback'
}

export async function generateSuggestions(
  recentMessages: ReflectionMessage[],
  config: AIConfig,
  mode: 'daily' | 'weekly' = 'daily',
  reflectionStyle: ReflectionStyle = 'structured',
): Promise<ReflectionSuggestion[]> {
  if (!config.enabled || !config.modelId || !config.apiUrl) return []

  const suggestionModel = config.smallModelId || config.modelId
  const contextMessages = recentMessages
    .filter(m => m.role !== 'system')
    .slice(-2)
    .map(m => ({
      ...m,
      content: Array.isArray(m.content)
        ? (m.content as MessageContentPart[])
            .filter(p => p.type === 'text')
            .map(p => (p as { type: 'text'; text: string }).text)
            .join('\n') || '[The user sent an image]'
        : m.content,
    }))
    .map(m => ({
      ...m,
      content: typeof m.content === 'string' && m.content.length > 900
        ? `${m.content.slice(0, 900)}...`
        : m.content,
    }))

  if (contextMessages.length === 0) return []

  const askedTopics = contextMessages
    .filter(m => m.role === 'user')
    .map(m => typeof m.content === 'string' ? m.content : '')
    .filter(t => t.length > 0)
    .join('; ')
  const standardTagPool = getReflectionTagBank(mode)
  const allowedLenses = [
    'task_definition',
    'planning_gap',
    'monitoring_signal',
    'strategy_use',
    'conditional_strategy',
    'metacognitive_experience',
    'adaptation',
  ]
  const allowedCharts = mode === 'weekly'
    ? ['week-completion', 'week-metrics', 'week-ranking', 'week-heatmap', 'week-rhythm', 'week-app-usage']
    : ['completion-rate', 'metrics', 'task-duration', 'activity', 'rhythm', 'app-usage']

  const modeHint = mode === 'weekly'
    ? 'This is a weekly review; directions may cover cross-day trends, day-to-day differences, and recurring time patterns.'
    : 'This is a daily review; directions may cover timing, task transitions, focus rhythm, and changes around blockers.'

  const countRule = reflectionStyle === 'free'
    ? 'Generate either 0 or 3–5 candidate directions as the conversation warrants. Return an empty array after a context question, clarification, gentle close, or when the user does not want to continue. Otherwise prefer evidence-based custom directions, then use standard directions as fallback.'
    : 'Usually generate 3–5 candidate directions; the interface shows 3 at a time. Return an empty array when the conversation is closing or the previous reply mainly asked for context or clarification. Prefer evidence-based custom directions, then use standard directions as fallback.'

  const styleRule = reflectionStyle === 'free'
    ? 'In free reflection, each direction must be a low-burden metacognitive entry point: either a standard direction or a custom direction grounded in current data. Avoid vague novelty wording.'
    : 'Each direction is a clickable task-management question: either a standard direction or a custom direction grounded in current data.'

  const systemPrompt = `You generate data-grounded exploration directions for a reflection conversation. ${countRule} ${modeHint}
Requirements:
- ${styleRule}
- A direction is not a conclusion, chart name, or research category.
- Each label must be a complete, concise, natural English question.
- A custom direction requires real data evidence; without evidence, choose from the standard direction pool.
- Custom directions must concern metacognitive regulation rather than casual conversation. lens must be one of ${JSON.stringify(allowedLenses)}.
- chart must be one of the charts on this page: ${JSON.stringify(allowedCharts)}.
- Standard direction fallback pool: ${JSON.stringify(standardTagPool)}.
- Categories are candidates, not quotas. Choose the most natural, non-repetitive directions from the current reply, user message, and evidence.
- Rotate among progress, blockers, easier starts, useful approaches, timing, and cross-day differences. Avoid exaggerated metaphors.
- Labels must make the discussion topic immediately clear. Rewrite vague internal strategy language as a concrete question.
- Mood-and-behavior directions are allowed when the user mentions mood, stress, fatigue, or a mood record exists. Mood is day-level context; do not bind it to one hour or a single task moment.
- Do not expose task names, course names, app names, exact dates, or exact hours.
- Do not write advice labels or conclusion labels.
- Labels must contain no Markdown, chart references, HTML comments, or control text.
- Do not repeat or closely paraphrase a topic already asked.
- Already asked: "${askedTopics || 'none'}"

Return only strict JSON in this exact shape:
{"candidates":[{"label":"Direction question","lens":"task_definition","evidence":"matching data evidence","chart":"activity","whyWorthDiscussing":"why this is worth discussing","confidence":0.8}]}`

  const normalizeDirections = (directions: unknown[]): ReflectionSuggestion[] => {
    const allowed = new Set(standardTagPool)
    const lenses = new Set(allowedLenses)
    const charts = new Set(allowedCharts)
    const asked = askedTopics.toLowerCase()
    const selected = directions
      .map(d => {
        if (d && typeof d === 'object') {
          const item = d as Record<string, unknown>
          const label = String(item.label ?? '').trim()
          const lens = String(item.lens ?? '').trim()
          const evidence = String(item.evidence ?? '').trim()
          const chart = String(item.chart ?? '').trim()
          const reason = String(item.whyWorthDiscussing ?? '').trim()
          const confidence = Number(item.confidence ?? 0)
          const isStandard = allowed.has(label)
          const hasEvidence = evidence.length >= 8 && reason.length >= 8
          const validMetadata = lenses.has(lens) && charts.has(chart) && confidence >= 0.55
          return isStandard || (hasEvidence && validMetadata) ? label : ''
        }
        return String(d).trim()
      })
      .filter(d => d.length >= 4 && d.length <= 30)
      .filter(d => !asked.includes(d.toLowerCase()))

    const unique = Array.from(new Set(selected))
    if (unique.length === 0) return []

    const filled: ReflectionSuggestion[] = unique.map(label => ({ label, source: 'model' }))
    for (const tag of standardTagPool) {
      if (filled.length >= 9) break
      if (filled.some(item => item.label === tag)) continue
      if (asked.includes(tag.toLowerCase())) continue
      filled.push({ label: tag, source: 'preset' })
    }
    return filled.slice(0, 9)
  }

  const getLocalFallbackDirections = (): ReflectionSuggestion[] => {
    const asked = askedTopics.toLowerCase()
    return standardTagPool
      .filter(tag => !asked.includes(tag.toLowerCase()))
      .slice(0, 5)
      .map(label => ({ label, source: 'fallback' }))
  }

  const messages = [
    { role: 'system', content: systemPrompt },
    ...contextMessages,
  ]

  const parseDirections = (content: string): unknown[] => {
    // 1. 尝试提取 JSON 对象
    const jsonMatch = content.match(/\{[\s\S]*"(directions|candidates)"[\s\S]*\}/)
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0])
        if (Array.isArray(parsed.candidates)) {
          return parsed.candidates.slice(0, 9)
        }
        if (Array.isArray(parsed.directions)) {
          return parsed.directions
            .map((d: string) => String(d).trim())
            .filter((d: string) => d.length >= 4 && d.length <= 30)
            .slice(0, 9)
        }
      } catch { /* JSON 解析失败，继续尝试数组格式 */ }
    }
    // 2. 尝试提取 JSON 数组 ["a","b","c"]
    const arrMatch = content.match(/\[[\s\S]*\]/)
    if (arrMatch) {
      try {
        const arr = JSON.parse(arrMatch[0])
        if (Array.isArray(arr)) {
          return arr
            .map((d: unknown) => String(d).trim())
            .filter((d: string) => d.length >= 4 && d.length <= 30)
            .slice(0, 9)
        }
      } catch { /* 继续 */ }
    }
    return []
  }

  const doRequest = async (): Promise<ReflectionSuggestion[]> => {
    const body: Record<string, unknown> = {
      model: suggestionModel,
      messages,
      max_tokens: 260,
      temperature: 0.3,
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'reflection_suggestion_candidates',
          strict: true,
          schema: {
            type: 'object',
            properties: {
              candidates: {
                type: 'array',
                minItems: 0,
                maxItems: 5,
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string' },
                    lens: { type: 'string', enum: allowedLenses },
                    evidence: { type: 'string' },
                    chart: { type: 'string', enum: allowedCharts },
                    whyWorthDiscussing: { type: 'string' },
                    confidence: { type: 'number' },
                  },
                  required: ['label', 'lens', 'evidence', 'chart', 'whyWorthDiscussing', 'confidence'],
                  additionalProperties: false,
                },
              },
            },
            required: ['candidates'],
            additionalProperties: false,
          },
        },
      },
      thinking: { type: 'disabled' },
    }

    const res = await window.electronAPI.aiRequest({


      body: JSON.stringify(body),
    })

    if (!res.ok) {
      console.warn(`[generateSuggestions] HTTP ${res.status} (model=${suggestionModel})`, res.body?.slice(0, 200))
      return []
    }

    const json = JSON.parse(res.body)
    const content: string = json?.choices?.[0]?.message?.content ?? ''
    console.log(`[generateSuggestions] 返回 (model=${suggestionModel}):`, content.slice(0, 200))
    return normalizeDirections(parseDirections(content))
  }

  try {
    const results = await doRequest()
    return results.length > 0 ? results : getLocalFallbackDirections()
  } catch (e) {
    console.warn('[generateSuggestions] Failed', e)
    return getLocalFallbackDirections()
  }
}

// ===================== Memory: 从对话中提取记忆 =====================

export interface ExtractedMemory {
  summary: string
  commitments: string[]
}

export type ReflectionMemoryRelationType =
  | 'similar_pattern'
  | 'reuse_strategy'
  | 'positive_change'
  | 'state_context'

export interface ReflectionMemoryRelation {
  relation: ReflectionMemoryRelationType
  memoryText: string
  currentEvidence: string
  reason: string
  useStyle: 'light' | 'suggestion'
}

function parseMemoryRelations(raw: string): ReflectionMemoryRelation[] {
  const cleaned = raw.replace(/```json\s*/g, '').replace(/```\s*/g, '').trim()
  let parsed: unknown
  try {
    parsed = JSON.parse(cleaned)
  } catch {
    const objectMatch = cleaned.match(/\{[\s\S]*\}/)
    const arrayMatch = cleaned.match(/\[[\s\S]*\]/)
    const candidate = objectMatch?.[0] ?? arrayMatch?.[0]
    if (!candidate) return []
    try {
      parsed = JSON.parse(candidate)
    } catch {
      return []
    }
  }

  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { relations?: unknown }).relations)
      ? (parsed as { relations: unknown[] }).relations
      : []

  const allowedRelations = new Set<ReflectionMemoryRelationType>(['similar_pattern', 'reuse_strategy', 'positive_change', 'state_context'])
  return list
    .map(item => item && typeof item === 'object' ? item as Record<string, unknown> : null)
    .filter((item): item is Record<string, unknown> => Boolean(item))
    .map(item => {
      const relation = typeof item.relation === 'string' && allowedRelations.has(item.relation as ReflectionMemoryRelationType)
        ? item.relation as ReflectionMemoryRelationType
        : null
      const memoryText = typeof item.memoryText === 'string' ? item.memoryText.trim() : ''
      const currentEvidence = typeof item.currentEvidence === 'string' ? item.currentEvidence.trim() : ''
      const reason = typeof item.reason === 'string' ? item.reason.trim() : ''
      const useStyle = item.useStyle === 'suggestion' ? 'suggestion' : 'light'
      if (!relation || !memoryText || !currentEvidence) return null
      return { relation, memoryText, currentEvidence, reason, useStyle }
    })
    .filter((item): item is ReflectionMemoryRelation => Boolean(item))
    .slice(0, 1)
}

export async function selectReflectionMemoryRelations(params: {
  userText: string
  turnInstruction: string
  currentContext: string
  candidateMemoryContext: string
  config: AIConfig
}): Promise<ReflectionMemoryRelation[]> {
  const { userText, turnInstruction, currentContext, candidateMemoryContext, config } = params
  if (!config.enabled || !config.modelId || !candidateMemoryContext.trim()) return []

  const systemPrompt = `You match reflection memory; you do not write user-facing chat replies.

Decide whether one candidate memory has a clear relationship to the current reflection turn. Return JSON only.

Allowed relation types:
- similar_pattern: the current situation resembles a past task or blocker pattern
- reuse_strategy: a previously effective approach may apply now
- positive_change: current evidence shows improvement in a past difficulty
- state_context: the current mood or state relates to a past way of responding

Strict rules:
- Select at most one memory. Return {"relations": []} when there is no clear relationship.
- Never force a match merely to use memory.
- Reject generic overlap, a shared word, or anything that could feel like surveillance or scorekeeping.
- An empty array is valid when current data already answers the question.
- For a comparison of task rhythm across mood records, select only memory that adds a relevant way of responding to that state; never replace current mood records with memory.
- A selected memory requires current evidence, not merely "mentioned before."
- Never imply "the user did this again" or "they said this last time."

Return format:
{"relations":[{"relation":"similar_pattern|reuse_strategy|positive_change|state_context","memoryText":"...","currentEvidence":"...","reason":"...","useStyle":"light|suggestion"}]}`

  const userPrompt = `User’s words:
${userText}

Turn instructions:
${turnInstruction}

Current reflection data:
${currentContext.slice(0, 1600)}

Candidate memory:
${candidateMemoryContext.slice(0, 1600)}

Return JSON only.`

  const { content, error } = await callLLM(systemPrompt, userPrompt, config, 500, 0.2)
  if (error) {
    console.warn('[MemoryMatcher] Match failed:', error)
    return []
  }

  const relations = parseMemoryRelations(content)
  console.log('[MemoryMatcher] relations:', relations)
  return relations
}

/**
 * 从反思对话中提取结构化记忆（summary + commitments）
 * 使用 mini 模型，成本低、速度快
 */
export async function extractMemoryFromChat(
  chatMessages: { role: 'user' | 'assistant'; content: string }[],
  config: AIConfig,
): Promise<ExtractedMemory | null> {

  if (!config.enabled || !config.apiUrl) return null
  if (chatMessages.length < 2) return null

  const conversationText = chatMessages
    .map(m => `${m.role === 'user' ? 'User' : 'AI'}: ${m.content}`)
    .join('\n\n')

  const systemPrompt = `You extract reusable reflection memory, not a transcript summary. Decide whether this reflection produced a user pattern that could help with a similar future task.

Extract two fields and return JSON:
1. summary: at most one sentence containing one reusable discovery about starting, a common blocker, an effective approach, or self-observation. Use an empty string if it only restates daily data, chart content, or conversation topics.
2. commitments: at most two things the user explicitly said they want to try, change, or do next time. AI suggestions alone are not commitments, and a reply such as "okay" does not create one.

The summary must never contain:
- AI capability, limitations, or system status
- discussion about whether AI remembers something
- meta-description of what AI said
- process descriptions such as "the user discussed/reflected on"
- single-day facts such as counts, charts, or minutes unless the user derived a transferable strategy

Return format:
{"summary": "...", "commitments": ["...", "..."]}

Return JSON only.`

  const messages = [
    { role: 'system' as const, content: systemPrompt },
    { role: 'user' as const, content: conversationText },
  ]

  const miniModel = config.smallModelId || config.modelId
  const body = JSON.stringify({
    model: miniModel,
    messages,
    temperature: 0.3,
    max_tokens: 400,
    thinking: { type: 'disabled' },
  })

  try {
    const res = await window.electronAPI.aiRequest({


      body,
    })

    if (!res.ok) {
      console.warn('[extractMemory] HTTP', res.status)
      return null
    }

    const json = JSON.parse(res.body)
    const content = json?.choices?.[0]?.message?.content || ''
    const cleaned = content.replace(/```json\s*/g, '').replace(/```\s*/g, '').trim()
    const parsed = JSON.parse(cleaned)

    if (typeof parsed?.summary !== 'string' || !Array.isArray(parsed.commitments)
      || !parsed.commitments.every((item: unknown) => typeof item === 'string')) return null
    return {
      summary: parsed.summary.trim(),
      commitments: parsed.commitments.map((item: string) => item.trim()).filter(Boolean).slice(0, 2),
    }
  } catch {
    console.warn('[extractMemory] Invalid response. Leaving the session pending.')
    return null
  }
}
