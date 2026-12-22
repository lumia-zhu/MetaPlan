import { useEffect, useMemo, useState } from 'react'

interface AILoadingTipsProps {
  variant: 'start' | 'stuck'
  title: string
  compact?: boolean
  mode?: 'tips' | 'dots'
}

const START_TIPS = [
  'Turn the task into one action',
  'Choose the next step, not the whole plan',
  'Start with something that takes 30 seconds',
  'Open the tool before planning the content',
  'Make a rough first version',
  'Make the first step concrete',
]

const STUCK_TIPS = [
  'Describe the blocker in one sentence',
  'Notice exactly where you got stuck',
  'Narrow the scope of the next move',
  'Notice what information or clarity is missing',
  'Find a smaller way back in',
  'Ask what still feels doable right now',
]

function shuffle<T>(items: T[]): T[] {
  const next = [...items]
  for (let i = next.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[next[i], next[j]] = [next[j], next[i]]
  }
  return next
}

export default function AILoadingTips({ variant, title, compact = false, mode = 'tips' }: AILoadingTipsProps) {
  const tips = useMemo(
    () => shuffle(variant === 'start' ? START_TIPS : STUCK_TIPS),
    [variant],
  )
  const [tipIndex, setTipIndex] = useState(0)

  useEffect(() => {
    setTipIndex(0)
  }, [tips])

  useEffect(() => {
    if (tips.length <= 1) return
    const timer = window.setInterval(() => {
      setTipIndex((prev) => (prev + 1) % tips.length)
    }, 2600)
    return () => window.clearInterval(timer)
  }, [tips])

  const currentTip = tips[tipIndex] ?? ''
  const isStart = variant === 'start'

  if (mode === 'dots') {
    return (
      <div className={`flex items-center justify-center gap-2 ${compact ? 'py-1' : 'py-2'}`}>
        <span className={`${compact ? 'text-xs' : 'text-sm'} font-medium ${isStart ? 'text-emerald-500' : 'text-amber-500'}`}>
          {title}
        </span>
        <span className="flex items-center gap-0.5" aria-hidden="true">
          {[0, 1, 2].map((dot) => (
            <span
              key={dot}
              className={`rounded-full ${compact ? 'h-1 w-1' : 'h-1.5 w-1.5'} ${
                isStart ? 'bg-emerald-400' : 'bg-amber-400'
              } animate-bounce`}
              style={{ animationDelay: `${dot * 120}ms` }}
            />
          ))}
        </span>
      </div>
    )
  }

  return (
    <div className={`flex flex-col items-center text-center ${compact ? 'gap-2 py-4' : 'gap-3 py-3'}`}>
      <div className={`flex items-center gap-2 ${isStart ? 'text-emerald-500' : 'text-amber-500'}`}>
        <span
          className={`rounded-full animate-spin border-2 ${compact ? 'w-3.5 h-3.5' : 'w-4 h-4'} ${
            isStart ? 'border-emerald-200 border-t-emerald-500' : 'border-amber-200 border-t-amber-500'
          }`}
        />
        <span className={compact ? 'text-xs font-medium' : 'text-sm font-medium'}>{title}</span>
      </div>

      <div className={`flex flex-col items-center ${compact ? 'min-h-[28px]' : 'min-h-[34px]'}`}>
        <p
          key={`${variant}-${tipIndex}`}
          className={`${compact ? 'text-xs' : 'text-s'} leading-relaxed
                     ${isStart ? 'text-emerald-400/85' : 'text-amber-400/85'}
                     animate-in fade-in duration-300`}
        >
          {currentTip}
        </p>
      </div>
    </div>
  )
}
