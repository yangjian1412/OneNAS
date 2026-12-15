// FileBrowser Quantum（fbq）API 客户端。
//
// fbq 是已归档的 FileBrowser 的活跃分支，但请求形态与 filebrowser.ts **不兼容**：
// Go 1.22 ServeMux 精确匹配路由，`path` / `source` 全部走 query 参数，
// 老的 `/api/resources/{path}`、`/api/raw/{path}` 在 fbq 上都是 404，所以这里单独一份。
// 对照源码：ref-src/filebrowser-quantum-src/filebrowser-quantum-v2.2.0-beta/backend/internal/web/
//
// 关键差异（都已按 v2.1 / v2.2 的公共子集写）：
// - 登录 POST /api/auth/login（JSON）→ 响应体就是裸 JWT；请求带 `Authorization: Bearer <jwt>`
//   或图片/播放器这类不能加头的地方用 `?auth=<jwt>`（服务端 ExtractToken 明确支持）
// - 每个存储源都要显式 `source`；可访问源用 GET /api/settings/sources 枚举
// - 改名/复制/移动是 PATCH /api/resources + JSON body（items[]），207 = 部分成功
// - 内联播放（/media/stream、/resources/view、转码）需要 viewToken，而 viewToken 只发给
//   「网页会话」型 token：长期 API Token 会被 requireWebSessionForViewToken 拒掉，
//   所以配了 apiToken 时这些能力自动降级到 download 端点（见 supportsInlineView）
import { Buffer } from 'buffer'
import iconv from 'iconv-lite'
import { File, UploadType } from 'expo-file-system'
import * as legacyFS from 'expo-file-system/legacy'
import type { FBQConfig, FileItem, ShareInfo } from '@/types'
import type { ResourceInfo } from './filebrowser'

const TIMEOUT_MS = 15000
// JWT 主动刷新窗口：fbq 会话有效期由服务端配置，这里只是提前换票；真正的过期由 401 重试兜底
const TOKEN_REFRESH_MS = 10 * 60 * 1000
const SOURCE_TTL_MS = 5 * 60 * 1000

// fbq 只有一份配置（与 WebDAV / Portainer 一样是独立配置），登录态与当前存储源放在模块级，
// 这样 fileManager / FileScreen 的既有调用点不用把 cfg 一路透传下去。
let current: FBQConfig | null = null
let session: { token: string; obtainedAt: number } | null = null
let sourcesCache: { url: string; names: string[]; fetchedAt: number } | null = null
let pickedSource = ''
let transcodeSupport: { url: string; ok: boolean } | null = null

export function setConfig(cfg: FBQConfig | null) {
  const changed = !cfg || !current
    || cfg.url !== current.url
    || cfg.username !== current.username
    || (cfg.password ?? '') !== (current.password ?? '')
    || (cfg.apiToken ?? '') !== (current.apiToken ?? '')
  current = cfg
  if (changed) {
    session = null
    sourcesCache = null
    pickedSource = ''
    transcodeSupport = null
    // 账号信息一改就该能马上重试，不能被登录退避挡住
    lastLoginFailure = null
  }
}

export function baseUrl(cfg: FBQConfig): string {
  let url = (cfg.url || '').trim().replace(/\/+$/, '')
  if (url && !/^https?:\/\//i.test(url)) url = `http://${url}`
  return url
}

function apiBase(cfg: FBQConfig): string {
  return `${baseUrl(cfg)}/api`
}

function query(params: Record<string, string | string[] | undefined | null>): string {
  const parts: string[] = []
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue
    if (Array.isArray(value)) {
      for (const item of value) parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(item)}`)
      continue
    }
    if (value === '') continue
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
  }
  return parts.length ? `?${parts.join('&')}` : ''
}

function apiUrl(cfg: FBQConfig, path: string, params: Record<string, string | string[] | undefined | null> = {}): string {
  return `${apiBase(cfg)}/${path}${query(params)}`
}

// 图片 / 播放器 / HLS 分段这些不能带自定义 header 的地方，走 ?auth= 认证
export function withAuthParam(url: string, token: string): string {
  const sep = url.includes('?') ? '&' : '?'
  return `${url}${sep}auth=${encodeURIComponent(token)}`
}

function authHeader(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` }
}

async function fetchTimeout(url: string, options: RequestInit = {}): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

// 登录失败后短时间不再重试：fbq 对 /auth/login 有速率限制，同一 IP+用户名连续 401 达
// 8 次会锁定 15 分钟（web/http.go:99 authFailedLoginMaxAttempts / LockoutMins）。
const LOGIN_RETRY_BACKOFF_MS = 15000
let lastLoginFailure: { at: number; error: string } | null = null

