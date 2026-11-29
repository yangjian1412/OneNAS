import { useEffect, useMemo, useRef, useState } from 'react'
import {
  View, Text, Image, TouchableOpacity, StyleSheet, Animated, ScrollView, FlatList, Modal,
} from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { useNavidromePlayerStore } from '@/stores/navidromePlayerStore'
import { useTheme } from '@/lib/theme'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useLyrics, findCurrentLine } from './useLyrics'
import {
  togglePlay, next, prev, seekTo, getServer,
} from '@/lib/audioController'
import { useImmersive } from '@/lib/immersive'
import { useLayout } from '@/lib/useLayout'
import { navidromeGetCoverArtUrl, navidromeStar, navidromeUnstar } from '@/lib/api/navidrome'
import Icon from '@/components/Icon'
import NavidromeQueueSheet from './NavidromeQueueSheet'
import { MoreButton } from './navidromeRowIcons'
import type { NavidromeSong, NavidromeServerConfig } from '@/types'


interface Props {
  visible: boolean
  onClose: () => void
  server: NavidromeServerConfig | null
  onSongMorePress?: (song: NavidromeSong) => void
  onQueueSongMorePress?: (song: NavidromeSong) => void
}

type Panel = 'cover' | 'lyrics' | 'queue'

// 歌词一行的可见高度 = lineHeight + 行内上下 padding。长句会折行，所以这只是单行时的
// 高度，用来估算「让首行/末行也能居中」所需的上下留白，不用于计算滚动位置。
const LYRIC_LINE_HEIGHT = 36
const LYRIC_ROW_PADDING = 2

function formatTime(s: number): string {
  if (!s || s <= 0) return '0:00'
  const total = Math.floor(s)
  const m = Math.floor(total / 60)
  const sec = total % 60
  return `${m}:${sec.toString().padStart(2, '0')}`
}

