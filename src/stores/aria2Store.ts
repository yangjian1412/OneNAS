import AsyncStorage from '@react-native-async-storage/async-storage'
import { create } from 'zustand'
import type {
  Aria2ServerConfig,
  Aria2Task,
  Aria2GlobalStat,
  ServiceConfig,
} from '@/types'
import {
  aria2Snapshot,
  aria2TellWaiting,
  aria2TellStopped,
  aria2Pause,
  aria2Unpause,
  aria2Remove,
  aria2ForceRemove,
  aria2AddUri,
  aria2Ping,
  aria2GetGlobalOption,
  aria2ChangeGlobalOption,
} from '@/lib/api/aria2'

// 1 秒一轮 + 一轮里最重的请求要几 MB，结果就是轮询互相挤在一起，界面永远转圈
const AUTO_REFRESH_MS = 3000
const PAGE_SIZE = 50
// aria2 的 tellStopped 带 files，实测每条约 5 KB：25 条 = 132 KB（不带 files 只有 5 KB，
// 但文件名和「重试」都要用 files）。所以已完成只能按小页取，而且只有切到那个 tab 才取。
const STOPPED_PAGE = 20
const AUTOREFRESH_KEY = 'aria2:autorefresh'

interface Aria2State {
  server: Aria2ServerConfig | null
  version: string
  active: Aria2Task[]
  waiting: Aria2Task[]
  stopped: Aria2Task[]
  waitingHasMore: boolean
  stoppedHasMore: boolean
  stoppedLoaded: boolean
  loadingPage: boolean
  loadingStopped: boolean
  globalStat: Aria2GlobalStat | null
  globalOption: Record<string, string>
  isLoading: boolean
  error: string | null
  autoRefresh: boolean

  setServer: (server: Aria2ServerConfig | null) => void
  setError: (e: string | null) => void
  setAutoRefresh: (v: boolean) => void
  logout: () => void

  loadHome: () => Promise<void>
  refresh: () => Promise<void>
  loadWaitingPage: () => Promise<void>
  loadStoppedPage: (reset?: boolean) => Promise<void>
  pause: (gid: string) => Promise<void>
  unpause: (gid: string) => Promise<void>
  remove: (gid: string) => Promise<void>
  forceRemove: (gid: string) => Promise<void>
  addUri: (uris: string[], options?: Record<string, string>) => Promise<string | null>
  loadGlobalOption: () => Promise<void>
  saveGlobalOption: (options: Record<string, string>) => Promise<boolean>
  initWithService: (service: ServiceConfig) => Promise<void>
}

function normalizeFromService(svc: ServiceConfig): Aria2ServerConfig {
  let url = (svc.url || '').trim()
  if (url && !/\/jsonrpc$/i.test(url)) url = url.replace(/\/+$/, '') + '/jsonrpc'
  return {
    id: svc.id,
    name: svc.name || 'Aria2',
    url,
    // secret 一定要 trim：粘贴时带的尾空格会变成 token:xxx␠，服务端只会回 Unauthorized
    secret: (svc.apiKey || svc.password || '').trim(),
  }
}

// 单例轮询器：所有 screen 实例共享一份 setInterval
let pollTimer: ReturnType<typeof setInterval> | null = null
function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
}

// 一轮没结束就不再开第二轮：轮询叠起来会把 RPC 连接堵死
let loadInFlight = false
// 已完成列表当前窗口的起始 offset（aria2 按 FIFO 返回，我们取最新的一段）；-1 = 还没取过
let stoppedFrom = -1

