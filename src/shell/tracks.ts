// 顶栏「音轨」下拉的共享面板（2D / 连线 / 3D 三页一致）。
//
// 按「总轨」分组（两级结构）：
//   · 一级 = 总轨：钢琴1 / 钢琴2 / 小提琴…——同乐器多总轨时按轨名里的
//     序号（「钢琴2 右手」→ 钢琴2）或出现顺序编号；单总轨只显示乐器名；
//   · 二级 = 总轨内的分谱：右手 / 左手 / 和弦 等，折叠挂在总轨下
//     （单轨总轨不可展开）；
//   · 每条子项挂「音色」下拉（自动三级兜底 / 本地钢琴采样 / 合成器 /
//     全部 GM 128 在线音色；未下载的可直接选并自动下载）。
//     选择后立即持久化并显示加载状态与下载/解码进度；加载失败保留原音色
//     发声并提供一键重试，不再静默回退后仍假装已生效。二级行不加音色（跟随总轨）。
// 组行的静音/音量统管组内所有轨；展开后每子轨可单独静音/音量/（3D）点亮颜色。
// 单轨大类行与子项名支持双击重命名（存音轨偏好，跨页/随工程包）。

import { t, onLocaleChange, getLocale } from './i18n'
import { bindTip, bindRangeTip } from './tooltip'
import type { ScorePlayer, MidiTrack, SoundTarget, TrackSoundState } from '../3dpreview/player'
import { INSTRUMENT_NAMES, GM_CHINESE_NAMES, GM_FAMILY_NAMES, type InstrumentId } from '../3dpreview/instruments'
import { GM_PROGRAM_NAMES } from '../3dpreview/smplr-soundfont'
import { listDownloaded, getState as getResState, subscribe as subscribeRes } from '../shared/resource-manager'
import { migrateTrackPrefsName, patchTrackPref, readTrackPrefs, type TrackPrefs } from '../shared/track-prefs'
import { bringToFront } from './layer'

export interface TrackPanelOptions {
  getPlayer(): ScorePlayer | null
  /** 显示每轨颜色选择器（仅 3D） */
  showColor?: boolean
  getColor?(index: number): number
  onColor?(index: number, hex: string): void
  /** 自定义轨名（来自第三页路径重命名）；返回 undefined 时回退到 MIDI 轨名 */
  getTrackName?(index: number): string | undefined
  /** 打开「下载资源」窗口（音色下拉的提示链接用） */
  onOpenCache?: () => void
}

export interface TrackPanelHandle {
  el: HTMLElement
  /** 播放器加载完成 / 换谱后重建 */
  refresh(): void
}

const EXPAND_KEY = 'lumiscore.tracks.groupsExpanded'

function readExpanded(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(EXPAND_KEY) ?? '[]') as unknown
    return new Set(Array.isArray(raw) ? (raw as string[]) : [])
  } catch {
    return new Set()
  }
}
function writeExpanded(set: Set<string>): void {
  try {
    localStorage.setItem(EXPAND_KEY, JSON.stringify([...set]))
  } catch {
    /* noop */
  }
}

interface TrackGroup {
  /** 分组键：乐器 + 总轨序号（无序号 '_' 共享） */
  key: string
  /** 组显示名（钢琴 / 钢琴2 / 小提琴…） */
  label: string
  tracks: MidiTrack[]
}

// ── 分谱（声部）识别 ─────────────────────────────────────────
type Voice = 'right' | 'left' | 'chord' | 'tab' | 'main' | null
const RIGHT_HAND = /(右手|右\s*手|treble|\bright\b|\br\s*h\b|\br\.h\.?)/i
const LEFT_HAND = /(左手|左\s*手|bass clef|\bleft\b|\bl\s*h\b|\bl\.h\.?)/i
const CHORD_LIKE = /(和弦|和声|伴奏|伴唱|chord|accomp)/i
// 指法谱：MuseScore 导出 TAB 谱的轨名可能带 指法/TAB 字样；只用 tablature|\btabs?\b 防误配 "table"
const TAB_LIKE = /(指法谱|指法|六线谱|tablature|\btabs?\b)/i
const MAIN_LIKE = /(主谱|主旋律|主声部|\bmain\b|\blead\b|\bmelody\b)/i