// 401/403/429 的原文都是 fbq 的 {"message": "..."}，翻成能照着操作的话
function loginErrorText(status: number, text: string): string {
  let detail = text
  try {
    const parsed = JSON.parse(text)
    detail = parsed?.message ?? parsed?.error ?? text
  } catch { /* 不是 JSON 就用原文 */ }
  if (status === 401) return '账号或密码错误（401）。请确认设置里的 FBQ 用户名与密码'
  if (status === 403) {
    return `${detail || '登录被服务端策略拒绝'}（403）。该账号可能强制要求 OTP 或先改密码，可在 FBQ 网页端处理，或改用「长期 API Token」登录`
  }
  if (status === 429) return '登录太频繁，被 FBQ 临时限流（429）。等约 1 分钟再试；密码连错 8 次会锁定 15 分钟'
  return `${status}${detail ? ` ${detail.slice(0, 160)}` : ''}`
}

// fbq 的登录凭据不在 JSON body 里：username 走 query，password 走 X-Password 头
// （服务端 url.QueryUnescape 解码，见 backend/internal/auth/service.go:34 AuthenticatePassword）。
// JSON body 仍带上，兼容可能仍按旧 FileBrowser 方式解析的服务端。
export async function login(cfg: FBQConfig): Promise<{ ok: true; token: string } | { ok: false; error: string }> {
  try {
    if (lastLoginFailure && Date.now() - lastLoginFailure.at < LOGIN_RETRY_BACKOFF_MS) {
      return { ok: false, error: lastLoginFailure.error }
    }
    const username = cfg.username ?? ''
    const password = cfg.password ?? ''
    const res = await fetchTimeout(apiUrl(cfg, 'auth/login', { username }), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Password': encodeURIComponent(password),
      },
      body: JSON.stringify({ username, password }),
    })
    const text = (await res.text()).trim()
    if (!res.ok) throw new Error(loginErrorText(res.status, text))
    // 成功时响应体是裸 JWT；返回 JSON 说明被登录策略挡住
    if (!text || text.startsWith('{')) throw new Error(loginErrorText(res.status, text || '登录响应为空'))
    lastLoginFailure = null
    return { ok: true, token: text }
  } catch (err: any) {
    const error = err?.message ?? '网络错误'
    lastLoginFailure = { at: Date.now(), error }
    return { ok: false, error }
  }
}

export async function accessToken(cfg: FBQConfig, force = false): Promise<string> {
  if (cfg.apiToken) return cfg.apiToken.trim()
  if (!force && session && Date.now() - session.obtainedAt < TOKEN_REFRESH_MS) return session.token
  const result = await login(cfg)
  if (!result.ok) throw new Error(result.error)
  session = { token: result.token, obtainedAt: Date.now() }
  return result.token
}

// 配了长期 API Token 时 fbq 不给 viewToken（requireWebSessionForViewToken），
// 内联流媒体 / 转码都不可用，只能用 download 端点播放。
export function supportsInlineView(cfg: FBQConfig | null = current): boolean {
  return !!cfg && !cfg.apiToken
}

async function request(
  cfg: FBQConfig,
  path: string,
  params: Record<string, string | string[] | undefined | null> = {},
  options: RequestInit = {},
  allowRetry = true,
): Promise<Response> {
  const token = await accessToken(cfg)
  const res = await fetchTimeout(apiUrl(cfg, path, params), {
    ...options,
    headers: { ...authHeader(token), ...(options.headers ?? {}) },
  })
  if (res.status === 401 && allowRetry && !cfg.apiToken) {
    session = null
    return request(cfg, path, params, options, false)
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new Error(`${res.status}${detail ? ` ${detail.slice(0, 160)}` : ` ${res.statusText}`}`)
  }
  return res
}

// 空目录时文件页要能说明「问了哪个源、服务端怎么答的」，这里保留最后一次列表请求的摘要。
let lastListText = ''
export function lastListSummary(): string {
  return lastListText
}

async function requestJson<T>(
  cfg: FBQConfig,
  path: string,
  params: Record<string, string | string[] | undefined | null> = {},
  options: RequestInit = {},
): Promise<T> {
  const res = await request(cfg, path, params, options)
  return JSON.parse(await res.text()) as T
}

// ---------------------------------------------------------------------------
// 存储源
// ---------------------------------------------------------------------------

export async function listSources(cfg: FBQConfig, force = false): Promise<string[]> {
  if (!force && sourcesCache && sourcesCache.url === cfg.url && Date.now() - sourcesCache.fetchedAt < SOURCE_TTL_MS) {
    return sourcesCache.names
  }
  const data = await requestJson<Record<string, unknown>>(cfg, 'settings/sources')
  const names = Object.keys(data ?? {}).sort()
  sourcesCache = { url: cfg.url, names, fetchedAt: Date.now() }
  return names
}

