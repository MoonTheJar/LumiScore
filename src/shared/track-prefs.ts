// ── 音轨偏好（独立存储，随谱面走） ─────────────────────────────
// 每轨的音色选择 / 音量 / 静音 / 自定义轨名。键 = lumiscore.trackPrefs.<曲名>，
// 与 lumiscore.policy.<曲名> 同口径：按谱面隔离，换谱不串。
// 跨页：各播放页初始化播放器时重读（iframe 换页重建，持久层即同步通道）。
// 导出：工程包 project.json 的 trackPrefs 字段（用户勾选后打包），导入时还原。
// 不进偏好配置集（preference-profiles）：那是本机全局偏好，这里是谱面数据。

export interface TrackSoundPref {
  kind: 'auto' | 'online' | 'pianoSample' | 'synth'
  /** kind=online 时的 soundfont 乐器名 */
  sfName?: string
}

export interface TrackPref {
  sound?: TrackSoundPref
  /** 0-1.5 线性，1.0 = 100% */
  volume?: number
  muted?: boolean
  /** 面板双击重命名的显示名（空串 = 清除，回退路径名/MIDI 轨名） */
  name?: string
}

/** key = `t${channel}`，与第三页路径 trackKey 同口径 */
export type TrackPrefs = Record<string, TrackPref>

const PREFIX = 'lumiscore.trackPrefs.'
const SOUND_KINDS = new Set(['auto', 'online', 'pianoSample', 'synth'])

export function trackPrefsKey(scoreName: string): string {
  return PREFIX + (scoreName || 'score')
}

function sanitize(raw: unknown): TrackPrefs {
  const out: TrackPrefs = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^t\d+$/.test(key) || !value || typeof value !== 'object') continue
    const v = value as Record<string, unknown>
    const pref: TrackPref = {}
    if (v.sound && typeof v.sound === 'object') {
      const s = v.sound as Record<string, unknown>
      if (typeof s.kind === 'string' && SOUND_KINDS.has(s.kind)) {
        pref.sound = s.kind === 'online' && typeof s.sfName === 'string' && s.sfName
          ? { kind: 'online', sfName: s.sfName }
          : { kind: s.kind as TrackSoundPref['kind'] }
        if (pref.sound.kind === 'online' && !pref.sound.sfName) delete pref.sound
      }
    }
    if (typeof v.volume === 'number' && Number.isFinite(v.volume))
      pref.volume = Math.max(0, Math.min(1.5, v.volume))
    if (typeof v.muted === 'boolean') pref.muted = v.muted
    if (typeof v.name === 'string' && v.name.trim()) pref.name = v.name.trim().slice(0, 60)
    if (Object.keys(pref).length) out[key] = pref
  }
  return out
}

export function readTrackPrefs(scoreName: string): TrackPrefs {
  try {
    return sanitize(JSON.parse(localStorage.getItem(trackPrefsKey(scoreName)) ?? 'null'))
  } catch {
    return {}
  }
}

export function writeTrackPrefs(scoreName: string, prefs: TrackPrefs): void {
  try {
    const clean = sanitize(prefs)
    if (Object.keys(clean).length) localStorage.setItem(trackPrefsKey(scoreName), JSON.stringify(clean))
    else localStorage.removeItem(trackPrefsKey(scoreName))
  } catch {
    /* noop */
  }
}

export function clearTrackPrefs(scoreName: string): void {
  writeTrackPrefs(scoreName, {})
}

/**
 * 曲名被用户修改后，把旧曲名下的音色/音量/静音/自定义名迁到新曲名（新 key 已有值优先）。
 * 返回目标曲名。用于跨页持久化键与用户可编辑标题解耦。
 */
export function migrateTrackPrefsName(oldName: string | null | undefined, newName: string): string {
  const from = oldName?.trim()
  const to = newName.trim() || 'score'
  if (!from || from === to) return to
  const oldPrefs = readTrackPrefs(from)
  if (Object.keys(oldPrefs).length) {
    const toPrefs = readTrackPrefs(to)
    const merged: TrackPrefs = { ...oldPrefs }
    for (const [k, v] of Object.entries(toPrefs)) merged[k] = { ...merged[k], ...v }
    writeTrackPrefs(to, merged)
    clearTrackPrefs(from)
  }
  return to
}

/** 读当前会话曲名（动态读取，避免用户改标题后仍写进 load 时缓存的旧 key） */
export function currentScorePrefsName(): string {
  try {
    return (sessionStorage.getItem('lumiscore.name') ?? '').trim() || 'score'
  } catch {
    return 'score'
  }
}

/** 合并写入单轨偏好；name 传空串 = 清除自定义名 */
export function patchTrackPref(scoreName: string, channel: number, patch: Partial<TrackPref>): void {
  const all = readTrackPrefs(scoreName)
  const key = `t${channel}`
  const next: TrackPref = { ...all[key], ...patch }
  if (next.name !== undefined && !next.name.trim()) delete next.name
  if (Object.keys(next).length) all[key] = next
  else delete all[key]
  writeTrackPrefs(scoreName, all)
}