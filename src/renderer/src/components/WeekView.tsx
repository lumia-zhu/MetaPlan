/**
 * WeekView —— 周视图容器
 *
 * 加载「含今天在内的前 7 天」的 tracker 事件 + 活跃度数据，
 * 聚合后交给子图表组件渲染。
 *
 * 周范围 = 滚动窗口（不按自然周），weekEndDate 默认为今天。
 */

import { pairStuckEvents } from '../services/tracker/stuck-pairs'
import { useState, useEffect, useMemo } from 'react'
import type { ReactNode } from 'react'
import type { TrackEvent, DailySummary } from '../services/tracker'
import { buildDailySummary } from '../services/tracker'
import type { ActivityRecord } from './ActivityHeatmap'
import { getActiveRatio } from './ActivityHeatmap'
import type { TaskDurationItem, StuckMark } from './TaskDurationChart'
import WeekCompletionBars, { getEffectiveMoodForWeekDayIndex, getMoodBarFillColor } from './WeekCompletionBars'
import WeekMetricCards from './WeekMetricCards'
import WeekTaskRanking from './WeekTaskRanking'
import WeekHeatmapGrid, { computeWeekActiveTimeRange } from './WeekHeatmapGrid'
import WeekRhythmChart from './WeekRhythmChart'
import AppUsageRanking from './AppUsageRanking'
import ChartInfoTooltip from './ChartInfoTooltip'
import type { VisualFocusType } from './ReflectionChat'
import { tracker } from '../services/tracker'
import type { DailyMoodRecord } from '../types'
import { MOOD_LABELS, parseMoodRecord, type MoodValue } from '../utils/mood'

// ===================== 类型 =====================

/** 周视图中每一天的数据包 */
export interface WeekDayData {
  date: string               // 'YYYY-MM-DD'
  weekday: string            // 'Mon' … 'Sun'
  weekdayShort: string       // 'Mon' … 'Sun'
  dateLabel: string           // 'M/d' e.g. '3/19'
  dateFull: string            // 'Mar 19 Thu'
  events: TrackEvent[]
  activity: ActivityRecord[]
  summary: DailySummary
  /** 该天的使用总时长（分钟） */
  totalUsageMinutes: number
  /** 该天是否有实际数据（events 或 activity 有记录） */
  hasData: boolean
  /** 该天的任务用时列表（带日期标签） */
  taskDurations: (TaskDurationItem & { date: string; weekday: string; dateLabel: string; dateFull: string })[]
  /** 该天的心情记录，缺失时为 null */
  moodRecord: DailyMoodRecord | null
}

export interface WeekActiveHighlight {
  id: string
  type: VisualFocusType
  value: string
  startHour?: number
  endHour?: number
  appNames?: string[]
}

// ===================== 常量 =====================

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MOOD_SATURATION_PREVIEW_VALUES: readonly (MoodValue | null)[] = [1, 3, 5, null, 4, null, 2]
const MOOD_LINE_MISSING_PREVIEW_VALUES: readonly (MoodValue | null)[] = [5, 4, null, 2, null, 4, 5]

function ChartFocusSection({
  id,
  children,
}: {
  id: string
  children: ReactNode
}) {
  return (
    <div id={id} className="relative rounded-xl transition-[filter] duration-200">
      {children}
    </div>
  )
}

// ===================== 工具函数 =====================

