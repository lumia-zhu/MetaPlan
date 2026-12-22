/**
 * WidgetView —— 阶段2：Dynamic Bar（执行与单步接力）
 *
 * 五种阶段：
 *   executing  – 正在执行微任务：任务名 + 计时 + [✓完成] + [🆘卡住了]
 *   relay      – 微任务完成后展开：输入下一步 + AI筹码 + [继续] + [🚀直接做]
 *   stuck_a    – 急救状态A：LLM 提示 + 卡点预测筹码 + 自由输入
 *   stuck_b    – 急救状态B：AI 急救对话 + 继续任务
 *   flow       – 心流模式：只显示宏观任务名 + 计时 + [✓完成]
 *
 * 窗口尺寸：
 *   executing / quick → 560×52（低干扰横向薄条）
 *   relay            → 380×232（展开）
 *   stuck_a / stuck_b→ 380×304/460（急救面板）
 */

import { useState, useEffect, useRef } from 'react'
import type { Task } from '../types'
import type { AIConfig, MicroActionChip, StuckChatContext, StuckChatMessage, StuckProductivityContext } from '../services/ai'
import { previousStuckReasons, STUCK_COMMON_REASONS, type StuckInputSource } from '../services/stuck-reasons'
import { chatStuckSupportStream, buildStuckHint, classifyStuckReason, classifyStuckResponseMode } from '../services/ai'
import type { ActivityRecord } from './ActivityHeatmap'
import { aiCache } from '../services/ai-cache'
import { tracker } from '../services/tracker'
import { buildDailySummary, type TrackEvent } from '../services/tracker'
import { loadMemory, recordStuckReason } from '../services/memory-manager'
import { triggerEffect } from '../effects'
import AILoadingTips from './AILoadingTips'
import { getToday } from '../hooks/useDateNavigation'
import { displayAppName, shouldShowAppName } from '../utils/app-names'

function TruncatedTextTooltip({
  text,
  className,
  prefix,
}: {
  text: string
  className: string
  prefix?: string
}) {
  return (
    <span className="no-drag inline-flex min-w-0">
      <span className={className} title={text}>
        {prefix}{text}
      </span>
    </span>
  )
}

// ===================== 常量 =====================

const BAR_W_PANEL = 620
const BAR_W_EXECUTING = 600
const BAR_H_THIN = 66
const BAR_H_RELAY = 280
const BAR_H_STUCK = 340
const BAR_H_STUCK_CHAT = 460
const BAR_H_FIRST_STEP = 52  // 简化模式：横向低干扰任务条
const BAR_H_SUBTASK_PANEL = 220
const STUCK_APP_CONTEXT_WINDOW_MS = 90_000
const STUCK_APP_CONTEXT_TIMEOUT_MS = 200
const STUCK_APP_CONTEXT_MIN_PRIMARY_SHARE = 0.5

// ★ Feature Flag：关闭逐步拆解（relay 循环），简化为"理解 → 第一步 → 完成 → 退出"
// 设为 true 可恢复完整的 step-by-step 接力模式
export const ENABLE_STEP_BY_STEP = false

/** 完成这一步的鼓励语池 */
const STEP_DONE_MESSAGES = [
  'First step done! 🦉✨',
  'A small step, real progress 🌟',
  'You have momentum now 🔥',
  'You are up and running 🧠🏃',
  'You really got started! 🎉',
  'The first piece is in place 🧱',
  'That moved the task forward 👾',
  'The progress bar just moved 📋',
  'Nice work getting started 😎',
  'One step further ✨',
]

/** 完成主任务的鼓励语池 */
const TASK_DONE_MESSAGES = [
  'Task complete! 👾⚔️',
  'Done—one more for today 🦉👏',
  'That satisfying done feeling ✨',
  'Today’s task star is yours ⭐',
  'Complete! A little brighter 🌌',
  'This task is officially off duty 🏠',
  'Great—you sent that task on its way 📦',
  'Task done. A sip of water sounds good 🥤',
  'You did it—really! 🎊',
  'You made it. Remember this 🌟',
]


// ===================== 类型 =====================

export interface FocusSession {
  sessionId: string           // 本次专注会话唯一 ID（用于关联所有事件）
  taskId: string
  taskTitle: string
  currentMicroTask: string
  startTime: number          // 当前微任务开始时间戳（ms）—— 用于分析、埋点
  sessionStartTime: number   // ★ 整个会话的开始时间戳 —— 用于显示计时器，不因 stuck/relay/flow 切换而重置
  isFlowMode: boolean        // 用户已进入心流
  phase: 'executing' | 'relay' | 'stuck_a' | 'stuck_b'
  microHistory: string[]     // 已完成微任务列表
  // ---- 子任务导航 ----
  currentSubtaskId?: string       // 当前正在做的子任务 ID
  currentSubtaskTitle?: string    // 当前正在做的子任务标题
  isSubtaskTransition?: boolean   // true = 刚切到新子任务，relay 显示子任务入口提示
  allSubtasksDone?: boolean       // true = 所有子任务完成，提供宏观任务完成选项
  // ---- 快速专注模式 ----
  isQuickFocus?: boolean          // true = 一键专注模式，无绑定任务，结束时再填写任务名称
  // ---- AI 第一步提示（非强制，仅展示） ----
  firstStepHint?: string          // FocusFlow 中确认的第一步，在任务结构视图中作为提示行显示
  // ---- 暂停恢复累计时间 ----
  elapsedOffset?: number          // 暂停→恢复后，之前已累计的秒数（仅用于计时器显示连续性，不影响埋点）
}

/** 快速专注模式下的薄条高度 */
const BAR_H_QUICK = 52

interface WidgetViewProps {
  tasks: Task[]
  session: FocusSession | null     // null = 旧的普通小组件模式
  aiConfig: AIConfig
  preferredName?: string
  focusTaskId?: string | null
  onToggle: (id: string) => void
  onExit: () => void
  // 阶段2 回调
  onMicroComplete: () => void            // 微任务完成
  onNextMicro: (micro: string) => void   // 继续接力（输入下一步）
  onEnterFlow: () => void                // 进入心流
  onTaskDone: () => void                 // 整个任务完成（心流模式 ✓）
  onStuck: () => void                    // 进入卡住状态A
  onStuckToB: () => void                 // 状态A→B：提交了卡点原因
  onResume: (newMicro: string) => void   // 急救完成，用新微任务重启
  onSubtaskDone: () => void              // 当前子任务搞定，切到下一个
  onPause: () => void                    // 暂停当前任务，切到别的事
  // ★ 简化模式：任务结构视图回调
  onWidgetSubtaskToggle?: (subtaskId: string) => void  // 勾选/取消子任务
}

// ===================== 主组件 =====================

export default function WidgetView({
  tasks, session, aiConfig, preferredName, focusTaskId,
  onToggle, onExit,
  onMicroComplete, onNextMicro, onEnterFlow, onTaskDone,
  onStuck, onStuckToB, onResume, onSubtaskDone, onPause,
  onWidgetSubtaskToggle,
}: WidgetViewProps) {
  const greetingName = preferredName?.trim()

  // 如果没有 session → 走旧的普通小组件模式
  if (!session) {
    return <LegacyWidget tasks={tasks} focusTaskId={focusTaskId} onToggle={onToggle} onExit={onExit} />
  }

  // ★ 快速专注模式：简化 widget，只显示计时器和完成按钮
  if (session.isQuickFocus) {
    return (
      <QuickFocusWidget
        session={session}
        onTaskDone={onTaskDone}
        onExit={onExit}
      />
    )
  }

  // ★ 简化模式：从 tasks 中获取当前任务的子任务（任务结构视图用）
  const currentTask = tasks.find(t => t.id === session.taskId)
  const taskSubtasks = currentTask?.subtasks ?? []

  // 有 session → 进入专注执行模式
  return (
    <FocusDynamicBar
      session={session}
      aiConfig={aiConfig}
      preferredName={greetingName}
      todayTasks={tasks}
      taskSubtasks={taskSubtasks}
      onMicroComplete={onMicroComplete}
      onNextMicro={onNextMicro}
      onEnterFlow={onEnterFlow}
      onTaskDone={onTaskDone}
      onStuck={onStuck}
      onStuckToB={onStuckToB}
      onResume={onResume}
      onSubtaskDone={onSubtaskDone}
      onExit={onExit}
      onPause={onPause}
      onWidgetSubtaskToggle={onWidgetSubtaskToggle}
    />
  )
}

// ===================== FocusDynamicBar =====================

interface FocusDynamicBarProps {
  session: FocusSession
  aiConfig: AIConfig
  preferredName?: string
  todayTasks: Task[]
  taskSubtasks: Array<{ id: string; title: string; completed: boolean }>
  onMicroComplete: () => void
  onNextMicro: (micro: string) => void
  onEnterFlow: () => void
  onTaskDone: () => void
  onStuck: () => void
  onStuckToB: () => void
  onResume: (newMicro: string) => void
  onSubtaskDone: () => void
  onExit: () => void
  onPause: () => void
  onWidgetSubtaskToggle?: (subtaskId: string) => void
}