function voiceOf(tr: MidiTrack): Voice {
  const n = tr.name?.trim() ?? ''
  if (RIGHT_HAND.test(n)) return 'right'
  if (LEFT_HAND.test(n)) return 'left'
  if (TAB_LIKE.test(n)) return 'tab'
  if (CHORD_LIKE.test(n)) return 'chord'
  if (MAIN_LIKE.test(n)) return 'main'
  return null
}

/** 中文数字 → 数值：「二」→2、「十二」→12、「二十」→20、「十」→10；解析失败 null */
function cnNumToInt(s: string): number | null {
  const D: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }
  let total = 0
  let unit = 0
  for (const ch of s) {
    const d = D[ch]
    if (d === undefined) return null
    if (d === 10) {
      total += (unit || 1) * 10
      unit = 0
    } else unit = d
  }
  return total + unit
}

/** 轨名中的总轨序号：「钢琴2 右手」→ 2、「Piano 1」→ 1、「吉他二」→ 2；无序号 → null */
function partSeq(tr: MidiTrack): number | null {
  const name = tr.name ?? ''
  const m = /(?:^|[^\d])(\d{1,2})(?!\d)/.exec(name)
  if (m) return Number.parseInt(m[1]!, 10)
  // 中文兜底：只认轨名末尾的中文数字（避免「二胡/三弦」里的字被误当序号）
  const cm = /([一二两三四五六七八九十]{1,3})\s*$/.exec(name.trim())
  if (cm) return cnNumToInt(cm[1]!)
  return null
}

/** 轨道乐器：识别的用映射结果；「右手/左手/和弦」分谱归入钢琴（tab/主谱保持原乐器，吉他指法谱必须归吉他） */
function instOf(tr: MidiTrack): InstrumentId {
  if (tr.instrumentKnown) return tr.instrumentId
  const v = voiceOf(tr)
  return v === 'right' || v === 'left' || v === 'chord' ? 'piano' : tr.instrumentId
}

const GM_FAMILY_LABELS_EN = [
  'Pianos', 'Chromatic Perc.', 'Organs', 'Guitars', 'Bass', 'Strings', 'Ensemble', 'Brass',
  'Reeds', 'Pipes', 'Synth Lead', 'Synth Pad', 'Synth FX', 'Ethnic', 'Percussive', 'Sound FX',
]
function gmFamilyLabel(i: number): string {
  return getLocale() === 'en' ? (GM_FAMILY_LABELS_EN[i] ?? GM_FAMILY_NAMES[i] ?? '') : (GM_FAMILY_NAMES[i] ?? '')
}