export const useAria2Store = create<Aria2State>((set, get) => {
  const startPolling = () => {
    stopPolling()
    const s = get()
    if (!s.autoRefresh || !s.server) return
    pollTimer = setInterval(() => { void get().refresh() }, AUTO_REFRESH_MS)
  }

  return {
    server: null,
    version: '',
    active: [],
    waiting: [],
    stopped: [],
    waitingHasMore: false,
    stoppedHasMore: false,
    stoppedLoaded: false,
    loadingPage: false,
    loadingStopped: false,
    globalStat: null,
    globalOption: {},
    isLoading: false,
    error: null,
    autoRefresh: true,

    setServer: (server) => { stoppedFrom = -1; set({ server, stoppedLoaded: false, stopped: [], stoppedHasMore: false }); startPolling() },
    setError: (error) => set({ error }),
    setAutoRefresh: (v) => {
      set({ autoRefresh: v })
      AsyncStorage.setItem(AUTOREFRESH_KEY, v ? '1' : '0').catch(() => {})
      if (v) startPolling(); else stopPolling()
    },
    logout: () => {
      stopPolling()
      stoppedFrom = -1
      set({
        server: null,
        version: '',
        active: [],
        waiting: [],
        stopped: [],
        waitingHasMore: false,
        stoppedHasMore: false,
        stoppedLoaded: false,
        loadingPage: false,
        loadingStopped: false,
        globalStat: null,
        globalOption: {},
        error: null,
      })
    },

    initWithService: async (service) => {
      const cfg = normalizeFromService(service)
      if (!cfg.url) {
        set({ error: 'Aria2 未配置 URL' })
        return
      }
      const cur = get().server
      // 已经连着同一个服务（切后台再回来、从别的 tab 切回来）就别再握手一次
      if (cur && cur.id === cfg.id && cur.url === cfg.url && cur.secret === cfg.secret && get().version) {
        await get().refresh()
        return
      }
      set({ server: cfg, error: null, stoppedLoaded: false, stopped: [], stoppedHasMore: false })
      stoppedFrom = -1
      const ping = await aria2Ping(cfg)
      if (!ping.ok) {
        set({ error: ping.error ?? 'Aria2 连接失败' })
        return
      }
      set({ version: ping.version ?? '' })
      void get().loadHome()
      void get().loadGlobalOption()
      startPolling()
    },

    loadHome: async () => {
      const server = get().server
      if (!server || loadInFlight) return
      loadInFlight = true
      set({ isLoading: true })
      try {
        // 已完成不在这里取：它是整轮里最重的一项（1000 条 = 5.4 MB），只在切到那个 tab 时分页取
        const snap = await aria2Snapshot(server, PAGE_SIZE)
        const totalWaiting = Number(snap.stat?.numWaiting) || 0
        set((cur) => ({
          version: snap.version ?? cur.version,
          // 某一项失败时保留上一次的数据，不要让列表闪空
          globalStat: snap.stat ?? cur.globalStat,
          active: snap.active ?? cur.active,
          waiting: snap.waiting ?? cur.waiting,
          waitingHasMore: snap.waiting ? snap.waiting.length < totalWaiting : cur.waitingHasMore,
          error: snap.error,
        }))
      } finally {
        loadInFlight = false
        set({ isLoading: false })
      }
    },

    refresh: async () => {
      await get().loadHome()
    },

    loadWaitingPage: async () => {
      const server = get().server
      if (!server) return
      const s = get()
      if (!s.waitingHasMore || s.loadingPage) return
      set({ loadingPage: true })
      const totalWaiting = Number(s.globalStat?.numWaiting) || 0
      const next = await aria2TellWaiting(server, s.waiting.length, PAGE_SIZE)
      if (next === null) {
        set({ loadingPage: false, error: '读取等待队列失败' })
        return
      }
      set((cur) => ({
        waiting: [...cur.waiting, ...next],
        waitingHasMore: cur.waiting.length + next.length < totalWaiting,
        loadingPage: false,
      }))
    },

    loadStoppedPage: async (reset) => {
      const server = get().server
      if (!server) return
      if (get().loadingStopped) return
      if (reset) stoppedFrom = -1
      const total = Number(get().globalStat?.numStopped) || 0
      if (stoppedFrom >= 0 && stoppedFrom <= 0) return // 已经取到最早的一段了
      // aria2 的 tellStopped 是「最旧在前」，所以第一页要取窗口 = 最新的 STOPPED_PAGE 条
      const from = stoppedFrom < 0 ? Math.max(0, total - STOPPED_PAGE) : Math.max(0, stoppedFrom - STOPPED_PAGE)
      set({ loadingStopped: true })
      const page = await aria2TellStopped(server, from, STOPPED_PAGE)
      if (page === null) {
        set({ loadingStopped: false, error: '读取已完成列表失败' })
        return
      }
      const newestFirst = page.slice().reverse()
      stoppedFrom = from
      set((cur) => ({
        stopped: (reset || cur.stopped.length === 0) ? newestFirst : [...cur.stopped, ...newestFirst],
        stoppedLoaded: true,
        stoppedHasMore: from > 0,
        loadingStopped: false,
      }))
    },

    pause: async (gid) => {
      const server = get().server
      if (!server) return
      await aria2Pause(server, gid)
      await get().loadHome()
    },

    unpause: async (gid) => {
      const server = get().server
      if (!server) return
      await aria2Unpause(server, gid)
      await get().loadHome()
    },

    remove: async (gid) => {
      const server = get().server
      if (!server) return
      await aria2Remove(server, gid)
      await get().loadHome()
      // 已完成列表不在轮询里（它太重），所以删掉的条目在本地同步去掉，不然它一直挂在界面上
      set((cur) => ({ stopped: cur.stopped.filter((x) => x.gid !== gid) }))
    },

    forceRemove: async (gid) => {
      const server = get().server
      if (!server) return
      await aria2ForceRemove(server, gid)
      await get().loadHome()
      set((cur) => ({
        stopped: cur.stopped.filter((x) => x.gid !== gid),
        active: cur.active.filter((x) => x.gid !== gid),
        waiting: cur.waiting.filter((x) => x.gid !== gid),
      }))
    },

    addUri: async (uris, options) => {
      const server = get().server
      if (!server) return null
      try {
        const gid = await aria2AddUri(server, uris, options)
        await get().loadHome()
        return gid
      } catch {
        return null
      }
    },

    loadGlobalOption: async () => {
      const server = get().server
      if (!server) return
      const opt = await aria2GetGlobalOption(server)
      if (opt) set({ globalOption: opt })
    },

    saveGlobalOption: async (options) => {
      const server = get().server
      if (!server) return false
      const ok = await aria2ChangeGlobalOption(server, options)
      if (ok) await get().loadGlobalOption()
      return ok
    },
  }
})

export async function loadAria2AutoRefreshPersisted(): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(AUTOREFRESH_KEY)
    if (raw === '0') return false
    if (raw === '1') return true
    return true
  } catch { return true }
}