export function activeSource(cfg: FBQConfig | null = current): string {
  if (!cfg) return ''
  if (pickedSource) return pickedSource
  if (cfg.source) return cfg.source
  return sourcesCache?.names[0] ?? ''
}

export function setActiveSource(name: string) {
  pickedSource = name
}

export async function probe(cfg: FBQConfig): Promise<{ ok: boolean; sources: string[]; error?: string }> {
  setConfig(cfg)
  try {
    await accessToken(cfg, true)
    const sources = await listSources(cfg, true)
    if (sources.length === 0) return { ok: false, sources: [], error: '该账号没有可访问的存储源' }
    return { ok: true, sources }
  } catch (err: any) {
    return { ok: false, sources: [], error: err?.message ?? '连接失败' }
  }
}

// v2.2 才有转码会话接口；v2.1 上没有 → 播高码率/不兼容编码时不启用转码兜底
export async function supportsTranscode(cfg: FBQConfig): Promise<boolean> {
  if (transcodeSupport && transcodeSupport.url === cfg.url) return transcodeSupport.ok
  let ok = false
  try {
    await request(cfg, 'media/transcode/sessions')
    ok = true
  } catch {
    ok = false
  }
  transcodeSupport = { url: cfg.url, ok }
  return ok
}

// ---------------------------------------------------------------------------
// 目录 / 文件
// ---------------------------------------------------------------------------

interface RawItem {
  name: string
  size?: number
  modified?: string
  type?: string
  hasPreview?: boolean
  viewToken?: string
}

interface RawListing {
  path?: string
  source?: string
  type?: string
  folders?: RawItem[]
  files?: RawItem[]
  items?: RawItem[]
}

function joinPath(parent: string, name: string): string {
  const base = parent.replace(/\/+$/, '')
  return `${base === '' ? '' : base}/${name}`
}

function mapItem(raw: RawItem, parent: string): FileItem {
  const isDirectory = raw.type === 'directory'
  return {
    name: raw.name,
    path: joinPath(parent, raw.name),
    isDirectory,
    size: raw.size ?? 0,
    modified: raw.modified ?? '',
    viewToken: raw.viewToken,
    hasPreview: raw.hasPreview,
  }
}

function decodeText(buf: ArrayBuffer): string {
  const u8 = new Uint8Array(buf)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf) } catch { /* 继续 */ }
  try { return iconv.decode(Buffer.from(u8), 'gbk') } catch { /* 继续 */ }
  return new TextDecoder('utf-8', { fatal: false }).decode(buf)
}

export async function listFiles(
  cfg: FBQConfig, path: string, source = activeSource(cfg),
): Promise<{ ok: true; data: FileItem[] } | { ok: false; error: string }> {
  if (!source) {
    lastListText = '没有可用的存储源：GET /api/settings/sources 返回为空'
    return { ok: false, error: '该账号没有可访问的存储源' }
  }
  try {
    const res = await request(cfg, 'resources', { path, source })
    const text = await res.text()
    const payload = JSON.parse(text) as RawListing
    const raw = payload.items ?? [...(payload.folders ?? []), ...(payload.files ?? [])]
    lastListText = `存储源 ${source} · 路径 ${path} · HTTP ${res.status} · 条目 ${raw.length}`
    // 只有「一条都没有」时才附返回原文，那种情况才需要看服务端到底给了什么结构
    if (raw.length === 0) lastListText += `\n返回：${text.slice(0, 300)}`
    return { ok: true, data: raw.map((item) => mapItem(item, path)) }
  } catch (err: any) {
    lastListText = `存储源 ${source} · 路径 ${path} · ${err?.message ?? '请求失败'}`
    return { ok: false, error: err?.message ?? '网络错误' }
  }
}

export async function createFolder(cfg: FBQConfig, path: string, source = activeSource(cfg)) {
  try {
    await request(cfg, 'resources', { path, source, isDir: 'true' }, { method: 'POST' })
    return { ok: true as const }
  } catch (err: any) {
    return { ok: false as const, error: err?.message ?? '创建失败' }
  }
}

export async function deleteResource(cfg: FBQConfig, path: string, source = activeSource(cfg)) {
  try {
    await request(cfg, 'resources', { path, source }, { method: 'DELETE' })
    return { ok: true as const }
  } catch (err: any) {
    return { ok: false as const, error: err?.message ?? '删除失败' }
  }
}

function parentDir(path: string): string {
  const parts = path.split('/').filter(Boolean)
  parts.pop()
  return parts.length ? `/${parts.join('/')}` : '/'
}

