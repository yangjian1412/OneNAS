import { useEffect, useState, useCallback, useRef } from 'react'
import { View, Text, ScrollView, TouchableOpacity, ActivityIndicator, BackHandler, StyleSheet, TextInput, Alert, Modal, Animated, FlatList, KeyboardAvoidingView } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useIsFocused } from '@react-navigation/native'
import { useAria2Store } from '@/stores/aria2Store'
import type { Aria2Task, ServiceConfig } from '@/types'
import { useTheme } from '@/lib/theme'
import Icon from '@/components/Icon'
import ServiceHeader from '@/components/ServiceHeader'
import ServiceDrawer, { DrawerItem } from '@/components/ServiceDrawer'
import FullScreenModal from '@/components/FullScreenModal'

type Tab = 'active' | 'waiting' | 'stopped'

interface Props {
  service: ServiceConfig
  onRequestClose?: () => void
}

function formatBytes(b: string | number): string {
  const n = Number(b) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}

function formatSpeed(bps: string | number): string {
  return `${formatBytes(bps)}/s`
}

// aria2 的 stopped 结果里混着三种：真的下载完成、出错、被移除。
// 完成的不标（否则每张卡都挂个「已完成」噪音），只把失败的标出来。
// 注意 aria2 的 RPC 不返回任务的完成时间，所以这里没有时间可显示。
function stoppedStatusLabel(task: Aria2Task): string {
  const code = (task.errorCode || '').trim()
  switch (task.status) {
    case 'error': return code && code !== '0' ? `出错 #${code}` : '出错'
    case 'removed': return '已移除'
    case 'paused': return '已暂停'
    case 'waiting': return '等待中'
    default: return ''
  }
}

function parseSpeedToBytes(s: string): number {
  const t = s.trim().toUpperCase()
  const m = t.match(/^([\d.]+)\s*([KMGT]?B?)\/?S?$/)
  if (!m) return 0
  const n = parseFloat(m[1])
  const unit = m[2] || ''
  const mul = unit === 'K' || unit === 'KB' ? 1024
    : unit === 'M' || unit === 'MB' ? 1024 ** 2
    : unit === 'G' || unit === 'GB' ? 1024 ** 3
    : 1
  return Math.round(n * mul)
}

