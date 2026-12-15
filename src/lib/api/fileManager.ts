import type { ServerConfig, WebDavConfig, FileItem, FileBackend, FBQConfig } from '@/types'
import { login as fbLogin, listFiles as fbListFiles, searchFilesStream as fbSearchFilesStream, createFolder as fbCreateFolder, deleteResource as fbDeleteResource, renameResource as fbRenameResource, copyResource as fbCopyResource, uploadResource as fbUploadResource, getShares as fbGetShares, createShare as fbCreateShare, deleteShare as fbDeleteShare, getResourceInfo as fbGetResourceInfo, getFileChecksum as fbGetFileChecksum, ResourceInfo } from '@/lib/api/filebrowser'
import { webDavPing, webDavList, webDavMkdir, webDavDelete, webDavMove, webDavCopy, webDavDownloadUrl, webDavAuthHeader, webDavGetResourceInfo } from '@/lib/api/webdav'
import * as fbq from '@/lib/api/fbq'
import { buildUrl } from '@/lib/api/client'
import { File, UploadType } from 'expo-file-system'

export type { FileBackend } from '@/types'

// 把 WebDavConfig 转成符合 filebrowser 形状的"伪 ServerConfig"用于 filebrowser API 内部 token 流程
export function webDavToServer(cfg: WebDavConfig): ServerConfig {
  return {
    id: cfg.id,
    name: cfg.name,
    type: 'filebrowser',
    host: '',
    port: 0,
    protocol: cfg.url.startsWith('https') ? 'https' : 'http',
    username: cfg.username,
    password: cfg.password,
  }
}

// 同上：fbq 也走 ServerConfig 这条壳，只用于 FileScreen 里的"已连接服务器"状态；
// 真正的请求 URL 由 fbq 客户端按 cfg.url 构造（fbq 可能有 basePath，ServerConfig 装不下）
export function fbqToServer(cfg: FBQConfig): ServerConfig {
  const match = /^(https?):\/\/([^:/]+)(?::(\d+))?/i.exec(cfg.url)
  const protocol = (match?.[1] ?? 'http').toLowerCase() as 'http' | 'https'
  return {
    id: cfg.id,
    name: cfg.name,
    type: 'filebrowser',
    host: match?.[2] ?? '',
    port: Number(match?.[3] ?? (protocol === 'https' ? 443 : 80)),
    protocol,
    username: cfg.username,
    password: cfg.password,
  }
}

function requireFBQ(cfg: FBQConfig | null | undefined): FBQConfig | null {
  if (!cfg || !cfg.url) return null
  fbq.setConfig(cfg)
  return cfg
}

export interface ConnectResult {
  ok: boolean
  token?: string
  error?: string
}

export async function connectFileManager(server: ServerConfig | null, backend: FileBackend, webdavServer: WebDavConfig | null, fbqServer?: FBQConfig | null): Promise<ConnectResult> {
  if (backend === 'webdav') {
    if (!webdavServer) return { ok: false, error: 'WebDAV 未配置' }
    const ping = await webDavPing(webdavServer)
    if (ping.ok) return { ok: true, token: 'webdav' }
    return { ok: false, error: ping.error }
  }
  if (backend === 'fbq') {
    const cfg = requireFBQ(fbqServer)
    if (!cfg) return { ok: false, error: 'FileBrowser Quantum 未配置' }
    try {
      const token = await fbq.accessToken(cfg, true)
      const sources = await fbq.listSources(cfg)
      if (sources.length === 0) return { ok: false, error: '该账号没有可访问的存储源' }
      return { ok: true, token }
    } catch (e: any) {
      return { ok: false, error: e?.message ?? '登录失败' }
    }
  }
  if (!server) return { ok: false, error: 'FileBrowser 未配置' }
  const r = await fbLogin(server)
  if (r.ok) return { ok: true, token: r.data }
  return { ok: false, error: r.error }
}

export async function listDir(server: ServerConfig | null, token: string, path: string, backend: FileBackend, webdavServer: WebDavConfig | null, fbqServer?: FBQConfig | null): Promise<{ ok: boolean; files?: FileItem[]; error?: string }> {
  if (backend === 'webdav') {
    if (!webdavServer) return { ok: false, error: 'WebDAV 未配置' }
    try {
      const files = await webDavList(webdavServer, path)
      return {
        ok: true,
        files: files.map((f) => ({
          name: f.name,
          path: f.path,
          isDirectory: f.isDir,
          size: f.size,
          modified: f.modified,
        } as FileItem)),
      }
    } catch (e: any) {
      return { ok: false, error: e?.message ?? '加载失败' }
    }
  }
  if (backend === 'fbq') {
    const cfg = requireFBQ(fbqServer)
    if (!cfg) return { ok: false, error: 'FileBrowser Quantum 未配置' }
    // 注意字段名：fbq.listFiles 返回的是 data，上层要的是 files
    const r = await fbq.listFiles(cfg, path)
    return r.ok ? { ok: true, files: r.data } : { ok: false, error: r.error }
  }
  const r = await fbListFiles(server!, token, path)
  if (r.ok) return { ok: true, files: r.data as unknown as FileItem[] }
  return { ok: false, error: r.error }
}

