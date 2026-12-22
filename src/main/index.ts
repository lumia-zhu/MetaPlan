import { app, BrowserWindow, ipcMain, powerMonitor, screen } from 'electron'
import fs from 'fs'
import { S } from './state'
import { join } from 'path'
import { loadPreferences, savePreferences, sendCompletion } from './preferences'
import { seedDemo } from './demo'
import {
  migrateTasksIfNeeded,
  loadTasks, saveTasks,
  findCarryOverTasks, findAllCarryOverTasks, executeCarryOver, executeMultiCarryOver,
  loadProfile, saveProfile,
  loadMoodRecord, saveMoodRecord,
  loadActivityData, activitySampler,
  appendTrackerEvents, loadTrackerEvents,
  safeWriteJSON, getReflectionChatPath,
  getTodayStr,
  saveRawSession, loadRawSession, listRawSessionKeys,
  loadMemoryStore, saveMemoryStore,
  saveAIConversation, loadAIConversation, listAIConversationIds,
} from './storage'
import {
  MAIN_WIDTH, MAIN_HEIGHT,
  computeUIScale, scaled,
  safeWinOp,
  createMainWindow, createTray, updateTrayMenu,
  enterWidget, exitWidget,
  startWidgetHeartbeat, stopWidgetHeartbeat,
  validateWidgetBounds, refreshDragRegion, centerWidgetWindow,
  startReflectionTimer,
  startPlanTimer,
} from './window'

// ===================== 全局异常兜底（防止闪退） =====================

process.on('uncaughtException', (err) => {
  console.error('[FATAL] Uncaught exception:', err)
})
process.on('unhandledRejection', (reason) => {
  console.error('[FATAL] Unhandled rejection:', reason)
})

const demo = process.argv.includes('--metaplan-demo')
const testRoot = process.env.TEST_USER_DATA_DIR
const dataRoot = join(testRoot || app.getPath('appData'), 'MetaPlan Desktop', demo ? 'demo' : 'personal')
fs.mkdirSync(dataRoot, { recursive: true })
app.setPath('userData', dataRoot)
app.setPath('sessionData', dataRoot)

// ===================== Chromium flags =====================

app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')

// ===================== Single Instance Lock =====================

const isTestMode = !!process.env.TEST_USER_DATA_DIR
const gotTheLock = isTestMode || app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
}

let appQuitTracked = false

