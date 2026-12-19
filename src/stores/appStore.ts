import { create } from 'zustand'
import { ServerConfig, ServiceConfig, Container, SystemInfo, ThemeMode, DownloadTask, ExportPayloadV2, WebDavConfig, FBQConfig, FileBackend, NasManagementBackend, PortainerConfig } from '@/types'
import { loadItem, saveItem } from '@/lib/storage'
import { STORAGE_KEYS } from '@/lib/constants'
import CryptoJS from 'crypto-js'
import { useQBitStore, loadQBitAutoRefreshPersisted } from '@/stores/qbittorrentStore'
import { useAria2Store, loadAria2AutoRefreshPersisted } from '@/stores/aria2Store'
import { useKomgaStore, loadKomgaAutoRefreshPersisted } from '@/stores/komgaStore'

export type FileSortBy = 'name' | 'size' | 'modified'
export type FileSortDir = 'asc' | 'desc'
export interface FileSort {
  by: FileSortBy
  dir: FileSortDir
}

// 文件页「本页选项」：移动/复制这类写操作的行为开关。
// 默认值 = 这些功能上线前的行为（全不额外确认、不跳转、不提示），升级用户不会突然多弹框。
// lastDst 不是偏好而是数据（每个后端/存储源记住上次移动目标），所以放在同一份持久化里，
// 「恢复默认」不清它（见 FileScreen 的 reset 只写回上面几项）。
export type MoveJumpMode = 'always' | 'never' | 'ask'
export type ConflictMode = 'ask' | 'rename' | 'overwrite'
export interface FileOpsPrefs {
  confirmOps: boolean
  afterMoveJump: MoveJumpMode
  showSuccess: boolean
  lastDstStart: boolean
  conflictMode: ConflictMode
  lastDst: Record<string, string>
}

export const DEFAULT_FILE_OPS_PREFS: FileOpsPrefs = {
  confirmOps: false,
  afterMoveJump: 'never',
  showSuccess: false,
  lastDstStart: false,
  conflictMode: 'ask',
  lastDst: {},
}

// 老配置里没有的字段按默认补齐（导入旧导出文件 / 升级后第一次读）
function normalizeFileOpsPrefs(raw: any): FileOpsPrefs {
  const d = DEFAULT_FILE_OPS_PREFS
  if (!raw || typeof raw !== 'object') return { ...d, lastDst: {} }
  const jump = raw.afterMoveJump
  const conflict = raw.conflictMode
  return {
    confirmOps: typeof raw.confirmOps === 'boolean' ? raw.confirmOps : d.confirmOps,
    afterMoveJump: jump === 'always' || jump === 'ask' || jump === 'never' ? jump : d.afterMoveJump,
    showSuccess: typeof raw.showSuccess === 'boolean' ? raw.showSuccess : d.showSuccess,
    lastDstStart: typeof raw.lastDstStart === 'boolean' ? raw.lastDstStart : d.lastDstStart,
    conflictMode: conflict === 'rename' || conflict === 'overwrite' ? conflict : d.conflictMode,
    lastDst: raw.lastDst && typeof raw.lastDst === 'object' ? raw.lastDst : {},
  }
}

interface PersistPayload {
  servers: ServerConfig[]
  services: ServiceConfig[]
  typeOrder: Record<string, number>
  theme: ThemeMode
  hideNasManagement: boolean
  hideTabLabels: boolean
  fileSort: FileSort
  fileTopBarCollapsed: boolean
  fileOpsPrefs: FileOpsPrefs
  fileBackend: FileBackend
  webdavServer: WebDavConfig | null
  fbqServer: FBQConfig | null
  nasManagementBackend: NasManagementBackend
  portainerServer: PortainerConfig | null
  downloads: DownloadTask[]
}

async function persist(s: AppState, extra?: Partial<PersistPayload>) {
  const payload: PersistPayload = {
    servers: extra?.servers ?? s.servers,
    services: extra?.services ?? s.services,
    typeOrder: extra?.typeOrder ?? s.typeOrder,
    theme: extra?.theme ?? s.theme,
    hideNasManagement: extra?.hideNasManagement ?? s.hideNasManagement,
    hideTabLabels: extra?.hideTabLabels ?? s.hideTabLabels,
    fileSort: extra?.fileSort ?? s.fileSort,
    fileTopBarCollapsed: extra?.fileTopBarCollapsed ?? s.fileTopBarCollapsed,
    fileOpsPrefs: extra?.fileOpsPrefs ?? s.fileOpsPrefs,
    fileBackend: extra?.fileBackend ?? s.fileBackend,
    webdavServer: extra?.webdavServer !== undefined ? extra.webdavServer : s.webdavServer,
    fbqServer: extra?.fbqServer !== undefined ? extra.fbqServer : s.fbqServer,
    nasManagementBackend: extra?.nasManagementBackend ?? s.nasManagementBackend,
    portainerServer: extra?.portainerServer !== undefined ? extra.portainerServer : s.portainerServer,
  }
  await saveItem(STORAGE_KEYS.CONFIG, JSON.stringify(payload))
}

