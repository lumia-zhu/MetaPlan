/**
 * 子任务数据结构
 * 比父任务简单，只有标题和完成状态
 * 未来可在此基础上扩展为支持更多层级
 */
export interface Subtask {
  id: string        // 唯一标识符
  title: string     // 子任务标题
  completed: boolean
}

/**
 * 任务数据结构定义
 * 就像一张表格的"列名"，规定了每个任务有哪些字段
 */
export interface Task {
  id: string              // 唯一标识符（用时间戳生成）
  title: string           // 任务标题（必填）
  note: string            // 备注说明（可选）
  priority: 'high' | 'medium' | 'low'  // 优先级：高/中/低
  completed: boolean      // 是否已完成
  createdAt: number       // 创建时间戳（毫秒）
  subtasks?: Subtask[]    // 子任务列表（可选，旧数据没有此字段时当空数组处理）
  /** 暂停的专注会话快照（用户切换到其他任务时保存，恢复时读取） */
  pausedSession?: PausedSession | null
  /** 从哪天搬迁来的（格式 YYYY-MM-DD），仅搬迁的任务有此字段 */
  carriedFrom?: string
  /** 快速专注记录的专注时长（秒），仅通过「开启专注」创建的已完成任务有此字段 */
  focusDuration?: number
}

/** 暂停的专注会话快照 */
export interface PausedSession {
  sessionId: string
  currentMicroTask: string
  microHistory: string[]       // 已完成的微步骤列表
  isFlowMode?: boolean         // 暂停时是否已进入主任务视图（兼容旧快照可选）
  firstStepHint?: string       // 首步提示，用于恢复后保留上下文
  currentSubtaskId?: string
  currentSubtaskTitle?: string
  pausedAt: number             // 暂停时间戳（ms）
  elapsedBeforePause: number   // 暂停前已累计的秒数
}

/**
 * 用户个人资料
 * 用于 AI 提供个性化建议，保存在本地 profile.json 中
 */
export interface UserProfile {
  preferredName: string    // 希望 AI 如何称呼用户
  major: string            // 专业方向
  grade: string            // 年级（如 "大三"、"硕一"、"博二"）
  challenges: string[]     // 我的挑战标签（如 ["拖延", "容易分心"]）
  workplaces: string[]     // 常用工作场所（如 ["图书馆", "宿舍"]）
  planTime: string | null        // 每日计划提醒时间（如 "08:30"，null 表示不提醒）
  reflectionTime: string | null  // 每日反思提醒时间（如 "21:30"，null 表示不提醒）
}

/** 空白的用户资料（初始默认值） */
export const EMPTY_PROFILE: UserProfile = {
  preferredName: '',
  major: '',
  grade: '',
  challenges: [],
  workplaces: [],
  planTime: null,
  reflectionTime: null,
}

/** 每日心情记录，按日期保存在本地 moods.json 中 */
export interface DailyMoodRecord {
  date: string
  mood: 1 | 2 | 3 | 4 | 5
  note: string
  updatedAt: number
}

/** 优先级显示配置 */
export const PRIORITY_CONFIG = {
  high: {
    label: 'High',
    color: 'text-red-500',
    bg: 'bg-red-50',
    border: 'border-red-200',
    dot: 'bg-red-500'
  },
  medium: {
    label: 'Med',
    color: 'text-orange-500',
    bg: 'bg-orange-50',
    border: 'border-orange-200',
    dot: 'bg-orange-500'
  },
  low: {
    label: 'Low',
    color: 'text-blue-500',
    bg: 'bg-blue-50',
    border: 'border-blue-200',
    dot: 'bg-blue-400'
  }
} as const
