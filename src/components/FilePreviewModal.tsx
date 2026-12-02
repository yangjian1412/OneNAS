import { useState, useEffect, useRef, useMemo } from 'react'
import { View, Text, ScrollView, TextInput, TouchableOpacity, ActivityIndicator, Modal, Alert, Platform, StatusBar, StyleSheet, Image, Pressable, PanResponder, KeyboardAvoidingView } from 'react-native'
import { WebView } from 'react-native-webview'
import * as FileSystem from 'expo-file-system/legacy'
import { startActivityAsync } from 'expo-intent-launcher'
import { VideoView, useVideoPlayer } from 'expo-video'
import { useAudioPlayer, setAudioModeAsync, setIsAudioActiveAsync } from 'expo-audio'
import { useTheme } from '@/lib/theme'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { getFileContent, saveFileContent } from '@/lib/api/filebrowser'
import * as fbq from '@/lib/api/fbq'
import { parseSubtitles, cueAt, type SubtitleCue } from '@/lib/subtitles'
import { getFileCategory, getFileIcon } from '@/lib/fileTypes'
import { buildUrl } from '@/lib/api/client'
import { useImmersive } from '@/lib/immersive'
import Icon from '@/components/Icon'
import { getRawFileUrl, getAuthHeaders } from '@/lib/api/fileManager'
import { webDavDownloadUrl, webDavAuthHeader, webDavGetResourceInfo, webDavUpload } from '@/lib/api/webdav'
import type { FileItem, ServerConfig, WebDavConfig, FBQConfig, FileBackend } from '@/types'

const encodeRemotePath = (path: string) => path.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')

// 与 fileScreen 同样的 GBK 回退解码
function decodeTextBuffer(buf: ArrayBuffer): string {
  const u8 = new Uint8Array(buf)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(u8)
  } catch {}
  try {
    return new TextDecoder('gbk').decode(u8)
  } catch {}
  try {
    return new TextDecoder('utf-8').decode(u8)
  } catch {
    return ''
  }
}

const MIME_MAP: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

interface Props {
  visible: boolean
  file: FileItem | null
  server: ServerConfig
  token: string
  backend: FileBackend
  webdavServer: WebDavConfig | null
  fbqServer?: FBQConfig | null
  onClose: () => void
  onRefresh?: () => void
}

// fbq 的音视频走服务端流式接口，转码会话可选（只有 v2.2 有）
interface FbqMedia {
  cfg: FBQConfig
  item: FileItem
  token: string
}

// 服务端（mupdf）能渲染成图片的文档格式，对应 fbq 的 iteminfo.MuPdfConvertable。
// 服务端没有编译 mupdf 时列表里的 hasPreview 为 false，这时只能落到系统应用。
const SERVER_DOC_EXT = ['docx', 'xlsx', 'pptx', 'doc', 'xls', 'ppt', 'wps', 'pdf', 'epub', 'mobi', 'xps', 'hwp', 'hwpx', 'fb2', 'cbz']

