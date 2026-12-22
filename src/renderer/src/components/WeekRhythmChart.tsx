/**
 * WeekRhythmChart —— 周节奏阶梯图 + 多天对比
 *
 * 每小时一个台阶，高度 = 该小时活跃分钟数。
 * 默认显示 7 天合计的阶梯面积图（绿色）。
 * 右上角"选择对比日"下拉按钮，选中某天后堆叠显示。最多同时选 3 天。
 */

import { pairStuckEvents } from '../services/tracker/stuck-pairs'
import { useMemo, useState, useRef, useEffect } from 'react'
import type { ActivityRecord } from './ActivityHeatmap'
import { getActiveRatio } from './ActivityHeatmap'
import type { WeekDayData } from './WeekView'
import type { TrackEvent } from '../services/tracker/types'

// ===================== 常量 =====================

const W = 480
const H = 110
const PAD_L = 70
const PAD_R = 14
const PAD_T = 14
const PAD_B = 16
const CHART_W = W - PAD_L - PAD_R
const CHART_H = H - PAD_T - PAD_B

/** 周热力图需要加的左右 padding 百分比，保证和折线图绘图区对齐 */
export const WEEK_PAD_LEFT_PCT = `${(PAD_L / W) * 100}%`
export const WEEK_PAD_RIGHT_PCT = `${(PAD_R / W) * 100}%`

const EXPECTED_RECORDS_PER_HOUR = 120
const MAX_COMPARE = 3

/** 7 种预设颜色（用于对比线） */
const LINE_COLORS = [
  '#a8ddb5',
  '#9ebcda',
  '#c994c7',
]

// ===================== 工具函数 =====================

/** 将一天的 ActivityRecord 聚合为 24 小时各自的活跃占比（0~100%） */
function toHourlyUsage(data: ActivityRecord[]): number[] {
  const buckets = Array.from({ length: 24 }, () => 0)
  for (const r of data) {
    const h = new Date(r.ts).getHours()
    buckets[h] += getActiveRatio(r)
  }
  return buckets.map(total => Math.min((total / EXPECTED_RECORDS_PER_HOUR) * 60, 60))
}

interface StepPoint {
  leftX: number
  rightX: number
  y: number
}

/** 将小时数据转为阶梯坐标（每小时一个台阶） */
function toStepPoints(hourly: number[], start: number, count: number, maxVal: number): StepPoint[] {
  const pts: StepPoint[] = []
  for (let i = 0; i < count; i++) {
    const h = start + i
    const leftX = PAD_L + (i / count) * CHART_W
    const rightX = PAD_L + ((i + 1) / count) * CHART_W
    const y = PAD_T + CHART_H - ((hourly[h] ?? 0) / maxVal) * CHART_H
    pts.push({ leftX, rightX, y })
  }
  return pts
}

/** 阶梯轮廓线 path（从左到右，水平台阶 + 垂直跳变） */
function toStepLinePath(pts: StepPoint[]): string {
  if (pts.length === 0) return ''
  let d = `M ${pts[0].leftX} ${pts[0].y}`
  for (let i = 0; i < pts.length; i++) {
    d += ` H ${pts[i].rightX}`
    if (i < pts.length - 1) d += ` V ${pts[i + 1].y}`
  }
  return d
}

/** 阶梯面积 — 闭合到基线（底层或无对比时用） */
function toStepBaseAreaPath(pts: StepPoint[]): string {
  if (pts.length === 0) return ''
  const bottom = PAD_T + CHART_H
  return `${toStepLinePath(pts)} V ${bottom} H ${pts[0].leftX} Z`
}

/** 阶梯堆叠面积 — 上下两条阶梯线之间的闭合区域 */
function toStepStackedAreaPath(upperPts: StepPoint[], lowerPts: StepPoint[]): string {
  if (upperPts.length === 0) return ''
  let d = `M ${upperPts[0].leftX} ${upperPts[0].y}`
  for (let i = 0; i < upperPts.length; i++) {
    d += ` H ${upperPts[i].rightX}`
    if (i < upperPts.length - 1) d += ` V ${upperPts[i + 1].y}`
  }
  const lastIdx = lowerPts.length - 1
  d += ` V ${lowerPts[lastIdx].y}`
  for (let i = lastIdx; i >= 0; i--) {
    d += ` H ${lowerPts[i].leftX}`
    if (i > 0) d += ` V ${lowerPts[i - 1].y}`
  }
  d += ' Z'
  return d
}

