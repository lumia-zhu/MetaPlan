/**
 * WeekCompletionBars —— 近 7 天每日完成率纵向柱状图
 *
 * X 轴：日期从左到右（M/d 周几缩写）
 * 左 Y 轴：完成率 0-100%
 * 右 Y 轴：心情 1-5，真实心情优先，缺失时按配置断开或用灰色占位延续。
 * hover 时 tooltip 显示 "完成 X/Y 步" 和当天心情。
 * 无数据天显示虚线占位 + "--"。
 */

import { useMemo, useRef, useState } from 'react'
import type { WeekDayData } from './WeekView'
import { getMoodOptions, getMoodThemeForDate, MOOD_LABELS, type MoodValue } from '../utils/mood'

interface Props {
  days: WeekDayData[]
  /** 为 true 时只保留完成率柱状图与左轴，隐藏心情折线与右侧 1–5 刻度 */
  barsOnly?: boolean
  /** 柱子颜色模式：默认单色；moodSaturation 用 1-5 心情色阶 */
  colorMode?: 'single' | 'moodSaturation'
  /** 预览用心情序列：1-5 为模拟心情，null 为模拟未记录 */
  moodPreviewValues?: readonly (MoodValue | null)[]
  /** 折线预览用心情序列：1-5 为模拟心情，null 为模拟未记录 */
  lineMoodPreviewValues?: readonly (MoodValue | null)[]
  /** 折线遇到未记录心情时的处理方式：默认沿用示例心情补齐 */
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
  /** 为 true 时即使隐藏心情趋势，也保留右侧心情轴宽度，避免图表切换时压缩 */
  reserveMoodAxisSpace?: boolean
  /** 未记录心情的视觉样式 */
  missingMoodStyle?: 'gray' | 'whiteDashed'
  /** 是否在图下方展示 1-5 心情色阶图例 */
  showMoodLegend?: boolean
}

/** 柱状图高度（px） */
const BAR_AREA_H = 120
/** 顶部留白，给标签腾出空间 */
const BAR_PAD_TOP = 22
/**
 * 从左到右 7 天的示例心情档位（1–5），与原先演示文案序列一致：
 * 很开心、还不错、一般、有点低、很低落、还不错、很开心。
 * 真实心情缺失时用于补齐 7 天折线，也用于底部「不同心情下的任务完成率」预览聚合。
 */
export const DEMO_MOOD_VALUES: readonly number[] = [5, 4, 3, 2, 1, 4, 5]

const SINGLE_BAR_COLOR = '#818cf8'
const MOOD_LINE_COLOR = '#4f46e5'
const MOOD_AXIS_LABELS = [5, 4, 3, 2, 1]
const PCT_LABEL_OFFSET_PX = 20
const PCT_LABEL_MIN_TOP_PX = -12
const HOVER_TOOLTIP_WIDTH = 156
const MISSING_MOOD_BAR_COLOR = '#d1d5db'
const MISSING_MOOD_LINE_COLOR = '#9ca3af'
const MOOD_POINT_STROKE_COLOR = '#cbd5e1'
const MOOD_POINT_STROKE_WIDTH = 1.5
const MOOD_SATURATION_COLORS: Record<MoodValue, string> = {
  1: '#eff3ff',
  2: '#bdd7e7',
  3: '#6baed6',
  4: '#3182bd',
  5: '#08519c',
}

/** 导出供周视图其他图表使用同一套填充色 */
export function getMoodBarFillColor(_mood: number): string {
  return SINGLE_BAR_COLOR
}

/** 周序列中的第几天（0-based）：有记录用真实 mood，否则用 DEMO_MOOD_VALUES 对应位置 */
export function getEffectiveMoodForWeekDayIndex(dayIndex: number, recordedMood: number | undefined | null): number {
  const m = recordedMood != null ? Number(recordedMood) : NaN
  if (Number.isInteger(m) && m >= 1 && m <= 5) return m
  const idx = ((dayIndex % DEMO_MOOD_VALUES.length) + DEMO_MOOD_VALUES.length) % DEMO_MOOD_VALUES.length
  return DEMO_MOOD_VALUES[idx]!
}