// fbq 的失败原因藏在 body 里，不在状态码里：全失败 = 500、部分成功 = 207，
// 两种都带同一份 {succeeded,failed}（fbq 前端 resources.js 的 moveCopy 也是这么解析的 ——
// 它专门绕开「非 2xx 就抛」的 fetchURL，为的就是能读到 500/207 的 body）。
// 所以 patchAction 不走 request()，自己收响应再解析。
const PATCH_ERROR_TEXT: Array<[RegExp, string]> = [
  [/could not resolve source path/i, '服务端找不到这个路径（可能已被移动或删除）'],
  [/could not run patch action/i, '服务端执行失败'],
  [/access denied to (source|destination) path/i, '没有这个路径的写入权限'],
  [/permission denied/i, '没有权限'],
  [/file exists/i, '目标已有同名项'],
  [/not a directory/i, '目标是文件，而移动的是目录'],
  [/circular reference/i, '不能移动到它自己的子目录里'],
  [/cannot move a file to itself/i, '目标就是它自己'],
  [/destination directory does not exist/i, '目标目录不存在'],
  [/invalid JSON body/i, '服务端没看懂请求'],
  [/no operations performed/i, '没有执行任何操作'],
]

function translatePatchError(message: string): string {
  for (const [re, text] of PATCH_ERROR_TEXT) if (re.test(message)) return text
  return message || '操作失败'
}

// 冲突判定：目标已有同名项。服务端 os.Rename 不认 overwrite（resource.go 里 req.Overwrite
// 只用于配额计算），目录撞名只有 rename:true（自动加 (1) 后缀）能过，所以 UI 要问用户。
function isConflictMessage(message: string): boolean {
  return /file exists|not a directory/i.test(message)
}

export interface FbqPatchOpts {
  /** 目标已存在时覆盖（服务端只对文件真正覆盖；目录要先删旧目标，见 FileScreen） */
  overwrite?: boolean
  /** 目标已存在时自动重命名（名字(1)） */
  rename?: boolean
}

// fbq 用 PATCH + JSON body 做 move/copy/rename，一次可以带多项，207 表示部分成功
async function patchAction(
  cfg: FBQConfig,
  action: 'rename' | 'move' | 'copy',
  items: Array<{ fromPath: string; toPath: string; fromSource?: string; toSource?: string }>,
  opts: FbqPatchOpts = {},
): Promise<{ ok: boolean; error?: string; conflict?: boolean }> {
  const body = JSON.stringify({
    action,
    overwrite: !!opts.overwrite,
    rename: !!opts.rename,
    items: items.map((item) => ({
      fromSource: item.fromSource ?? activeSource(cfg),
      fromPath: item.fromPath,
      toSource: item.toSource ?? activeSource(cfg),
      toPath: item.toPath,
    })),
  })
  try {
    const token = await accessToken(cfg)
    const res = await fetchTimeout(apiUrl(cfg, 'resources'), {
      method: 'PATCH',
      headers: { ...authHeader(token), 'Content-Type': 'application/json' },
      body,
    })
    if (res.status === 401 && !cfg.apiToken) {
      session = null
      const token2 = await accessToken(cfg, true)
      const retry = await fetchTimeout(apiUrl(cfg, 'resources'), {
        method: 'PATCH',
        headers: { ...authHeader(token2), 'Content-Type': 'application/json' },
        body,
      })
      return parsePatchResponse(retry)
    }
    return parsePatchResponse(res)
  } catch (err: any) {
    // 网络层错误（RN fetch 的 Network request failed / AbortError）：操作可能已经在服务端完成，
    // 别一口咬定失败 —— FileScreen 失败后也会刷新目录
    console.log('[fbq] patchAction network error', action, err?.message)
    return { ok: false, error: '没收到服务端回应（操作可能已完成），刷新看看' }
  }
}

async function parsePatchResponse(res: Response): Promise<{ ok: boolean; error?: string; conflict?: boolean }> {
  const text = await res.text()
  let payload: { succeeded?: unknown[]; failed?: Array<{ message?: string; fromPath?: string; path?: string }> } | null = null
  try { payload = JSON.parse(text) } catch { /* 非 JSON 响应 */ }
  const failed = payload?.failed ?? []
  if (failed.length > 0) {
    const first = failed[0]
    const raw = first?.message ?? ''
    const where = first?.fromPath || first?.path
    const more = failed.length > 1 ? `，另有 ${failed.length - 1} 项失败` : ''
    const succeeded = (payload?.succeeded ?? []).length
    const prefix = succeeded > 0 ? `${succeeded} 项成功、` : ''
    console.log('[fbq] patchAction failed', raw, text.slice(0, 300))
    return {
      ok: false,
      error: `${prefix}${translatePatchError(raw)}${where ? `（${where}）` : ''}${more}`,
      conflict: isConflictMessage(raw),
    }
  }
  if (res.ok) return { ok: true }
  // 非 2xx 且没有 failed[]：把 body 里的 message 翻出来
  let detail = text
  try { detail = (JSON.parse(text)?.message as string) ?? text } catch { /* 用原文 */ }
  console.log('[fbq] patchAction http', res.status, detail.slice(0, 300))
  return { ok: false, error: translatePatchError(detail) || `${res.status}` }
}