export async function mkdir(server: ServerConfig | null, token: string, path: string, backend: FileBackend, webdavServer: WebDavConfig | null, fbqServer?: FBQConfig | null): Promise<{ ok: boolean; error?: string }> {
  if (backend === 'webdav') {
    if (!webdavServer) return { ok: false, error: 'WebDAV 未配置' }
    const ok = await webDavMkdir(webdavServer, path)
    return ok ? { ok: true } : { ok: false, error: '创建失败' }
  }
  if (backend === 'fbq') {
    const cfg = requireFBQ(fbqServer)
    if (!cfg) return { ok: false, error: 'FileBrowser Quantum 未配置' }
    return await fbq.createFolder(cfg, path)
  }
  const r = await fbCreateFolder(server!, token, path)
  return r.ok ? { ok: true } : { ok: false, error: (r as any).error }
}

export async function removeFiles(server: ServerConfig | null, token: string, paths: string[], backend: FileBackend, webdavServer: WebDavConfig | null, fbqServer?: FBQConfig | null): Promise<{ ok: boolean; error?: string }> {
  if (backend === 'webdav') {
    if (!webdavServer) return { ok: false, error: 'WebDAV 未配置' }
    let allOk = true
    for (const p of paths) {
      const ok = await webDavDelete(webdavServer, p)
      if (!ok) allOk = false
    }
    return allOk ? { ok: true } : { ok: false, error: '部分删除失败' }
  }
  if (backend === 'fbq') {
    const cfg = requireFBQ(fbqServer)
    if (!cfg) return { ok: false, error: 'FileBrowser Quantum 未配置' }
    const results = await Promise.all(paths.map((p) => fbq.deleteResource(cfg, p)))
    const failed = results.find((r) => !r.ok)
    return failed ? { ok: false, error: failed.error } : { ok: true }
  }
  const results = await Promise.all(paths.map((p) => fbDeleteResource(server!, token, p)))
  const allOk = results.every((r) => r.ok)
  return allOk ? { ok: true } : { ok: false, error: '部分删除失败' }
}

export async function renameFile(server: ServerConfig | null, token: string, from: string, to: string, backend: FileBackend, webdavServer: WebDavConfig | null, fbqServer?: FBQConfig | null, opts?: fbq.FbqPatchOpts): Promise<{ ok: boolean; error?: string; conflict?: boolean }> {
  if (backend === 'webdav') {
    if (!webdavServer) return { ok: false, error: 'WebDAV 未配置' }
    const ok = await webDavMove(webdavServer, from, to)
    return ok ? { ok: true } : { ok: false, error: '重命名失败' }
  }
  if (backend === 'fbq') {
    const cfg = requireFBQ(fbqServer)
    if (!cfg) return { ok: false, error: 'FileBrowser Quantum 未配置' }
    return await fbq.renameResource(cfg, from, to, opts)
  }
  const r = await fbRenameResource(server!, token, from, to)
  return r.ok ? { ok: true } : { ok: false, error: (r as any).error }
}

export async function copyFile(server: ServerConfig | null, token: string, from: string, to: string, backend: FileBackend, webdavServer: WebDavConfig | null, fbqServer?: FBQConfig | null, opts?: fbq.FbqPatchOpts): Promise<{ ok: boolean; error?: string; conflict?: boolean }> {
  if (backend === 'webdav') {
    if (!webdavServer) return { ok: false, error: 'WebDAV 未配置' }
    const ok = await webDavCopy(webdavServer, from, to)
    return ok ? { ok: true } : { ok: false, error: '复制失败' }
  }
  if (backend === 'fbq') {
    const cfg = requireFBQ(fbqServer)
    if (!cfg) return { ok: false, error: 'FileBrowser Quantum 未配置' }
    return await fbq.copyResource(cfg, from, to, opts)
  }
  const r = await fbCopyResource(server!, token, from, to)
  return r.ok ? { ok: true } : { ok: false, error: (r as any).error }
}

