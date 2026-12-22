import { useState, useRef, useEffect } from 'react'
import { View, Text, TextInput, TouchableOpacity, Alert, Modal, StyleSheet, Switch, Animated, BackHandler, ScrollView, KeyboardAvoidingView, Image, Linking } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useIsFocused } from '@react-navigation/native'
import { NestableScrollContainer, NestableDraggableFlatList, RenderItemParams } from 'react-native-draggable-flatlist'
import { useAppStore } from '@/stores/appStore'
import { ServerConfig, ServiceConfig, ServiceType, WebDavConfig, FBQConfig, FileBackend, NasManagementBackend, PortainerConfig } from '@/types'
import { generateId } from '@/lib/crypto'
import { SERVICE_TYPE_LABELS, SERVICE_TYPE_ICONS } from '@/lib/constants'
import { useTheme } from '@/lib/theme'
import { useLayout } from '@/lib/useLayout'
import ConfigModal from '@/components/ConfigModal'
import FullScreenModal from '@/components/FullScreenModal'
import Icon from '@/components/Icon'
import { SERVICE_VERSIONS } from '@/lib/versionInfo'
import { AppIconVariant, appIconAvailable, getIconVariant, setIconVariant } from '@/lib/appIcon'
import { appUpdateAvailable, updateModule } from '@/lib/appUpdate'
import * as Clipboard from 'expo-clipboard'
import * as Sharing from 'expo-sharing'
import * as DocumentPicker from 'expo-document-picker'
import Constants from 'expo-constants'

const SERVICE_TYPES: ServiceType[] = ['jellyfin', 'emby', 'navidrome', 'audiobookshelf', 'immich', 'aria2', 'qbittorrent', 'openlist', 'talebook', 'komga']

const APP_VERSION = Constants.expoConfig?.version ?? '1.0.0'

const GITHUB_URL = 'https://github.com/yangjian1412/OneNAS'

// 桌面图标选项。预览图由 scripts/gen-app-icons.mjs 从 assets/icons/ 源图生成；
// id 与 AndroidManifest 的 activity-alias / AppIconModule 一一对应
const APP_ICON_OPTIONS: { id: AppIconVariant; name: string; preview: any }[] = [
  { id: 'default', name: '默认图标', preview: require('../../assets/icons/preview-default.png') },
  { id: 'alt2', name: '云朵同步', preview: require('../../assets/icons/preview-alt2.png') },
  { id: 'alt3', name: '无限链路', preview: require('../../assets/icons/preview-alt3.png') },
  { id: 'alt4', name: '渐变机架', preview: require('../../assets/icons/preview-alt4.png') },
]

/** 从 tag（如 v1.0.9(with-x)）或版本号里取 x.y.z 三段数字 */
function versionNumbers(v: string): number[] {
  const m = v.match(/(\d+)\.(\d+)\.(\d+)/)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0]
}

function compareVersions(a: string, b: string): number {
  const pa = versionNumbers(a)
  const pb = versionNumbers(b)
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i]
  }
  return 0
}

interface ServiceRow {
  key: string
  type: ServiceType
  service: ServiceConfig | null
}

function serverByType(servers: ServerConfig[], type: string) {
  return servers.find((server) => server.type === type)
}

function serviceByType(services: ServiceConfig[], type: ServiceType) {
  return services.find((service) => service.type === type)
}

async function saveExportFile(text: string) {
  try {
    const file = new File(Paths.cache, `one-nas-config-${Date.now()}.json`)
    file.write(text)
    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(file.uri, { mimeType: 'application/json', dialogTitle: '导出配置' })
    } else {
      Alert.alert('提示', '当前设备不支持分享，可复制后手动保存')
    }
  } catch (error: any) {
    Alert.alert('保存失败', error?.message ?? '导出文件失败')
  }
}