/** 根据最大值计算合适的 y 轴刻度 */
function computeYAxis(maxTotal: number): { maxVal: number; yTicks: number[] } {
  if (maxTotal <= 0) return { maxVal: 60, yTicks: [0, 15, 30, 45, 60] }
  const candidates = [30, 60, 90, 120, 150, 180, 240, 300, 360, 420]
  const maxVal = candidates.find(c => c >= maxTotal * 1.1) ?? Math.ceil(maxTotal / 60) * 60
  const step = maxVal <= 60 ? 15 : maxVal <= 120 ? 30 : 60
  const ticks: number[] = []
  for (let v = 0; v <= maxVal; v += step) ticks.push(v)
  return { maxVal, yTicks: ticks }
}

// ===================== 卡顿点 =====================

interface CompareStuckPoint {
  date: string
  color: string
  x: number
  timestamp: number
  timeLabel: string
  taskTitle: string
  microAction: string
  reason: string
  resolved: boolean
}

/** 从某天的 events 中提取卡顿点信息 */
function extractStuckPoints(
  events: TrackEvent[],
  rangeStart: number,
  rangeEnd: number
): Omit<CompareStuckPoint, 'date' | 'color' | 'x'>[] {
  const sessionTaskMap = new Map<string, string>()
  for (const e of events) {
    if (e.type === 'session.started') {
      const p = e.payload as { sessionId: string; taskTitle: string }
      if (p.taskTitle) sessionTaskMap.set(p.sessionId, p.taskTitle)
    }
  }

  const resolveEvents = new Map<string, number[]>()
  for (const e of events) {
    if (
      e.type === 'stuck.pivot_chosen' ||
      e.type === 'exec.micro_started' ||
      e.type === 'exec.micro_completed' ||
      e.type === 'exec.flow_entered'
    ) {
      const p = e.payload as { sessionId?: string }
      if (p.sessionId) {
        if (!resolveEvents.has(p.sessionId)) resolveEvents.set(p.sessionId, [])
        resolveEvents.get(p.sessionId)!.push(e.timestamp)
      }
    }
  }

  const pts: Omit<CompareStuckPoint, 'date' | 'color' | 'x'>[] = []
  const { triggerByReason } = pairStuckEvents(events)
  for (const e of events) {
    if (e.type !== 'stuck.reason') continue
    const p = e.payload as { sessionId: string; reason: string }
    const taskTitle = sessionTaskMap.get(p.sessionId) || 'Unknown task'

    // 找对应的 stuck.triggered 获取 microAction 和精确时间
    const trigger = triggerByReason.get(e)
    const ts = trigger?.timestamp ?? e.timestamp
    const microAction = trigger
      ? (trigger.payload as { microAction: string }).microAction
      : ''

    const d = new Date(ts)
    const hourFraction = d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600
    if (hourFraction < rangeStart || hourFraction >= rangeEnd) continue

    const timeLabel = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`

    const resolves = resolveEvents.get(p.sessionId) || []
    const resolved = resolves.some(rts => rts > ts)

    pts.push({ timestamp: ts, timeLabel, taskTitle, microAction, reason: p.reason, resolved })
  }

  return pts.sort((a, b) => a.timestamp - b.timestamp)
}

// ===================== Props =====================

interface Props {
  days: WeekDayData[]
  rangeStart?: number
  rangeEnd?: number
}

// ===================== 主组件 =====================

export default function WeekRhythmChart({ days, rangeStart: rs, rangeEnd: re }: Props) {
  const rangeStart = rs ?? 0
  const rangeEnd = re ?? 24
  const visibleHours = rangeEnd - rangeStart
  const [selectedDates, setSelectedDates] = useState<string[]>([])
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const [hovered, setHovered] = useState<number | null>(null)
  const [hoveredStuck, setHoveredStuck] = useState<number | null>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)

  // 点击外部关闭下拉
  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false)
      }
    }
    if (dropdownOpen) document.addEventListener('mousedown', onClickOutside)
    return () => document.removeEventListener('mousedown', onClickOutside)
  }, [dropdownOpen])

  // ---- 各天的小时数据 ----
  const dayHourly = useMemo(() => {
    return days.map(d => ({
      date: d.date,
      dateLabel: d.dateLabel,
      weekdayShort: d.weekdayShort,
      dateFull: d.dateFull,
      hasData: d.hasData,
      hourly: toHourlyUsage(d.activity),
    }))
  }, [days])

  // ---- 是否有选中天 ----
  const hasCompare = selectedDates.length > 0

  // ---- 堆叠数据计算 ----
  interface StackLayer {
    label: string
    color: string
    hourly: number[]       // 该层自身的值（0~60）
    cumulativeTop: number[] // 该层累计顶部（用于绘图）
    isRemaining: boolean
    date?: string
  }

  const stackedData = useMemo(() => {
    const withData = dayHourly.filter(d => d.hasData)
    const selected = selectedDates
      .map(date => withData.find(d => d.date === date))
      .filter(Boolean) as typeof dayHourly
    const remaining = withData.filter(d => !selectedDates.includes(d.date))

    const layers: StackLayer[] = []
    const cumulative = Array(24).fill(0)

    // 选中天在底部，每天一层
    for (const day of selected) {
      const bottom = [...cumulative]
      for (let h = 0; h < 24; h++) cumulative[h] += day.hourly[h]
      layers.push({
        label: `${day.dateLabel} ${day.weekdayShort}`,
        color: LINE_COLORS[selectedDates.indexOf(day.date) % LINE_COLORS.length],
        hourly: day.hourly,
        cumulativeTop: [...cumulative],
        isRemaining: false,
        date: day.date,
      })
    }

    // 剩余天合并为一层，放在最上面
    const remainingHourly = Array(24).fill(0) as number[]
    for (const day of remaining) {
      for (let h = 0; h < 24; h++) remainingHourly[h] += day.hourly[h]
    }
    if (remaining.length > 0) {
      for (let h = 0; h < 24; h++) cumulative[h] += remainingHourly[h]
      layers.push({
        label: hasCompare ? `Other ${remaining.length} days` : 'Week total',
        color: hasCompare ? '#d1d5db' : '#10b981',
        hourly: remainingHourly,
        cumulativeTop: [...cumulative],
        isRemaining: true,
      })
    }

    return { layers, totalHourly: cumulative as number[] }
  }, [dayHourly, selectedDates, hasCompare])

  // ---- 动态 y 轴 ----
  const { maxVal, yTicks } = useMemo(() => {
    const maxTotal = Math.max(...stackedData.totalHourly.slice(rangeStart, rangeEnd))
    return computeYAxis(maxTotal)
  }, [stackedData, rangeStart, rangeEnd])

  // ---- 堆叠面积 paths ----
  const layerPaths = useMemo(() => {
    return stackedData.layers.map((layer, idx) => {
      const topPts = toStepPoints(layer.cumulativeTop, rangeStart, visibleHours, maxVal)
      if (idx === 0) {
        return { ...layer, path: toStepBaseAreaPath(topPts), topPts }
      }
      const prevTop = stackedData.layers[idx - 1].cumulativeTop
      const bottomPts = toStepPoints(prevTop, rangeStart, visibleHours, maxVal)
      return { ...layer, path: toStepStackedAreaPath(topPts, bottomPts), topPts }
    })
  }, [stackedData, rangeStart, visibleHours, maxVal])

  // ---- 卡顿点（选中天上） ----
  const compareStuckPoints = useMemo(() => {
    if (selectedDates.length === 0) return []
    const result: CompareStuckPoint[] = []
    for (let idx = 0; idx < selectedDates.length; idx++) {
      const date = selectedDates[idx]
      const dayData = days.find(d => d.date === date)
      if (!dayData || !dayData.events || dayData.events.length === 0) continue
      const color = LINE_COLORS[idx % LINE_COLORS.length]
      const rawPts = extractStuckPoints(dayData.events, rangeStart, rangeEnd)
      for (const pt of rawPts) {
        const d = new Date(pt.timestamp)
        const hourFraction = d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600
        const x = PAD_L + ((hourFraction - rangeStart) / visibleHours) * CHART_W
        result.push({ ...pt, date, color, x })
      }
    }
    return result
  }, [selectedDates, days, rangeStart, rangeEnd, visibleHours])

  // ---- 周合计高峰（总和最高的小时段） ----
  const peakHour = useMemo(() => {
    let peak = rangeStart, peakVal = 0
    for (let h = rangeStart; h < rangeEnd; h++) {
      if (stackedData.totalHourly[h] > peakVal) {
        peakVal = stackedData.totalHourly[h]
        peak = h
      }
    }
    return { hour: peak, val: peakVal }
  }, [stackedData, rangeStart, rangeEnd])

  // ---- 切换选中日期 ----
  const toggleDate = (date: string) => {
    setSelectedDates(prev => {
      if (prev.includes(date)) return prev.filter(d => d !== date)
      if (prev.length >= MAX_COMPARE) return prev // 超出限制
      return [...prev, date]
    })
  }

  // ---- 每小时段信息（hover 用） ----
  const hourSlots = useMemo(() => {
    const slots: { hour: number; x: number; colX: number; colW: number }[] = []
    const colW = CHART_W / visibleHours
    for (let i = 0; i < visibleHours; i++) {
      const h = rangeStart + i
      const colX = PAD_L + (i / visibleHours) * CHART_W
      const x = colX + colW / 2
      slots.push({ hour: h, x, colX, colW })
    }
    return slots
  }, [rangeStart, visibleHours])

  const daysWithData = dayHourly.filter(d => d.hasData)
  if (daysWithData.length === 0) {
    return (
      <div className="text-center py-6 text-gray-400 text-xs">
        No usage data in the last 7 days
      </div>
    )
  }

  return (
    <div>
      {/* 对比按钮（左） + 层图例（右） — 折线图上方 */}
      <div className="flex items-center justify-between mb-1.5">
        <div className="relative" ref={dropdownRef}>
          <button
            onClick={() => setDropdownOpen(v => !v)}
            className={`text-xs px-2.5 py-1 rounded-md border transition-colors
              ${selectedDates.length > 0
                ? 'border-indigo-300 bg-indigo-50 text-indigo-600'
                : 'border-gray-200 text-gray-500 hover:bg-gray-50'
              }`}
          >
            {selectedDates.length > 0 ? `Comparing ${selectedDates.length} days` : 'Compare days'}
            <svg className={`inline-block w-2.5 h-2.5 ml-0.5 transition-transform ${dropdownOpen ? 'rotate-180' : ''}`}
              fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 9l-7 7-7-7" />
            </svg>
          </button>

          {dropdownOpen && (
            <div className="absolute left-0 top-full mt-1 z-50 bg-white rounded-lg shadow-lg border border-gray-200 py-1 min-w-[140px]">
              {dayHourly.map((d) => {
                const isSelected = selectedDates.includes(d.date)
                const isDisabled = !d.hasData || (!isSelected && selectedDates.length >= MAX_COMPARE)
                return (
                  <button
                    key={d.date}
                    onClick={() => !isDisabled && toggleDate(d.date)}
                    disabled={isDisabled}
                    className={`w-full flex items-center gap-2 px-3 py-1.5 text-xs text-left transition-colors
                      ${isDisabled ? 'text-gray-300 cursor-not-allowed' : 'hover:bg-gray-50'}
                      ${isSelected ? 'bg-indigo-50' : ''}`}
                  >
                    <span
                      className="w-2.5 h-2.5 rounded-full flex-shrink-0 border"
                      style={{
                        backgroundColor: isSelected
                          ? LINE_COLORS[selectedDates.indexOf(d.date) % LINE_COLORS.length]
                          : 'transparent',
                        borderColor: isSelected
                          ? LINE_COLORS[selectedDates.indexOf(d.date) % LINE_COLORS.length]
                          : '#d1d5db',
                      }}
                    />
                    <span className={isSelected ? 'text-gray-700 font-medium' : 'text-gray-600'}>
                      {d.dateLabel} {d.weekdayShort}
                    </span>
                    {!d.hasData && <span className="text-3xs text-gray-300 ml-auto">No data</span>}
                  </button>
                )
              })}
              {selectedDates.length >= MAX_COMPARE && (
                <p className="text-3xs text-amber-500 px-3 py-1 border-t border-gray-100">
                  Compare up to {MAX_COMPARE} days
                </p>
              )}
            </div>
          )}
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          {layerPaths.map(lp => (
            <span key={lp.label} className="flex items-center gap-1.5 text-xs text-gray-500">
              <span className="inline-block w-3 h-2 rounded-sm" style={{ backgroundColor: lp.color, opacity: lp.isRemaining ? 0.5 : 0.7 }} />
              {lp.label}
            </span>
          ))}
        </div>
      </div>

      {/* 高峰信息 — 折线图上方 */}
      <div className="flex items-center justify-between mb-1.5 flex-wrap">
        {peakHour.val > 0 && (
          <span className="flex items-center gap-1.5 text-xs text-gray-500">
            <span className="inline-block w-2 h-2 rounded-full bg-emerald-500 flex-shrink-0" />
            Weekly peak: <span className="font-semibold text-emerald-600">{peakHour.hour}:00–{peakHour.hour + 1}:00</span>
            <span className="text-gray-400 ml-1">({Math.round(peakHour.val)} min active this week)</span>
          </span>
        )}
      </div>

      {/* SVG 图表 */}
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full overflow-visible" style={{ aspectRatio: `${W}/${H}` }}>
        {/* 渐变定义 */}
        <defs>
          {layerPaths.map((lp, idx) => (
            <linearGradient key={idx} id={`weekStackGrad${idx}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={lp.color} stopOpacity={lp.isRemaining ? 0.4 : 0.9} />
              <stop offset="100%" stopColor={lp.color} stopOpacity={lp.isRemaining ? 0.15 : 0.5} />
            </linearGradient>
          ))}
        </defs>

        {/* 背景网格线 + y 轴标签 */}
        {yTicks.map((tickVal, i) => {
          const ratio = tickVal / maxVal
          const y = PAD_T + CHART_H * (1 - ratio)
          return (
            <g key={i}>
              <line
                x1={PAD_L} y1={y} x2={PAD_L + CHART_W} y2={y}
                stroke="#e5e7eb" strokeWidth={0.5} strokeDasharray={i === 0 ? undefined : '2,2'}
              />
              <text x={PAD_L - 4} y={y + 4} textAnchor="end" fontSize={11} fill="#6b7280" fontWeight="500">
                {tickVal === 0 ? '0' : `${tickVal} min`}
              </text>
            </g>
          )
        })}

        {/* 堆叠面积层（从底层到顶层渲染） */}
        {layerPaths.map((lp, idx) => (
          <g key={idx}>
            {/* 面积填充（无描边，避免下边界覆盖下层上边界颜色） */}
            <path
              d={lp.path}
              fill={`url(#weekStackGrad${idx})`}
              stroke="none"
            />
            {/* 顶部轮廓线（独立描边，颜色与该层一致） */}
            <path
              d={toStepLinePath(lp.topPts)}
              fill="none"
              stroke={lp.color}
              strokeWidth={idx === layerPaths.length - 1 ? 1.5 : 0.8}
              strokeOpacity={0.9}
              strokeLinejoin="round"
            />
          </g>
        ))}

        {/* 每小时段 hover 交互（垂直高亮带 + tooltip） */}
        {hourSlots.map(slot => {
          const isHovered = hovered === slot.hour
          return (
            <g key={slot.hour}>
              <rect
                x={slot.colX} y={PAD_T} width={slot.colW} height={CHART_H}
                fill="transparent" style={{ cursor: 'pointer' }}
                onMouseEnter={() => setHovered(slot.hour)}
                onMouseLeave={() => setHovered(null)}
              />
              {isHovered && (
                <g pointerEvents="none">
                  <rect
                    x={slot.colX} y={PAD_T} width={slot.colW} height={CHART_H}
                    fill="#6b7280" opacity={0.06} rx={1}
                  />
                  {(() => {
                    const nextHour = (slot.hour + 1) % 24
                    const header = `${slot.hour}:00~${nextHour}:00`
                    const nonZeroLayers = layerPaths.filter(lp => lp.hourly[slot.hour] > 0)
                    const details = nonZeroLayers
                      .filter(lp => !lp.isRemaining || hasCompare)
                      .map(lp => `${lp.label}: ${Math.round(lp.hourly[slot.hour])} min`)
                    const total = Math.round(stackedData.totalHourly[slot.hour])
                    const allLines = hasCompare
                      ? [header, ...details, `Total: ${total} min`]
                      : [header, `Total: ${total} min`]
                    const measureTextW = (s: string) => [...s].reduce((w, c) => w + (/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(c) ? 5.5 : 3.5), 0)
                    const boxW = Math.max(...allLines.map(l => measureTextW(l) + 16), 80)
                    const lineH = 13
                    const boxH = allLines.length * lineH + 8
                    const tipX = Math.max(PAD_L, Math.min(slot.x - boxW / 2, W - PAD_R - boxW))
                    const tipY = Math.max(0, PAD_T - boxH - 2)
                    return (
                      <g>
                        <rect x={tipX} y={tipY} width={boxW} height={boxH}
                          rx={4} fill="#1f2937" opacity={0.92} />
                        {allLines.map((line, li) => {
                          const isHeader = li === 0
                          const isTotal = li === allLines.length - 1
                          return (
                            <text key={li}
                              x={tipX + 8} y={tipY + 12 + li * lineH}
                              fontSize={isHeader ? 8.5 : isTotal ? 9.5 : 7.5} fill="white"
                              fontWeight={isHeader || isTotal ? '700' : '400'}
                              opacity={1}
                            >
                              {line}
                            </text>
                          )
                        })}
                      </g>
                    )
                  })()}
                </g>
              )}
            </g>
          )
        })}

        {/* 选中天上的卡顿红色圆点标记 */}
        {compareStuckPoints.map((sp, idx) => {
          const isHov = hoveredStuck === idx
          const layerIdx = selectedDates.indexOf(sp.date)
          if (layerIdx < 0) return null
          const layer = stackedData.layers[layerIdx]
          if (!layer) return null

          const layerTopPts = toStepPoints(layer.cumulativeTop, rangeStart, visibleHours, maxVal)
          const step = layerTopPts.find(s => sp.x >= s.leftX && sp.x < s.rightX)
          const lineY = step ? step.y : PAD_T + CHART_H

          // 红色卡顿点：视觉更轻一点（点击/悬停仍用透明大圆保持易点）
          const dotR = isHov ? 4 : 2.8
          return (
            <g key={`cstuck-${idx}`}>
              <circle
                cx={sp.x} cy={lineY} r={dotR}
                fill="white" stroke="#ef4444" strokeWidth={1.5}
                opacity={isHov ? 1 : 0.85}
                style={{ transition: 'all 0.15s', cursor: 'pointer' }}
              />
              <circle
                cx={sp.x} cy={lineY} r={8}
                fill="transparent" style={{ cursor: 'pointer' }}
                onMouseEnter={() => setHoveredStuck(idx)}
                onMouseLeave={() => setHoveredStuck(null)}
              />
              {isHov && (() => {
                const lines = [
                  sp.timeLabel + ' · ' + sp.taskTitle,
                  ...(sp.reason ? ['Reason: ' + sp.reason] : []),
                ]
                const measureTextW = (s: string) => [...s].reduce((w, c) => w + (/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(c) ? 11 : 6), 0)
                const boxW = Math.max(...lines.map(l => measureTextW(l) + 20), 100)
                const boxH = lines.length * 16 + 10
                const boxX = Math.max(0, Math.min(sp.x - boxW / 2, W - boxW))
                const showBelow = lineY - dotR - boxH - 4 < 0
                const boxY = showBelow ? lineY + dotR + 4 : lineY - dotR - boxH - 4
                return (
                  <g>
                    <rect x={boxX} y={boxY} width={boxW} height={boxH}
                      rx={4} fill="#1f2937" opacity={0.92} />
                    {lines.map((line, li) => (
                      <text key={li}
                        x={boxX + 8} y={boxY + 15 + li * 16}
                        fontSize={10} fill="white"
                        fontWeight={li === 0 ? '600' : '400'}
                      >
                        {line}
                      </text>
                    ))}
                  </g>
                )
              })()}
            </g>
          )
        })}
        {/* x 轴标签 */}
        {Array.from({ length: visibleHours + 1 }, (_, i) => {
          const h = (rangeStart + i) % 24
          const x = PAD_L + (i / visibleHours) * CHART_W
          return (
            <text
              key={i}
              x={x}
              y={PAD_T + CHART_H + 14}
              textAnchor={i === 0 ? 'start' : i === visibleHours ? 'end' : 'middle'}
              fontSize={10}
              fill="#6b7280"
              fontWeight="500"
            >
              {h}
            </text>
          )
        })}
      </svg>

    </div>
  )
}
