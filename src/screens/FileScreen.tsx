import { useState, useEffect, useCallback, useRef } from 'react'
import { View, Text, FlatList, TextInput, TouchableOpacity, ActivityIndicator, Alert, Modal, Animated, BackHandler, AppState, StyleSheet, Platform, StatusBar, Dimensions, KeyboardAvoidingView, ScrollView, Switch } from 'react-native'
import * as DocumentPicker from 'expo-document-picker'
import { useIsFocused, useNavigation } from '@react-navigation/native'
import { useAppStore, FileSortBy, FileSortDir, DEFAULT_FILE_OPS_PREFS, MoveJumpMode, ConflictMode } from '@/stores/appStore'
import { ServerConfig, FileItem, ServiceConfig, ShareInfo, FileBackend, FBQConfig } from '@/types'
import { login, listFiles, createFolder, deleteResource, renameResource, copyResource, uploadResource, getShares, createShare, deleteShare, getResourceInfo, getFileChecksum, ResourceInfo } from '@/lib/api/filebrowser'
import { connectFileManager, webDavToServer, fbqToServer, listDir as fmListDir, mkdir as fmMkdir, removeFiles as fmRemoveFiles, renameFile as fmRename, copyFile as fmCopy, uploadFile as fmUpload, searchFilesStream as fmSearchStream, getShares as fmGetShares, createShare as fmCreateShare, deleteShare as fmDeleteShare, getResourceInfo as fmGetResourceInfo, getFileChecksum as fmGetChecksum } from '@/lib/api/fileManager'
import { getFileIcon } from '@/lib/fileTypes'
import * as Clipboard from 'expo-clipboard'
import { useTheme } from '@/lib/theme'
import { useLayout } from '@/lib/useLayout'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { sortFiles } from '@/lib/sort'
import type { FolderEntry } from '@/lib/sort'
import ServiceBar from '@/components/ServiceBar'
import ServiceCard from '@/components/ServiceCard'
import { isAudiobookshelfService, isTalebookService } from '@/lib/constants'
import Icon from '@/components/Icon'
import { launchAppWithFallback } from '@/lib/android-intent'
import { buildUrl } from '@/lib/api/client'
import { checkStoragePermission, openAllFilesSettings, enqueueDownload, enqueueDownloadWithHeader, cancelDownload, removeDownload, pollTaskProgress } from '@/lib/downloadManager'
import { getRawFileUrl, getAuthHeaders, getArchiveUrl, getShareLink } from '@/lib/api/fileManager'
import * as fbq from '@/lib/api/fbq'
import { webDavAuthHeader } from '@/lib/api/webdav'
import { getFileCategory } from '@/lib/fileTypes'
import FilePreviewModal from '@/components/FilePreviewModal'
import FolderPickerModal from '@/components/FolderPickerModal'
import JellyfinScreen from '@/screens/JellyfinScreen'
import NavidromeScreen from '@/screens/NavidromeScreen'
import AudiobookshelfScreen from '@/screens/AudiobookshelfScreen'
import TalebookScreen from '@/screens/TalebookScreen'
import KomgaScreen from '@/screens/KomgaScreen'
import Aria2Screen from '@/screens/Aria2Screen'
import QBitTorrentScreen from '@/screens/QBitTorrentScreen'
import OpenListScreen from '@/screens/OpenListScreen'

type EditMode = 'folder' | 'rename' | 'copy' | 'move' | null
type ViewMode = 'list' | 'grid'

const SORT_BY_LABEL: Record<FileSortBy, string> = {
  name: '名称',
  size: '大小',
  modified: '时间',
}
const sortLabel = (by: FileSortBy) => SORT_BY_LABEL[by] ?? '排序'
const encodeRemotePath = (path: string) => path.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')