export default function FilePreviewModal({ visible, file, server, token, backend, webdavServer, fbqServer, onClose, onRefresh }: Props) {
  const t = useTheme()
  const insets = useSafeAreaInsets()
  const [content, setContent] = useState('')
  const [editContent, setEditContent] = useState('')
  const [loading, setLoading] = useState(false)
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const initialContentRef = useRef('')
  useImmersive(visible && !editing)

  const category = file ? getFileCategory(file.name) : 'other'
  const isTextLike = category === 'text' || category === 'html'

  const rawUrl = file ? getRawFileUrl(server, token, file.path, backend, webdavServer, fbqServer) : ''
  const authHeaders: Record<string, string> = getAuthHeaders(server, token, backend, webdavServer, fbqServer)
  const fbqMedia: FbqMedia | null = file && backend === 'fbq' && fbqServer
    ? { cfg: fbqServer, item: file, token }
    : null
  // fbq 的音视频走 /api/media/stream（Range 友好，能直接拖动进度）；拿不到内联凭证时退回下载直链
  const [mediaInfo, setMediaInfo] = useState<{ url: string; viewToken: string | null } | null>(null)
  const [mediaNote, setMediaNote] = useState('')
  // fbq 的 Office/文档默认走服务端渲染的预览图（/api/resources/preview），失败再落到系统应用
  const fileExt = (file?.name ?? '').split('.').pop()?.toLowerCase() ?? ''
  const docPreviewable = !!fbqMedia
    && (category === 'system' || category === 'pdf')
    && SERVER_DOC_EXT.includes(fileExt)
    && file?.hasPreview !== false
  const [docMode, setDocMode] = useState<'server' | 'system'>('system')
  const [docNote, setDocNote] = useState('')
  useEffect(() => {
    setDocNote('')
    // Office 类默认走服务端预览（与 fbq 网页端一致）；PDF 默认系统应用，多页阅读更完整
    setDocMode(docPreviewable && category === 'system' ? 'server' : 'system')
  }, [file?.path, docPreviewable, category])
  useEffect(() => {
    if (!visible || !file) { setMediaInfo(null); return }
    if (category !== 'video' && category !== 'audio') return
    if (!fbqMedia) { setMediaInfo({ url: rawUrl, viewToken: null }); return }
    let cancelled = false
    setMediaInfo(null)
    setMediaNote('')
    ;(async () => {
      fbq.setConfig(fbqMedia.cfg)
      if (!fbq.supportsInlineView(fbqMedia.cfg)) {
        if (!cancelled) { setMediaNote('长期 API Token 模式服务端不发内联凭证，已用下载直链播放'); setMediaInfo({ url: rawUrl, viewToken: null }) }
        return
      }
      const viewToken = await fbq.ensureViewToken(fbqMedia.cfg, fbqMedia.item.viewToken)
      if (cancelled) return
      if (viewToken) {
        const stream = fbq.streamUrl(fbqMedia.cfg, fbqMedia.item.path, viewToken, fbqMedia.token)
        // 先探一次再交给播放器：服务端不给这个流（403/404）时换下载直链，
        // 剩下的失败只可能是设备播放器不支持这个编码
        const probe = await fbq.probeMedia(stream, fbqMedia.token)
        if (!cancelled) {
          if (probe.ok) { setMediaInfo({ url: stream, viewToken }); return }
          setMediaNote(`内联流不可用（HTTP ${probe.status}），已改用下载直链`)
        }
      } else if (!cancelled) {
        setMediaNote('未取到内联凭证，已改用下载直链')
      }
      setMediaInfo({ url: rawUrl, viewToken: null })
    })()
    return () => { cancelled = true }
  }, [visible, file?.path, category, backend, rawUrl, fbqServer?.url, token])

  useEffect(() => {
    if (!visible || !file || !isTextLike) return
    setLoading(true)
    setEditing(false)
    setContent('')
    setEditContent('')
    if (backend === 'webdav') {
      if (!webdavServer) { setLoading(false); return }
      ;(async () => {
        try {
          const res = await fetch(rawUrl, { headers: authHeaders })
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const buf = await res.arrayBuffer()
          const text = decodeTextBuffer(buf)
          setContent(text)
          setEditContent(text)
          initialContentRef.current = text
        } catch (e: any) {
          Alert.alert('加载失败', e?.message ?? '')
        } finally { setLoading(false) }
      })()
      return
    }
    if (backend === 'fbq') {
      // fbq 的文本走 download 端点拿原始字节，自己按 GBK 链解码
      if (!fbqServer) { setLoading(false); return }
      fbq.setConfig(fbqServer)
      fbq.getFileContent(fbqServer, file.path).then((res) => {
        if (res.ok) {
          setContent(res.data)
          setEditContent(res.data)
          initialContentRef.current = res.data
        } else {
          Alert.alert('加载失败', res.error ?? '')
        }
        setLoading(false)
      })
      return
    }
    getFileContent(server, token, file.path).then((res) => {
      if (res.ok) {
        setContent(res.data)
        setEditContent(res.data)
        initialContentRef.current = res.data
      }
      setLoading(false)
    })
  }, [visible, file?.path, backend, webdavServer?.url])

  const hasChanges = editContent !== initialContentRef.current

  const handleSave = async () => {
    if (!file) return
    setSaving(true)
    if (backend === 'webdav' && webdavServer) {
      const ok = await webDavUpload(webdavServer, file.path, editContent, 'text/plain;charset=utf-8')
      setSaving(false)
      if (ok) {
        setContent(editContent)
        initialContentRef.current = editContent
        setEditing(false)
        onRefresh?.()
      } else {
        Alert.alert('保存失败', 'WebDAV 上传失败')
      }
      return
    }
    if (backend === 'fbq' && fbqServer) {
      fbq.setConfig(fbqServer)
      const result = await fbq.saveFileContent(fbqServer, file.path, editContent)
      setSaving(false)
      if (result.ok) {
        setContent(editContent)
        initialContentRef.current = editContent
        setEditing(false)
        onRefresh?.()
      } else {
        Alert.alert('保存失败', result.error ?? '')
      }
      return
    }
    const result = await saveFileContent(server, token, file.path, editContent)
    setSaving(false)
    if (result.ok) {
      setContent(editContent)
      initialContentRef.current = editContent
      setEditing(false)
      onRefresh?.()
    } else {
      Alert.alert('保存失败', result.error ?? '')
    }
  }

  const handleClose = () => {
    if (editing && hasChanges) {
      Alert.alert('放弃修改？', '你有未保存的更改。', [
        { text: '继续编辑', style: 'cancel' },
        { text: '放弃', style: 'destructive', onPress: () => { setEditing(false); setEditContent(content); onClose() } },
      ])
    } else {
      setEditing(false)
      onClose()
    }
  }

  if (!file) return null

  const canEdit = isTextLike

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={handleClose}>
      <View style={[styles.container, { backgroundColor: t.bg, paddingTop: Platform.OS === 'android' ? (StatusBar.currentHeight ?? 24) : 0, paddingBottom: insets.bottom }]}>
        <View style={[styles.header, { backgroundColor: t.headerBg, borderBottomColor: t.border }]}>
          <TouchableOpacity style={styles.headerBtn} onPress={handleClose}>
            <Icon name="back" size={22} color={t.primary} />
          </TouchableOpacity>
          <View style={styles.headerTitle}>
            <Icon name={getFileIcon(file.name)} size={18} color={t.primary} />
            <Text style={[styles.headerTitleText, { color: t.text }]} numberOfLines={1}>{file.name}</Text>
          </View>
          {canEdit && !loading && (
            editing ? (
              <TouchableOpacity style={styles.headerBtn} onPress={handleSave} disabled={saving}>
                <Text style={[styles.headerAction, { color: t.primary }]}>{saving ? '保存中...' : '保存'}</Text>
              </TouchableOpacity>
            ) : (
              <TouchableOpacity style={styles.headerBtn} onPress={() => setEditing(true)}>
                <Text style={[styles.headerAction, { color: t.primary }]}>编辑</Text>
              </TouchableOpacity>
            )
          )}
          {!canEdit && <View style={{ width: 44 }} />}
        </View>

        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator size="large" color={t.primary} />
          </View>
        ) : category === 'image' ? (
          <ImageFromUrl url={rawUrl} headers={authHeaders} fileName={file.name} />
        ) : category === 'video' ? (
          fbqMedia && !mediaInfo ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color={t.primary} />
              <Text style={{ color: t.textMuted, marginTop: 10, fontSize: 13 }}>正在准备播放…</Text>
            </View>
          ) : (
            <VideoViewer
              url={mediaInfo?.url || rawUrl}
              headers={authHeaders}
              fbqMedia={fbqMedia}
              viewToken={mediaInfo?.viewToken ?? null}
              fallbackUrl={mediaInfo && mediaInfo.url !== rawUrl ? rawUrl : null}
              rawUrl={fbqMedia ? rawUrl : undefined}
              fileName={file.name}
              note={mediaNote}
            />
          )
        ) : category === 'audio' ? (
          fbqMedia && !mediaInfo ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color={t.primary} />
            </View>
          ) : (
            <AudioPlayer
              url={mediaInfo?.url || rawUrl}
              headers={authHeaders}
              fileName={file.name}
              filePath={file.path}
              rawUrl={fbqMedia ? rawUrl : undefined}
              note={mediaNote}
            />
          )
        ) : category === 'html' && !editing ? (
          <HtmlSourceView url={rawUrl} headers={authHeaders} />
        ) : category === 'pdf' || category === 'system' ? (
          <>
            {fbqMedia && (docPreviewable || docNote) ? (
              <View style={styles.docSwitch}>
                {docPreviewable ? (
                  <TouchableOpacity
                    style={[styles.docSwitchBtn, { borderColor: t.border }, docMode === 'server' && { backgroundColor: t.primary, borderColor: t.primary }]}
                    onPress={() => setDocMode('server')}
                  >
                    <Text style={[styles.docSwitchText, { color: docMode === 'server' ? '#fff' : t.textSecondary }]}>服务端预览</Text>
                  </TouchableOpacity>
                ) : null}
                <TouchableOpacity
                  style={[styles.docSwitchBtn, { borderColor: t.border }, docMode === 'system' && { backgroundColor: t.primary, borderColor: t.primary }]}
                  onPress={() => setDocMode('system')}
                >
                  <Text style={[styles.docSwitchText, { color: docMode === 'system' ? '#fff' : t.textSecondary }]}>用系统应用打开</Text>
                </TouchableOpacity>
                {docNote ? <Text style={[styles.docNote, { color: t.textMuted }]} numberOfLines={2}>{docNote}</Text> : null}
              </View>
            ) : null}
            {fbqMedia && docPreviewable && docMode === 'server' ? (
              <DocPreviewViewer
                url={fbq.previewUrl(fbqMedia.cfg, file.path)}
                headers={authHeaders}
                onFallback={(reason) => { setDocNote(`服务端预览不可用（${reason}）`); setDocMode('system') }}
              />
            ) : file.size > 20 * 1024 * 1024 ? (
              <View style={styles.center}>
                <Icon name="filePdf" size={64} color="#999" />
                <Text style={{ color: '#999', marginTop: 12, fontSize: 14, textAlign: 'center', paddingHorizontal: 32 }}>
                  文件较大 ({formatBytes(file.size)})，请下载后在手机内打开
                </Text>
              </View>
            ) : (
              <SystemViewer url={rawUrl} headers={authHeaders} fileName={file.name} onOpened={handleClose} />
            )}
          </>
        ) : editing ? (
          <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
            <TextInput
              style={[styles.editor, { backgroundColor: t.inputBg, color: t.text, borderColor: t.border }]}
              value={editContent}
              onChangeText={setEditContent}
              multiline
              autoFocus
              textAlignVertical="top"
            />
          </KeyboardAvoidingView>
        ) : (
          <ScrollView style={styles.scrollArea} contentContainerStyle={styles.scrollContent}>
            <Text style={[styles.contentText, { color: t.text }]} selectable>{content}</Text>
          </ScrollView>
        )}
      </View>
    </Modal>
  )
}