export async function renameResource(cfg: FBQConfig, path: string, destination: string, opts?: FbqPatchOpts) {
  const action = parentDir(path) === parentDir(destination) ? 'rename' : 'move'
  return patchAction(cfg, action, [{ fromPath: path, toPath: destination }], opts)
}

export async function copyResource(cfg: FBQConfig, path: string, destination: string, opts?: FbqPatchOpts) {
  return patchAction(cfg, 'copy', [{ fromPath: path, toPath: destination }], opts)
}

export async function uploadResource(cfg: FBQConfig, localUri: string, remotePath: string, source = activeSource(cfg)) {
  try {
    const token = await accessToken(cfg)
    const file = new File(localUri)
    const response = await file.upload(apiUrl(cfg, 'resources', { path: remotePath, source, override: 'true' }), {
      httpMethod: 'POST',
      uploadType: UploadType.BINARY_CONTENT,
      headers: authHeader(token),
    })
    if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status}`)
    return { ok: true as const }
  } catch (err: any) {
    return { ok: false as const, error: err?.message ?? '上传失败' }
  }
}

// 文本内容直接拉原始字节自己按 GBK 链解码，避免服务端把非 UTF-8 文本转坏
export async function getFileContent(
  cfg: FBQConfig, path: string, source = activeSource(cfg),
): Promise<{ ok: true; data: string } | { ok: false; error: string }> {
  try {
    const res = await request(cfg, 'resources/download', { file: path, source, inline: 'true' })
    const buf = await res.arrayBuffer()
    return { ok: true, data: decodeText(buf) }
  } catch (err: any) {
    return { ok: false, error: err?.message ?? '读取失败' }
  }
}

export async function saveFileContent(
  cfg: FBQConfig, path: string, content: string, source = activeSource(cfg),
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await request(cfg, 'resources', { path, source }, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      body: content,
    })
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: err?.message ?? '保存失败' }
  }
}

interface RawInfo {
  name?: string
  path?: string
  size?: number
  modified?: string
  type?: string
  checksums?: Record<string, string>
}

export async function getResourceInfo(
  cfg: FBQConfig, path: string, source = activeSource(cfg),
): Promise<{ ok: true; data: ResourceInfo } | { ok: false; error: string }> {
  try {
    const raw = await requestJson<RawInfo>(cfg, 'resources', { path, source })
    return {
      ok: true,
      data: {
        name: raw.name ?? path.split('/').filter(Boolean).pop() ?? '',
        path,
        isDir: raw.type === 'directory',
        size: raw.size ?? 0,
        modified: raw.modified ?? '',
        type: raw.type,
      },
    }
  } catch (err: any) {
    return { ok: false, error: err?.message ?? '获取详情失败' }
  }
}

export async function getFileChecksum(
  cfg: FBQConfig, path: string, algo: string, source = activeSource(cfg),
): Promise<{ ok: true; data: string } | { ok: false; error: string }> {
  try {
    const raw = await requestJson<RawInfo>(cfg, 'resources', { path, source, checksum: algo })
    const hash = raw?.checksums?.[algo]
    if (!hash) return { ok: false, error: '该算法不可用' }
    return { ok: true, data: hash }
  } catch (err: any) {
    return { ok: false, error: err?.message ?? '校验和计算失败' }
  }
}

// ---------------------------------------------------------------------------
// 下载 / 预览 / 流媒体 URL
// ---------------------------------------------------------------------------

// file 参数可重复；目录用尾斜杠，服务端会打包成 archive
export function downloadUrl(
  cfg: FBQConfig, paths: string | string[], opts: { algo?: 'zip' | 'tar.gz'; inline?: boolean; source?: string } = {},
): string {
  const list = Array.isArray(paths) ? paths : [paths]
  return apiUrl(cfg, 'resources/download', {
    file: list,
    source: opts.source ?? activeSource(cfg),
    ...(opts.algo ? { algo: opts.algo } : {}),
    ...(opts.inline ? { inline: 'true' } : {}),
  })
}

// 一律先试原生内联流。它失败的原因可能是服务端（403/404），也可能是这条连接上 HTTP/2 的流被中断
// —— 后者只有播放器自己会撞上，所以由播放器层的健康检查接住，再退回下面的下载直链。

// 播放器 / 系统播放器用的备用直链：等价于 fb 的 /api/raw —— http.ServeContent 支持 Range，
// 没有 /media/stream 的 4 MiB 分片限制，也不需要 viewToken。
// 音视频**不能**加 inline=true：服务端 resolveDownloadInlineDisposition 会返回 403 ErrUseMediaStream。
// 带上 ?auth= 是因为系统播放器不一定能带自定义 header。
export function streamFallbackUrl(cfg: FBQConfig, path: string, token: string): string {
  return withAuthParam(downloadUrl(cfg, path), token)
}

// 内联播放（Range 友好）：需要 viewToken，只有会话型 token 能拿到
export function streamUrl(cfg: FBQConfig, path: string, viewToken: string, token: string): string {
  const url = apiUrl(cfg, 'media/stream', { file: path, source: activeSource(cfg), viewToken })
  return withAuthParam(url, token)
}

// 播放前不再做「先探一次」这种事：探测要另开一条连接、还要把响应读干净，在首字节本来就慢的
// 服务端上它自己就是延迟；内联流能不能放，交给播放器 + 载入健康检查判断（慢就提示，用户可手动换）。

interface ViewTokenResponse {
  viewToken?: string
  expiresAt?: number
}

// viewToken 是按存储源发放的（ValidateViewGrant 只校验 source），所以按源缓存。
// 列表接口会顺带给每个文件带 viewToken，但它有有效期（ViewGrants TTL），直接拿来用会因为
// 停留太久过期而 403；这里总是走一次 view-token 接口（服务端 refreshViewGrant 会复用并续期）。
const viewTokenCache = new Map<string, { token: string; expiresAt: number }>()

// 失败原因要能显示出来（403 / 401 这类只在这里看得见，界面上否则只剩"不能播放"）
export async function ensureViewToken(
  cfg: FBQConfig, existing?: string, source = activeSource(cfg),
): Promise<{ token: string | null; error?: string }> {
  if (!supportsInlineView(cfg)) return { token: null, error: '配了长期 API Token，服务端只给网页会话型 token 发内联凭证' }
  if (!source) return { token: null, error: '没有可用的存储源' }
  const cached = viewTokenCache.get(source)
  if (cached && cached.expiresAt > Date.now() + 5000) return { token: cached.token }
  try {
    const res = await request(cfg, 'resources/view-token', {
      source,
      ...(existing ? { viewToken: existing } : {}),
    }, { method: 'POST' })
    const text = await res.text()
    if (!res.ok) return { token: null, error: `HTTP ${res.status} ${(text || '').slice(0, 80).trim()}` }
    const payload = JSON.parse(text) as ViewTokenResponse
    const token = payload?.viewToken
    if (!token) return { token: null, error: '服务端没有返回 viewToken' }
    const expiresAt = payload?.expiresAt ? payload.expiresAt * 1000 : Date.now() + 15 * 60 * 1000
    viewTokenCache.set(source, { token, expiresAt })
    return { token }
  } catch (err: any) {
    return { token: null, error: err?.message ?? '请求失败' }
  }
}

// 服务端预览图（图片缩略 / 视频首帧 / Office 与文档的服务端渲染首页）。
// size: small(256) | large(640) | xlarge(1024)，其它值服务端按 small 处理；
// 文档（docx/pptx/xlsx/pdf…）由服务端 mupdf 渲染成 JPEG，服务端没有 mupdf 时 hasPreview=false、请求返回 400。
// 需要带认证，调用方用 fetch + header 取字节（和图片预览同一套），所以这里不加 ?auth=。
export function previewUrl(cfg: FBQConfig, path: string, size: 'small' | 'large' | 'xlarge' = 'xlarge', source = activeSource(cfg)): string {
  return apiUrl(cfg, 'resources/preview', { path, source, size })
}

interface RawSubtitleTrack {
  name?: string
  language?: string
  title?: string
  embedded?: boolean
}

// 字幕轨清单来自 media/metadata
export async function subtitleTracks(
  cfg: FBQConfig, path: string, source = activeSource(cfg),
): Promise<Array<{ name: string; language: string; title: string; embedded: boolean }>> {
  try {
    const data = await requestJson<{ subtitles?: RawSubtitleTrack[] }>(cfg, 'media/metadata', { path, source })
    return (data?.subtitles ?? []).map((t) => ({
      name: t.name ?? '',
      language: t.language ?? '',
      title: t.title ?? '',
      embedded: !!t.embedded,
    }))
  } catch {
    return []
  }
}

// 字幕内容（SRT/VTT 文本），带 header 认证，交给客户端自己渲染（expo-video 不支持外挂字幕轨）
export async function subtitleContent(
  cfg: FBQConfig, path: string, track: { name: string; embedded: boolean }, source = activeSource(cfg),
): Promise<{ ok: true; data: string } | { ok: false; error: string }> {
  try {
    const res = await request(cfg, 'media/subtitles', {
      path,
      source,
      name: track.name,
      ...(track.embedded ? { embedded: 'true' } : {}),
    })
    return { ok: true, data: await res.text() }
  } catch (err: any) {
    return { ok: false, error: err?.message ?? '字幕读取失败' }
  }
}

// ---------------------------------------------------------------------------
// 转码（仅 v2.2+）：HLS 清单里的分段 URL 不带认证，所以把 m3u8 取回来给每个分段
// 补上 ?auth=，写成本地文件交给播放器（Media3 能直接播放本地 m3u8 + 远程分段）。
// ---------------------------------------------------------------------------

interface TranscodeSession {
  id?: string
  deliveryBaseUrl?: string
  heartbeatIntervalSec?: number
  durationSec?: number
  state?: string
}

async function startSession(cfg: FBQConfig, path: string, viewToken: string): Promise<TranscodeSession> {
  return requestJson<TranscodeSession>(cfg, 'media/transcode/sessions', {}, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source: activeSource(cfg), path, viewToken, profile: 'quality' }),
  })
}

export function transcodePlaylistUrl(cfg: FBQConfig, sessionId: string): string {
  return apiUrl(cfg, `media/transcode/sessions/${encodeURIComponent(sessionId)}/index.m3u8`)
}

export async function touchTranscode(cfg: FBQConfig, sessionId: string, playheadSec = 0, paused = false): Promise<void> {
  try {
    await request(cfg, `media/transcode/sessions/${encodeURIComponent(sessionId)}/heartbeat`, {}, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playheadSec, paused }),
    })
  } catch { /* 心跳失败会在下次重试 */ }
}

export async function stopTranscode(cfg: FBQConfig, sessionId: string): Promise<void> {
  try {
    await request(cfg, `media/transcode/sessions/${encodeURIComponent(sessionId)}`, {}, { method: 'DELETE' })
  } catch { /* 忽略 */ }
}

// 取回 m3u8 并给分段/初始化片段补上认证参数，返回清单文本
export async function authenticatedPlaylist(cfg: FBQConfig, sessionId: string, token: string): Promise<string | null> {
  try {
    const res = await request(cfg, `media/transcode/sessions/${encodeURIComponent(sessionId)}/index.m3u8`)
    const origin = originOf(cfg)
    const base = `${apiBase(cfg)}/media/transcode/sessions/${encodeURIComponent(sessionId)}/`
    const lines = (await res.text()).split(/\r?\n/)
    const out: string[] = []
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) { out.push(line); continue }
      if (trimmed.startsWith('#')) {
        // #EXT-X-MAP:URI="init.m4s" 这类带 URI 的标签同样要补认证
        out.push(line.replace(/URI="([^"]+)"/g, (_m, uri: string) => `URI="${withAuthParam(resolveUri(uri, base, origin), token)}"`))
        continue
      }
      out.push(withAuthParam(resolveUri(trimmed, base, origin), token))
    }
    return out.join('\n')
  } catch {
    return null
  }
}

function originOf(cfg: FBQConfig): string {
  const base = baseUrl(cfg)
  const match = /^(https?:\/\/[^/]+)/i.exec(base)
  return match ? match[1] : base
}

function resolveUri(uri: string, base: string, origin: string): string {
  if (/^https?:\/\//i.test(uri)) return uri
  // 服务端会把分段路径改写成带 http.baseURL 前缀的绝对路径
  if (uri.startsWith('/')) return `${origin}${uri}`
  return `${base}${uri}`
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// 启动转码并等清单可用，返回一个可直接播放的本地 m3u8（file://）
export async function prepareTranscode(
  cfg: FBQConfig, path: string, viewToken: string, token: string,
): Promise<{ ok: true; fileUri: string; sessionId: string; heartbeatIntervalSec: number } | { ok: false; error: string }> {
  if (!await supportsTranscode(cfg)) return { ok: false, error: '该 fbq 版本没有服务端转码（需要 v2.2 及以上）' }
  let sessionId = ''
  try {
    const session = await startSession(cfg, path, viewToken)
    if (!session?.id) return { ok: false, error: '转码未返回会话' }
    if (session.state === 'error') return { ok: false, error: '服务端转码启动失败' }
    sessionId = session.id
    // 清单是边转边写的，前几秒可能还是空的或不带分段
    for (let attempt = 0; attempt < 24; attempt++) {
      const text = await authenticatedPlaylist(cfg, sessionId, token)
      if (text && text.includes('#EXTINF')) {
        const dir = legacyFS.cacheDirectory
        if (!dir) return { ok: false, error: '无法写入缓存目录' }
        // 播放器要的是 URI，expo-file-system 的 cacheDirectory 是裸路径，得补 file:// 前缀
        const fileUri = `file://${dir}fbq-transcode-${sessionId}.m3u8`
        await legacyFS.writeAsStringAsync(fileUri, text)
        return {
          ok: true,
          fileUri,
          sessionId,
          heartbeatIntervalSec: Math.max(5, Math.min(30, session.heartbeatIntervalSec ?? 15)),
        }
      }
      await sleep(500)
    }
    await stopTranscode(cfg, sessionId)
    return { ok: false, error: '服务端转码没有产出可播放的分段' }
  } catch (err: any) {
    if (sessionId) await stopTranscode(cfg, sessionId)
    return { ok: false, error: err?.message ?? '转码启动失败' }
  }
}