export default function FileScreen() {
  const servers = useAppStore((s) => s.servers)
  // 响应式网格列数：手机 2 列，平板 3-4 列，大屏 5-6 列
  const { width: layoutW, sheetMaxHeight, contentMaxWidth } = useLayout()
  const gridCols = Math.max(2, Math.min(8, Math.floor(layoutW / 150)))
  const fbServers = servers.filter((s) => s.type === 'filebrowser')
  const fileBackend = useAppStore((s) => s.fileBackend)
  const webdavServer = useAppStore((s) => s.webdavServer)
  const fbqServer = useAppStore((s) => s.fbqServer)
  // fbq 的存储源列表与当前源（多源时顶栏可切换）
  const [fbqSources, setFbqSources] = useState<string[]>([])
  const [fbqSource, setFbqSource] = useState('')
  // 三种后端里只有 WebDAV 不支持搜索/分享/打包下载/checksum
  const supportsFbFeatures = fileBackend !== 'webdav'
  // fbq 存储源多于一个时才显示切换器
  const supportsSourceSwitch = fileBackend === 'fbq' && fbqSources.length > 1
  const t = useTheme()
  const insets = useSafeAreaInsets()

  const [selectedServer, setSelectedServer] = useState<ServerConfig | null>(null)
  const [token, setToken] = useState<string | null>(null)
  const [files, setFiles] = useState<FileItem[]>([])
  const [currentPath, setCurrentPath] = useState('/')
  
  const [viewMode, setViewMode] = useState<ViewMode>('list')
  const [isSearchResults, setIsSearchResults] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [activeService, setActiveService] = useState<ServiceConfig | null>(null)
  const [actionItem, setActionItem] = useState<FileItem | null>(null)
  const [editMode, setEditMode] = useState<EditMode>(null)
  const [editText, setEditText] = useState('')
  const editInputRef = useRef<TextInput>(null)
  const [editSelection, setEditSelection] = useState<{ start: number; end: number } | undefined>(undefined)
  const [actionLoading, setActionLoading] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerMode, setPickerMode] = useState<'copy' | 'move'>('copy')
  const [pickerExclude, setPickerExclude] = useState<string | undefined>(undefined)
  const [multiSelect, setMultiSelect] = useState(false)
  const [selectedPaths, setSelectedPaths] = useState<string[]>([])
  const [sortOpen, setSortOpen] = useState(false)
  const [shareManageOpen, setShareManageOpen] = useState(false)
  const [shareCreateItem, setShareCreateItem] = useState<FileItem | null>(null)
  const [shares, setShares] = useState<ShareInfo[]>([])
  const [shareLoading, setShareLoading] = useState(false)
  const [shareCreatePassword, setShareCreatePassword] = useState('')
  const [shareCreateExpiry, setShareCreateExpiry] = useState<number>(0)
  const [shareCreating, setShareCreating] = useState(false)
  const [detailsItem, setDetailsItem] = useState<FileItem | null>(null)
  const [detailsInfo, setDetailsInfo] = useState<ResourceInfo | null>(null)
  const [detailsLoading, setDetailsLoading] = useState(false)
  const fileSort = useAppStore((s) => s.fileSort)
  const setFileSort = useAppStore((s) => s.setFileSort)
  // 顶栏收起/展开（持久化，默认展开）：收起后隐藏存储源/路径/工具条三行，给文件列表腾空间
  const topBarCollapsed = useAppStore((s) => s.fileTopBarCollapsed)
  const setTopBarCollapsed = useAppStore((s) => s.setFileTopBarCollapsed)
  // 本页选项（移动/复制这类写操作的行为开关，AsyncStorage 持久化）。
  // 默认值 = 这套开关上线前的行为（不额外确认、不跳转、不提示），老用户升级后不会有变化。
  const fileOps = useAppStore((s) => s.fileOpsPrefs)
  const setFileOps = useAppStore((s) => s.setFileOpsPrefs)
  const setFileLastDst = useAppStore((s) => s.setFileLastDst)
  const [opsSheetOpen, setOpsSheetOpen] = useState(false)
  const downloadTasks = useAppStore((s) => s.downloads)
  const addDownload = useAppStore((s) => s.addDownload)
  const removeDownloadTask = useAppStore((s) => s.removeDownload)
  const clearDownloads = useAppStore((s) => s.clearDownloads)
  const updateDownload = useAppStore((s) => s.updateDownload)
  const lastBackPressRef = useRef(0)
  const toastAnim = useRef(new Animated.Value(0)).current
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [toastMsg, setToastMsg] = useState('再按一次退出')
  const navigation = useNavigation()
  const defaultTabBarStyle = { backgroundColor: t.bg, borderTopColor: t.border, height: 72, paddingBottom: 14, paddingTop: 6 }
  useEffect(() => {
    navigation.setOptions({
      tabBarStyle: activeService
        ? { height: 0, paddingTop: 0, paddingBottom: 0, borderTopWidth: 0, overflow: 'hidden', position: 'absolute', bottom: -100 }
        : defaultTabBarStyle,
    })
  }, [activeService, t])
  const isFocused = useIsFocused()
  const isFocusedRef = useRef(isFocused)
  isFocusedRef.current = isFocused

  const [storageAccess, setStorageAccess] = useState<boolean | null>(null)
  const [downloadManageOpen, setDownloadManageOpen] = useState(false)
  const [previewFile, setPreviewFile] = useState<FileItem | null>(null)

  const SEARCH_CATEGORIES = [
    { label: '所有类型', value: 'all' },
    { label: '文件夹', value: 'folder' },
    { label: '文件', value: 'file' },
    { label: '图片', value: 'image' },
    { label: '视频', value: 'video' },
    { label: '音频', value: 'audio' },
    { label: '文档', value: 'doc' },
    { label: '压缩包', value: 'archive' },
  ] as const
  type SearchCategory = (typeof SEARCH_CATEGORIES)[number]['value']

  const [searchModalOpen, setSearchModalOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchCategory, setSearchCategory] = useState<SearchCategory>('all')
  const [searchCategoryOpen, setSearchCategoryOpen] = useState(false)
  const [searchResults, setSearchResults] = useState<FileItem[]>([])
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const searchAbortRef = useRef<AbortController | null>(null)
  const searchGenerationRef = useRef(0)
  const searchResultsBufferRef = useRef<FileItem[]>([])
  const searchFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const flushSearchResultsBuffer = useCallback(() => {
    const gen = searchGenerationRef.current
    if (gen === 0) return
    if (searchFlushTimerRef.current) { clearTimeout(searchFlushTimerRef.current); searchFlushTimerRef.current = null }
    if (searchResultsBufferRef.current.length === 0) return
    if (gen !== searchGenerationRef.current) return
    setSearchResults((prev) => {
      if (searchGenerationRef.current !== gen) return prev
      const combined = [...prev, ...searchResultsBufferRef.current]
      searchResultsBufferRef.current = []
      return combined
    })
  }, [])

  const scheduleSearchFlush = useCallback(() => {
    if (searchFlushTimerRef.current) return
    searchFlushTimerRef.current = setTimeout(() => {
      searchFlushTimerRef.current = null
      flushSearchResultsBuffer()
    }, 100)
  }, [flushSearchResultsBuffer])
  

  const checkStorage = useCallback(async () => {
    const ok = await checkStoragePermission()
    setStorageAccess(ok)
  }, [])

  useEffect(() => { checkStorage() }, [checkStorage])

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state: string) => {
      if (state === 'active') checkStorage()
    })
    return () => sub.remove()
  }, [checkStorage])

  // ms 默认 1500（「再按一次退出」那种短提示）；带路径的成功提示要给时间读完，调用处传 2600
  const showToast = (msg?: string, ms = 1500) => {
    if (msg) setToastMsg(msg)
    Animated.timing(toastAnim, { toValue: 1, duration: 160, useNativeDriver: true }).start()
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => {
      Animated.timing(toastAnim, { toValue: 0, duration: 200, useNativeDriver: true }).start()
    }, ms)
  }

  const handleTopServicePress = (service: ServiceConfig) => {
    if (service.type === 'immich') launchAppWithFallback(service.type, service.name, service.url)
    else setActiveService(service)
  }

  const connect = useCallback(async (server: ServerConfig | null) => {
    setLoading(true); setError(null)
    if (fileBackend === 'fbq' && fbqServer) fbq.setConfig(fbqServer)
    const result = await connectFileManager(server, fileBackend, webdavServer, fbqServer)
    if (result.ok) {
      setToken(result.token ?? '')
      setSelectedServer(server)
      // fbq 需要知道有哪些存储源（顶栏切换用）
      if (fileBackend === 'fbq' && fbqServer) {
        setFbqSource(fbq.activeSource(fbqServer))
        void fbq.listSources(fbqServer).then((names) => setFbqSources(names)).catch(() => setFbqSources([]))
      }
    } else setError(result.error ?? '登录失败')
    setLoading(false)
  }, [fileBackend, webdavServer, fbqServer])

  const loadDir = useCallback(async (path: string) => {
    if (!selectedServer || !token) return
    setLoading(true); setError(null); setIsSearchResults(false)
    const result = await fmListDir(selectedServer, token, path, fileBackend, webdavServer, fbqServer)
    if (result.ok) { setFiles(sortFiles(result.files ?? [], fileSort)); setCurrentPath(path) }
    else setError(result.error ?? '加载失败')
    setLoading(false)
  }, [selectedServer, token, fileSort, fileBackend, webdavServer, fbqServer])

  const doSearch = useCallback(async (query: string, category: SearchCategory) => {
    if (!selectedServer || !token || !query.trim()) return
    const gen = ++searchGenerationRef.current
    searchAbortRef.current?.abort()
    if (searchFlushTimerRef.current) { clearTimeout(searchFlushTimerRef.current); searchFlushTimerRef.current = null }
    searchResultsBufferRef.current = []
    const controller = new AbortController()
    searchAbortRef.current = controller
    setSearchResults([])
    setSearchLoading(true); setSearchError(null)
    try {
      const typeSuffix = category === 'all' ? '' : ` type:${category}`
      const result = await fmSearchStream(
        selectedServer, token, query.trim() + typeSuffix, currentPath, controller.signal,
        (item) => {
          if (searchGenerationRef.current !== gen) return
          searchResultsBufferRef.current.push(item)
          if (searchResultsBufferRef.current.length >= 20) {
            flushSearchResultsBuffer()
          } else {
            scheduleSearchFlush()
          }
        },
        fileBackend, fbqServer
      )
      if (searchGenerationRef.current !== gen) return
      flushSearchResultsBuffer()
      if (!result.ok) {
        if (result.error !== 'Cancelled') setSearchError(result.error ?? '搜索失败')
      }
    } catch (e: any) {
      if (searchGenerationRef.current !== gen) return
      if (e.name !== 'AbortError') setSearchError(e.message ?? '搜索失败')
    } finally {
      if (searchGenerationRef.current !== gen) return
      setSearchLoading(false)
      searchAbortRef.current = null
    }
  }, [selectedServer, token, currentPath, flushSearchResultsBuffer, scheduleSearchFlush, fileBackend, fbqServer])

  const stopSearch = useCallback(() => {
    ++searchGenerationRef.current
    searchAbortRef.current?.abort()
    if (searchFlushTimerRef.current) { clearTimeout(searchFlushTimerRef.current); searchFlushTimerRef.current = null }
    searchResultsBufferRef.current = []
    setSearchLoading(false)
  }, [])

  // fbq 多存储源：切换后清空当前视图并回到根目录重新加载
  const changeFbqSource = useCallback((name: string) => {
    if (!fbqServer || name === fbq.activeSource(fbqServer)) return
    fbq.setActiveSource(name)
    setFbqSource(name)
    stopSearch()
    setIsSearchResults(false)
    loadDir('/')
  }, [fbqServer, loadDir, stopSearch])

  useEffect(() => {
    if (!searchModalOpen) {
      if (searchFlushTimerRef.current) { clearTimeout(searchFlushTimerRef.current); searchFlushTimerRef.current = null }
      searchResultsBufferRef.current = []
      setSearchLoading(false)
    }
  }, [searchModalOpen])

  const autoLoaded = useRef(false)
  const prevBackend = useRef(fileBackend)
  const prevWebdavUrl = useRef(webdavServer?.url)
  const prevFbqUrl = useRef(fbqServer?.url)

  // 让 fbq 客户端模块的配置跟 store 保持一致：缩略图这类地方要在渲染期直接拼 URL
  useEffect(() => { fbq.setConfig(fbqServer ?? null) }, [fbqServer])

  useEffect(() => {
    if (prevBackend.current !== fileBackend || prevWebdavUrl.current !== webdavServer?.url || prevFbqUrl.current !== fbqServer?.url) {
      prevBackend.current = fileBackend
      prevWebdavUrl.current = webdavServer?.url
      prevFbqUrl.current = fbqServer?.url
      setSelectedServer(null)
      setToken(null)
      setFiles([])
      setCurrentPath('/')
      setIsSearchResults(false)
      setFbqSources([])
      autoLoaded.current = false
    }
  }, [fileBackend, webdavServer, fbqServer])

  useEffect(() => {
    if (fileBackend === 'fbq') {
      if (fbqServer && !selectedServer && !token) connect(fbqToServer(fbqServer))
    } else if (fileBackend === 'filebrowser' && fbServers.length === 1 && !selectedServer && !token) connect(fbServers[0])
    else if (fileBackend === 'webdav' && webdavServer && !selectedServer && !token) connect(webDavToServer(webdavServer))
  }, [fileBackend, fbServers, webdavServer, fbqServer, selectedServer, token, connect])
  useEffect(() => {
    if (selectedServer && token && !autoLoaded.current) {
      autoLoaded.current = true
      loadDir('/')
    }
  }, [selectedServer, token, loadDir])

  useEffect(() => {
    setFiles((prev) => sortFiles(prev, fileSort))
  }, [fileSort])

  useEffect(() => {
    const active = downloadTasks.filter((t) => t.progress.status === 'pending' || t.progress.status === 'running')
    if (active.length === 0) return
    const timer = setInterval(async () => {
      for (const task of active) {
        try {
          const updated = await pollTaskProgress(task)
          updateDownload(updated)
        } catch {}
      }
    }, 2000)
    return () => clearInterval(timer)
  }, [downloadTasks, updateDownload])

  const isAtRoot = currentPath === '/' || isSearchResults

  const parentPath = () => {
    if (isAtRoot) return
    const parts = currentPath.split('/').filter(Boolean)
    parts.pop()
    loadDir(parts.length ? `/${parts.join('/')}` : '/')
  }

  useEffect(() => {
    const onBack = () => {
      if (!isFocusedRef.current) return false
      if (activeService) return false
      if (previewFile) { setPreviewFile(null); return true }
      if (shareManageOpen) { setShareManageOpen(false); return true }
      if (shareCreateItem) { setShareCreateItem(null); return true }
      if (detailsItem) { setDetailsItem(null); return true }
      if (actionItem) { setActionItem(null); return true }
      if (editMode) { setEditMode(null); return true }
      if (multiSelect) { cancelSelection(); return true }
      if (!isAtRoot) { parentPath(); return true }
      const now = Date.now()
      if (now - lastBackPressRef.current < 2000) {
        if (toastTimer.current) clearTimeout(toastTimer.current)
        toastAnim.setValue(0)
        return false
      }
      lastBackPressRef.current = now
      showToast()
      return true
    }
    const subscription = BackHandler.addEventListener('hardwareBackPress', onBack)
    return () => subscription.remove()
  }, [activeService, actionItem, editMode, multiSelect, isAtRoot, currentPath, shareManageOpen, shareCreateItem, detailsItem, previewFile])

  const remotePath = (name: string) => currentPath === '/' ? `/${name}` : `${currentPath.replace(/\/$/, '')}/${name}`

  const openEdit = (mode: EditMode, item?: FileItem) => {
    setActionItem(null)
    if (item) setSelectedPaths([item.path])
    if (mode === 'copy' || mode === 'move') {
      setPickerMode(mode)
      const exclude = (item?.isDirectory && item?.path) ? item.path : undefined
      setPickerExclude(exclude)
      setPickerOpen(true)
      return
    }
    setEditMode(mode)
    const initial = mode === 'folder' ? '' : item?.name ?? ''
    setEditText(initial)
    setEditSelection(initial.length > 0 ? { start: initial.length, end: initial.length } : undefined)
  }

  useEffect(() => {
    if (editMode === null) return
    const t = setTimeout(() => {
      editInputRef.current?.setNativeProps({
        selection: { start: editText.length, end: editText.length },
      })
    }, 50)
    return () => clearTimeout(t)
  }, [editMode])

  const closePicker = () => {
    setPickerOpen(false)
    setActionItem(null)
    cancelSelection()
  }

  // 记住的目标目录按「后端 + 服务器 + fbq 存储源」分别存，换后端/换存储源不会串台
  const opsKey = fileBackend === 'fbq'
    ? `fbq:${fbqServer?.id ?? ''}:${fbqSource}`
    : fileBackend === 'webdav'
      ? `webdav:${webdavServer?.id ?? ''}`
      : `fb:${selectedServer?.id ?? ''}`

  // 原生 Alert 只有回调；包成 Promise 才能按「确认 → 撞名预检 → 发送」的顺序写下去。
  // cancelable:false 是必须的：Android 上用返回键/点外面关掉 Alert 不会触发按钮回调，
  // 不 resolve 的话 submitPicker 就卡在那里，actionLoading 一直 true（选择器按钮再也不能点）。
  const confirmThen = (title: string, message: string, confirmText: string) => new Promise<boolean>((resolve) => {
    Alert.alert(
      title,
      message,
      [
        { text: '取消', style: 'cancel', onPress: () => resolve(false) },
        { text: confirmText, onPress: () => resolve(true) },
      ],
      { cancelable: false },
    )
  })

  const submitPicker = async (dstPath: string) => {
    if (!selectedServer || !token || actionLoading) return
    const targets = selectedItems()
    if (!targets.length) { setPickerOpen(false); return }
    setActionLoading(true)
    const failTitle = pickerMode === 'copy' ? '复制失败' : '移动失败'
    const normalizedDst = dstPath.endsWith('/') ? dstPath.slice(0, -1) : dstPath
    const dstOf = (target: FileItem) => {
      const targetName = target.path.split('/').filter(Boolean).pop() ?? ''
      // FileBrowser API 与 WebDAV 的 copy/move 都要求 destination 是**完整路径**（含目标文件名/文件夹名）
      // WebDAV 对目录目标需要尾斜杠，避免 mod_dav 301 降级丢 Authorization
      return target.isDirectory
        ? `${normalizedDst}/${targetName}/`
        : `${normalizedDst}/${targetName}`
    }
    const run = (list: FileItem[], opts?: { overwrite?: boolean; rename?: boolean }) => Promise.all(list.map((target) => (
      pickerMode === 'copy'
        ? fmCopy(selectedServer!, token!, target.path, dstOf(target), fileBackend, webdavServer, fbqServer, opts)
        : fmRename(selectedServer!, token!, target.path, dstOf(target), fileBackend, webdavServer, fbqServer, opts)
    )))
    const finish = async (results: { ok: boolean; error?: string; conflict?: boolean }[]) => {
      const failed = results.find((r) => !r.ok)
      if (failed) {
        // 失败也刷新目录：服务端可能其实已经做完了（双击发了两次 / 网络断开），
        // 不刷新的话「实际移动了、列表还是旧的」
        await loadDir(currentPath)
        if (failed.conflict) { promptConflict(failed.error); return }
        Alert.alert(failTitle, failed.error ?? '未知错误')
        return
      }
      // 成功才记住目标目录（给「选择器从上次目标开始」用）
      setFileLastDst(opsKey, normalizedDst)
      cancelSelection()
      const desc = `${pickerMode === 'copy' ? '已复制' : '已移动'} ${targets.length} 项 → ${normalizedDst}`
      // 跳转=每次询问：这个对话框就是完成提示，不再叠 toast（两个开关会打架）
      if (pickerMode === 'move' && fileOps.afterMoveJump === 'ask') {
        await loadDir(currentPath)
        Alert.alert('已移动', normalizedDst, [
          { text: '留在这里', style: 'cancel' },
          { text: '去看看', onPress: () => void loadDir(normalizedDst) },
        ])
        return
      }
      if (fileOps.showSuccess) showToast(desc, 2600)
      // 只有移动才跳目标目录：复制跳过去就看不到原目录了，复制的反馈留在 toast 里
      await loadDir(pickerMode === 'move' && fileOps.afterMoveJump === 'always' ? normalizedDst : currentPath)
    }
    // 重名冲突照网页端问用户：自动重命名 = 服务端 addVersionSuffix（名字(1)）；
    // 覆盖 = 先删掉旧目标再发（服务端 os.Rename 不认 overwrite，目录同名照样 file exists）
    const promptConflict = (message?: string) => {
      Alert.alert('目标已有同名项', message ?? '', [
        { text: '自动重命名', onPress: () => void applyChoice({ rename: true }) },
        { text: '覆盖', onPress: () => void applyChoice({ overwrite: true }, true) },
        { text: '取消', style: 'cancel' },
      ])
    }
    const applyChoice = async (opts: { overwrite?: boolean; rename?: boolean }, deleteFirst = false) => {
      setPickerOpen(false)
      if (deleteFirst && fileBackend === 'fbq' && fbqServer) {
        for (const target of targets) await fbq.deleteResource(fbqServer, dstOf(target))
      }
      const results = await run(targets, opts)
      setActionLoading(false)
      await finish(results)
    }
    // 二次确认（默认关）：顺手把**完整目标路径**显示出来 —— 用户「移完不知道去哪儿了」
    // 最直接的原因就是界面上没有任何地方写着目标在哪。
    // 取消时选择器保持打开，方便改目标目录。
    if (fileOps.confirmOps) {
      const ok = await confirmThen(
        pickerMode === 'copy' ? '确认复制' : '确认移动',
        `${targets.length} 项 → ${normalizedDst}`,
        pickerMode === 'copy' ? '复制' : '移动',
      )
      if (!ok) { setActionLoading(false); return }
    }
    // 预检重名（网页端 checkConflict 同语义：发送前拿目标目录的现有名单比对）。
    // 必须预检：文件 → 已存在文件时服务端 os.Rename 直接覆盖（200），
    // 不先问的话就是「一声不吭把旧文件盖掉」。
    const listing = await fmListDir(selectedServer, token, normalizedDst, fileBackend, webdavServer, fbqServer)
    const existing = new Set(((listing.ok ? listing.files : undefined) ?? []).map((f) => f.name))
    const clash = targets.filter((target) => existing.has(target.name))
    if (clash.length) {
      if (fileOps.conflictMode === 'ask') {
        setActionLoading(false)
        promptConflict(clash.map((t) => t.name).join('、'))
        return
      }
      // 默认动作设成自动重命名/覆盖时直接执行，并且保持 actionLoading（防再点一次）
      void applyChoice(fileOps.conflictMode === 'rename' ? { rename: true } : { overwrite: true }, fileOps.conflictMode === 'overwrite')
      return
    }
    const results = await run(targets)
    setActionLoading(false)
    setPickerOpen(false)
    await finish(results)
  }

  const toggleSelection = (item: FileItem) => {
    setSelectedPaths((paths) => paths.includes(item.path) ? paths.filter((path) => path !== item.path) : [...paths, item.path])
  }

  const selectedItems = () => files.filter((item) => selectedPaths.includes(item.path))

  const cancelSelection = () => {
    setSelectedPaths([])
    setMultiSelect(false)
  }

  const selectAll = () => {
    setSelectedPaths(files.map((f) => f.path))
  }

  const onListItemTap = (item: FileItem) => {
    if (multiSelect) { toggleSelection(item); return }
    if (item.isDirectory) loadDir(item.path)
    else if (getFileCategory(item.name) !== 'other') setPreviewFile(item)
    else setActionItem(item)
  }

  const onListItemLongPress = (item: FileItem) => {
    if (multiSelect) { toggleSelection(item); return }
    setActionItem(item)
  }

  const onGridItemTap = (item: FileItem) => {
    if (multiSelect) { toggleSelection(item); return }
    if (item.isDirectory) loadDir(item.path)
    else if (getFileCategory(item.name) !== 'other') setPreviewFile(item)
    else setActionItem(item)
  }

  const onGridItemLongPress = (item: FileItem) => {
    if (!selectedPaths.length) {
      setMultiSelect(true)
      setSelectedPaths([item.path])
      setActionItem(item)
      return
    }
    toggleSelection(item)
  }

  const onGridCheckboxTap = (item: FileItem) => {
    if (!multiSelect) setMultiSelect(true)
    toggleSelection(item)
  }

  const closeActionSheet = () => {
    setActionItem(null)
    if (multiSelect && selectedPaths.length <= 1) cancelSelection()
  }

  const submitEdit = async () => {
    if (!selectedServer || !token || !editMode || !editText.trim()) return
    setActionLoading(true)
    let result: { ok: boolean; error?: string; conflict?: boolean }
    if (editMode === 'folder') result = await fmMkdir(selectedServer, token, remotePath(editText.trim()), fileBackend, webdavServer, fbqServer)
    else if (editMode === 'rename') {
      const target = selectedItems()[0]
      if (!target) result = { ok: false, error: '未选择文件' }
      else {
        const parent = target.path.split('/').filter(Boolean).slice(0, -1).join('/')
        const newName = editText.trim()
        // 预检重名：当前目录的名单就在 files 里。文件 → 已存在文件服务端会直接覆盖（200），
        // 不先问的话就是「一声不吭把旧文件盖掉」
        if (files.some((f) => f.name === newName && f.path !== target.path)) {
          result = { ok: false, error: '目标已有同名项', conflict: true }
        } else {
          result = await fmRename(selectedServer, token, target.path, `/${parent ? `${parent}/` : ''}${newName}`, fileBackend, webdavServer, fbqServer)
        }
      }
    } else {
      result = { ok: false, error: '请使用目录选择器' }
    }
    setActionLoading(false)
    if (!result.ok) {
      // 失败也刷新：服务端可能其实已经做完了
      await loadDir(currentPath)
      if (result.conflict && editMode === 'rename') {
        const target = selectedItems()[0]
        const newDst = target
          ? `/${(() => { const parent = target.path.split('/').filter(Boolean).slice(0, -1).join('/'); return parent ? `${parent}/` : '' })()}${editText.trim()}`
          : ''
        // 撞名的两条自动走法：自动重命名 = 服务端 addVersionSuffix；覆盖 = 先删旧目标再发
        // （服务端 os.Rename 不认 overwrite，同名目录照样 file exists）
        const applyRename = (mode: 'rename' | 'overwrite') => void (async () => {
          if (!target) return
          setActionLoading(true)
          if (mode === 'overwrite' && fileBackend === 'fbq' && fbqServer) await fbq.deleteResource(fbqServer, newDst)
          const r = await fmRename(selectedServer, token, target.path, newDst, fileBackend, webdavServer, fbqServer, mode === 'rename' ? { rename: true } : { overwrite: true })
          setActionLoading(false)
          if (!r.ok) { Alert.alert('操作失败', r.error ?? '未知错误'); await loadDir(currentPath); return }
          setEditMode(null); cancelSelection(); await loadDir(currentPath)
        })()
        // 默认动作设成自动重命名/覆盖就不再问（批量整理时不被打断）；默认 ask = 原行为
        if (fileOps.conflictMode !== 'ask') { applyRename(fileOps.conflictMode); return }
        Alert.alert('目标已有同名项', result.error ?? '', [
          { text: '自动重命名', onPress: () => applyRename('rename') },
          { text: '覆盖', onPress: () => applyRename('overwrite') },
          { text: '取消', style: 'cancel' },
        ])
        return
      }
      Alert.alert('操作失败', result.error ?? '未知错误')
      return
    }
    setEditMode(null); cancelSelection(); loadDir(currentPath)
  }

  const upload = async () => {
    if (!selectedServer || !token) return
    const picked = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true })
    const asset = picked.assets?.[0]
    if (!asset) return
    setLoading(true)
    const result = await fmUpload(selectedServer, token, asset.uri, remotePath(asset.name), fileBackend, webdavServer, fbqServer)
    if (!result.ok) Alert.alert('上传失败', result.error ?? 'Upload failed')
    else await loadDir(currentPath)
    setLoading(false)
  }

  const doDownload = async (url: string, fileName: string) => {
    try {
      let task
      if (fileBackend === 'webdav' && webdavServer) {
        task = await enqueueDownloadWithHeader(url, fileName, 'Authorization', webDavAuthHeader(webdavServer))
      } else if (fileBackend === 'fbq') {
        // fbq 用 Authorization: Bearer，DownloadManager 支持任意请求头
        task = await enqueueDownloadWithHeader(url, fileName, 'Authorization', `Bearer ${token}`)
      } else {
        task = await enqueueDownload(url, fileName, token!)
      }
      addDownload(task)
      showToast('已加入下载队列')
    } catch (e: any) {
      showStorageError(e.message ?? '')
    }
  }

  const zipDownload = (paths: string[], name: string) => {
    if (!selectedServer || !token) return
    const url = getArchiveUrl(paths, fileBackend, selectedServer, fbqServer)
    doDownload(url, `${name || 'download'}.zip`)
  }

  const download = (item: FileItem) => {
    if (!selectedServer || !token) return
    if (!storageAccess) { showPermissionDialog(); return }
    closeActionSheet()
    const url = getRawFileUrl(selectedServer, token, item.path, fileBackend, webdavServer, fbqServer)
    doDownload(url, item.name)
  }

  const showPermissionDialog = () => {
    Alert.alert(
      '需要文件访问权限',
      '下载文件需要「所有文件访问权限」。请在系统设置中开启。',
      [
        { text: '取消', style: 'cancel' },
        { text: '去设置', onPress: () => { openAllFilesSettings() } },
      ],
    )
  }

  const showStorageError = (msg: string) => {
    if (msg.includes('Permission') || msg.includes('EACCES') || msg.includes('access')) {
      showPermissionDialog()
    } else {
      Alert.alert('下载失败', msg)
    }
  }

  const bulkDownload = async () => {
    if (!selectedServer || !token) return
    if (!storageAccess) { showPermissionDialog(); return }
    if (fileBackend === 'webdav') {
      // WebDAV 不支持批量/打包，逐个下载
      const selItems = selectedItems().filter((item) => !item.isDirectory)
      if (selItems.length === 0) { Alert.alert('提示', 'WebDAV 暂不支持文件夹打包下载，请逐个下载文件'); return }
      for (const item of selItems) {
        const url = getRawFileUrl(selectedServer, token, item.path, fileBackend, webdavServer, fbqServer)
        await doDownload(url, item.name)
      }
      cancelSelection()
      return
    }
    const selItems = selectedItems()
    const selFiles = selItems.filter((item) => !item.isDirectory)
    const selDirs = selItems.filter((item) => item.isDirectory)
    Alert.alert('下载方式', selFiles.length > 0 ? `文件 ${selFiles.length} 个${selDirs.length > 0 ? `, 文件夹 ${selDirs.length} 个` : ''}` : `文件夹 ${selDirs.length} 个`, [
      { text: '取消', style: 'cancel' },
      { text: '打包下载 (ZIP)', onPress: async () => {
        const paths = selItems.map((item) => item.path)
        const name = commonParent(paths).split('/').filter(Boolean).pop() || 'download'
        zipDownload(paths, name)
        cancelSelection()
      } },
      ...(selFiles.length > 0 ? [{ text: '逐个下载', onPress: async () => {
        for (const item of selFiles) {
          const url = getRawFileUrl(selectedServer, token, item.path, fileBackend, webdavServer, fbqServer)
          await doDownload(url, item.name)
        }
        cancelSelection()
      } }] : []),
    ])
  }

  const confirmRemove = (paths: string[]) => {
    if (!selectedServer || !token) return
    const label = paths.length > 1 ? `选中的 ${paths.length} 项` : (paths[0]?.split('/').pop() ?? '')
    Alert.alert('确认删除', `确定删除 ${label}？`, [
      { text: '取消', style: 'cancel' },
      { text: '删除', style: 'destructive', onPress: async () => {
        setLoading(true)
        const r = await fmRemoveFiles(selectedServer!, token!, paths, fileBackend, webdavServer, fbqServer)
        if (!r.ok) Alert.alert('删除失败', r.error ?? 'Delete failed')
        cancelSelection(); await loadDir(currentPath); setLoading(false)
      } },
    ])
  }

  const loadShares = async () => {
    if (!selectedServer || !token) return
    setShareLoading(true)
    const result = await fmGetShares(selectedServer, token, fileBackend, fbqServer)
    if (result.ok) setShares(result.data ?? [])
    setShareLoading(false)
  }

  const openDetails = async (item: FileItem) => {
    setActionItem(null)
    setDetailsItem(item)
    setDetailsLoading(true)
    setDetailsInfo(null)
    const result = await fmGetResourceInfo(selectedServer!, token!, item.path, fileBackend, webdavServer, item.isDirectory, fbqServer)
    if (result.ok) setDetailsInfo(result.data ?? null)
    setDetailsLoading(false)
  }

  const handleCreateShare = async () => {
    if (!selectedServer || !token || !shareCreateItem) return
    setShareCreating(true)
    const result = await fmCreateShare(selectedServer, token, shareCreateItem.path, shareCreatePassword || undefined, shareCreateExpiry || undefined, fileBackend, fbqServer)
    setShareCreating(false)
    if (!result.ok) { Alert.alert('创建分享失败', result.error); return }
    const link = getShareLink(selectedServer, result.data.hash, fileBackend, fbqServer)
    try { await Clipboard.setStringAsync(link) } catch {}
    setShareCreateItem(null)
    showToast('链接已复制')
  }

  const renderListItem = ({ item }: { item: FileItem }) => {
    const selected = selectedPaths.includes(item.path)
    return (
      <TouchableOpacity activeOpacity={0.7} style={[styles.fileItem, { borderBottomColor: t.border }, selected && { backgroundColor: t.primary + '22' }]} onPress={() => onListItemTap(item)} onLongPress={() => onListItemLongPress(item)}>
        {multiSelect && (
          <View style={[styles.checkboxWrap, { borderColor: selected ? t.primary : t.textMuted }]}>
            {selected && <View style={[styles.checkboxInner, { backgroundColor: t.primary }]} />}
          </View>
        )}
        <Icon name={item.isDirectory ? 'folderContent' : getFileIcon(item.name)} size={26} color={t.primary} />
        <View style={styles.fileInfo}>
          <Text style={[styles.fileName, { color: t.text }]} numberOfLines={1}>{item.name}</Text>
          {!item.isDirectory && <Text style={[styles.fileSize, { color: t.textMuted }]}>{formatFileSize(item.size)}</Text>}
        </View>
        {!multiSelect && (
          <TouchableOpacity hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }} style={styles.moreButton} onPress={() => setActionItem(item)}>
            <View style={[styles.moreDot, { backgroundColor: t.textMuted }]} />
            <View style={[styles.moreDot, { backgroundColor: t.textMuted }]} />
            <View style={[styles.moreDot, { backgroundColor: t.textMuted }]} />
          </TouchableOpacity>
        )}
      </TouchableOpacity>
    )
  }

  const renderGridItem = ({ item }: { item: FileItem }) => {
    const selected = selectedPaths.includes(item.path)
    return (
      <TouchableOpacity activeOpacity={0.7} style={[styles.gridFileItem, { backgroundColor: t.card, borderColor: selected ? t.primary : t.border }]} onPress={() => onGridItemTap(item)} onLongPress={() => onGridItemLongPress(item)}>
        <Icon name={item.isDirectory ? 'folderContent' : getFileIcon(item.name)} size={32} color={t.primary} />
        <Text style={[styles.fileName, { color: t.text }]} numberOfLines={2}>{item.name}</Text>
        <TouchableOpacity hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }} style={styles.gridCheckbox} onPress={() => onGridCheckboxTap(item)}>
          <View style={[styles.checkboxWrap, { borderColor: selected ? t.primary : t.textMuted }]}>
            {selected && <View style={[styles.checkboxInner, { backgroundColor: t.primary }]} />}
          </View>
        </TouchableOpacity>
      </TouchableOpacity>
    )
  }

  // 未配置提示：FileBrowser / WebDAV / fbq 各自独立提示
  if (fileBackend === 'webdav' && !webdavServer) {
    return (
      <View style={[styles.container, topBarCollapsed ? undefined : styles.withServiceBar, { backgroundColor: t.bg }]}>
        {!topBarCollapsed && <ServiceBar onServicePress={handleTopServicePress} />}
        <View style={styles.center}>
          <Icon name="filebrowser" size={56} />
          <Text style={[styles.emptyTitle, { color: t.text }]}>尚未配置 WebDAV</Text>
          <Text style={[styles.emptySub, { color: t.textMuted }]}>到设置 → 服务设置 → 文件管理 切换并配置 WebDAV</Text>
        </View>
      </View>
    )
  }
  if (fileBackend === 'fbq' && !fbqServer) {
    return (
      <View style={[styles.container, topBarCollapsed ? undefined : styles.withServiceBar, { backgroundColor: t.bg }]}>
        {!topBarCollapsed && <ServiceBar onServicePress={handleTopServicePress} />}
        <View style={styles.center}>
          <Icon name="filebrowser" size={56} />
          <Text style={[styles.emptyTitle, { color: t.text }]}>尚未配置 FBQ</Text>
          <Text style={[styles.emptySub, { color: t.textMuted }]}>到设置 → 服务设置 → 文件管理 切换并配置 FileBrowser Quantum</Text>
        </View>
      </View>
    )
  }
  if (fileBackend === 'filebrowser' && fbServers.length === 0) {
    return (
      <View style={[styles.container, topBarCollapsed ? undefined : styles.withServiceBar, { backgroundColor: t.bg }]}>
        {!topBarCollapsed && <ServiceBar onServicePress={handleTopServicePress} />}
        <View style={styles.center}>
          <Icon name="filebrowser" size={56} />
          <Text style={[styles.emptyTitle, { color: t.text }]}>尚未配置 FileBrowser</Text>
          <Text style={[styles.emptySub, { color: t.textMuted }]}>到设置 → 服务设置 → 文件管理 配置 FileBrowser 服务</Text>
        </View>
      </View>
    )
  }

  const hasSelection = selectedPaths.length > 0
  const showBottomBar = multiSelect && hasSelection

  return (
    <View style={[styles.container, topBarCollapsed ? undefined : styles.withServiceBar, { backgroundColor: t.bg }]}>
      {!topBarCollapsed && <ServiceBar onServicePress={handleTopServicePress} />}
      <View style={[styles.header, { backgroundColor: t.headerBg, borderBottomColor: t.border }]}>
        <TouchableOpacity style={styles.headerButton} onPress={parentPath} disabled={isAtRoot}>
          <Icon name="back" size={22} color={isAtRoot ? t.textMuted : t.primary} />
        </TouchableOpacity>
        <TouchableOpacity style={styles.headerButton} onPress={() => selectedServer && loadDir('/')}>
          <Icon name="home" size={22} color={t.primary} />
        </TouchableOpacity>
        {/* 本页选项（写操作的行为开关），紧挨着 home：整理文件时最常改的就是这些 */}
        <TouchableOpacity style={styles.headerButton} onPress={() => setOpsSheetOpen(true)}>
          <Icon name="settings" size={22} color={t.primary} />
        </TouchableOpacity>
        <View style={styles.headerTitle}>
          <Text style={[styles.headerTitleText, { color: t.text }]} numberOfLines={1}>{isSearchResults ? '搜索结果' : (currentPath === '/' ? '文件管理' : '文件')}</Text>
        </View>
        {/* 右侧按钮组：marginLeft:auto 推到右边缘（标题已 absolute 出流，不推就全堆左边） */}
        <View style={styles.headerRight}>
          {supportsFbFeatures && (
            <TouchableOpacity style={styles.headerButton} onPress={() => { loadShares(); setShareManageOpen(true) }}>
              <Icon name="shareManage" size={22} color={t.primary} />
            </TouchableOpacity>
          )}
          {supportsFbFeatures && (
            <TouchableOpacity style={styles.headerButton} onPress={() => { setSearchQuery(''); setSearchError(null); setSearchCategory('all'); setSearchModalOpen(true) }}>
              <Icon name="search" size={22} color={t.primary} />
            </TouchableOpacity>
          )}
          <TouchableOpacity style={styles.headerButton} onPress={() => selectedServer && loadDir(currentPath)}>
            <Icon name="refresh" size={22} color={t.primary} />
          </TouchableOpacity>
        </View>
        {/* 居中收起把手：与标题用同一套居中机制（absolute + left/right 0 + alignItems center），保证和「文件管理」同一条中轴线。
            透明背景 —— 带底色会挡住字的顶部 */}
        <View style={styles.collapseHandleWrap} pointerEvents="box-none">
          <TouchableOpacity
            style={styles.collapseHandle}
            onPress={() => setTopBarCollapsed(!topBarCollapsed)}
            hitSlop={{ top: 8, bottom: 4, left: 16, right: 16 }}
          >
            <Icon name={topBarCollapsed ? 'chevronDown' : 'chevronUp'} size={16} color={t.textMuted} />
          </TouchableOpacity>
        </View>
      </View>
      
      {!isSearchResults && supportsSourceSwitch && (
        <View style={[styles.sourceRow, { borderBottomColor: t.border }]}>
          <Text style={[styles.sourceLabel, { color: t.textMuted }]}>存储源</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.sourceChips}>
            {fbqSources.map((name) => (
              <TouchableOpacity key={name} style={[styles.sourceChip, {
                borderColor: name === fbqSource ? t.primary : t.border,
                backgroundColor: name === fbqSource ? t.primary : 'transparent',
              }]} onPress={() => changeFbqSource(name)}>
                <Text style={[styles.sourceChipText, { color: name === fbqSource ? '#fff' : t.textSecondary }]} numberOfLines={1}>{name}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>
      )}
      {!isSearchResults && (
        <View style={[styles.pathRow, { borderBottomColor: t.border }]}>
          <Text style={[styles.pathLabel, { color: t.textMuted }]} numberOfLines={1}>{currentPath}</Text>
        </View>
      )}
      {!isSearchResults && (
        <View style={[styles.toolbar, { borderBottomColor: t.border }]}>
          {multiSelect ? (
            <>
              <Text style={[styles.selectedCount, { color: t.text }]}>已选 {selectedPaths.length}/{files.length}</Text>
              <View style={styles.toolbarSpacer} />
              <TouchableOpacity style={styles.toolbarButton} onPress={selectAll}>
                <Text style={[styles.toolbarAction, { color: t.primary }]}>全选</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.toolbarButton} onPress={cancelSelection}>
                <Text style={[styles.toolbarAction, { color: t.primary }]}>取消</Text>
              </TouchableOpacity>
            </>
          ) : (
            <>
              <TouchableOpacity style={styles.iconButton} onPress={() => setViewMode(viewMode === 'list' ? 'grid' : 'list')}>
                <Icon name={viewMode === 'list' ? 'viewGrid' : 'viewList'} size={22} color={t.primary} />
              </TouchableOpacity>
              <TouchableOpacity style={styles.iconButton} onPress={() => { setMultiSelect(true) }}>
                <Icon name="multiSelect" size={22} color={t.primary} />
              </TouchableOpacity>
              <TouchableOpacity style={[styles.sortButton, { borderColor: t.border }]} onPress={() => setSortOpen(true)}>
                <Text style={[styles.sortButtonText, { color: t.text }]}>{sortLabel(fileSort.by)}</Text>
                <Icon name="sortArrow" size={14} color={t.textMuted} style={{ marginLeft: 6, transform: [{ rotate: fileSort.dir === 'asc' ? '180deg' : '0deg' }] }} />
              </TouchableOpacity>
              <View style={styles.toolbarSpacer} />
              <TouchableOpacity style={styles.iconButton} onPress={() => openEdit('folder')}>
                <Icon name="folderNew" size={22} color={t.primary} />
              </TouchableOpacity>
              <TouchableOpacity style={styles.iconButton} onPress={() => setDownloadManageOpen(true)}>
                <Icon name="downloadRounded" size={22} color={t.primary} />
              </TouchableOpacity>
              <TouchableOpacity style={styles.iconButton} onPress={upload}>
                <Icon name="upload" size={22} color={t.primary} />
              </TouchableOpacity>
            </>
          )}
        </View>
      )}
      {storageAccess === false && (
        <TouchableOpacity style={[styles.storageBanner, { backgroundColor: t.warning + '22', borderBottomColor: t.warning }]} onPress={showPermissionDialog}>
          <Text style={[styles.storageBannerText, { color: t.warning }]}>需要授权才能下载到 Download/One NAS，点击去设置</Text>
        </TouchableOpacity>
      )}
      {error && !loading && <Text style={[styles.errorText, { color: t.danger }]}>{error}</Text>}
      {loading && (
        <View style={styles.spinnerOverlay}>
          <ActivityIndicator size="large" color={t.primary} />
        </View>
      )}
      <FlatList
        style={styles.list}
        contentContainerStyle={[styles.listContent, showBottomBar && styles.listContentWithBar, { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' }]}
        key={`${viewMode}-${gridCols}-${currentPath}`}
        data={files}
        numColumns={viewMode === 'grid' ? gridCols : 1}
        keyExtractor={(item, index) => `${item.path}-${index}`}
        renderItem={viewMode === 'list' ? renderListItem : renderGridItem}
        columnWrapperStyle={viewMode === 'grid' ? styles.gridRow : undefined}
        ListEmptyComponent={!loading ? (
          <View style={styles.center}>
            <Text style={[styles.emptySub, { color: t.textMuted }]}>空文件夹</Text>
          </View>
        ) : null}
      />

      {showBottomBar && (
        <View style={[styles.bottomBar, { backgroundColor: t.card, borderTopColor: t.border, elevation: 12, paddingBottom: insets.bottom > 0 ? insets.bottom : 8 }]}>
          <Text style={[styles.selectedCount, { color: t.text }]}>已选 {selectedPaths.length}</Text>
          <TouchableOpacity style={styles.bottomAction} onPress={bulkDownload}>
            <Text style={[styles.bottomActionText, { color: t.primary }]}>下载</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.bottomAction} onPress={() => openEdit('copy')}>
            <Text style={[styles.bottomActionText, { color: t.primary }]}>复制</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.bottomAction} onPress={() => openEdit('move')}>
            <Text style={[styles.bottomActionText, { color: t.primary }]}>移动</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.bottomAction} onPress={() => confirmRemove(selectedPaths)}>
            <Text style={[styles.bottomActionText, { color: t.danger }]}>删除</Text>
          </TouchableOpacity>
        </View>
      )}

      <Modal visible={!!actionItem} transparent animationType="slide" onRequestClose={closeActionSheet}>
        <View style={styles.modalOverlay}>
          <TouchableOpacity style={styles.modalBackdrop} onPress={closeActionSheet} activeOpacity={1} />
          <View style={[styles.actionSheet, { backgroundColor: t.card, paddingBottom: insets.bottom + 16, maxHeight: sheetMaxHeight }]}>
            <Text style={[styles.actionTitle, { color: t.text }]} numberOfLines={1}>{actionItem?.name}</Text>
            <ScrollView bounces={false} style={{ flexGrow: 0 }}>
            {actionItem && !actionItem.isDirectory && (
              <TouchableOpacity style={styles.actionButton} onPress={() => download(actionItem)}>
                <Text style={[styles.actionText, { color: t.text }]}>下载</Text>
              </TouchableOpacity>
            )}
            {actionItem && actionItem.isDirectory && supportsFbFeatures && (
              <TouchableOpacity style={styles.actionButton} onPress={() => { if (!storageAccess) { showPermissionDialog(); return }; const item = actionItem; closeActionSheet(); zipDownload([item.path], item.name) }}>
                <Text style={[styles.actionText, { color: t.text }]}>打包下载</Text>
              </TouchableOpacity>
            )}
            {actionItem && supportsFbFeatures && (
              <TouchableOpacity style={styles.actionButton} onPress={() => { const item = actionItem; closeActionSheet(); setShareCreateItem(item); setShareCreatePassword(''); setShareCreateExpiry(0); }}>
                <Text style={[styles.actionText, { color: t.text }]}>分享</Text>
              </TouchableOpacity>
            )}
            {actionItem && (
              <TouchableOpacity style={styles.actionButton} onPress={() => openEdit('rename', actionItem)}>
                <Text style={[styles.actionText, { color: t.text }]}>重命名</Text>
              </TouchableOpacity>
            )}
            {actionItem && (
              <TouchableOpacity style={styles.actionButton} onPress={() => openEdit('copy', actionItem)}>
                <Text style={[styles.actionText, { color: t.text }]}>复制到...</Text>
              </TouchableOpacity>
            )}
            {actionItem && (
              <TouchableOpacity style={styles.actionButton} onPress={() => openEdit('move', actionItem)}>
                <Text style={[styles.actionText, { color: t.text }]}>移动到...</Text>
              </TouchableOpacity>
            )}
            {actionItem && (
              <TouchableOpacity style={styles.actionButton} onPress={() => openDetails(actionItem)}>
                <Text style={[styles.actionText, { color: t.text }]}>详细信息</Text>
              </TouchableOpacity>
            )}
            {actionItem && (
              <TouchableOpacity style={styles.actionButton} onPress={() => { const target = actionItem; closeActionSheet(); confirmRemove([target.path]) }}>
                <Text style={[styles.actionText, { color: t.danger }]}>删除</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={styles.actionButton} onPress={closeActionSheet}>
              <Text style={[styles.actionText, { color: t.primary, fontWeight: '700' }]}>取消</Text>
            </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>
      <Modal visible={!!editMode} transparent animationType="slide" onRequestClose={() => setEditMode(null)}>
        <KeyboardAvoidingView behavior="padding" style={styles.modalOverlay}>
          <TouchableOpacity style={styles.modalBackdrop} onPress={() => setEditMode(null)} activeOpacity={1} />
          <View style={[styles.editSheet, { backgroundColor: t.card, paddingBottom: insets.bottom + 16 }]}>
            <Text style={[styles.actionTitle, { color: t.text }]}>{editMode === 'folder' ? '新建文件夹' : editMode === 'rename' ? '重命名' : ''}</Text>
            <TextInput ref={editInputRef} autoFocus scrollEnabled selection={editSelection} onSelectionChange={(e) => setEditSelection(e.nativeEvent.selection)} style={[styles.editInput, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]} value={editText} onChangeText={setEditText} placeholder={'名称'} placeholderTextColor={t.textMuted} />
            <View style={styles.editActions}><TouchableOpacity onPress={() => setEditMode(null)}><Text style={[styles.actionText, { color: t.textMuted }]}>取消</Text></TouchableOpacity><TouchableOpacity onPress={submitEdit} disabled={actionLoading}><Text style={[styles.actionText, { color: t.primary, fontWeight: '700' }]}>{actionLoading ? '处理中...' : '确定'}</Text></TouchableOpacity></View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
      <FolderPickerModal
        visible={pickerOpen && !!selectedServer && !!token}
        title={pickerMode === 'copy' ? '复制到' : '移动到'}
        initialPath={fileOps.lastDstStart ? (fileOps.lastDst[opsKey] ?? '/') : '/'}
        excludePathPrefix={pickerExclude}
        sort={fileSort}
        listFolders={async (path: string) => {
          if (!selectedServer || !token) return { ok: false, error: '未连接服务器' }
          const r = await fmListDir(selectedServer, token, path, fileBackend, webdavServer, fbqServer)
          if (!r.ok) return { ok: false, error: r.error }
          const folders: FolderEntry[] = (r.files ?? [])
            .filter((f) => f.isDirectory)
            .map((f) => ({ name: f.name, size: f.size, modified: f.modified }))
          return { ok: true, folders }
        }}
        createFolder={async (parentPath: string, name: string) => {
          if (!selectedServer || !token) return { ok: false, error: '未连接服务器' }
          const full = parentPath.endsWith('/') ? `${parentPath}${name}` : `${parentPath}/${name}`
          return await fmMkdir(selectedServer, token, full, fileBackend, webdavServer, fbqServer)
        }}
        onConfirm={submitPicker}
        onClose={closePicker}
        busy={actionLoading}
      />
      {activeService && (
        <ActiveServiceView
          service={activeService}
          onClose={() => setActiveService(null)}
        />
      )}

      <Modal visible={!!shareCreateItem} animationType="slide" onRequestClose={() => setShareCreateItem(null)}>
        <KeyboardAvoidingView behavior="padding" style={[styles.container, { backgroundColor: t.bg, paddingTop: insets.top, paddingBottom: insets.bottom }]}>
          <View style={[styles.modalHeader, { backgroundColor: t.headerBg, borderBottomColor: t.border }]}>
            <Text style={[styles.modalTitle, { color: t.text }]}>创建分享</Text>
            <TouchableOpacity onPress={() => setShareCreateItem(null)}><Text style={[styles.toolbarAction, { color: t.primary }]}>关闭</Text></TouchableOpacity>
          </View>
          <View style={styles.shareCreateBody}>
            <Text style={[styles.sharePath, { color: t.text }]}>{shareCreateItem?.path}</Text>
            <View style={[styles.shareToggle, { backgroundColor: t.card }]}>
              <Text style={[styles.shareToggleLabel, { color: t.text }]}>启用分享</Text>
              <View style={[styles.shareToggleDot, { backgroundColor: t.success }]} />
            </View>
            <TextInput
              style={[styles.shareInput, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
              value={shareCreatePassword}
              onChangeText={setShareCreatePassword}
              placeholder="密码（可选）"
              placeholderTextColor={t.textMuted}
              secureTextEntry
            />
            <Text style={[styles.shareSectionTitle, { color: t.text }]}>有效期</Text>
            <View style={styles.shareExpiryRow}>
              {[
                { label: '不过期', value: 0 },
                { label: '7 天', value: 7 },
                { label: '30 天', value: 30 },
              ].map((opt) => (
                <TouchableOpacity key={opt.value} style={[styles.shareExpiryOption, { borderColor: shareCreateExpiry === opt.value ? t.primary : t.border }]} onPress={() => setShareCreateExpiry(opt.value)}>
                  <Text style={[styles.shareExpiryText, { color: shareCreateExpiry === opt.value ? t.primary : t.text }]}>{opt.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <TouchableOpacity style={[styles.shareCreateBtn, { backgroundColor: t.primary }]} onPress={handleCreateShare} disabled={shareCreating}>
              <Text style={styles.shareCreateBtnText}>{shareCreating ? '创建中...' : '创建并复制链接'}</Text>
            </TouchableOpacity>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal visible={shareManageOpen} animationType="slide" onRequestClose={() => setShareManageOpen(false)}>
        <View style={[styles.container, { backgroundColor: t.bg, paddingTop: insets.top, paddingBottom: insets.bottom }]}>
          <View style={[styles.modalHeader, { backgroundColor: t.headerBg, borderBottomColor: t.border }]}>
            <Text style={[styles.modalTitle, { color: t.text }]}>分享管理</Text>
            <TouchableOpacity onPress={() => setShareManageOpen(false)}><Text style={[styles.toolbarAction, { color: t.primary }]}>关闭</Text></TouchableOpacity>
          </View>
          {shareLoading ? (
            <ActivityIndicator style={{ margin: 12 }} />
          ) : shares.length === 0 ? (
            <View style={styles.center}><Text style={[styles.emptySub, { color: t.textMuted }]}>暂无分享</Text></View>
          ) : (
            <FlatList
              data={shares}
              keyExtractor={(item: ShareInfo) => item.hash}
              renderItem={({ item }) => {
                const link = getShareLink(selectedServer!, item.hash, fileBackend, fbqServer)
                return (
                  <View style={[styles.shareItem, { borderBottomColor: t.border }]}>
                    <Text style={[styles.shareItemPath, { color: t.text }]} numberOfLines={1}>{item.path}</Text>
                    <Text style={[styles.shareItemLink, { color: t.textMuted }]} numberOfLines={1}>{link}</Text>
                    <View style={styles.shareItemMeta}>
                      <Text style={[styles.shareItemDate, { color: t.textMuted }]}>
                        {item.expire > 0 ? `过期: ${new Date(item.expire * 1000).toLocaleDateString()}` : '永久有效'}
                      </Text>
                      {item.hasPassword && <Text style={[styles.shareItemBadge, { color: t.warning }]}>🔒 有密码</Text>}
                    </View>
                    <View style={styles.shareItemActions}>
                      <TouchableOpacity style={[styles.shareItemBtn, { borderColor: t.primary }]} onPress={async () => { try { await Clipboard.setStringAsync(link); showToast('链接已复制') } catch {} }}>
                        <Text style={[styles.shareItemBtnText, { color: t.primary }]}>复制链接</Text>
                      </TouchableOpacity>
                      <TouchableOpacity style={[styles.shareItemBtn, { borderColor: t.danger }]} onPress={async () => {
                        const result = await fmDeleteShare(selectedServer!, token!, item.hash, fileBackend, fbqServer)
                        if (result.ok) loadShares()
                        else Alert.alert('删除失败', result.error)
                      }}>
                        <Text style={[styles.shareItemBtnText, { color: t.danger }]}>删除</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                )
              }}
            />
          )}
        </View>
      </Modal>

      <Modal visible={!!detailsItem} transparent animationType="slide" onRequestClose={() => setDetailsItem(null)}>
        <View style={styles.modalOverlay}>
          <TouchableOpacity style={styles.modalBackdrop} onPress={() => setDetailsItem(null)} activeOpacity={1} />
          <View style={[styles.detailsSheet, { backgroundColor: t.card, paddingBottom: insets.bottom + 16, maxHeight: sheetMaxHeight }]}>
            <View style={styles.detailsSheetHeader}>
              <Text style={[styles.detailsSheetTitle, { color: t.text }]}>详细信息</Text>
              <TouchableOpacity onPress={() => setDetailsItem(null)}>
                <Text style={[styles.detailsSheetClose, { color: t.primary }]}>关闭</Text>
              </TouchableOpacity>
            </View>
            {detailsLoading ? (
              <ActivityIndicator style={{ margin: 20 }} color={t.primary} />
            ) : detailsInfo ? (
              <ScrollView bounces={false} style={{ flexGrow: 0 }}>
              <View style={styles.detailsBody}>
                <View style={[styles.detailsRow, { borderBottomColor: t.border }]}>
                  <Text style={[styles.detailsLabel, { color: t.textMuted }]}>名称</Text>
                  <Text style={[styles.detailsValue, { color: t.text }]} selectable>{detailsInfo.name}</Text>
                </View>
                <View style={[styles.detailsRow, { borderBottomColor: t.border }]}>
                  <Text style={[styles.detailsLabel, { color: t.textMuted }]}>路径</Text>
                  <Text style={[styles.detailsValue, { color: t.text }]} selectable numberOfLines={3}>{detailsInfo.path}</Text>
                </View>
                <View style={[styles.detailsRow, { borderBottomColor: t.border }]}>
                  <Text style={[styles.detailsLabel, { color: t.textMuted }]}>大小</Text>
                  <Text style={[styles.detailsValue, { color: t.text }]}>{detailsInfo.size === 0 ? '-' : formatFileSize(detailsInfo.size)}</Text>
                </View>
                <View style={[styles.detailsRow, { borderBottomColor: t.border }]}>
                  <Text style={[styles.detailsLabel, { color: t.textMuted }]}>修改时间</Text>
                  <Text style={[styles.detailsValue, { color: t.text }]}>{detailsInfo.modified ? formatDateTime(detailsInfo.modified) : '-'}</Text>
                </View>
                {detailsInfo.isDir && detailsInfo.numFiles !== undefined && (
                  <View style={[styles.detailsRow, { borderBottomColor: t.border }]}>
                    <Text style={[styles.detailsLabel, { color: t.textMuted }]}>文件数量</Text>
                    <Text style={[styles.detailsValue, { color: t.text }]}>{detailsInfo.numFiles}</Text>
                  </View>
                )}
                {detailsInfo.isDir && detailsInfo.numDirs !== undefined && (
                  <View style={[styles.detailsRow, { borderBottomColor: t.border }]}>
                    <Text style={[styles.detailsLabel, { color: t.textMuted }]}>文件夹数量</Text>
                    <Text style={[styles.detailsValue, { color: t.text }]}>{detailsInfo.numDirs}</Text>
                  </View>
                )}
                {detailsInfo.resolution && (
                  <View style={[styles.detailsRow, { borderBottomColor: t.border }]}>
                    <Text style={[styles.detailsLabel, { color: t.textMuted }]}>分辨率</Text>
                    <Text style={[styles.detailsValue, { color: t.text }]}>{detailsInfo.resolution.width} × {detailsInfo.resolution.height}</Text>
                  </View>
                )}
                {!detailsInfo.isDir && supportsFbFeatures && (
                  <DetailsChecksums server={selectedServer!} token={token!} path={detailsInfo.path} backend={fileBackend} fbqServer={fbqServer} />
                )}
              </View>
              </ScrollView>
            ) : null}
          </View>
        </View>
      </Modal>

      <Modal visible={sortOpen} transparent animationType="slide" onRequestClose={() => setSortOpen(false)}>
        <View style={styles.modalOverlay}>
          <TouchableOpacity style={styles.modalBackdrop} onPress={() => setSortOpen(false)} activeOpacity={1} />
          <View style={[styles.sortSheet, { backgroundColor: t.card, paddingBottom: insets.bottom + 16, maxHeight: sheetMaxHeight }]}>
            <ScrollView bounces={false} style={{ flexGrow: 0 }}>
            <Text style={[styles.sortSheetTitle, { color: t.text }]}>排序方式</Text>
            {(['name', 'size', 'modified'] as FileSortBy[]).map((by) => (
              <TouchableOpacity key={by} style={[styles.sortOption, { borderBottomColor: t.border }]} onPress={() => setFileSort({ by, dir: fileSort.dir })}>
                <Text style={[styles.sortOptionText, { color: t.text }]}>{SORT_BY_LABEL[by]}</Text>
                {fileSort.by === by ? <Text style={[styles.sortOptionMark, { color: t.primary }]}>●</Text> : <View style={styles.sortOptionMarkSpacer} />}
              </TouchableOpacity>
            ))}
            <Text style={[styles.sortSheetTitle, { color: t.text, marginTop: 12 }]}>顺序</Text>
            {(['asc', 'desc'] as FileSortDir[]).map((dir) => (
              <TouchableOpacity key={dir} style={[styles.sortOption, { borderBottomColor: t.border }]} onPress={() => setFileSort({ by: fileSort.by, dir })}>
                <Text style={[styles.sortOptionText, { color: t.text }]}>{dir === 'asc' ? '升序 ↑' : '降序 ↓'}</Text>
                {fileSort.dir === dir ? <Text style={[styles.sortOptionMark, { color: t.primary }]}>●</Text> : <View style={styles.sortOptionMarkSpacer} />}
              </TouchableOpacity>
            ))}
            <TouchableOpacity style={styles.sortCancel} onPress={() => setSortOpen(false)}>
              <Text style={[styles.actionText, { color: t.primary }]}>关闭</Text>
            </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* 本页选项：写操作（移动/复制/重命名）的行为开关 */}
      <Modal visible={opsSheetOpen} transparent animationType="slide" onRequestClose={() => setOpsSheetOpen(false)}>
        <View style={styles.modalOverlay}>
          <TouchableOpacity style={styles.modalBackdrop} onPress={() => setOpsSheetOpen(false)} activeOpacity={1} />
          <View style={[styles.sortSheet, { backgroundColor: t.card, paddingBottom: insets.bottom + 16, maxHeight: sheetMaxHeight }]}>
            <ScrollView bounces={false} style={{ flexGrow: 0 }}>
              <View style={styles.opsHead}>
                <Text style={[styles.opsTitle, { color: t.text }]}>本页选项</Text>
                <TouchableOpacity
                  style={styles.opsReset}
                  onPress={() => setFileOps({
                    confirmOps: DEFAULT_FILE_OPS_PREFS.confirmOps,
                    afterMoveJump: DEFAULT_FILE_OPS_PREFS.afterMoveJump,
                    showSuccess: DEFAULT_FILE_OPS_PREFS.showSuccess,
                    lastDstStart: DEFAULT_FILE_OPS_PREFS.lastDstStart,
                    conflictMode: DEFAULT_FILE_OPS_PREFS.conflictMode,
                  })}
                >
                  <Text style={[styles.opsResetText, { color: t.textMuted }]}>恢复默认</Text>
                </TouchableOpacity>
              </View>
              <OptionToggleRow
                title="移动和复制前先确认"
                value={fileOps.confirmOps}
                onValueChange={(v) => setFileOps({ confirmOps: v })}
              />
              <OptionChoiceRow
                title="移动后跳到目标目录"
                options={[{ label: '每次询问', value: 'ask' }, { label: '总是', value: 'always' }, { label: '不跳', value: 'never' }]}
                current={fileOps.afterMoveJump}
                onPick={(v) => setFileOps({ afterMoveJump: v as MoveJumpMode })}
              />
              <OptionToggleRow
                title="完成后显示提示"
                value={fileOps.showSuccess}
                onValueChange={(v) => setFileOps({ showSuccess: v })}
              />
              <OptionToggleRow
                title="选择器从上次目标开始"
                value={fileOps.lastDstStart}
                onValueChange={(v) => setFileOps({ lastDstStart: v })}
              />
              <OptionChoiceRow
                title="目标已有同名项时"
                options={[{ label: '询问', value: 'ask' }, { label: '自动重命名', value: 'rename' }, { label: '覆盖', value: 'overwrite' }]}
                current={fileOps.conflictMode}
                onPick={(v) => setFileOps({ conflictMode: v as ConflictMode })}
              />
              <TouchableOpacity style={styles.sortCancel} onPress={() => setOpsSheetOpen(false)}>
                <Text style={[styles.actionText, { color: t.primary }]}>关闭</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>

      <Modal visible={downloadManageOpen} animationType="slide" onRequestClose={() => setDownloadManageOpen(false)}>
        <View style={[styles.container, { backgroundColor: t.bg, paddingTop: insets.top, paddingBottom: insets.bottom }]}>
          <View style={[styles.modalHeader, { backgroundColor: t.headerBg, borderBottomColor: t.border }]}>
            <Text style={[styles.modalTitle, { color: t.text }]}>下载管理</Text>
            {downloadTasks.length > 0 && (
              <TouchableOpacity onPress={() => { downloadTasks.forEach((t) => { try { cancelDownload(t.id) } catch {} }); clearDownloads() }}>
                <Text style={[styles.toolbarAction, { color: t.danger }]}>全部清除</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity onPress={() => setDownloadManageOpen(false)}>
              <Text style={[styles.toolbarAction, { color: t.primary }]}>关闭</Text>
            </TouchableOpacity>
          </View>
          {downloadTasks.length === 0 ? (
            <View style={styles.center}>
              <Text style={[styles.emptySub, { color: t.textMuted }]}>暂无下载任务</Text>
            </View>
          ) : (
            <FlatList
              data={[...downloadTasks].reverse()}
              keyExtractor={(item) => String(item.id)}
              renderItem={({ item }) => {
                const p = item.progress
                const hasTotal = p.totalBytes > 0
                const pct = hasTotal ? Math.round(p.bytesDownloaded / p.totalBytes * 100) : 0
                const showBytes = p.bytesDownloaded > 0 ? formatFileSize(p.bytesDownloaded) : ''
                const statusText = p.status === 'pending' ? '等待中' : p.status === 'running' ? (hasTotal ? `下载中 ${pct}%` : showBytes ? `下载中 ${showBytes}` : '下载中') : p.status === 'paused' ? '已暂停' : p.status === 'successful' ? '已完成' : p.status === 'failed' ? `失败${p.reason ? `: ${p.reason}` : ''}` : ''
                const isActive = p.status === 'pending' || p.status === 'running' || p.status === 'paused'
                return (
                  <View style={[styles.downloadItem, { borderBottomColor: t.border }]}>
                    <View style={styles.downloadItemInfo}>
                      <Text style={[styles.downloadItemName, { color: t.text }]} numberOfLines={1}>{item.fileName}</Text>
                      {hasTotal && (
                        <View style={[styles.progressBar, { backgroundColor: t.border }]}>
                          <View style={[styles.progressFill, { width: `${pct}%`, backgroundColor: p.status === 'failed' ? t.danger : t.primary }]} />
                        </View>
                      )}
                      <Text style={[styles.downloadItemStatus, { color: p.status === 'failed' ? t.danger : p.status === 'successful' ? t.success : t.textMuted }]}>{statusText}</Text>
                    </View>
                    {isActive && (
                      <TouchableOpacity style={styles.downloadItemAction} onPress={() => { cancelDownload(item.id); removeDownloadTask(item.id) }}>
                        <Text style={[styles.downloadItemActionText, { color: t.danger }]}>取消</Text>
                      </TouchableOpacity>
                    )}
                    {!isActive && (
                      <TouchableOpacity style={styles.downloadItemAction} onPress={() => { removeDownload(item.id); removeDownloadTask(item.id) }}>
                        <Text style={[styles.downloadItemActionText, { color: t.textMuted }]}>移除</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                )
              }}
            />
          )}
        </View>
      </Modal>

      <Modal visible={searchModalOpen} animationType="slide" onRequestClose={() => { if (searchLoading) { stopSearch() } else { searchAbortRef.current?.abort(); setSearchResults([]); setSearchModalOpen(false) } }}>
        <KeyboardAvoidingView behavior="padding" style={[styles.container, { backgroundColor: t.bg, paddingTop: insets.top, paddingBottom: insets.bottom }]}>
          <View style={[styles.modalHeader, { backgroundColor: t.headerBg, borderBottomColor: t.border }]}>
            <Text style={[styles.modalTitle, { color: t.text }]}>搜索</Text>
            <TouchableOpacity onPress={() => { searchAbortRef.current?.abort(); setSearchResults([]); setSearchModalOpen(false) }}>
              <Text style={[styles.toolbarAction, { color: t.primary }]}>关闭</Text>
            </TouchableOpacity>
          </View>
          <View style={[styles.searchModalBar, { backgroundColor: t.card, borderBottomColor: t.border }]}>
            <TextInput
              autoFocus
              style={[styles.searchModalInput, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
              value={searchQuery}
              onChangeText={setSearchQuery}
              onSubmitEditing={() => doSearch(searchQuery, searchCategory)}
              placeholder="搜索文件和文件夹"
              placeholderTextColor={t.textMuted}
              returnKeyType="search"
            />
            <TouchableOpacity style={styles.searchCategoryBtn} onPress={() => setSearchCategoryOpen(true)}>
              <Text style={[styles.searchCategoryText, { color: t.text }]}>{SEARCH_CATEGORIES.find((c) => c.value === searchCategory)?.label ?? '所有类型'}</Text>
              <Icon name="sortArrow" size={12} color={t.textMuted} style={{ marginLeft: 2 }} />
            </TouchableOpacity>
            <TouchableOpacity style={styles.searchActionBtn} onPress={() => searchLoading ? stopSearch() : doSearch(searchQuery, searchCategory)}>
              <Text style={[styles.searchActionText2, { color: t.primary }]}>{searchLoading ? '停止' : '搜索'}</Text>
            </TouchableOpacity>
          </View>
          {searchLoading && searchResults.length === 0 ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color={t.primary} />
              <Text style={[styles.emptySub, { color: t.textMuted, marginTop: 8 }]}>搜索中...</Text>
            </View>
          ) : searchError ? (
            <View style={styles.center}>
              <Text style={[styles.errorText, { color: t.danger }]}>{searchError}</Text>
            </View>
          ) : searchResults.length === 0 && !searchLoading ? (
            <View style={styles.center}>
              <Text style={[styles.emptySub, { color: t.textMuted }]}>输入关键词开始搜索</Text>
            </View>
          ) : (
            <>
              {searchLoading && (
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 8 }}>
                  <ActivityIndicator size="small" color={t.primary} />
                  <Text style={[styles.emptySub, { color: t.textMuted, marginLeft: 8 }]}>搜索中...</Text>
                </View>
              )}
              <FlatList
                data={searchResults}
                keyExtractor={(item, index) => `${item.path}-${index}`}
                renderItem={({ item }) => {
                  const parentDir = item.path.split('/').filter(Boolean).slice(0, -1).join('/')
                  return (
                    <TouchableOpacity style={[styles.searchResultItem, { borderBottomColor: t.border }]} onPress={() => { setSearchModalOpen(false); if (item.isDirectory) loadDir(item.path); else loadDir(parentDir ? `/${parentDir}` : '/') }}>
                      <Icon name={item.isDirectory ? 'folderContent' : getFileIcon(item.name)} size={24} color={t.primary} />
                      <View style={styles.searchResultInfo}>
                        <Text style={[styles.searchResultName, { color: t.text }]} numberOfLines={1}>{item.name}</Text>
                        <Text style={[styles.searchResultPath, { color: t.textMuted }]} numberOfLines={1}>{item.path}</Text>
                      </View>
                      {!item.isDirectory && <Text style={[styles.searchResultSize, { color: t.textMuted }]}>{formatFileSize(item.size)}</Text>}
                    </TouchableOpacity>
                  )
                }}
              />
            </>
          )}
        </KeyboardAvoidingView>
      </Modal>

      <FilePreviewModal
        visible={!!previewFile}
        file={previewFile}
        server={selectedServer!}
        token={token!}
        backend={fileBackend}
        webdavServer={webdavServer}
        fbqServer={fbqServer}
        onClose={() => setPreviewFile(null)}
        onRefresh={() => loadDir(currentPath)}
      />

      <Modal visible={searchCategoryOpen} transparent animationType="slide" onRequestClose={() => setSearchCategoryOpen(false)}>
        <View style={styles.modalOverlay}>
          <TouchableOpacity style={styles.modalBackdrop} onPress={() => setSearchCategoryOpen(false)} activeOpacity={1} />
          <View style={[styles.categorySheet, { backgroundColor: t.card, paddingBottom: insets.bottom + 16, maxHeight: sheetMaxHeight }]}>
            <ScrollView bounces={false} style={{ flexGrow: 0 }}>
            <Text style={[styles.categorySheetTitle, { color: t.text }]}>搜索类别</Text>
            {SEARCH_CATEGORIES.map((cat) => (
              <TouchableOpacity key={cat.value} style={[styles.categoryOption, { borderBottomColor: t.border }]} onPress={() => { setSearchCategory(cat.value as SearchCategory); setSearchCategoryOpen(false) }}>
                <Text style={[styles.categoryOptionText, { color: t.text }]}>{cat.label}</Text>
                <Text style={[styles.categoryOptionMark, { color: searchCategory === cat.value ? t.primary : 'transparent' }]}>●</Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity style={styles.sortCancel} onPress={() => setSearchCategoryOpen(false)}>
              <Text style={[styles.actionText, { color: t.primary }]}>关闭</Text>
            </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>

      <Animated.View pointerEvents="none" style={[styles.toast, { bottom: 56 + insets.bottom, opacity: toastAnim, transform: [{ translateY: toastAnim.interpolate({ inputRange: [0, 1], outputRange: [40, 0] }) }] }]}>
        <View style={[styles.toastInner, { backgroundColor: '#000' }]}>
          <Text style={styles.toastText} numberOfLines={2} ellipsizeMode="middle">{toastMsg}</Text>
        </View>
      </Animated.View>
    </View>
  )
}

function commonParent(paths: string[]): string {
  if (paths.length === 0) return '/'
  let common = paths[0].split('/').filter(Boolean)
  for (const p of paths.slice(1)) {
    const parts = p.split('/').filter(Boolean)
    const end = Math.min(common.length, parts.length)
    let i = 0
    while (i < end && common[i] === parts[i]) i++
    common = common.slice(0, i)
    if (common.length === 0) break
  }
  return '/' + common.join('/')
}

function formatFileSize(bytes: number): string {
  if (bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const val = bytes / Math.pow(1024, i)
  return `${val.toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

function formatDateTime(dateStr: string): string {
  try {
    const d = new Date(dateStr)
    if (isNaN(d.getTime())) return dateStr
    return d.toLocaleString()
  } catch { return dateStr }
}

function DetailsChecksums({ server, token, path, backend, fbqServer }: { server: ServerConfig; token: string; path: string; backend: FileBackend; fbqServer?: FBQConfig | null }) {
  const t = useTheme()
  const [hashes, setHashes] = useState<Record<string, string>>({})
  const [loadingAlgo, setLoadingAlgo] = useState<string | null>(null)

  const ALGOS = ['MD5', 'SHA1', 'SHA256', 'SHA512']

  const loadChecksum = async (algo: string) => {
    const key = algo.toLowerCase()
    if (hashes[key]) return
    setLoadingAlgo(key)
    const result = await fmGetChecksum(server, token, path, key as 'md5' | 'sha1' | 'sha256' | 'sha512', backend, fbqServer)
    if (result.ok) {
      setHashes((prev) => ({ ...prev, [key]: result.hash ?? '' }))
    }
    setLoadingAlgo(null)
  }

  return (
    <View style={{ marginTop: 4 }}>
      {ALGOS.map((algo) => {
        const key = algo.toLowerCase()
        const hash = hashes[key]
        const loading = loadingAlgo === key
        return (
          <TouchableOpacity key={algo} style={[styles.detailsRow, { borderBottomColor: t.border }]} onPress={() => loadChecksum(algo)} disabled={loading || !!hash}>
            <Text style={[styles.detailsLabel, { color: t.textMuted }]}>{algo}</Text>
            {loading ? (
              <Text style={[styles.detailsValue, { color: t.textMuted, fontStyle: 'italic' }]}>计算中...</Text>
            ) : hash ? (
              <Text style={[styles.detailsValue, { color: t.primary, fontSize: 11 }]} selectable>{hash}</Text>
            ) : (
              <Text style={[styles.detailsValue, { color: t.primary }]}>显示</Text>
            )}
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

interface ActiveServiceViewProps {
  service: ServiceConfig
  onClose: () => void
}

function ActiveServiceView({ service, onClose }: ActiveServiceViewProps) {
  const t = useTheme()
  // 响应式滑入距离：模块级 Dimensions 快照在旋转/折叠屏展开后会滑不到位
  const { width: winW } = useLayout()
  const widthRef = useRef(winW)
  widthRef.current = winW
  const slideAnim = useRef(new Animated.Value(winW)).current

  useEffect(() => {
    Animated.timing(slideAnim, {
      toValue: 0,
      duration: 220,
      useNativeDriver: true,
    }).start()
  }, [slideAnim])

  const handleClose = () => {
    Animated.timing(slideAnim, {
      toValue: Math.max(1, widthRef.current),
      duration: 180,
      useNativeDriver: true,
    }).start(() => {
      onClose()
    })
  }

  return (
    <View style={[StyleSheet.absoluteFill, styles.activeServiceRoot, { backgroundColor: t.bg }]}>
      <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ translateX: slideAnim }] }]}>
        <View style={[styles.activeServiceHeader, { backgroundColor: t.headerBg, borderBottomColor: t.border }]}>
          <Text style={[styles.modalTitle, { color: t.text }]}>{service.name}</Text>
          <TouchableOpacity onPress={handleClose}>
            <Text style={[styles.toolbarAction, { color: t.primary }]}>关闭</Text>
          </TouchableOpacity>
        </View>
        {service.type === 'jellyfin' || service.type === 'emby' ? (
          <JellyfinScreen service={service} onRequestClose={handleClose} />
        ) : service.type === 'navidrome' ? (
          <NavidromeScreen service={service} onRequestClose={handleClose} />
        ) : isAudiobookshelfService(service) ? (
          <AudiobookshelfScreen service={service} onRequestClose={handleClose} />
        ) : isTalebookService(service) ? (
          <TalebookScreen service={service} onRequestClose={handleClose} />
        ) : service.type === 'komga' ? (
          <KomgaScreen service={service} onRequestClose={handleClose} />
        ) : service.type === 'aria2' ? (
          <Aria2Screen service={service} onRequestClose={handleClose} />
        ) : service.type === 'qbittorrent' ? (
          <QBitTorrentScreen service={service} onRequestClose={handleClose} />
        ) : service.type === 'openlist' ? (
          <OpenListScreen service={service} onRequestClose={handleClose} />
        ) : (
          <ServiceCard service={service} />
        )}
      </Animated.View>
    </View>
  )
}

/** 「本页选项」的两种行控件：布尔项用 Switch（与设置页、服务页开关同款），
 *  三态项用等宽分段（与预览弹窗的「服务端预览 / 用系统应用打开」同款）。
 *  一行一件事、不放解释文字；独立小组件以免在 FileScreen 渲染函数里反复重建。 */
function OptionToggleRow({ title, value, onValueChange }: {
  title: string
  value: boolean
  onValueChange: (v: boolean) => void
}) {
  const t = useTheme()
  return (
    <View style={styles.opsRowToggle}>
      <Text style={[styles.opsLabel, { color: t.text }]}>{title}</Text>
      <Switch value={value} onValueChange={onValueChange} trackColor={{ false: t.border, true: t.primary }} thumbColor="#fff" />
    </View>
  )
}

function OptionChoiceRow({ title, options, current, onPick }: {
  title: string
  options: { label: string; value: string }[]
  current: string
  onPick: (value: string) => void
}) {
  const t = useTheme()
  return (
    <View style={styles.opsRowChoice}>
      <Text style={[styles.opsLabel, { color: t.text }]}>{title}</Text>
      {/* 分段用「浅色轨道 + 选中填主题色」，不用一圈 1px 描边 —— 描边在多行里显得很硬 */}
      <View style={[styles.opsSeg, { backgroundColor: t.inputBg }]}>
        {options.map((o) => {
          const on = o.value === current
          return (
            <TouchableOpacity
              key={o.value}
              onPress={() => onPick(o.value)}
              style={[styles.opsSegItem, on ? { backgroundColor: t.primary } : null]}
            >
              <Text style={[styles.opsSegText, { color: on ? '#fff' : t.textSecondary }]}>{o.label}</Text>
            </TouchableOpacity>
          )
        })}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 }, withServiceBar: { paddingTop: 96 },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 20 },
  emptyIcon: { fontSize: 40, marginBottom: 12 }, emptyTitle: { fontSize: 16, fontWeight: '600' }, emptySub: { fontSize: 13, textAlign: 'center', marginTop: 4 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, paddingVertical: 4, borderBottomWidth: StyleSheet.hairlineWidth }, headerRight: { flexDirection: 'row', marginLeft: 'auto' }, collapseHandleWrap: { position: 'absolute', left: 0, right: 0, top: 0, height: 20, alignItems: 'center', zIndex: 1 }, collapseHandle: { width: 44, height: 20, alignItems: 'center', justifyContent: 'center' }, headerButton: { minWidth: 40, minHeight: 44, justifyContent: 'center', alignItems: 'center', flexShrink: 0 }, headerTitle: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 126 }, headerTitleText: { fontSize: 17, fontWeight: '700' },
  searchBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, gap: 4 }, searchInput: { flex: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, fontSize: 14, borderWidth: 1 }, searchAction: { minWidth: 56, paddingHorizontal: 6, paddingVertical: 8, alignItems: 'center', justifyContent: 'center' }, searchActionText: { fontSize: 14, fontWeight: '600' },
  pathRow: { paddingHorizontal: 14, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth }, pathLabel: { fontSize: 12 },
  // fbq 多存储源切换器
  sourceRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth }, sourceLabel: { fontSize: 12, flexShrink: 0 }, sourceChips: { gap: 6 }, sourceChip: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5, maxWidth: 160 }, sourceChipText: { fontSize: 12 },
  toolbar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 4, gap: 6, borderBottomWidth: StyleSheet.hairlineWidth }, toolbarSpacer: { flex: 1, minWidth: 0 }, toolbarButton: { minWidth: 56, minHeight: 44, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 6, flexShrink: 0 }, toolbarAction: { fontSize: 14, fontWeight: '600' }, iconButton: { minWidth: 40, minHeight: 44, justifyContent: 'center', alignItems: 'center', flexShrink: 0 }, toolbarIcon: { fontSize: 22, fontWeight: '500' },
  sortButton: { flexDirection: 'row', alignItems: 'center', borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, paddingHorizontal: 10, height: 34 }, sortButtonText: { fontSize: 13, fontWeight: '500' },
  spinnerOverlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, justifyContent: 'center', alignItems: 'center', zIndex: 10 }, errorText: { fontSize: 13, textAlign: 'center', padding: 10 },
  list: { flex: 1 }, listContent: { paddingBottom: 48 }, listContentWithBar: { paddingBottom: 110 },
  fileItem: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 12, minHeight: 72, borderBottomWidth: StyleSheet.hairlineWidth, gap: 6 },
  gridRow: { gap: 10, paddingHorizontal: 10, paddingTop: 10 }, gridFileItem: { flex: 1, flexDirection: 'column', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, paddingVertical: 18, minHeight: 132, borderWidth: 1, borderRadius: 14, marginBottom: 4, position: 'relative' },
  fileInfo: { flex: 1 }, fileName: { fontSize: 15 }, fileSize: { fontSize: 12, marginTop: 2 },
  moreButton: { width: 36, height: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-evenly', paddingHorizontal: 4 }, moreDot: { width: 4, height: 4, borderRadius: 2 },
  checkboxWrap: { width: 22, height: 22, borderWidth: 1.5, borderRadius: 4, alignItems: 'center', justifyContent: 'center' }, checkboxInner: { width: 12, height: 12, borderRadius: 2 },
  gridCheckbox: { position: 'absolute', top: 8, right: 8, padding: 4 },
  bottomBar: { position: 'absolute', left: 0, right: 0, bottom: 0, minHeight: 76, zIndex: 20, borderTopWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, gap: 4 }, selectedCount: { flex: 1, fontSize: 14, fontWeight: '700', paddingHorizontal: 6 }, bottomAction: { minWidth: 64, minHeight: 60, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 }, bottomActionText: { fontSize: 14, fontWeight: '700' },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth }, modalTitle: { fontSize: 17, fontWeight: '700' },
  activeServiceRoot: { zIndex: 1000, elevation: 30 },
  activeServiceHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 14, paddingBottom: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  modalOverlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' }, modalBackdrop: { ...StyleSheet.absoluteFill },
  actionSheet: { borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 32, gap: 4 }, editSheet: { borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 32 },
  sortSheet: { borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 24 }, sortSheetTitle: { fontSize: 15, fontWeight: '700', marginBottom: 6 }, sortOption: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth }, sortOptionText: { fontSize: 16, fontWeight: '500' }, sortOptionMark: { fontSize: 18, marginLeft: 12 }, sortOptionMarkSpacer: { width: 18, marginLeft: 12 }, sortCancel: { alignItems: 'center', paddingTop: 14 },
  opsHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 2, marginBottom: 2 }, opsTitle: { fontSize: 17, fontWeight: '700', letterSpacing: 0.4 }, opsReset: { paddingHorizontal: 8, paddingVertical: 8 }, opsResetText: { fontSize: 13, letterSpacing: 0.2 },
  // 行与行之间不画横线（用户觉得突兀），改用固定间距拉开节奏
  opsRowToggle: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 13, paddingBottom: 13 }, opsRowChoice: { paddingTop: 13, paddingBottom: 15 }, opsLabel: { fontSize: 16, lineHeight: 22, letterSpacing: 0.2, flex: 1 },
  opsSeg: { flexDirection: 'row', gap: 4, marginTop: 10, padding: 4, borderRadius: 12 }, opsSegItem: { flex: 1, alignItems: 'center', paddingVertical: 9, borderRadius: 9 }, opsSegText: { fontSize: 14, fontWeight: '600', letterSpacing: 0.3 },
  actionTitle: { fontSize: 17, fontWeight: '700', marginBottom: 8 }, actionButton: { minHeight: 56, justifyContent: 'center', alignItems: 'center', borderRadius: 10, paddingHorizontal: 12 }, actionText: { fontSize: 16, fontWeight: '600' },
  editInput: { borderWidth: 1, borderRadius: 12, padding: 14, fontSize: 16, minHeight: 52 }, editActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 28, paddingTop: 18 },
  toast: { position: 'absolute', left: 0, right: 0, alignItems: 'center' }, toastInner: { paddingHorizontal: 22, paddingVertical: 12, borderRadius: 24, maxWidth: '88%' }, toastText: { color: '#fff', fontSize: 15, fontWeight: '600' },

  shareCreateBody: { padding: 20, gap: 16 },
  sharePath: { fontSize: 15, fontWeight: '600' },
  shareToggle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 14, borderRadius: 12 },
  shareToggleLabel: { fontSize: 15, fontWeight: '600' },
  shareToggleDot: { width: 18, height: 18, borderRadius: 9 },
  shareInput: { borderWidth: 1, borderRadius: 12, padding: 14, fontSize: 16, minHeight: 52 },
  shareSectionTitle: { fontSize: 15, fontWeight: '700', marginTop: 4 },
  shareExpiryRow: { flexDirection: 'row', gap: 10 },
  shareExpiryOption: { flex: 1, alignItems: 'center', paddingVertical: 12, borderRadius: 10, borderWidth: 1 },
  shareExpiryText: { fontSize: 14, fontWeight: '600' },
  shareCreateBtn: { paddingVertical: 14, borderRadius: 12, alignItems: 'center', marginTop: 8 },
  shareCreateBtnText: { color: '#fff', fontSize: 16, fontWeight: '700' },

  detailsSheet: { maxHeight: '80%', borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingTop: 16, paddingBottom: 32 },
  detailsSheetHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 8 },
  detailsSheetTitle: { fontSize: 17, fontWeight: '700' },
  detailsSheetClose: { fontSize: 15, fontWeight: '600' },
  detailsBody: { paddingHorizontal: 16, gap: 12 },
  detailsRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  detailsLabel: { fontSize: 13, fontWeight: '600', minWidth: 70, paddingTop: 2 },
  detailsValue: { flex: 1, fontSize: 14, textAlign: 'right' },
  shareItem: { paddingHorizontal: 14, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth, gap: 4 },
  shareItemPath: { fontSize: 15, fontWeight: '600' },
  shareItemLink: { fontSize: 12 },
  shareItemMeta: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  shareItemDate: { fontSize: 12 },
  shareItemBadge: { fontSize: 12 },
  shareItemActions: { flexDirection: 'row', gap: 8, marginTop: 6 },
  shareItemBtn: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: 6, borderWidth: 1 },
  shareItemBtnText: { fontSize: 12, fontWeight: '600' },

  storageBanner: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 10, paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth },
  storageBannerText: { fontSize: 13, fontWeight: '600' },

  downloadItem: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, gap: 8 },
  downloadItemInfo: { flex: 1, gap: 4 },
  downloadItemName: { fontSize: 14, fontWeight: '600' },
  progressBar: { height: 4, borderRadius: 2, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 2 },
  downloadItemStatus: { fontSize: 12 },
  downloadItemAction: { paddingHorizontal: 10, paddingVertical: 6 },
  downloadItemActionText: { fontSize: 14, fontWeight: '600' },

  searchModalBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, gap: 4 },
  searchModalInput: { flex: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, fontSize: 14, borderWidth: 1 },
  searchCategoryBtn: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 6 },
  searchCategoryText: { fontSize: 12, fontWeight: '600' },
  searchActionBtn: { minWidth: 56, paddingHorizontal: 6, paddingVertical: 8, alignItems: 'center', justifyContent: 'center' },
  searchActionText2: { fontSize: 14, fontWeight: '600' },
  searchResultItem: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 12, minHeight: 64, borderBottomWidth: StyleSheet.hairlineWidth, gap: 8 },
  searchResultInfo: { flex: 1 },
  searchResultName: { fontSize: 15 },
  searchResultPath: { fontSize: 12, marginTop: 1 },
  searchResultSize: { fontSize: 12, minWidth: 60, textAlign: 'right' },

  categorySheet: { borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 24 },
  categorySheetTitle: { fontSize: 15, fontWeight: '700', marginBottom: 6 },
  categoryOption: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth },
  categoryOptionText: { fontSize: 16, fontWeight: '500' },
  categoryOptionMark: { fontSize: 18, marginLeft: 12 },
})