// 统一清洗：清除旧版 calibre 残留，保证每个服务类型只有一条真实配置。
// - type 为 calibre 且无 url ⇒ 纯占位，直接删除
// - type 为 calibre 且有 url ⇒ 转成 talebook（保守，避免误删真实配置）
// - talebook 按 url 去重
function normalizeServices(services: any[]): ServiceConfig[] {
  const out: ServiceConfig[] = []
  for (const s of services) {
    if (!s) continue
    const type = String(s.type ?? '').toLowerCase()
    const url = String(s.url ?? '')
    if (type === 'calibre') {
      if (!url) continue
      out.push({ ...s, type: 'talebook' as ServiceConfig['type'] })
      continue
    }
    // 空地址的占位残留（如导入的数据里 name=Calibre、type=talebook、url=空）直接丢弃，
    // 避免设置页 find() 匹配到该空条目导致标签名/开关错乱
    if (type === 'talebook' && !url) continue
    out.push(s)
  }
  // talebook 按 url 去重
  const seenTalebook = new Set<string>()
  return out.filter((s) => {
    if (s.type === 'talebook') {
      const key = `talebook:${String(s.url ?? '')}`
      if (seenTalebook.has(key)) return false
      seenTalebook.add(key)
    }
    return true
  })
}

export interface AppState {
  loaded: boolean
  servers: ServerConfig[]
  services: ServiceConfig[]
  typeOrder: Record<string, number>
  containers: Container[]
  systemInfo: SystemInfo | null
  theme: ThemeMode
  hideNasManagement: boolean
  hideTabLabels: boolean
  fileSort: FileSort
  fileTopBarCollapsed: boolean
  fileOpsPrefs: FileOpsPrefs
  fileBackend: FileBackend
  webdavServer: WebDavConfig | null
  fbqServer: FBQConfig | null
  nasManagementBackend: NasManagementBackend
  portainerServer: PortainerConfig | null

  init: () => Promise<void>

  setServers: (servers: ServerConfig[]) => void
  addServer: (server: ServerConfig) => void
  updateServer: (id: string, server: ServerConfig) => void
  deleteServer: (id: string) => void

  setServices: (services: ServiceConfig[]) => void
  addService: (service: ServiceConfig) => void
  updateService: (id: string, partial: Partial<ServiceConfig>) => void
  deleteService: (id: string) => void
  setTypeOrder: (order: Record<string, number>) => void

  setContainers: (containers: Container[]) => void
  setSystemInfo: (info: SystemInfo | null) => void
  setTheme: (theme: ThemeMode) => void
  setHideNasManagement: (hidden: boolean) => void
  setHideTabLabels: (hidden: boolean) => void
  setFileSort: (sort: FileSort) => void
  setFileTopBarCollapsed: (collapsed: boolean) => void
  setFileOpsPrefs: (partial: Partial<Omit<FileOpsPrefs, 'lastDst'>>) => void
  setFileLastDst: (key: string, path: string) => void
  setFileBackend: (b: FileBackend) => void
  setWebDavServer: (cfg: WebDavConfig | null) => void
  setFBQServer: (cfg: FBQConfig | null) => void
  setNasManagementBackend: (b: NasManagementBackend) => void
  setPortainerServer: (cfg: PortainerConfig | null) => void
  addDownload: (task: DownloadTask) => void
  updateDownload: (task: DownloadTask) => void
  removeDownload: (id: number) => void
  clearDownloads: () => void

  importConfig: (json: string, key?: string) => Promise<{ ok: boolean; error?: string }>
  exportConfig: (key: string) => Promise<string>
}

