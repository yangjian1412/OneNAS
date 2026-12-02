// 字幕解析（SRT / WebVTT 文本）。fbq 的字幕是服务端抽取出来的独立文本轨，
// expo-video 只支持内嵌轨 / HLS 清单里的 track，外挂字幕文件用不了，所以在这里自己解析并渲染。
export interface SubtitleCue {
  start: number
  end: number
  text: string
}

const TIME_RE = /(\d{1,3}):(\d{2}):(\d{2})[.,](\d{1,3})|(\d{1,2}):(\d{2})[.,](\d{1,3})|(\d{1,3})[.,](\d{1,3})/

function toSeconds(m: RegExpExecArray): number {
  if (m[1] !== undefined) {
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000
  }
  if (m[5] !== undefined) {
    return Number(m[5]) * 60 + Number(m[6]) + Number(m[7]) / 1000
  }
  return Number(m[8]) + Number(m[9]) / 1000
}

function parseTimestamps(line: string): { start: number; end: number } | null {
  const parts = line.split(/-->/)
  if (parts.length < 2) return null
  const a = TIME_RE.exec(parts[0].trim())
  // 只取 -- 之前的部分，避免把 VTT 的 position: 等设置项当成时间
  const b = TIME_RE.exec(parts[1].trim().split(/\s+/)[0])
  if (!a || !b) return null
  return { start: toSeconds(a), end: toSeconds(b) }
}

// 去掉内联标记（VTT 的 <c>、<00:00:01.000> 以及 SRT 的 HTML 标签）
function stripTags(text: string): string {
  return text
    .replace(/<[^>]*>/g, '')
    .replace(/\{[^}]*\}/g, '')
    .trim()
}

export function parseSubtitles(raw: string): SubtitleCue[] {
  if (!raw) return []
  const lines = raw.replace(/\r\n?/g, '\n').split('\n')
  const cues: SubtitleCue[] = []
  let i = 0
  // WebVTT 有可选的头部（WEBVTT / NOTE / STYLE / REGION 块）
  if (lines[0] && /^WEBVTT/i.test(lines[0])) i = 1
  while (i < lines.length) {
    const line = lines[i]
    if (!line || line.trim() === '') { i++; continue }
    if (/^(NOTE|STYLE|REGION)\b/i.test(line.trim())) {
      while (i < lines.length && lines[i].trim() !== '') i++
      continue
    }
    const times = parseTimestamps(line)
    if (!times) { i++; continue }
    i++
    const body: string[] = []
    while (i < lines.length) {
      const text = lines[i]
      if (!text || text.trim() === '') break
      // 有些文件缺少空行分隔，遇到下一条时间戳就直接结束
      if (parseTimestamps(text)) break
      if (/^\d+$/.test(text.trim())) break
      body.push(text)
      i++
    }
    const text = stripTags(body.join('\n'))
    if (text) cues.push({ start: times.start, end: times.end, text })
  }
  return cues.sort((a, b) => a.start - b.start)
}

// 取当前时间应显示的字幕（二分，帧级调用也无压力）
export function cueAt(cues: SubtitleCue[], seconds: number): SubtitleCue | null {
  if (!cues.length) return null
  let lo = 0
  let hi = cues.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const cue = cues[mid]
    if (seconds < cue.start) hi = mid - 1
    else if (seconds > cue.end) lo = mid + 1
    else return cue
  }
  return null
}