function ImageFromUrl({ url, headers, fileName }: { url: string; headers: Record<string, string>; fileName: string }) {
  const [dataUri, setDataUri] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const ext = fileName.split('.').pop()?.toLowerCase()

  useEffect(() => {
    if (ext === 'svg') { setLoading(false); return }
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(url, { headers })
        if (!res.ok) throw new Error(`${res.status}`)
        const blob = await res.blob()
        const reader = new FileReader()
        reader.onload = () => { if (!cancelled) { setDataUri(reader.result as string); setLoading(false) } }
        reader.onerror = () => { if (!cancelled) { setError(true); setLoading(false) } }
        reader.readAsDataURL(blob)
      } catch {
        if (!cancelled) { setError(true); setLoading(false) }
      }
    })()
    return () => { cancelled = true }
  }, [url, JSON.stringify(headers)])

  if (ext === 'svg' || error) {
    return (
      <View style={styles.center}>
        <Icon name="fileImage" size={64} color="#999" />
        <Text style={{ color: '#999', marginTop: 8, fontSize: 13 }}>
          {error ? '加载图片失败' : '图片预览'}
        </Text>
      </View>
    )
  }
  return (
    <View style={styles.center}>
      {(loading || dataUri) && loading && <ActivityIndicator size="large" color="#666" style={{ position: 'absolute' }} />}
      {dataUri ? (
        <Image
          source={{ uri: dataUri }}
          style={{ width: '100%', height: '100%' }}
          resizeMode="contain"
        />
      ) : loading ? (
        <ActivityIndicator size="large" color="#666" />
      ) : null}
    </View>
  )
}