export async function uploadFile(server: ServerConfig | null, token: string, localUri: string, remotePath: string, backend: FileBackend, webdavServer: WebDavConfig | null, fbqServer?: FBQConfig | null): Promise<{ ok: boolean; error?: string }> {
  if (backend === 'webdav') {
    if (!webdavServer) return { ok: false, error: 'WebDAV 未配置' }
    // 用 expo-file-system 的 File.upload：RN/Hermes 没有 WHATWG File/Blob 全局，
    // 必须走原生上传通道。PUT 到 <server.url>/<remotePath>。
    try {
      const url = webDavDownloadUrl(webdavServer, remotePath)
      const file = new File(localUri)
      const response = await file.upload(url, {
        httpMethod: 'PUT',
        uploadType: UploadType.BINARY_CONTENT,
        headers: { Authorization: webDavAuthHeader(webdavServer) },
      })
      if (response.status < 200 || response.status >= 300) {
        return { ok: false, error: `HTTP ${response.status}` }
      }
      return { ok: true }
    } catch (e: any) {
      return { ok: false, error: e?.message ?? '上传失败' }
    }
  }
  if (backend === 'fbq') {
    const cfg = requireFBQ(fbqServer)
    if (!cfg) return { ok: false, error: 'FileBrowser Quantum 未配置' }
    return await fbq.uploadResource(cfg, localUri, remotePath)
  }
  const r = await fbUploadResource(server!, token, localUri, remotePath)
  return r.ok ? { ok: true } : { ok: false, error: (r as any).error }
}

// 支持 filebrowser / fbq，WebDAV 不支持搜索（UI 已隐藏，这里只是兜底）
export async function searchFilesStream(server: ServerConfig, token: string, query: string, path: string, signal: AbortSignal, onItem: (item: FileItem) => void, backend: FileBackend, fbqServer?: FBQConfig | null): Promise<{ ok: boolean; error?: string }> {
  if (backend === 'webdav') {
    return { ok: false, error: 'WebDAV 暂不支持搜索' }
  }
  if (backend === 'fbq') {
    const cfg = requireFBQ(fbqServer)
    if (!cfg) return { ok: false, error: 'FileBrowser Quantum 未配置' }
    // fbq 的搜索是一次性 JSON（没有流式接口），签名保持不变：取完再逐条喂给 onItem
    const result = await fbq.searchFiles(cfg, query, undefined, signal)
    if (!result.ok) return { ok: false, error: result.error }
    for (const item of result.data) {
      if (signal.aborted) break
      onItem(item)
    }
    return { ok: true }
  }
  return await fbSearchFilesStream(server, token, query, path, signal, onItem)
}

export async function getShares(server: ServerConfig, token: string, backend: FileBackend, fbqServer?: FBQConfig | null): Promise<{ ok: boolean; data?: any[]; error?: string }> {
  if (backend === 'webdav') {
    return { ok: false, error: 'WebDAV 不支持分享' }
  }
  if (backend === 'fbq') {
    const cfg = requireFBQ(fbqServer)
    if (!cfg) return { ok: false, error: 'FileBrowser Quantum 未配置' }
    return await fbq.getShares(cfg)
  }
  const r = await fbGetShares(server, token)
  if (r.ok) return { ok: true, data: r.data }
  return { ok: false, error: (r as any).error }
}

export async function createShare(server: ServerConfig, token: string, path: string, password?: string, expiry?: string, backend: FileBackend = 'filebrowser', fbqServer?: FBQConfig | null): Promise<{ ok: boolean; data?: any; error?: string }> {
  if (backend === 'webdav') {
    return { ok: false, error: 'WebDAV 不支持分享' }
  }
  if (backend === 'fbq') {
    const cfg = requireFBQ(fbqServer)
    if (!cfg) return { ok: false, error: 'FileBrowser Quantum 未配置' }
    return await fbq.createShare(cfg, path, password, expiry ? Number(expiry) : undefined)
  }
  const r = await fbCreateShare(server, token, path, password, expiry)
  if (r.ok) return { ok: true, data: (r as any).data }
  return { ok: false, error: (r as any).error }
}

export async function deleteShare(server: ServerConfig, token: string, hash: string, backend: FileBackend = 'filebrowser', fbqServer?: FBQConfig | null): Promise<{ ok: boolean; error?: string }> {
  if (backend === 'webdav') {
    return { ok: false, error: 'WebDAV 不支持分享' }
  }
  if (backend === 'fbq') {
    const cfg = requireFBQ(fbqServer)
    if (!cfg) return { ok: false, error: 'FileBrowser Quantum 未配置' }
    return await fbq.deleteShare(cfg, hash)
  }
  const r = await fbDeleteShare(server, token, hash)
  return r.ok ? { ok: true } : { ok: false, error: (r as any).error }
}