export default function NavidromeFullPlayer({ visible, onClose, server, onSongMorePress, onQueueSongMorePress }: Props) {
  const t = useTheme()
  const insets = useSafeAreaInsets()
  useImmersive(visible)
  // 响应式：面板滑动距离、封面尺寸、手势阈值都跟随真实窗口
  const { width: SCREEN_W, height: SCREEN_H } = useLayout()
  const COVER_SIZE = Math.max(120, Math.min(SCREEN_W - 64, Math.round(SCREEN_H * 0.34)))
  const queue = useNavidromePlayerStore((s) => s.queue)
  const currentIndex = useNavidromePlayerStore((s) => s.currentIndex)
  const isPlaying = useNavidromePlayerStore((s) => s.isPlaying)
  const currentTime = useNavidromePlayerStore((s) => s.currentTime)
  const duration = useNavidromePlayerStore((s) => s.duration)
  const playMode = useNavidromePlayerStore((s) => s.playMode)
  const isReady = useNavidromePlayerStore((s) => s.isReady)
  const playbackError = useNavidromePlayerStore((s) => s.playbackError)
  const cyclePlayMode = useNavidromePlayerStore((s) => s.cyclePlayMode)
  const song = queue[currentIndex]
  const setIsScrubbing = useNavidromePlayerStore((s) => s.setIsScrubbing)

  const [panel, setPanel] = useState<Panel>('cover')
  const [queueVisible, setQueueVisible] = useState(false)
  const [starred, setStarred] = useState(false)
  const [trackWidth, setTrackWidth] = useState(0)
  const [scrubPct, setScrubPct] = useState<number | null>(null)

  const lyricsData = useLyrics(server, song ?? null)

  const slideAnim = useRef(new Animated.Value(SCREEN_H)).current
  const panelAnim = useRef(new Animated.Value(0)).current
  const panelVirtualRef = useRef(0)
  const panelAnimSeqRef = useRef(0)

  useEffect(() => {
    Animated.spring(slideAnim, {
      toValue: visible ? 0 : SCREEN_H,
      useNativeDriver: true,
      damping: 22,
      stiffness: 220,
    }).start()
    if (!visible) setPanel('cover')
  }, [visible])

  useEffect(() => {
    setStarred(!!song?.starred)
  }, [song?.id])

  useEffect(() => {
    const target = panel === 'cover' ? 0 : panel === 'lyrics' ? 1 : 2
    let cur = panelVirtualRef.current
    if (cur >= 3 || cur < 0) {
      panelAnim.stopAnimation()
      cur += cur >= 3 ? -3 : 3
      panelVirtualRef.current = cur
      panelAnim.setValue(cur)
    }
    if (target === cur) return
    let delta = (target - cur + 3) % 3
    if (delta === 2) delta = -1
    const next = cur + delta
    panelVirtualRef.current = next
    const seq = ++panelAnimSeqRef.current
    Animated.timing(panelAnim, {
      toValue: next,
      duration: 240,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (!finished || seq !== panelAnimSeqRef.current) return
      let v = panelVirtualRef.current
      if (v >= 3) v -= 3
      else if (v < 0) v += 3
      panelVirtualRef.current = v
      panelAnim.setValue(v)
    })
  }, [panel])

  const cover = server && song ? navidromeGetCoverArtUrl(server, song.coverArt, 600) : undefined
  const coverSmall = server && song ? navidromeGetCoverArtUrl(server, song.coverArt, 160) : undefined

  const swipeGesture = useMemo(() => {
    // Horizontal swipe cycles the three panels; vertical swipes are left to the inner
    // lyrics ScrollView / queue FlatList so their content scrolls.
    const order: Panel[] = ['cover', 'lyrics', 'queue']
    return Gesture.Pan()
      .activeOffsetX([-12, 12])
      .runOnJS(true)
      .onEnd((e) => {
        if (e.translationX < -60 && e.velocityX < -0.3) {
          const i = order.indexOf(panel)
          setPanel(order[(i + 1) % order.length])
        } else if (e.translationX > 60 && e.velocityX > 0.3) {
          const i = order.indexOf(panel)
          setPanel(order[(i + order.length - 1) % order.length])
        }
      })
  }, [panel])

  const scrubTargetRef = useRef(0)

  const seekGesture = useMemo(() => {
    const clampPct = (x: number) => Math.max(0, Math.min(1, x / trackWidth))
    const pan = Gesture.Pan()
      .activeOffsetX([-8, 8])
      .runOnJS(true)
      .onStart(() => {
        setIsScrubbing(true)
        scrubTargetRef.current = useNavidromePlayerStore.getState().currentTime
      })
      .onUpdate((e) => {
        if (trackWidth <= 0 || duration <= 0) return
        const pct = clampPct(e.x)
        scrubTargetRef.current = pct * duration
        setScrubPct(pct)
      })
      .onFinalize(() => {
        if (duration > 0) seekTo(scrubTargetRef.current)
        setIsScrubbing(false)
        setScrubPct(null)
      })
    const tap = Gesture.Tap()
      .runOnJS(true)
      .onEnd((e) => {
        if (trackWidth <= 0 || duration <= 0) return
        seekTo(clampPct(e.x) * duration)
      })
    return Gesture.Race(pan, tap)
  }, [trackWidth, duration])

  const ratio = duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0
  const fillPct = (scrubPct ?? ratio) * 100

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Animated.View style={[styles.container, { backgroundColor: t.bg, transform: [{ translateY: slideAnim }] }]}>
        {!song || queue.length === 0 ? (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ color: t.textMuted }}>队列为空</Text>
          </View>
        ) : (
        <GestureHandlerRootView style={{ flex: 1 }}>
          <GestureDetector gesture={swipeGesture}>
            <View style={{ flex: 1 }}>
              <View style={styles.header}>
                <View style={styles.headerSide}>
                  <TouchableOpacity onPress={onClose} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }} style={styles.headerBtn}>
                    <Icon name="expandMore" size={26} color={t.text} style={{ transform: [{ rotate: '180deg' }] }} />
                  </TouchableOpacity>
                </View>
                <View style={styles.headerCenter}>
                  <Text style={{ color: t.textMuted, fontSize: 11, textTransform: 'uppercase', letterSpacing: 1 }}>
                    {panel === 'lyrics' ? '歌词' : panel === 'queue' ? '队列' : '正在播放'}
                  </Text>
                </View>
                <View style={styles.headerSide}>
                  {onSongMorePress ? (
                    <View style={styles.headerBtn}>
                      <MoreButton onPress={() => onSongMorePress(song)} size={32} />
                    </View>
                  ) : null}
                  <TouchableOpacity
                    onPress={async () => {
                      if (!server) return
                      if (starred) {
                        await navidromeUnstar(server, { id: song.id })
                        setStarred(false)
                      } else {
                        await navidromeStar(server, { id: song.id })
                        setStarred(true)
                      }
                    }}
                    hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                    style={styles.headerBtn}
                  >
                    <Icon name={starred ? 'favorite' : 'favoriteBorder'} size={22} color={starred ? t.primary : t.textMuted} />
                  </TouchableOpacity>
                </View>
              </View>

              <View style={{ flex: 1 }}>
                <Animated.View
                  style={{
                    flex: 1,
                    position: 'absolute', left: 0, right: 0, top: 0, bottom: 0,
                    opacity: panelAnim.interpolate({
                      inputRange: [-1, 0, 1, 2, 3],
                      outputRange: [0, 1, 0, 0, 1],
                    }),
                    transform: [{
                      translateX: panelAnim.interpolate({
                        inputRange: [-1, 0, 1, 2, 2.0001, 3],
                        outputRange: [SCREEN_W, 0, -SCREEN_W, -SCREEN_W * 2, SCREEN_W, 0],
                      }),
                    }],
                  }}
                  pointerEvents={panel === 'cover' ? 'auto' : 'none'}
                >
                  <View style={styles.coverArea}>
                    <View style={[styles.coverFrame, { width: COVER_SIZE, height: COVER_SIZE, backgroundColor: t.border, shadowColor: '#000' }]}>
                      {cover ? (
                        <Image source={{ uri: cover }} style={styles.cover} resizeMode="cover" />
                      ) : (
                        <View style={[styles.cover, { backgroundColor: t.primary, alignItems: 'center', justifyContent: 'center' }]}>
                          <Icon name="music" size={80} color="#fff" />
                        </View>
                      )}
                    </View>
                    <Text style={[styles.title, { color: t.text }]} numberOfLines={2}>{song.title}</Text>
                    <Text style={[styles.artist, { color: t.textMuted }]} numberOfLines={1}>{song.artist ?? '未知艺术家'}</Text>
                    {song.album ? <Text style={[styles.album, { color: t.textMuted }]} numberOfLines={1}>{song.album}</Text> : null}
                  </View>
                </Animated.View>

                <Animated.View
                  style={{
                    flex: 1, position: 'absolute', left: 0, right: 0, top: 0, bottom: 0,
                    opacity: panelAnim.interpolate({
                      inputRange: [0, 1, 2],
                      outputRange: [0, 1, 0],
                    }),
                    transform: [{
                      translateX: panelAnim.interpolate({
                        inputRange: [-1, 0, 1, 2, 3],
                        outputRange: [SCREEN_W * 2, SCREEN_W, 0, -SCREEN_W, -SCREEN_W * 2],
                      }),
                    }],
                  }}
                  pointerEvents={panel === 'lyrics' ? 'auto' : 'none'}
                >
                  <LyricsPanel
                    data={lyricsData}
                    currentTime={currentTime}
                    song={song}
                    onSeek={(sec) => seekTo(sec)}
                    textMuted={t.textMuted}
                    text={t.text}
                    primary={t.primary}
                    border={t.border}
                  />
                </Animated.View>

                <Animated.View
                  style={{
                    flex: 1, position: 'absolute', left: 0, right: 0, top: 0, bottom: 0,
                    opacity: panelAnim.interpolate({
                      inputRange: [-1, 0, 1, 2, 3],
                      outputRange: [1, 0, 0, 1, 0],
                    }),
                    transform: [{
                      translateX: panelAnim.interpolate({
                        inputRange: [-1, 0, 0.0001, 1, 2, 3],
                        outputRange: [0, -SCREEN_W, SCREEN_W * 2, SCREEN_W, 0, -SCREEN_W],
                      }),
                    }],
                  }}
                  pointerEvents={panel === 'queue' ? 'auto' : 'none'}
                >
                  <QueuePanel
                    queue={queue}
                    currentIndex={currentIndex}
                    onPlayAt={(i) => {
                      setPanel('cover')
                    }}
                    text={t.text}
                    textMuted={t.textMuted}
                    primary={t.primary}
                    border={t.border}
                    cardBg={t.card}
                  />
                </Animated.View>
              </View>

              <View style={[styles.controls, { paddingBottom: Math.max(24, insets.bottom) }]}>
                <View style={styles.progressRow}>
                  <Text style={{ color: t.textMuted, fontSize: 11, width: 44 }}>{formatTime(currentTime)}</Text>
                  <GestureDetector gesture={seekGesture}>
                    <View
                      style={styles.seekArea}
                      onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}
                    >
                      <View style={[styles.progressTrack, { backgroundColor: t.border }]}>
                        <View style={[styles.progressFill, { backgroundColor: t.primary, width: `${fillPct}%` }]} />
                        <View style={[styles.knob, { backgroundColor: t.primary, left: `${fillPct}%` }]} />
                      </View>
                    </View>
                  </GestureDetector>
                  <Text style={{ color: t.textMuted, fontSize: 11, width: 44, textAlign: 'right' }}>{formatTime(duration)}</Text>
                </View>

                <View style={styles.btns}>
                  <TouchableOpacity onPress={cyclePlayMode} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}>
                    <Icon
                      name={playMode === 'shuffle' ? 'shuffle' : playMode === 'single-repeat' ? 'repeatOne' : playMode === 'list' ? 'sortAscending' : 'repeat'}
                      size={22}
                      color={t.text}
                    />
                  </TouchableOpacity>
                  <TouchableOpacity onPress={prev} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }} style={styles.ctrlBtn}>
                    <Icon name="skipPrev" size={32} color={t.text} />
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={togglePlay}
                    disabled={!isReady}
                    style={[styles.playBtn, { backgroundColor: t.primary }]}
                  >
                    <Icon name={isPlaying ? 'pause' : 'play'} size={32} color="#fff" />
                  </TouchableOpacity>
                  <TouchableOpacity onPress={next} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }} style={styles.ctrlBtn}>
                    <Icon name="skipNext" size={32} color={t.text} />
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => setQueueVisible(true)} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}>
                    <Icon name="queueMusic" size={22} color={t.text} />
                  </TouchableOpacity>
                </View>

                {playbackError ? (
                  <Text style={{ color: '#e5484d', fontSize: 11, textAlign: 'center', marginTop: 12, paddingHorizontal: 8 }} numberOfLines={2}>
                    {playbackError}
                  </Text>
                ) : null}
              </View>
            </View>
          </GestureDetector>

          <NavidromeQueueSheet visible={queueVisible} onClose={() => setQueueVisible(false)} onSongMorePress={onQueueSongMorePress} />
        </GestureHandlerRootView>
        )}
      </Animated.View>
    </Modal>
  )
}

