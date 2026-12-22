/**
 * 搬迁轻提示条 —— 显示在任务列表底部、新建输入框上方。
 *
 * 改进点：
 *   - 聚合最近 7 天所有未完成任务（而非只显示一天）
 *   - 底部位置不打扰主交互流程
 *   - 收起态只有一行灰色小字，极其轻量
 *   - 展开后按日期分组，支持勾选后批量搬迁
 */

import { useState, useMemo } from 'react'
import type { Task } from '../types'

export interface CarryOverGroup {
  fromDate: string
  tasks: Task[]
}

interface CarryOverBannerProps {
  groups: CarryOverGroup[]
  onCarryOver: (dateTaskMap: Record<string, string[]>) => void
  onDismiss: (source: 'collapsed' | 'expanded') => void
}

function dateLabel(fromDate: string): string {
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const from = new Date(fromDate + 'T00:00:00')
  const diffDays = Math.round((today.getTime() - from.getTime()) / 86400000)
  if (diffDays === 1) return 'Yesterday'
  if (diffDays === 2) return 'Two days ago'
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(from)
}

export default function CarryOverBanner({ groups, onCarryOver, onDismiss }: CarryOverBannerProps) {
  const [expanded, setExpanded] = useState(false)

  const totalCount = useMemo(
    () => groups.reduce((sum, g) => sum + g.tasks.length, 0),
    [groups],
  )

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())

  const toggleTask = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleConfirm = () => {
    if (selectedIds.size === 0) return
    const dateTaskMap: Record<string, string[]> = {}
    for (const g of groups) {
      const ids = g.tasks.filter(t => selectedIds.has(t.id)).map(t => t.id)
      if (ids.length > 0) dateTaskMap[g.fromDate] = ids
    }
    onCarryOver(dateTaskMap)
  }

  const dayCount = groups.length

  if (totalCount === 0) return null

  // -------- 收起态：一行引导式提示 --------
  if (!expanded) {
    return (
      <div className="flex items-center justify-center pt-2 pb-2 select-none">
        <button
          onClick={() => setExpanded(true)}
          className="group flex items-center text-xxs text-orange-500/80 hover:text-orange-600
                     transition-all rounded-full px-3.5 py-2 bg-orange-50/50 hover:bg-orange-50
                     border border-orange-100/70 hover:border-orange-200/80 hover:shadow-sm"
        >
          <span className="mr-1.5 text-sm">📦</span>
          <span>
            Add unfinished tasks to today?
          </span>
          <svg className="ml-1.5 w-3 h-3 opacity-45" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
          <span
            onClick={(event) => {
              event.stopPropagation()
              onDismiss('collapsed')
            }}
            className="ml-0 flex h-4 w-0 items-center justify-center overflow-hidden rounded-full text-orange-300 opacity-0 transition-all duration-150 hover:bg-white/80 hover:text-orange-500 group-hover:ml-1.5 group-hover:w-4 group-hover:opacity-100"
            title="Dismiss"
          >
            ×
          </span>
        </button>
      </div>
    )
  }

  // -------- 展开态：按日期分组 --------
  return (
    <div className="mx-3 my-2 rounded-xl border border-amber-200/70 bg-amber-50/50 overflow-hidden
                    shadow-sm animate-in fade-in slide-in-from-bottom-2 duration-200">
      {/* 头部 */}
      <div className="flex items-center justify-between px-4 py-2">
        <button
          onClick={() => setExpanded(false)}
          className="flex items-center gap-1.5 text-xs text-amber-700"
        >
          <span className="text-sm">📦</span>
          <span className="font-medium">
            {dayCount === 1
              ? `${totalCount} unfinished from ${dateLabel(groups[0].fromDate)}`
              : `${totalCount} unfinished across ${dayCount} days`
            }
          </span>
          <svg className="w-3 h-3 opacity-50" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" />
          </svg>
        </button>
        <div className="flex items-center gap-2">
          <button
            onClick={handleConfirm}
            disabled={selectedIds.size === 0}
            className="text-xxs font-medium px-3 py-1 rounded-lg
                       bg-amber-500 hover:bg-amber-600 active:scale-95
                       text-white disabled:opacity-40 disabled:cursor-not-allowed
                       transition-all duration-150"
          >
            Add to today{selectedIds.size < totalCount && selectedIds.size > 0
              ? ` (${selectedIds.size})` : ''}
          </button>
          <button
            onClick={() => onDismiss('expanded')}
            className="text-xxs text-gray-400 hover:text-gray-600 transition-colors px-1"
            title="Dismiss"
          >
            ✕
          </button>
        </div>
      </div>

      {/* 按日期分组的任务列表 */}
      <div className="border-t border-amber-200/50 px-4 py-2 space-y-2 max-h-[200px] overflow-y-auto">
        {groups.map(group => (
          <div key={group.fromDate}>
            <div className="text-3xs text-amber-500 font-medium mb-1">
              {dateLabel(group.fromDate)}
            </div>
            {group.tasks.map(task => (
              <label
                key={task.id}
                className="flex items-center gap-2 py-0.5 px-1 rounded hover:bg-amber-100/40
                           cursor-pointer transition-colors"
              >
                <input
                  type="checkbox"
                  checked={selectedIds.has(task.id)}
                  onChange={() => toggleTask(task.id)}
                  className="w-3 h-3 rounded accent-amber-500"
                />
                <span className="text-xxs text-gray-600 truncate">{task.title}</span>
                {task.subtasks && task.subtasks.length > 0 && (
                  <span className="text-3xs text-gray-400 flex-shrink-0">
                    ({task.subtasks.filter(s => s.completed).length}/{task.subtasks.length})
                  </span>
                )}
              </label>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