// ---------------------------------------------------------------------------
// 搜索 / 分享
// ---------------------------------------------------------------------------

interface RawSearchResult {
  path?: string
  type?: string
  size?: number
  modified?: string
  source?: string
  hasPreview?: boolean
}

// 不带 scope，返回的 path 就是用户作用域内的绝对路径，和上面所有接口的 path 语义一致。
// fbq 的查询语法支持 type:image / type:video / type:folder 等修饰词，与 filebrowser.ts 的用法相同。
export async function searchFiles(
  cfg: FBQConfig, query: string, source = activeSource(cfg), signal?: AbortSignal,
): Promise<{ ok: true; data: FileItem[] } | { ok: false; error: string }> {
  try {
    const url = apiUrl(cfg, 'tools/search', { query, sources: source })
    const res = await fetch(url, { headers: authHeader(await accessToken(cfg)), signal })
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
    const rows = JSON.parse(await res.text()) as RawSearchResult[]
    const items = (rows ?? [])
      .filter((row) => !!row.path)
      .map((row) => {
        const path = row.path!.startsWith('/') ? row.path! : `/${row.path}`
        const name = path.split('/').filter(Boolean).pop() ?? ''
        return {
          name: name || (path === '/' ? '/' : ''),
          path,
          isDirectory: row.type === 'directory',
          size: row.size ?? 0,
          modified: row.modified ?? '',
        } as FileItem
      })
    return { ok: true, data: items }
  } catch (err: any) {
    if (err?.name === 'AbortError') return { ok: false, error: 'Cancelled' }
    return { ok: false, error: err?.message ?? '搜索失败' }
  }
}

