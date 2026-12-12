import type { Aria2ServerConfig, Aria2Task, Aria2GlobalStat, Aria2Version } from '@/types'

export { type Aria2ServerConfig }

// RPC 必须有超时：不带超时的 fetch 在「TCP 连上了但对方不应答」时会永远挂着，
// 界面表现就是「一直转圈、也不报错」（反代/端口转发规则配错时就是这个形态）。
const RPC_TIMEOUT_MS = 8000

// 列表页只取这些字段。注意 files 不能省（文件名、「重试」用的下载链接都在里面），
// 但它也是体积大头：实测 25 条带 files = 132 KB，不带 files = 5 KB。
// 所以已完成列表必须分页（见 aria2Store 的 STOPPED_PAGE），不能一次拉完。
const LIST_KEYS = [
  'gid', 'status', 'totalLength', 'completedLength', 'uploadLength',
  'downloadSpeed', 'uploadSpeed', 'connections', 'numSeeders', 'infoHash',
  'dir', 'files', 'errorCode', 'errorMessage',
]

let _idCounter = 1
function nextId(): string {
  return `aria2-${Date.now()}-${_idCounter++}`
}

interface RpcResponse<T> {
  id?: string
  jsonrpc?: string
  result?: T
  error?: { code: number; message: string }
}

function hostOf(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
}

// aria2 出错时是 HTTP 400/500 + JSON-RPC error 体（不是非 JSON 的错误页），
// 所以状态码不能直接当失败原因抛出去 —— 那样真实原因（比如 Unauthorized）就被吞了。
function rpcErrorText(err: { code: number; message: string }): string {
  const m = (err.message || '').trim()
  if (/unauthorized/i.test(m)) return 'aria2 要求 RPC 密码：服务端设了 --rpc-secret，App 里的 RPC 密码要一致'
  if (err.code === -32700) return 'aria2 说请求体不是合法 JSON（多半是中间的反代规则没把 /jsonrpc 转给 aria2）'
  if (err.code === -32601) return `aria2 不认识这个方法：${m || '未知'}`
  if (err.code === -32602) return `aria2 说参数不对：${m || '未知'}`
  return `aria2 返回错误 ${err.code}${m ? `: ${m}` : ''}`
}

async function call<T>(server: Aria2ServerConfig, method: string, params: unknown[] = []): Promise<T> {
  const tokenParams = server.secret ? [`token:${server.secret}`, ...params] : params
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: nextId(),
    method: `aria2.${method}`,
    params: tokenParams,
  })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS)
  let res: Response
  try {
    res = await fetch(server.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body,
      signal: controller.signal,
    })
  } catch (e: any) {
    if (controller.signal.aborted) throw new Error(`aria2 无响应：${hostOf(server.url)} 连接后 ${RPC_TIMEOUT_MS / 1000} 秒不应答`)
    throw new Error(`连不上 ${hostOf(server.url)}：${e?.message ?? '网络错误'}`)
  } finally {
    clearTimeout(timer)
  }
  const text = await res.text().catch(() => '')
  let json: RpcResponse<T> | null = null
  try { json = text ? (JSON.parse(text) as RpcResponse<T>) : null } catch { json = null }
  if (!json) {
    if (res.status === 404) throw new Error(`404：${hostOf(server.url)} 上没有 /jsonrpc（反代规则没转发到 aria2，或端口是别的服务）`)
    if (!res.ok) throw new Error(`HTTP ${res.status}：返回的不是 JSON-RPC`)
    throw new Error('aria2 返回的不是 JSON')
  }
  if (json.error) throw new Error(rpcErrorText(json.error))
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return json.result as T
}

export interface Aria2PingResult {
  ok: boolean
  version?: string
  error?: string
}

export async function aria2Ping(server: Aria2ServerConfig): Promise<Aria2PingResult> {
  try {
    const v = await call<Aria2Version>(server, 'getVersion')
    return { ok: true, version: v.version }
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'unknown error' }
  }
}

export interface Aria2Snapshot {
  version: string | null
  stat: Aria2GlobalStat | null
  // null = 这一项没拿到（保留界面上已有的数据），[] = 确实没有任务
  active: Aria2Task[] | null
  waiting: Aria2Task[] | null
  error: string | null
}