export default function SettingsScreen() {
  const servers = useAppStore((s) => s.servers)
  const services = useAppStore((s) => s.services)
  const themeMode = useAppStore((s) => s.theme)
  const hideNasManagement = useAppStore((s) => s.hideNasManagement)
  const hideTabLabels = useAppStore((s) => s.hideTabLabels)
  const setHideTabLabels = useAppStore((s) => s.setHideTabLabels)
  const addServer = useAppStore((s) => s.addServer)
  const updateServer = useAppStore((s) => s.updateServer)
  const deleteServer = useAppStore((s) => s.deleteServer)
  const addService = useAppStore((s) => s.addService)
  const updateService = useAppStore((s) => s.updateService)
  const deleteService = useAppStore((s) => s.deleteService)
  const setServices = useAppStore((s) => s.setServices)
  const typeOrder = useAppStore((s) => s.typeOrder)
  const setTypeOrder = useAppStore((s) => s.setTypeOrder)
  const setTheme = useAppStore((s) => s.setTheme)
  const setHideNasManagement = useAppStore((s) => s.setHideNasManagement)
  const importConfig = useAppStore((s) => s.importConfig)
  const exportConfig = useAppStore((s) => s.exportConfig)
  const t = useTheme()

  const [modalVisible, setModalVisible] = useState(false)
  const [modalType, setModalType] = useState<ServiceType>('immich')
  const [modalServer, setModalServer] = useState<ServerConfig | null>(null)
  const [modalService, setModalService] = useState<ServiceConfig | null>(null)
  const [webdavModalVisible, setWebDavModalVisible] = useState(false)
  const [fbqModalVisible, setFBQModalVisible] = useState(false)
  const [portainerModalVisible, setPortainerModalVisible] = useState(false)
  const [tagPickerSlot, setTagPickerSlot] = useState<'tab2' | 'tab3' | null>(null)
  const [exportKeyOpen, setExportKeyOpen] = useState(false)
  const [exportKey, setExportKey] = useState('0')
  const [importKey, setImportKey] = useState('0')
  const [importOpen, setImportOpen] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)
  const [expandedSvc, setExpandedSvc] = useState<string | null>(null)
  const [iconVariant, setIconVariantState] = useState<AppIconVariant>('default')
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [update, setUpdate] = useState<{ phase: 'idle' | 'downloading' | 'installing'; pct: number; got: number; total: number }>({ phase: 'idle', pct: 0, got: 0, total: 0 })
  const updateTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const updateIdRef = useRef<number | null>(null)
  const insets = useSafeAreaInsets()
  const { sheetMaxHeight, contentMaxWidth } = useLayout()
  const lastBackPressRef = useRef(0)
  const toastAnim = useRef(new Animated.Value(0)).current
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isFocused = useIsFocused()
  const isFocusedRef = useRef(isFocused)
  isFocusedRef.current = isFocused

  const showToast = () => {
    Animated.timing(toastAnim, { toValue: 1, duration: 160, useNativeDriver: true }).start()
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => {
      Animated.timing(toastAnim, { toValue: 0, duration: 200, useNativeDriver: true }).start()
    }, 1500)
  }

  const handleExportClipboard = async () => {
    try {
      const text = await exportConfig(exportKey)
      await Clipboard.setStringAsync(text)
      setExportKeyOpen(false)
      Alert.alert('已复制', '配置已复制到剪贴板')
    } catch (error: any) {
      console.error('[exportClipboard]', error)
      Alert.alert('复制失败', error?.message ?? '未知错误')
    }
  }

  const handleExportFile = async () => {
    try {
      const text = await exportConfig(exportKey)
      setExportKeyOpen(false)
      await saveExportFile(text)
    } catch (error: any) {
      console.error('[exportFile]', error)
      Alert.alert('保存失败', error?.message ?? '导出文件失败')
    }
  }

  const handleImportClipboard = async () => {
    try {
      const text = await Clipboard.getStringAsync()
      if (!text) { Alert.alert('提示', '剪贴板为空'); return }
      const res = await importConfig(text, importKey)
      if (res.ok) { setImportOpen(false); Alert.alert('完成', '配置已导入') }
      else Alert.alert('错误', res.error ?? '导入失败')
    } catch (error: any) {
      Alert.alert('错误', error?.message ?? '导入失败')
    }
  }

  const handleImportFile = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({ type: 'application/json', copyToCacheDirectory: true })
      if (result.canceled || !result.assets || result.assets.length === 0) return
      const file = new File(result.assets[0].uri)
      const text = file.textSync()
      const res = await importConfig(text, importKey)
      if (res.ok) { setImportOpen(false); Alert.alert('完成', '配置已导入') }
      else Alert.alert('错误', res.error ?? '导入失败')
    } catch (error: any) {
      Alert.alert('错误', error?.message ?? '读取文件失败')
    }
  }

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!isFocusedRef.current) return false
      const now = Date.now()
      if (now - lastBackPressRef.current < 2000) {
        if (toastTimer.current) clearTimeout(toastTimer.current)
        toastAnim.setValue(0)
        return false
      }
      lastBackPressRef.current = now
      showToast()
      return true
    })
    return () => sub.remove()
  }, [])

  // 图标真值在 PackageManager（哪个 launcher alias 被启用），每次进设置页重新读一次
  useEffect(() => {
    if (!appIconAvailable()) return
    void getIconVariant().then(setIconVariantState)
  }, [])

  const handlePickIcon = async (id: AppIconVariant) => {
    if (id === iconVariant) return
    try {
      await setIconVariant(id)
      setIconVariantState(id)
    } catch (error: any) {
      Alert.alert('切换图标失败', error?.message ?? '未知错误')
    }
  }

  const clearUpdateTimer = () => {
    if (updateTimerRef.current) {
      clearInterval(updateTimerRef.current)
      updateTimerRef.current = null
    }
  }

  // 卸载时只清轮询定时器：下载本身在原生线程里，关掉设置页也应继续，完成后照常拉起安装器
  useEffect(() => () => { if (updateTimerRef.current) clearInterval(updateTimerRef.current) }, [])

  const startUpdateDownload = async (url: string, tagName: string) => {
    const m = updateModule()
    if (!m) { Alert.alert('无法下载', '这台设备不支持 App 内下载'); return }
    try {
      m.cleanupOldApks()
      const id = await m.downloadUpdateApk(url, `OneNAS-${tagName}.apk`)
      updateIdRef.current = id
      setUpdate({ phase: 'downloading', pct: 0, got: 0, total: 0 })
      clearUpdateTimer()
      updateTimerRef.current = setInterval(() => {
        void (async () => {
          try {
            const st = await m.queryUpdate(id)
            if (st.status === 'successful') {
              clearUpdateTimer()
              setUpdate((s) => ({ ...s, phase: 'installing', pct: 100 }))
              try {
                await m.installUpdate(id)
              } catch (error: any) {
                Alert.alert('打开安装器失败', error?.message ?? '未知错误')
              }
              setUpdate({ phase: 'idle', pct: 0, got: 0, total: 0 })
            } else if (st.status === 'failed' || st.status === 'unknown') {
              clearUpdateTimer()
              setUpdate({ phase: 'idle', pct: 0, got: 0, total: 0 })
              Alert.alert('下载失败', st.reason || '网络错误，请稍后重试')
            } else {
              const total = st.totalBytes > 0 ? st.totalBytes : 0
              setUpdate({
                phase: 'downloading',
                pct: total > 0 ? Math.min(99, Math.round((st.bytesDownloaded / total) * 100)) : 0,
                got: st.bytesDownloaded,
                total,
              })
            }
          } catch { /* 单次查询失败等下一轮 */ }
        })()
      }, 1000)
    } catch (error: any) {
      setUpdate({ phase: 'idle', pct: 0, got: 0, total: 0 })
      Alert.alert('下载失败', error?.message ?? '未知错误')
    }
  }

  const cancelUpdateDownload = () => {
    const m = updateModule()
    if (m && updateIdRef.current != null) m.cancelUpdate(updateIdRef.current)
    updateIdRef.current = null
    clearUpdateTimer()
    setUpdate({ phase: 'idle', pct: 0, got: 0, total: 0 })
  }

  const handleCheckUpdate = async () => {
    if (checkingUpdate) return
    setCheckingUpdate(true)
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 8000)
      let res: Response
      try {
        res = await fetch('https://api.github.com/repos/yangjian1412/OneNAS/releases/latest', {
          signal: controller.signal,
          headers: { Accept: 'application/vnd.github+json' },
        })
      } finally {
        clearTimeout(timer)
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      const tagName: string = data.tag_name || ''
      if (compareVersions(tagName, APP_VERSION) > 0) {
        const assets: any[] = Array.isArray(data.assets) ? data.assets : []
        const apk = assets.find((a) => typeof a?.name === 'string' && a.name.toLowerCase().endsWith('.apk'))
        Alert.alert(`发现新版本 ${data.name || tagName}`, `当前 v${APP_VERSION}，最新版本 ${tagName}`, [
          { text: '稍后' },
          {
            text: '立即下载',
            onPress: () => {
              if (apk?.browser_download_url) void startUpdateDownload(apk.browser_download_url, tagName)
              else Alert.alert('没有可下载的 APK', '这个 release 没有附带 apk 文件，请到 GitHub 页面手动下载')
            },
          },
        ])
      } else {
        Alert.alert('已是最新版本', `当前 v${APP_VERSION} 就是最新版本`)
      }
    } catch {
      Alert.alert('检查更新失败', '连不上 GitHub（api.github.com），请检查网络后重试')
    } finally {
      setCheckingUpdate(false)
    }
  }

  const rows: ServiceRow[] = SERVICE_TYPES
    .map((type) => ({
      key: type,
      type,
      service: serviceByType(services, type) ?? null,
    }))
    .sort((a, b) => (typeOrder[a.type] ?? SERVICE_TYPES.indexOf(a.type)) - (typeOrder[b.type] ?? SERVICE_TYPES.indexOf(b.type)))

  const fileServer = serverByType(servers, 'filebrowser')
  const unraidServer = serverByType(servers, 'unraid')
  const fileBackend = useAppStore((s) => s.fileBackend)
  const setFileBackend = useAppStore((s) => s.setFileBackend)
  const webdavServer = useAppStore((s) => s.webdavServer)
  const setWebDavServer = useAppStore((s) => s.setWebDavServer)
  const nasManagementBackend = useAppStore((s) => s.nasManagementBackend)
  const setNasManagementBackend = useAppStore((s) => s.setNasManagementBackend)
  const portainerServer = useAppStore((s) => s.portainerServer)
  const setPortainerServer = useAppStore((s) => s.setPortainerServer)
  const fbqServer = useAppStore((s) => s.fbqServer)
  const setFBQServer = useAppStore((s) => s.setFBQServer)

  // 文件管理三后端各自独立配置：FileBrowser 走 servers[]（type filebrowser），
  // WebDAV / fbq 走 appStore 的独立配置，互不共享字段
  const fileBackendConfigured =
    fileBackend === 'webdav' ? !!webdavServer : fileBackend === 'fbq' ? !!fbqServer : !!fileServer
  const fileBackendHint =
    fileBackend === 'webdav'
      ? (webdavServer ? '已配置' : '请配置 WebDAV 服务')
      : fileBackend === 'fbq'
        ? (fbqServer ? '已配置' : '请配置 FileBrowser Quantum 服务')
        : (fileServer ? '已配置' : '请配置 FileBrowser 服务')
  const openFileManagerConfig = () => {
    if (fileBackend === 'webdav') setWebDavModalVisible(true)
    else if (fileBackend === 'fbq') setFBQModalVisible(true)
    else openServerModal('filebrowser')
  }

  const openServerModal = (type: 'filebrowser' | 'unraid') => {
    setModalType(type)
    setModalServer(serverByType(servers, type) ?? null)
    setModalService(null)
    setModalVisible(true)
  }

  const openServiceModal = (row: ServiceRow) => {
    setModalType(row.type)
    setModalServer(null)
    setModalService(row.service)
    setModalVisible(true)
  }

  const handleSaveServer = (server: ServerConfig) => {
    const existing = serverByType(servers, server.type)
    if (existing) updateServer(existing.id, server)
    else addServer({ ...server, id: generateId() })
    setModalVisible(false)
  }

  const handleSaveService = (service: ServiceConfig, keepOpen: boolean = false) => {
    const existing = service.id
      ? services.find((item) => item.id === service.id)
      : serviceByType(services, service.type)
    if (existing) updateService(existing.id, service)
    else addService({ ...service, id: generateId(), sortOrder: services.length })
    if (!keepOpen) setModalVisible(false)
  }

  const handleDelete = () => {
    if (modalType === 'filebrowser' || modalType === 'unraid') {
      const server = serverByType(servers, modalType)
      if (server) deleteServer(server.id)
    } else if (modalService?.id) {
      deleteService(modalService.id)
    } else {
      const service = serviceByType(services, modalType)
      if (service) deleteService(service.id)
    }
    setModalVisible(false)
  }

  const ensureService = (row: ServiceRow) => {
    if (row.service) return row.service
    return ensureServiceByType(row.type)
  }

  const ensureServiceByType = (type: ServiceType): ServiceConfig => {
    const existing = serviceByType(services, type)
    if (existing) return existing
    const service: ServiceConfig = {
      id: generateId(), name: SERVICE_TYPE_LABELS[type], type,
      url: '', category: 'tools', showInTopBar: false, tabAssignment: 'none',
      sortOrder: services.length, enabled: true, authType: 'none',
    }
    addService(service)
    return service
  }

  const assignTagByType = (type: ServiceType, slot: 'tab2' | 'tab3') => {
    const service = ensureServiceByType(type)
    assignTag(service.id, slot)
  }

  const toggleTopBar = (row: ServiceRow) => {
    const service = ensureService(row)
    updateService(service.id, { showInTopBar: !service.showInTopBar })
  }

  const handleDragEnd = ({ data }: { data: ServiceRow[] }) => {
    const newTypeOrder: Record<string, number> = {}
    data.forEach((row, index) => { newTypeOrder[row.type] = index })
    setTypeOrder(newTypeOrder)
    setServices(services.map((service) => ({
      ...service,
      sortOrder: newTypeOrder[service.type] ?? service.sortOrder,
    })))
  }

  const assignTag = (serviceId: string, slot: 'tab2' | 'tab3') => {
    services.forEach((service) => {
      if (service.tabAssignment === slot && service.id !== serviceId) {
        updateService(service.id, { tabAssignment: 'none' })
      }
    })
    updateService(serviceId, { tabAssignment: slot })
  }

  const clearTag = (slot: 'tab2' | 'tab3') => {
    const service = services.find((item) => item.tabAssignment === slot)
    if (service) updateService(service.id, { tabAssignment: 'none' })
  }

  const tagService = (slot: 'tab2' | 'tab3') => services.find((service) => service.tabAssignment === slot)

  const renderService = ({ item, drag, isActive }: RenderItemParams<ServiceRow>) => {
    const label = item.service?.name || SERVICE_TYPE_LABELS[item.type]
    const shown = item.service?.showInTopBar ?? false
    const isImmich = item.type === 'immich'
    return (
      <TouchableOpacity
        activeOpacity={0.85}
        onLongPress={drag}
        style={[styles.serviceRow, { backgroundColor: t.card, borderColor: isActive ? t.primary : t.border }]}
      >
        <Icon name={SERVICE_TYPE_ICONS[item.type] ?? 'folderEmpty'} size={28} style={styles.serviceIcon} />
        <View style={styles.serviceInfo}>
          <Text style={[styles.serviceName, { color: t.text }]} numberOfLines={1}>{label}</Text>
          <Text style={[styles.serviceHint, { color: t.textMuted }]}>{shown ? '顶部栏已显示' : '顶部栏已隐藏'}</Text>
        </View>
        {isImmich ? (
          <View style={styles.configButtonPlaceholder} />
        ) : (
          <TouchableOpacity style={[styles.configButton, { borderColor: t.border }]} onPress={() => openServiceModal(item)}>
            <Text style={[styles.configText, { color: t.primary }]}>配置</Text>
          </TouchableOpacity>
        )}
        <Switch value={shown} onValueChange={() => toggleTopBar(item)} trackColor={{ false: t.border, true: t.primary }} thumbColor="#fff" />
      </TouchableOpacity>
    )
  }

  const header = (
    <View>
      <Text style={[styles.sectionLabel, { color: t.text }]}>服务设置</Text>
      <View style={styles.sectionGroup}>
        <View style={[styles.serverCard, { backgroundColor: t.card, borderColor: t.border }]}>
          <Icon name="filebrowser" size={32} style={styles.serviceIcon} />
          <View style={styles.serviceInfo}>
            <Text style={[styles.serviceName, { color: t.text }]}>文件管理</Text>
            <View style={styles.fileBackendRow}>
              {(['filebrowser', 'webdav', 'fbq'] as const).map((b) => (
                <TouchableOpacity key={b} style={[styles.backendBtn, styles.backendBtnNarrow, { borderColor: t.border },
                  fileBackend === b && { backgroundColor: t.primary, borderColor: t.primary }]}
                  onPress={() => setFileBackend(b)}>
                  <Text style={[styles.backendBtnText, styles.backendBtnTextNarrow, { color: fileBackend === b ? '#fff' : t.textSecondary }]}>
                    {FILE_BACKEND_LABELS[b]}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={[styles.serviceHint, { color: fileBackendConfigured ? t.success : t.textMuted }]} numberOfLines={1}>
              {fileBackendHint}
            </Text>
          </View>
          <TouchableOpacity style={[styles.configButton, { borderColor: t.border }]} onPress={openFileManagerConfig}>
            <Text style={[styles.configText, { color: t.primary }]}>配置</Text>
          </TouchableOpacity>
        </View>
        <View style={[styles.serverCard, { backgroundColor: t.card, borderColor: t.border }]}>
          <Icon name={nasManagementBackend === 'portainer' ? 'docker' : 'unraid'} size={32} style={styles.serviceIcon} />
          <View style={styles.serviceInfo}>
            <Text style={[styles.serviceName, { color: t.text }]}>NAS 管理</Text>
            <View style={styles.fileBackendRow}>
              {(['unraid', 'portainer'] as const).map((b) => (
                <TouchableOpacity key={b} style={[styles.backendBtn, { borderColor: t.border },
                  nasManagementBackend === b && { backgroundColor: t.primary, borderColor: t.primary }]}
                  onPress={() => setNasManagementBackend(b)}>
                  <Text style={[styles.backendBtnText, { color: nasManagementBackend === b ? '#fff' : t.textSecondary }]}>
                    {b === 'unraid' ? 'Unraid' : 'Docker (Portainer)'}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={[styles.serviceHint, { color: (nasManagementBackend === 'portainer' ? portainerServer : unraidServer) ? t.success : t.textMuted }]} numberOfLines={1}>
              {nasManagementBackend === 'portainer'
                ? (portainerServer ? '已配置' : '请配置 Portainer API Token')
                : (unraidServer ? '已配置' : '请配置 Unraid API Key')}
            </Text>
          </View>
          <TouchableOpacity style={[styles.configButton, { borderColor: t.border }]} onPress={() => nasManagementBackend === 'portainer' ? setPortainerModalVisible(true) : openServerModal('unraid')}>
            <Text style={[styles.configText, { color: t.primary }]}>配置</Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.sortHeaderRow}>
        <Text style={[styles.hint, { color: t.textMuted }]}>长按可拖拽更改排序</Text>
      </View>
      <View style={styles.sectionGroup}>
        <NestableDraggableFlatList
          data={rows}
          keyExtractor={(item) => item.key}
          renderItem={renderService}
          onDragEnd={handleDragEnd}
          ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
        />
      </View>

      <Text style={[styles.sectionLabel, { color: t.text }]}>标签设置</Text>
      <View style={[styles.card, { backgroundColor: t.card }]}>
        {(['tab2', 'tab3'] as const).map((slot, index) => {
          const current = tagService(slot)
          return (
            <View key={slot} style={[styles.tagRow, index === 1 && { borderTopWidth: 0 }]}>
              <Text style={[styles.tagLabel, { color: t.text }]}>标签{index + 2}</Text>
              <TouchableOpacity style={[styles.tagSelect, { borderColor: t.border }]} onPress={() => setTagPickerSlot(slot)}>
                {current ? <Icon name={SERVICE_TYPE_ICONS[current.type] ?? 'folderEmpty'} size={20} style={{ marginRight: 8 }} /> : null}
                <Text style={[styles.tagSelectText, { color: current ? t.text : t.textMuted }]} numberOfLines={1}>{current?.name || (current ? SERVICE_TYPE_LABELS[current.type] : '添加标签')}</Text>
                <Text style={[styles.chevron, { color: t.textMuted }]}>⌄</Text>
              </TouchableOpacity>
            </View>
          )
        })}
        <View style={[styles.toggleRow, { borderTopColor: t.border }]}>
          <View style={styles.serviceInfo}>
            <Text style={[styles.serviceName, { color: t.text }]}>隐藏文字</Text>
            <Text style={[styles.serviceHint, { color: t.textMuted }]}>只显示标签图标，不显示文字</Text>
          </View>
          <Switch value={hideTabLabels} onValueChange={setHideTabLabels} trackColor={{ false: t.border, true: t.primary }} thumbColor="#fff" />
        </View>
        <View style={[styles.toggleRow, { borderTopColor: t.border }]}>
          <View style={styles.serviceInfo}>
            <Text style={[styles.serviceName, { color: t.text }]}>NAS 系统管理</Text>
            <Text style={[styles.serviceHint, { color: t.textMuted }]}>Docker、系统信息与容器操作</Text>
          </View>
          <Switch value={!hideNasManagement} onValueChange={(visible) => setHideNasManagement(!visible)} trackColor={{ false: t.border, true: t.primary }} thumbColor="#fff" />
        </View>
      </View>

      <Text style={[styles.sectionLabel, { color: t.text }]}>主题</Text>
      <View style={[styles.card, { backgroundColor: t.card }]}>
        <View style={styles.themeRow}>
          {(['light', 'dark', 'system'] as const).map((mode) => (
            <TouchableOpacity key={mode} style={[styles.themeButton, { borderColor: t.border, backgroundColor: themeMode === mode ? t.primary : 'transparent' }]} onPress={() => setTheme(mode)}>
              <Text style={[styles.themeButtonText, { color: themeMode === mode ? '#fff' : t.text }]}>{mode === 'light' ? '浅色' : mode === 'dark' ? '深色' : '跟随系统'}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      {appIconAvailable() && (
        <>
          <Text style={[styles.sectionLabel, { color: t.text }]}>应用图标</Text>
          <View style={[styles.card, { backgroundColor: t.card }]}>
            <View style={styles.iconGrid}>
              {APP_ICON_OPTIONS.map((opt) => {
                const selected = iconVariant === opt.id
                return (
                  <TouchableOpacity key={opt.id} style={styles.iconItem} onPress={() => void handlePickIcon(opt.id)} activeOpacity={0.8}>
                    <View style={[styles.iconFrame, { borderColor: selected ? t.primary : t.border, backgroundColor: t.inputBg }]}>
                      <Image source={opt.preview} style={styles.iconImage} />
                      {selected && (
                        <View style={[styles.iconCheck, { backgroundColor: t.primary }]}>
                          <Text style={styles.iconCheckText}>✓</Text>
                        </View>
                      )}
                    </View>
                    <Text style={[styles.iconLabel, { color: selected ? t.primary : t.textMuted }]}>{opt.name}</Text>
                  </TouchableOpacity>
                )
              })}
            </View>
          </View>
        </>
      )}

      <Text style={[styles.sectionLabel, { color: t.text }]}>导入/导出</Text>
      <View style={[styles.card, { backgroundColor: t.card }]}>
        <View style={styles.importExportRow}>
          <TouchableOpacity style={[styles.ioButton, { backgroundColor: t.primary }]} onPress={() => setExportKeyOpen(true)}>
            <Text style={styles.ioButtonText}>导出</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.ioButton, { backgroundColor: t.primary }]} onPress={() => { setImportKey('0'); setImportOpen(true) }}>
            <Text style={styles.ioButtonText}>导入</Text>
          </TouchableOpacity>
        </View>
      </View>

      <Text style={[styles.sectionLabel, { color: t.text }]}>关于</Text>
      <View style={[styles.card, { backgroundColor: t.card }]}>
        <View style={{ paddingVertical: 14, paddingHorizontal: 14 }}>
          <Text style={{ color: t.text, fontSize: 14, fontWeight: '700' }}>One NAS</Text>
          <TouchableOpacity
            style={{ flexDirection: 'row', alignItems: 'center', marginTop: 4, alignSelf: 'flex-start' }}
            onPress={() => setAboutOpen(true)}
            activeOpacity={0.7}
          >
            <Text style={{ color: t.textMuted, fontSize: 12 }}>版本 v{APP_VERSION}</Text>
            <Icon name="chevronRight" size={14} color={t.textMuted} style={{ marginLeft: 2 }} />
          </TouchableOpacity>
          <Text style={{ color: t.textMuted, fontSize: 12, marginTop: 4 }}>版权所有 © 六分仪</Text>
        </View>
      </View>

      <Modal visible={!!tagPickerSlot} transparent animationType="fade" onRequestClose={() => setTagPickerSlot(null)}>
        <View style={styles.pickerOverlay}>
          <TouchableOpacity style={styles.modalBackdrop} onPress={() => setTagPickerSlot(null)} activeOpacity={1} />
          <View style={[styles.picker, { backgroundColor: t.card, paddingBottom: insets.bottom + 16, maxHeight: sheetMaxHeight }]}>
            <ScrollView bounces={false} style={{ flexGrow: 0 }}>
            <Text style={[styles.pickerTitle, { color: t.text }]}>添加标签</Text>
            <TouchableOpacity style={[styles.pickerItem, { borderBottomColor: t.border }]} onPress={() => { if (tagPickerSlot) clearTag(tagPickerSlot); setTagPickerSlot(null) }}>
              <Text style={[styles.pickerItemText, { color: t.textMuted }]}>无</Text>
            </TouchableOpacity>
            {SERVICE_TYPES.filter((type) => type !== 'immich').map((type) => {
              const existing = serviceByType(services, type)
              const display = existing?.name || SERVICE_TYPE_LABELS[type]
              return (
                <TouchableOpacity key={type} style={[styles.pickerItem, { borderBottomColor: t.border }]} onPress={() => { if (tagPickerSlot) assignTagByType(type, tagPickerSlot); setTagPickerSlot(null) }}>
                  <Icon name={SERVICE_TYPE_ICONS[type] ?? 'folderEmpty'} size={24} style={styles.serviceIcon} />
                  <Text style={[styles.pickerItemText, { color: t.text }]}>{display}</Text>
                </TouchableOpacity>
              )
            })}
            <TouchableOpacity style={styles.pickerCancel} onPress={() => setTagPickerSlot(null)}><Text style={[styles.clearText, { color: t.primary }]}>取消</Text></TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>
      <Modal visible={exportKeyOpen} transparent animationType="slide" onRequestClose={() => setExportKeyOpen(false)}>
        <KeyboardAvoidingView behavior="padding" style={styles.pickerOverlay}>
          <TouchableOpacity style={styles.modalBackdrop} onPress={() => setExportKeyOpen(false)} activeOpacity={1} />
          <View style={[styles.sheet, { backgroundColor: t.card, paddingBottom: insets.bottom + 16 }]}>
            <Text style={[styles.pickerTitle, { color: t.text }]}>导出配置</Text>
            <Text style={[styles.ioHint, { color: t.textMuted }]}>输入加密密钥，配置将 AES 加密后导出（默认 0）</Text>
            <TextInput
              style={[styles.keyInput, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
              value={exportKey}
              onChangeText={setExportKey}
              placeholder="加密密钥（默认 0）"
              placeholderTextColor={t.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <View style={styles.importPickRow}>
              <TouchableOpacity style={[styles.ioButton, { backgroundColor: t.primary }]} onPress={handleExportClipboard}>
                <Text style={styles.ioButtonText}>复制到剪切板</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.ioButton, { backgroundColor: t.primary }]} onPress={handleExportFile}>
                <Text style={styles.ioButtonText}>下载文件</Text>
              </TouchableOpacity>
            </View>
            <View style={styles.sheetActions}>
              <TouchableOpacity onPress={() => setExportKeyOpen(false)}><Text style={[styles.clearText, { color: t.textMuted }]}>取消</Text></TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
      
      <Modal visible={importOpen} transparent animationType="slide" onRequestClose={() => setImportOpen(false)}>
        <KeyboardAvoidingView behavior="padding" style={styles.pickerOverlay}>
          <TouchableOpacity style={styles.modalBackdrop} onPress={() => setImportOpen(false)} activeOpacity={1} />
          <View style={[styles.sheet, { backgroundColor: t.card, paddingBottom: insets.bottom + 16 }]}>
            <Text style={[styles.pickerTitle, { color: t.text }]}>导入配置</Text>
            <TextInput
              style={[styles.keyInput, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
              value={importKey}
              onChangeText={setImportKey}
              placeholder="加密密钥（默认 0）"
              placeholderTextColor={t.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <View style={styles.importPickRow}>
              <TouchableOpacity style={[styles.ioButton, { backgroundColor: t.primary }]} onPress={handleImportClipboard}>
                <Text style={styles.ioButtonText}>从剪贴板导入</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.ioButton, { backgroundColor: t.primary }]} onPress={handleImportFile}>
                <Text style={styles.ioButtonText}>从文件导入</Text>
              </TouchableOpacity>
            </View>
            <View style={styles.sheetActions}>
              <TouchableOpacity onPress={() => setImportOpen(false)}><Text style={[styles.clearText, { color: t.textMuted }]}>取消</Text></TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  )

  return (
    <View style={[styles.container, { backgroundColor: t.bg }]}>
      <Text style={[styles.screenTitle, { color: t.text }]}>设置</Text>
      <NestableScrollContainer
        contentContainerStyle={[styles.list, { width: '100%', maxWidth: contentMaxWidth, alignSelf: 'center' }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator
      >
        {header}
      </NestableScrollContainer>
      <ConfigModal visible={modalVisible} onClose={() => setModalVisible(false)} type={modalType} server={modalServer} service={modalService} onSaveServer={handleSaveServer} onSaveService={handleSaveService} onDelete={handleDelete} />
      <WebDavConfigModal
        visible={webdavModalVisible}
        onClose={() => setWebDavModalVisible(false)}
        initial={webdavServer}
        onSave={(cfg) => { setWebDavServer(cfg); setWebDavModalVisible(false) }}
        onClear={() => { setWebDavServer(null); setWebDavModalVisible(false) }}
        t={t}
      />
      <FBQConfigModal
        visible={fbqModalVisible}
        onClose={() => setFBQModalVisible(false)}
        initial={fbqServer}
        onSave={(cfg) => { setFBQServer(cfg); setFBQModalVisible(false) }}
        onClear={() => { setFBQServer(null); setFBQModalVisible(false) }}
        t={t}
      />
      <PortainerConfigModal
        visible={portainerModalVisible}
        onClose={() => setPortainerModalVisible(false)}
        initial={portainerServer}
        onSave={(cfg) => { setPortainerServer(cfg); setPortainerModalVisible(false) }}
        onClear={() => { setPortainerServer(null); setPortainerModalVisible(false) }}
        t={t}
      />
      <FullScreenModal visible={aboutOpen} onClose={() => { setAboutOpen(false); setExpandedSvc(null) }} title="版本与更新" t={t}>
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
          <Text style={{ color: t.textMuted, fontSize: 12, marginBottom: 12 }}>One NAS v{APP_VERSION}</Text>
          <View style={{ flexDirection: 'row', gap: 10, marginBottom: 16 }}>
            <TouchableOpacity
              style={[styles.ioButton, { backgroundColor: t.inputBg, borderWidth: 1, borderColor: t.border }]}
              onPress={() => { void Linking.openURL(GITHUB_URL) }}
            >
              <Text style={{ color: t.text, fontSize: 15, fontWeight: '700' }}>GitHub 主页</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.ioButton, { backgroundColor: t.primary }]} onPress={() => void handleCheckUpdate()} disabled={checkingUpdate}>
              <Text style={styles.ioButtonText}>{checkingUpdate ? '检查中…' : '检查更新'}</Text>
            </TouchableOpacity>
          </View>
          {(update.phase === 'downloading' || update.phase === 'installing') && (
            <View style={{ marginTop: 2, marginBottom: 14 }}>
              <View style={[styles.updateBarTrack, { backgroundColor: t.inputBg }]}>
                <View style={[styles.updateBarFill, { backgroundColor: t.primary, width: `${Math.max(2, update.pct)}%` }]} />
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 8 }}>
                <Text style={{ color: t.textMuted, fontSize: 12, flex: 1 }}>
                  {update.phase === 'installing'
                    ? '下载完成，正在打开安装器…'
                    : `下载更新中${update.total > 0 ? ` ${update.pct}%` : ''}（${(update.got / 1048576).toFixed(1)}${update.total > 0 ? ` / ${(update.total / 1048576).toFixed(0)}` : ''} MB）`}
                </Text>
                {update.phase === 'downloading' && (
                  <TouchableOpacity onPress={cancelUpdateDownload} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                    <Text style={{ color: t.primary, fontSize: 13, fontWeight: '600' }}>取消</Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>
          )}
          {SERVICE_VERSIONS.map((svc) => {
            const open = expandedSvc === svc.key
            return (
              <View key={svc.key} style={{ borderWidth: 1, borderColor: t.border, borderRadius: 12, marginBottom: 8, backgroundColor: t.card }}>
                <TouchableOpacity
                  style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 14 }}
                  onPress={() => setExpandedSvc(open ? null : svc.key)}
                  activeOpacity={0.7}
                >
                  <Text style={{ flex: 1, fontSize: 15, fontWeight: '600', color: t.text }}>{svc.name}</Text>
                  <Text style={{ fontSize: 13, color: t.primary, fontWeight: '700', marginRight: 6 }}>v{svc.version}</Text>
                  <Icon name={open ? 'chevronUp' : 'chevronDown'} size={16} color={t.textMuted} />
                </TouchableOpacity>
                {open && (
                  <View style={{ paddingHorizontal: 14, paddingTop: 10, paddingBottom: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border }}>
                    {svc.entries.map((entry) => (
                      <View key={entry.version} style={{ marginBottom: 8 }}>
                        <Text style={{ fontSize: 13, fontWeight: '700', color: t.primary, marginBottom: 2 }}>v{entry.version}</Text>
                        {entry.items.map((item, i) => (
                          <Text key={i} style={{ fontSize: 13, color: t.textMuted, lineHeight: 18 }}>· {item}</Text>
                        ))}
                      </View>
                    ))}
                  </View>
                )}
              </View>
            )
          })}
        </ScrollView>
      </FullScreenModal>
      <Animated.View pointerEvents="none" style={[styles.toast, { bottom: 56 + insets.bottom, opacity: toastAnim, transform: [{ translateY: toastAnim.interpolate({ inputRange: [0, 1], outputRange: [40, 0] }) }] }]}>
        <View style={[styles.toastInner, { backgroundColor: '#000' }]}>
          <Text style={styles.toastText}>再按一次退出</Text>
        </View>
      </Animated.View>
    </View>
  )
}

const FILE_BACKEND_LABELS: Record<FileBackend, string> = {
  filebrowser: 'FileBrowser',
  webdav: 'WebDAV',
  fbq: 'FBQ',
}

interface WebDavConfigModalProps {
  visible: boolean
  onClose: () => void
  initial: WebDavConfig | null
  onSave: (cfg: WebDavConfig) => void
  onClear: () => void
  t: any
}

function WebDavConfigModal({ visible, onClose, initial, onSave, onClear, t }: WebDavConfigModalProps) {
  const insets = useSafeAreaInsets()
  const { sheetMaxHeight, contentMaxWidth } = useLayout()
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (visible) {
      setName(initial?.name ?? 'WebDAV')
      setUrl(initial?.url ?? '')
      setUsername(initial?.username ?? '')
      setPassword(initial?.password ?? '')
    }
  }, [visible, initial])

  const handleSave = async () => {
    if (!url.trim()) {
      Alert.alert('提示', '请输入 WebDAV 地址')
      return
    }
    setSaving(true)
    const cfg: WebDavConfig = {
      id: initial?.id ?? generateId(),
      name: name.trim() || 'WebDAV',
      url: url.trim().replace(/\/+$/, ''),
      username: username.trim(),
      password,
    }
    setSaving(false)
    onSave(cfg)
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
      <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' }}>
        <View style={[styles.sheet, { backgroundColor: t.card, paddingBottom: insets.bottom + 16 }]}>
          <View style={styles.sheetHeader}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.sheetTitle, { color: t.text }]}>WebDAV 配置</Text>
              <Text style={[styles.sheetSubtitle, { color: t.textMuted }]}>用于文件浏览</Text>
            </View>
            <TouchableOpacity onPress={onClose}>
              <Text style={[styles.clearText, { color: t.primary }]}>关闭</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={{ maxHeight: Math.min(480, sheetMaxHeight - 120) }} contentContainerStyle={{ paddingBottom: 12 }}>
            <Text style={[styles.fieldLabel, { color: t.textSecondary }]}>名称</Text>
            <TextInput style={[styles.input, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
              value={name} onChangeText={setName} placeholder="WebDAV" placeholderTextColor={t.textMuted} />

            <Text style={[styles.fieldLabel, { color: t.textSecondary }]}>Server URL（含路径）</Text>
            <TextInput style={[styles.input, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
              value={url} onChangeText={setUrl} autoCapitalize="none" autoCorrect={false}
              placeholder="https://host:port/dav" placeholderTextColor={t.textMuted} />

            <Text style={[styles.fieldLabel, { color: t.textSecondary }]}>Username</Text>
            <TextInput style={[styles.input, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
              value={username} onChangeText={setUsername} autoCapitalize="none" placeholder="Username" placeholderTextColor={t.textMuted} />

            <Text style={[styles.fieldLabel, { color: t.textSecondary }]}>Password</Text>
            <TextInput style={[styles.input, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
              value={password} onChangeText={setPassword} secureTextEntry placeholder="Password" placeholderTextColor={t.textMuted} />
          </ScrollView>

          <View style={styles.sheetActions}>
            {initial ? (
              <TouchableOpacity onPress={onClear}>
                <Text style={[styles.clearText, { color: '#c0392b' }]}>清除配置</Text>
              </TouchableOpacity>
            ) : <View />}
            <View style={{ flexDirection: 'row', gap: 24 }}>
              <TouchableOpacity onPress={onClose}>
                <Text style={[styles.clearText, { color: t.textMuted }]}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={handleSave} disabled={saving}>
                <Text style={[styles.clearText, { color: t.primary }]}>保存</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

interface FBQConfigModalProps {
  visible: boolean
  onClose: () => void
  initial: FBQConfig | null
  onSave: (cfg: FBQConfig) => void
  onClear: () => void
  t: any
}

// FileBrowser Quantum 配置：登录校验通过后列出存储源，可选固定某一个源（不固定则文件页自动选/顶栏切换）
function FBQConfigModal({ visible, onClose, initial, onSave, onClear, t }: FBQConfigModalProps) {
  const insets = useSafeAreaInsets()
  const { sheetMaxHeight, contentMaxWidth } = useLayout()
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [apiToken, setApiToken] = useState('')
  const [source, setSource] = useState('')
  const [sourceList, setSourceList] = useState<string[]>([])
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (visible) {
      setName(initial?.name ?? 'FileBrowser Quantum')
      setUrl(initial?.url ?? '')
      setUsername(initial?.username ?? '')
      setPassword(initial?.password ?? '')
      setApiToken(initial?.apiToken ?? '')
      setSource(initial?.source ?? '')
      setSourceList([])
      setTestResult(null)
    }
  }, [visible, initial])

  const buildConfig = (): FBQConfig => ({
    id: initial?.id ?? generateId(),
    name: name.trim() || 'FileBrowser Quantum',
    url: url.trim().replace(/\/+$/, ''),
    username: username.trim(),
    password,
    apiToken: apiToken.trim() || undefined,
    source: source.trim() || undefined,
  })

  const handleTest = async () => {
    if (!url.trim()) {
      Alert.alert('提示', '请输入 fbq 地址')
      return
    }
    setTesting(true)
    setTestResult(null)
    try {
      const { probe } = await import('@/lib/api/fbq')
      const res = await probe(buildConfig())
      setSourceList(res.sources)
      if (!res.ok) {
        setTestResult({ ok: false, message: res.error ?? '连接失败' })
      } else {
        setTestResult({ ok: true, message: `连接成功，共 ${res.sources.length} 个存储源` })
      }
    } catch (e: any) {
      setTestResult({ ok: false, message: e?.message ?? '连接失败' })
    } finally {
      setTesting(false)
    }
  }

  const handleSave = () => {
    if (!url.trim()) {
      Alert.alert('提示', '请输入 fbq 地址')
      return
    }
    if (!apiToken.trim() && !username.trim()) {
      Alert.alert('提示', '请填写用户名密码，或填长期 API Token')
      return
    }
    setSaving(true)
    onSave(buildConfig())
    setSaving(false)
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
      <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' }}>
        <View style={[styles.sheet, { backgroundColor: t.card, paddingBottom: insets.bottom + 16 }]}>
          <View style={styles.sheetHeader}>
            <View style={{ flex: 1 }}>
              {/* 与 WebDAV/Portainer 弹窗一致：这里不用 styles.sheetTitle（该样式在本文件并不存在） */}
              <Text style={{ fontSize: 17, fontWeight: '700', color: t.text }}>FBQ 配置</Text>
              <Text style={[styles.sheetSubtitle, { color: t.textMuted }]}>FileBrowser Quantum，用于文件浏览</Text>
            </View>
            <TouchableOpacity onPress={onClose}>
              <Text style={[styles.clearText, { color: t.primary }]}>关闭</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={{ maxHeight: Math.min(480, sheetMaxHeight - 120) }} contentContainerStyle={{ paddingBottom: 12 }}>
            <Text style={[styles.fieldLabel, { color: t.textSecondary }]}>名称</Text>
            <TextInput style={[styles.input, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
              value={name} onChangeText={setName} placeholder="FileBrowser Quantum" placeholderTextColor={t.textMuted} />

            <Text style={[styles.fieldLabel, { color: t.textSecondary }]}>Server URL</Text>
            <TextInput style={[styles.input, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
              value={url} onChangeText={setUrl} autoCapitalize="none" autoCorrect={false}
              placeholder="https://nas-host:8385" placeholderTextColor={t.textMuted} />

            <Text style={[styles.fieldLabel, { color: t.textSecondary }]}>Username</Text>
            <TextInput style={[styles.input, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
              value={username} onChangeText={setUsername} autoCapitalize="none" placeholder="Username" placeholderTextColor={t.textMuted} />

            <Text style={[styles.fieldLabel, { color: t.textSecondary }]}>Password</Text>
            <TextInput style={[styles.input, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
              value={password} onChangeText={setPassword} secureTextEntry placeholder="Password" placeholderTextColor={t.textMuted} />

            <Text style={[styles.fieldLabel, { color: t.textSecondary }]}>API Token（可选，填写后优先使用）</Text>
            <TextInput style={[styles.input, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
              value={apiToken} onChangeText={setApiToken} autoCapitalize="none" autoCorrect={false}
              placeholder="网页端 API Tokens 里创建" placeholderTextColor={t.textMuted} />

            <Text style={[styles.fieldLabel, { color: t.textSecondary }]}>固定存储源（可选）</Text>
            <TextInput style={[styles.input, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
              value={source} onChangeText={setSource} autoCapitalize="none" autoCorrect={false}
              placeholder="留空则自动选择，多源时可在文件页切换" placeholderTextColor={t.textMuted} />

            <TouchableOpacity style={[styles.testBtn, { borderColor: t.border }]} onPress={handleTest} disabled={testing}>
              <Text style={[styles.testBtnText, { color: t.primary }]}>{testing ? '测试中…' : '测试连接'}</Text>
            </TouchableOpacity>
            {testResult ? (
              <Text style={[styles.testResult, { color: testResult.ok ? t.success : '#c0392b' }]}>{testResult.message}</Text>
            ) : null}
            {sourceList.length > 0 ? (
              <View style={styles.sourceRow}>
                {sourceList.map((s) => (
                  <TouchableOpacity key={s} style={[styles.sourceChip, {
                    borderColor: source === s ? t.primary : t.border,
                    backgroundColor: source === s ? t.primary : 'transparent',
                  }]} onPress={() => setSource(source === s ? '' : s)}>
                    <Text style={[styles.sourceChipText, { color: source === s ? '#fff' : t.textSecondary }]} numberOfLines={1}>{s}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            ) : null}
            <Text style={[styles.ioHint, { color: t.textMuted }]}>
              提示：使用长期 API Token 时 fbq 不允许签发内联播放凭证，视频/音频会走下载通道播放。
            </Text>
          </ScrollView>

          <View style={styles.sheetActions}>
            {initial ? (
              <TouchableOpacity onPress={onClear}>
                <Text style={[styles.clearText, { color: '#c0392b' }]}>清除配置</Text>
              </TouchableOpacity>
            ) : <View />}
            <View style={{ flexDirection: 'row', gap: 24 }}>
              <TouchableOpacity onPress={onClose}>
                <Text style={[styles.clearText, { color: t.textMuted }]}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={handleSave} disabled={saving}>
                <Text style={[styles.clearText, { color: t.primary }]}>保存</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

interface PortainerConfigModalProps {
  visible: boolean
  onClose: () => void
  initial: PortainerConfig | null
  onSave: (cfg: PortainerConfig) => void
  onClear: () => void
  t: any
}

function PortainerConfigModal({ visible, onClose, initial, onSave, onClear, t }: PortainerConfigModalProps) {
  const insets = useSafeAreaInsets()
  const { sheetMaxHeight, contentMaxWidth } = useLayout()
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [apiToken, setApiToken] = useState('')
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)

  useEffect(() => {
    if (visible) {
      setName(initial?.name ?? 'Portainer')
      setUrl(initial?.url ?? '')
      setApiToken(initial?.apiToken ?? '')
    }
  }, [visible, initial])

  const handleSave = async () => {
    if (!url.trim()) { Alert.alert('提示', '请输入 Portainer 地址'); return }
    if (!apiToken.trim()) { Alert.alert('提示', '请输入 API Token'); return }
    setSaving(true)
    const cfg: PortainerConfig = {
      id: initial?.id ?? generateId(),
      name: name.trim() || 'Portainer',
      url: url.trim().replace(/\/+$/, ''),
      apiToken: apiToken.trim(),
    }
    setSaving(false)
    onSave(cfg)
  }

  const handleTest = async () => {
    if (!url.trim() || !apiToken.trim()) {
      Alert.alert('提示', '请先填写地址和 API Token')
      return
    }
    setTesting(true)
    try {
      const { portainerPing } = await import('@/lib/api/portainer')
      const res = await portainerPing({ id: 'test', name: 'test', url: url.trim().replace(/\/+$/, ''), apiToken: apiToken.trim() })
      if (res.ok) {
        const eps = res.endpoints ?? []
        const dockerCount = eps.filter((e) => e.Type === 1).length
        Alert.alert('连接成功', `找到 ${eps.length} 个 endpoint${dockerCount > 0 ? `（${dockerCount} 个 Docker）` : ''}`)
      } else {
        Alert.alert('连接失败', res.error ?? '未知错误')
      }
    } catch (e: any) {
      Alert.alert('连接失败', e?.message ?? '未知错误')
    }
    setTesting(false)
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
      <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' }}>
        <View style={[styles.sheet, { backgroundColor: t.card, paddingBottom: insets.bottom + 16 }]}>
          <View style={styles.sheetHeader}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.sheetTitle, { color: t.text }]}>Portainer 配置</Text>
              <Text style={[styles.sheetSubtitle, { color: t.textMuted }]}>Docker 容器管理（通过 Portainer REST API）</Text>
            </View>
            <TouchableOpacity onPress={onClose}>
              <Text style={[styles.clearText, { color: t.primary }]}>关闭</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={{ maxHeight: Math.min(480, sheetMaxHeight - 120) }} contentContainerStyle={{ paddingBottom: 12 }}>
            <Text style={[styles.fieldLabel, { color: t.textSecondary }]}>名称</Text>
            <TextInput style={[styles.input, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
              value={name} onChangeText={setName} placeholder="Portainer" placeholderTextColor={t.textMuted} />

            <Text style={[styles.fieldLabel, { color: t.textSecondary }]}>Portainer URL</Text>
            <TextInput style={[styles.input, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
              value={url} onChangeText={setUrl} autoCapitalize="none" autoCorrect={false}
              placeholder="http://host:9000" placeholderTextColor={t.textMuted} />

            <Text style={[styles.fieldLabel, { color: t.textSecondary }]}>Access Token (API Token)</Text>
            <TextInput style={[styles.input, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
              value={apiToken} onChangeText={setApiToken} autoCapitalize="none" autoCorrect={false} secureTextEntry
              placeholder="ptr_xxxxxxxxxx" placeholderTextColor={t.textMuted} />

            <Text style={[styles.ioHint, { color: t.textMuted }]}>
              在 Portainer 网页 → 用户头像 → Access Tokens 生成，永不过期。
            </Text>
          </ScrollView>

          <View style={styles.sheetActions}>
            {initial ? (
              <TouchableOpacity onPress={onClear}>
                <Text style={[styles.clearText, { color: '#c0392b' }]}>清除配置</Text>
              </TouchableOpacity>
            ) : <View />}
            <View style={{ flexDirection: 'row', gap: 24 }}>
              <TouchableOpacity onPress={handleTest} disabled={testing || saving}>
                <Text style={[styles.clearText, { color: testing ? t.textMuted : t.primary }]}>{testing ? '测试中...' : '测试连接'}</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={onClose}>
                <Text style={[styles.clearText, { color: t.textMuted }]}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={handleSave} disabled={saving}>
                <Text style={[styles.clearText, { color: t.primary }]}>保存</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  toast: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  toastInner: { paddingHorizontal: 22, paddingVertical: 12, borderRadius: 24 },
  toastText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  list: { paddingTop: 12, paddingBottom: 48 },
  screenTitle: { fontSize: 26, fontWeight: '800', paddingHorizontal: 16, marginBottom: 14 },
  sectionLabel: { fontSize: 16, fontWeight: '700', paddingHorizontal: 16, marginTop: 24, marginBottom: 10 },
  sectionGroup: { paddingHorizontal: 16, marginBottom: 4 },
  hint: { fontSize: 12, flex: 1, marginRight: 8 },
  sortHeaderRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, marginBottom: 8 },
  card: { marginHorizontal: 16, marginBottom: 12, borderRadius: 14, padding: 14 },
  serverCard: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, minHeight: 64, marginBottom: 8 },
  serviceRow: { borderWidth: 1, borderRadius: 12, minHeight: 64, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center' },
  serviceIcon: { width: 38, alignItems: 'center', justifyContent: 'center' },
  serviceInfo: { flex: 1, marginHorizontal: 8 },
  serviceName: { fontSize: 15, fontWeight: '700' },
  serviceHint: { fontSize: 12, marginTop: 4 },
  configButton: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6, marginRight: 6, minWidth: 52, minHeight: 32, justifyContent: 'center', alignItems: 'center' },
  configButtonPlaceholder: { marginRight: 6, minWidth: 52, minHeight: 32 },
  configText: { fontSize: 13, fontWeight: '600' },
  themeRow: { flexDirection: 'row', gap: 10 },
  themeButton: { flex: 1, borderWidth: 1, borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
  themeButtonText: { fontSize: 14, fontWeight: '600' },
  tagRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 8, gap: 12 },
  tagLabel: { width: 64, fontWeight: '700', fontSize: 14 },
  tagSelect: { flex: 1, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', minHeight: 44 },
  tagSelectText: { flex: 1, fontSize: 14, fontWeight: '600' },
  chevron: { fontSize: 16, marginLeft: 8 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12, marginTop: 8 },
  importExportRow: { flexDirection: 'row', gap: 12 },
  ioButton: { flex: 1, borderRadius: 10, paddingVertical: 12, alignItems: 'center', justifyContent: 'center', minHeight: 48 },
  ioButtonText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  iconGrid: { flexDirection: 'row', justifyContent: 'space-around', paddingVertical: 16, paddingHorizontal: 6 },
  iconItem: { alignItems: 'center', width: '23%' },
  iconFrame: { width: 64, height: 64, borderRadius: 16, borderWidth: 2, overflow: 'hidden' },
  iconImage: { width: 60, height: 60 },
  iconCheck: { position: 'absolute', right: 3, top: 3, width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  iconCheckText: { color: '#fff', fontSize: 11, fontWeight: '800', lineHeight: 16 },
  iconLabel: { fontSize: 12, marginTop: 7 },
  updateBarTrack: { height: 6, borderRadius: 3, overflow: 'hidden' },
  updateBarFill: { height: 6, borderRadius: 3 },
  pickerOverlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' },
  modalBackdrop: { ...StyleSheet.absoluteFill },
  picker: { borderTopLeftRadius: 22, borderTopRightRadius: 22, padding: 16, paddingBottom: 28, width: '100%', maxHeight: '100%' },
  pickerTitle: { fontSize: 17, fontWeight: '700', marginBottom: 8 },
  pickerItem: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth },
  pickerItemText: { fontSize: 15, marginLeft: 12, fontWeight: '600' },
  emptyPicker: { paddingVertical: 16, fontSize: 13 },
  pickerCancel: { alignItems: 'center', paddingTop: 14 },
  clearText: { fontSize: 14, fontWeight: '600' },
  sheet: { borderTopLeftRadius: 22, borderTopRightRadius: 22, padding: 18, paddingBottom: 32, maxHeight: '100%' },
  sheetActions: { flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 24, paddingTop: 16 },
  exportBox: { borderWidth: 1, borderRadius: 10, padding: 12, fontSize: 12, minHeight: 220, textAlignVertical: 'top', fontFamily: 'monospace' },
  keyInput: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, marginBottom: 10 },
  input: { borderWidth: 1, borderRadius: 10, padding: 12, fontSize: 14, marginBottom: 8 },
  fieldLabel: { fontSize: 13, fontWeight: '600', marginBottom: 4, marginTop: 6 },
  fileBackendRow: { flexDirection: 'row', gap: 6, marginTop: 6 },
  backendBtn: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, borderWidth: 1, flexShrink: 1 },
  backendBtnText: { fontSize: 12, fontWeight: '600', flexShrink: 1 },
  // 文件管理有三个后端按钮（FileBrowser / WebDAV / FBQ），一排更挤，缩一点
  backendBtnNarrow: { paddingHorizontal: 7 },
  backendBtnTextNarrow: { fontSize: 11 },
  testBtn: { borderWidth: 1, borderRadius: 10, paddingVertical: 10, alignItems: 'center', marginTop: 10 },
  testBtnText: { fontSize: 14, fontWeight: '600' },
  testResult: { fontSize: 12, marginTop: 8 },
  sourceRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  sourceChip: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5, maxWidth: '48%' },
  sourceChipText: { fontSize: 12 },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  sheetSubtitle: { fontSize: 12, marginTop: 2 },
  ioHint: { fontSize: 13, marginBottom: 12 },
  importPickRow: { flexDirection: 'row', gap: 12 },
})
