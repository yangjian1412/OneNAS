import { View, Text, TouchableOpacity, Modal, ScrollView, StyleSheet } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useTheme } from '@/lib/theme'
import { useLayout } from '@/lib/useLayout'
import type { NavidromeSong } from '@/types'

interface Props {
  visible: boolean
  song: NavidromeSong | null
  onClose: () => void
}

function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const val = bytes / Math.pow(1024, i)
  return `${val.toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

function formatDuration(s?: number): string {
  if (!s || s <= 0) return ''
  const total = Math.round(s)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const sec = total % 60
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m)
  const ss = sec.toString().padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

/** 44100 → 44.1 kHz；48000 → 48 kHz（整千的不带小数） */
function formatSampleRate(hz?: number): string {
  if (!hz || hz <= 0) return ''
  const khz = hz / 1000
  return Number.isInteger(khz) ? `${khz} kHz` : `${khz.toFixed(1)} kHz`
}

function formatChannels(n?: number): string {
  if (!n || n <= 0) return ''
  if (n === 1) return '单声道'
  if (n === 2) return '立体声'
  return `${n} 声道`
}

/**
 * 只认服务端给的**真实**文件路径。Navidrome 的 Subsonic 层对不在
 * 「Report Real Path」白名单里的客户端返回的是合成路径（艺术家/专辑/01 - 标题.mp3），
 * 不是磁盘上的路径：AbsolutePath() 必然以 / 或盘符开头，fakePath() 不会。
 * 拿不到真实路径时整行不显示（不展示合成路径，避免让人以为是真实文件名）。
 */
function realFileName(song: NavidromeSong): string {
  const p = song.path ?? ''
  if (!p) return ''
  const isAbsolute = p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p)
  if (!isAbsolute) return ''
  const parts = p.split(/[\\/]/).filter((s) => s.length > 0)
  return parts[parts.length - 1] ?? ''
}

function genresOf(song: NavidromeSong): string {
  const fromArray = (song.genres ?? [])
    .map((g) => (g?.name ?? '').trim())
    .filter((s) => s.length > 0)
  if (fromArray.length > 0) return fromArray.join('、')
  return (song.genre ?? '').trim()
}

export default function NavidromeSongInfoSheet({ visible, song, onClose }: Props) {
  const t = useTheme()
  const insets = useSafeAreaInsets()
  const { sheetMaxHeight } = useLayout()

  const rows: { label: string; value: string; multiline?: boolean }[] = []
  if (song) {
    const fileName = realFileName(song)
    const trackParts: string[] = []
    if (song.discNumber && song.discNumber > 0) trackParts.push(`碟 ${song.discNumber}`)
    if (song.track && song.track > 0) trackParts.push(`第 ${song.track} 首`)
    const format = [
      song.suffix ? String(song.suffix).toUpperCase() : '',
      (song.contentType ?? '').trim(),
    ].filter((s) => s.length > 0).join(' · ')

    const push = (label: string, value: string, multiline = false) => {
      const v = (value ?? '').trim()
      if (v.length > 0) rows.push({ label, value: v, multiline })
    }

    push('歌曲', song.title ?? '')
    push('艺术家', song.artist ?? '')
    push('专辑', song.album ?? '')
    push('音轨', trackParts.join(' · '))
    if (song.year && song.year > 0) push('年份', String(song.year))
    push('流派', genresOf(song))
    push('时长', formatDuration(song.duration))
    push('文件大小', formatFileSize(song.size))
    push('格式', format)
    if (song.bitRate && song.bitRate > 0) push('比特率', `${song.bitRate} kbps`)
    push('采样率', formatSampleRate(song.samplingRate))
    if (song.bitDepth && song.bitDepth > 0) push('位深', `${song.bitDepth} bit`)
    push('声道', formatChannels(song.channelCount))
    push('文件名', fileName, true)
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <TouchableOpacity style={styles.backdrop} activeOpacity={1} onPress={onClose} />
        <View
          style={[styles.sheet, { backgroundColor: t.card, paddingBottom: insets.bottom + 16, maxHeight: sheetMaxHeight }]}
          onStartShouldSetResponder={() => true}
        >
          <View style={[styles.header, { borderBottomColor: t.border }]}>
            <Text style={[styles.headerTitle, { color: t.text }]}>歌曲信息</Text>
            <TouchableOpacity onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <Text style={[styles.headerClose, { color: t.primary }]}>关闭</Text>
            </TouchableOpacity>
          </View>
          {rows.length > 0 ? (
            <ScrollView bounces={false} style={{ flexGrow: 0 }}>
              <View style={styles.body}>
                {rows.map((r) => (
                  <View key={r.label} style={[styles.row, { borderBottomColor: t.border }]}>
                    <Text style={[styles.label, { color: t.textMuted }]}>{r.label}</Text>
                    <Text
                      style={[styles.value, { color: t.text }]}
                      selectable
                      numberOfLines={r.multiline ? 3 : 1}
                    >
                      {r.value}
                    </Text>
                  </View>
                ))}
              </View>
            </ScrollView>
          ) : (
            <Text style={[styles.empty, { color: t.textMuted }]}>没有可显示的信息</Text>
          )}
        </View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFill },
  sheet: { borderTopLeftRadius: 16, borderTopRightRadius: 16 },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 18, paddingTop: 16, paddingBottom: 12, borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerTitle: { fontSize: 16, fontWeight: '700' },
  headerClose: { fontSize: 15, fontWeight: '600' },
  body: { paddingHorizontal: 18 },
  row: {
    flexDirection: 'row', alignItems: 'flex-start', paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  label: { width: 76, fontSize: 13, paddingTop: 1, flexShrink: 0 },
  value: { flex: 1, fontSize: 14, minWidth: 0 },
  empty: { fontSize: 14, padding: 24, textAlign: 'center' },
})
