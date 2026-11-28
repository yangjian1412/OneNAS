import { useCallback, useEffect, useState, useRef } from 'react'
import { View, Text, TouchableOpacity, ScrollView, FlatList, ActivityIndicator, BackHandler, StyleSheet, Dimensions, Modal, Platform, StatusBar } from 'react-native'
import { useIsFocused } from '@react-navigation/native'
import { startActivityAsync } from 'expo-intent-launcher'
import { useJellyfinStore } from '@/stores/jellyfinStore'
import { useJellyfinPlaybackStore } from '@/stores/jellyfinPlaybackStore'
import { flushQueue, startAutoFlush, stopAutoFlush } from '@/lib/api/jellyfinPlaybackQueue'
import { getCached, setCached } from '@/lib/api/jellyfinCache'
import {
  jellyfinLogin,
  jellyfinGetLibraries,
  jellyfinGetResumeItems,
  jellyfinGetLibraryItems,
  jellyfinGetSeasons,
  jellyfinGetEpisodes,
  jellyfinGetStreamUrl,
  jellyfinGetSystemInfo,
  jellyfinSearch,
  jellyfinGetLiveTvInfo,
  jellyfinGetLiveTvChannels,
  jellyfinGetLiveTvStreamUrl,
} from '@/lib/api/jellyfin'
import type { ServiceConfig, JellyfinServerConfig, JellyfinLibrary, JellyfinItem, JellyfinSeason, JellyfinLiveTvChannel } from '@/types'
import { useTheme } from '@/lib/theme'
import Icon from '@/components/Icon'
import JellyfinHeader from '@/components/jellyfin/JellyfinHeader'
import JellyfinResumeRow from '@/components/jellyfin/JellyfinResumeRow'
import JellyfinLibraryGrid from '@/components/jellyfin/JellyfinLibraryGrid'
import JellyfinItemGrid from '@/components/jellyfin/JellyfinItemGrid'
import JellyfinEpisodeList from '@/components/jellyfin/JellyfinEpisodeList'
import JellyfinItemDetail from '@/components/jellyfin/JellyfinItemDetail'
import JellyfinDrawer from '@/components/jellyfin/JellyfinDrawer'
import JellyfinPoster from '@/components/jellyfin/JellyfinPoster'
import JellyfinPlayer from '@/components/jellyfin/JellyfinPlayer'
import CastRemotePage from '@/components/CastRemotePage'
import JellyfinServerSettings from '@/components/jellyfin/JellyfinServerSettings'
import JellyfinPlaybackSettings from '@/components/jellyfin/JellyfinPlaybackSettings'

type ViewType = 'home' | 'items' | 'episodes' | 'searchResults' | 'detail' | 'liveTv'

interface Props {
  service: ServiceConfig
  onRequestClose?: () => void
}

