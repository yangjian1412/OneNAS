import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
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

// 交给系统应用时要带正确的 MIME：只有 office 类型的话，音视频会退化成
// application/octet-stream，Android 只能弹一堆不相干的应用，而不是把播放器拉起来。
const MIME_MAP: Record<string, string> = {
  pdf: 'application/pdf',
  // 音频
  mp3: 'audio/mpeg', m3u: 'audio/x-mpegurl', m3u8: 'application/x-mpegURL', flac: 'audio/flac',
  m4a: 'audio/mp4', m4b: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg',
  oga: 'audio/ogg', opus: 'audio/opus', mka: 'audio/x-matroska', ape: 'audio/x-ape',
  wma: 'audio/x-ms-wma', aiff: 'audio/aiff',
  // 视频
  mp4: 'video/mp4', m4v: 'video/mp4', mkv: 'video/x-matroska', webm: 'video/webm',
  mov: 'video/quicktime', avi: 'video/x-msvideo', ts: 'video/mp2t', flv: 'video/x-flv',
  m2ts: 'video/mp2t', '3gp': 'video/3gpp',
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
  // fbq 的音视频一律先走原生 /api/media/stream（Range 友好、能直接拖进度）。播放前不做额外探测：
  // 探测要另开一条连接并读掉一段响应体，本身就是延迟。
  // 注意：这条端点**只在请求带 Range 时才回应**（不带 Range 时服务端直接关闭连接，播放器拿不到任何响应，
  // 只会不停重试也不报错）—— 这一点由 patches/expo-video、patches/expo-audio 里的 OkHttp 拦截器补齐，
  // 见那两处注释。这里只负责：慢的时候给一行说明 + 「换下载直链播放」按钮，**不自动换地址**。
  const [mediaInfo, setMediaInfo] = useState<{ url: string; viewToken: string | null } | null>(null)
  const mediaInfoRef = useRef<{ url: string; viewToken: string | null } | null>(null)
  // 原生内联流的地址：两种地址之间来回切时用
  const nativeMediaRef = useRef<{ url: string; viewToken: string } | null>(null)
  const usingFallbackRef = useRef(false)
  const [usingFallback, setUsingFallback] = useState(false)
  const slowNoteRef = useRef(false)
  const setMediaUrl = useCallback((info: { url: string; viewToken: string | null } | null) => {
    mediaInfoRef.current = info
    setMediaInfo(info)
  }, [])
  const [mediaNote, setMediaNote] = useState('')
  // 下载直链：等价于 fb 的 /api/raw（不带 inline，带 ?auth=），内联流不通时的另一条路
  const fallbackMediaUrl = fbqMedia ? fbq.streamFallbackUrl(fbqMedia.cfg, fbqMedia.item.path, fbqMedia.token) : ''
  const switchToDownload = useCallback((note = '已改用下载直链播放') => {
    if (!fallbackMediaUrl || usingFallbackRef.current) return
    usingFallbackRef.current = true
    setUsingFallback(true)
    slowNoteRef.current = false
    setMediaNote(note)
    // 切到直链时保留 viewToken：服务端转码会话不依赖 /media/stream，不该跟着一起没
    setMediaUrl({ url: fallbackMediaUrl, viewToken: mediaInfoRef.current?.viewToken ?? null })
  }, [fallbackMediaUrl, setMediaUrl])
  const switchToNative = useCallback(() => {
    const native = nativeMediaRef.current
    if (!native || !usingFallbackRef.current) return
    usingFallbackRef.current = false
    setUsingFallback(false)
    slowNoteRef.current = false
    setMediaNote('已切回内联流播放')
    setMediaUrl(native)
  }, [setMediaUrl])
  const switchMedia = useCallback(() => {
    if (usingFallbackRef.current) switchToNative(); else switchToDownload()
  }, [switchToDownload, switchToNative])
  // 按钮文字：现在用的是内联流就提示可以换下载直链，反之提示可以换回来
  const mediaSwitchLabel = fbqMedia ? (usingFallback ? '换回流式播放' : '换下载直链播放') : undefined
  // 播放超过 2s 还没读到时长：只是慢，不擅自换地址（换地址一样要等首字节）
  const onMediaSlow = useCallback(() => {
    if (slowNoteRef.current || usingFallbackRef.current) return
    slowNoteRef.current = true
    setMediaNote('还在连这台服务端，没读到播放进度；着急可以点下面的「换下载直链播放」')
  }, [])
  // 读到时长：把上面那条提示清掉
  const onMediaLoaded = useCallback(() => {
    if (!slowNoteRef.current) return
    slowNoteRef.current = false
    setMediaNote('')
  }, [])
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
    if (!visible || !file) { setMediaUrl(null); return }
    if (category !== 'video' && category !== 'audio') return
    if (!fbqMedia) { setMediaUrl({ url: rawUrl, viewToken: null }); return }
    let cancelled = false
    setMediaUrl(null)
    setMediaNote('')
    nativeMediaRef.current = null
    usingFallbackRef.current = false
    slowNoteRef.current = false
    setUsingFallback(false)
    ;(async () => {
      fbq.setConfig(fbqMedia.cfg)
      // 内联凭证是 /media/stream 必需的，这一次 POST 省不掉（服务端会复用并续期，
      // 同一存储源在进程内按有效期缓存，之后再开播不用再请求）
      const grant = await fbq.ensureViewToken(fbqMedia.cfg, fbqMedia.item.viewToken)
      if (cancelled) return
      if (grant.token) {
        // 拿到凭证就直接把原生流地址交给播放器：不在这个关键路径上再探一次（另开连接、还要读掉一段
        // 响应体，反而把首字节推后），也不要自动换地址 —— 慢的话给提示，用户自己决定要不要换
        const stream = fbq.streamUrl(fbqMedia.cfg, fbqMedia.item.path, grant.token, fbqMedia.token)
        nativeMediaRef.current = { url: stream, viewToken: grant.token }
        setMediaUrl({ url: stream, viewToken: grant.token })
        return
      }
      // 拿不到内联凭证就没有原生这条路（长期 API Token 模式下服务端不发这种凭证），只能用下载直链
      switchToDownload(`内联凭证不可用（${grant.error ?? '未知原因'}），已改用下载直链`)
    })()
    return () => { cancelled = true }
  }, [visible, file?.path, category, backend, rawUrl, fbqServer?.url, token, switchToDownload, setMediaUrl])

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
              note={mediaNote}
              switchLabel={fbqMedia ? mediaSwitchLabel : undefined}
              onSwitch={fbqMedia ? switchMedia : undefined}
              onSlow={fbqMedia ? onMediaSlow : undefined}
              onLoaded={onMediaLoaded}
            />
          )
        ) : category === 'audio' ? (
          fbqMedia && !mediaInfo ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color={t.primary} />
            </View>
          ) : (
            <AudioPlayer
              key={mediaInfo?.url || rawUrl}
              url={mediaInfo?.url || rawUrl}
              headers={authHeaders}
              fileName={file.name}
              filePath={file.path}
              note={mediaNote}
              switchLabel={fbqMedia ? mediaSwitchLabel : undefined}
              onSwitch={fbqMedia ? switchMedia : undefined}
              onSlow={fbqMedia ? onMediaSlow : undefined}
              onLoaded={onMediaLoaded}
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
                onFallback={(reason) => { setDocNote(`服务端预览不可用（${docFallbackText(reason)}）`); setDocMode('system') }}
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

function SystemViewer({ url, headers, fileName, onOpened }: {
  url: string
  headers: Record<string, string>
  fileName: string
  onOpened: () => void
}) {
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

// expo-video / expo-audio 都是 Media3 的包装，网络层的失败不会成为 JS 异常（音频连错误事件都没有），
// 只能自己盯「给了地址之后能不能读到时长」。这里只做两件事：
//   慢（超过 SLOW_MS 还没读到时长）→ 通知上层显示一行说明
//   读到时长 → 通知上层把那条说明清掉
// 不自动换播放地址：换地址并不会更快（哪条地址都要等首字节），要不要换由用户自己点按钮决定。
const MEDIA_SLOW_MS = 2000
const MEDIA_POLL_MS = 250

// 播放组件用的回调：慢（显示说明）/ 载入成功（清掉说明）
type PlaybackHealthHandlers = { onSlow?: () => void; onLoaded?: () => void }

function usePlaybackHealth(player: unknown, url: string, handlers: PlaybackHealthHandlers): void {
  const handlersRef = useRef(handlers)
  handlersRef.current = handlers
  useEffect(() => {
    const startedAt = Date.now()
    let slowFired = false
    let loaded = false
    const timer = setInterval(() => {
      try {
        const st = (player as any).currentStatus
        loaded = !!st?.isLoaded || Number(st?.duration) > 0
      } catch { loaded = false }
      const elapsed = Date.now() - startedAt
      if (loaded) {
        clearInterval(timer)
        if (elapsed > MEDIA_SLOW_MS) console.log(`[media] 载入成功，用时 ${elapsed}ms`)
        handlersRef.current.onLoaded?.()
        return
      }
      if (!slowFired && elapsed >= MEDIA_SLOW_MS) {
        slowFired = true
        console.log(`[media] ${elapsed}ms 还没读到时长：${url}`)
        handlersRef.current.onSlow?.()
      }
    }, MEDIA_POLL_MS)
    return () => clearInterval(timer)
  }, [player, url])
}

// Media3/OkHttp 的英文错误串又长又底层（AeccRenderException / StreamResetException /
// SocketTimeoutException…），翻成一句短话给用户看；原文留在小字第二行（可复制）。
const PLAYBACK_ERROR_TEXT: Array<[RegExp, string]> = [
  [/stream.*reset|streamresetexception|internal_error/i, '服务端把连接掐断了'],
  [/sockettimeout|connecttimeout|timed?\s*out/i, '连接超时：服务端可能忙，或网络太慢'],
  [/unknownhost|enetunreach|econnrefused|econnreset|socket|network/i, '网络连接失败，检查 Wi-Fi 和服务端地址'],
  [/\b403\b/, '服务端拒绝（403），凭证可能过期了'],
  [/\b404\b/, '服务端说没有这个文件（404）'],
  [/unsupported|codec|decoder|exceededsystemresource/i, '格式或编码不支持，换下载直链试试'],
]

function playbackErrorText(raw: string): string {
  for (const [re, text] of PLAYBACK_ERROR_TEXT) if (re.test(raw)) return text
  return raw
}

// DocPreviewViewer 的 onFallback reason 同样翻一下（多数是 HTTP xxx / Network request failed）
function docFallbackText(reason: string): string {
  if (/HTTP 404/i.test(reason)) return '服务端没有渲染这一页'
  const http = /HTTP (\d+)/.exec(reason)
  if (http) return `服务端返回 ${http[1]}`
  if (/图片数据读取失败/.test(reason)) return '渲染图读取失败'
  return '网络请求失败'
}

// fbq 视频：字幕轨来自服务端（内嵌 + 外挂都能抽），转码会话只有 v2.2+ 有。
// expo-video 不支持外挂字幕文件，所以这里解析 SRT/VTT 自己渲染一层。
function VideoViewer({ url, headers, fbqMedia, viewToken, note, switchLabel, onSwitch, onSlow, onLoaded }: PlaybackHealthHandlers & {
  url: string
  headers: Record<string, string>
  fbqMedia?: FbqMedia | null
  viewToken?: string | null
  // 播放地址是怎么来的（内联流 / 下载直链），失败时用户能看到原因
  note?: string
  // 「换下载直链播放 / 换回流式播放」按钮（内联流首字节慢的时候用户想自己切）
  switchLabel?: string
  onSwitch?: () => void
}) {
  const player = useVideoPlayer({ uri: url, headers })
  const [playError, setPlayError] = useState('')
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

  // 载入情况由这个健康检查盯：慢就显示说明，读到时长就把说明清掉
  usePlaybackHealth(player, url, { onSlow, onLoaded })

  // Media3 的报错要显示出来（不自动换地址，换不换由上面的按钮决定）
  useEffect(() => {
    const sub = (player as any).addListener?.('statusChange', (payload: any) => {
      if (payload?.status === 'readyToPlay') { setPlayError(''); return }
      if (payload?.status !== 'error') return
      setPlayError(String(payload?.error?.message ?? '播放器无法载入该文件（格式或编码不支持）'))
    })
    return () => sub?.remove?.()
  }, [player])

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
            <Text selectable style={styles.playErrorText}>{`播放失败：${playbackErrorText(playError)}`}</Text>
            {playbackErrorText(playError) !== playError ? (
              <Text selectable style={styles.playErrorRaw}>{playError}</Text>
            ) : null}
            <Text style={styles.playErrorHint}>
              {transcodeSupported ? '可以点下面的「转码播放」让服务端转成通用格式' : '也可以回文件页用「下载」存到手机里再播'}
            </Text>
          </View>
        ) : null}
      </View>
      {(tracks.length > 0 || transcodeSupported || playError || note || switchLabel) && (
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
          {switchLabel && onSwitch ? (
            <TouchableOpacity style={styles.mediaToolButton} onPress={onSwitch}>
              <Text style={styles.mediaToolText}>{switchLabel}</Text>
            </TouchableOpacity>
          ) : null}
          {transcodeNote ? <Text style={styles.mediaToolNote} numberOfLines={1}>{transcodeNote}</Text> : null}
          {!transcodeNote && note ? <Text style={styles.mediaToolNote} numberOfLines={1}>{note}</Text> : null}
        </View>
      )}
    </View>
  )
}