// 首屏/轮询要的几项一次并发取回，并把失败原因带出来 ——
// 原来每个包装函数各自 catch 返回空，页面只会安静地显示空列表。
export async function aria2Snapshot(server: Aria2ServerConfig, waitingNum = 50): Promise<Aria2Snapshot> {
  const errors: string[] = []
  const run = async <X>(fn: () => Promise<X>, fallback: X): Promise<X> => {
    try {
      return await fn()
    } catch (e: any) {
      const msg = e?.message ?? 'aria2 请求失败'
      if (!errors.includes(msg)) errors.push(msg)
      return fallback
    }
  }
  const [ver, stat, active, waiting] = await Promise.all([
    run(() => call<Aria2Version>(server, 'getVersion'), null),
    run(() => call<Aria2GlobalStat>(server, 'getGlobalStat'), null),
    run(() => call<Aria2Task[]>(server, 'tellActive', [LIST_KEYS]), null),
    run(() => call<Aria2Task[]>(server, 'tellWaiting', [0, waitingNum, LIST_KEYS]), null),
  ])
  return {
    version: ver?.version ?? null,
    stat,
    active,
    waiting,
    error: errors.length ? errors[0] : null,
  }
}

export async function aria2GetVersion(server: Aria2ServerConfig): Promise<Aria2Version | null> {
  try {
    return await call<Aria2Version>(server, 'getVersion')
  } catch {
    return null
  }
}

export async function aria2GetGlobalStat(server: Aria2ServerConfig): Promise<Aria2GlobalStat | null> {
  try {
    return await call<Aria2GlobalStat>(server, 'getGlobalStat')
  } catch {
    return null
  }
}

export async function aria2TellActive(server: Aria2ServerConfig): Promise<Aria2Task[] | null> {
  try {
    return (await call<Aria2Task[]>(server, 'tellActive', [LIST_KEYS])) ?? []
  } catch {
    return null
  }
}

export async function aria2TellWaiting(server: Aria2ServerConfig, offset = 0, num = 50): Promise<Aria2Task[] | null> {
  try {
    return (await call<Aria2Task[]>(server, 'tellWaiting', [offset, num, LIST_KEYS])) ?? []
  } catch {
    return null
  }
}

export async function aria2TellStopped(server: Aria2ServerConfig, offset = 0, num = 50): Promise<Aria2Task[] | null> {
  try {
    return (await call<Aria2Task[]>(server, 'tellStopped', [offset, num, LIST_KEYS])) ?? []
  } catch {
    return null
  }
}

export async function aria2Pause(server: Aria2ServerConfig, gid: string): Promise<boolean> {
  try { await call(server, 'pause', [gid]); return true } catch { return false }
}

export async function aria2Unpause(server: Aria2ServerConfig, gid: string): Promise<boolean> {
  try { await call(server, 'unpause', [gid]); return true } catch { return false }
}

export async function aria2Remove(server: Aria2ServerConfig, gid: string): Promise<boolean> {
  try { await call(server, 'removeDownloadResult', [gid]); return true } catch { return false }
}

export async function aria2ForceRemove(server: Aria2ServerConfig, gid: string): Promise<boolean> {
  try { await call(server, 'forceRemove', [gid]); return true } catch { return false }
}

export async function aria2AddUri(
  server: Aria2ServerConfig,
  uris: string[],
  options: Record<string, string> = {},
): Promise<string> {
  const gid = await call<string>(server, 'addUri', [uris, options])
  if (!gid) throw new Error('aria2 addUri 返回为空')
  return gid
}

export async function aria2TellStatus(
  server: Aria2ServerConfig,
  gid: string,
): Promise<Aria2Task | null> {
  try {
    return await call<Aria2Task>(server, 'tellStatus', [gid, LIST_KEYS])
  } catch {
    return null
  }
}

export async function aria2GetGlobalOption(server: Aria2ServerConfig): Promise<Record<string, string> | null> {
  try {
    return await call<Record<string, string>>(server, 'getGlobalOption')
  } catch {
    return null
  }
}

export async function aria2ChangeGlobalOption(server: Aria2ServerConfig, options: Record<string, string>): Promise<boolean> {
  try { await call(server, 'changeGlobalOption', [options]); return true } catch { return false }
}