interface RawShare {
  hash?: string
  customHash?: string
  path?: string
  expire?: number
  hasPassword?: boolean
}

// 分享列表用 /api/share/list；删除用 DELETE /api/share?hash=
export async function getShares(cfg: FBQConfig): Promise<{ ok: true; data: ShareInfo[] } | { ok: false; error: string }> {
  try {
    const rows = await requestJson<RawShare[]>(cfg, 'share/list')
    return {
      ok: true,
      data: (rows ?? []).map((row) => ({
        // fbq 允许自定义分享别名，展示/复制/删除都用对外那个 hash（GetShare 两种都能解析）
        hash: row.customHash || row.hash || '',
        path: row.path ?? '',
        userID: 0,
        expire: row.expire ?? 0,
        hasPassword: !!row.hasPassword,
      })),
    }
  } catch (err: any) {
    return { ok: false, error: err?.message ?? '读取分享失败' }
  }
}

export async function createShare(
  cfg: FBQConfig, path: string, password?: string, expireDays?: number, source = activeSource(cfg),
): Promise<{ ok: true; data: ShareInfo } | { ok: false; error: string }> {
  try {
    const share = await requestJson<RawShare>(cfg, 'share', {}, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path,
        source,
        ...(password ? { password } : {}),
        ...(expireDays && expireDays > 0 ? { expires: String(expireDays), unit: 'days' } : {}),
      }),
    })
    return {
      ok: true,
      data: { hash: share.hash ?? '', path, userID: 0, expire: 0, hasPassword: !!password },
    }
  } catch (err: any) {
    return { ok: false, error: err?.message ?? '创建分享失败' }
  }
}

export async function deleteShare(cfg: FBQConfig, hash: string) {
  try {
    await request(cfg, 'share', { hash }, { method: 'DELETE' })
    return { ok: true as const }
  } catch (err: any) {
    return { ok: false as const, error: err?.message ?? '删除分享失败' }
  }
}

// 分享链接走网页路由 /share/<hash>
export function shareLink(cfg: FBQConfig, hash: string): string {
  return `${baseUrl(cfg)}/share/${encodeURIComponent(hash)}`
}

export function requestErrorText(err: unknown): string {
  return (err as any)?.message ?? '请求失败'
}