function AudioPlayer({ url, headers, fileName, filePath, note, switchLabel, onSwitch, onSlow, onLoaded }: PlaybackHealthHandlers & {
  url: string
  headers: Record<string, string>
  fileName?: string
  filePath?: string
  // 播放地址来源 / 慢连接说明
  note?: string
  // 「换下载直链播放 / 换回流式播放」按钮（内联流首字节慢的时候用户想自己切）
  switchLabel?: string
  onSwitch?: () => void
}) {
  const t = useTheme()
  const player = useAudioPlayer({ uri: url, headers })
  const [playing, setPlaying] = useState(false)
  const [progress, setProgress] = useState(0)
  const [duration, setDuration] = useState(0)
  const [currentTime, setCurrentTime] = useState(0)
  const progressRef = useRef<View>(null)
  const barWidth = useRef(0)
  const barLeft = useRef(0)
  const seekFn = useRef<(pageX: number, doSeek: boolean) => void>(() => {})

  // 播放器自己失败（探测过了但放不出来）：交给上层换下载直链
  usePlaybackHealth(player, url, { onSlow, onLoaded })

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
      {note ? <Text style={[styles.audioNote, { color: t.textMuted }]} numberOfLines={3}>{note}</Text> : null}
      {switchLabel && onSwitch ? (
        <TouchableOpacity style={[styles.audioSwitchBtn, { borderColor: t.border }]} onPress={onSwitch}>
          <Text style={[styles.audioSwitchText, { color: t.textSecondary }]}>{switchLabel}</Text>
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
  playErrorRaw: { color: '#777', fontSize: 11, lineHeight: 16 },
  audioContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 32 },
  audioPlayBtn: { width: 80, height: 80, borderRadius: 40, justifyContent: 'center', alignItems: 'center', marginVertical: 24 },
  
  audioProgress: { width: '100%', height: 4, backgroundColor: '#333', borderRadius: 2, marginTop: 16 },
  audioProgressBar: { height: '100%', borderRadius: 2 },
  audioTime: { marginTop: 12, fontSize: 13 },
  audioProgressWrap: { width: '100%', paddingVertical: 12, marginTop: 4 },
  audioProgressTrack: { height: 4, backgroundColor: '#333', borderRadius: 2, justifyContent: 'center' },
  audioThumb: { width: 14, height: 14, borderRadius: 7, position: 'absolute', marginLeft: -7, top: -5 },
  // 音频播放地址来源说明（内联流换成下载直链时界面要说清楚）
  audioNote: { marginTop: 14, fontSize: 12, textAlign: 'center' },
  audioSwitchBtn: { marginTop: 16, borderWidth: 1, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 8, alignSelf: 'center' },
  audioSwitchText: { fontSize: 13 },
})