export async function getResourceInfo(server: ServerConfig, token: string, path: string, backend: FileBackend, webdavServer?: WebDavConfig | null, isDir = false, fbqServer?: FBQConfig | null): Promise<{ ok: boolean; data?: ResourceInfo; error?: string }> {
  if (backend === 'webdav') {
    if (!webdavServer) return { ok: false, error: 'WebDAV 未配置' }
    const info = await webDavGetResourceInfo(webdavServer, path, isDir)
    if (!info) return { ok: false, error: '获取详情失败' }
    return {
      ok: true,
      data: {
        path: info.path,
        name: info.name,
        isDir: info.isDir,
        size: info.size,
        modified: info.modified ?? '',
      } as ResourceInfo,
    }
  }
  if (backend === 'fbq') {
    const cfg = requireFBQ(fbqServer)
    if (!cfg) return { ok: false, error: 'FileBrowser Quantum 未配置' }
    return await fbq.getResourceInfo(cfg, path)
  }
  return await fbGetResourceInfo(server, token, path)
}

// 构造下载/预览 URL；webdav 模式返回服务端 URL，filebrowser 返回 server 原始 raw URL
export function getRawFileUrl(server: ServerConfig, token: string, path: string, backend: FileBackend, webdavServer: WebDavConfig | null, fbqServer?: FBQConfig | null): string {
  if (backend === 'webdav' && webdavServer) {
    return webDavDownloadUrl(webdavServer, path)
  }
  if (backend === 'fbq') {
    const cfg = requireFBQ(fbqServer)
    if (cfg) return fbq.downloadUrl(cfg, path)
  }
  return `${buildUrl(server.protocol, server.host, server.port)}/api/raw/${path.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')}`
}

// 打包下载 URL：fbq 直接支持重复的 file 参数（不需要 commonParent），fb 只能按 commonParent 打包
export function getArchiveUrl(paths: string[], backend: FileBackend, server: ServerConfig, fbqServer?: FBQConfig | null): string {
  if (backend === 'fbq') {
    const cfg = requireFBQ(fbqServer)
    if (cfg) return fbq.downloadUrl(cfg, paths, { algo: 'zip' })
  }
  // 单个目录直接打包它自己（不带 files 参数，和 FileBrowser 网页端一致）
  if (paths.length === 1 && server) {
    const one = paths[0].replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')
    return `${buildUrl(server.protocol, server.host, server.port)}/api/raw/${one}?algo=zip`
  }
  const parent = commonParentOf(paths)
  const relPaths = paths.map((p) => {
    if (p === parent) return '.'
    const rel = parent === '/' ? p.replace(/^\//, '') : p.slice(parent.length + 1)
    return rel.split('/').map(encodeURIComponent).join('/')
  })
  const encodedParent = parent === '/' ? '' : parent.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')
  return `${buildUrl(server.protocol, server.host, server.port)}/api/raw/${encodedParent}?algo=zip&files=${relPaths.join(',')}`
}

function commonParentOf(paths: string[]): string {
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

// 取得带认证的请求头；webdav 模式返回 Authorization Basic 头，filebrowser 返回 X-Auth 头
export function getAuthHeaders(server: ServerConfig, token: string, backend: FileBackend, webdavServer: WebDavConfig | null, fbqServer?: FBQConfig | null): Record<string, string> {
  if (backend === 'webdav' && webdavServer) {
    return { Authorization: webDavAuthHeader(webdavServer) }
  }
  if (backend === 'fbq') {
    return { Authorization: `Bearer ${token}` }
  }
  return { 'X-Auth': token }
}

export async function getFileChecksum(server: ServerConfig, token: string, path: string, algo: 'md5' | 'sha1' | 'sha256' | 'sha512', backend: FileBackend, fbqServer?: FBQConfig | null): Promise<{ ok: boolean; hash?: string; error?: string }> {
  if (backend === 'webdav') {
    return { ok: false, error: 'WebDAV 不支持 checksum' }
  }
  if (backend === 'fbq') {
    const cfg = requireFBQ(fbqServer)
    if (!cfg) return { ok: false, error: 'FileBrowser Quantum 未配置' }
    // 同上：fbq.getFileChecksum 返回 data，上层要的是 hash
    const r = await fbq.getFileChecksum(cfg, path, algo)
    return r.ok ? { ok: true, hash: r.data } : { ok: false, error: r.error }
  }
  return await fbGetFileChecksum(server, token, path, algo)
}

// 分享网页链接：fbq 的 basePath 只能从配置里取
export function getShareLink(server: ServerConfig, hash: string, backend: FileBackend, fbqServer?: FBQConfig | null): string {
  if (backend === 'fbq') {
    const cfg = requireFBQ(fbqServer)
    if (cfg) return fbq.shareLink(cfg, hash)
  }
  return `${buildUrl(server.protocol, server.host, server.port)}/share/${hash}`
}
