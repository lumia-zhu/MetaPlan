import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import type { Task, UserProfile } from './types'
import { EMPTY_PROFILE } from './types'
import type { AIConfig } from './services/ai'
import { DEFAULT_AI_CONFIG } from './services/ai'
import type { FocusSession } from './components/WidgetView'
import { tracker } from './services/tracker'
import { aiCache } from './services/ai-cache'
import type { CarryOverGroup } from './components/CarryOverBanner'
import TitleBar from './components/TitleBar'
import NoteEditor from './components/NoteEditor'
import WidgetView from './components/WidgetView'
import StandbyWidget from './components/StandbyWidget'
import AISettings from './components/AISettings'
import ProfileSettings from './components/ProfileSettings'
import ReflectionView from './components/ReflectionView'
import QuickFocusEndDialog from './components/QuickFocusEndDialog'
import type { SettingsInput } from '../../shared/settings'
import MemoryPanel from './components/MemoryPanel'
import { loadMemory } from './services/memory-manager'

import { useDateNavigation, getToday } from './hooks/useDateNavigation'
import { useWidgetMode } from './hooks/useWidgetMode'
import { useFocusSession } from './hooks/useFocusSession'
import { useAICache } from './hooks/useAICache'

const REFLECTION_REMINDER_STORAGE_KEY = 'reflectionReminderPendingDate'
const ACTIVE_VIEW_STORAGE_KEY = 'activeView'
const ACTIVE_VIEW_REFLECTION = 'reflection'
const MAIN_WIDTH = 480
const MAIN_HEIGHT = 760

const getTasksCacheKey = (date: string) => `tasksCache-${date}`

function normalizeProfile(profile: Record<string, unknown> | null | undefined): UserProfile {
  return {
    preferredName: String(profile?.preferredName || ''),
    major: String(profile?.major || ''),
    grade: String(profile?.grade || ''),
    challenges: Array.isArray(profile?.challenges) ? profile.challenges.map(String) : [],
    workplaces: Array.isArray(profile?.workplaces) ? profile.workplaces.map(String) : [],
    planTime: profile?.planTime ? String(profile.planTime) : null,
    reflectionTime: profile?.reflectionTime ? String(profile.reflectionTime) : null,
  }
}

function markReflectionActive(): void {
  try {
    localStorage.setItem(ACTIVE_VIEW_STORAGE_KEY, ACTIVE_VIEW_REFLECTION)
  } catch {
    // 忽略 localStorage 不可用的情况；最坏只是不恢复反思页。
  }
}

function clearActiveView(): void {
  try {
    localStorage.removeItem(ACTIVE_VIEW_STORAGE_KEY)
  } catch {
    // 忽略 localStorage 不可用的情况。
  }
}

function shouldRestoreReflection(): boolean {
  try {
    return localStorage.getItem(ACTIVE_VIEW_STORAGE_KEY) === ACTIVE_VIEW_REFLECTION
  } catch {
    return false
  }
}