// fbq 的 Office/文档预览：服务端（mupdf）把首页渲染成 JPEG（最长边 1024px）。
// 这种页面图放进 RN Image 里文字读不清，所以交给 WebView 显示，缩放和拖动用系统手势。
function DocPreviewViewer({ url, headers, onFallback }: {
  url: string
  headers: Record<string, string>
  onFallback: (reason: string) => void
}) {
  const [html, setHtml] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setHtml('')
    ;(async () => {
      try {
        const res = await fetch(url, { headers })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const blob = await res.blob()
        const dataUri = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result))
          reader.onerror = () => reject(new Error('图片数据读取失败'))
          reader.readAsDataURL(blob)
        })
        if (cancelled) return
        setHtml(`<!doctype html><html><head><meta charset="utf-8">`
          + `<meta name="viewport" content="width=device-width,initial-scale=1,user-scalable=yes">`
          + `<style>html,body{margin:0;padding:0;background:#111}`
          + `img{display:block;width:100%;height:auto}</style></head>`
          + `<body><img src="${dataUri}" alt=""></body></html>`)
        setLoading(false)
      } catch (e: any) {
        if (cancelled) return
        setLoading(false)
        onFallback(e?.message ?? '请求失败')
      }
    })()
    return () => { cancelled = true }
  }, [url, JSON.stringify(headers)])

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color="#666" />
        <Text style={{ color: '#999', marginTop: 12, fontSize: 13 }}>服务端正在渲染文档…</Text>
      </View>
    )
  }
  return (
    <WebView
      source={{ html }}
      originWhitelist={['*']}
      javaScriptEnabled={false}
      overScrollMode="never"
      style={{ flex: 1, backgroundColor: '#111' }}
    />
  )
}

function SystemViewer({ url, headers, fileName, onOpened }: { url: string; headers: Record<string, string>; fileName: string; onOpened: () => void }) {
  const [phase, setPhase] = useState<'downloading' | 'opening' | 'error'>('downloading')
  const [errorMsg, setErrorMsg] = useState('')

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const ext = fileName.split('.').pop()?.toLowerCase() ?? ''
        const mimeType = MIME_MAP[ext] ?? 'application/octet-stream'
        const safeName = fileName.replace(/[^\w.\-]/g, '_')
        const cachePath = `${FileSystem.cacheDirectory}sys-${Date.now()}-${safeName}`
        const result = await FileSystem.downloadAsync(url, cachePath, { headers })
        if (cancelled) return
        const contentUri = await FileSystem.getContentUriAsync(result.uri)
        if (cancelled) return
        setPhase('opening')
        try {
          await startActivityAsync('android.intent.action.VIEW', {
            data: contentUri,
            type: mimeType,
            flags: 1,
          })
        } catch (openErr: any) {
          throw new Error(openErr?.message ?? 'open failed')
        }
        onOpened()
      } catch (e: any) {
        if (cancelled) return
        setErrorMsg(e?.message ?? 'unknown')
        setPhase('error')
      }
    })()
    return () => { cancelled = true }
  }, [url, JSON.stringify(headers), fileName])

  if (phase === 'error') {
    return (
      <View style={styles.center}>
        <Icon name="filePdf" size={64} color="#999" />
        <Text style={{ color: '#999', marginTop: 8, fontSize: 13 }}>打开失败{errorMsg ? `: ${errorMsg}` : ''}</Text>
      </View>
    )
  }
  return (
    <View style={styles.center}>
      <ActivityIndicator size="large" color="#666" />
      <Text style={{ color: '#999', marginTop: 12, fontSize: 13 }}>
        {phase === 'downloading' ? '下载中...' : '正在打开...'}
      </Text>
    </View>
  )
}