export const useAppStore = create<AppState>((set, get) => ({
  loaded: false,
  servers: [],
  services: [],
  typeOrder: {},
  containers: [],
  systemInfo: null,
  theme: 'system',
  hideNasManagement: false,
  hideTabLabels: true,
  fileSort: { by: 'name', dir: 'asc' },
  fileTopBarCollapsed: false,
  fileOpsPrefs: { ...DEFAULT_FILE_OPS_PREFS, lastDst: {} },
  fileBackend: 'filebrowser',
  webdavServer: null,
  fbqServer: null,
  nasManagementBackend: 'unraid',
  portainerServer: null,
  downloads: [],

  init: async () => {
    try {
      const raw = await loadItem<string>(STORAGE_KEYS.CONFIG)
      if (!raw) {
        set({ loaded: true })
        return
      }

      const cfg = JSON.parse(raw)
      const servers = cfg.servers ?? []
      const services = normalizeServices(cfg.services ?? [])
      const typeOrder = cfg.typeOrder ?? {}
      const theme = cfg.theme ?? 'system'
      const hideNasManagement = cfg.hideNasManagement ?? false
      const hideTabLabels = cfg.hideTabLabels ?? true
      const fileSort = cfg.fileSort ?? { by: 'name', dir: 'asc' }
      const fileTopBarCollapsed = cfg.fileTopBarCollapsed ?? false
      const fileOpsPrefs = normalizeFileOpsPrefs(cfg.fileOpsPrefs)
      const fileBackend = cfg.fileBackend ?? 'filebrowser'
      const webdavServer = cfg.webdavServer ?? null
      const fbqServer = cfg.fbqServer ?? null
      const nasManagementBackend = cfg.nasManagementBackend ?? 'unraid'
      const portainerServer = cfg.portainerServer ?? null
set({
        loaded: true,
        servers,
        services,
        typeOrder,
        theme,
        hideNasManagement,
        hideTabLabels,
        fileSort,
        fileTopBarCollapsed,
        fileOpsPrefs,
        fileBackend,
        webdavServer,
        fbqServer,
        nasManagementBackend,
        portainerServer,
      })
      void persist(get(), { servers, services, typeOrder, theme, hideNasManagement, hideTabLabels, fileSort, fileTopBarCollapsed, fileOpsPrefs, fileBackend, webdavServer, fbqServer, nasManagementBackend, portainerServer })
    } catch {
      set({ loaded: true })
    }

    // 加载 qb / aria2 自动刷新持久化设置
    const qbAutoRefresh = await loadQBitAutoRefreshPersisted()
    useQBitStore.setState({ autoRefresh: qbAutoRefresh })
    const aria2AutoRefresh = await loadAria2AutoRefreshPersisted()
    useAria2Store.setState({ autoRefresh: aria2AutoRefresh })
    const komgaAutoRefresh = await loadKomgaAutoRefreshPersisted()
    useKomgaStore.setState({ autoRefresh: komgaAutoRefresh })
  },

  setServers: (servers) => { set({ servers }); persist(get(), { servers }) },
  addServer: (server) => { const servers = [...get().servers, server]; set({ servers }); persist(get(), { servers }) },
  updateServer: (id, updated) => { const servers = get().servers.map((s) => (s.id === id ? updated : s)); set({ servers }); persist(get(), { servers }) },
  deleteServer: (id) => { const servers = get().servers.filter((s) => s.id !== id); set({ servers }); persist(get(), { servers }) },

  setServices: (services) => { set({ services }); persist(get(), { services }) },
  addService: (service) => { const services = [...get().services, service]; set({ services }); persist(get(), { services }) },
  updateService: (id, partial) => {
    const services = get().services.map((s) => (s.id === id ? { ...s, ...partial } : s))
    set({ services }); persist(get(), { services })
  },
  deleteService: (id) => { const services = get().services.filter((s) => s.id !== id); set({ services }); persist(get(), { services }) },
  setTypeOrder: (typeOrder) => { set({ typeOrder }); persist(get(), { typeOrder }) },

  setContainers: (containers) => set({ containers }),
  setSystemInfo: (systemInfo) => set({ systemInfo }),
  setTheme: (theme) => { set({ theme }); persist(get(), { theme }) },
  setHideNasManagement: (hideNasManagement) => { set({ hideNasManagement }); persist(get(), { hideNasManagement }) },
  setHideTabLabels: (hideTabLabels) => { set({ hideTabLabels }); persist(get(), { hideTabLabels }) },
  setFileSort: (fileSort) => { set({ fileSort }); persist(get(), { fileSort }) },
  setFileTopBarCollapsed: (fileTopBarCollapsed) => { set({ fileTopBarCollapsed }); persist(get(), { fileTopBarCollapsed }) },
  // 只接受偏好部分的局部更新，lastDst（上次目标目录）由 setFileLastDst 单独维护，
  // 所以「恢复默认」传偏好项时不会把已记住的目录一起清掉。
  setFileOpsPrefs: (partial) => {
    const fileOpsPrefs = { ...get().fileOpsPrefs, ...partial }
    set({ fileOpsPrefs })
    persist(get(), { fileOpsPrefs })
  },
  setFileLastDst: (key, path) => {
    const fileOpsPrefs = { ...get().fileOpsPrefs, lastDst: { ...get().fileOpsPrefs.lastDst, [key]: path } }
    set({ fileOpsPrefs })
    persist(get(), { fileOpsPrefs })
  },
  setFileBackend: (fileBackend) => { set({ fileBackend }); persist(get(), { fileBackend }) },
  setWebDavServer: (webdavServer) => { set({ webdavServer }); persist(get(), { webdavServer }) },
  // fbq 客户端的模块态（登录票据 / 存储源）由 FileScreen 在挂载时同步，这里只存配置
  setFBQServer: (fbqServer) => { set({ fbqServer }); persist(get(), { fbqServer }) },
  setNasManagementBackend: (nasManagementBackend) => { set({ nasManagementBackend }); persist(get(), { nasManagementBackend }) },
  setPortainerServer: (portainerServer) => { set({ portainerServer }); persist(get(), { portainerServer }) },
  addDownload: (task) => set((state) => ({ downloads: [...state.downloads, task] })),
  updateDownload: (task) => set((state) => ({ downloads: state.downloads.map((item) => item.id === task.id ? task : item) })),
  removeDownload: (id) => set((state) => ({ downloads: state.downloads.filter((item) => item.id !== id) })),
  clearDownloads: () => set({ downloads: [] }),

  importConfig: async (json: string, key?: string) => {
    let cfg: any
    try {
      cfg = JSON.parse(json)
    } catch {
      return { ok: false, error: '配置格式错误，无法解析' }
    }

    // v2 加密格式：必须用密钥解密
    if (cfg && cfg.v === 2 && cfg.format === 'enc-aes') {
      if (!key || !key.trim()) return { ok: false, error: '该配置已加密，请输入密钥' }
      let plain: string | null = null
      try {
        plain = CryptoJS.AES.decrypt(cfg.cipher, key.trim()).toString(CryptoJS.enc.Utf8)
      } catch {
        plain = null
      }
      if (!plain || !plain.startsWith('{')) return { ok: false, error: '密钥错误，无法解密导入' }
      try {
        cfg = JSON.parse(plain)
      } catch {
        return { ok: false, error: '解密成功但配置内容损坏' }
      }
    }

    const servers = cfg.servers ?? []
    const services = normalizeServices(cfg.services ?? [])
    const typeOrder = cfg.typeOrder ?? {}
    const theme = cfg.theme ?? 'light'
    const hideNasManagement = cfg.hideNasManagement ?? false
    const hideTabLabels = cfg.hideTabLabels ?? true
    const fileSort = cfg.fileSort ?? { by: 'name', dir: 'asc' }
    const fileTopBarCollapsed = cfg.fileTopBarCollapsed ?? false
    const fileOpsPrefs = normalizeFileOpsPrefs(cfg.fileOpsPrefs)
    const fileBackend = cfg.fileBackend ?? 'filebrowser'
    const webdavServer = cfg.webdavServer ?? null
    const fbqServer = cfg.fbqServer ?? null
    const nasManagementBackend = cfg.nasManagementBackend ?? 'unraid'
    const portainerServer = cfg.portainerServer ?? null
    set({ servers, services, typeOrder, theme, hideNasManagement, hideTabLabels, fileSort, fileTopBarCollapsed, fileOpsPrefs, fileBackend, webdavServer, fbqServer, nasManagementBackend, portainerServer })
    await persist(get(), { servers, services, typeOrder, theme, hideNasManagement, hideTabLabels, fileSort, fileTopBarCollapsed, fileOpsPrefs, fileBackend, webdavServer, fbqServer, nasManagementBackend, portainerServer })
    return { ok: true }
  },

  exportConfig: async (key: string) => {
    const s = get()
    const cfg = JSON.stringify({
      servers: s.servers,
      services: s.services,
      typeOrder: s.typeOrder,
      theme: s.theme,
      hideNasManagement: s.hideNasManagement,
      hideTabLabels: s.hideTabLabels,
      fileSort: s.fileSort,
      fileTopBarCollapsed: s.fileTopBarCollapsed,
      fileOpsPrefs: s.fileOpsPrefs,
      fileBackend: s.fileBackend,
      webdavServer: s.webdavServer,
      fbqServer: s.fbqServer,
      nasManagementBackend: s.nasManagementBackend,
      portainerServer: s.portainerServer,
    })
    // v2 加密格式：密钥（默认 "0"）AES 加密，导出含密码也行，但不含明文
    const cipher = CryptoJS.AES.encrypt(cfg, key || '0').toString()
    const payload: ExportPayloadV2 = { v: 2, format: 'enc-aes', cipher }
    return JSON.stringify(payload, null, 2)
  },
}))

export function getTab2Service(services: ServiceConfig[]): ServiceConfig | undefined {
  return services.find((s) => s.tabAssignment === 'tab2' && s.enabled && s.type !== 'immich')
}

export function getTab3Service(services: ServiceConfig[]): ServiceConfig | undefined {
  return services.find((s) => s.tabAssignment === 'tab3' && s.enabled && s.type !== 'immich')
}

export function getTopBarServices(services: ServiceConfig[]): ServiceConfig[] {
  return services.filter((s) => s.showInTopBar && s.enabled).sort((a, b) => a.sortOrder - b.sortOrder)
}