export default function JellyfinScreen({ service, onRequestClose }: Props) {
  const t = useTheme()
  const cacheNs = service.id
  const { server, user, libraries, resumeItems, setServer, setUser, setLibraries, setResumeItems } = useJellyfinStore()
  const prefsLoadFromStorage = useJellyfinPlaybackStore((s) => s.loadFromStorage)
  const prefs = useJellyfinPlaybackStore()

  useEffect(() => {
    void prefsLoadFromStorage()
  }, [prefsLoadFromStorage])

  useEffect(() => {
    if (!server) return
    startAutoFlush(() => server)
    void flushQueue(server)
    return () => stopAutoFlush()
  }, [server])

  const [view, setView] = useState<ViewType>('home')
  const [currentLibraryName, setCurrentLibraryName] = useState('')
  // currentItems 只归「库内列表 / 搜索结果」这一层所有。集列表必须单独一个 state：
  // 两者曾共用 currentItems，导致打开某季后集列表覆盖了剧集列表，从详情返回时
  // view 已切回 items 但数据还是那季的集，中间少一层、直接显示集列表。
  const [currentItems, setCurrentItems] = useState<JellyfinItem[]>([])
  const [currentEpisodes, setCurrentEpisodes] = useState<JellyfinItem[]>([])
  const [currentSeasons, setCurrentSeasons] = useState<JellyfinSeason[]>([])
  const [detailItem, setDetailItem] = useState<JellyfinItem | null>(null)
  const [detailSeriesId, setDetailSeriesId] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [playing, setPlaying] = useState<{ url: string; item: JellyfinItem } | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [showServerSettings, setShowServerSettings] = useState(false)
  const [showPlaybackSettings, setShowPlaybackSettings] = useState(false)
  const [serverVersion, setServerVersion] = useState('')
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sortBy, setSortBy] = useState('SortName')
  const [sortOrder, setSortOrder] = useState<'Ascending' | 'Descending'>('Ascending')
  const [showSortDropdown, setShowSortDropdown] = useState(false)
  const [currentParentId, setCurrentParentId] = useState<string | null>(null)
  const [currentCollectionType, setCurrentCollectionType] = useState<string | undefined>(undefined)
  const [liveTvChannels, setLiveTvChannels] = useState<JellyfinLiveTvChannel[]>([])
  const [liveTvLoading, setLiveTvLoading] = useState(false)
  const [liveTvError, setLiveTvError] = useState<string | null>(null)
  const [liveTvEnabled, setLiveTvEnabled] = useState<boolean | null>(null)
  const [liveTvLibraryId, setLiveTvLibraryId] = useState<string | null>(null)

  const SORT_OPTIONS = [
    { label: '名称', value: 'SortName', defaultDir: 'Ascending' as const },
    { label: '添加时间', value: 'DateCreated', defaultDir: 'Descending' as const },
    { label: '评分', value: 'CommunityRating', defaultDir: 'Descending' as const },
    { label: '上映时间', value: 'PremiereDate', defaultDir: 'Descending' as const },
  ]

  const loadServer = useCallback(async () => {
    if (useJellyfinStore.getState().serviceId !== service.id) {
      useJellyfinStore.getState().resetForService(service.id)
    }
    if (!service.url || !service.username || !service.password) {
      setError(`请先在设置中配置 ${service.type === 'emby' ? 'Emby' : 'Jellyfin'} 服务器地址和账号密码`)
      return
    }
    setError(null)

    // Read cache first for instant display
    const [cachedServer, cachedLibs, cachedResume] = await Promise.all([
      getCached<JellyfinServerConfig>(`${cacheNs}:serverInfo`),
      getCached<JellyfinLibrary[]>(`${cacheNs}:libraries`),
      getCached<JellyfinItem[]>(`${cacheNs}:resumeItems`),
    ])

    const hasCachedServer = cachedServer && cachedServer.url === service.url && cachedServer.username === service.username && cachedServer.userId && cachedServer.userName && cachedServer.accessToken
    if (hasCachedServer) {
      setServer(cachedServer)
      setUser({ Id: cachedServer.userId!, Name: cachedServer.userName! })
      if (cachedLibs) setLibraries(cachedLibs)
      if (cachedResume) setResumeItems(cachedResume)
      setLoading(false)
    } else {
      setServer(null)
      setLoading(true)
    }

    // Background login + fresh data
    const result = await jellyfinLogin(service.url, service.username, service.password)
    if (!result.ok || !result.server) {
      if (!hasCachedServer) {
        setError(result.error ?? '登录失败')
        setLoading(false)
      }
      return
    }

    setServer(result.server)
    setUser({ Id: result.server.userId!, Name: result.server.userName! })
    await setCached(`${cacheNs}:serverInfo`, result.server, 86400000)

    const [libs, resume, sys] = await Promise.all([
      jellyfinGetLibraries(result.server),
      jellyfinGetResumeItems(result.server),
      jellyfinGetSystemInfo(result.server),
    ])
    if (libs.ok) { setLibraries(libs.libraries ?? []); await setCached(`${cacheNs}:libraries`, libs.libraries ?? [], 300000) }
    if (resume.ok) { setResumeItems(resume.items ?? []); await setCached(`${cacheNs}:resumeItems`, resume.items ?? [], 30000) }
    if (sys.ok && sys.version) setServerVersion(sys.version)

    // Live TV capability probe — non-blocking, gracefully degrades to "no live tv"
    jellyfinGetLiveTvInfo(result.server).then((info) => {
      if (info.ok) setLiveTvEnabled(info.enabled)
    })

    setLoading(false)
  }, [service, setServer, setUser, setLibraries, setResumeItems])

  const isFocused = useIsFocused()
  // 进入主界面（tab 聚焦）时强制重读 — 让"继续观看"反映最新服务端进度
  useEffect(() => { if (isFocused) void loadServer() }, [isFocused, loadServer])

  const viewRef = useRef(view)
  const drawerOpenRef = useRef(drawerOpen)
  const showServerSettingsRef = useRef(showServerSettings)
  const showPlaybackSettingsRef = useRef(showPlaybackSettings)
  viewRef.current = view
  drawerOpenRef.current = drawerOpen
  showServerSettingsRef.current = showServerSettings
  showPlaybackSettingsRef.current = showPlaybackSettings

  const prevViewRef = useRef<ViewType>('home')
  useEffect(() => {
    if (view === 'items' || view === 'searchResults') {
      prevViewRef.current = view
    }
  }, [view])

  const goBack = useCallback(() => {
    const v = viewRef.current
    if (v === 'detail') { setView(prevViewRef.current); setDetailItem(null); setDetailSeriesId(null) }
    else if (v === 'episodes') { setView('detail'); setCurrentEpisodes([]); setCurrentSeasons([]) }
    else if (v === 'items' || v === 'searchResults') { setView('home'); setCurrentItems([]); setSearchQuery('') }
    else if (v === 'liveTv') { setView('home'); setLiveTvChannels([]) }
  }, [])

  // Expose a back handler that ServiceScreen can use via useFocusEffect.
  // Returns true if the event was consumed (handled internally),
  // returns false to let the navigator handle it (i.e. switch tabs).
  const handleHardwareBack = useCallback((): boolean => {
    if (drawerOpenRef.current) { setDrawerOpen(false); return true }
    if (showServerSettingsRef.current) { setShowServerSettings(false); return true }
    if (showPlaybackSettingsRef.current) { setShowPlaybackSettings(false); return true }
    const v = viewRef.current
    if (v !== 'home') {
      goBack()
      return true
    }
    if (onRequestClose) { onRequestClose(); return true }
    return false
  }, [view, goBack, onRequestClose])

  useEffect(() => {
    const handler = BackHandler.addEventListener('hardwareBackPress', handleHardwareBack)
    return () => handler.remove()
  }, [handleHardwareBack])

  const handleLibraryPress = async (lib: JellyfinLibrary) => {
    if (!server) return
    if ((lib.CollectionType ?? '').toLowerCase() === 'livetv') {
      void loadLiveTvChannels(lib)
      return
    }
    setCurrentLibraryName(lib.Name)
    setCurrentParentId(lib.ItemId)
    setCurrentCollectionType(lib.CollectionType)
    const defaultSortBy = 'SortName'
    const defaultSortOrder: 'Ascending' = 'Ascending'
    setSortBy(defaultSortBy)
    setSortOrder(defaultSortOrder)
    setView('items')
    setLoading(true)
    setHasMore(false)

    const cacheKey = `libItems:${cacheNs}:${lib.ItemId}`
    const cached = await getCached<{ items: JellyfinItem[]; totalRecordCount?: number }>(cacheKey)
    if (cached) {
      setCurrentItems(cached.items ?? [])
      const total = cached.totalRecordCount ?? 0
      setHasMore((cached.items ?? []).length < total)
      setLoading(false)
    }

    const result = await jellyfinGetLibraryItems(server, lib.ItemId, lib.CollectionType, 50, defaultSortBy, defaultSortOrder, 0)
    if (result.ok) {
      const items = result.items ?? []
      const total = result.totalRecordCount ?? 0
      setCurrentItems(items)
      setHasMore(items.length < total)
      await setCached(cacheKey, { items, totalRecordCount: total }, 60000)
    }
    setLoading(false)
  }

  const loadLiveTvChannels = async (lib: JellyfinLibrary) => {
    if (!server) return
    setCurrentLibraryName(lib.Name)
    setCurrentParentId(lib.ItemId)
    setCurrentCollectionType('livetv')
    setLiveTvLibraryId(lib.ItemId)
    setView('liveTv')
    setLiveTvLoading(true)
    setLiveTvError(null)
    const cacheKey = `liveTvChannels:${cacheNs}:${lib.ItemId}`
    const cached = await getCached<JellyfinLiveTvChannel[]>(cacheKey)
    if (cached && cached.length > 0) setLiveTvChannels(cached)
    try {
      const result = await jellyfinGetLiveTvChannels(server, lib.ItemId)
      if (result.ok) {
        const list = result.channels ?? []
        setLiveTvChannels(list)
        await setCached(cacheKey, list, 60000)
        if (list.length > 0) setLiveTvEnabled(true)
      } else {
        setLiveTvError(result.error ?? '无法获取直播频道')
      }
    } catch (e: any) {
      setLiveTvError(e?.message ?? String(e))
    }
    setLiveTvLoading(false)
  }

  const handleLiveTvChannelPress = async (channel: JellyfinLiveTvChannel) => {
    if (!server) return
    setLoading(true)
    setError(null)
    try {
      const result = await jellyfinGetLiveTvStreamUrl(server, channel.Id)
      if (!result.ok || !result.url) {
        setError(result.error ?? '无法获取直播频道播放地址')
        setLoading(false)
        return
      }
      const url = result.url
      if (prefs.useExternalPlayer) {
        try {
          await startActivityAsync('android.intent.action.VIEW', { data: url, type: 'video/*' })
        } catch (e: any) {
          setError(`外部播放器启动失败: ${e?.message ?? e}`)
        }
      } else {
        // Reuse JellyfinPlayer by wrapping the channel as a JellyfinItem stub so the
        // existing player props (title / backdrop / cover) keep working without
        // adding a new player entry point.
        const stubItem: JellyfinItem = {
          Id: channel.Id,
          Name: channel.Name,
          Type: 'Movie',
          Overview: '直播频道',
        }
        setPlaying({ url, item: stubItem })
      }
    } catch (e: any) {
      setError(e?.message ?? String(e))
    }
    setLoading(false)
  }

  const handleItemPress = async (item: JellyfinItem) => {
    if (!server) return
    if (item.Type === 'Movie' || item.Type === 'Series') {
      setDetailItem(item)
      setDetailSeriesId(item.SeriesId ?? item.Id)
      setView('detail')
    } else if (item.Type === 'Episode') {
      setLoading(true)
      setError(null)
      const stream = await jellyfinGetStreamUrl(server, item.Id)
      setLoading(false)
      if (stream.ok && stream.url) {
        if (prefs.useExternalPlayer) {
          try {
            await startActivityAsync('android.intent.action.VIEW', { data: stream.url, type: 'video/*' })
          } catch (e: any) {
            setError(`外部播放器启动失败: ${e?.message ?? e}`)
          }
        } else {
          setPlaying({ url: stream.url, item })
        }
      } else {
        setError(stream.error || '无法获取播放地址')
      }
    } else if (item.Type === 'Folder') {
      setCurrentParentId(item.Id)
      setCurrentCollectionType(undefined)
      const defaultSortBy = 'SortName'
      const defaultSortOrder: 'Ascending' = 'Ascending'
      setSortBy(defaultSortBy)
      setSortOrder(defaultSortOrder)
      setCurrentLibraryName(item.Name)
      setView('items')
      setLoading(true)
      setHasMore(false)

      const folderCacheKey = `libItems:${cacheNs}:${item.Id}`
      const cachedItems = await getCached<{ items: JellyfinItem[]; totalRecordCount?: number }>(folderCacheKey)
      if (cachedItems) {
        setCurrentItems(cachedItems.items ?? [])
        const total = cachedItems.totalRecordCount ?? 0
        setHasMore((cachedItems.items ?? []).length < total)
        setLoading(false)
      }

      const result = await jellyfinGetLibraryItems(server, item.Id, undefined, 50, defaultSortBy, defaultSortOrder, 0)
      if (result.ok) {
        const items = result.items ?? []
        const total = result.totalRecordCount ?? 0
        setCurrentItems(items)
        setHasMore(items.length < total)
        await setCached(folderCacheKey, { items, totalRecordCount: total }, 60000)
      }
      setLoading(false)
    }
  }

  const handleSortFieldChange = (value: string) => {
    if (!currentParentId || !server) return
    setSortBy(value)
    const dir = SORT_OPTIONS.find((o) => o.value === value)?.defaultDir || 'Ascending'
    setSortOrder(dir)
    setShowSortDropdown(false)
    setLoading(true)
    setHasMore(false)
    jellyfinGetLibraryItems(server, currentParentId, currentCollectionType, 50, value, dir, 0).then((r) => {
      if (r.ok) {
        const items = r.items ?? []
        const total = r.totalRecordCount ?? 0
        setCurrentItems(items)
        setHasMore(items.length < total)
      }
      setLoading(false)
    })
  }

  const handleToggleSortOrder = () => {
    if (!currentParentId || !server) return
    const newOrder = sortOrder === 'Ascending' ? 'Descending' : 'Ascending'
    setSortOrder(newOrder)
    setLoading(true)
    setHasMore(false)
    jellyfinGetLibraryItems(server, currentParentId, currentCollectionType, 50, sortBy, newOrder, 0).then((r) => {
      if (r.ok) {
        const items = r.items ?? []
        const total = r.totalRecordCount ?? 0
        setCurrentItems(items)
        setHasMore(items.length < total)
      }
      setLoading(false)
    })
  }

  const loadMore = useCallback(async () => {
    if (!server || !currentParentId || loadingMore || !hasMore) return
    const startIndex = currentItems.length
    setLoadingMore(true)
    const result = await jellyfinGetLibraryItems(server, currentParentId, currentCollectionType, 50, sortBy, sortOrder, startIndex)
    if (result.ok) {
      const newItems = result.items ?? []
      const total = result.totalRecordCount ?? 0
      setCurrentItems((prev) => [...prev, ...newItems])
      setHasMore(startIndex + newItems.length < total)
    }
    setLoadingMore(false)
  }, [server, currentParentId, currentCollectionType, sortBy, sortOrder, loadingMore, hasMore, currentItems.length])

  const handlePlay = async (item: JellyfinItem) => {
    if (!server) return
    if (item.Type !== 'Movie' && item.Type !== 'Episode') return
    setLoading(true)
    setError(null)
    const stream = await jellyfinGetStreamUrl(server, item.Id)
    setLoading(false)
    if (stream.ok && stream.url) {
      if (prefs.useExternalPlayer) {
        try {
          await startActivityAsync('android.intent.action.VIEW', { data: stream.url, type: 'video/*' })
        } catch (e: any) {
          setError(`外部播放器启动失败: ${e?.message ?? e}`)
        }
      } else {
        setPlaying({ url: stream.url, item })
      }
    } else {
      setError(stream.error || '无法获取播放地址')
    }
  }

  const handleSeasonPress = async (seasonId: string, seasonNumber: number) => {
    if (!server || !detailSeriesId) return
    setLoading(true)

    const cacheKey = `episodes:${cacheNs}:${detailSeriesId}:${seasonId}`
    const cached = await getCached<JellyfinItem[]>(cacheKey)
    if (cached) {
      setCurrentEpisodes(cached)
      setCurrentSeasons([{ Id: seasonId, Name: `第 ${seasonNumber} 季`, SeasonNumber: seasonNumber, SeriesId: detailSeriesId } as JellyfinSeason])
      setView('episodes')
      setLoading(false)
    }

    const result = await jellyfinGetEpisodes(server, detailSeriesId, seasonId)
    if (result.ok) {
      setCurrentEpisodes(result.episodes ?? [])
      await setCached(cacheKey, result.episodes ?? [], 300000)
      setCurrentSeasons([{ Id: seasonId, Name: `第 ${seasonNumber} 季`, SeasonNumber: seasonNumber, SeriesId: detailSeriesId } as JellyfinSeason])
      setView('episodes')
    } else if (!cached) {
      setError(result.error || '无法获取剧集')
    }
    setLoading(false)
  }

  const handleSearch = async () => {
    if (!server || !searchQuery.trim()) return
    setLoading(true)
    const result = await jellyfinSearch(server, searchQuery.trim())
    setLoading(false)
    if (result.ok) {
      setCurrentItems(result.results ?? [])
      setView('searchResults')
    }
  }

  const handleClearSearch = () => {
    setSearchQuery('')
    if (view === 'searchResults') {
      setView('home')
      setCurrentItems([])
    }
  }

  if (!server) {
    if (loading) {
      return (
        <View style={[styles.center, { backgroundColor: t.bg }]}>
          <ActivityIndicator size="large" color={t.primary} />
          <Text style={[styles.loadingText, { color: t.textMuted }]}>正在连接 Jellyfin...</Text>
        </View>
      )
    }
    if (error) {
      return (
        <View style={[styles.center, { backgroundColor: t.bg }]}>
          <Icon name="alertCircle" size={48} color={t.primary} />
          <Text style={[styles.errorText, { color: t.text }]}>{error}</Text>
          <TouchableOpacity style={[styles.retryBtn, { backgroundColor: t.primary }]} onPress={loadServer}>
            <Text style={styles.retryBtnText}>重试</Text>
          </TouchableOpacity>
        </View>
      )
    }
    // Initial mount — always show loading until loadServer sets a server
    return (
      <View style={[styles.center, { backgroundColor: t.bg }]}>
        <ActivityIndicator size="large" color={t.primary} />
        <Text style={[styles.loadingText, { color: t.textMuted }]}>正在连接 Jellyfin...</Text>
      </View>
    )
  }

  return (
    <View style={[styles.screen, { backgroundColor: t.bg }]}>
      <JellyfinHeader
        onMenuPress={() => setDrawerOpen(true)}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onSubmitSearch={handleSearch}
        onClearSearch={handleClearSearch}
        showBack={view !== 'home'}
        onBackPress={goBack}
      />

      {error && server && (
        <View style={[styles.errorBanner, { backgroundColor: t.warning + '22' }]}>
          <Text style={[styles.errorBannerText, { color: t.warning }]}>{error}</Text>
        </View>
      )}

      {view === 'home' && (
        <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
          <JellyfinResumeRow server={server!} items={resumeItems} onItemPress={handleItemPress} />
          <JellyfinLibraryGrid server={server!} libraries={libraries} onLibraryPress={handleLibraryPress} />
        </ScrollView>
      )}

      {view === 'liveTv' && (
        <View style={styles.listSection}>
          <View style={styles.listTitleRow}>
            <Text style={[styles.listTitle, { color: t.text }]}>{currentLibraryName}</Text>
            <Text style={{ color: t.textMuted, fontSize: 12 }}>
              {liveTvChannels.length > 0 ? `${liveTvChannels.length} 个频道` : ''}
            </Text>
          </View>
          {liveTvLoading && liveTvChannels.length === 0 ? (
            <ActivityIndicator size="small" color={t.primary} style={{ marginTop: 20 }} />
          ) : liveTvError && liveTvChannels.length === 0 ? (
            <View style={{ paddingHorizontal: 24, paddingTop: 32, alignItems: 'center' }}>
              <Icon name="alertCircle" size={36} color={t.warning} />
              <Text style={[styles.emptyText, { color: t.text, marginTop: 12, textAlign: 'center' }]}>
                {liveTvError}
              </Text>
              <TouchableOpacity
                style={[styles.retryBtn, { backgroundColor: t.primary }]}
                onPress={() => {
                  if (liveTvLibraryId) {
                    const lib = libraries.find((l) => l.ItemId === liveTvLibraryId)
                    if (lib) void loadLiveTvChannels(lib)
                  }
                }}
              >
                <Text style={styles.retryBtnText}>重试</Text>
              </TouchableOpacity>
            </View>
          ) : liveTvChannels.length === 0 ? (
            <Text style={[styles.emptyText, { color: t.textMuted }]}>暂无直播频道</Text>
          ) : (
            <FlatList
              data={liveTvChannels}
              keyExtractor={(c) => c.Id}
              contentContainerStyle={{ paddingBottom: 32 }}
              renderItem={({ item }) => (
                <TouchableOpacity
                  activeOpacity={0.7}
                  onPress={() => void handleLiveTvChannelPress(item)}
                  style={[styles.liveTvRow, { borderBottomColor: t.border }]}
                >
                  <View style={[styles.liveTvNumber, { backgroundColor: t.primary }]}>
                    <Text style={styles.liveTvNumberText} numberOfLines={1}>{item.Number ?? ''}</Text>
                  </View>
                  <View style={[styles.liveTvLogoWrap, { backgroundColor: t.border }]}>
                    <JellyfinPoster
                      server={server!}
                      itemId={item.Id}
                      imageTags={item.ImageTags}
                      imageType="Primary"
                      width={64}
                      aspectRatio={1}
                    />
                  </View>
                  <View style={{ flex: 1, marginLeft: 12 }}>
                    <Text style={[styles.liveTvName, { color: t.text }]} numberOfLines={1}>{item.Name}</Text>
                    <Text style={[styles.liveTvType, { color: t.textMuted }]} numberOfLines={1}>
                      {item.ChannelType === 'RadioChannel' ? '电台' : '直播'}
                    </Text>
                  </View>
                  <Icon name="play" size={20} color={t.primary} />
                </TouchableOpacity>
              )}
            />
          )}
        </View>
      )}

      {(view === 'items' || view === 'searchResults') && (
        <View style={styles.listSection}>
          <View style={styles.listTitleRow}>
            <Text style={[styles.listTitle, { color: t.text }]}>
              {view === 'searchResults' ? '搜索结果' : currentLibraryName}
            </Text>
            {view === 'items' && (
              <View style={styles.sortRow}>
                <TouchableOpacity onPress={() => setShowSortDropdown(true)} activeOpacity={0.7}>
                  <Text style={[styles.sortFieldText, { color: t.primary }]}>
                    {SORT_OPTIONS.find((o) => o.value === sortBy)?.label || '名称'}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={handleToggleSortOrder} style={styles.sortArrowBtn}>
                  <Icon name="chevronUp" size={14} color={sortOrder === 'Ascending' ? t.primary : t.textMuted} />
                </TouchableOpacity>
                <TouchableOpacity onPress={handleToggleSortOrder} style={styles.sortArrowBtn}>
                  <Icon name="chevronDown" size={14} color={sortOrder === 'Descending' ? t.primary : t.textMuted} />
                </TouchableOpacity>
              </View>
            )}
          </View>
          {loading ? (
            <ActivityIndicator size="small" color={t.primary} style={{ marginTop: 20 }} />
          ) : (
            <JellyfinItemGrid server={server!} items={currentItems} onItemPress={handleItemPress} onEndReached={loadMore} loadingMore={loadingMore} hasMore={hasMore} />
          )}
        </View>
      )}
      {showSortDropdown && (
        <Modal transparent animationType="fade" onRequestClose={() => setShowSortDropdown(false)}>
          <TouchableOpacity style={styles.sortOverlay} activeOpacity={1} onPress={() => setShowSortDropdown(false)}>
            <View style={{ marginTop: Platform.OS === 'android' ? (StatusBar.currentHeight ?? 24) + 44 : 44, marginRight: 16, alignSelf: 'flex-end' }}>
              <View style={[styles.sortDropdown, { backgroundColor: t.card, borderColor: t.border }]}>
                {SORT_OPTIONS.map((opt) => (
                  <TouchableOpacity
                    key={opt.value}
                    style={[styles.sortOption, { borderBottomColor: t.border }]}
                    onPress={() => handleSortFieldChange(opt.value)}
                    activeOpacity={0.7}
                  >
                    <Text style={[styles.sortOptionText, { color: t.text }]}>{opt.label}</Text>
                    {sortBy === opt.value && (
                      <Icon name="check" size={14} color={t.primary} />
                    )}
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          </TouchableOpacity>
        </Modal>
      )}

      {view === 'episodes' && (
        <View style={styles.listSection}>
          <Text style={[styles.listTitle, { color: t.text, paddingHorizontal: 16 }]}>
            {currentSeasons[0]?.Name || '剧集'}
          </Text>
          {loading ? (
            <ActivityIndicator size="small" color={t.primary} style={{ marginTop: 20 }} />
          ) : (
            <JellyfinEpisodeList server={server!} episodes={currentEpisodes} onEpisodePress={handleItemPress} />
          )}
        </View>
      )}

      {view === 'detail' && detailItem && server && (
        <JellyfinItemDetail
          server={server}
          cacheNs={cacheNs}
          item={detailItem}
          onPlay={handlePlay}
          onSeasonPress={handleSeasonPress}
          onBack={goBack}
        />
      )}

      <JellyfinDrawer
        visible={drawerOpen}
        server={server}
        serverVersion={serverVersion}
        onClose={() => setDrawerOpen(false)}
        onServerSettings={() => setShowServerSettings(true)}
        onPlaybackSettings={() => setShowPlaybackSettings(true)}
      />

        <JellyfinServerSettings visible={showServerSettings} onClose={() => setShowServerSettings(false)} />

      <JellyfinPlaybackSettings visible={showPlaybackSettings} onClose={() => setShowPlaybackSettings(false)} />

      {playing && (
        <JellyfinPlayer
          visible
          url={playing.url}
          item={playing.item}
          server={server!}
          onClose={() => setPlaying(null)}
        />
      )}

      {(
        <CastRemotePage onClose={() => setPlaying(null)} />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  loadingText: { marginTop: 12, fontSize: 14 },
  errorText: { marginTop: 12, fontSize: 14, textAlign: 'center' },
  retryBtn: { marginTop: 16, borderRadius: 8, paddingHorizontal: 24, paddingVertical: 10 },
  retryBtnText: { color: '#fff', fontSize: 15, fontWeight: '600' },
  errorBanner: { paddingHorizontal: 12, paddingVertical: 8 },
  errorBannerText: { fontSize: 13, textAlign: 'center' },
  scroll: { flex: 1 },
  scrollContent: { paddingTop: 12, paddingBottom: 32 },
  listSection: { flex: 1 },
  listTitleRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16,
  },
  listTitle: { fontSize: 17, fontWeight: '700', marginVertical: 10 },
  sortRow: { flexDirection: 'row', alignItems: 'center' },
  sortFieldText: { fontSize: 13, fontWeight: '600', marginRight: 2 },
  sortArrowBtn: { padding: 4 },
  sortOverlay: { flex: 1 },
  sortDropdown: {
    borderRadius: 10, borderWidth: 1, overflow: 'hidden',
    minWidth: 120, elevation: 8,
    shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.15, shadowRadius: 8,
  },
  sortOption: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingVertical: 10, paddingHorizontal: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sortOptionText: { fontSize: 14, fontWeight: '500' },
  gridContent: { paddingBottom: 32 },
  gridRow: { paddingHorizontal: 8 },
  gridItem: { flex: 1, paddingHorizontal: 4 },
  emptyText: { textAlign: 'center', marginTop: 32, fontSize: 14 },
  seasonsGrid: { flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12, gap: 12 },
  seasonCard: { },
  seasonTitle: { fontSize: 13, fontWeight: '500', marginTop: 6, textAlign: 'center' },
  episodeRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, paddingHorizontal: 12 },
  episodePoster: { width: 140, height: 79, borderRadius: 6, justifyContent: 'center', alignItems: 'center', overflow: 'hidden' },
  episodeInfo: { flex: 1, marginLeft: 10 },
  episodeName: { fontSize: 14, fontWeight: '500' },
  episodeMeta: { fontSize: 11, marginTop: 2 },
  episodeListContent: { paddingBottom: 32 },
  liveTvRow: {
    flexDirection: 'row', alignItems: 'center',
    paddingVertical: 10, paddingHorizontal: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  liveTvNumber: {
    width: 48, height: 48, borderRadius: 8,
    alignItems: 'center', justifyContent: 'center',
    marginRight: 10,
  },
  liveTvNumberText: { color: '#fff', fontSize: 14, fontWeight: '700' },
  liveTvLogoWrap: { width: 48, height: 48, borderRadius: 8, overflow: 'hidden' },
  liveTvName: { fontSize: 15, fontWeight: '600' },
  liveTvType: { fontSize: 11, marginTop: 2 },
})