export default function App() {
  const [tasks, setTasks] = useState<Task[]>([])
  const [loading, setLoading] = useState(true)
  const [isWidgetMode, setIsWidgetMode] = useState(false)
  const [initializing, setInitializing] = useState(true)

  // -------- 日期导航 --------
  const {
    currentDate, setCurrentDate, isToday,
    goPrevDate, goNextDate, goToday, jumpToDate,
  } = useDateNavigation()

  // -------- AI 配置 --------
  const [aiConfig, setAIConfig] = useState<AIConfig>({ ...DEFAULT_AI_CONFIG })
  const [showAISettings, setShowAISettings] = useState(false)

  // -------- 用户资料 --------
  const [userProfile, setUserProfile] = useState<UserProfile>({ ...EMPTY_PROFILE })
  const [showProfile, setShowProfile] = useState(false)

  // -------- AI 记忆面板 --------
  const [showMemory, setShowMemory] = useState(false)
  const [hasMemory, setHasMemory] = useState(false)

  // -------- 主窗口 → 小组件的任务传递 --------
  const [pendingStandbyTaskId, setPendingStandbyTaskId] = useState<string | null>(null)

  // -------- 每日反思提醒红点 --------
  const [reflectionReminderPending, setReflectionReminderPending] = useState(() => {
    try {
      return localStorage.getItem(REFLECTION_REMINDER_STORAGE_KEY) === getToday()
    } catch {
      return false
    }
  })

  // -------- 专注会话 --------
  const focusSession = useFocusSession({
    tasks, setTasks, aiConfig,
    isWidgetMode, setIsWidgetMode,
    setIsStandbyMode: (v: boolean) => widgetMode.setIsStandbyMode(v),
    loading,
  })

  // -------- Widget 模式 --------
  const widgetMode = useWidgetMode({
    session: focusSession.session,
    setSession: focusSession.setSession,
    isWidgetMode, setIsWidgetMode,
    setCurrentDate,
  })

  // -------- AI 缓存预加载 --------
  const { handlePrefetchTask } = useAICache(tasks, aiConfig, loading, isWidgetMode)

  // -------- 搬迁状态（聚合多天） --------
  const [carryOverGroups, setCarryOverGroups] = useState<CarryOverGroup[]>([])

  // 防止切换日期时用旧 tasks 写入新日期
  const tasksLoadedForDate = useRef<string | null>(null)

  const clearReflectionReminder = useCallback(() => {
    setReflectionReminderPending(false)
    try {
      localStorage.removeItem(REFLECTION_REMINDER_STORAGE_KEY)
    } catch {
      // 忽略 localStorage 不可用的情况，红点状态只影响 UI 提醒。
    }
  }, [])

  const loadLocalState = useCallback(async () => {
    const [savedConfig, savedProfile, memoryStore] = await Promise.all([
      window.electronAPI.loadAIConfig().catch(() => null),
      window.electronAPI.loadProfile().catch(() => null),
      loadMemory().catch(() => null),
    ])

    setAIConfig(savedConfig ?? DEFAULT_AI_CONFIG)
    setUserProfile(normalizeProfile(savedProfile))
    setHasMemory(
      !!memoryStore && (
        memoryStore.sessions.length > 0 ||
        memoryStore.commitments.length > 0 ||
        memoryStore.firstSteps.length > 0 ||
        memoryStore.stableFirstSteps.length > 0 ||
        memoryStore.stuckReasons.length > 0 ||
        memoryStore.hintFeedback.length > 0
      ),
    )
  }, [])

  const openReflection = useCallback(() => {
    clearReflectionReminder()
    markReflectionActive()
    widgetMode.setShowReflection(true)
  }, [clearReflectionReminder, widgetMode])

  // -------- 初始化追踪器 --------
  const trackerInited = useRef(false)
  useEffect(() => {
    if (trackerInited.current) return
    trackerInited.current = true
    tracker.init()
    tracker.track('app.launched', {})
    return () => tracker.destroy()
  }, [])

  // -------- 监听每日反思提醒：到点后显示红点，直到用户打开反思 --------
  useEffect(() => {
    window.electronAPI.onReflectionReminderPending((date) => {
      setReflectionReminderPending(date === getToday())
      try {
        localStorage.setItem(REFLECTION_REMINDER_STORAGE_KEY, date)
      } catch {
        // 忽略 localStorage 不可用的情况，本次运行仍会显示红点。
      }
    })
  }, [])

  useEffect(() => {
    if (widgetMode.showReflection) clearReflectionReminder()
  }, [clearReflectionReminder, widgetMode.showReflection])

  // -------- 启动初始化：配置/资料/记忆 并行加载 --------
  useEffect(() => {
    const bootstrap = async () => {
      try {
        const [windowMode] = await Promise.all([
          window.electronAPI.getWindowMode().catch(() => null),
          loadLocalState(),
        ])
        if (windowMode?.isWidgetMode) {
          setIsWidgetMode(true)
          const savedSession = localStorage.getItem('focusSession')
          if (!savedSession) {
            widgetMode.setIsStandbyMode(true)
          }
        } else if (shouldRestoreReflection()) {
          widgetMode.setShowReflection(true)
        }
      } catch (e) {
        console.error('启动初始化失败:', e)
      } finally {
        setInitializing(false)
      }
    }
    bootstrap()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // -------- 按日期加载任务 + 搬迁检测 --------
  useEffect(() => {
    if (initializing) return
    tasksLoadedForDate.current = null

    // 先用 localStorage 缓存立即渲染，减少白屏等待
    const cacheKey = getTasksCacheKey(currentDate)
    try {
      const cached = localStorage.getItem(cacheKey)
      if (cached) {
        const cachedTasks = JSON.parse(cached) as Task[]
        if (cachedTasks.length > 0) {
          setTasks(cachedTasks)
          tasksLoadedForDate.current = currentDate
          setLoading(false)
        }
      }
    } catch { /* 缓存解析失败忽略 */ }

    const loadDailyTasks = async () => {
      try {
        const savedTasks = await window.electronAPI.loadTasks(currentDate)
        setTasks(savedTasks as Task[])
        tasksLoadedForDate.current = currentDate

        // 更新缓存
        try { localStorage.setItem(cacheKey, JSON.stringify(savedTasks)) } catch { /* quota */ }

        // Widget 模式恢复（仅首次加载）
        if (loading) {
          try {
            const windowMode = await window.electronAPI.getWindowMode()
            if (windowMode?.isWidgetMode) {
              const savedSession = localStorage.getItem('focusSession')
              const savedSessionId = localStorage.getItem('focusSessionId')
              if (savedSession) {
                try {
                  const restored = JSON.parse(savedSession) as FocusSession
                  restored.startTime = Date.now()

                  if (restored.isQuickFocus) {
                    focusSession.setSession(restored)
                    if (savedSessionId) focusSession.sessionIdRef.current = savedSessionId
                  } else {
                    const loadedTasks = savedTasks as Task[]
                    const task = loadedTasks.find(t => t.id === restored.taskId)
                    if (task && !task.completed) {
                      focusSession.setSession(restored)
                      if (savedSessionId) focusSession.sessionIdRef.current = savedSessionId
                    } else {
                      localStorage.removeItem('focusSession')
                      localStorage.removeItem('focusSessionId')
                    }
                  }
                } catch {
                  localStorage.removeItem('focusSession')
                  localStorage.removeItem('focusSessionId')
                }
              }
            }
          } catch { /* ignore */ }
        }

        // 搬迁检测（聚合多天）
        try {
          const groups = await window.electronAPI.findAllCarryOver(currentDate)
          if (groups && groups.length > 0) {
            const totalCount = groups.reduce((s, g) => s + g.tasks.length, 0)
            const dismissKey = `carryOverDismissed-${currentDate}`
            const dismissedCount = parseInt(localStorage.getItem(dismissKey) || '0', 10)
            if (totalCount > dismissedCount) {
              setCarryOverGroups(groups.map(g => ({
                fromDate: g.fromDate,
                tasks: g.tasks as Task[],
              })))
            } else {
              setCarryOverGroups([])
            }
          } else {
            setCarryOverGroups([])
            }
          } catch (err) {
            console.error('[CarryOver] 检测失败:', err)
        }
      } catch (e) {
        console.error('加载任务数据失败:', e)
      } finally {
        setLoading(false)
      }
    }
    loadDailyTasks()
  }, [initializing, currentDate]) // eslint-disable-line react-hooks/exhaustive-deps

  // -------- 数据自动保存 + 托盘同步 --------
  const saveTasks = useCallback(async (date: string, newTasks: Task[]) => {
    try {
      await window.electronAPI.saveTasks(date, newTasks)
      try { localStorage.setItem(getTasksCacheKey(date), JSON.stringify(newTasks)) } catch { /* quota */ }
    } catch (e) {
      console.error('保存任务失败:', e)
    }
  }, [])

  useEffect(() => {
    if (!loading && tasksLoadedForDate.current === currentDate) {
      saveTasks(currentDate, tasks)
      const count = tasks.filter(t => !t.completed).length
      window.electronAPI.updateTrayCount(count)
    }
  }, [tasks, loading, currentDate, saveTasks])

  // -------- Widget 快速添加/删除任务 --------
  const handleQuickAddTask = useCallback((title: string, id: string) => {
    setTasks(prev => [...prev, {
      id,
      title,
      note: '',
      priority: 'medium' as const,
      completed: false,
      createdAt: Date.now(),
    }])
    tracker.track('task.created', { taskId: id, title, source: 'quick-add' })
  }, [setTasks])

  const handleDeleteTask = useCallback((taskId: string) => {
    setTasks(prev => prev.filter(t => t.id !== taskId))
    tracker.track('task.deleted', { taskId })
  }, [setTasks])

  // -------- AI 配置保存 --------
  const handleSaveAIConfig = async (cfg: SettingsInput) => {
    const saved = await window.electronAPI.saveAIConfig(cfg)
    aiCache.clearAll()
    setAIConfig(saved)
    tracker.track('settings.saved', { settingType: 'ai_config' })
  }

  // -------- 个人资料保存 --------
  const handleSaveProfile = async (p: UserProfile) => {
    setUserProfile(p)
    tracker.track('settings.saved', { settingType: 'profile' })
    try {
      await window.electronAPI.saveProfile(p as unknown as Record<string, unknown>)
    } catch (e) {
      console.error('保存个人资料失败:', e)
    }
  }

  const hasProfile = !!(userProfile.preferredName || userProfile.major || userProfile.grade)

  // -------- 搬迁操作（支持多天） --------
  const handleCarryOver = async (dateTaskMap: Record<string, string[]>) => {
    try {
      const ok = await window.electronAPI.multiCarryOverTasks(dateTaskMap, currentDate)
      if (ok) {
        for (const [fromDate, taskIds] of Object.entries(dateTaskMap)) {
          tracker.track('task.carried_over', { taskIds, fromDate })
        }
        const refreshed = await window.electronAPI.loadTasks(currentDate)
        setTasks(refreshed as Task[])
        setCarryOverGroups([])
      }
    } catch (e) {
      console.error('[CarryOver] 搬迁失败:', e)
    }
  }

  const handleDismissCarryOver = (source: 'collapsed' | 'expanded') => {
    const totalCount = carryOverGroups.reduce((s, g) => s + g.tasks.length, 0)
    localStorage.setItem(`carryOverDismissed-${currentDate}`, String(totalCount))
    tracker.track('task.carry_over_dismissed', {
      date: currentDate,
      totalCount,
      groupCount: carryOverGroups.length,
      fromDates: carryOverGroups.map(g => g.fromDate),
      source,
    }, { date: currentDate, logicalDate: currentDate })
    setCarryOverGroups([])
  }

  const handleClearCompleted = () => {
    const count = tasks.filter(t => t.completed).length
    if (count > 0) tracker.track('task.cleared_completed', { count })
    setTasks(prev => prev.filter(t => !t.completed))
  }

  // -------- 数据分组 --------
  const pendingTasks = tasks.filter(t => !t.completed)
  const completedTasks = tasks.filter(t => t.completed)

  const handleCloseReflection = useCallback(() => {
    clearActiveView()
    widgetMode.setShowReflection(false)
  }, [widgetMode])

  // 如果锁屏/唤醒后 React 状态回到主界面，主动把 Electron 窗口缩回主界面尺寸。
  useEffect(() => {
    if (initializing || loading || isWidgetMode || widgetMode.showReflection) return
    clearActiveView()
    window.electronAPI.resizeMainWindow(MAIN_WIDTH, MAIN_HEIGHT)
  }, [initializing, isWidgetMode, loading, widgetMode.showReflection])

  // -------- 初始化 --------
  if (initializing) {
    return (
      <div className="h-screen flex flex-col bg-white">
        <div className="h-full flex items-center justify-center">
          <div className="flex flex-col items-center gap-3">
            <div className="w-8 h-8 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin" />
            <p className="text-sm text-gray-400">Loading...</p>
          </div>
        </div>
      </div>
    )
  }

  // -------- 加载中 --------
  if (loading) {
    return (
      <div className="h-screen flex flex-col bg-white">
        <div className="h-full flex items-center justify-center">
          <div className="flex flex-col items-center gap-3">
            <div className="w-8 h-8 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin" />
            <p className="text-sm text-gray-400">Loading...</p>
          </div>
        </div>
      </div>
    )
  }

  // -------- 待命 widget --------
  if (isWidgetMode && widgetMode.isStandbyMode) {
    return (
      <div className="w-full h-full overflow-hidden bg-transparent">
        <StandbyWidget
          tasks={tasks}
          aiConfig={aiConfig}
          preferredName={userProfile.preferredName}
          onStartMicro={focusSession.handleStandbyStartMicro}
          onResumePaused={focusSession.handleStandbyResume}
          onExpand={widgetMode.handleExpandFromStandby}
          onQuickAddTask={handleQuickAddTask}
          onDeleteTask={handleDeleteTask}
          pendingTaskId={pendingStandbyTaskId}
          onClearPendingTask={() => setPendingStandbyTaskId(null)}
        />
      </div>
    )
  }

  // -------- 执行 widget --------
  if (isWidgetMode) {
    return (
      <div className="w-full h-full bg-transparent overflow-hidden">
        <WidgetView
          tasks={tasks}
          session={focusSession.session}
          aiConfig={aiConfig}
          preferredName={userProfile.preferredName}
          focusTaskId={focusSession.focusTaskId}
          onToggle={focusSession.handleWidgetToggle}
          onExit={focusSession.handleExitWidget}
          onMicroComplete={focusSession.handleMicroComplete}
          onNextMicro={focusSession.handleNextMicro}
          onEnterFlow={focusSession.handleEnterFlow}
          onTaskDone={focusSession.handleTaskDone}
          onStuck={focusSession.handleStuck}
          onStuckToB={focusSession.handleStuckToB}
          onResume={focusSession.handleResume}
          onSubtaskDone={focusSession.handleSubtaskDone}
          onPause={focusSession.handlePause}
          onWidgetSubtaskToggle={focusSession.handleWidgetSubtaskToggle}
        />
      </div>
    )
  }

  // -------- 每日反思界面 --------
  if (widgetMode.showReflection) {
    return (
      <div className="h-screen bg-white overflow-hidden">
        <ReflectionView
          tasks={tasks}
          aiConfig={aiConfig}
          userProfile={userProfile}
          onClose={handleCloseReflection}
        />
      </div>
    )
  }

  // -------- 主界面 --------
  return (
    <div className="h-screen flex flex-col bg-white overflow-hidden">
      <TitleBar
        taskCount={pendingTasks.length}
        onOpenProfile={() => setShowProfile(true)}
        onOpenAISettings={() => setShowAISettings(true)}
        onOpenMemory={() => { tracker.track('memory.opened', {}); setShowMemory(true) }}
        onOpenReflection={openReflection}
        onEnterStandby={widgetMode.handleEnterStandby}
        hasProfile={hasProfile}
        hasMemory={hasMemory}
      />

      {aiConfig.provider === 'demo' && (
        <div className="bg-amber-50 text-amber-900 text-center text-xs py-2 font-medium">
          Demo · Synthetic tasks and simulated replies
        </div>
      )}
      <NoteEditor
        tasks={tasks} setTasks={setTasks}
        onFocusTask={(taskId: string) => {
          focusSession.handleFocusTask(taskId)
          setPendingStandbyTaskId(taskId)
          widgetMode.handleEnterStandby()
        }}
        onResumePaused={focusSession.handleResumePaused}
        onPrefetchTask={handlePrefetchTask}
        onCreateAndFocus={focusSession.handleCreateAndFocus}
        carryOverGroups={isToday ? carryOverGroups : []}
        onCarryOver={handleCarryOver}
        onDismissCarryOver={handleDismissCarryOver}
        isToday={isToday} currentDate={currentDate}
        onPrevDate={goPrevDate} onNextDate={goNextDate} onGoToday={goToday}
        onJumpToDate={jumpToDate}
      />

      <div className="flex-shrink-0 select-none">
        <div className="flex justify-center gap-2.5 -mt-3 mb-1.5 relative z-10">
          {isToday && (
            <button
              onClick={widgetMode.handleEnterStandby}
              className="flex items-center gap-1.5 px-5 py-2 rounded-full
                         bg-emerald-500 hover:bg-emerald-600
                         active:scale-95
                         text-white
                         text-xs font-semibold
                         shadow-sm shadow-emerald-200/50 hover:shadow-md hover:shadow-emerald-200/80
                         transition-all duration-200"
            >
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                  d="M9 9V4.5M9 9H4.5M9 9L3.75 3.75M9 15v4.5M9 15H4.5M9 15l-5.25 5.25M15 9h4.5M15 9V4.5M15 9l5.25-5.25M15 15h4.5M15 15v4.5m0-4.5l5.25 5.25" />
              </svg>
              Use desktop widget
            </button>
          )}
          <button
            onClick={openReflection}
            className="relative flex items-center gap-1.5 px-5 py-2 rounded-full
                       bg-emerald-500 hover:bg-emerald-600
                       active:scale-95
                       text-white
                       text-xs font-semibold
                       shadow-sm shadow-emerald-200/50 hover:shadow-md hover:shadow-emerald-200/80
                       transition-all duration-200"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z"
              />
            </svg>
            Reflect
            {reflectionReminderPending && (
              <span
                className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-red-500 ring-2 ring-white"
                aria-label="Reflection reminder"
              />
            )}
          </button>
        </div>

        {tasks.length > 0 && (
          <div className="px-5 py-1.5 flex items-center justify-between">
            <span className="text-xxs text-gray-400">
              {isToday
                ? completedTasks.length === 0
                  ? `${pendingTasks.length} task${pendingTasks.length === 1 ? '' : 's'} left today`
                  : completedTasks.length === tasks.length
                    ? 'All done for today! 🎉'
                    : `${completedTasks.length} done · ${pendingTasks.length} left 💪`
                : `${completedTasks.length} of ${tasks.length} completed`
              }
            </span>
            <div className="flex items-center gap-3">
              {completedTasks.length > 0 && (
                <>
                  <div className="flex items-center gap-1.5">
                    <div className="h-1.5 bg-gray-200 rounded-full overflow-hidden w-16">
                      <div
                        className="h-full bg-emerald-400 rounded-full transition-all duration-500"
                        style={{ width: `${(completedTasks.length / tasks.length) * 100}%` }}
                      />
                    </div>
                    <span className="text-xxs text-gray-400">
                      {Math.round((completedTasks.length / tasks.length) * 100)}%
                    </span>
                  </div>
                  <button
                    onClick={handleClearCompleted}
                    className="text-xxs text-gray-400 hover:text-red-400 transition-colors"
                  >
                    Clear completed
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* FocusFlow 覆盖层已废弃，专注启动统一走小组件入口 */}

      <AISettings
        visible={showAISettings}
        config={aiConfig}
        onSave={handleSaveAIConfig}
        onClose={() => setShowAISettings(false)}
      />

      <ProfileSettings
        visible={showProfile}
        profile={userProfile}
        onSave={handleSaveProfile}
        onClose={() => setShowProfile(false)}
      />

      <MemoryPanel
        visible={showMemory}
        onClose={() => setShowMemory(false)}
      />

      {focusSession.quickFocusEnd && (
        <QuickFocusEndDialog
          durationSeconds={focusSession.quickFocusEnd.durationSeconds}
          onConfirm={focusSession.handleQuickFocusConfirm}
          onSkip={focusSession.handleQuickFocusSkip}
        />
      )}
    </div>
  )
}