function LyricsPanel({
  data, currentTime, song, onSeek, textMuted, text, primary, border,
}: {
  data: ReturnType<typeof useLyrics>
  currentTime: number
  song: NavidromeSong
  onSeek: (s: number) => void
  textMuted: string
  text: string
  primary: string
  border: string
}) {
  const [lang, setLang] = useState<string | null>(null)
  const [showLangPicker, setShowLangPicker] = useState(false)

  useEffect(() => {
    if (data.structured && data.structured.length > 0) {
      setLang((prev) => prev && data.structured!.some((s) => s.lang === prev) ? prev : (data.structured![0].lang))
    } else {
      setLang(null)
    }
  }, [song.id, data.structured])

  const active = data.structured?.find((s) => s.lang === lang) ?? data.structured?.[0] ?? null
  const offset = active?.offset ?? 0
  const lines = active?.line ?? []
  const synced = active?.synced ?? false
  const currentIdx = synced ? findCurrentLine(lines, currentTime, offset) : -1
  const scrollRef = useRef<ScrollView>(null)
  const lastIdxRef = useRef(-1)

  // 歌词行高不固定（长句会折行、当前行还额外放大），所以不能用 index × 固定行高 去估算
  // 滚动位置：那样误差会随行号一路累积，当前行越往后越偏下，甚至滚出屏幕。这里改用每行
  // onLayout 实测到的真实 y 和高度来居中。普通 ScrollView 不做虚拟化，所有行都已渲染，
  // 因此每行都能测到，不需要换成虚拟列表。
  const linesKey = `${song.id}|${lang ?? ''}|${lines.length}`
  const boxesRef = useRef<{ key: string; items: { y: number; h: number }[] }>({ key: '', items: [] })
  const viewHRef = useRef(0)
  const contentHRef = useRef(0)
  // 上一次居中时用的那一行的实测位置，用来判断"测量变了需要纠正"和"没变就别动"
  const centeredRef = useRef<{ y: number; h: number } | null>(null)
  const [viewH, setViewH] = useState(0)
  // 实测到位的信号（视口尺寸 / 内容尺寸 / 当前行位置变化），用来触发一次重试居中
  const [measureEpoch, setMeasureEpoch] = useState(0)

  // 换歌、换歌词语言：旧行的实测位置不能复用，上次滚到第几行也不该沿用
  useEffect(() => { lastIdxRef.current = -1; centeredRef.current = null }, [linesKey])

  useEffect(() => {
    if (!synced || currentIdx < 0) return
    const store = boxesRef.current
    const vh = viewHRef.current
    const box = store.key === linesKey ? store.items[currentIdx] : undefined
    // 实测还没到位（首帧、刚换歌）：不记录已滚动行号，等下一个实测信号再重试
    if (!box || vh <= 0) return
    const prev = lastIdxRef.current
    const done = centeredRef.current
    const sameLine = prev === currentIdx
    // 已经居过中，且这一行的实测位置没变 → 什么都不做（也不要跟用户手动翻看的动作抢滚动）
    if (sameLine && done && done.y === box.y && done.h === box.h) return
    const target = Math.min(
      Math.max(0, box.y - (vh - box.h) / 2),
      Math.max(0, contentHRef.current - vh),
    )
    if (sameLine) {
      // 只是实测刷新（例如上下留白首次生效、整列整体位移）：纠正位置，不加动画
      scrollRef.current?.scrollTo({ y: target, animated: false })
    } else {
      // 跨度大（拖进度条、换歌）时直接瞬移，否则 Android 上会看到一段长距离滑动
      scrollRef.current?.scrollTo({ y: target, animated: prev >= 0 && Math.abs(currentIdx - prev) <= 5 })
    }
    lastIdxRef.current = currentIdx
    centeredRef.current = { y: box.y, h: box.h }
  }, [currentIdx, synced, measureEpoch, linesKey])

  // 上下留白按视口高度算：固定留白（原先写死 100）时第一句最多只能停在距顶 100px 处，
  // 永远不可能居中。留白 = 半个视口 - 半个行高，此时居中的目标偏移正好是 0。
  const padV = Math.max(100, Math.floor(viewH / 2) - LYRIC_LINE_HEIGHT / 2)

  const renderStructured = () => (
    <ScrollView
      ref={scrollRef}
      style={{ flex: 1 }}
      contentContainerStyle={{ paddingTop: padV, paddingBottom: padV, paddingHorizontal: 24 }}
      showsVerticalScrollIndicator={false}
      onLayout={(e) => {
        // 先把数值取出来再用：不要把事件对象闭包进 setState 更新器（Android 上会被复用）
        const { height } = e.nativeEvent.layout
        viewHRef.current = height
        setViewH(height)
        setMeasureEpoch((n) => n + 1)
      }}
      onContentSizeChange={(_w, h) => {
        contentHRef.current = h
        setMeasureEpoch((n) => n + 1)
      }}
    >
      {lines.map((l, i) => (
        <TouchableOpacity
          key={i}
          activeOpacity={0.7}
          onPress={() => onSeek(l.start / 1000)}
          // 行间距放在行容器上（原先是 Text 的 marginVertical）：这样 onLayout 测到的是
          // 包含间距的整行高度，与相邻行的间距一致，居中时不会差出几像素
          style={{ paddingVertical: LYRIC_ROW_PADDING }}
          onLayout={(e) => {
            const { y, height } = e.nativeEvent.layout
            const store = boxesRef.current
            if (store.key !== linesKey) boxesRef.current = { key: linesKey, items: [] }
            const prev = boxesRef.current.items[i]
            boxesRef.current.items[i] = { y, h: height }
            // 当前行自己的位置/高度变了（换行、上下留白生效）→ 通知一次去纠正居中。
            // 只针对当前行，避免几十上百行都去 setState。
            if (i === currentIdx && (!prev || prev.y !== y || prev.h !== height)) {
              setMeasureEpoch((n) => n + 1)
            }
          }}
        >
          <Text
            style={{
              fontSize: i === currentIdx ? 18 : 15,
              fontWeight: i === currentIdx ? '700' : '400',
              color: i === currentIdx ? primary : textMuted,
              lineHeight: LYRIC_LINE_HEIGHT,
              textAlign: 'center',
            }}
          >
            {l.value}
          </Text>
        </TouchableOpacity>
      ))}
    </ScrollView>
  )

  const renderPlain = () => (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: 60, paddingHorizontal: 24 }}>
      <Text style={{ color: text, fontSize: 14, lineHeight: 24, textAlign: 'center' }}>
        {(data.plain ?? '').trim() || (song.artist ? `${song.artist} - ${song.title}` : song.title)}
      </Text>
    </ScrollView>
  )

  const langs = data.structured?.map((s) => s.lang) ?? []

  return (
    <View style={{ flex: 1 }}>
      {data.loading ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: textMuted }}>加载歌词中…</Text>
        </View>
      ) : active && synced && lines.length > 0 ? (
        renderStructured()
      ) : data.plain ? (
        renderPlain()
      ) : (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 }}>
          <Text style={{ color: textMuted, fontSize: 14, textAlign: 'center' }}>暂无歌词</Text>
        </View>
      )}

      {langs.length > 1 && (
        <View style={{ position: 'absolute', top: 12, right: 12 }}>
          <TouchableOpacity
            onPress={() => setShowLangPicker((v) => !v)}
            style={{ backgroundColor: border + '55', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 12 }}
          >
            <Text style={{ color: text, fontSize: 12 }}>{lang}</Text>
          </TouchableOpacity>
          {showLangPicker && (
            <View style={{ marginTop: 4, backgroundColor: border + '88', borderRadius: 8, padding: 4 }}>
              {langs.map((l) => (
                <TouchableOpacity key={l} onPress={() => { setLang(l); setShowLangPicker(false) }} style={{ paddingHorizontal: 10, paddingVertical: 6 }}>
                  <Text style={{ color: l === lang ? primary : text, fontSize: 12 }}>{l}</Text>
                </TouchableOpacity>
              ))}
            </View>
          )}
        </View>
      )}
    </View>
  )
}