function HtmlSourceView({ url, headers }: { url: string; headers: Record<string, string> }) {
  const [text, setText] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(url, { headers })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const buf = await res.arrayBuffer()
        const t = decodeTextBuffer(buf)
        if (!cancelled) setText(t)
      } catch (e: any) {
        if (!cancelled) setError(e?.message ?? '加载失败')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [url, JSON.stringify(headers)])
  if (loading) return <View style={styles.center}><ActivityIndicator size="large" color="#666" /></View>
  if (error) return <View style={styles.center}><Text style={{ color: '#999' }}>{error}</Text></View>
  return (
    <ScrollView style={styles.scrollArea} contentContainerStyle={styles.scrollContent}>
      <Text style={[styles.contentText, { color: t.text }]} selectable>{text}</Text>
    </ScrollView>
  )
}

// fbq 视频：字幕轨来自服务端（内嵌 + 外挂都能抽），转码会话只有 v2.2+ 有。
// expo-video 不支持外挂字幕文件，所以这里解析 SRT/VTT 自己渲染一层。
function VideoViewer({ url, headers, fbqMedia, viewToken, fallbackUrl, rawUrl, fileName, note }: {
  url: string
  headers: Record<string, string>
  fbqMedia?: FbqMedia | null
  viewToken?: string | null
  // 内联流（/media/stream）失败时改用它：download 端点对 Range 更宽松，也不依赖 viewToken
  fallbackUrl?: string | null
  // 交给系统播放器（下载后 ACTION_VIEW）：设备播放器放不了的编码走这条路
  rawUrl?: string
  fileName?: string
  // 播放地址是怎么来的（内联流 / 下载直链），失败时用户能看到原因
  note?: string
}) {
  const player = useVideoPlayer({ uri: url, headers })
  const [playError, setPlayError] = useState('')
  const [playNote, setPlayNote] = useState('')
  const [openSystem, setOpenSystem] = useState(false)
  const triedFallbackRef = useRef(false)
  const [tracks, setTracks] = useState<Array<{ name: string; language: string; title: string; embedded: boolean }>>([])
  const [trackIndex, setTrackIndex] = useState(-1)
  const [subtitle, setSubtitle] = useState('')
  const cuesRef = useRef<SubtitleCue[]>([])
  const [transcode, setTranscode] = useState<{ id: string; uri: string; heartbeatMs: number } | null>(null)
  const [transcodeSupported, setTranscodeSupported] = useState(false)
  const [transcodeBusy, setTranscodeBusy] = useState(false)
  const [transcodeNote, setTranscodeNote] = useState('')

  const cfgUrl = fbqMedia?.cfg?.url
  const itemPath = fbqMedia?.item?.path

  // 播放失败要能看见原因；内联流失败时自动降级到下载直链再试一次
  //（/media/stream 要求请求必须带 Range，且 viewToken 可能已过期，这两种情况都会直接报错）
  useEffect(() => {
    const sub = (player as any).addListener?.('statusChange', (payload: any) => {
      if (payload?.status === 'readyToPlay') { setPlayError(''); return }
      if (payload?.status !== 'error') return
      const message = String(payload?.error?.message ?? '播放器无法载入该文件（格式或编码不支持）')
      if (!triedFallbackRef.current && fallbackUrl && fallbackUrl !== url) {
        triedFallbackRef.current = true
        setPlayNote('内联流不可用，已改用下载直链播放')
        try { player.replace({ uri: fallbackUrl, headers }) } catch { setPlayError(message) }
        return
      }
      setPlayError(message)
    })
    return () => sub?.remove?.()
  }, [player, url, fallbackUrl, headers])

  useEffect(() => {
    if (!fbqMedia || !itemPath) return
    let cancelled = false
    void fbq.subtitleTracks(fbqMedia.cfg, itemPath).then((list) => {
      if (cancelled) return
      setTracks(list)
      // 有内嵌/外挂字幕时默认开第一条，符合「直接能看」的预期
      if (list.length > 0) setTrackIndex(0)
    })
    return () => { cancelled = true }
  }, [cfgUrl, itemPath])

  useEffect(() => {
    if (!fbqMedia || !itemPath || trackIndex < 0 || trackIndex >= tracks.length) {
      cuesRef.current = []
      setSubtitle('')
      return
    }
    let cancelled = false
    const track = tracks[trackIndex]
    void fbq.subtitleContent(fbqMedia.cfg, itemPath, track).then((res) => {
      if (cancelled) return
      if (!res.ok) { setSubtitle(''); cuesRef.current = []; Alert.alert('字幕', res.error ?? ''); return }
      cuesRef.current = parseSubtitles(res.data)
    })
    return () => { cancelled = true }
  }, [trackIndex, tracks, cfgUrl, itemPath])

  useEffect(() => {
    // 时间同步：按 0.3s 间隔取 currentTime，只在字幕文本变化时 setState
    try { (player as any).timeUpdateEventInterval = 0.3 } catch { /* 旧版本没有该属性 */ }
    const sub = (player as any).addListener?.('timeUpdate', (payload: any) => {
      if (!cuesRef.current.length) return
      const cue = cueAt(cuesRef.current, Number(payload?.currentTime) || 0)
      const text = cue ? cue.text : ''
      setSubtitle((prev) => (prev === text ? prev : text))
    })
    return () => { sub?.remove?.() }
  }, [player])

  useEffect(() => {
    if (!fbqMedia || !viewToken) { setTranscodeSupported(false); return }
    let cancelled = false
    void fbq.supportsTranscode(fbqMedia.cfg).then((ok) => { if (!cancelled) setTranscodeSupported(ok) })
    return () => { cancelled = true }
  }, [cfgUrl, viewToken])

  // 转码会话有超时回收，播放期间按服务端给的间隔发心跳
  useEffect(() => {
    if (!fbqMedia || !transcode) return
    const session = transcode
    const timer = setInterval(() => {
      void fbq.touchTranscode(fbqMedia.cfg, session.id, Number((player as any).currentTime) || 0, !(player as any).playing)
    }, session.heartbeatMs)
    return () => {
      clearInterval(timer)
      void fbq.stopTranscode(fbqMedia.cfg, session.id)
    }
  }, [transcode, cfgUrl])

  const cycleSubtitle = () => {
    if (tracks.length === 0) return
    setTrackIndex((prev) => (prev + 1 > tracks.length ? -1 : prev + 1))
  }

  const toggleTranscode = async () => {
    if (!fbqMedia || !viewToken) return
    if (transcode) {
      try { player.replace({ uri: url, headers }) } catch { /* 忽略 */ }
      void fbq.stopTranscode(fbqMedia.cfg, transcode.id)
      setTranscode(null)
      setTranscodeNote('')
      return
    }
    setTranscodeBusy(true)
    setTranscodeNote('正在请求服务端转码…')
    const result = await fbq.prepareTranscode(fbqMedia.cfg, itemPath ?? '', viewToken, fbqMedia.token)
    setTranscodeBusy(false)
    if (!result.ok) {
      setTranscodeNote('')
      Alert.alert('转码不可用', result.error ?? '')
      return
    }
    try {
      player.replace({ uri: result.fileUri })
      setTranscode({ id: result.sessionId, uri: result.fileUri, heartbeatMs: result.heartbeatIntervalSec * 1000 })
      setTranscodeNote('已切换为服务端转码')
    } catch (e: any) {
      void fbq.stopTranscode(fbqMedia.cfg, result.sessionId)
      setTranscodeNote('')
      Alert.alert('转码播放失败', e?.message ?? '')
    }
  }

  const subtitleLabel = trackIndex < 0
    ? '字幕 关'
    : `字幕 ${tracks[trackIndex]?.title || tracks[trackIndex]?.language || tracks[trackIndex]?.name || '开'}`

  if (openSystem && rawUrl && fileName) {
    return <SystemViewer url={rawUrl} headers={headers} fileName={fileName} onOpened={() => {}} />
  }
  return (
    <View style={styles.mediaContainer}>
      <View style={styles.mediaPlayer}>
        <VideoView
          player={player}
          style={styles.mediaPlayer}
          allowsFullscreen
          allowsPictureInPicture
        />
        {subtitle ? (
          <View pointerEvents="none" style={styles.subtitleBox}>
            <Text style={styles.subtitleText}>{subtitle}</Text>
          </View>
        ) : null}
        {playError ? (
          <View style={styles.playErrorBox}>
            <Text selectable style={styles.playErrorText}>{`播放失败：${playError}`}</Text>
            <Text style={styles.playErrorHint}>
              {transcodeSupported ? '可以点下面的「转码播放」让服务端转成通用格式' : '可以点下面的「系统播放器」换个播放器打开'}
            </Text>
          </View>
        ) : null}
      </View>
      {(tracks.length > 0 || transcodeSupported || playNote || playError || rawUrl) && (
        <View style={styles.mediaToolbar}>
          {tracks.length > 0 ? (
            <TouchableOpacity style={styles.mediaToolButton} onPress={cycleSubtitle}>
              <Text style={styles.mediaToolText}>{subtitleLabel}</Text>
            </TouchableOpacity>
          ) : null}
          {transcodeSupported ? (
            <TouchableOpacity style={styles.mediaToolButton} onPress={toggleTranscode} disabled={transcodeBusy}>
              <Text style={styles.mediaToolText}>{transcodeBusy ? '转码中…' : transcode ? '关闭转码' : '转码播放'}</Text>
            </TouchableOpacity>
          ) : null}
          {rawUrl ? (
            <TouchableOpacity style={styles.mediaToolButton} onPress={() => setOpenSystem(true)}>
              <Text style={styles.mediaToolText}>系统播放器</Text>
            </TouchableOpacity>
          ) : null}
          {transcodeNote ? <Text style={styles.mediaToolNote} numberOfLines={1}>{transcodeNote}</Text> : null}
          {!transcodeNote && (playNote || note) ? <Text style={styles.mediaToolNote} numberOfLines={1}>{playNote || note}</Text> : null}
        </View>
      )}
    </View>
  )
}