function getMoodLabel(mood: number): string {
  return MOOD_LABELS.find(item => item.value === mood)?.label ?? 'Not logged'
}

function getMoodEmoji(mood: number): string {
  return getMoodOptions(getMoodThemeForDate('')).find(item => item.value === mood)?.emoji ?? String(mood)
}

function getMoodSaturationMeta(day: WeekDayData, dayIndex: number, moodPreviewValues?: readonly (MoodValue | null)[]) {
  const previewMood = moodPreviewValues?.[dayIndex]
  const mood = previewMood !== undefined ? previewMood : day.moodRecord?.mood ?? null

  if (mood == null) {
    return {
      color: MISSING_MOOD_BAR_COLOR,
      title: 'Mood: not logged',
      isMissing: true,
    }
  }

  return {
    color: MOOD_SATURATION_COLORS[mood],
    title: `Mood: ${getMoodLabel(mood)} (${mood}/5)`,
    isMissing: false,
  }
}

export default function WeekCompletionBars({
  days,
  barsOnly = false,
  colorMode = 'single',
  moodPreviewValues,
  lineMoodPreviewValues,
  lineMissingMoodMode = 'fillDemo',
  moodPointsOnly = false,
  hidePctLabels = false,
  moodAxisLabelMode = 'numeric',
  moodPointMode = 'dot',
  showMoodAxis = true,
  reserveMoodAxisSpace = false,
  missingMoodStyle = 'gray',
  showMoodLegend = false,
}: Props) {
  const [hoveredDayIndex, setHoveredDayIndex] = useState<number | null>(null)
  const [hoveredBarRect, setHoveredBarRect] = useState<{ left: number; top: number; chartWidth: number } | null>(null)
  const chartAreaRef = useRef<HTMLDivElement>(null)
  const dayToX = (index: number) => ((index + 0.5) / days.length) * 100
  const moodToY = (mood: number) => ((5 - mood) / 4) * 100
  const useMoodSaturation = colorMode === 'moodSaturation'
  const shouldBreakOnMissingLineMood = lineMissingMoodMode === 'breakOnMissing'
  const shouldCarryForwardMissingMood = lineMissingMoodMode === 'carryForwardDotted'
  const shouldShowMoodAxis = (!barsOnly && showMoodAxis) || reserveMoodAxisSpace

  const moodPoints = barsOnly
    ? []
    : (() => {
      let lastKnownMood: number | null = null
      return days.map((day, index) => {
        const previewMood = lineMoodPreviewValues?.[index]
        const hasPreviewMood = previewMood !== undefined
        const recordedMood = day.moodRecord?.mood
        const hasRecordedMood = recordedMood != null
        const mood = hasPreviewMood ? previewMood : (hasRecordedMood ? recordedMood : null)
        const isMissing = mood == null
        const carriedMood = shouldCarryForwardMissingMood ? lastKnownMood : null
        const fallbackMood = shouldCarryForwardMissingMood
          ? carriedMood
          : getEffectiveMoodForWeekDayIndex(index, recordedMood)
        const displayMood = isMissing ? fallbackMood : mood

        if (!isMissing && displayMood != null) {
          lastKnownMood = displayMood
        }

        if (displayMood == null) {
          return {
            x: dayToX(index),
            y: 0,
            mood: null,
            label: 'Not logged',
            isDemo: false,
            isMissing,
            isDrawable: false,
            isCarryForward: false,
          }
        }

        return {
          x: dayToX(index),
          y: moodToY(displayMood),
          mood: displayMood,
          label: isMissing ? 'Not logged' : getMoodLabel(displayMood),
          isDemo: hasPreviewMood || recordedMood == null,
          isMissing,
          isDrawable: true,
          isCarryForward: isMissing && shouldCarryForwardMissingMood,
        }
      })
    })()

  const moodLineSegments = barsOnly || moodPointsOnly
    ? []
    : moodPoints.slice(1).flatMap((point, index) => {
        const previousPoint = moodPoints[index]!
        if (!previousPoint.isDrawable || !point.isDrawable) return []
        if (shouldBreakOnMissingLineMood && (previousPoint.isMissing || point.isMissing)) return []
        return [{ from: previousPoint, to: point, isDotted: previousPoint.isMissing || point.isMissing }]
      })

  const dayStats = days.map((day, dayIndex) => {
    const total = day.summary.stats.totalMicroSteps
    const completed = day.summary.stats.completedMicroSteps
    const hasData = day.hasData && total > 0
    const pct = hasData ? Math.round((completed / total) * 100) : 0
    const moodSaturationMeta = useMoodSaturation
      ? getMoodSaturationMeta(day, dayIndex, moodPreviewValues)
      : undefined
    const moodPoint = !barsOnly ? moodPoints[dayIndex] : undefined
    const moodTitle = moodSaturationMeta?.title ?? (moodPoint
      ? `${moodPoint.isDemo ? 'Mood (sample)' : 'Mood'}: ${moodPoint.label}`
      : '')
    const barHeightPct = Math.max(pct, 3)
    const labelTop = Math.max(
      PCT_LABEL_MIN_TOP_PX,
      BAR_AREA_H - (barHeightPct / 100) * BAR_AREA_H - PCT_LABEL_OFFSET_PX,
    )

    const barTitle = `Completion ${pct}%${hasData ? ` · ${moodTitle.startsWith('Mood') ? moodTitle : `Mood: ${moodTitle}`}` : ''}`

    return {
      day,
      total,
      completed,
      hasData,
      pct,
      moodTitle,
      barTitle,
      barColor: moodSaturationMeta?.isMissing && missingMoodStyle === 'whiteDashed'
        ? '#ffffff'
        : moodSaturationMeta?.color ?? SINGLE_BAR_COLOR,
      barBorder: moodSaturationMeta?.isMissing && missingMoodStyle === 'whiteDashed'
        ? '1px dashed #94a3b8'
        : undefined,
      barHeightPct,
      labelTop,
    }
  })

  return (
    <div>
      {/* Y 轴刻度 + 柱子区域 */}
      <div className="flex">
        {/* Y 轴刻度标签 */}
        <div
          className="flex flex-shrink-0 flex-col justify-between pr-2"
          style={{ height: BAR_AREA_H + BAR_PAD_TOP, paddingTop: BAR_PAD_TOP }}
        >
          {[100, 75, 50, 25, 0].map(tick => (
            <span key={tick} className="w-[38px] text-right text-xs tabular-nums leading-none text-gray-500">
              {tick}%
            </span>
          ))}
        </div>

        {/* 柱子区域 + 心情折线：柱子、线、点共用同一个绘图区坐标 */}
        <div ref={chartAreaRef} className="flex-1 relative" style={{ height: BAR_AREA_H + BAR_PAD_TOP, paddingTop: BAR_PAD_TOP }}>
          {/* 水平参考线 */}
          {[0, 25, 50, 75, 100].map(tick => (
            <div
              key={tick}
              className="absolute left-0 right-0 border-t border-gray-100"
              style={{ top: `calc(${BAR_PAD_TOP}px + ${(100 - tick) / 100 * BAR_AREA_H}px)` }}
            />
          ))}

          {!barsOnly ? (
            <svg
              className="pointer-events-none absolute left-0 right-0 z-30 w-full overflow-visible"
              style={{ top: BAR_PAD_TOP, height: BAR_AREA_H }}
            >
              {moodLineSegments.map((segment, i) => (
                <line
                  key={i}
                  x1={`${segment.from.x}%`}
                  y1={`${segment.from.y}%`}
                  x2={`${segment.to.x}%`}
                  y2={`${segment.to.y}%`}
                  stroke={segment.isDotted ? MISSING_MOOD_LINE_COLOR : MOOD_LINE_COLOR}
                  strokeLinecap="round"
                  strokeDasharray={segment.isDotted ? '4 4' : undefined}
                  strokeWidth={2}
                />
              ))}
              {moodPoints.map((point, i) => {
                if (!point.isDrawable) return null
                const title = point.isCarryForward
                  ? `Mood: not logged, showing previous day's position (${point.mood}/5)`
                  : `${point.isDemo ? 'Mood (sample)' : 'Mood'}: ${point.label} (${point.mood}/5)`

                if (moodPointMode === 'emoji' && !point.isMissing && point.mood != null) {
                  return (
                    <text
                      key={`${days[i]?.date}-mood`}
                      x={`${point.x}%`}
                      y={`${point.y}%`}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fontSize={18}
                      stroke="white"
                      strokeWidth={0.8}
                      paintOrder="stroke"
                    >
                      <title>{title}</title>
                      {getMoodEmoji(point.mood)}
                    </text>
                  )
                }

                return (
                  <circle
                    key={`${days[i]?.date}-mood`}
                    cx={`${point.x}%`}
                    cy={`${point.y}%`}
                    r={point.isMissing ? 4.2 : 4.5}
                    fill={point.isMissing ? 'white' : MOOD_LINE_COLOR}
                    stroke={point.isMissing ? MISSING_MOOD_LINE_COLOR : MOOD_POINT_STROKE_COLOR}
                    strokeDasharray={point.isMissing ? '2 2' : undefined}
                    strokeWidth={MOOD_POINT_STROKE_WIDTH}
                  >
                    <title>{title}</title>
                  </circle>
                )
              })}
            </svg>
          ) : null}

          {/* 7 根柱子 */}
          <div
            className="absolute left-0 right-0 grid grid-cols-7 px-1"
            style={{ top: BAR_PAD_TOP, height: BAR_AREA_H }}
          >
            {dayStats.map(({ day, hasData, barColor, barBorder, barHeightPct, barTitle }, dayIndex) => {
              return (
                <div
                  key={day.date}
                  className="relative flex h-full items-end justify-center"
                  onMouseEnter={() => setHoveredDayIndex(dayIndex)}
                  onMouseLeave={() => setHoveredDayIndex(null)}
                >
                  <div
                    className="pointer-events-none absolute inset-0 z-50"
                    title={barTitle}
                    aria-hidden="true"
                  />
                  {hasData ? (
                    <div
                      className="relative w-[60%] max-w-[36px] rounded-t-md bg-indigo-400 transition-all duration-300 hover:bg-indigo-500"
                      style={{
                        height: `${barHeightPct}%`,
                        backgroundColor: barColor,
                        border: barBorder,
                      }}
                    />
                  ) : null}
                </div>
              )
            })}
          </div>

          {hoveredBarRect ? (() => {
            const stat = dayStats[hoveredDayIndex ?? -1]
            if (!stat) return null
            const minLeft = HOVER_TOOLTIP_WIDTH / 2 + 4
            const maxLeft = Math.max(minLeft, hoveredBarRect.chartWidth - HOVER_TOOLTIP_WIDTH / 2 - 4)
            const clampedLeft = Math.max(
              minLeft,
              Math.min(hoveredBarRect.left, maxLeft),
            )
            const taskLine = stat.hasData
              ? `Task completion: ${stat.pct}%`
              : 'Task completion: no data'
            const moodLine = stat.moodTitle || 'Mood: not logged'
            return (
              <div
                className="pointer-events-none absolute z-[60] -translate-x-1/2 -translate-y-full rounded-lg bg-gray-800 px-2.5 py-1.5 text-[11px] leading-relaxed text-white shadow-lg"
                style={{
                  left: clampedLeft,
                  top: hoveredBarRect.top - 8,
                  width: HOVER_TOOLTIP_WIDTH,
                }}
              >
                <div className="font-medium">{taskLine}</div>
                <div className="text-gray-200">{moodLine}</div>
              </div>
            )
          })() : null}

          <div
            className="absolute left-0 right-0 z-50 grid grid-cols-7 px-1"
            style={{ top: BAR_PAD_TOP, height: BAR_AREA_H }}
          >
            {dayStats.map(({ day, barTitle }, dayIndex) => (
              <div
                key={`${day.date}-hover`}
                className="h-full"
                onMouseEnter={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect()
                  const chartRect = chartAreaRef.current?.getBoundingClientRect()
                  setHoveredDayIndex(dayIndex)
                  setHoveredBarRect({
                    left: chartRect ? rect.left - chartRect.left + rect.width / 2 : rect.width / 2,
                    top: chartRect ? rect.top - chartRect.top : 0,
                    chartWidth: chartRect?.width ?? rect.width,
                  })
                }}
                onMouseLeave={() => {
                  setHoveredDayIndex(null)
                  setHoveredBarRect(null)
                }}
              >
                <div className="h-full w-full" aria-hidden="true" />
              </div>
            ))}
          </div>

          {!hidePctLabels ? (
            <div
              className="pointer-events-none absolute left-0 right-0 z-40 grid grid-cols-7 px-1"
              style={{ top: BAR_PAD_TOP, height: BAR_AREA_H }}
            >
              {dayStats.map(({ day, hasData, pct, labelTop }) => (
                <div key={`${day.date}-pct`} className="relative h-full">
                  {hasData ? (
                    <span
                      className="absolute left-1/2 -translate-x-1/2 rounded bg-white/85 px-0.5 font-mono text-3xs text-gray-500 tabular-nums leading-none shadow-[0_0_4px_rgba(255,255,255,0.9)]"
                      style={{ top: labelTop }}
                    >
                      {pct}%
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>

        {shouldShowMoodAxis ? (
          <div
            className={`relative flex-shrink-0 pl-1.5 ${moodAxisLabelMode === 'textOnly' ? 'w-[30px]' : 'w-[20px]'}`}
            style={{ height: BAR_AREA_H + BAR_PAD_TOP, paddingTop: BAR_PAD_TOP }}
            title="Mood: 1 very low, 5 very happy"
          >
            {!barsOnly && showMoodAxis ? MOOD_AXIS_LABELS.map(tick => (
              <span
                key={tick}
                className={`absolute left-1.5 -translate-y-1/2 text-left leading-none text-indigo-400 ${moodAxisLabelMode === 'textOnly' ? 'w-[24px] text-sm' : 'w-[14px] text-3xs tabular-nums'}`}
                style={{ top: `calc(${BAR_PAD_TOP}px + ${moodToY(tick) / 100 * BAR_AREA_H}px)` }}
                title={`${tick}：${getMoodLabel(tick)}`}
              >
                {moodAxisLabelMode === 'textOnly' ? getMoodEmoji(tick) : tick}
              </span>
            )) : null}
          </div>
        ) : null}
      </div>

      {/* X 轴：日期标签 */}
      <div className={`mt-1 flex ml-[46px] ${!shouldShowMoodAxis ? 'mr-2' : moodAxisLabelMode === 'textOnly' ? 'mr-[30px]' : 'mr-[20px]'}`}>
        {days.map((day) => (
          <div key={day.date} className="flex-1 text-center">
            <span className="text-xs text-gray-600 tabular-nums leading-tight">
              {day.dateLabel}
            </span>
            <br />
            <span className="text-xs text-gray-500">
              {day.weekdayShort}
            </span>
          </div>
        ))}
      </div>

      {showMoodLegend ? (
        <div className="mt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 text-3xs text-gray-500">
          {MOOD_LABELS.map(item => (
            <span key={item.value} className="inline-flex items-center gap-1">
              <span
                className="h-3 w-3 rounded-sm border border-black/10"
                style={{ backgroundColor: MOOD_SATURATION_COLORS[item.value] }}
              />
              <span>{item.label}</span>
            </span>
          ))}
          <span className="inline-flex items-center gap-1">
            <span
              className="h-3 w-3 rounded-sm border border-black/10"
              style={{
                backgroundColor: missingMoodStyle === 'whiteDashed' ? '#ffffff' : MISSING_MOOD_BAR_COLOR,
                border: missingMoodStyle === 'whiteDashed' ? '1px dashed #94a3b8' : undefined,
              }}
            />
            <span>Not logged</span>
          </span>
        </div>
      ) : null}
    </div>
  )
}
