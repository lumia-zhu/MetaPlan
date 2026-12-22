/**
 * WeekMetricCards —— 周汇总指标卡片（日均）
 *
 * 3 张卡片：日均完成任务数、日均使用时长、日均任务时长。
 * 除以「有数据的天数」，避免无数据天拉低均值。
 */

import type { WeekDayData } from './WeekView'

interface Props {
  days: WeekDayData[]
  highlightMetric?: string | null
}

export default function WeekMetricCards({ days, highlightMetric }: Props) {
  // 只统计有实际数据的天
  const daysWithData = days.filter(d => d.hasData)
  const n = daysWithData.length || 1  // 避免除以 0

  // 日均完成任务数
  const totalCompleted = daysWithData.reduce((sum, d) => sum + d.summary.stats.completedMicroSteps, 0)
  const avgCompleted = (totalCompleted / n).toFixed(1)

  // 日均使用时长统一用分钟显示，避免 4.9 小时这类小数不直观。
  const totalUsage = daysWithData.reduce((sum, d) => sum + d.totalUsageMinutes, 0)
  const avgUsageMin = Math.round(totalUsage / n)
  const usageStr = { value: String(avgUsageMin), unit: 'min' }

  // 日均任务时长
  const totalFocus = daysWithData.reduce((sum, d) => sum + d.summary.stats.totalFocusMinutes, 0)
  const avgFocusMin = Math.round(totalFocus / n)

  return (
    <div className="grid grid-cols-3 gap-3 w-full">
      <div className={`text-center bg-gray-100 rounded-xl py-3.5 px-2 ${highlightMetric === 'completed-tasks' ? 'ai-focus-target' : ''}`}>
        <p className="text-2xl font-bold text-gray-600">
          {avgCompleted}
        </p>
        <p className="text-xs text-gray-500 mt-1">Avg. tasks completed</p>
      </div>
      <div className={`text-center bg-emerald-50 rounded-xl py-3.5 px-2 ${highlightMetric === 'computer-usage' ? 'ai-focus-target' : ''}`}>
        <p className="text-2xl font-bold text-emerald-600">
          {usageStr.value}
          <span className="text-sm font-normal ml-0.5">{usageStr.unit}</span>
        </p>
        <p className="text-xs text-emerald-500 mt-1">Avg. computer time</p>
      </div>
      <div className={`text-center bg-blue-50 rounded-xl py-3.5 px-2 ${highlightMetric === 'focus-minutes' ? 'ai-focus-target' : ''}`}>
        <p className="text-2xl font-bold text-blue-600">
          {avgFocusMin}
          <span className="text-sm font-normal ml-0.5">min</span>
        </p>
        <p className="text-xs text-blue-500 mt-1">Avg. task time</p>
      </div>
    </div>
  )
}