function appendAppQuitEvent(): void {
  if (appQuitTracked) return
  appQuitTracked = true
  const date = getTodayStr()
  appendTrackerEvents(date, [{
    id: `main-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    type: 'app.quit',
    timestamp: Date.now(),
    date,
    logicalDate: date,
    payload: {},
  }])
}

// ===================== IPC 通信 =====================

function setupIPC(): void {
  // -------- 任务数据 --------
  ipcMain.handle('tasks:load', (_, date?: string) => loadTasks(date || getTodayStr()))
  ipcMain.handle('tasks:save', (_, date: string, tasks: unknown[]) => saveTasks(date, tasks))
  ipcMain.handle('tasks:findCarryOver', (_, today?: string) =>
    findCarryOverTasks(today || getTodayStr()))
  ipcMain.handle('tasks:findAllCarryOver', (_, today?: string) =>
    findAllCarryOverTasks(today || getTodayStr()))
  ipcMain.handle('tasks:carryOver', (_, fromDate: string, taskIds: string[], today?: string) =>
    executeCarryOver(fromDate, taskIds, today || getTodayStr()))
  ipcMain.handle('tasks:multiCarryOver', (_, dateTaskMap: Record<string, string[]>, today?: string) =>
    executeMultiCarryOver(dateTaskMap, today || getTodayStr()))

  // -------- 托盘同步 --------
  ipcMain.on('tray:updateCount', (_, count: number) => {
    S.pendingCount = count
    updateTrayMenu()
  })

  // -------- 窗口模式查询 --------
  ipcMain.handle('window:getMode', () => {
    const isFirstInit = !S.rendererReady
    S.rendererReady = true
    return { isWidgetMode: S.isWidgetMode, isFirstInit }
  })

  // -------- 窗口控制 --------
  ipcMain.on('window:minimize', () => S.mainWindow?.minimize())
  ipcMain.on('window:hide',     () => { S.mainWindow?.hide(); updateTrayMenu() })
  ipcMain.on('window:quit',     () => { S.forceQuit = true; app.quit() })
  ipcMain.on('window:enterWidget', () => { enterWidget(); updateTrayMenu() })
  ipcMain.on('window:exitWidget',  () => { exitWidget();  updateTrayMenu() })

  // -------- 小组件动态 resize --------
  ipcMain.on('window:resizeWidget', (_, width: number, height: number) => {
    if (!S.mainWindow || S.mainWindow.isDestroyed() || !S.isWidgetMode) return
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return

    const sw = scaled(width)
    const sh = scaled(height)

    safeWinOp('resizeWidget', (win) => {
      win.setMinimumSize(1, 1)
      win.setMaximumSize(9999, 9999)
      centerWidgetWindow(win, sw, sh)
      win.setMinimumSize(sw, sh)
      win.setMaximumSize(sw, sh)
      win.setAlwaysOnTop(true, 'screen-saver')
      win.moveTop()
    })

    setTimeout(() => {
      if (S.mainWindow && !S.mainWindow.isDestroyed()) {
        S.mainWindow.webContents.send('widget:refreshDrag')
      }
    }, 80)

    setTimeout(() => {
      safeWinOp('resizeWidget:verify', (win) => {
        if (S.isWidgetMode) {
          let needRefresh = false
          if (!win.isVisible()) {
            console.log('[resizeWidget] Window not visible, restoring')
            if (!process.env.TEST_USER_DATA_DIR) win.show()
            needRefresh = true
          }
          if (win.isMinimized()) {
            win.restore()
            needRefresh = true
          }
          if (needRefresh) refreshDragRegion()
        }
      })
    }, 200)
  })

  // -------- 主窗口动态 resize --------
  ipcMain.on('window:resizeMain', (_, width: number, height: number) => {
    if (!S.mainWindow || S.mainWindow.isDestroyed() || S.isWidgetMode) return
    if (!Number.isFinite(width) || width < 1) return
    safeWinOp('resizeMain', (win) => {
      const [, curH] = win.getSize()
      const sw = scaled(width)
      const sh = height && Number.isFinite(height) ? scaled(height) : curH
      win.setMinimumSize(Math.min(sw, scaled(MAIN_WIDTH)), scaled(MAIN_HEIGHT))
      win.setSize(sw, sh)
    })
  })

  // -------- 用户资料 --------
  ipcMain.handle('profile:load', () => loadProfile())
  ipcMain.handle('profile:save', (_, profile: Record<string, unknown>) => {
    const result = saveProfile(profile)
    startReflectionTimer()
    startPlanTimer()
    return result
  })

  // -------- 每日心情记录 --------
  ipcMain.handle('mood:load', (_, date: string) => loadMoodRecord(date))
  ipcMain.handle('mood:save', (_, record: {
    date: string
    mood: 1 | 2 | 3 | 4 | 5
    note: string
    updatedAt: number
  }) => saveMoodRecord(record))

  ipcMain.handle('ai:loadConfig', () => loadPreferences(demo))
  ipcMain.handle('ai:saveConfig', (_, config) => {
    if (demo) throw new Error('Settings are disabled during the demo.')
    const previous = loadPreferences(false)
    const saved = savePreferences(config)
    if (saved.trackActivity !== previous.trackActivity) {
      if (saved.trackActivity) activitySampler.start()
      else activitySampler.stop()
    }
    return saved
  })

  ipcMain.handle('ai:request', async (_, payload: { body: string }) => {
    try {
      const response = await sendCompletion(payload.body, demo, false)
      const body = response.ok ? await response.text() : 'Check your endpoint, model and key.'
      return { ok: response.ok, status: response.status, body }
    } catch {
      return { ok: false, status: 0, body: 'AI unavailable. Check your settings or connection.' }
    }
  })

  let streamId = 0
  ipcMain.handle('ai:requestStream', (event, payload: { body: string }) => {
    const requestId = String(++streamId)
    const sender = event.sender
    const emit = (name: string, text?: string) => {
      if (!sender.isDestroyed()) sender.send('ai:stream-' + name, requestId, text)
    }
    void (async () => {
      try {
        const response = await sendCompletion(payload.body, demo, true)
        if (!response.ok || !response.body) throw new Error('Unavailable')
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        let received = false
        while (true) {
          const { done, value } = await reader.read()
          buffer += decoder.decode(value, { stream: !done }) + (done ? '\n' : '')
          const lines = buffer.split('\n')
          buffer = lines.pop() || ''
          for (const line of lines) {
            if (!line.startsWith('data:')) continue
            const text = line.slice(5).trim()
            if (text === '[DONE]') {
              if (!received) throw new Error('No content')
              emit('end')
              return
            }
            if (!text) continue
            const delta = JSON.parse(text)?.choices?.[0]?.delta?.content
            if (typeof delta === 'string' && delta) {
              received = true
              emit('chunk', delta)
            }
          }
          if (done) break
        }
        if (!received) throw new Error('No content')
        emit('end')
      } catch {
        emit('error', 'AI unavailable. Check your settings or connection.')
      }
    })()
    return { requestId }
  })

  // -------- 行为追踪 --------
  ipcMain.handle('tracker:append', (_, date: string, events: unknown[]) =>
    appendTrackerEvents(date, events))
  ipcMain.handle('tracker:load', (_, date: string) =>
    loadTrackerEvents(date))

  // -------- 反思记录 --------
  ipcMain.handle('reflection:save', (_, key: string, data: unknown) => {
    try {
      safeWriteJSON(getReflectionChatPath(key), data)
      return true
    } catch (e) { console.error('[reflection:save]', e); return false }
  })
  ipcMain.handle('reflection:load', (_, key: string) => {
    try {
      const p = getReflectionChatPath(key)
      if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf-8'))
    } catch (e) { console.error('[reflection:load]', e) }
    return null
  })

  // -------- Memory: Raw Session --------
  ipcMain.handle('memory:saveRawSession', (_, key: string, data: unknown) => {
    return saveRawSession(key, data as any)
  })
  ipcMain.handle('memory:loadRawSession', (_, key: string) => {
    return loadRawSession(key)
  })
  ipcMain.handle('memory:listRawSessionKeys', () => {
    return listRawSessionKeys()
  })

  // -------- AI Conversations --------
  ipcMain.handle('aiConversation:save', (_, data: unknown) => {
    return saveAIConversation(data as any)
  })
  ipcMain.handle('aiConversation:load', (_, conversationId: string) => {
    return loadAIConversation(conversationId)
  })
  ipcMain.handle('aiConversation:listIds', () => {
    return listAIConversationIds()
  })

  // -------- Memory: Structured Store --------
  ipcMain.handle('memory:loadStore', () => {
    return loadMemoryStore()
  })
  ipcMain.handle('memory:saveStore', (_, store: unknown) => {
    return saveMemoryStore(store as any)
  })

  // -------- 活跃度数据 --------
  ipcMain.handle('activity:load', (_, date: string) => {
    activitySampler.flush()
    return loadActivityData(date)
  })
}

// ===================== 应用生命周期 =====================

app.on('second-instance', () => {
  safeWinOp('second-instance', (win) => {
    if (win.isMinimized()) win.restore()
    if (!process.env.TEST_USER_DATA_DIR) win.show()
    if (!process.env.TEST_USER_DATA_DIR) win.focus()
  })
})

app.whenReady().then(async () => {
  app.setAppUserModelId('org.metaplan.desktop')
  if (demo) seedDemo()
  migrateTasksIfNeeded()

  S.uiScale = computeUIScale()
  console.log(`[UIScale] workArea=${screen.getPrimaryDisplay().workAreaSize.width}, uiScale=${S.uiScale}`)

  setupIPC()
  createMainWindow()
  if (!isTestMode) {
    createTray()
    startReflectionTimer()
    startPlanTimer()
  }
  if (!demo && loadPreferences(false).trackActivity) activitySampler.start()

  // 显示器变化时重新校验 widget 位置
  screen.on('display-removed', () => {
    console.log('[Display] Display removed, validating widget bounds')
    validateWidgetBounds()
  })
  screen.on('display-metrics-changed', () => {
    console.log('[Display] Display metrics changed, validating widget bounds')
    validateWidgetBounds()
  })

  // 系统唤醒 / 解锁后恢复窗口状态；仅在检测到白屏时才 reload
  const handleWakeUp = (source: string) => {
    if (!S.mainWindow) return
    console.log(`[Power] ${source} detected, restoring window`)
    safeWinOp(source, (win) => {
      if (S.isWidgetMode) {
        win.setAlwaysOnTop(true, 'screen-saver')
        win.moveTop()
        if (win.isMinimized()) win.restore()
        if (!process.env.TEST_USER_DATA_DIR) win.show()
        refreshDragRegion()
        startWidgetHeartbeat()
      }
      win.webContents.setZoomFactor(S.uiScale)
      win.webContents.send('window:modeSync', { isWidgetMode: S.isWidgetMode })

      // 检测页面是否存活：查询 #root 子元素数量，为 0 则判定白屏
      setTimeout(async () => {
        if (!S.mainWindow || S.mainWindow.isDestroyed()) return
        try {
          const childCount = await S.mainWindow.webContents
            .executeJavaScript('document.getElementById("root")?.childElementCount ?? 0')
          if (childCount === 0) {
            console.log(`[Power] ${source}: blank screen detected (root has 0 children), reloading`)
            S.mainWindow.webContents.reload()
          } else {
            console.log(`[Power] ${source}: page alive (root has ${childCount} children), skip reload`)
          }
        } catch {
          console.log(`[Power] ${source}: executeJavaScript failed, reloading as fallback`)
          if (S.mainWindow && !S.mainWindow.isDestroyed()) {
            S.mainWindow.webContents.reload()
          }
        }
      }, 800)
    })
    validateWidgetBounds()
  }

  powerMonitor.on('resume', () => handleWakeUp('resume'))
  powerMonitor.on('unlock-screen', () => handleWakeUp('unlock-screen'))

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
  })
})

app.on('before-quit', () => {
  S.forceQuit = true
  appendAppQuitEvent()
  stopWidgetHeartbeat()
  activitySampler.stop()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && S.forceQuit) {
    app.quit()
  }
})