export function createTrackPanel(opts: TrackPanelOptions): TrackPanelHandle {
  const box = document.createElement('div')
  box.className = 'sh-tracks'

  const emptyEl = document.createElement('div')
  emptyEl.className = 'sh-tracks__empty'
  box.append(emptyEl)

  // 静音回显一律读播放器真实状态（换谱/重建后不再与发声脱节）
  // 各组展开状态（默认全部折叠）
  const expandedGroups = readExpanded()
  // 首次构建是否已应用过「含 和弦/指法谱/主谱 的大类自动展开」（只应用一次，之后尊重用户折叠）
  let defaultExpandApplied = false
  let lastPrefsName = (() => {
    try { return sessionStorage.getItem('lumiscore.name') || 'score' } catch { return 'score' }
  })()
  // 音轨偏好快照（自定义名）：每次 refresh 重读，rename 后就地更新
  let prefCache: TrackPrefs = readTrackPrefs(scoreName())
  // 每条轨的音色按钮局部刷新器：状态变化只更新对应按钮/进度，不重建整面板（避免关掉打开的弹层）
  const soundUpdaters = new Map<string, () => void>()
  let boundPlayer: ScorePlayer | null = null
  let unbindSound: (() => void) | null = null

  function ensurePlayerSubscription(): void {
    const p = opts.getPlayer()
    if (p === boundPlayer) return
    unbindSound?.()
    unbindSound = null
    boundPlayer = p
    if (p) unbindSound = p.onTrackSound((ids) => {
      for (const id of ids) soundUpdaters.get(id)?.()
    })
  }

  function scoreName(): string {
    try {
      const cur = (sessionStorage.getItem('lumiscore.name') ?? '').trim() || 'score'
      if (cur !== lastPrefsName) lastPrefsName = migrateTrackPrefsName(lastPrefsName, cur)
      return lastPrefsName
    } catch {
      return lastPrefsName
    }
  }
  function prefName(tr: MidiTrack): string | undefined {
    return prefCache[`t${tr.channel}`]?.name
  }

  function trackList(): MidiTrack[] {
    return opts.getPlayer()?.tracks ?? []
  }

  /**
   * 按「总轨」分组（保持首现顺序）：
   * 桶键 = 乐器 + 轨名序号（无序号共享 '_' 桶）；同乐器多桶才显示编号，
   * 编号优先用轨名带的序号，无序号桶按已用最大号递增。
   */
  function groupTracks(tracks: MidiTrack[]): TrackGroup[] {
    const buckets = new Map<string, { instId: InstrumentId; seq: number | null; tracks: MidiTrack[] }>()
    for (const tr of tracks) {
      const instId = instOf(tr)
      const seq = partSeq(tr)
      const key = `${instId}:${seq ?? '_'}`
      let b = buckets.get(key)
      if (!b) {
        b = { instId, seq, tracks: [] }
        buckets.set(key, b)
      }
      b.tracks.push(tr)
    }
    // 乐器内编号：带号桶用自身号，无号桶顺延；乐器只一桶则不编号
    const perInst = new Map<InstrumentId, number>() // 已用最大显示号
    const count = new Map<InstrumentId, number>()
    for (const b of buckets.values()) {
      count.set(b.instId, (count.get(b.instId) ?? 0) + 1)
    }
    const groups: TrackGroup[] = []
    for (const [key, b] of buckets) {
      let label = INSTRUMENT_NAMES[b.instId]
      if ((count.get(b.instId) ?? 0) > 1) {
        let no = b.seq ?? (perInst.get(b.instId) ?? 0) + 1
        if (!b.seq) {
          // 顺延号可能撞上后面带号桶，但显示不冲突即可（带号桶优先自身号）
          while ([...perInst.entries()].some(([k, v]) => k === b.instId && v === no)) no++
        }
        perInst.set(b.instId, Math.max(perInst.get(b.instId) ?? 0, no))
        label = `${INSTRUMENT_NAMES[b.instId]}${no}`
      } else {
        perInst.set(b.instId, 1)
      }
      groups.push({ key, label, tracks: b.tracks })
    }
    return groups
  }

  /** 子项显示名：面板自定义名 → 第三页路径名 → 分谱名（右手/左手…）→ 原名/组名+序号 */
  function subLabel(group: TrackGroup, tr: MidiTrack, i: number): string {
    const custom = prefName(tr) ?? opts.getTrackName?.(tr.channel)
    if (custom?.trim()) return custom
    if (group.tracks.length >= 2) {
      const v = voiceOf(tr)
      if (v === 'right') return t('tracks.rightHand')
      if (v === 'left') return t('tracks.leftHand')
      if (v === 'tab') return t('tracks.tab')
      if (v === 'chord') return t('tracks.chord')
      if (v === 'main') return t('tracks.main')
    }
    const raw = tr.name?.trim()
    if (raw && raw !== group.label) return raw
    if (group.tracks.length >= 2) return `${group.label} ${i + 1}`
    return group.label
  }

  function setMuted(id: string, muted: boolean): void {
    opts.getPlayer()?.setTrackMute(id, muted)
  }

  function makeMute(trackIds: string[], tip: () => string): HTMLInputElement {
    const cb = document.createElement('input')
    cb.type = 'checkbox'
    bindTip(cb, tip)
    cb.addEventListener('change', () => {
      for (const id of trackIds) setMuted(id, cb.checked)
      refresh()
    })
    return cb
  }

  function makeVol(trackIds: string[]): HTMLInputElement {
    const r = document.createElement('input')
    r.type = 'range'
    r.className = 'sh-tracks__range'
    r.min = '0'
    r.max = '150'
    // 初始值读取该轨实际音量（默认 100%），避免 refresh 重建后把用户调过的音量复位
    const p = opts.getPlayer()
    const initV = p && trackIds[0] ? p.getTrackVolume(trackIds[0]!) : 1.0
    r.value = String(Math.round(initV * 100))
    bindRangeTip(r, () => `${t('tracks.volume')} ${r.value}%`)
    r.addEventListener('input', () => {
      const p = opts.getPlayer()
      if (!p) return
      for (const id of trackIds) p.setTrackVolume(id, Number(r.value) / 100)
    })
    return r
  }

  /** 组内是否全部静音（勾选组复选框） */
  function groupMuted(g: TrackGroup): boolean {
    const p = opts.getPlayer()
    return !!p && g.tracks.length > 0 && g.tracks.every((tr) => p.getTrackMute(tr.id))
  }

  /** 双击重命名：就地换成输入框，回车/失焦保存，Esc 取消；空名 = 清除自定义名 */
  function bindRename(el: HTMLElement, tr: MidiTrack, current: () => string): void {
    bindTip(el, () => t('tracks.rename'))
    el.addEventListener('dblclick', (e) => {
      e.stopPropagation()
      const input = document.createElement('input')
      input.type = 'text'
      input.className = 'sh-tracks__rename'
      input.value = current()
      input.maxLength = 60
      input.setAttribute('aria-label', t('tracks.rename'))
      el.replaceWith(input)
      input.focus()
      input.select()
      let done = false
      const commit = (save: boolean): void => {
        if (done) return
        done = true
        if (save) {
          const name = input.value.trim()
          patchTrackPref(scoreName(), tr.channel, { name })
          prefCache = readTrackPrefs(scoreName())
        }
        refresh()
      }
      input.addEventListener('keydown', (ev) => {
        ev.stopPropagation()
        if (ev.key === 'Enter') commit(true)
        else if (ev.key === 'Escape') commit(false)
      })
      input.addEventListener('blur', () => commit(true))
      input.addEventListener('click', (ev) => ev.stopPropagation())
      input.addEventListener('dblclick', (ev) => ev.stopPropagation())
    })
  }

  // ── 音色下拉（每条子项独立；单选大类挂大类行） ──
  function soundStateOf(tr: MidiTrack): TrackSoundState | null {
    return opts.getPlayer()?.getTrackSoundState(tr.id) ?? null
  }

  /** 当前下拉应显值：显示用户选择的目标（loading 时另有进度提示，未生效时另有失败提示） */
  function selectValueOf(tr: MidiTrack): string {
    const tg = soundStateOf(tr)?.target
    if (!tg) return ''
    if (tg.kind === 'pianoSample') return '__piano'
    if (tg.kind === 'synth') return '__synth'
    if (tg.kind === 'online') return tg.sfName
    return ''
  }

  function sourceLabel(src: string): string {
    if (src === 'online') return t('tracks.source.online')
    if (src === 'pianoSample') return t('tracks.sound.piano')
    if (src === 'synth') return t('tracks.sound.synth')
    return t('tracks.sound.loading')
  }

  function loadStatusText(st: TrackSoundState): string {
    const phase = st.phase
    const ratio = Math.max(0, Math.min(1, st.phaseRatio ?? st.progress ?? 0))
    if (phase === 'download') {
      const res = st.target.kind === 'online' ? getResState(st.target.sfName) : undefined
      if (res?.status === 'queued') return t('tracks.sound.queued')
      return t('tracks.sound.downloading', { p: Math.round(ratio * 100) })
    }
    if (phase === 'decode') {
      if (st.phaseLoaded && st.phaseTotal && st.phaseTotal > 1) {
        return t('tracks.sound.decoding', { l: st.phaseLoaded, t: st.phaseTotal })
      }
      return t('tracks.sound.loading')
    }
    return t('tracks.sound.applying')
  }

  function targetOfValue(value: string): SoundTarget {
    if (value === '__piano') return { kind: 'pianoSample' }
    if (value === '__synth') return { kind: 'synth' }
    if (value) return { kind: 'online', sfName: value }
    return { kind: 'auto' }
  }

  // 自绘音色下拉的统一管理：一次只开一个，点外部/Esc 关闭（不依赖浏览器原生 select 弹层）
  let openDd: { el: HTMLElement; btn: HTMLButtonElement } | null = null
  document.addEventListener('pointerdown', (e) => {
    if (!openDd) return
    const t = e.target
    if (t instanceof Node && !openDd.el.contains(t) && t !== openDd.btn) {
      openDd.el.remove()
      openDd.btn.classList.remove('is-open')
      openDd = null
    }
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && openDd) {
      openDd.el.remove()
      openDd.btn.classList.remove('is-open')
      openDd = null
    }
  })

  function buildSoundPick(tr: MidiTrack): { wrap: HTMLElement } {
    ensurePlayerSubscription()
    const wrap = document.createElement('span')
    wrap.className = 'sh-tracks__soundwrap'
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'sh-tracks__sound'
    btn.dataset.trackId = tr.id

    const statusEl = document.createElement('button')
    statusEl.type = 'button'
    statusEl.className = 'sh-tracks__sound-status'
    statusEl.hidden = true
    const statusText = document.createElement('span')
    statusText.className = 'sh-tracks__sound-status-text'
    const statusBar = document.createElement('span')
    statusBar.className = 'sh-tracks__sound-bar'
    const statusFill = document.createElement('i')
    statusBar.append(statusFill)
    statusEl.append(statusText, statusBar)
    statusEl.addEventListener('click', (e) => {
      e.stopPropagation()
      const st = soundStateOf(tr)
      if (st?.error && !st.loading) {
        opts.getPlayer()?.retryTrackSound(tr.id)
        paint()
      }
    })

    const curValue = (): string => selectValueOf(tr)
    const labelOf = (v: string): string => {
      if (v === '') return t('tracks.sound.auto')
      if (v === '__piano') return t('tracks.sound.piano')
      if (v === '__synth') return t('tracks.sound.synth')
      const res = listDownloaded('soundfont').find((s) => s.id === v)
      if (res) return res.label ?? res.name
      const idx = (GM_PROGRAM_NAMES as readonly string[]).indexOf(v)
      if (idx >= 0 && GM_CHINESE_NAMES[idx]) return `${GM_CHINESE_NAMES[idx]} · ${idx + 1}`
      return v
    }
    bindTip(btn, () => {
      const st = soundStateOf(tr)
      if (st?.loading) return `${labelOf(curValue())} · ${loadStatusText(st)}`
      return t('tracks.sound')
    })
    bindTip(statusEl, () => {
      const st = soundStateOf(tr)
      if (!st) return ''
      if (st.error) return `${t('tracks.sound.failedTip')}（${t('tracks.sound.currentIs', { s: sourceLabel(st.source) })}）：${st.error}`
      return loadStatusText(st)
    })
    const paint = (): void => {
      if (soundUpdaters.get(tr.id) !== paint) return
      const st = soundStateOf(tr)
      btn.textContent = ''
      const sp = document.createElement('span')
      sp.className = 'sh-tracks__sound-label'
      sp.textContent = labelOf(curValue())
      const dot = document.createElement('span')
      dot.className = 'sh-tracks__sound-dot'
      dot.hidden = !st?.loading
      const caret = document.createElement('span')
      caret.className = 'sh-tracks__sound-caret'
      caret.textContent = '▾'
      btn.append(sp, dot, caret)
      btn.classList.toggle('is-loading', !!st?.loading)
      btn.classList.toggle('is-failed', !!st?.error && !st?.loading)

      if (st?.loading) {
        statusEl.hidden = false
        statusEl.classList.remove('is-error', 'is-clickable')
        statusEl.tabIndex = -1
        const ratio = Math.max(0, Math.min(1, st.phaseRatio ?? st.progress ?? 0))
        statusText.textContent = loadStatusText(st)
        statusBar.hidden = st.phase === 'download' && ratio <= 0
        statusFill.style.width = `${Math.round(ratio * 100)}%`
      } else if (st?.error) {
        statusEl.hidden = false
        statusEl.classList.add('is-error', 'is-clickable')
        statusEl.tabIndex = 0
        statusText.textContent = t('tracks.sound.notAppliedRetry')
        statusBar.hidden = true
      } else {
        statusEl.hidden = true
        statusEl.classList.remove('is-error', 'is-clickable')
      }
    }

    const close = (): void => {
      if (openDd?.btn === btn) {
        openDd.el.remove()
        openDd = null
        btn.classList.remove('is-open')
      }
    }
    const open = (): void => {
      close()
      const dd = document.createElement('div')
      dd.className = 'sh-tracks__dd'
      const cur = curValue()
      const downloaded = new Set(listDownloaded('soundfont').filter((s) => s.status === 'done').map((s) => s.id))
      const mkItem = (v: string, label: string): HTMLButtonElement => {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'sh-tracks__dd-item' + (v === cur ? ' is-cur' : '')
        const needsDownload = !!v && v !== '__piano' && v !== '__synth' && v !== '__more' && !downloaded.has(v)
        if (needsDownload) {
          b.classList.add('is-remote')
          b.title = t('tracks.sound.autoDownloadHint')
          const nm = document.createElement('span')
          nm.textContent = label
          const tag = document.createElement('span')
          tag.className = 'sh-tracks__dd-tag'
          tag.textContent = '↓'
          b.append(nm, tag)
        } else {
          b.textContent = label
        }
        b.addEventListener('click', (e) => {
          e.stopPropagation()
          if (v === '__more') {
            opts.onOpenCache?.()
          } else {
            opts.getPlayer()?.setTrackSound([tr.id], targetOfValue(v))
          }
          paint()
          close()
        })
        return b
      }
      const mkGrp = (label: string): HTMLElement => {
        const g = document.createElement('div')
        g.className = 'sh-tracks__dd-grp'
        g.textContent = label
        return g
      }
      dd.append(
        mkItem('', t('tracks.sound.auto')),
        mkItem('__piano', t('tracks.sound.piano')),
        mkItem('__synth', t('tracks.sound.synth')),
      )
      for (let fam = 0; fam < 16; fam++) {
        const items: HTMLButtonElement[] = []
        for (let k = 0; k < 8; k++) {
          const idx = fam * 8 + k
          const id = GM_PROGRAM_NAMES[idx] ?? `__${idx}`
          items.push(mkItem(id, `${GM_CHINESE_NAMES[idx] ?? id} · ${idx + 1}`))
        }
        dd.append(mkGrp(gmFamilyLabel(fam)), ...items)
      }
      // 固定的「下载更多音色」入口（不再是浏览器原生 select 弹层，跨浏览器样式一致）
      dd.append(mkGrp(t('tracks.sound.moreGroup')), mkItem('__more', t('tracks.sound.more')))

      dd.addEventListener('click', (e) => e.stopPropagation())
      document.body.append(dd)
      bringToFront(dd)
      const r = btn.getBoundingClientRect()
      const vw = window.innerWidth
      const vh = window.innerHeight
      const margin = 8
      const naturalH = dd.offsetHeight
      const belowSpace = vh - r.bottom - margin
      const aboveSpace = r.top - margin
      const below = belowSpace >= Math.min(240, naturalH) || belowSpace >= aboveSpace
      let room = Math.min(naturalH, vh - margin * 2, below ? belowSpace : aboveSpace)
      let useFullHeight = false
      // 极矮窗口两边都放不下时，直接使用整个视口高度并贴顶，避免 top 为负、
      // 列表头部无法滚动到。
      if (room < 120) {
        room = Math.min(naturalH, Math.max(0, vh - margin * 2))
        useFullHeight = true
      }
      dd.style.position = 'fixed'
      dd.style.maxHeight = `${Math.max(0, Math.floor(room))}px`
      dd.style.overflowY = 'auto'
      dd.style.overscrollBehavior = 'contain'
      const ddW = dd.offsetWidth
      dd.style.left = `${Math.max(margin, Math.min(r.left, Math.max(margin, vw - ddW - margin)))}px`
      let top = useFullHeight
        ? margin
        : below
          ? r.bottom + 4
          : r.top - 4 - dd.offsetHeight
      top = Math.max(margin, Math.min(top, Math.max(margin, vh - dd.offsetHeight - margin)))
      dd.style.top = `${top}px`
      openDd = { el: dd, btn }
      btn.classList.add('is-open')
    }
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      if (openDd?.btn === btn) close()
      else open()
    })
    soundUpdaters.set(tr.id, paint)
    paint()
    wrap.append(btn, statusEl)
    return { wrap }
  }

  function buildGroup(g: TrackGroup): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'sh-tracks__group'
    const multi = g.tracks.length >= 2
    const isOpen = multi && expandedGroups.has(g.key)
    const ids = g.tracks.map((tr) => tr.id)

    // ── 大类行：▸ + 名称 + 聚合静音 + 聚合音量 ──
    // 音色已下移到各子项（独立可调），大类行不再放组级音色。
    const row = document.createElement('div')
    row.className = 'sh-tracks__row sh-tracks__row--group'

    const expandBtn = document.createElement('button')
    expandBtn.type = 'button'
    expandBtn.className = 'sh-tracks__expand'
    expandBtn.textContent = isOpen ? '▾' : '▸'
    expandBtn.style.visibility = multi ? '' : 'hidden'
    if (multi) {
      bindTip(expandBtn, () => (isOpen ? t('tracks.collapse') : t('tracks.expand')))
      expandBtn.addEventListener('click', () => {
        if (expandedGroups.has(g.key)) expandedGroups.delete(g.key)
        else expandedGroups.add(g.key)
        writeExpanded(expandedGroups)
        refresh()
      })
    }

    const nameEl = document.createElement('span')
    nameEl.className = 'sh-tracks__name'
    // 单轨大类：面板自定义名 → 第三页路径名 → 乐器名
    const solo = g.tracks.length === 1 ? g.tracks[0]! : null
    const soloCustom = solo ? (prefName(solo) ?? opts.getTrackName?.(solo.channel)) : undefined
    nameEl.textContent = soloCustom?.trim() || g.label
    nameEl.title = INSTRUMENT_NAMES[instOf(g.tracks[0]!)]

    const mute = makeMute(ids, () => t('tracks.muteAll'))
    mute.checked = groupMuted(g)
    mute.classList.add('sh-tracks__mute--group')
    const vol = makeVol(ids)

    // 单选大类：无子项可展开，音色下拉直接内联在大类行（保持既有形态）
    if (!multi && solo) {
      const soundPick = buildSoundPick(solo)
      bindRename(nameEl, solo, () => nameEl.textContent ?? '')
      row.append(expandBtn, nameEl, soundPick.wrap, mute, vol)
      wrap.append(row)
      return wrap
    }

    row.append(expandBtn, nameEl, mute, vol)
    wrap.append(row)

    // ── 子项（展开才渲染）：每条 MIDI 轨 = 独立子项，音色/静音/音量/颜色各自可调 ──
    if (isOpen) {
      const sub = document.createElement('div')
      sub.className = 'sh-tracks__sub'
      g.tracks.forEach((tr, i) => {
        const r = document.createElement('div')
        r.className = 'sh-tracks__row'
        r.dataset.trackId = tr.id

        const spacer = document.createElement('span')
        spacer.className = 'sh-tracks__indent'

        const nm = document.createElement('span')
        nm.className = 'sh-tracks__name sh-tracks__name--sub'
        nm.textContent = subLabel(g, tr, i)
        bindRename(nm, tr, () => nm.textContent ?? '')

        const soundPick = buildSoundPick(tr)

        const m = makeMute([tr.id], () => t('tracks.mute'))
        m.checked = opts.getPlayer()?.getTrackMute(tr.id) ?? false
        const v = makeVol([tr.id])

        r.append(spacer, nm, soundPick.wrap, m, v)

        if (opts.showColor) {
          const color = document.createElement('input')
          color.type = 'color'
          color.className = 'sh-tracks__color'
          color.value = '#' + (opts.getColor?.(tr.channel) ?? 0).toString(16).padStart(6, '0')
          bindTip(color, () => t('tracks.color'))
          color.addEventListener('input', () => opts.onColor?.(tr.channel, color.value))
          r.append(color)
        }

        sub.append(r)
      })
      wrap.append(sub)
    }

    return wrap
  }

  function refresh(): void {
    ensurePlayerSubscription()
    const tracks = trackList()
    soundUpdaters.clear()
    prefCache = readTrackPrefs(scoreName())
    // 重建面板时收起开着的自绘下拉（按钮已被重建）
    if (openDd) {
      openDd.el.remove()
      openDd = null
    }
    emptyEl.textContent = t('tracks.empty')
    emptyEl.hidden = tracks.length > 0
    // 首次构建到真实音轨时：含 和弦/指法谱/主谱 子项的大类默认展开，
    // 让这些子项不被藏起来（面板初建时 player 还没就绪、轨为空，必须在有轨后应用一次）
    if (!defaultExpandApplied && tracks.length > 0) {
      for (const g of groupTracks(tracks)) {
        if (g.tracks.length >= 2 && g.tracks.some((tr) => {
          const v = voiceOf(tr)
          return v === 'chord' || v === 'tab' || v === 'main'
        })) expandedGroups.add(g.key)
      }
      defaultExpandApplied = true
      writeExpanded(expandedGroups)
    }
    // 保留 emptyEl，重建其余组节点
    Array.from(box.querySelectorAll('.sh-tracks__group')).forEach((n) => { n.remove() })
    for (const g of groupTracks(tracks)) box.append(buildGroup(g))
  }

  // 资源管理器变化（下载/删除音色）→ 仅当已下载音色集合变化时重建下拉，
  // 避免下载进度高频 emit 导致整面板反复重建。
  let lastSfIds = ''
  subscribeRes(() => {
    // 只比较「真正下载完成」的集合：排队/下载中状态变化不改下拉，
    // 而 idle/queued → done 的转变恰好改变该集合 → 触发重建，下载好的音色立刻出现
    const ids = listDownloaded('soundfont')
      .filter((s) => s.status === 'done')
      .map((s) => s.id)
      .sort()
      .join(',')
    if (ids !== lastSfIds) {
      lastSfIds = ids
      refresh()
    }
  })

  onLocaleChange(refresh)
  refresh()

  return { el: box, refresh }
}