/** 日期加减 n 天，返回 YYYY-MM-DD */
function shiftDate(dateStr: string, days: number): string {
  const d = new Date(dateStr + 'T00:00:00')
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 获取含 endDate 在内的前 7 天日期数组（从旧到新） */
export function getWeekDates(endDate: string): string[] {
  return Array.from({ length: 7 }, (_, i) => shiftDate(endDate, -(6 - i)))
}

/** YYYY-MM-DD → 'M/d' */
function toShortLabel(dateStr: string): string {
  const d = new Date(dateStr + 'T00:00:00')
  return `${d.getMonth() + 1}/${d.getDate()}`
}

/** YYYY-MM-DD → 'Mar 19 Thu' */
function toFullLabel(dateStr: string): string {
  const d = new Date(dateStr + 'T00:00:00')
  const monthDay = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  return `${monthDay} ${WEEKDAYS[d.getDay()]}`
}

/** YYYY-MM-DD → 周几 */
function toWeekday(dateStr: string): string {
  return WEEKDAYS[new Date(dateStr + 'T00:00:00').getDay()]
}

/** YYYY-MM-DD → 周几短（一个字） */
function toWeekdayShort(dateStr: string): string {
  return WEEKDAYS_SHORT[new Date(dateStr + 'T00:00:00').getDay()]
}

/** 从事件流构建任务用时列表（和 ReflectionView 中相同逻辑） */
function buildTaskDurationsFromEvents(
  events: TrackEvent[],
  date: string,
): (TaskDurationItem & { date: string; weekday: string; dateLabel: string; dateFull: string })[] {
  const durationMap = new Map<string, number>()
  const everTaskDone = new Set<string>()
  const macroCompleted = new Set<string>()
  const sessionStartMap = new Map<string, { timestamp: number; taskTitle: string }>()
  const sessionOrderByTask = new Map<string, { sessionId: string; durationSec: number }[]>()

  for (const e of events) {
    if (e.type === 'session.started') {
      const p = e.payload as { sessionId: string; taskTitle: string }
      sessionStartMap.set(p.sessionId, { timestamp: e.timestamp, taskTitle: p.taskTitle })
    }
    if (e.type === 'session.ended') {
      const p = e.payload as { sessionId: string; taskTitle: string; totalDurationSeconds: number; endReason: string }
      durationMap.set(p.taskTitle, (durationMap.get(p.taskTitle) || 0) + p.totalDurationSeconds)
      if (!sessionOrderByTask.has(p.taskTitle)) sessionOrderByTask.set(p.taskTitle, [])
      sessionOrderByTask.get(p.taskTitle)?.push({ sessionId: p.sessionId, durationSec: p.totalDurationSeconds })
      if (p.endReason === 'task_done') everTaskDone.add(p.taskTitle)
    }
    if (e.type === 'session.macro_completed') {
      const p = e.payload as { taskTitle: string }
      macroCompleted.add(p.taskTitle)
    }
  }

  // 收集卡顿标记
  const stuckMarksByTask = new Map<string, StuckMark[]>()
  const { reasonByTrigger } = pairStuckEvents(events)
  for (const e of events) {
    if (e.type === 'stuck.triggered') {
      const p = e.payload as { sessionId: string; microAction: string; elapsedSeconds: number }
      const sessionInfo = sessionStartMap.get(p.sessionId)
      if (!sessionInfo) continue
      const taskTitle = sessionInfo.taskTitle
      const sessionsOfTask = sessionOrderByTask.get(taskTitle) || []
      let cumulativeBefore = 0
      for (const s of sessionsOfTask) {
        if (s.sessionId === p.sessionId) break
        cumulativeBefore += s.durationSec
      }
      const offsetSeconds = Math.round(cumulativeBefore + p.elapsedSeconds)

      const reason = reasonByTrigger.get(e) ?? ''
      let resolved = false
      for (const re of events) {
        if (re.timestamp <= e.timestamp) continue
        const rp = re.payload as { sessionId?: string }
        if (rp.sessionId !== p.sessionId) continue
        if (['stuck.pivot_chosen', 'exec.micro_started', 'exec.micro_completed', 'exec.flow_entered'].includes(re.type)) {
          resolved = true
          break
        }
      }

      const mark: StuckMark = { offsetSeconds, microAction: p.microAction, reason, resolved }
      if (!stuckMarksByTask.has(taskTitle)) stuckMarksByTask.set(taskTitle, [])
      stuckMarksByTask.get(taskTitle)?.push(mark)
    }
  }

  const weekday = toWeekday(date)
  const dateLabel = toShortLabel(date)
  const dateFull = toFullLabel(date)

  return Array.from(durationMap.entries())
    .map(([title, sec]) => ({
      title,
      durationSec: Math.round(sec),
      durationMin: Math.round(sec / 60),
      completed: everTaskDone.has(title) || macroCompleted.has(title),
      stuckMarks: stuckMarksByTask.get(title) || [],
      date,
      weekday,
      dateLabel,
      dateFull,
    }))
    .filter(d => d.durationSec > 0)
    .sort((a, b) => b.durationSec - a.durationSec)
}

// ===================== Props =====================

interface WeekViewProps {
  weekEndDate: string    // 周范围的末日（默认今天）
  /** 数据加载完成后通知父组件（用于 AI 反思上下文构建） */
  onDataReady?: (data: WeekDayData[]) => void
  /** AI 聊天侧边栏是否展开（影响布局宽度） */
  chatOpen?: boolean
  activeHighlight?: WeekActiveHighlight | null
}

function WeekCompletionSection({
  days,
  barsOnly,
  colorMode,
  moodPreviewValues,
  lineMoodPreviewValues,
  lineMissingMoodMode,
  moodPointsOnly,
  hidePctLabels,
  moodAxisLabelMode,
  moodPointMode,
  showMoodAxis,
  toggleMoodTrend = false,
  initialShowMoodTrend = false,
  missingMoodStyle,
  showMoodLegend,
  heading = 'Daily task completion',
}: {
  days: WeekDayData[]
  /** 为 true 时与 WeekCompletionBars 的 barsOnly 一致，仅柱状图 */
  barsOnly?: boolean
  /** 柱子颜色模式，预览用来展示心情色阶 */
  colorMode?: 'single' | 'moodSaturation'
  /** 预览用模拟心情：null 表示未记录 */
  moodPreviewValues?: readonly (MoodValue | null)[]
  /** 折线预览用模拟心情：null 表示未记录 */
  lineMoodPreviewValues?: readonly (MoodValue | null)[]
  /** 折线遇到未记录心情时的处理方式 */
  lineMissingMoodMode?: 'fillDemo' | 'breakOnMissing' | 'carryForwardDotted'
  /** 为 true 时只展示心情点，不绘制点之间的连线 */
  moodPointsOnly?: boolean
  /** 为 true 时隐藏完成率数字标签，避免遮挡心情点 */
  hidePctLabels?: boolean
  /** 右侧心情轴标签样式 */
  moodAxisLabelMode?: 'numeric' | 'textOnly'
  /** 心情折线点样式 */
  moodPointMode?: 'dot' | 'emoji'
  /** 是否显示右侧心情轴 */
  showMoodAxis?: boolean
  /** 是否显示“显示/隐藏心情趋势”切换按钮 */
  toggleMoodTrend?: boolean
  /** 切换按钮模式下是否初始显示心情趋势 */
  initialShowMoodTrend?: boolean
  /** 未记录心情的视觉样式 */
  missingMoodStyle?: 'gray' | 'whiteDashed'
  /** 是否展示心情色阶图例 */
  showMoodLegend?: boolean
  /** 区块标题（默认同上） */
  heading?: ReactNode
}) {
  const [showMoodTrend, setShowMoodTrend] = useState(initialShowMoodTrend)
  const effectiveBarsOnly = toggleMoodTrend ? !showMoodTrend : barsOnly
  const effectiveHidePctLabels = toggleMoodTrend && showMoodTrend ? true : hidePctLabels
  const effectiveMoodAxisLabelMode = toggleMoodTrend ? 'textOnly' : moodAxisLabelMode
  const reserveMoodAxisSpace = toggleMoodTrend && showMoodTrend && showMoodAxis !== false

  return (
    <>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-gray-500 uppercase tracking-wider">
          {heading}
          <ChartInfoTooltip width={240}>
            {barsOnly ? (
              <>
                <b>Daily task completion</b> = completed tasks that day ÷ all tasks that day × 100%.<br/><span className="text-gray-300">{colorMode === 'moodSaturation' ? 'This is a mood-color preview: bar color comes from a sample mood record; gray means no mood was logged that day.' : 'This is a bars-only preview without the mood line or right-hand scale.'}</span>
              </>
            ) : (
              <>
                <b>Daily task completion</b> = completed tasks that day ÷ all tasks that day × 100%.<br/><span className="text-gray-300">{moodPointsOnly ? 'This is a mood-dot preview: only days with a mood record show a point, with no connecting line.' : lineMissingMoodMode === 'carryForwardDotted' ? 'Bars show completion. The line is mood on a 1–5 scale. Days without a mood keep the previous point as a hollow gray marker and connect with a dotted line; if there is no earlier record, no placeholder is drawn.' : lineMissingMoodMode === 'breakOnMissing' ? 'This is a missing-mood preview: days without a mood hide the point and the line breaks around the gap.' : 'Bars show completion. The line is mood on a 1–5 scale, using the real record when available and a sample mood otherwise. On the right, 1 is very low and 5 is very happy.'}</span>
              </>
            )}
          </ChartInfoTooltip>
        </h3>
        {toggleMoodTrend ? (
          <MoodToggleButton
            active={showMoodTrend}
            onToggle={() => setShowMoodTrend(value => !value)}
            activeLabel="Hide mood trend"
            inactiveLabel="Show mood trend"
          />
        ) : null}
      </div>
      <WeekCompletionBars
        days={days}
        barsOnly={effectiveBarsOnly}
        colorMode={colorMode}
        moodPreviewValues={moodPreviewValues}
        lineMoodPreviewValues={lineMoodPreviewValues}
        lineMissingMoodMode={lineMissingMoodMode}
        moodPointsOnly={moodPointsOnly}
        hidePctLabels={effectiveHidePctLabels}
        moodAxisLabelMode={effectiveMoodAxisLabelMode}
        moodPointMode={moodPointMode}
        showMoodAxis={showMoodAxis}
        reserveMoodAxisSpace={reserveMoodAxisSpace}
        missingMoodStyle={missingMoodStyle}
        showMoodLegend={showMoodLegend}
      />
    </>
  )
}

function MoodToggleButton({
  active,
  onToggle,
  activeLabel,
  inactiveLabel,
}: {
  active: boolean
  onToggle: () => void
  activeLabel: string
  inactiveLabel: string
}) {
  return (
    <button
      type="button"
      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-medium leading-none transition-colors ${active ? 'border-indigo-200 bg-indigo-50 text-indigo-600 hover:bg-indigo-100' : 'border-gray-200 bg-white text-gray-500 hover:border-gray-300 hover:text-gray-700'}`}
      onClick={onToggle}
    >
      <span className={`text-base leading-none ${active ? 'text-indigo-400' : 'text-gray-300'}`} aria-hidden="true">
        {active ? '♥' : '♡'}
      </span>
      <span>{active ? activeLabel : inactiveLabel}</span>
    </button>
  )
}

function WeekMoodCompletionDemo({ days }: { days: WeekDayData[] }) {
  type Agg = { mood: number; completed: number; total: number; dayCount: number }

  const byMood = new Map<number, Agg>()
  days.forEach((day, i) => {
    const mood = getEffectiveMoodForWeekDayIndex(i, day.moodRecord?.mood)
    let row = byMood.get(mood)
    if (!row) {
      row = { mood, completed: 0, total: 0, dayCount: 0 }
      byMood.set(mood, row)
    }
    row.completed += day.summary.stats.completedMicroSteps
    row.total += day.summary.stats.totalMicroSteps
    row.dayCount += 1
  })

  const ranking = Array.from(byMood.values())
    .map(row => ({
      ...row,
      label: MOOD_LABELS.find(m => m.value === row.mood)?.label ?? `Level ${row.mood}`,
      rate: row.total > 0 ? Math.round((row.completed / row.total) * 100) : 0,
    }))
    .sort((a, b) => b.rate - a.rate || b.total - a.total)

  return (
    <div id="chart-week-mood-completion-demo" className="space-y-3">
      <div>
        <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider flex items-center gap-1.5">
          Task completion by mood
          <ChartInfoTooltip>
            Completions for the week grouped into 5 mood levels: completed steps ÷ total steps. Days without a mood use the same left-to-right sample levels as the chart above.
          </ChartInfoTooltip>
        </h3>
      </div>

      <div className="space-y-2">
        {ranking.map(item => {
          const barWidthPct = Math.max(item.rate, item.rate > 0 ? 4 : 0)
          const fill = getMoodBarFillColor(item.mood)

          return (
            <div
              key={item.mood}
              className="group relative flex items-center gap-2"
            >
              <span className="flex w-[72px] flex-shrink-0 items-center gap-1.5" title={item.label}>
                <span
                  className="h-5 w-5 flex-shrink-0 rounded-full border border-black/10 shadow-inner"
                  style={{ backgroundColor: fill }}
                />
                <span className="truncate text-2xs text-gray-600">{item.label}</span>
              </span>
              <div className="h-[22px] flex-1 overflow-hidden rounded-lg bg-gray-100">
                <div
                  className="h-full rounded-lg transition-all duration-700 ease-out"
                  style={{ width: `${barWidthPct}%`, backgroundColor: fill }}
                />
              </div>
              <span className="w-9 flex-shrink-0 text-right font-mono text-xxs text-gray-500 tabular-nums">
                {item.rate}%
              </span>
              <span className="pointer-events-none absolute right-12 top-1/2 z-50 -translate-y-1/2 whitespace-nowrap rounded-lg bg-gray-800 px-2.5 py-1.5 text-[11px] leading-none text-white opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100">
                {item.completed} of {item.total} completed across {item.dayCount} {item.dayCount === 1 ? "day" : "days"}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ===================== 主组件 =====================

export default function WeekView({ weekEndDate, onDataReady, chatOpen, activeHighlight }: WeekViewProps) {
  const [weekData, setWeekData] = useState<WeekDayData[]>([])
  const [loading, setLoading] = useState(true)
  const [showActivityMood, setShowActivityMood] = useState(false)

  // 计算 7 天日期
  const weekDates = useMemo(() => getWeekDates(weekEndDate), [weekEndDate])

  // 并行加载 7 天数据
  useEffect(() => {
    let cancelled = false
    async function loadWeek() {
      setLoading(true)
      try {
        // 如果今天在范围内，先 flush tracker
        const today = new Date().toISOString().slice(0, 10)
        if (weekDates.includes(today)) {
          await tracker.flushAsync()
        }

        const results = await Promise.all(
          weekDates.map(async (date) => {
            const [rawEvents, rawActivity, rawMood] = await Promise.all([
              window.electronAPI.loadTrackerEvents(date),
              window.electronAPI.loadActivityData(date),
              window.electronAPI.loadMoodRecord(date),
            ])
            return { date, rawEvents, rawActivity, rawMood }
          })
        )

        if (cancelled) return

        const days: WeekDayData[] = results.map(({ date, rawEvents, rawActivity, rawMood }) => {
          const events = rawEvents as TrackEvent[]
          const activity = rawActivity as ActivityRecord[]
          const summary = buildDailySummary(date, events)
          const totalUsageMinutes = Math.round(
            activity.reduce((sum, r) => sum + getActiveRatio(r) * 0.5, 0)
          )
          const taskDurations = buildTaskDurationsFromEvents(events, date)

          return {
            date,
            weekday: toWeekday(date),
            weekdayShort: toWeekdayShort(date),
            dateLabel: toShortLabel(date),
            dateFull: toFullLabel(date),
            events,
            activity,
            summary,
            totalUsageMinutes,
            hasData: events.length > 0 || activity.length > 0,
            taskDurations,
            moodRecord: parseMoodRecord(rawMood),
          }
        })

        setWeekData(days)
        onDataReady?.(days)
      } catch (e) {
        console.error('[WeekView] 加载周数据失败:', e)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    loadWeek()
    return () => { cancelled = true }
  }, [weekDates]) // eslint-disable-line react-hooks/exhaustive-deps

  // 热力图与节奏曲线共享的动态时间范围（必须在所有早期 return 之前调用）
  const { rangeStart: weekRangeStart, rangeEnd: weekRangeEnd } = useMemo(
    () => computeWeekActiveTimeRange(weekData),
    [weekData],
  )

  const highlightedMetric = activeHighlight?.type === 'metric' ? activeHighlight.value : null
  const highlightedTask = activeHighlight?.type === 'task-duration' ? activeHighlight.value : null
  const highlightedApps = activeHighlight?.type === 'app-usage'
    ? activeHighlight.appNames ?? [activeHighlight.value]
    : null
  const highlightedHour = activeHighlight?.type === 'activity-hour'
    ? Number(activeHighlight.value)
    : null
  const highlightedRange = activeHighlight?.type === 'activity-range' && activeHighlight.startHour != null && activeHighlight.endHour != null
    ? { startHour: activeHighlight.startHour, endHour: activeHighlight.endHour }
    : null
  const highlightPulseKey = activeHighlight?.id

  // 有数据的天数
  const daysWithData = weekData.filter(d => d.hasData).length

  // ---- 加载中 ----
  if (loading) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin" />
          <p className="text-sm text-gray-400">Loading this week…</p>
        </div>
      </div>
    )
  }

  // ---- 全部 7 天无数据 ----
  if (daysWithData === 0) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="text-center px-8">
          <p className="text-4xl mb-3">📭</p>
          <p className="text-sm text-gray-500 font-medium mb-1">
            No data for this week yet
          </p>
          <p className="text-xs text-gray-400">
            Try another week?
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="p-6 space-y-6 transition-all duration-400 max-w-2xl mx-auto">
      {/* 每日完成率条形图 */}
      <ChartFocusSection id="chart-week-completion">
        <WeekCompletionSection
          days={weekData}
          toggleMoodTrend
          lineMissingMoodMode="carryForwardDotted"
          moodPointMode="emoji"
          showMoodAxis={false}
        />
      </ChartFocusSection>

      {/* 周汇总指标卡片 */}
      <ChartFocusSection id="chart-week-metrics">
        <WeekMetricCards days={weekData} highlightMetric={highlightedMetric} />
      </ChartFocusSection>

      {/* 分隔线 */}
      <div className="border-t border-gray-100" />

      {/* 周任务用时排行 Top 10 */}
      <ChartFocusSection id="chart-week-ranking">
        <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">
          Weekly task time
        </h3>
        <WeekTaskRanking days={weekData} highlightTask={highlightedTask} highlightPulseKey={highlightPulseKey} />
      </ChartFocusSection>

      {/* 分隔线 */}
      <div className="border-t border-gray-100" />

      {/* 电脑活动分布（折线图 + 热力网格，共享 x 轴） */}
      <ChartFocusSection id="chart-week-heatmap">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold uppercase tracking-wider text-gray-500">
            Computer activity
            <ChartInfoTooltip>
              <b>Active computer time per hour</b> (line) = minutes the computer was actually used in that hour (0–60). A higher line means more use. In the weekly view, the area stacks multiple days.<br/><br/><b>Computer activity per hour</b> (color blocks) = detected use in that hour ÷ 1 hour. Darker means more use.<br/><span className="text-gray-300 mt-1 inline-block">One minute without mouse or keyboard input is treated as inactive.</span>
            </ChartInfoTooltip>
          </h3>
          <MoodToggleButton
            active={showActivityMood}
            onToggle={() => setShowActivityMood(value => !value)}
            activeLabel="Hide mood"
            inactiveLabel="Show mood"
          />
        </div>
        <div id="chart-week-rhythm">
          <WeekRhythmChart days={weekData} rangeStart={weekRangeStart} rangeEnd={weekRangeEnd} />
        </div>
        <div className="mt-0">
          <WeekHeatmapGrid
            days={weekData}
            rangeStart={weekRangeStart}
            rangeEnd={weekRangeEnd}
            showMoodColumn={showActivityMood}
            highlightHour={highlightedHour}
            highlightRange={highlightedRange}
            highlightPulseKey={highlightPulseKey}
          />
        </div>
      </ChartFocusSection>

      {/* 分隔线 */}
      <div className="border-t border-gray-100" />

      {/* 应用使用时长排行（周聚合，默认 Top 5，可展开） */}
      <ChartFocusSection id="chart-week-app-usage">
        <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3 flex items-center gap-1.5">
          Weekly app usage
          <ChartInfoTooltip>
            Foreground-app time across the 7 days, counted only while the computer is active. MetaPlan, File Explorer, terminals, and similar utility apps are excluded automatically.
          </ChartInfoTooltip>
        </h3>
        <AppUsageRanking data={weekData.flatMap((d) => d.activity)} highlightApps={highlightedApps} highlightPulseKey={highlightPulseKey} />
      </ChartFocusSection>

    </div>
  )
}