function bytesToHuman(n: number): string {
  if (!n || n <= 0) return '0'
  if (n < 1024) return `${n}`
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)}K`
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)}M`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)}G`
}

function fileName(task: Aria2Task): string {
  if (task.files && task.files.length > 0) {
    const path = task.files[0].path || ''
    const name = path.split('/').filter(Boolean).pop()
    if (name) return name
  }
  // BT/magnet 元数据获取阶段 files 为空，aria2 也不会返回 path
  if (task.infoHash) return `BT 任务 ${task.infoHash.slice(0, 8)}…（正在获取元数据）`
  return task.gid
}

export default function Aria2Screen({ service, onRequestClose }: Props) {
  const t = useTheme()
  const insets = useSafeAreaInsets()
  const {
    server, version, globalStat, globalOption,
    active, waiting, stopped, waitingHasMore, loadingPage,
    stoppedHasMore, stoppedLoaded, loadingStopped,
    isLoading, error,
    loadHome, refresh, loadWaitingPage, loadStoppedPage,
    pause, unpause, remove, forceRemove, addUri,
    loadGlobalOption, saveGlobalOption,
    initWithService, autoRefresh, setAutoRefresh,
  } = useAria2Store()

  const [tab, setTab] = useState<Tab>('active')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [addUrls, setAddUrls] = useState('')
  const toastAnim = useRef(new Animated.Value(0)).current
  const isFocused = useIsFocused()
  const hasLoadedOnce = useRef(false)

  useEffect(() => {
    if (isFocused) void initWithService(service)
  }, [isFocused, initWithService, service])

  useEffect(() => {
    // 首次 loadHome 完成后置 true；用于空任务时稳定显示，不被每秒轮询触发闪烁
    if (!isLoading) hasLoadedOnce.current = true
  }, [isLoading])

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (settingsOpen) { setSettingsOpen(false); return true }
      if (addOpen) { setAddOpen(false); return true }
      if (drawerOpen) { setDrawerOpen(false); return true }
      if (onRequestClose) { onRequestClose(); return true }
      return false
    })
    return () => sub.remove()
  }, [settingsOpen, addOpen, drawerOpen, onRequestClose])

  const onAddSubmit = useCallback(async () => {
    const urls = addUrls.split(/\s+/).map((s) => s.trim()).filter(Boolean)
    if (urls.length === 0) {
      Alert.alert('提示', '请输入下载链接或磁力链接')
      return
    }
    const isMagnet = urls.length === 1 && urls[0].toLowerCase().startsWith('magnet:?')
    // 磁力默认纯下载：aria2 seed-ratio=1.0 + seed-time=0（无限做种）会长期占上行
    const options = isMagnet ? { 'seed-time': '0' } : undefined
    const gid = await addUri(urls, options)
    if (gid) {
      setAddUrls('')
      setAddOpen(false)
    } else {
      Alert.alert('错误', '添加失败，请检查 Aria2 配置')
    }
  }, [addUrls, addUri])

  const tasks = tab === 'active' ? active : tab === 'waiting' ? waiting : stopped
  // tab 上的数字用服务端计数（aria2 的 numStopped 是停止/失败/已完成的结果总数），
  // 已完成列表本身是分页取的，用本地长度计数会变成 (0) 而上方统计是 1000，看着像 bug
  const counts = {
    active: Number(globalStat?.numActive) || active.length,
    waiting: Number(globalStat?.numWaiting) || waiting.length,
    stopped: Number(globalStat?.numStopped) || stopped.length,
  }
  const hasMore = tab === 'waiting' ? waitingHasMore : tab === 'stopped' ? stoppedHasMore : false
  const onLoadMore: (() => Promise<void>) | null = tab === 'waiting'
    ? () => loadWaitingPage()
    : tab === 'stopped'
      ? () => loadStoppedPage(false)
      : null

  const openTab = (k: Tab) => {
    setTab(k)
    // 已完成是整轮里最重的一项，只在真的要看它的时候取第一页
    if (k === 'stopped' && !stoppedLoaded) void loadStoppedPage(true)
  }

  if (!server) {
    return (
      <View style={[styles.center, { backgroundColor: t.bg }]}>
        <Icon name="downloadCloud" size={64} style={{ marginBottom: 12 }} />
        <Text style={[styles.title, { color: t.text }]}>Aria2 未配置</Text>
        <Text style={[styles.sub, { color: t.textMuted }]}>请在设置 → 标签设置 配置 Aria2 服务</Text>
      </View>
    )
  }

  const drawerItems: DrawerItem[] = [
    { key: 'settings', label: '下载设置', icon: 'settings', onPress: () => { void loadGlobalOption().then(() => setSettingsOpen(true)) } },
  ]

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <ServiceHeader
        mode="download"
        t={t}
        title="Aria2"
        onMenuPress={() => setDrawerOpen(true)}
        autoRefresh={autoRefresh}
        setAutoRefresh={setAutoRefresh}
        onRefresh={() => {
          void refresh()
          if (tab === 'stopped') void loadStoppedPage(true)
        }}
      />

      {globalStat ? (
        <View style={[styles.statRow, { backgroundColor: t.card, borderBottomColor: t.border }]}>
          <Stat label="下载" value={formatSpeed(globalStat.downloadSpeed)} color={t.primary} t={t} />
          <Stat label="上传" value={formatSpeed(globalStat.uploadSpeed)} color={t.textMuted} t={t} />
          <Stat label="活动" value={String(globalStat.numActive || 0)} color={t.text} t={t} />
          <Stat label="等待" value={String(globalStat.numWaiting || 0)} color={t.text} t={t} />
          <Stat label="停止" value={String(globalStat.numStopped || 0)} color={t.text} t={t} />
        </View>
      ) : null}

      <View style={[styles.tabRow, { backgroundColor: t.card, borderBottomColor: t.border }]}>
        {(['active', 'waiting', 'stopped'] as Tab[]).map((k) => (
          <TouchableOpacity key={k} style={[styles.tab, tab === k && { borderBottomColor: t.primary }]} onPress={() => openTab(k)}>
            <Text style={[styles.tabText, { color: tab === k ? t.primary : t.textMuted }]}>
              {k === 'active' ? `下载中 (${counts.active})` : k === 'waiting' ? `等待 (${counts.waiting})` : `已完成 (${counts.stopped})`}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {error ? (
        <View style={[styles.errorBanner, { backgroundColor: (t.warning || '#f0a020') + '22' }]}>
          <Text style={{ color: t.warning || '#a06000' }}>{error}</Text>
        </View>
      ) : null}

      <FlatList
        data={tasks}
        keyExtractor={(it) => it.gid}
        contentContainerStyle={{ padding: 12, paddingBottom: 32 }}
        onEndReached={onLoadMore ? () => { void onLoadMore() } : undefined}
        onEndReachedThreshold={0.4}
        ListEmptyComponent={
          (!hasLoadedOnce.current && isLoading) || loadingStopped ? (
            <View style={styles.center}><ActivityIndicator size="large" color={t.primary} /></View>
          ) : (
            <Text style={[styles.empty, { color: t.textMuted }]}>
              {tab === 'active' ? '无正在下载的任务'
                : tab === 'waiting' ? '无等待中的任务'
                : counts.stopped > 0 ? '正在读取已完成的记录…' : '无已完成/失败的任务'}
            </Text>
          )
        }
        ListFooterComponent={
          loadingPage || loadingStopped ? (
            <View style={styles.footer}><ActivityIndicator color={t.primary} /></View>
          ) : hasMore ? null : tasks.length > 0 ? (
            <Text style={[styles.footerText, { color: t.textMuted }]}>— 已加载全部 —</Text>
          ) : null
        }
        renderItem={({ item: task }) => (
          <TaskRow task={task} tab={tab} t={t}
            onPause={() => void pause(task.gid)}
            onUnpause={() => void unpause(task.gid)}
            onRemove={() => {
              Alert.alert('删除任务', `确定要删除 "${fileName(task)}" 吗？`, [
                { text: '取消', style: 'cancel' },
                { text: '删除', style: 'destructive', onPress: () => { void remove(task.gid) } },
              ])
            }}
            onForceRemove={() => {
              Alert.alert('强制删除', `确定要强制删除 "${fileName(task)}" 吗？`, [
                { text: '取消', style: 'cancel' },
                { text: '强制删除', style: 'destructive', onPress: () => { void forceRemove(task.gid) } },
              ])
            }}
            onRetry={() => {
              const uris = (task.files || []).flatMap((f) => (f.uris || []).map((u) => u.uri).filter(Boolean))
              if (!uris.length) { Alert.alert('重试失败', '该任务没有可用的下载链接'); return }
              Alert.alert('重试下载', `将重新添加 ${uris.length} 个链接到下载队列？`, [
                { text: '取消', style: 'cancel' },
                { text: '重试', onPress: async () => {
                  const gid = await addUri(uris, { 'check-certificate': 'false' })
                  if (gid) {
                    await remove(task.gid)
                    Alert.alert('已重试', '任务已重新加入下载队列')
                  } else {
                    Alert.alert('重试失败', '请检查 Aria2 配置')
                  }
                } },
              ])
            }}
          />
        )}
      />

      <TouchableOpacity style={[styles.fab, { backgroundColor: t.primary }]} onPress={() => setAddOpen(true)}>
        <Icon name="plus" size={26} color="#fff" />
      </TouchableOpacity>

      <Modal visible={addOpen} transparent animationType="slide" onRequestClose={() => setAddOpen(false)}>
        <KeyboardAvoidingView behavior="padding" style={styles.modalRoot}>
          <TouchableOpacity style={styles.backdrop} onPress={() => setAddOpen(false)} activeOpacity={1} />
          <View style={[styles.sheet, { backgroundColor: t.card, paddingBottom: insets.bottom + 16 }]}>
            <Text style={[styles.sheetTitle, { color: t.text }]}>添加下载</Text>
            <TextInput
              multiline
              autoFocus
              style={[styles.addInput, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
              value={addUrls}
              onChangeText={setAddUrls}
              placeholder="http(s):// 直链 / .torrent 链接 / magnet:? 磁力链接"
              placeholderTextColor={t.textMuted}
            />
            <View style={styles.sheetActions}>
              <TouchableOpacity onPress={() => setAddOpen(false)}><Text style={[styles.actionText, { color: t.textMuted }]}>取消</Text></TouchableOpacity>
              <TouchableOpacity onPress={onAddSubmit}><Text style={[styles.actionText, { color: t.primary }]}>下载</Text></TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <ServiceDrawer
        visible={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        userInfo={{ name: server.name, url: server.url, avatar: server.name }}
        versionInfo={{ type: 'Aria2', version }}
        items={drawerItems}
        t={t}
      />

      <SettingsScreen
        visible={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        globalOption={globalOption}
        onSave={async (opt) => {
          const ok = await saveGlobalOption(opt)
          if (ok) Alert.alert('完成', '设置已保存')
          else Alert.alert('错误', '保存失败')
          return ok
        }}
        t={t}
      />
    </View>
  )
}

function Stat({ label, value, color, t }: { label: string; value: string; color: string; t: any }) {
  return (
    <View style={styles.stat}>
      <Text style={[styles.statLabel, { color: t.textMuted }]}>{label}</Text>
      <Text style={[styles.statValue, { color }]} numberOfLines={1}>{value}</Text>
    </View>
  )
}

function TaskRow({ task, tab, t, onPause, onUnpause, onRemove, onForceRemove, onRetry }: {
  task: Aria2Task
  tab: Tab
  t: any
  onPause: () => void
  onUnpause: () => void
  onRemove: () => void
  onForceRemove: () => void
  onRetry: () => void
}) {
  const total = Number(task.totalLength) || 0
  const done = Number(task.completedLength) || 0
  const pct = total > 0 ? done / total : 0
  const isBt = !!task.infoHash
  const isFetchingMeta = isBt && total === 0
  const isPaused = task.status === 'paused'
  const isActive = tab === 'active'
  const isStopped = tab === 'stopped'
  const isError = task.status === 'error' || task.status === 'removed'
  const statusLabel = isStopped ? stoppedStatusLabel(task) : ''
  const connections = Number(task.connections) || 0
  const seeders = Number(task.numSeeders) || 0
  const upload = Number(task.uploadLength) || 0
  const downloaded = Number(task.completedLength) || 0
  const ratio = downloaded > 0 ? (upload / downloaded) : 0
  const ratioPct = (ratio * 100).toFixed(0)
  return (
    <View style={[styles.taskCard, { backgroundColor: t.card, borderColor: isError ? t.danger : t.border }]}>
      <View style={styles.taskHeader}>
        {isError ? <Icon name="alertCircle" size={16} color={t.danger} style={{ marginRight: 6 }} /> : null}
        <Text style={[styles.taskName, { color: t.text, flex: 1 }]} numberOfLines={2}>{fileName(task)}</Text>
        {statusLabel ? (
          <Text style={[styles.badge, { color: isError ? t.danger : t.textMuted }]}>{statusLabel}</Text>
        ) : null}
      </View>
      <View style={[styles.progressBg, { backgroundColor: t.border }]}>
        {isFetchingMeta ? (
          <View style={[styles.progressFill, { backgroundColor: t.primary, width: '30%', opacity: 0.6 }]} />
        ) : (
          <View style={[styles.progressFill, { backgroundColor: isError ? t.danger : t.primary, width: `${Math.min(100, pct * 100)}%` }]} />
        )}
      </View>
      <View style={styles.taskMeta}>
        <Text style={[styles.metaText, { color: t.textMuted }]}>
          {isFetchingMeta ? '正在获取元数据…' : `${formatBytes(done)} / ${formatBytes(total)}`}
        </Text>
        {Number(task.downloadSpeed) > 0 ? <Text style={[styles.metaText, { color: t.textMuted }]}>{formatSpeed(task.downloadSpeed)}</Text> : null}
      </View>
      {isBt ? (
        <View style={styles.taskMeta}>
          <Text style={[styles.metaText, { color: t.textMuted }]}>
            {connections > 0 ? `连接 ${connections}` : null}
            {seeders > 0 ? ` · 做种 ${seeders}` : null}
            {downloaded > 0 && upload > 0 ? ` · 分享率 ${ratioPct}%` : null}
          </Text>
        </View>
      ) : null}
      {task.errorMessage ? (
        <Text style={[styles.errorText, { color: t.danger }]} numberOfLines={3}>{task.errorMessage}</Text>
      ) : null}
      <View style={styles.taskActions}>
        {isActive && !isPaused ? (
          <TouchableOpacity onPress={onPause} style={[styles.btn, { backgroundColor: t.border }]}><Text style={[styles.btnText, { color: t.text }]}>暂停</Text></TouchableOpacity>
        ) : isActive && isPaused ? (
          <TouchableOpacity onPress={onUnpause} style={[styles.btn, { backgroundColor: t.primary }]}><Text style={[styles.btnText, { color: '#fff' }]}>继续</Text></TouchableOpacity>
        ) : null}
        <TouchableOpacity onPress={onRemove} style={[styles.btn, { backgroundColor: t.border }]}><Text style={[styles.btnText, { color: t.text }]}>删除</Text></TouchableOpacity>
        {isError && !isBt ? (
          <TouchableOpacity onPress={onRetry} style={[styles.btn, { backgroundColor: t.primary }]}><Text style={[styles.btnText, { color: '#fff' }]}>重试</Text></TouchableOpacity>
        ) : isStopped ? null : (
          // 已停止/已完成的条目上 forceRemove 没有意义（aria2 只会报错），能做的只有把结果删掉
          <TouchableOpacity onPress={onForceRemove} style={[styles.btn, { backgroundColor: t.border }]}><Text style={[styles.btnText, { color: t.danger }]}>强制删除</Text></TouchableOpacity>
        )}
      </View>
    </View>
  )
}

interface SettingsScreenProps {
  visible: boolean
  onClose: () => void
  globalOption: Record<string, string>
  onSave: (opt: Record<string, string>) => Promise<boolean>
  t: any
}

function SettingsScreen({ visible, onClose, globalOption, onSave, t }: SettingsScreenProps) {
  const [maxOverallDl, setMaxOverallDl] = useState('')
  const [maxOverallUp, setMaxOverallUp] = useState('')
  const [maxDl, setMaxDl] = useState('')
  const [maxUp, setMaxUp] = useState('')
  const [concurrent, setConcurrent] = useState('')

  useEffect(() => {
    if (!visible) return
    setMaxOverallDl(globalOption['max-overall-download-limit'] || '')
    setMaxOverallUp(globalOption['max-overall-upload-limit'] || '')
    setMaxDl(globalOption['max-download-limit'] || '')
    setMaxUp(globalOption['max-upload-limit'] || '')
    setConcurrent(globalOption['max-concurrent-downloads'] || '')
  }, [visible, globalOption])

  const [saving, setSaving] = useState(false)

  const handleSave = async () => {
    setSaving(true)
    const opt: Record<string, string> = {}
    if (maxOverallDl.trim()) opt['max-overall-download-limit'] = String(parseSpeedToBytes(maxOverallDl) || 0)
    if (maxOverallUp.trim()) opt['max-overall-upload-limit'] = String(parseSpeedToBytes(maxOverallUp) || 0)
    if (maxDl.trim()) opt['max-download-limit'] = String(parseSpeedToBytes(maxDl) || 0)
    if (maxUp.trim()) opt['max-upload-limit'] = String(parseSpeedToBytes(maxUp) || 0)
    if (concurrent.trim()) opt['max-concurrent-downloads'] = concurrent.trim()
    const ok = await onSave(opt)
    setSaving(false)
    if (ok) onClose()
  }

  return (
    <FullScreenModal visible={visible} onClose={onClose} title="下载设置" t={t}>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: 18, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <Text style={[styles.fieldHint, { color: t.textMuted }]}>单位：K=KB/s · M=MB/s · G=GB/s（留空 = 不限）</Text>

        <Text style={[styles.fieldLabel, { color: t.textSecondary, marginTop: 6 }]}>全局下载限速</Text>
        <TextInput style={[styles.settingInput, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
          value={maxOverallDl} onChangeText={setMaxOverallDl}
          placeholder={globalOption['max-overall-download-limit'] ? bytesToHuman(Number(globalOption['max-overall-download-limit'])) : '不限'}
          placeholderTextColor={t.textMuted} autoCapitalize="none" />

        <Text style={[styles.fieldLabel, { color: t.textSecondary }]}>全局上传限速</Text>
        <TextInput style={[styles.settingInput, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
          value={maxOverallUp} onChangeText={setMaxOverallUp}
          placeholder={globalOption['max-overall-upload-limit'] ? bytesToHuman(Number(globalOption['max-overall-upload-limit'])) : '不限'}
          placeholderTextColor={t.textMuted} autoCapitalize="none" />

        <Text style={[styles.fieldLabel, { color: t.textSecondary }]}>单任务下载限速</Text>
        <TextInput style={[styles.settingInput, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
          value={maxDl} onChangeText={setMaxDl}
          placeholder={globalOption['max-download-limit'] ? bytesToHuman(Number(globalOption['max-download-limit'])) : '不限'}
          placeholderTextColor={t.textMuted} autoCapitalize="none" />

        <Text style={[styles.fieldLabel, { color: t.textSecondary }]}>单任务上传限速</Text>
        <TextInput style={[styles.settingInput, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
          value={maxUp} onChangeText={setMaxUp}
          placeholder={globalOption['max-upload-limit'] ? bytesToHuman(Number(globalOption['max-upload-limit'])) : '不限'}
          placeholderTextColor={t.textMuted} autoCapitalize="none" />

        <Text style={[styles.fieldLabel, { color: t.textSecondary }]}>最大并发下载数</Text>
        <TextInput style={[styles.settingInput, { backgroundColor: t.inputBg, borderColor: t.border, color: t.text }]}
          value={concurrent} onChangeText={setConcurrent}
          placeholder={globalOption['max-concurrent-downloads'] || '5'}
          placeholderTextColor={t.textMuted} keyboardType="number-pad" />

        <View style={styles.sheetActions}>
          <TouchableOpacity onPress={onClose}><Text style={[styles.actionText, { color: t.textMuted }]}>取消</Text></TouchableOpacity>
          <TouchableOpacity onPress={handleSave} disabled={saving}><Text style={[styles.actionText, { color: t.primary }]}>{saving ? '保存中…' : '保存'}</Text></TouchableOpacity>
        </View>
      </ScrollView>
      </KeyboardAvoidingView>
    </FullScreenModal>
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  title: { fontSize: 16, fontWeight: '600' },
  sub: { fontSize: 13, marginTop: 4, textAlign: 'center' },

  statRow: { flexDirection: 'row', paddingVertical: 8, paddingHorizontal: 4, borderBottomWidth: StyleSheet.hairlineWidth },
  stat: { flex: 1, alignItems: 'center' },
  statLabel: { fontSize: 11 },
  statValue: { fontSize: 13, fontWeight: '600', marginTop: 2 },

  tabRow: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  tab: { flex: 1, paddingVertical: 10, alignItems: 'center', borderBottomWidth: 2, borderBottomColor: 'transparent' },
  tabText: { fontSize: 13, fontWeight: '600' },

  errorBanner: { padding: 8, marginHorizontal: 12, marginTop: 8, borderRadius: 8 },

  taskCard: { padding: 12, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, marginBottom: 10 },
  taskHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 8 },
  taskName: { fontSize: 14, fontWeight: '600' },
  badge: { fontSize: 11, fontWeight: '700', marginLeft: 8 },
  progressBg: { height: 6, borderRadius: 3, overflow: 'hidden' },
  progressFill: { height: 6 },
  taskMeta: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 6, gap: 12 },
  metaText: { fontSize: 12 },
  errorText: { fontSize: 12, marginTop: 6, fontWeight: '500' },
  taskActions: { flexDirection: 'row', gap: 8, marginTop: 10 },
  btn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 6 },
  btnText: { fontSize: 12, fontWeight: '600' },

  footer: { paddingVertical: 16, alignItems: 'center' },
  footerText: { textAlign: 'center', paddingVertical: 14, fontSize: 12 },

  empty: { textAlign: 'center', marginTop: 32, fontSize: 13 },

  fab: { position: 'absolute', right: 20, bottom: 28, width: 52, height: 52, borderRadius: 26, justifyContent: 'center', alignItems: 'center', elevation: 4 },

  modalRoot: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: { borderTopLeftRadius: 22, borderTopRightRadius: 22, padding: 18, paddingBottom: 32 },
  sheetTitle: { fontSize: 16, fontWeight: '700', marginBottom: 12 },
  addInput: { borderWidth: 1, borderRadius: 10, padding: 12, minHeight: 120, fontSize: 13, textAlignVertical: 'top', fontFamily: 'monospace' },
  settingInput: { borderWidth: 1, borderRadius: 10, padding: 12, fontSize: 14, marginBottom: 8 },
  fieldLabel: { fontSize: 13, fontWeight: '600', marginBottom: 6 },
  fieldHint: { fontSize: 11, marginBottom: 10 },
  sheetActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 24, paddingTop: 16 },
  actionText: { fontSize: 14, fontWeight: '600' },
})