function AudioPlayer({ url, headers, fileName, filePath, rawUrl, note }: {
  url: string
  headers: Record<string, string>
  fileName?: string
  filePath?: string
  // 设备播放器放不了这个编码时，交给系统播放器（下载后 ACTION_VIEW）
  rawUrl?: string
  // 播放地址来源说明（内联流不可用时换成下载直链）
  note?: string
}) {
  const t = useTheme()
  const player = useAudioPlayer({ uri: url, headers })
  const [openSystem, setOpenSystem] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [progress, setProgress] = useState(0)
  const [duration, setDuration] = useState(0)
  const [currentTime, setCurrentTime] = useState(0)
  const progressRef = useRef<View>(null)
  const barWidth = useRef(0)
  const barLeft = useRef(0)
  const seekFn = useRef<(pageX: number, doSeek: boolean) => void>(() => {})

  useEffect(() => {
    let cancelled = false
    // 预览弹窗打开时允许后台播放 + 锁屏控制（Android 13+ 需要通知权限）
    ;(async () => {
      if (Platform.OS === 'android' && (Platform.Version as number) >= 33) {
        try {
          await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)
        } catch {}
      }
      try {
        await setAudioModeAsync({
          playsInSilentMode: true,
          interruptionMode: 'doNotMix',
          shouldPlayInBackground: true,
        })
      } catch {}
      try {
        await setIsAudioActiveAsync(true)
      } catch {}
      if (cancelled) return
      try {
        const parent = (filePath ?? '').replace(/\/+$/, '').split('/').slice(0, -1).join('/').replace(/^\/+/, '') || undefined
        player.setActiveForLockScreen(true, {
          title: fileName ?? '',
          artist: parent,
          albumTitle: '',
        })
      } catch {}
    })()
    return () => {
      cancelled = true
      try { player.setActiveForLockScreen(false) } catch {}
      try {
        void setAudioModeAsync({
          shouldPlayInBackground: false,
          interruptionMode: 'mixWithOthers',
        })
      } catch {}
    }
  }, [player, fileName, filePath])

  useEffect(() => {
    const sub = (player as any).addListener?.('playbackStatusUpdate', (status: any) => {
      if (typeof status.currentTime === 'number') {
        setCurrentTime(status.currentTime)
      }
      if (typeof status.duration === 'number') {
        setDuration(status.duration)
      }
      if (typeof status.playing === 'boolean') {
        setPlaying(status.playing)
      }
      if (typeof status.currentTime === 'number' && typeof status.duration === 'number' && status.duration > 0) {
        setProgress(status.currentTime / status.duration)
      }
    })
    return () => { sub?.remove?.() }
  }, [player])

  const togglePlay = () => {
    if (playing) { player.pause(); setPlaying(false) }
    else { player.play(); setPlaying(true) }
  }

  const formatTime = (seconds: number) => {
    const total = Math.floor(seconds)
    const m = Math.floor(total / 60)
    const s = total % 60
    return `${m}:${s.toString().padStart(2, '0')}`
  }

  seekFn.current = (pageX: number, doSeek: boolean) => {
    if (!duration || !barWidth.current) return
    const ratio = Math.max(0, Math.min(1, (pageX - barLeft.current) / barWidth.current))
    setProgress(ratio)
    if (doSeek) {
      player.seekTo(ratio * duration)
    }
  }

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (evt) => { seekFn.current(evt.nativeEvent.pageX, false) },
      onPanResponderMove: (evt) => { seekFn.current(evt.nativeEvent.pageX, false) },
      onPanResponderRelease: (evt) => { seekFn.current(evt.nativeEvent.pageX, true) },
    })
  ).current

  if (openSystem && rawUrl && fileName) {
    return <SystemViewer url={rawUrl} headers={headers} fileName={fileName} onOpened={() => {}} />
  }
  return (
    <View style={styles.audioContainer}>
      <Pressable onPress={togglePlay} style={[styles.audioPlayBtn, { backgroundColor: t.primary }]}>
        <Icon name={playing ? 'pause' : 'play'} size={36} color="#fff" />
      </Pressable>
      <View
        ref={progressRef}
        style={styles.audioProgressWrap}
        onLayout={() => {
          progressRef.current?.measureInWindow((x, y, w) => {
            barLeft.current = x
            barWidth.current = w
          })
        }}
        {...panResponder.panHandlers}
      >
        <View style={styles.audioProgressTrack}>
          <View style={[styles.audioProgressBar, { width: `${progress * 100}%`, backgroundColor: t.primary }]} />
          <View style={[styles.audioThumb, { left: `${progress * 100}%`, backgroundColor: t.primary }]} />
        </View>
      </View>
      <Text style={[styles.audioTime, { color: t.text }]}>
        {formatTime(currentTime)} / {formatTime(duration)}
      </Text>
      {note ? <Text style={[styles.audioNote, { color: t.textMuted }]} numberOfLines={2}>{note}</Text> : null}
      {rawUrl && fileName ? (
        <TouchableOpacity style={[styles.audioAltBtn, { borderColor: t.border }]} onPress={() => setOpenSystem(true)}>
          <Text style={[styles.audioAltText, { color: t.textSecondary }]}>用系统播放器打开</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  )
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, paddingVertical: 4, borderBottomWidth: StyleSheet.hairlineWidth },
  headerBtn: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 8 },
  headerTitle: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, justifyContent: 'center' },
  headerTitleText: { fontSize: 16, fontWeight: '600' },
  headerAction: { fontSize: 15, fontWeight: '600' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  scrollArea: { flex: 1 },
  scrollContent: { padding: 16 },
  contentText: { fontSize: 14, lineHeight: 22 },
  editor: { flex: 1, padding: 16, fontSize: 14, lineHeight: 22, fontFamily: 'monospace', borderWidth: 0, borderRadius: 0 },
  mediaContainer: { flex: 1, backgroundColor: '#000' },
  mediaPlayer: { flex: 1 },
  // fbq 视频的字幕层与工具条（字幕轨切换 / 服务端转码开关）
  subtitleBox: { position: 'absolute', left: 16, right: 16, bottom: 24, alignItems: 'center' },
  subtitleText: { color: '#fff', fontSize: 17, textAlign: 'center', textShadowColor: '#000', textShadowRadius: 4, textShadowOffset: { width: 0, height: 1 } },
  mediaToolbar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 10, paddingVertical: 6, backgroundColor: '#111' },
  mediaToolButton: { borderWidth: 1, borderColor: '#444', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 },
  mediaToolText: { color: '#ddd', fontSize: 13 },
  mediaToolNote: { color: '#888', fontSize: 12, flex: 1 },
  // fbq 文档预览的模式切换（服务端渲染 vs 系统应用），以及降级说明
  docSwitch: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 6, flexWrap: 'wrap' },
  docSwitchBtn: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 },
  docSwitchText: { fontSize: 13 },
  docNote: { fontSize: 12, flexBasis: '100%' },
  // 播放失败时把原因显示出来，并给出下一步可做的事
  playErrorBox: { position: 'absolute', left: 18, right: 18, top: 18, backgroundColor: 'rgba(0,0,0,0.72)', borderRadius: 10, padding: 12, gap: 6 },
  playErrorText: { color: '#ffb4b4', fontSize: 13, lineHeight: 19 },
  playErrorHint: { color: '#999', fontSize: 12, lineHeight: 18 },
  audioContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 32 },
  audioPlayBtn: { width: 80, height: 80, borderRadius: 40, justifyContent: 'center', alignItems: 'center', marginVertical: 24 },
  
  audioProgress: { width: '100%', height: 4, backgroundColor: '#333', borderRadius: 2, marginTop: 16 },
  audioProgressBar: { height: '100%', borderRadius: 2 },
  audioTime: { marginTop: 12, fontSize: 13 },
  audioProgressWrap: { width: '100%', paddingVertical: 12, marginTop: 4 },
  audioProgressTrack: { height: 4, backgroundColor: '#333', borderRadius: 2, justifyContent: 'center' },
  audioThumb: { width: 14, height: 14, borderRadius: 7, position: 'absolute', marginLeft: -7, top: -5 },
  // 音频播放地址来源说明 + 换系统播放器的入口（编码不支持时至少能把文件交给别的播放器）
  audioNote: { marginTop: 14, fontSize: 12, textAlign: 'center' },
  audioAltBtn: { marginTop: 16, borderWidth: 1, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 8 },
  audioAltText: { fontSize: 13 },
})