function QueuePanel({
  queue, currentIndex, onPlayAt, text, textMuted, primary, border, cardBg,
}: {
  queue: NavidromeSong[]
  currentIndex: number
  onPlayAt: (i: number) => void
  text: string
  textMuted: string
  primary: string
  border: string
  cardBg: string
}) {
  const server = getServer()
  return (
    <FlatList
      data={queue}
      keyExtractor={(item, i) => item.id ?? String(i)}
      contentContainerStyle={{ paddingTop: 60, paddingBottom: 16 }}
      renderItem={({ item, index }) => {
        const isCurrent = index === currentIndex
        const cover = server ? navidromeGetCoverArtUrl(server, item.coverArt, 80) : undefined
        return (
          <TouchableOpacity
            activeOpacity={0.7}
            onPress={() => onPlayAt(index)}
            style={{
              flexDirection: 'row', alignItems: 'center',
              paddingVertical: 8, paddingHorizontal: 18,
              backgroundColor: isCurrent ? primary + '22' : 'transparent',
              borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: border,
            }}
          >
            {isCurrent ? (
              <Icon name="music" size={18} color={primary} style={{ width: 24 }} />
            ) : (
              <Text style={{ width: 24, color: textMuted, fontSize: 13, textAlign: 'center' }}>{index + 1}</Text>
            )}
            {cover ? (
              <Image source={{ uri: cover }} style={{ width: 36, height: 36, borderRadius: 4, marginLeft: 6 }} />
            ) : (
              <View style={{ width: 36, height: 36, borderRadius: 4, backgroundColor: primary, marginLeft: 6, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="music" size={14} color="#fff" />
              </View>
            )}
            <View style={{ flex: 1, marginLeft: 10 }}>
              <Text style={{ fontSize: 14, fontWeight: '600', color: isCurrent ? primary : text }} numberOfLines={1}>{item.title}</Text>
              <Text style={{ fontSize: 11, color: textMuted, marginTop: 1 }} numberOfLines={1}>{item.artist ?? '未知艺术家'}</Text>
            </View>
          </TouchableOpacity>
        )
      }}
    />
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, paddingTop: 36 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, height: 44 },
  headerBtn: { padding: 6 },
  headerSide: { flexDirection: 'row', alignItems: 'center', minWidth: 96 },
  headerCenter: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  coverArea: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, paddingTop: 8 },
  coverFrame: { borderRadius: 12, overflow: 'hidden', elevation: 8, shadowOpacity: 0.3, shadowRadius: 12, shadowOffset: { width: 0, height: 4 } },
  cover: { width: '100%', height: '100%' },
  title: { fontSize: 22, fontWeight: '700', marginTop: 24, textAlign: 'center', paddingHorizontal: 16 },
  artist: { fontSize: 14, marginTop: 6 },
  album: { fontSize: 13, marginTop: 2 },
  controls: { paddingHorizontal: 16, paddingBottom: 24 },
  progressRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  seekArea: { flex: 1, height: 32, justifyContent: 'center' },
  progressTrack: { height: 4, borderRadius: 2 },
  progressFill: { height: '100%', borderRadius: 2 },
  knob: { position: 'absolute', width: 14, height: 14, borderRadius: 7, top: -5, marginLeft: -7 },
  btns: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 16, paddingHorizontal: 4 },
  ctrlBtn: { padding: 4 },
  playBtn: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center' },
  volumeTrack: { width: 120, height: 4, borderRadius: 2 }, // unused, kept for future
})