function FocusDynamicBar({
  session, aiConfig, preferredName, todayTasks, taskSubtasks,
  onMicroComplete, onNextMicro, onEnterFlow, onTaskDone,
  onStuck, onStuckToB, onResume, onSubtaskDone, onExit, onPause,
  onWidgetSubtaskToggle,
}: FocusDynamicBarProps) {
  const greetingName = preferredName?.trim()
  const {
    taskId, phase, isFlowMode, currentMicroTask, taskTitle, startTime,
    currentSubtaskId, currentSubtaskTitle, isSubtaskTransition, allSubtasksDone,
  } = session

  // ---- 计时器（精确到秒）----
  // ★ 使用 sessionStartTime 作为计时基准 —— 不因 stuck/relay/flow 切换而重置
  // 向后兼容：如果旧 session 没有 sessionStartTime，则 fallback 到 startTime
  const timerBase = session.sessionStartTime || startTime
  const offset = session.elapsedOffset || 0  // 暂停→恢复后累计的历史秒数
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const tick = () => setElapsed(Math.floor((Date.now() - timerBase) / 1000) + offset)
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [timerBase, offset])

  const minutes = Math.floor(elapsed / 60)
  const seconds = elapsed % 60
  const timeStr = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`

  // ---- 接力输入 ----
  const [nextMicro, setNextMicro] = useState('')
  const [chips, setChips] = useState<MicroActionChip[]>([])
  const [loadingChips, setLoadingChips] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const relayPanelRef = useRef<HTMLDivElement>(null)  // 用于测量 relay 面板真实内容高度
  const taskStructurePanelRef = useRef<HTMLDivElement>(null)  // 用于测量任务结构面板高度
  const [subtaskPanelOpen, setSubtaskPanelOpen] = useState(false)
  const [lastTouchedSubtaskId, setLastTouchedSubtaskId] = useState<string | null>(null)

  // ---- 急救面板状态 ----
  const [stuckChips, setStuckChips] = useState<string[]>([])
  const [stuckInputSource, setStuckInputSource] = useState<StuckInputSource>('self')
  const [stuckInput, setStuckInput] = useState('')
  const stuckInputRef = useRef<HTMLTextAreaElement>(null)

  // ---- 卡住急救对话状态 ----
  const [stuckReason, setStuckReason] = useState('')
  const [stuckMessages, setStuckMessages] = useState<StuckChatMessage[]>([])
  const [stuckChatContext, setStuckChatContext] = useState<StuckChatContext | null>(null)
  const [stuckChatInput, setStuckChatInput] = useState('')
  const [loadingStuckChat, setLoadingStuckChat] = useState(false)
  const [streamingStuckChat, setStreamingStuckChat] = useState(false)
  const [stuckChatError, setStuckChatError] = useState('')
  const stuckConversationIdRef = useRef<string>('')
  const stuckChatStartedAtRef = useRef<number>(0)
  const stuckChatEndedRef = useRef(false)
  const stuckChatInputRef = useRef<HTMLTextAreaElement>(null)
  const stuckMessagesEndRef = useRef<HTMLDivElement>(null)
  const stuckStreamCleanupRef = useRef<(() => void) | null>(null)
  const isStuckChatBusy = loadingStuckChat || streamingStuckChat

  const completedSubtaskCount = taskSubtasks.filter(subtask => subtask.completed).length
  const lastTouchedSubtask = lastTouchedSubtaskId
    ? taskSubtasks.find(subtask => subtask.id === lastTouchedSubtaskId)
    : undefined
  const firstIncompleteSubtask = taskSubtasks.find(subtask => !subtask.completed)
  const previewSubtask = lastTouchedSubtask && !lastTouchedSubtask.completed
    ? lastTouchedSubtask
    : firstIncompleteSubtask ?? taskSubtasks[taskSubtasks.length - 1]
  const previewSubtaskText = taskSubtasks.length === 0
    ? session.firstStepHint
    : completedSubtaskCount === taskSubtasks.length
      ? 'Checklist complete'
      : previewSubtask?.title

  useEffect(() => {
    return () => {
      stuckStreamCleanupRef.current?.()
    }
  }, [])

  useEffect(() => {
    if (taskSubtasks.length === 0) {
      setSubtaskPanelOpen(false)
      setLastTouchedSubtaskId(null)
      return
    }
    if (lastTouchedSubtaskId && !taskSubtasks.some(subtask => subtask.id === lastTouchedSubtaskId)) {
      setLastTouchedSubtaskId(null)
    }
  }, [taskId, taskSubtasks, lastTouchedSubtaskId])

  // ---- ★ Workaround: Windows 下 Chromium 拖拽区域缓存 bug ----
  // 窗口 resize 后 -webkit-app-region 命中区域不会自动重算，
  // 主进程 resize 后会发 'widget:refreshDrag'，这里通过切换 CSS 强制刷新。
  useEffect(() => {
    const refresh = (): void => {
      document.body.style.setProperty('-webkit-app-region', 'no-drag')
      requestAnimationFrame(() => {
        document.body.style.removeProperty('-webkit-app-region')
      })
    }
    window.electronAPI?.onRefreshDrag?.(refresh)
    return () => {
      window.electronAPI?.offRefreshDrag?.(refresh)
    }
  }, [])

  // ---- ★ 执行阶段：静默预加载 relay 接力建议 ----
  // 用户正在做微任务时，后台提前请求 AI 建议
  // 等用户点"✅ 完成"进入 relay 时，缓存已热好 → 0 等待
  useEffect(() => {
    if (!ENABLE_STEP_BY_STEP) return  // 逐步拆解关闭时不需要预加载 relay 建议
    if (phase === 'executing' && !isFlowMode && aiConfig.enabled && aiConfig.modelId) {
      aiCache.prefetch(taskId, taskTitle, aiConfig, currentSubtaskTitle, currentMicroTask)
    }
  }, [phase, taskId, currentMicroTask, currentSubtaskTitle])

  // ---- 回退模板：AI 超过 2.5 秒没返回时显示通用建议 ----
  const FALLBACK_CHIPS: MicroActionChip[] = [
    { source: 'fallback_chip', action: 'Keep going from here', note: 'Stay with the current rhythm' },
    { source: 'fallback_chip', action: 'Try an easier approach', note: 'Lowering the barrier is progress' },
    { source: 'fallback_chip', action: 'Start with the familiar part', note: 'Begin with what you know' },
  ]
  const fallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (phase !== 'stuck_a') return
    let cancelled = false
    setStuckInput('')
    setStuckInputSource('self')
    setStuckChips([])
    stuckInputRef.current?.focus()
    loadMemory()
      .then(store => {
        if (!cancelled) setStuckChips(previousStuckReasons(store.stuckReasons, taskTitle, currentMicroTask))
      })
      .catch(() => { /* Common reasons and free text remain available offline. */ })
    return () => { cancelled = true }
  }, [phase, taskTitle, currentMicroTask])

  useEffect(() => {
    if (phase === 'stuck_a') window.electronAPI.resizeWidget(BAR_W_PANEL, BAR_H_STUCK + (stuckChips.length ? 96 : 0))
  }, [phase, stuckChips.length])

  // ---- 窗口尺寸管理 ----
  useEffect(() => {
    if (phase === 'relay') {
      // 全部完成时矮一些，其余统一高度
      const h = allSubtasksDone ? 180 : BAR_H_RELAY
      window.electronAPI.resizeWidget(BAR_W_PANEL, h)
      if (!allSubtasksDone) inputRef.current?.focus()
      // 请求 AI 接力建议（优先缓存，秒出）
      if (aiConfig.enabled && aiConfig.modelId && !allSubtasksDone) {
        setLoadingChips(true)

        // ★ 超时回退：2.5 秒后若 AI 还没返回，先显示通用建议
        fallbackTimerRef.current = setTimeout(() => {
          setChips(prev => prev.length === 0 ? FALLBACK_CHIPS : prev)
          setLoadingChips(false)
          console.log('[Widget relay] AI timed out; showing fallback suggestions')
        }, 2500)

        // 子任务过渡时不传 lastStep（让AI基于新子任务生成建议）
        const lastStep = isSubtaskTransition ? undefined : currentMicroTask
        aiCache.get(taskId, taskTitle, aiConfig, currentSubtaskTitle, lastStep)
          .then(({ chips: c, fromCache }) => {
            // AI 返回了 → 取消回退定时器，用真实结果
            if (fallbackTimerRef.current) clearTimeout(fallbackTimerRef.current)
            setChips(c)
            if (fromCache) console.log('[Widget relay] AI suggestions loaded from cache ✓')
          })
          .finally(() => setLoadingChips(false))
      }
    } else if (phase === 'stuck_a') {
      return // Sized separately when matching reasons finish loading.
    } else if (phase === 'stuck_b') {
      window.electronAPI.resizeWidget(BAR_W_PANEL, BAR_H_STUCK_CHAT)
      stuckChatInputRef.current?.focus()
    } else {
      // executing / flow
      let execHeight = BAR_H_THIN
      if (!ENABLE_STEP_BY_STEP) {
        if (isFlowMode) {
          execHeight = subtaskPanelOpen && taskSubtasks.length > 0
            ? BAR_H_SUBTASK_PANEL
            : BAR_H_FIRST_STEP
        } else {
          execHeight = BAR_H_FIRST_STEP
        }
      }
      const execWidth = !ENABLE_STEP_BY_STEP
        && phase === 'executing'
        && (!isFlowMode || (!subtaskPanelOpen && taskSubtasks.length === 0 && !session.firstStepHint))
        ? BAR_W_EXECUTING
        : BAR_W_PANEL
      window.electronAPI.resizeWidget(execWidth, execHeight)
      setNextMicro('')
      setChips([])
      setStuckChips([])
      setStuckInput('')
      setStuckReason('')
      setStuckMessages([])
      setStuckChatContext(null)
      setStuckChatInput('')
      setStuckChatError('')
      stuckConversationIdRef.current = ''
      stuckChatStartedAtRef.current = 0
      stuckChatEndedRef.current = false
      // 清理回退定时器
      if (fallbackTimerRef.current) { clearTimeout(fallbackTimerRef.current); fallbackTimerRef.current = null }
    }
  }, [phase, currentSubtaskId, allSubtasksDone, isFlowMode, taskSubtasks, subtaskPanelOpen, session.firstStepHint])

  // ---- ★ relay 面板高度自适应 ----
  // 当面板内容变化（如 AI 建议加载完成、chip 数量变化）时，
  // 测量真实内容高度，自动调整 Electron 窗口大小，避免底部被截断
  useEffect(() => {
    if (!ENABLE_STEP_BY_STEP) return  // 逐步拆解关闭时无 relay 面板
    if (phase !== 'relay' || allSubtasksDone || !relayPanelRef.current) return
    const frameId = requestAnimationFrame(() => {
      if (relayPanelRef.current) {
        const h = Math.max(relayPanelRef.current.scrollHeight, 200)
        window.electronAPI.resizeWidget(BAR_W_PANEL, h)
      }
    })
    return () => cancelAnimationFrame(frameId)
  }, [phase, allSubtasksDone, chips, loadingChips, currentSubtaskId])

  // relay 继续
  const handleContinue = () => {
    const text = nextMicro.trim()
    if (text) onNextMicro(text)
  }

  const buildTodayTaskSnapshot = (): StuckChatContext['todayTasks'] => {
    return todayTasks
      .map(task => ({
        title: task.title,
        completed: task.completed,
        priority: task.priority,
      }))
      .slice(0, 8)
  }

  const getRecentDateStrings = (days: number): string[] => {
    const [year, month, day] = getToday().split('-').map(Number)
    const base = new Date(year, month - 1, day)
    return Array.from({ length: days }, (_, index) => {
      const date = new Date(base)
      date.setDate(base.getDate() - index)
      const y = date.getFullYear()
      const m = String(date.getMonth() + 1).padStart(2, '0')
      const d = String(date.getDate()).padStart(2, '0')
      return `${y}-${m}-${d}`
    })
  }

  const buildProductivityContext = async (reason: string): Promise<StuckProductivityContext> => {
    const todayTotalTasks = todayTasks.length
    const todayCompletedTasks = todayTasks.filter(task => task.completed).length
    const todayPendingTasks = todayTotalTasks - todayCompletedTasks
    const todayHighPriorityPending = todayTasks.filter(task => !task.completed && task.priority === 'high').length
    const currentTask = todayTasks.find(task => task.id === taskId || task.title === taskTitle)
    const completedSubtasks = taskSubtasks.filter(subtask => subtask.completed).length
    const currentSubtaskProgress = taskSubtasks.length > 0
      ? `${completedSubtasks}/${taskSubtasks.length} subtasks complete`
      : undefined
    const sessionElapsedMinutes = Math.max(
      1,
      Math.round(((Date.now() - session.sessionStartTime) / 1000 + (session.elapsedOffset || 0)) / 60),
    )

    const dates = getRecentDateStrings(7)
    const [taskGroups, eventGroups] = await Promise.all([
      Promise.all(dates.map(date => window.electronAPI.loadTasks(date).catch(() => []))),
      Promise.all(dates.map(date => window.electronAPI.loadTrackerEvents(date).catch(() => []))),
    ])

    let recentCompletedTasks = 0
    let recentCompletedMicroSteps = 0
    let recentStuckCount = 0
    let recentSimilarStuckCount = 0
    let recentSuccessfulRescues = 0
    let recentFlowMinutes = 0
    const normalizedReason = reason.trim().toLowerCase()

    taskGroups.forEach(group => {
      const tasks = Array.isArray(group) ? (group as Task[]) : []
      recentCompletedTasks += tasks.filter(task => task.completed).length
    })

    eventGroups.forEach((group, index) => {
      const events = Array.isArray(group) ? (group as TrackEvent[]) : []
      if (events.length === 0) return
      try {
        const summary = buildDailySummary(dates[index], events)
        recentCompletedMicroSteps += summary.stats.completedMicroSteps
        recentStuckCount += summary.stats.totalStuckCount
        recentFlowMinutes += summary.stats.totalFlowMinutes
        recentSuccessfulRescues += summary.stuckEvents.filter(event => event.rescueSucceeded).length
        recentSimilarStuckCount += summary.stuckEvents.filter(event => {
          const eventReason = event.reason.trim().toLowerCase()
          return !!normalizedReason && (
            eventReason === normalizedReason ||
            eventReason.includes(normalizedReason) ||
            normalizedReason.includes(eventReason)
          )
        }).length
      } catch {
        // 某天事件格式异常时跳过，不影响卡住急救主流程。
      }
    })

    return {
      todayTotalTasks,
      todayCompletedTasks,
      todayPendingTasks,
      todayHighPriorityPending,
      currentTaskPriority: currentTask?.priority,
      currentSubtaskProgress,
      sessionElapsedMinutes,
      completedMicroSteps: session.microHistory.length,
      recentCompletedTasks,
      recentCompletedMicroSteps,
      recentStuckCount,
      recentSimilarStuckCount,
      recentSuccessfulRescues,
      recentFlowMinutes,
    }
  }

  const withTimeout = async <T,>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> => {
    return Promise.race([
      promise,
      new Promise<undefined>(resolve => window.setTimeout(() => resolve(undefined), timeoutMs)),
    ])
  }

  const buildStuckActiveAppContext = async (): Promise<StuckChatContext['activeAppContext']> => {
    const records = await withTimeout(
      window.electronAPI.loadActivityData(getToday()) as Promise<unknown[]>,
      STUCK_APP_CONTEXT_TIMEOUT_MS,
    )
    if (!Array.isArray(records)) return undefined

    const now = Date.now()
    const recentRecords = (records as ActivityRecord[])
      .filter(record => (
        typeof record.ts === 'number'
        && record.ts >= now - STUCK_APP_CONTEXT_WINDOW_MS
        && record.ts <= now + 5_000
        && record.appUsage
      ))

    const appCounts = new Map<string, number>()
    for (const record of recentRecords) {
      if (!record.appUsage) continue
      for (const [appName, count] of Object.entries(record.appUsage)) {
        if (!appName.trim() || count <= 0 || !shouldShowAppName(appName)) continue
        const label = displayAppName(appName)
        appCounts.set(label, (appCounts.get(label) || 0) + count)
      }
    }

    const rankedApps = [...appCounts.entries()].sort((a, b) => b[1] - a[1])
    const totalSamples = rankedApps.reduce((sum, [, count]) => sum + count, 0)
    const primary = rankedApps[0]
    if (!primary || totalSamples <= 0) return undefined

    const primaryShare = primary[1] / totalSamples
    if (primaryShare < STUCK_APP_CONTEXT_MIN_PRIMARY_SHARE) return undefined

    return {
      windowSeconds: STUCK_APP_CONTEXT_WINDOW_MS / 1000,
      primaryAppName: primary[0],
      primaryShare,
      secondaryAppName: rankedApps[1]?.[0],
      confidence: primaryShare >= 0.7 ? 'high' : 'medium',
    }
  }

  const fallbackStuckFirstReply = (context: StuckChatContext): string => {
    const namePrefix = context.preferredName?.trim() ? `${context.preferredName.trim()}, ` : ''
    const taskRef = context.taskTitle ? `"${context.taskTitle}"` : 'this task'
    if (context.stuckResponseMode === 'direct_action') {
      return `${namePrefix}it is okay to handle that first.\n\nWhen you return, pick up ${taskRef} at "${context.currentStep}".`
    }
    if (context.stuckResponseMode === 'emotion_elaboration') {
      return `${namePrefix}you are already facing ${taskRef}, and it is okay to name how this feels first.\n\nWhat does your **mood** feel like while working on it right now?`
    }
    const questionByCategory: Record<StuckChatContext['stuckCategory'], string> = {
      task_understanding: `${namePrefix}you have already reached this part of ${taskRef}. Let’s locate what is unclear.\n\nWhat **question** felt most uncertain just now?`,
      task_load: `${namePrefix}you have already started ${taskRef}; there may simply be a lot to hold at once.\n\nWhich **part** first felt hard to handle?`,
      attention: `${namePrefix}you were already working on ${taskRef}.\n\nWhat pulled your **attention** away just now?`,
      quality_pressure: `${namePrefix}you care about doing ${taskRef} well.\n\nWhat specifically felt **not good enough** and made you stop?`,
      emotion_motivation: `${namePrefix}you are already facing ${taskRef}, and it is okay to name how this feels first.\n\nWhat does your **mood** feel like while working on it right now?`,
      context_conflict: `${namePrefix}you still have ${taskRef} in mind, which matters.\n\nWhat else was taking up your **attention** just now?`,
    }
    return questionByCategory[context.stuckCategory]
  }

  const shouldAskEmotionSource = (messages: StuckChatMessage[], context: StuckChatContext): boolean => {
    if (context.stuckResponseMode !== 'emotion_elaboration') return false
    if (messages.some(message => message.role === 'user' && message.content.includes('[INITIAL STUCK REFLECTION]'))) return false
    const visibleUserReplyCount = messages.filter(message => message.role === 'user').length
    return visibleUserReplyCount === 1
  }

  const fallbackEmotionSourceReply = (context?: StuckChatContext, lastUserText = ''): string => {
    const taskRef = context?.taskTitle ? `"${context.taskTitle}"` : 'this task'
    const emotionText = lastUserText.trim().replace(/\s+/g, ' ').slice(0, 12)
    const emotionPart = emotionText ? `"${emotionText}"` : 'that feeling'
    return `It sounds like ${emotionPart} is getting in the way of ${taskRef}.\n\nWhat happened that brought up this feeling?`
  }

  const fallbackStuckSecondReply = (context: StuckChatContext): string => {
    const currentStepRef = context.currentStep ? `"${context.currentStep}"` : 'where you paused'
    if (context.stuckCategory === 'emotion_motivation') {
      const pendingTask = context.todayTasks.find(task => !task.completed && task.title !== context.taskTitle)
      const switchTaskText = pendingTask
        ? `> You could try this: leave "${context.taskTitle}" where it is and switch to "${pendingTask.title}" for **5 minutes**.`
        : `> You could try this: leave "${context.taskTitle}" where it is and step away from the screen for **3 minutes**.`
      return `It sounds like lowering the resistance matters more right now than forcing the whole task forward.\n\n${switchTaskText}\n\nThe aim is simply to stay connected, not to feel fully recharged immediately.`
    }
    if (context.stuckCategory === 'quality_pressure') {
      return `It sounds like ability is not the issue with "${context.taskTitle}"; the first version may be carrying final-version expectations.\n\n> You could try this: return to ${currentStepRef} and spend **3 minutes** making an editable draft.\n\nIt does not need to be submitted; it only needs to reveal what to adjust.`
    }
    return `It sounds like "${context.taskTitle}" needs an easier point of entry.\n\n> You could try this: return to ${currentStepRef} for a **1-minute** action.\n\nOpen the current material or task page and stop at the easiest place to continue.`
  }

  const renderStuckMessageContent = (text: string) => {
    const normalizedText = text.replace(/\s*>\s*((?:You could try this|One option is):)/g, '\n\n> $1')
    const paragraphs = normalizedText.split(/\n{2,}/).map(part => part.trim()).filter(Boolean)
    const renderInlineContent = (paragraph: string) => {
      const parts = paragraph.split(/(\*\*[^*]+\*\*)/g)
      return parts.map((part, index) => {
        if (part.startsWith('**') && part.endsWith('**')) {
          return <strong key={index} className="font-semibold text-gray-900">{part.slice(2, -2)}</strong>
        }
        return <span key={index}>{part}</span>
      })
    }

    return (
      <div className="space-y-3">
        {paragraphs.map((paragraph, paragraphIndex) => {
          const isCallout = paragraph.startsWith('>')
          const cleanParagraph = isCallout ? paragraph.replace(/^>\s*/, '') : paragraph
          if (isCallout) {
            return (
              <div
                key={paragraphIndex}
                className="rounded-xl border border-gray-200 bg-gray-50/80 px-3 py-2 text-gray-700 leading-relaxed"
              >
                {renderInlineContent(cleanParagraph)}
              </div>
            )
          }

          return (
            <p key={paragraphIndex} className="leading-relaxed">
              {renderInlineContent(cleanParagraph)}
            </p>
          )
        })}
      </div>
    )
  }

  const saveStuckConversation = (
    messages: StuckChatMessage[],
    context: StuckChatContext,
    status: 'in_progress' | 'processed' | 'abandoned' = 'in_progress',
  ) => {
    const conversationId = stuckConversationIdRef.current || `stuck-${session.sessionId}-${Date.now()}`
    stuckConversationIdRef.current = conversationId
    const now = Date.now()
    window.electronAPI.saveAIConversation({
      conversationId,
      conversationType: 'stuck',
      date: getToday(),
      logicalDate: getToday(),
      mode: 'stuck',
      sessionId: session.sessionId,
      taskId: session.taskId,
      taskTitle: session.taskTitle,
      status,
      startedAt: session.startTime,
      savedAt: now,
      messages: messages.map(message => ({
        role: message.role,
        content: message.content,
        ts: now,
      })),
      metadata: {
        currentMicroTask,
        stuckReason: context.stuckReason,
        stuckCategory: context.stuckCategory,
        stuckResponseMode: context.stuckResponseMode,
      },
    }).catch(e => console.warn('[Conversation] Failed to save stuck-support chat:', e))
  }

  const trackStuckChatEnded = (reason: 'resume' | 'exit' | 'phase_change') => {
    const conversationId = stuckConversationIdRef.current
    if (!conversationId || stuckChatEndedRef.current) return
    stuckChatEndedRef.current = true
    tracker.track('stuck.chat_ended', {
      sessionId: session.sessionId,
      taskId: session.taskId,
      taskTitle: session.taskTitle,
      microAction: currentMicroTask,
      conversationId,
      messageCount: stuckMessages.length,
      durationMs: stuckChatStartedAtRef.current ? Date.now() - stuckChatStartedAtRef.current : 0,
      reason,
    })
  }

  const handleResumeFromStuckChat = () => {
    trackStuckChatEnded('resume')
    onResume(currentMicroTask)
  }

  const requestStuckChatReply = async (
    messages: StuckChatMessage[],
    context: StuckChatContext,
    visibleMessages: StuckChatMessage[] = messages,
  ) => {
    stuckStreamCleanupRef.current?.()
    setLoadingStuckChat(true)
    setStreamingStuckChat(false)
    setStuckChatError('')
    const isFirstRound = messages.some(message => message.role === 'user' && message.content.includes('[INITIAL STUCK REFLECTION]'))
    const isEmotionSourceRound = shouldAskEmotionSource(messages, context)
    const fallbackText = isFirstRound
      ? fallbackStuckFirstReply(context)
      : isEmotionSourceRound
        ? fallbackEmotionSourceReply(context, visibleMessages.filter(message => message.role === 'user').at(-1)?.content ?? '')
        : fallbackStuckSecondReply(context)
    const requestMessages: StuckChatMessage[] = isEmotionSourceRound
      ? [
          ...messages,
          { role: 'user', content: '[EMOTION SOURCE FOLLOW-UP] The user has described their mood. Acknowledge their own emotion word, then ask one open question about what brought up that feeling. Do not give advice.' },
        ]
      : messages

    setStuckMessages([...visibleMessages, { role: 'assistant', content: '' }])

    await new Promise<void>((resolve) => {
      let settled = false
      let streamedText = ''

      const finish = (content: string, error?: string) => {
        if (settled) return
        settled = true
        const trimmedContent = content.trim()
        const finalContent = trimmedContent || fallbackText
        const finalMessages = [...visibleMessages, { role: 'assistant' as const, content: finalContent }]
        tracker.track('stuck.chat_reply_received', {
          sessionId: session.sessionId,
          taskId: session.taskId,
          taskTitle: session.taskTitle,
          microAction: currentMicroTask,
          conversationId: stuckConversationIdRef.current,
          messageIndex: finalMessages.length - 1,
          charCount: finalContent.length,
          usedFallback: !trimmedContent,
          error,
        })
        setStuckMessages(finalMessages)
        saveStuckConversation(finalMessages, context)
        setStuckChatError(error ?? '')
        setLoadingStuckChat(false)
        setStreamingStuckChat(false)
        stuckStreamCleanupRef.current = null
        resolve()
      }

      void chatStuckSupportStream(
        requestMessages,
        context,
        aiConfig,
        (delta) => {
          streamedText += delta
          setLoadingStuckChat(false)
          setStreamingStuckChat(true)
          setStuckMessages([...visibleMessages, { role: 'assistant', content: streamedText }])
        },
        (fullText) => {
          finish(fullText)
        },
        (error) => {
          finish(streamedText, error || 'AI did not respond, so here is a backup idea.')
        },
      ).then((cleanup) => {
        if (!settled) stuckStreamCleanupRef.current = cleanup
      }).catch(() => {
        finish(streamedText, 'AI did not respond, so here is a backup idea.')
      })
    })
  }

  const handleSendStuckChat = () => {
    const text = stuckChatInput.trim()
    if (!text || isStuckChatBusy || !stuckChatContext) return
    const nextMessages: StuckChatMessage[] = [
      ...stuckMessages,
      { role: 'user', content: text },
    ]
    tracker.track('stuck.chat_message_sent', {
      sessionId: session.sessionId,
      taskId: session.taskId,
      taskTitle: session.taskTitle,
      microAction: currentMicroTask,
      conversationId: stuckConversationIdRef.current,
      messageIndex: nextMessages.length - 1,
      charCount: text.length,
    })
    setStuckMessages(nextMessages)
    setStuckChatInput('')
    const fallbackText = shouldAskEmotionSource(nextMessages, stuckChatContext)
      ? fallbackEmotionSourceReply(stuckChatContext, text)
      : fallbackStuckSecondReply(stuckChatContext)
    requestStuckChatReply(nextMessages, stuckChatContext).catch(() => {
      const fallbackMessages = [
        ...nextMessages,
        { role: 'assistant' as const, content: fallbackText },
      ]
      tracker.track('stuck.chat_reply_received', {
        sessionId: session.sessionId,
        taskId: session.taskId,
        taskTitle: session.taskTitle,
        microAction: currentMicroTask,
        conversationId: stuckConversationIdRef.current,
        messageIndex: fallbackMessages.length - 1,
        charCount: fallbackText.length,
        usedFallback: true,
        error: 'request_failed',
      })
      setStuckMessages(fallbackMessages)
      saveStuckConversation(fallbackMessages, stuckChatContext)
      setStuckChatError('AI did not respond, so here is a backup idea.')
      setLoadingStuckChat(false)
      setStreamingStuckChat(false)
    })
  }

  useEffect(() => {
    if (phase !== 'stuck_b') return
    const frameId = requestAnimationFrame(() => {
      stuckMessagesEndRef.current?.scrollIntoView({ block: 'end' })
    })
    return () => cancelAnimationFrame(frameId)
  }, [phase, stuckMessages, loadingStuckChat, streamingStuckChat])

  // stuck_a → stuck_b：用户提交困难描述后进入 AI 急救对话
  const handleSubmitStuckReason = (reason: string, reasonSource: StuckInputSource) => {
    const trimmedReason = reason.trim()
    if (!trimmedReason) return
    const stuckCategory = classifyStuckReason(trimmedReason)
    const stuckResponseMode = classifyStuckResponseMode(trimmedReason, stuckCategory)

    // 行为学习：记录卡住原因到统一 MemoryStore。
    recordStuckReason({
      taskTitle: session.taskTitle,
      microAction: currentMicroTask,
      reason: trimmedReason,
      date: getToday(),
    }).catch(() => {})

    // 切换到 stuck_b 阶段（显示 AI 急救对话）
    onStuckToB()

    setStuckReason(trimmedReason)
    setStuckChatInput('')
    setStuckChatError('')
    setStuckMessages([])
    stuckConversationIdRef.current = `stuck-${session.sessionId}-${Date.now()}`
    stuckChatStartedAtRef.current = Date.now()
    stuckChatEndedRef.current = false

    Promise.all([
      loadMemory().catch(() => null),
      buildProductivityContext(trimmedReason).catch(() => undefined),
      buildStuckActiveAppContext().catch(() => undefined),
    ])
      .then(([raw, productivityContext, activeAppContext]) => {
        const hints = buildStuckHint(raw?.stuckReasons ?? [], raw?.hintFeedback ?? [])
        const context: StuckChatContext = {
          taskTitle,
          currentStep: currentMicroTask,
          currentSubtaskTitle,
          preferredName,
          stuckReason: trimmedReason,
          stuckCategory,
          stuckResponseMode,
          todayTasks: buildTodayTaskSnapshot(),
          productivityContext,
          activeAppContext,
          memoryHint: `${hints.forChips}${hints.forReflection}`,
        }
        // 📊 埋点：卡顿归因。应用线索只记录应用名，不包含窗口标题或网址。
        tracker.track('stuck.reason', {
          sessionId: session.sessionId,
          taskId: session.taskId,
          microAction: currentMicroTask,
          reason: trimmedReason,
          reasonSource,
          stuckCategory,
          stuckResponseMode,
          activeAppContext,
        })
        tracker.track('stuck.chat_started', {
          sessionId: session.sessionId,
          taskId: session.taskId,
          taskTitle: session.taskTitle,
          microAction: currentMicroTask,
          conversationId: stuckConversationIdRef.current,
          stuckReason: trimmedReason,
          stuckCategory,
          stuckResponseMode,
        })
        const initialInstruction = stuckResponseMode === 'direct_action'
          ? 'Give the user permission to handle the real-world issue or blocker first, then name one short return point. Do not ask a question.'
          : stuckResponseMode === 'emotion_elaboration'
            ? 'Acknowledge the user by name and mention the current task, then ask one open question about how working on it feels right now. Do not give advice.'
            : 'Start the first reflection response naturally with the user name and current task, then ask one plain, open-ended question. Do not give advice yet.'
        const initialMessages: StuckChatMessage[] = [{
          role: 'user',
          content: `[INITIAL STUCK REFLECTION] The user selected or entered this reason for being stuck: "${trimmedReason}". ${initialInstruction}`,
        }]
        setStuckChatContext(context)
        requestStuckChatReply(initialMessages, context, []).catch(() => {
          const fallbackMessages = [
            { role: 'assistant' as const, content: fallbackStuckFirstReply(context) },
          ]
          tracker.track('stuck.chat_reply_received', {
            sessionId: session.sessionId,
            taskId: session.taskId,
            taskTitle: session.taskTitle,
            microAction: currentMicroTask,
            conversationId: stuckConversationIdRef.current,
            messageIndex: 0,
            charCount: fallbackMessages[0].content.length,
            usedFallback: true,
            error: 'request_failed',
          })
          setStuckMessages(fallbackMessages)
          saveStuckConversation(fallbackMessages, context)
          setStuckChatError('AI did not respond, so here is a backup idea.')
          setLoadingStuckChat(false)
          setStreamingStuckChat(false)
        })
      })
  }

  // ============ 微任务完成闪动动画状态 ============
  const [showMicroDone, setShowMicroDone] = useState(false)

  // ============ 完成鼓励语覆盖层状态 ============
  const [celebrationMsg, setCelebrationMsg] = useState('')
  const [celebrationVisible, setCelebrationVisible] = useState(false)
  const [celebrationType, setCelebrationType] = useState<'step' | 'task'>('step')

  /** 随机取一条鼓励语，显示 1.2s 后执行回调 */
  const showCelebration = (pool: string[], type: 'step' | 'task', callback: () => void) => {
    const msg = pool[Math.floor(Math.random() * pool.length)]
    setCelebrationMsg(msg)
    setCelebrationType(type)
    setCelebrationVisible(true)
    setTimeout(() => {
      setCelebrationVisible(false)
      setTimeout(callback, 200)
    }, type === 'task' ? 1800 : 1000)
  }

  /** 微任务完成 → 先显示鼓励语，再跳 relay */
  const handleMicroDoneClick = () => {
    if (showMicroDone || celebrationVisible) return
    setShowMicroDone(true)
    showCelebration(STEP_DONE_MESSAGES, 'step', () => {
      setShowMicroDone(false)
      onMicroComplete()
    })
  }

  /** 主任务完成 → 先显示打勾动画+鼓励语，再触发完成回调 */
  const handleTaskDoneClick = (_e: React.MouseEvent<HTMLButtonElement>) => {
    if (celebrationVisible) return
    showCelebration(TASK_DONE_MESSAGES, 'task', () => {
      onTaskDone()
    })
  }

  /** 完成庆祝覆盖层（步骤完成=纯文案，主任务完成=打勾动画+文案） */
  const renderCelebrationOverlay = (rounded: string = 'rounded-xl') => {
    if (!celebrationMsg) return null
    return (
      <>
        <style>{`
          @keyframes drawCircle {
            to { stroke-dashoffset: 0; }
          }
          @keyframes drawCheck {
            to { stroke-dashoffset: 0; }
          }
          @keyframes checkPop {
            0%   { transform: scale(0.5); opacity: 0; }
            55%  { transform: scale(1.15); opacity: 1; }
            75%  { transform: scale(0.95); }
            100% { transform: scale(1); opacity: 1; }
          }
          @keyframes checkFadeOut {
            from { opacity: 1; transform: scale(1); }
            to   { opacity: 0; transform: scale(0.8); }
          }
          @keyframes fadeInUp {
            from { opacity: 0; transform: translateY(8px); }
            to   { opacity: 1; transform: translateY(0); }
          }
        `}</style>
        <div
          className={`absolute inset-0 flex flex-col items-center justify-center ${rounded} pointer-events-none`}
          style={{
            backgroundColor: 'rgba(255,255,255,0.97)',
            opacity: celebrationVisible ? 1 : 0,
            transition: 'opacity 0.2s ease',
          }}
        >
          {celebrationType === 'task' && (
            <svg
              viewBox="0 0 52 52"
              style={{
                width: 44, height: 44,
                position: 'absolute',
                animation: 'checkPop 0.55s ease forwards, checkFadeOut 0.25s 0.75s ease forwards',
              }}
            >
              <circle
                cx="26" cy="26" r="23" fill="none"
                stroke="#3daeac" strokeWidth="2.5"
                style={{
                  strokeDasharray: 145,
                  strokeDashoffset: 145,
                  animation: 'drawCircle 0.4s ease forwards',
                }}
              />
              <path
                fill="none" stroke="#3daeac" strokeWidth="3.5"
                strokeLinecap="round" strokeLinejoin="round"
                d="M14 27 l8 8 l16 -16"
                style={{
                  strokeDasharray: 38,
                  strokeDashoffset: 38,
                  animation: 'drawCheck 0.25s 0.4s ease forwards',
                }}
              />
            </svg>
          )}
          <span
            className="text-sm font-semibold text-gray-800 text-center px-4"
            style={celebrationType === 'task'
              ? { animation: 'fadeInUp 0.3s 1.05s ease both', opacity: 0 }
              : undefined
            }
          >
            {celebrationMsg}
          </span>
        </div>
      </>
    )
  }

  // ============ 执行状态 / 心流状态 ============
  if (phase === 'executing') {

    // ===== ENABLE_STEP_BY_STEP OFF：简化执行界面 =====
    if (!ENABLE_STEP_BY_STEP) {

      // —— 状态 A：正在执行第一步 ——
      if (!isFlowMode) {
        return (
          <div className="drag-region relative w-full h-full flex items-center gap-2.5 bg-white/75 hover:bg-white/95 backdrop-blur-md
                          border border-gray-200/35 hover:border-gray-200/60 rounded-xl
                          shadow-[0_2px_12px_rgba(0,0,0,0.035)] hover:shadow-[0_4px_18px_rgba(0,0,0,0.08)]
                          px-3 py-1 select-none overflow-hidden transition-all duration-200">
            <div className="flex-1 min-w-0 flex items-center gap-2">
              <TruncatedTextTooltip
                text={taskTitle}
                className="text-xs text-gray-800 truncate max-w-[96px]"
              />
              <span className="text-gray-400 flex-shrink-0">·</span>
              <TruncatedTextTooltip
                text={currentMicroTask}
                prefix="🎯 "
                className="text-sm text-gray-950 font-semibold truncate max-w-[230px]"
              />
            </div>

            <div className="no-drag flex items-center gap-2.5 flex-shrink-0">
              <span className="text-xxs text-gray-400 font-mono
                               bg-gray-100/70 px-2 py-0.5 rounded-lg">{timeStr}</span>
              <button
                onClick={onPause}
                className="flex items-center gap-1 text-xs text-gray-800
                           hover:text-blue-600 active:scale-95 transition-colors whitespace-nowrap"
                title="Pause and handle something else"
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M10 9v6m4-6v6" />
                </svg>
                Pause
              </button>
              <button
                onClick={handleMicroDoneClick}
                disabled={showMicroDone}
                className={`px-3.5 py-1 rounded-full text-xs font-semibold transition-all text-white shadow-sm ${showMicroDone ? '' : 'hover:shadow-md active:scale-95'}`}
                style={{ backgroundColor: '#3daeac' }}
              >
                {showMicroDone ? 'Done' : 'Finish this step'}
              </button>
              <button
                onClick={onStuck}
                className="px-3.5 py-1 rounded-full text-xs font-semibold text-white whitespace-nowrap
                           active:scale-95 transition-all"
                style={{ backgroundColor: '#f08080' }}
                title="Feeling stuck? Let AI find another way"
              >
                Feeling Stuck
              </button>
            </div>
            {/* 完成鼓励语覆盖层 */}
            {renderCelebrationOverlay('rounded-xl')}
          </div>
        )
      }

      // —— 状态 B：第一步完成后进入主任务（无子任务时保持横向低干扰条） ——
      if (taskSubtasks.length === 0 && !session.firstStepHint) {
        return (
          <div className="drag-region relative w-full h-full flex items-center gap-2.5 bg-white/75 hover:bg-white/95 backdrop-blur-md
                          border border-gray-200/35 hover:border-gray-200/60 rounded-xl
                          shadow-[0_2px_12px_rgba(0,0,0,0.035)] hover:shadow-[0_4px_18px_rgba(0,0,0,0.08)]
                          px-3 py-1 select-none overflow-hidden transition-all duration-200">
            <div className="flex-1 min-w-0 flex items-center gap-2">
              <span className="text-xs text-gray-800 flex-shrink-0">Current task</span>
              <span className="text-gray-400 flex-shrink-0">·</span>
              <TruncatedTextTooltip
                text={taskTitle}
                className="text-sm text-gray-950 font-semibold truncate max-w-[260px]"
              />
            </div>

            <div className="no-drag flex items-center gap-2.5 flex-shrink-0">
              <span className="text-xxs text-gray-400 font-mono
                               bg-gray-100/70 px-2 py-0.5 rounded-lg">{timeStr}</span>
              <button
                onClick={onPause}
                className="flex items-center gap-1 text-xs text-gray-800
                           hover:text-blue-600 active:scale-95 transition-colors whitespace-nowrap"
                title="Pause and handle something else"
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M10 9v6m4-6v6" />
                </svg>
                Pause
              </button>
              <button
                onClick={handleTaskDoneClick}
                className="px-3.5 py-1 rounded-full text-white text-xs font-semibold
                           shadow-sm hover:shadow-md active:scale-95 transition-all"
                style={{ backgroundColor: '#3daeac' }}
              >
                Complete task
              </button>
              <button
                onClick={onStuck}
                className="px-3.5 py-1 rounded-full text-xs font-semibold text-white whitespace-nowrap
                           active:scale-95 transition-all"
                style={{ backgroundColor: '#f08080' }}
                title="Feeling stuck? Let AI find another way"
              >
                Feeling Stuck
              </button>
            </div>
            {/* 完成鼓励语覆盖层 */}
            {renderCelebrationOverlay('rounded-xl')}
          </div>
        )
      }

      const renderSubtaskProgressButton = () => taskSubtasks.length > 0 ? (
        <button
          type="button"
          onClick={() => setSubtaskPanelOpen(open => !open)}
          className={`no-drag inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-xxs font-semibold
                      whitespace-nowrap transition-all active:scale-95 ${
            subtaskPanelOpen
              ? 'bg-emerald-100 text-emerald-700'
              : 'bg-gray-100/80 text-gray-500 hover:bg-emerald-50 hover:text-emerald-600'
          }`}
          title={subtaskPanelOpen ? 'Collapse subtask checklist' : 'Expand subtask checklist'}
        >
          <span>{subtaskPanelOpen ? 'Collapse' : 'Checklist'}</span>
          <span>{completedSubtaskCount}/{taskSubtasks.length}</span>
          <span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full bg-white/70">
            <svg
              className={`h-2.5 w-2.5 transition-transform ${subtaskPanelOpen ? 'rotate-180' : ''}`}
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M6 9l6 6 6-6" />
            </svg>
          </span>
        </button>
      ) : null

      if (!subtaskPanelOpen || taskSubtasks.length === 0) {
        return (
          <div className="drag-region relative w-full h-full flex items-center gap-2.5 bg-white/75 hover:bg-white/95 backdrop-blur-md
                          border border-gray-200/35 hover:border-gray-200/60 rounded-xl
                          shadow-[0_2px_12px_rgba(0,0,0,0.035)] hover:shadow-[0_4px_18px_rgba(0,0,0,0.08)]
                          px-3 py-1 select-none overflow-hidden transition-all duration-200">
            <div className="flex-1 min-w-0 flex items-center gap-2">
              <TruncatedTextTooltip
                text={taskTitle}
                className="text-sm text-gray-950 font-semibold truncate max-w-[170px]"
              />
              {previewSubtaskText && (
                <>
                  <span className="text-gray-300 flex-shrink-0">·</span>
                  <TruncatedTextTooltip
                    text={previewSubtaskText}
                    className={`text-xs truncate max-w-[180px] ${
                      completedSubtaskCount === taskSubtasks.length && taskSubtasks.length > 0
                        ? 'text-emerald-500 font-medium'
                        : 'text-gray-600'
                    }`}
                  />
                </>
              )}
              {renderSubtaskProgressButton()}
            </div>

            <div className="no-drag flex items-center gap-2.5 flex-shrink-0">
              <span className="text-xxs text-gray-400 font-mono
                               bg-gray-100/70 px-2 py-0.5 rounded-lg">{timeStr}</span>
              <button
                onClick={onPause}
                className="flex items-center gap-1 text-xs text-gray-800
                           hover:text-blue-600 active:scale-95 transition-colors whitespace-nowrap"
                title="Pause and handle something else"
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M10 9v6m4-6v6" />
                </svg>
                Pause
              </button>
              <button
                onClick={handleTaskDoneClick}
                className="px-3.5 py-1 rounded-full text-white text-xs font-semibold
                           shadow-sm hover:shadow-md active:scale-95 transition-all"
                style={{ backgroundColor: '#3daeac' }}
              >
                Complete task
              </button>
              <button
                onClick={onStuck}
                className="px-3.5 py-1 rounded-full text-xs font-semibold text-white whitespace-nowrap
                           active:scale-95 transition-all"
                style={{ backgroundColor: '#f08080' }}
                title="Feeling stuck? Let AI find another way"
              >
                Feeling Stuck
              </button>
            </div>
            {/* 完成鼓励语覆盖层 */}
            {renderCelebrationOverlay('rounded-xl')}
          </div>
        )
      }

      return (
        <div ref={taskStructurePanelRef}
             className="drag-region relative w-full h-full flex flex-col bg-white/85 backdrop-blur-md
                        border border-gray-200/60 rounded-2xl
                        shadow-[0_3px_18px_rgba(0,0,0,0.06)] select-none overflow-hidden">
          <div className="px-4 pt-3 pb-2 flex items-center gap-2">
            <TruncatedTextTooltip
              text={taskTitle}
              className="text-sm text-gray-800 font-semibold truncate max-w-[280px]"
              prefix="Current task: "
            />
            <div className="flex-1" />
            {renderSubtaskProgressButton()}
            <span className="text-xxs text-gray-400 font-mono
                             bg-gray-100/80 px-1.5 py-0.5 rounded-md">{timeStr}</span>
          </div>

          <div className="no-drag px-4 pb-2 flex-1 overflow-y-auto space-y-1">
            {taskSubtasks.map((sub) => {
              const checked = sub.completed
              return (
                <label
                  key={sub.id}
                  className={`flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl cursor-pointer
                             transition-all hover:bg-gray-50
                             ${checked ? 'opacity-60' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => {
                      setLastTouchedSubtaskId(sub.id)
                      onWidgetSubtaskToggle?.(sub.id)
                    }}
                    className="no-drag w-4 h-4 rounded border-gray-300
                               text-emerald-500 focus:ring-emerald-200
                               cursor-pointer flex-shrink-0"
                  />
                  <span className={`text-s leading-snug truncate ${
                    checked
                      ? 'text-gray-400 line-through'
                      : 'text-gray-700'
                  }`}>
                    {sub.title}
                  </span>
                </label>
              )
            })}
          </div>

          <div className="no-drag px-3 pb-3 pt-1 flex items-center">
            <div className="w-[72px] flex items-center flex-shrink-0">
              <button
                onClick={onPause}
                className="flex items-center gap-1 text-xs text-gray-400 hover:text-blue-500
                           active:scale-95 transition-colors whitespace-nowrap"
                title="Pause and handle something else"
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M10 9v6m4-6v6" />
                </svg>
                Pause
              </button>
            </div>
            <div className="flex-1 flex justify-center">
              <button
                onClick={handleTaskDoneClick}
                className="px-5 py-1.5 rounded-full text-white text-xs font-semibold
                           shadow-sm hover:shadow-md active:scale-95 transition-all"
                style={{ backgroundColor: '#3daeac' }}
              >
                Complete task
              </button>
            </div>
            <div className="w-[120px] flex items-center justify-end flex-shrink-0">
              <button
                onClick={onStuck}
                className="px-3.5 py-1 rounded-full text-xs font-semibold text-white whitespace-nowrap
                           active:scale-95 transition-all"
                style={{ backgroundColor: '#f08080' }}
                title="Feeling stuck? Let AI find another way"
              >
                Feeling Stuck
              </button>
            </div>
          </div>
          {/* 完成鼓励语覆盖层 */}
          {renderCelebrationOverlay('rounded-2xl')}
        </div>
      )
    }

    // ===== ENABLE_STEP_BY_STEP ON：原逐步拆解执行界面（含心流模式） =====
    const displayTask = isFlowMode ? taskTitle : currentMicroTask

    return (
      <div className="drag-region relative w-full h-full flex flex-col justify-center bg-white/85 backdrop-blur-md
                      border border-gray-200/60 rounded-2xl shadow-[0_3px_18px_rgba(0,0,0,0.06)]
                      px-3.5 py-1 select-none overflow-hidden">

        {/* 上行：三栏布局 — 左区（图标）| 中区（任务名）| 右区（计时+关闭），中区绝对居中 */}
        <div className="flex items-center">
          {/* 左区：图标 */}
          <div className="w-[60px] flex items-center flex-shrink-0">
            {isFlowMode ? (
              <div className="w-5 h-5 rounded-md bg-gradient-to-br from-violet-500 to-violet-600
                              flex items-center justify-center">
                <span className="text-white text-2xs">🚀</span>
              </div>
            ) : (
              <div className="w-5 h-5 rounded-md bg-gradient-to-br from-emerald-500 to-emerald-600
                              flex items-center justify-center">
                <span className="text-white text-2xs">🎯</span>
              </div>
            )}
          </div>
          {/* 中区：任务名 */}
          <div className="flex-1 min-w-0 flex justify-center">
            <TruncatedTextTooltip
              text={displayTask}
              className="block max-w-full text-md text-gray-800 font-semibold truncate text-center"
            />
          </div>
          {/* 右区：计时 + 关闭（宽度与左区平衡） */}
          <div className="w-[60px] flex items-center justify-end gap-1 flex-shrink-0">
            <span className="text-xxs text-gray-400 font-mono
                             bg-gray-100/80 px-1.5 py-0.5 rounded-md">{timeStr}</span>
            <button
              onClick={onExit}
              className="no-drag w-5 h-5 rounded-md flex items-center justify-center
                         text-gray-300 hover:text-gray-500 hover:bg-gray-100
                         transition-all flex-shrink-0"
              title="Exit focus"
            >
              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>

        {/* 下行：三栏布局 — 左区（暂停）| 完成按钮居中 | 卡住了右对齐，与上行对齐 */}
        <div className="flex items-center mt-1">
          {/* 左区：暂停（与上行左区同宽） */}
          <div className="w-[60px] flex items-center flex-shrink-0">
            <button
              onClick={onPause}
              className="no-drag flex items-center gap-1 text-2xs text-gray-400
                         hover:text-blue-500 active:scale-95 transition-colors whitespace-nowrap"
              title="Pause and handle something else"
            >
              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M10 9v6m4-6v6" />
              </svg>
              Pause
            </button>
          </div>
          {/* 完成按钮 — 居中主角 */}
          <div className="flex-1 flex justify-center">
            <button
              onClick={(e) => {
                if (isFlowMode) {
                  handleTaskDoneClick(e)
                } else {
                  handleMicroDoneClick()
                }
              }}
              disabled={showMicroDone || celebrationVisible}
              className="no-drag px-5 py-1.5 rounded-full text-xs font-semibold transition-all text-white shadow-sm hover:shadow-md active:scale-95"
              style={{ backgroundColor: showMicroDone ? '#3daeaccc' : '#3daeac' }}
            >
              {showMicroDone ? 'Done' : '✓ Done'}
            </button>
          </div>
          {/* Feeling Stuck — 右对齐 */}
          <div className="min-w-[60px] flex items-center justify-end flex-shrink-0">
            {!isFlowMode && (
              <button
                onClick={onStuck}
                className="no-drag px-3 py-1 rounded-full text-2xs font-semibold text-white
                           active:scale-95 transition-all"
                style={{ backgroundColor: '#f08080' }}
                title="Feeling stuck? Let AI find another way"
              >
                Feeling Stuck
              </button>
            )}
          </div>
        </div>
        {/* 完成鼓励语覆盖层 */}
        {renderCelebrationOverlay('rounded-2xl')}
      </div>
    )
  }

  // ============ 急救状态A：描述困难 + 常见原因标签 ============
  if (phase === 'stuck_a') {
    return (
      <div className="drag-region w-full h-full flex flex-col bg-white/95 backdrop-blur-sm
                      border border-gray-200/60 rounded-2xl
                      shadow-[0_4px_24px_rgba(0,0,0,0.08)] select-none overflow-hidden">

        {/* 顶部条 —— ★ 文字区域可拖拽，只有按钮需要 no-drag */}
        <div className="flex items-center px-4 py-2.5 gap-2.5 border-b border-gray-100/80">
          <div className="w-6 h-6 rounded-full bg-gradient-to-br from-orange-400 to-orange-500
                          flex items-center justify-center flex-shrink-0 shadow-sm">
            <span className="text-white text-2xs">🆘</span>
          </div>
          <TruncatedTextTooltip
            text={currentMicroTask}
            prefix="Stuck on: "
            className="text-xs text-orange-600 font-medium flex-1 truncate"
          />
          <span className="text-xs text-gray-500 font-mono flex-shrink-0
                           bg-gray-100/80 px-2 py-0.5 rounded-md">{timeStr}</span>
          <button
            onClick={() => onResume(currentMicroTask)}
            className="no-drag w-6 h-6 rounded-xl flex items-center justify-center
                       text-gray-300 hover:text-gray-500 hover:bg-gray-100
                       transition-all flex-shrink-0"
            title="Return to the task"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* 内容区 */}
        <div className="no-drag flex-1 px-4 py-3 flex flex-col gap-3 overflow-y-auto">

          {/* 提示语 */}
          <p className="text-xs text-gray-600 leading-relaxed">
            {greetingName ? `Hi ${greetingName}, ` : ''}<span className="text-orange-600 font-bold">What is getting in the way?</span>
          </p>

          {/* 输入框 */}
          <textarea
            ref={stuckInputRef}
            value={stuckInput}
            onChange={(e) => { setStuckInput(e.target.value); setStuckInputSource('self') }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && stuckInput.trim()) {
                e.preventDefault()
                handleSubmitStuckReason(stuckInput.trim(), stuckInputSource)
              }
              if (e.key === 'Escape') onResume(currentMicroTask)
            }}
            placeholder="What I am running into is…"
            maxLength={200}
            rows={2}
            className="w-full px-3.5 py-2.5 text-xs rounded-lg border border-gray-200
                       focus:border-orange-400 focus:ring-1 focus:ring-orange-100
                       outline-none bg-gray-50 focus:bg-white transition-all resize-none"
          />

          {([
            { title: 'Common reasons (click to fill)', items: STUCK_COMMON_REASONS, source: 'common_chip' },
            { title: 'Used before for this task', items: stuckChips, source: 'memory_chip' },
          ] as const).map(group => group.items.length > 0 && (
            <div key={group.source} className="flex flex-col gap-1.5">
              <p className="text-2xs text-gray-400 font-medium">{group.title}</p>
              <div className="flex flex-wrap gap-1.5">
                {group.items.map(reason => (
                  <button
                    key={reason}
                    onClick={() => {
                      setStuckInput(reason)
                      setStuckInputSource(group.source)
                      stuckInputRef.current?.focus()
                    }}
                    className={`max-w-full break-words text-left text-xxs px-2.5 py-1.5 rounded-lg transition-all
                      ${stuckInputSource === group.source && stuckInput === reason
                        ? 'bg-orange-100 text-orange-700 border border-orange-300'
                        : 'bg-gray-50 text-gray-500 border border-gray-200 hover:bg-orange-50 hover:text-orange-600 hover:border-orange-200'
                      }`}
                  >
                    {reason}
                  </button>
                ))}
              </div>
            </div>
          ))}

          {/* Reflect 按钮 */}
          <div className="flex justify-center pt-1">
            <button
              onClick={() => {
                if (stuckInput.trim()) {
                  handleSubmitStuckReason(stuckInput.trim(), stuckInputSource)
                }
              }}
              disabled={!stuckInput.trim()}
              className="px-6 py-2 rounded-xl bg-orange-500 text-white text-xs font-semibold
                         shadow-sm shadow-orange-200/50
                         hover:bg-orange-600 hover:shadow-md hover:shadow-orange-200/60
                         active:scale-95
                         disabled:opacity-40 disabled:cursor-not-allowed disabled:shadow-none
                         transition-all"
            >
              Talk it through
            </button>
          </div>

          {/* 返回继续执行 */}
          <div className="flex items-center justify-end pt-1 border-t border-gray-100/80">
            <button
              onClick={() => onResume(currentMicroTask)}
              className="text-xxs text-gray-400 hover:text-gray-600 transition-colors"
            >
              I’m okay—back to the task →
            </button>
          </div>
        </div>
      </div>
    )
  }

  // ============ 急救状态B：AI 急救对话 ============
  if (phase === 'stuck_b') {
    return (
      <div className="drag-region w-full h-full flex flex-col bg-white/95 backdrop-blur-sm
                      border border-gray-200/60 rounded-2xl
                      shadow-[0_4px_24px_rgba(0,0,0,0.08)] select-none overflow-hidden">

        {/* 顶部条 —— ★ 文字区域可拖拽，只有按钮需要 no-drag */}
        <div className="flex items-center px-4 py-2.5 gap-2.5 border-b border-gray-100/80">
          <div className="w-6 h-6 rounded-full bg-gradient-to-br from-amber-400 to-amber-500
                          flex items-center justify-center flex-shrink-0 shadow-sm">
            <span className="text-white text-2xs">AI</span>
          </div>
          <span className="text-xs text-amber-700 font-medium flex-1 truncate">
            {aiConfig.provider === 'demo' ? 'Demo · Simulated replies' : 'Let’s talk it through'}
          </span>
          <span className="text-xs text-gray-500 font-mono flex-shrink-0
                           bg-gray-100/80 px-2 py-0.5 rounded-md">{timeStr}</span>
          <button
            onClick={handleResumeFromStuckChat}
            className="no-drag w-6 h-6 rounded-xl flex items-center justify-center
                       text-gray-300 hover:text-gray-500 hover:bg-gray-100
                       transition-all flex-shrink-0"
            title="Return to the task"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="no-drag flex-1 px-4 py-3 flex flex-col gap-2.5 min-h-0">
          <div className="text-xxs text-gray-500 bg-amber-50/70 border border-amber-100 rounded-xl px-3 py-2 leading-relaxed">
            <TruncatedTextTooltip
              text={taskTitle}
              prefix="Task: "
              className="block truncate text-amber-700 font-medium"
            />
            <TruncatedTextTooltip
              text={stuckReason || 'This step'}
              prefix="Blocker: "
              className="block truncate mt-0.5 text-amber-700"
            />
          </div>

          <div className="flex-1 overflow-y-auto pr-1 flex flex-col gap-2.5">
            {stuckMessages.map((message, index) => (
              message.role === 'assistant' && !message.content.trim()
                ? null
                : (
                    <div
                      key={`${message.role}-${index}`}
                      className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}
                    >
                      <div
                        className={`no-drag select-text cursor-text max-w-[92%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-[1.65] ${
                          message.role === 'user'
                            ? 'bg-orange-500 text-white rounded-br-md'
                            : 'bg-gray-50 text-gray-700 border border-gray-100 rounded-bl-md'
                        }`}
                        style={{ userSelect: 'text', WebkitUserSelect: 'text' }}
                      >
                        {renderStuckMessageContent(message.content)}
                      </div>
                    </div>
                  )
            ))}

            {loadingStuckChat && (
              <div className="flex justify-start">
                <div className="bg-gray-50 border border-gray-100 rounded-2xl rounded-bl-md px-3 py-2">
                  <AILoadingTips
                    variant="stuck"
                    title="AI is thinking"
                    compact
                    mode="dots"
                  />
                </div>
              </div>
            )}

            <div ref={stuckMessagesEndRef} />
          </div>

          {stuckChatError && (
            <div className="text-xxs text-amber-600 bg-amber-50 border border-amber-100 rounded-lg px-2.5 py-1.5">
              {stuckChatError}
            </div>
          )}

          <div className="flex items-center gap-2">
            <textarea
              ref={stuckChatInputRef}
              value={stuckChatInput}
              onChange={(e) => setStuckChatInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  handleSendStuckChat()
                }
              }}
              placeholder="Tell AI what would be more helpful"
              rows={1}
              disabled={isStuckChatBusy}
              className="h-11 flex-1 resize-none rounded-xl border border-gray-200 bg-white px-3 py-2.5
                         text-xs text-gray-700 placeholder:text-gray-300 outline-none
                         focus:border-orange-300 focus:ring-2 focus:ring-orange-100
                         disabled:bg-gray-50 disabled:text-gray-400 transition-all"
            />
            <button
              onClick={handleSendStuckChat}
              disabled={!stuckChatInput.trim() || isStuckChatBusy || !stuckChatContext}
              className="h-11 px-3.5 rounded-xl bg-orange-500 text-white text-xs font-semibold
                         hover:bg-orange-600 active:scale-95 disabled:opacity-40
                         disabled:cursor-not-allowed transition-all"
            >
              Send
            </button>
          </div>

          <div className="flex items-center justify-between pt-1.5 border-t border-gray-100/80">
            <span className="text-xxs text-gray-400">When one small action feels doable, try it.</span>
            <button
              onClick={handleResumeFromStuckChat}
              className="px-4 py-1.5 rounded-xl bg-emerald-500 text-white text-xs font-semibold
                         shadow-sm shadow-emerald-200/50 hover:bg-emerald-600
                         active:scale-95 transition-all"
              >
              Continue task
            </button>
          </div>
        </div>
      </div>
    )
  }

  // ============ 接力状态（展开面板）============
  // 当 ENABLE_STEP_BY_STEP 关闭时，不应到达此处（App.tsx 会拦截 relay 转向）
  // 但防御性处理：如果意外到达，返回空
  if (!ENABLE_STEP_BY_STEP) return null

  // ---- 所有子任务完成特殊界面 ----
  if (allSubtasksDone) {
    return (
      <div className="drag-region w-full h-full flex flex-col bg-white/95 backdrop-blur-sm
                      border border-gray-200/60 rounded-2xl
                      shadow-[0_4px_24px_rgba(0,0,0,0.08)] select-none overflow-hidden">

        {/* ★ 顶部条文字区域可拖拽 */}
        <div className="flex items-center px-4 py-2.5 gap-2.5 border-b border-gray-100/80">
          <div className="w-6 h-6 rounded-full bg-gradient-to-br from-emerald-500 to-emerald-600
                          flex items-center justify-center flex-shrink-0 shadow-sm">
            <svg className="w-3 h-3 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
            </svg>
          </div>
          <span className="text-xs text-emerald-600 font-medium flex-1 truncate">
            All subtasks are complete!
          </span>
          <button
            onClick={onExit}
            className="no-drag w-6 h-6 rounded-xl flex items-center justify-center
                       text-gray-300 hover:text-gray-500 hover:bg-gray-100
                       transition-all flex-shrink-0"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="no-drag flex-1 px-4 py-4 flex flex-col items-center justify-center gap-4">
          <p className="text-sm text-gray-600 font-medium text-center">
            🎉 All subtasks for "{taskTitle}" are complete!<br />
            <span className="text-gray-400 text-xs">Is the whole task complete too?</span>
          </p>
          <div className="flex gap-3">
            <button
              onClick={(e) => {
                triggerEffect(e.currentTarget)
                onTaskDone()
              }}
              className="px-5 py-2.5 rounded-xl bg-emerald-500 text-white text-sm font-semibold
                         shadow-sm shadow-emerald-200/50
                         hover:bg-emerald-600 hover:shadow-md hover:shadow-emerald-200/60
                         active:scale-95 transition-all"
            >
              ✓ Complete the whole task
            </button>
            <button
              onClick={onEnterFlow}
              className="px-4 py-2.5 rounded-xl bg-violet-50 text-violet-600 text-sm font-semibold
                         border border-violet-200
                         hover:bg-violet-100 hover:border-violet-300
                         active:scale-95 transition-all"
            >
              🚀 Keep working
            </button>
          </div>
        </div>
      </div>
    )
  }

  // ---- 常规接力面板 ----
  return (
    <div ref={relayPanelRef}
         className="drag-region w-full h-full flex flex-col bg-white/95 backdrop-blur-sm
                    border border-gray-200/60 rounded-2xl
                    shadow-[0_4px_24px_rgba(0,0,0,0.08)] select-none overflow-hidden">

      {/* ① 顶部：任务方向锚点 —— ★ 可拖拽区域（只有 × 按钮是 no-drag） */}
      <div className="px-4 pt-3 pb-2.5 border-b border-gray-100/60">
        <div className="flex items-center justify-between">
          <span className="text-2xs text-gray-400 font-medium tracking-wide">IN PROGRESS</span>
          <div className="flex items-center gap-1.5">
            {/* 轻量步数 + 计时 */}
            <span className="text-2xs text-emerald-500 font-medium">
              Step {session.microHistory.length + 1}
            </span>
            <span className="text-2xs text-gray-400 font-mono
                             bg-gray-100/80 px-1.5 py-0.5 rounded-md">{timeStr}</span>
            <button
              onClick={onExit}
              className="no-drag w-5 h-5 rounded-md flex items-center justify-center
                         text-gray-300 hover:text-gray-500 hover:bg-gray-100
                         transition-all flex-shrink-0"
              title="Exit focus"
            >
              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>
        {/* 主任务标题 */}
        <p className="text-s text-gray-800 font-semibold truncate mt-1">{taskTitle}</p>
        {/* 当前子任务阶段（有子任务才显示） */}
        {currentSubtaskTitle && (
          <p className="text-xxs text-indigo-500 mt-0.5 truncate">
            {isSubtaskTransition ? 'New stage: ' : 'Current stage: '}{currentSubtaskTitle}
          </p>
        )}
      </div>

      {/* ② 中间主区域 */}
      <div className="no-drag px-4 py-3 flex flex-col gap-2.5 flex-1">

        {/* 刚完成提示 —— 很轻的一句话，串起上下文连续感 */}
        <p className="text-xxs text-gray-400 truncate leading-relaxed">
          {isSubtaskTransition
            ? '✓ Previous stage complete—keep going'
            : <>✓ Just completed: <span className="text-emerald-500">{currentMicroTask}</span></>}
        </p>

        {/* 主问题 —— 口语化、低压力 */}
        <p className="text-xs text-gray-600 font-medium leading-relaxed">
          What is the easiest small step to take next?
        </p>

        {/* 输入框 + 确认按钮 */}
        <div className="flex gap-2">
          <input
            ref={inputRef}
            type="text"
            value={nextMicro}
            onChange={(e) => setNextMicro(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleContinue() }}
            placeholder="For example: read question 1…"
            maxLength={50}
            className="flex-1 px-3.5 py-2 text-xs rounded-lg border border-gray-200
                       focus:border-emerald-400 focus:ring-1 focus:ring-emerald-100
                       outline-none bg-gray-50 focus:bg-white transition-all"
          />
          <button
            onClick={handleContinue}
            disabled={!nextMicro.trim()}
            className="px-3.5 py-2 rounded-xl bg-emerald-500 text-white text-xs font-semibold
                       shadow-sm shadow-emerald-200/50
                       hover:bg-emerald-600 hover:shadow-md hover:shadow-emerald-200/60
                       active:scale-95
                       disabled:opacity-40 disabled:cursor-not-allowed disabled:shadow-none
                       transition-all flex-shrink-0"
          >
            Do this
          </button>
        </div>

        {/* AI 快捷接力区 —— 点一下直接开始，不用再确认 */}
        <div className="flex flex-col gap-1.5 min-h-[24px]">
          {loadingChips && (
            <span className="text-2xs text-gray-400 flex items-center gap-1.5">
              <span className="w-3 h-3 border-[1.5px] border-gray-300 border-t-emerald-400 rounded-full animate-spin" />
              AI is thinking…
            </span>
          )}
          {!loadingChips && chips.length > 0 && (
            <>
              <p className="text-2xs text-gray-400">Or continue with one of these:</p>
              <div className="flex flex-wrap gap-2">
                {chips.map((chip, i) => (
                  <button
                    key={i}
                    onClick={() => onNextMicro(chip.action)}
                    className="text-xxs px-3 py-1.5 rounded-xl
                               bg-emerald-500 text-white border border-emerald-500
                               hover:bg-emerald-600 hover:border-emerald-600
                               shadow-sm shadow-emerald-200/50
                               active:scale-[0.98] transition-all"
                  >
                    ▶ {chip.action}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {/* ③ 底部辅助操作 —— 全部降级成小字，不抢主流程 */}
      <div className="no-drag px-4 pb-2.5 pt-1.5 border-t border-gray-100/60 flex items-center gap-1">
        <button
          onClick={onPause}
          className="px-2 py-1 rounded-lg text-xxs text-gray-400 whitespace-nowrap
                     hover:bg-gray-100 hover:text-gray-600
                     active:scale-95 transition-all"
          title="Pause this task and switch to another"
        >
          Pause
        </button>
        {currentSubtaskId && (
          <button
            onClick={onSubtaskDone}
            className="px-2 py-1 rounded-lg text-xxs text-gray-400 whitespace-nowrap
                       hover:bg-indigo-50 hover:text-indigo-500
                       active:scale-95 transition-all"
          >
            Next subtask
          </button>
        )}
        <div className="flex-1" />
        <button
          onClick={onEnterFlow}
          className="px-2 py-1 rounded-lg text-xxs text-gray-400 whitespace-nowrap
                     hover:bg-violet-50 hover:text-violet-500
                     active:scale-95 transition-all"
        >
          🚀 Keep going
        </button>
        <button
          onClick={(e) => {
            triggerEffect(e.currentTarget)
            onTaskDone()
          }}
          className="px-2 py-1 rounded-lg text-xxs text-gray-400 whitespace-nowrap
                     hover:bg-emerald-50 hover:text-emerald-500
                     active:scale-95 transition-all"
        >
          This task is done
        </button>
      </div>
    </div>
  )
}

// ===================== 快速专注模式小组件 =====================

interface QuickFocusWidgetProps {
  session: FocusSession
  onTaskDone: () => void    // 点击"做完了" → 触发结束弹窗
  onExit: () => void        // 退出专注（不保存）
}

/**
 * 快速专注模式下的简化 Widget
 * 只显示"专注中..."文字 + 计时器 + 做完了/退出 两个按钮
 */
function QuickFocusWidget({ session, onTaskDone, onExit }: QuickFocusWidgetProps) {
  const { sessionStartTime } = session
  const offset = session.elapsedOffset || 0  // 暂停→恢复后累计的历史秒数
  const [elapsed, setElapsed] = useState(0)

  // 每秒更新计时
  useEffect(() => {
    const tick = () => setElapsed(Math.floor((Date.now() - sessionStartTime) / 1000) + offset)
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [sessionStartTime, offset])

  const minutes = Math.floor(elapsed / 60)
  const seconds = elapsed % 60
  const timeStr = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`

  return (
    <div className="drag-region w-full h-full flex items-center gap-2.5 bg-white/75 hover:bg-white/95 backdrop-blur-md
                    border border-gray-200/35 hover:border-gray-200/60 rounded-xl
                    shadow-[0_2px_12px_rgba(0,0,0,0.035)] hover:shadow-[0_4px_18px_rgba(0,0,0,0.08)]
                    px-3 py-1 select-none overflow-hidden transition-all duration-200">
      <div className="flex-1 min-w-0 flex items-center gap-2">
        <span className="text-sm text-gray-950 font-semibold truncate">Focusing</span>
      </div>

      <div className="no-drag flex items-center gap-2.5 flex-shrink-0">
        <span className="text-xxs text-gray-400 font-mono
                         bg-gray-100/70 px-2 py-0.5 rounded-lg">{timeStr}</span>
        <button
          onClick={onTaskDone}
          className="px-4 py-1 rounded-full bg-emerald-500 text-white text-xs font-semibold
                     shadow-sm shadow-emerald-200/50 hover:bg-emerald-600
                     hover:shadow-md hover:shadow-emerald-200/60 active:scale-95 transition-all"
        >
          Done
        </button>
        <button
          onClick={onExit}
          className="text-xs text-gray-800 hover:text-red-600 active:scale-95 transition-all whitespace-nowrap"
          title="Exit focus"
        >
          Exit
        </button>
      </div>
    </div>
  )
}

// ===================== 旧版普通小组件（无 session 时使用）=====================

import { PRIORITY_CONFIG } from '../types'

interface LegacyWidgetProps {
  tasks: Task[]
  focusTaskId?: string | null
  onToggle: (id: string) => void
  onExit: () => void
}

function LegacyWidget({ tasks, focusTaskId, onToggle, onExit }: LegacyWidgetProps) {
  const pendingTasks = tasks.filter(t => !t.completed)
  const isFocusMode = !!focusTaskId
  const focusTask = focusTaskId ? tasks.find(t => t.id === focusTaskId) : null
  const visibleTasks = pendingTasks.slice(0, 3)
  const hiddenCount = pendingTasks.length - visibleTasks.length

  return (
    <div className="drag-region w-full h-full flex items-center bg-white border border-gray-200 rounded-xl shadow-lg px-2 gap-1.5 select-none overflow-hidden">
      <div className="no-drag flex items-center gap-1.5 flex-shrink-0">
        <div className="relative">
          {isFocusMode ? (
            <div className="w-7 h-7 rounded-lg bg-green-500 flex items-center justify-center flex-shrink-0">
              <svg className="w-4 h-4 text-white" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
            </div>
          ) : (
            <div className="w-7 h-7 rounded-lg bg-indigo-500 flex items-center justify-center flex-shrink-0">
              <svg className="w-4 h-4 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
              </svg>
            </div>
          )}
          {!isFocusMode && pendingTasks.length > 0 && (
            <span className="absolute -top-1 -right-1 w-4 h-4 bg-red-500 text-white text-xs rounded-full flex items-center justify-center font-bold leading-none">
              {pendingTasks.length > 9 ? '9+' : pendingTasks.length}
            </span>
          )}
        </div>
        <div className="w-px h-5 bg-gray-200 flex-shrink-0" />
      </div>

      <div className="no-drag flex-1 flex items-center gap-1.5 overflow-hidden">
        {isFocusMode ? (
          focusTask && !focusTask.completed ? (
            <div className="flex items-center gap-1.5 w-full overflow-hidden">
              <span className="text-xs text-green-600 bg-green-50 border border-green-200 px-1.5 py-0.5 rounded-full flex-shrink-0 font-medium">Focus</span>
              <WidgetTaskChip task={focusTask} onToggle={onToggle} />
            </div>
          ) : (
            <span className="text-xs text-green-500 flex items-center gap-1"><span>🎉</span><span>Task complete!</span></span>
          )
        ) : pendingTasks.length === 0 ? (
          <span className="text-xs text-gray-400 flex items-center gap-1"><span>🎉</span><span>All tasks complete!</span></span>
        ) : (
          <>
            {visibleTasks.map(t => <WidgetTaskChip key={t.id} task={t} onToggle={onToggle} />)}
            {hiddenCount > 0 && (
              <span className="text-xs text-gray-400 bg-gray-100 px-1.5 py-0.5 rounded-full flex-shrink-0">+{hiddenCount}</span>
            )}
          </>
        )}
      </div>

      <div className="no-drag flex items-center gap-0.5 flex-shrink-0">
        <div className="w-px h-5 bg-gray-200 flex-shrink-0 mr-1" />
        <button onClick={onExit} className="w-7 h-7 rounded-lg hover:bg-indigo-50 flex items-center justify-center text-gray-400 hover:text-indigo-500 transition-colors" title="Open main view">
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4" />
          </svg>
        </button>
      </div>
    </div>
  )
}

function WidgetTaskChip({ task, onToggle }: { task: Task; onToggle: (id: string) => void }) {
  const dotColor = PRIORITY_CONFIG[task.priority].dot
  return (
    <div className="flex items-center gap-1 bg-gray-50 hover:bg-gray-100 border border-gray-200 rounded-full px-2 py-1 flex-shrink-0 max-w-[120px] transition-colors group cursor-default">
      <button onClick={(e) => { onToggle(task.id); triggerEffect(e.currentTarget) }}
        className="w-3.5 h-3.5 rounded-full border border-gray-300 group-hover:border-indigo-400 flex-shrink-0 flex items-center justify-center transition-colors hover:bg-indigo-50">
        <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} />
      </button>
      <span className="text-xs text-gray-700 truncate">{task.title}</span>
    </div>
  )
}
