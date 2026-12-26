// 统一界面外壳：顶栏（含收纳/下拉）+ 四步步骤条 + 设置 + 关于 + 帮助。
//
// 设计约定（后面加功能时照这个来）：
//   · 顶栏只放「品牌 / 曲名 / 步骤 / 四个图标入口」，页面自己的按钮一律
//     收纳进「工具 ▾」下拉，保持顶栏单行、精简。
//   · 设置 ▾ 是全局项（语言、主题、动效、清数据），与页面无关，四页一致。
//   · 关于 = 项目介绍 + 版权许可；帮助 = 四步流程 + 格式 + 快捷键 + 常见问题。
//   · 所有偏好写 localStorage，与主应用同键（lumiscore.locale / lumiscore.theme）。

import './shell.css'
import { applyI18n, getLocale, onLocaleChange, setLocale, t, type Locale } from './i18n'
import { bringToFront } from './layer'
import { createSelect } from './select'
import { createUiSurface, hideUiSurface, initUiMode, showUiSurface } from './ui-mode'
import { mountCommandPalette } from './command-palette'
import { registerCommands, getCommands, formatCombo } from './keyboard'
import { openDeviceCenter } from './device-center'
import { initLandscapeChrome } from './layout-mode'
import { getDevicePolicy, initDevicePolicy } from '../shared/device-capabilities'
import {
  activatePreferenceProfile,
  clearImportedProfiles,
  deleteImportedProfile,
  getActiveProfileId,
  getPreferenceProfiles,
  isAutosave,
  setAutosave,
  setAutoClearImported,
  shouldAutoClearImported,
  subscribePreferenceProfiles,
} from '../shared/preference-profiles'
import {
  attachBlankDrag,
  canvasRect,
  createDockRegistry,
  createEdgeLayer,
  isRichLayout,
  onRichChange,
  createSideDocks,
  type DockRegistry,
  type EdgeLayer,
  type Side,
  type SideSlot,
  type Size,
} from './dock'
import { createFloatingWindow, isPlayingNow, type FloatingHandle } from './floating'
import { bindRangeTip, bindTip } from './tooltip'
import { createAudioPrefs, type AudioPrefsHandle } from '../shared/audio-prefs-ui'
import { getNudgeSec, NUDGE_MAX, NUDGE_MIN, setNudgeSec } from '../shared/audio-prefs'
import {
	deleteResource,
	downloadResource,
	formatBytes,
	getDriver,
	listCategories,
	listDownloaded,
	listResources,
	redownloadResource,
	refreshInUse,
	subscribe as subscribeRes,
	type ResCategory,
	type ResState,
	type ResStatus,
} from '../shared/resource-manager'
// 引擎（webmscore）资源：注册 'engine' 分类（来源选择 / 可用性检测 / 手动下载）
import {
	checkAllEngineSources,
	engineStatus,
	preferredEngineSource,
	registerEngineResource,
	retryEngineLoad,
	selectEngineSource,
	subscribeEngine,
} from '../shared/engine-resource'
import { ENGINE_SOURCES, type EngineProbeResult } from '../shared/engine-source'
// 导入贴图资源模块（副作用：注册 'texture' 分类，保证非 3D 页也能看到贴图）
import '../3dpreview/texture-resource'
import { ensureTextureCatalog } from '../3dpreview/texture-resource'
// 导入乐谱资源模块（注册 'score' 分类 + 使用/自定义导入，下载资源页展示网络乐谱）
import { ensureScoreCatalog, importCustomScore, registerScoreLibrary, useScore } from '../shared/score-library'
import { PUB_ROOT } from '../shared/pub-root'
import { ATLAS_BY_ID, ATLAS_DEFAULT, THEME_ATLAS, themeRamp } from '../shared/theme-atlas'
import { icons } from './icons'

// 模块加载即注册乐谱分类（同 smplr-soundfont / texture-resource 的注册时机）
registerScoreLibrary()
registerEngineResource()
initDevicePolicy()
initLandscapeChrome()
initUiMode()

// 平台静态包（vite.lumiscore.config.ts 构建）审核不允许包内出现站外跳转链接：
// 包内不渲染任何可点击的外链入口，但按 GPL 要求以明文保留开源地址与致谢地址；
// 网页版 / 桌面版仍是可点击链接。
const TOY_PACKAGE = import.meta.env.VITE_LUMISCORE_TOY === '1'
const APP_VERSION = 'v0.2.0'
// 开源仓库：指向与当前发布版本一一对应的 tag 源码（GPL 对应源码）
const REPO_URL = 'https://github.com/MoonTheJar/LumiScore'
const GITHUB_URL = `${REPO_URL}/tree/${APP_VERSION}`
const NOTICES_URL = `${REPO_URL}/blob/${APP_VERSION}/THIRD_PARTY_NOTICES.md`
// 反馈入口二选一：GitHub Issues（站外，明文+复制）与 B站图文（站内，toy.navigate）
const FEEDBACK_GH_URL = `${REPO_URL}/issues`
// 仅网页版/桌面版使用；平台静态包在构建期折空，避免包内出现站外短链字符串
const FEEDBACK_BILI_URL = TOY_PACKAGE ? '' : 'https://b23.tv/uG8sv2m'
// b23.tv/uG8sv2m → https://www.bilibili.com/opus/1263373464927993863（19 位纯数字，符合 navigate opus 规则）
const BILI_FEEDBACK_OPUS_ID = '1263373464927993863'

export type ShellStep = 1 | 2 | 3 | 4 | 5

/** 五个步骤的入口地址；步骤条回退与「下一步」都走这张表。 */
// 五个页面同处 pages/<步骤>/（dev 下为 src/<步骤>/，构建镜像一致）。
// 相对解析基准分两套：静态包构建给每页注入了 <base href="../../">（包根），
// 此时 document.baseURI 固定为包根、必须从包根写 pages/<step>/；dev/独立打开
// 无 <base>，基准是当前页面目录，同级互跳用 ../<step>/。宿主吐 /pages/import
// 这类无尾斜杠 URL 时 baseURI 会少算一级，靠 <base> 固定，两套都与此无关。
const BASE_IS_ROOT = typeof document !== 'undefined' && !!document.querySelector('base[href]')
export const STEP_URLS: Record<ShellStep, string> = BASE_IS_ROOT
  ? {
      1: 'pages/import/index.html',
      2: 'pages/2dpreview/index.html',
      3: 'pages/link2d/index.html',
      4: 'pages/3dconfig/index.html',
      5: 'pages/3dpreview/index.html',
    }
  : {
      1: '../import/index.html',
      2: '../2dpreview/index.html',
      3: '../link2d/index.html',
      4: '../3dconfig/index.html',
      5: '../3dpreview/index.html',
    }

// 切语言时同步浏览器标签标题（首屏由各页看门狗设置）。第4页不在本轮范围，留空由其自身管理。
const DOC_TITLE_KEYS: Partial<Record<ShellStep, string>> = {
  1: 'doc.title.1',
  2: 'doc.title.2',
  3: 'doc.title.3',
  5: 'doc.title.5',
}

/** 站内切页前的「离开守卫」：由当前挂载的外壳注入（见 mountShell 的 isDirty）。
 *  返回 true 表示可以离开；null 表示当前页没有守卫，直接放行。 */
let leaveGuard: (() => Promise<boolean>) | null = null
/** 当前外壳所在步骤；用于区分「前进」与「回退」——前进不会丢本页数据，不该弹提示 */
let mountedStep: ShellStep | null = null
/** goStep 已自行决定放行（前进免提示 / 回退已过确认框）：置位后本次切页触发的
 *  beforeunload 不再弹原生提示。否则前进会被原生框拦下（数据其实已存 sessionStorage、
 *  回退可恢复），回退会在确认框之后再弹一次原生框（双重提示）。刷新/关闭不经 goStep，
 *  此 flag 为 false，仍按 dirty 弹原生提示。 */
let stepNavigating = false

/**
 * 步骤跳转：在 lumiscore hash 外壳的 iframe 内时，通知外壳改 hash（不刷新外层、
 * URL 可前进后退）；dev/独立打开时退回普通整页跳转。已挂外壳时先过「离开守卫」。
 */
export function goStep(s: ShellStep): void {
  // 只有「回退」才可能丢数据；前进（下一步）本页内容已被下一页面读取，不弹提示
  const goingBack = mountedStep === null || s <= mountedStep
  if (leaveGuard && goingBack) {
    const guard = leaveGuard
    void guard().then((ok) => {
      if (ok) {
        stepNavigating = true // 已过确认框：切页触发的 beforeunload 不再重复弹原生框
        goStepNow(s)
      }
    })
    return
  }
  stepNavigating = true // 前进免提示（数据已持久化）；回退无守卫时也直接放行
  goStepNow(s)
}

/** 直接切页、跳过离开守卫（调用方已自行确认过「可能丢失编辑内容」，如切谱弹窗） */
export function goStepDirect(s: ShellStep): void {
  stepNavigating = true
  goStepNow(s)
}

/** 跳过离开守卫直接切页（清空数据等由外壳自身发起、不需要提示的场景） */
function goStepNow(s: ShellStep): void {
  const url = STEP_URLS[s]
  if (window.parent && window.parent !== window) {
    // 父壳是 hash 外壳时会回执（nav-ack）；只有父页不是外壳、或没回执时才自己硬跳转。
    // 这道确认是必需的：内层抢先自我导航会在联合历史里多出一条 iframe 记录，
    // 浏览器后退键第一下只退 iframe、地址栏仍停在原步骤（页面内容与 URL 对不上），
    // 要按第二下才真的退回上一步。
    let timer = 0
    const onAck = (e: MessageEvent): void => {
      if (e.origin !== location.origin) return
      const d = e.data as { lumiscore?: string; step?: number } | null
      if (d?.lumiscore !== 'nav-ack' || d.step !== s) return
      window.removeEventListener('message', onAck)
      if (timer) {
        clearTimeout(timer)
        timer = 0
      }
    }
    try {
      window.addEventListener('message', onAck)
      // 只向同源父壳投递（'*' 会向任意嵌入页泄露步骤信息）；非壳父页会忽略此消息，
      // 由下面的超时兜底保证无论父页是否响应都能完成导航。
      window.parent.postMessage({ lumiscore: 'nav', step: s }, location.origin)
    } catch {
      /* 跨域 postMessage 抛错时直接走兜底 */
      window.removeEventListener('message', onAck)
    }
    timer = window.setTimeout(() => {
      window.removeEventListener('message', onAck)
      window.location.href = url
    }, 350)
    return
  }
  window.location.href = url
}

export type ThemeMode = 'light' | 'dark' | 'system'
export interface ShellTool {
  id: string
  label: string
  /** 作为菜单项点击时执行 */
  run?: () => void
  /** 作为下拉内的自定义区块（例如相机面板） */
  node?: HTMLElement
}

export interface ShellNextItem {
  label: string
  /** 语言切换时自动重译 */
  labelKey?: string
  run: () => void
}

export interface ShellOptions {
  /** 当前步骤（决定步骤条高亮与可回退范围） */
  step: ShellStep
  /** 顶栏显示的曲名 */
  title?: string
  /** 收纳进「工具 ▾」的页面操作 */
  tools?: ShellTool[]
  /** 顶栏「音轨」下拉里挂的面板节点（2D/3D 播放页） */
  tracks?: HTMLElement
  /** 顶栏「画面比例」下拉里挂的面板节点（3D 页：裁剪辅助线） */
  aspect?: HTMLElement
  /** 顶栏最右侧的「下一步」；悬停展开 items（如导出 SVG） */
  next?: {
    onNext: () => void
    items?: ShellNextItem[]
  }
  /** 顶栏居中曲名被用户直接修改时回调（一般写入 lumiscore.name 并同步页面） */
  onTitleRename?: (text: string) => void
  /** 追加到帮助弹窗末尾的页面专属说明（HTML 片段） */
  helpExtra?: string
  /** 当前页是否有未导出的改动：为真时，刷新走浏览器原生提示，站内切页弹确认框 */
  isDirty?: () => boolean
  /** 离开提示里点「工程文件」链接时调用（一般打开本页的导出弹窗） */
  onExport?: () => void
}

/** 页面把自己造好的悬浮窗登记进外壳，就能在「悬浮窗 ↔ 顶栏控件」之间切换 */
export interface ShellDockFloatSpec {
  /** 'player' / 'surf' 这类稳定 id，形态与位置都按它持久化 */
  id: string
  /** 顶栏悬停说明与悬浮窗标题（i18n key） */
  titleKey: string
  /** 顶栏图标 / 折叠小图标（同一枚 SVG，两套形态看着是同一个东西） */
  iconHTML: string
  /** 悬浮窗本体与它的内容（切形态时这块 DOM 在窗与下拉之间搬） */
  win: FloatingHandle
  host: HTMLElement
  /** 顶栏常驻的紧凑控件：播放那条用「六点 + 线框播放/暂停 + 无框秒数 + ∨」。
   *  控件里标了 data-dock-caret 的元素负责开合下拉，data-dock-grip 的负责被拖出顶栏。
   *  不传就是普通图标按钮 + 下拉。 */
  mini?: HTMLElement
  /** 钉在功能区最左（播放）；其余按钮不参与排序 */
  leftmost?: boolean
}

export interface ShellHandle {
  topbar: HTMLElement
  /** 注册一个可与顶栏控件互切换的页面悬浮窗 */
  dockFloat: (spec: ShellDockFloatSpec) => void
  setTitle: (text: string) => void
  setTools: (tools: ShellTool[]) => void
  openAbout: () => void
  openHelp: () => void
  /** 打开「下载资源」窗口；可指定初始分类（如 'score'） */
  openCache: (cat?: string) => void
}

// ── 图标 ─────────────────────────────────────────────────────
const SVG = {
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/></svg>',
  help: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.3"/><path d="M12 17h.01"/></svg>',
  dots: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 12h.01M12 12h.01M18 12h.01"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>',
  tracks:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h13M21 18h-1"/><circle cx="16" cy="6" r="2.2" fill="var(--sh-surface)"/><circle cx="10" cy="12" r="2.2" fill="var(--sh-surface)"/><circle cx="19" cy="18" r="2.2" fill="var(--sh-surface)"/></svg>',
  caret: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>',
  aspect:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7V5.5A2.5 2.5 0 0 1 5.5 3H7M17 3h1.5A2.5 2.5 0 0 1 21 5.5V7M21 17v1.5a2.5 2.5 0 0 1-2.5 2.5H17M7 21H5.5A2.5 2.5 0 0 1 3 18.5V17"/><rect x="7.5" y="7.5" width="9" height="9" rx="1" stroke-dasharray="2.6 2.2"/></svg>',
  detach:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><path d="M14 4h6v6M20 4l-9 9"/></svg>',
} as const

// ── 颜色主题（9 套主题，数据源 theme-atlas；浅/深色各一套） ──
export function getAccent(): string {
  const v = readPref('lumiscore.accent')
  return v && ATLAS_BY_ID[v] ? v : ATLAS_DEFAULT
}
export function setAccent(id: string): void {
  if (!ATLAS_BY_ID[id]) return
  writePref('lumiscore.accent', id)
  paintAccent()
}
/** 旧版六色强调色 → 九色主题；只在遇到旧存档时写一次。 */
const LEGACY_ACCENT_MAP: Record<string, string> = {
  blue: 'dailan',
  purple: 'jinzi',
  green: 'zhuqing',
  orange: 'hupo',
  rose: 'yanzhi',
  cyan: 'canglang',
}
/** 首屏内联脚本与这里共用同一份映射（五页 index.html 里各有一份精简正则）。 */
function normalizeAccentPref(): string {
  const stored = readPref('lumiscore.accent')
  if (stored && ATLAS_BY_ID[stored]) return stored
  const next = stored ? (LEGACY_ACCENT_MAP[stored] ?? ATLAS_DEFAULT) : ATLAS_DEFAULT
  if (stored) writePref('lumiscore.accent', next)
  return next
}
function paintAccent(): void {
  document.documentElement.dataset.accent = normalizeAccentPref()
}

function iconBtn(svg: string, ariaKey: string): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = 'sh-icon-btn'
  if (ariaKey !== 'topbar.playback') b.dataset.i18nAria = ariaKey
  b.setAttribute('aria-label', ariaKey === 'topbar.playback' ? playCtlLabel() : t(ariaKey))
  b.innerHTML = svg
  addMenuLabel(b, ariaKey)
  // 宽屏/中窄屏只剩图标，靠悬停气泡说明；第二行与侧栏里文字已经写在按钮上了
  bindTip(b, () => {
    const lab = b.querySelector('.sh-menu__label')
    const text = ariaKey === 'topbar.playback' ? playCtlLabel() : t(ariaKey)
    return lab && getComputedStyle(lab).display === 'none' ? text : ''
  })
  return b
}

/**
 * 图标按钮里补一个文字标签：竖屏第二行与超宽屏侧栏里显示（CSS 控制显隐），
 * 宽屏只有图标、靠悬停气泡说明。
 */
function addMenuLabel(btn: HTMLElement, labelKey: string): void {
  const label = document.createElement('span')
  label.className = 'sh-menu__label'
  // topbar.playback 尚未进字典：不能留 data-i18n，否则 applyI18n 会把 key 本身写回。
  if (labelKey !== 'topbar.playback') label.dataset.i18n = labelKey
  label.textContent = labelKey === 'topbar.playback' ? playCtlLabel() : t(labelKey)
  btn.append(label)
}

/** 不改 i18n 字典的过渡文案：若以后补了 topbar.playback，自动优先使用。 */
function playCtlLabel(): string {
  const key = 'topbar.playback'
  const raw = t(key)
  if (raw !== key) return raw
  return getLocale() === 'en' ? 'Playback' : '播控'
}



/** 下拉顶部的浮窗入口；后续补 key 时无需再改结构。 */
function floatPanelLabel(): string {
  const key = 'dock.floatPanel'
  const raw = t(key)
  if (raw !== key) return raw
  return getLocale() === 'en' ? 'Drag out as a floating window' : '拖出为悬浮窗'
}

function dockTitleLabel(key: string): string {
  if (key === 'topbar.playback') return playCtlLabel()
  const raw = t(key)
  return raw === key ? (key === 'topbar.tools' ? (getLocale() === 'en' ? 'Tools' : '工具') : raw) : raw
}

// ── 偏好（主题 / 动效 / 顶栏收纳） ─────────────────────────────
function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function writePref(key: string, v: string): void {
  try {
    localStorage.setItem(key, v)
  } catch {
    /* noop */
  }
}

let media: MediaQueryList | null = null
function systemDark(): boolean {
  media ??= window.matchMedia('(prefers-color-scheme: dark)')
  return media.matches
}

export function getThemeMode(): ThemeMode {
  const v = readPref('lumiscore.theme')
  return v === 'light' || v === 'dark' || v === 'system' ? v : 'system'
}

/** 实际生效的深浅色：「跟随系统」+ 深色 OS 也是深色。
 *  凡是要按深浅色分支的地方都走这里，别只判 getThemeMode() === 'dark'。 */
export function isDarkTheme(): boolean {
  const mode = getThemeMode()
  return mode === 'dark' || (mode === 'system' && systemDark())
}

/** 黑底白谱是深色模式专属的显示反色：浅色模式下挂起（偏好仍留着，切回深色自动恢复），
 *  否则浅色界面配一张反色黑谱，顶栏/播放条还会被 body.dark2d 的选择器染成深色那套。 */
export function paintDark2d(): void {
  let on = false
  try {
    on = sessionStorage.getItem('lumiscore.dark2d') === '1'
  } catch {
    /* noop */
  }
  document.body.classList.toggle('dark2d', on && isDarkTheme())
}

function paintTheme(): void {
  document.documentElement.dataset.theme = isDarkTheme() ? 'dark' : 'light'
  paintDark2d()
}

export function setThemeMode(mode: ThemeMode): void {
  writePref('lumiscore.theme', mode)
  paintTheme()
}

function isReducedMotion(): boolean {
  return readPref('lumiscore.motion') === 'reduced'
}
function setReducedMotion(v: boolean): void {
  writePref('lumiscore.motion', v ? 'reduced' : 'full')
  document.documentElement.dataset.motion = v ? 'reduced' : 'full'
}

// ── 关于 / 帮助 内容 ─────────────────────────────────────────
/** 开源引用条目：name 可点击展开作者/协议/用途/主页 */
interface OssItem {
  name: string
  author: string
  license: string
  url: string
  use: string
  useEn: string
  /** 自研模块的开放状态；第三方条目留空。 */
  status?: 'bundled' | 'soon'
}
interface OssGroup {
  id: 'runtime' | 'audio' | 'fonts' | 'dev' | 'design' | 'internal'
  items: OssItem[]
}
const OSS_GROUPS: OssGroup[] = [
  {
    id: 'runtime',
    items: [
      { name: 'three.js', author: 'mrdoob & contributors', license: 'MIT', url: 'https://github.com/mrdoob/three.js', use: 'WebGL 3D 渲染、轨道相机、几何与后期处理', useEn: 'WebGL rendering, rail camera, geometry and post-processing' },
      { name: 'Tone.js', author: 'Yotam Mann & contributors', license: 'MIT', url: 'https://github.com/Tonejs/Tone.js', use: 'Web Audio 调度、合成器、采样播放与主输出链', useEn: 'Web Audio scheduling, synths, samplers and output chain' },
      { name: '@tonejs/midi', author: 'Yotam Mann & contributors', license: 'MIT', url: 'https://github.com/Tonejs/Midi', use: 'MIDI 文件解析', useEn: 'MIDI file parsing' },
      { name: 'smplr', author: 'danigb & contributors', license: 'MIT', url: 'https://github.com/danigb/smplr', use: '在线 SoundFont 采样加载与播放', useEn: 'Online SoundFont loading and playback' },
      { name: 'opentype.js', author: 'Frederik De Bleser & contributors', license: 'MIT', url: 'https://github.com/opentypejs/opentype.js', use: '字体轮廓解析、谱面文字转路径与 3D 文字', useEn: 'Glyph parsing, text-to-path conversion and 3D text' },
      { name: 'fonteditor-core', author: 'kekee000、junmer、pumpkinzomb & contributors', license: 'MIT', url: 'https://github.com/kekee000/fonteditor-core', use: '将网络字体的 WOFF2 解码为 sfnt，再提取文字轮廓', useEn: 'Decodes WOFF2 web fonts to sfnt for glyph extraction' },
      { name: 'fflate', author: 'Arjun Barrett (101arrowz)', license: 'MIT', url: 'https://github.com/101arrowz/fflate', use: 'ZIP 打包与解包：MXL、工程 ZIP 和清单', useEn: 'ZIP creation and extraction for MXL and project packages' },
      { name: 'polygon-clipping', author: 'Mike Fogel & contributors', license: 'MIT', url: 'https://github.com/mfogel/polygon-clipping', use: '第五页 SVG 轮廓的二维多边形并集', useEn: '2D polygon union for page-5 SVG outlines' },
      { name: 'Verovio', author: 'Laurent Pugin & contributors', license: 'LGPL-3.0-or-later', url: 'https://github.com/rism-digital/verovio', use: 'MusicXML 排版、2D SVG 与时间映射', useEn: 'MusicXML engraving, 2D SVG and timemaps' },
      { name: 'webmscore', author: 'LibreScore contributors', license: 'GPL-3.0（上游 LICENSE.GPL；各组成部分按其声明）', url: 'https://github.com/LibreScore/webmscore', use: '浏览器内 MuseScore 转换内核：mscz/mscx、Guitar Pro 等格式', useEn: 'In-browser MuseScore conversion for mscz/mscx and Guitar Pro' },
      { name: 'MuseScore', author: 'MuseScore contributors', license: 'GPL（具体版本见上游许可）', url: 'https://github.com/musescore/MuseScore', use: '由 webmscore 承载的乐谱解析与转换代码', useEn: 'Score parsing and conversion code distributed through webmscore' },
      { name: 'mediabunny', author: 'Vanilagy & contributors', license: 'MPL-2.0', url: 'https://github.com/vanilagy/mediabunny', use: 'MP4 视频封装与音视频编码输出', useEn: 'MP4 muxing and audio/video encoding' },
    ],
  },
  {
    id: 'audio',
    items: [
      { name: 'midi-js-soundfonts · FluidR3_GM', author: 'Frank Wen（音色）；gleitz / MIDI.js 项目（预渲染与整理）', license: 'CC BY 3.0', url: 'https://github.com/gleitz/midi-js-soundfonts', use: '在线 GM 音色；只有用户选择下载或把音色本体打入工程包时才分发对应文件', useEn: 'Online GM instruments; files are distributed only when downloaded or bundled into a project ZIP' },
      { name: 'tonejs-instruments · piano samples', author: 'nbrosowsky 与采样贡献者；原始来源见上游 sample-source-info', license: '代码 MIT；采样 CC BY 3.0', url: 'https://github.com/nbrosowsky/tonejs-instruments', use: '随包钢琴兜底采样 A1–A7、C8；上游对采样做过剪辑与一致性处理', useEn: 'Bundled A1–A7/C8 piano fallback samples; edited and normalized upstream' },
      { name: 'Poly Haven Textures', author: 'Poly Haven 及各材质作者', license: 'CC0（以各资产页面为准）', url: 'https://polyhaven.com/textures', use: '用户主动选择下载的在线 PBR 贴图', useEn: 'Online PBR textures downloaded when selected by the user' },
    ],
  },
  {
    id: 'fonts',
    items: [
      { name: 'Bravura', author: 'Steinberg Media Technologies', license: 'SIL OFL 1.1', url: 'https://www.smufl.org/fonts/bravura/', use: 'SMuFL 乐谱字体（符头 / 术语 / 记号）', useEn: 'SMuFL music font (noteheads, terms)' },
      { name: 'Leland', author: 'Martin Keary、Simon Smith；MuseScore 项目', license: 'SIL OFL 1.1', url: 'https://github.com/MuseScore/MuseScore/tree/master/fonts/leland', use: '随包 SMuFL 乐谱字形，用于文字转路径与 3D 乐谱文字', useEn: 'Bundled SMuFL glyphs for text-to-path and 3D score text' },
      { name: 'Liberation', author: 'Red Hat, Inc.、Google Inc. 及 Liberation 贡献者', license: 'SIL OFL 1.1', url: 'https://github.com/liberationfonts/liberation-fonts', use: '随包西文与谱面文本字体', useEn: 'Bundled Latin and score-text font' },
      { name: 'Noto（中文子集）', author: 'The Noto Project Authors', license: 'SIL OFL 1.1', url: 'https://fonts.google.com/noto', use: '随包中文常用字子集，用于 2D/3D 文字', useEn: 'Bundled common Chinese character subset for 2D/3D text' },
      { name: 'Inter', author: 'The Inter Project Authors', license: 'SIL OFL 1.1', url: 'https://github.com/rsms/inter', use: '界面西文字体；系统未安装时使用系统字体回退', useEn: 'Latin UI font with system-font fallbacks' },
      { name: 'JetBrains Mono', author: 'The JetBrains Mono Project Authors', license: 'SIL OFL 1.1', url: 'https://github.com/JetBrains/JetBrainsMono', use: '开发与实验界面的等宽字体回退', useEn: 'Monospace fallback for developer and lab interfaces' },
      { name: 'Instrument Serif', author: 'The Instrument Serif Project Authors', license: 'SIL OFL 1.1', url: 'https://github.com/Instrument/instrument-serif', use: 'preset-lab 实验页展示字体，不属于五步主流程', useEn: 'Display font for the separate preset-lab, not the five-step workflow' },
    ],
  },
  {
    id: 'dev',
    items: [
      { name: 'TypeScript', author: 'Microsoft', license: 'Apache-2.0', url: 'https://www.typescriptlang.org/', use: '类型系统与编译检查', useEn: 'Type system and compile checks' },
      { name: 'Vite', author: 'VoidZero & contributors', license: 'MIT', url: 'https://vite.dev/', use: '开发服务器与构建工具', useEn: 'Dev server and bundler' },
      { name: 'Vitest', author: 'Vitest contributors', license: 'MIT', url: 'https://vitest.dev/', use: '单元测试框架', useEn: 'Unit test framework' },
      { name: 'Biome', author: 'Biome contributors', license: 'MIT OR Apache-2.0', url: 'https://biomejs.dev/', use: '代码检查', useEn: 'Linting' },
      { name: 'esbuild', author: 'Evan Wallace & contributors', license: 'MIT', url: 'https://esbuild.github.io/', use: '示例数据生成脚本打包', useEn: 'Bundling the sample-data generator' },
      { name: 'Playwright', author: 'Microsoft', license: 'Apache-2.0', url: 'https://playwright.dev/', use: '真实浏览器流程冒烟测试', useEn: 'Browser workflow smoke tests' },
      { name: '@resvg/resvg-js', author: 'yisibl & contributors', license: 'MPL-2.0', url: 'https://github.com/yisibl/resvg-js', use: '将 SVG 图标源文件渲染为 PNG 图标', useEn: 'Renders SVG icon sources to PNG' },
      { name: 'jsdom', author: 'jsdom contributors', license: 'MIT', url: 'https://github.com/jsdom/jsdom', use: '部分单元测试的 DOM 环境', useEn: 'DOM environment for selected unit tests' },
      { name: '@vitest/coverage-v8', author: 'Vitest contributors', license: 'MIT', url: 'https://github.com/vitest-dev/vitest', use: 'V8 覆盖率报告（可选命令）', useEn: 'Optional V8 coverage reports' },
    ],
  },
  {
    id: 'design',
    items: [
      { name: 'midee', author: 'Aayush Dutt', license: '设计参考；未引入其代码', url: 'https://github.com/aayushdutt/midee', use: '早期界面与艺术风格参考', useEn: 'Early UI and art-direction reference' },
    ],
  },
  {
    id: 'internal',
    items: [
      { name: 'MusicXML 结构 / 小节时值校验内核与修复闸门', author: 'LumiScore 自研', license: '', url: '', status: 'soon', use: 'measure-core v2.1 与 score-gate v1.1；当前随项目使用，计划整理后单独开源', useEn: 'measure-core v2.1 and score-gate v1.1; bundled now, planned for a separate open-source release' },
      { name: '五步流程、外壳与快捷键', author: 'LumiScore 自研', license: '', url: '', status: 'bundled', use: '流程路由、偏好、工程包、帮助、命令面板与播放快捷键', useEn: 'Workflow routing, preferences, project packages, help, command palette and playback shortcuts' },
      { name: '导入与预处理管线', author: 'LumiScore 自研', license: '', url: '', status: 'bundled', use: '格式识别、自动矫正、反复展开、音符 ID 与导入日志', useEn: 'Format detection, correction, repeat expansion, note IDs and import logs' },
      { name: '2D 谱面检查与微调', author: 'LumiScore 自研', license: '', url: '', status: 'bundled', use: '符号选择、拖动、文字与排版编辑，以及 SVG 导出', useEn: 'Selection, movement, text and layout edits, plus SVG export' },
      { name: '第三页连线与 AI 数据交换', author: 'LumiScore 自研', license: '', url: '', status: 'bundled', use: '自动/手动连线、锚点、路径颜色、校验及 Markdown/JSON 数据契约；AI 处理由用户使用外部工具完成', useEn: 'Automatic/manual links, anchors, path colors, validation and Markdown/JSON exchange; AI processing happens in the user’s external tool' },
      { name: '3D 场景、确定性内核与导出', author: 'LumiScore 自研', license: '', url: '', status: 'bundled', use: '小球与拖尾、材质、相机、点亮、时间轴、视频/模型/SVG 导出', useEn: 'Balls and trails, materials, cameras, lighting, timeline and video/model/SVG export' },
      { name: 'MIDI 对齐与播放控制', author: 'LumiScore 自研', license: '', url: '', status: 'bundled', use: '符头与 MIDI 事件对齐、统一播放头和音色兜底链', useEn: 'Head-to-MIDI alignment, unified playback clock and sound fallback chain' },
    ],
  },
]

const FORMATS: Record<Locale, string[]> = {
  'zh-CN': ['MIDI .mid .midi .kar', 'MusicXML .xml .musicxml', 'MXL .mxl', 'MuseScore .mscz .mscx', 'GuitarPro .gp .gp3 .gp4 .gp5 .gpx .gtp .ptb'],
  en: ['MIDI .mid .midi .kar', 'MusicXML .xml .musicxml', 'MXL .mxl', 'MuseScore .mscz .mscx', 'GuitarPro .gp .gp3 .gp4 .gp5 .gpx .gtp .ptb'],
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag)
  if (className) n.className = className
  if (text !== undefined) n.textContent = text
  return n
}

// 资源名/分类/id 部分来自 Poly Haven 等外部 API，拼进 innerHTML 前必须转义，
// 否则恶意或被打断的响应可注入脚本（XSS）。
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;',
  )
}

/** 长按 520ms 触发（触屏/鼠标均可）；拖动、移出或提前松手取消。
 *  触发后吞掉紧随其后的 click，避免打开彩蛋的同时误切主题。
 *  键盘替代：Alt+Enter。 */
function bindLongPress(el: HTMLElement, onLong: () => void): void {
  let timer = 0
  let fired = false
  let x = 0
  let y = 0
  const clear = (): void => {
    if (timer) window.clearTimeout(timer)
    timer = 0
  }
  el.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    fired = false
    x = e.clientX
    y = e.clientY
    clear()
    timer = window.setTimeout(() => {
      timer = 0
      fired = true
      onLong()
    }, 520)
  })
  el.addEventListener('pointermove', (e) => {
    if (timer && Math.hypot(e.clientX - x, e.clientY - y) > 10) clear()
  })
  el.addEventListener('pointerup', clear)
  el.addEventListener('pointercancel', clear)
  el.addEventListener('pointerleave', clear)
  el.addEventListener('contextmenu', (e) => e.preventDefault())
  el.addEventListener(
    'click',
    (e) => {
      if (!fired) return
      fired = false
      e.preventDefault()
      e.stopImmediatePropagation()
    },
    true,
  )
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.altKey) {
      e.preventDefault()
      onLong()
    }
  })
}

// ── 弹窗骨架 ─────────────────────────────────────────────────
function createModal(id: string, titleKey: string): { wrap: HTMLElement; fill: (html: string) => void } {
  const wrap = createUiSurface(id)
  wrap.hidden = true
  wrap.setAttribute('role', 'dialog')
  wrap.setAttribute('aria-modal', 'true')

  const card = el('div', 'sh-modal__card')
  const head = el('div', 'sh-modal__head')
  const h2 = el('h2')
  h2.id = `${id}-title`
  wrap.setAttribute('aria-labelledby', h2.id)
  h2.dataset.i18n = titleKey
  h2.textContent = t(titleKey)
  const close = el('button', 'sh-icon-btn')
  close.type = 'button'
  close.textContent = '×'
  close.setAttribute('aria-label', t('common.close'))
  head.append(h2, el('div', 'sh-spacer'), close)

  const body = el('div', 'sh-modal__body')
  card.append(head, body)
  wrap.append(card)
  document.body.append(wrap)

  close.addEventListener('click', () => {
    hideUiSurface(wrap)
  })
  wrap.addEventListener('click', (e) => {
    if (e.target === wrap) hideUiSurface(wrap)
  })
  wrap.addEventListener('cancel', (e) => {
    e.preventDefault()
    hideUiSurface(wrap)
  })

  // 焦点：打开时移入、关闭时还给原处。原来弹窗只在屏幕上「出现」，键盘用户按 Tab
  // 仍从页面顶部开始；关掉后焦点掉回 body，读屏直接丢失上下文。
  // 各页是直接写 wrap.hidden 的（about/help/cache 都这样），所以用属性观察挂钩子，
  // 不强求调用方改走 open()/close()。
  const focusables = (): HTMLElement[] =>
    Array.from(
      card.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((x) => !x.hasAttribute('disabled') && x.offsetParent !== null)
  let prevFocus: HTMLElement | null = null
  new MutationObserver(() => {
    if (wrap.hidden) {
      hideUiSurface(wrap)
      prevFocus?.focus?.()
      prevFocus = null
      return
    }
    prevFocus = document.activeElement as HTMLElement | null
    showUiSurface(wrap)
    const f = focusables()
    // 优先落进正文第一个可操作项（[0] 是标题栏的关闭按钮，直接聚焦它不太自然）
    ;(f[1] ?? f[0])?.focus()
  }).observe(wrap, { attributes: true, attributeFilter: ['hidden'] })
  // 焦点陷阱：Tab 到最后一个就不再跑到背后的页面里去
  wrap.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || wrap.hidden) return
    const f = focusables()
    if (!f.length) return
    const first = f[0]!
    const last = f[f.length - 1]!
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  })

  return {
    wrap,
    fill: (html: string) => {
      body.innerHTML = html
      applyI18n(body)
    },
  }
}

export { createModal }

export interface ConfirmOptions {
  title?: string
  message: string
  confirmText?: string
  cancelText?: string
  /** 危险操作：确认按钮用红色，焦点默认落在取消上，避免误回车 */
  danger?: boolean
  /** 追加在说明文字后的可点击链接（主题色 + 下划线）；点击后关闭弹窗并回调 */
  linkText?: string
  onLink?: () => void
}

let activeConfirm: HTMLElement | null = null
let closeActiveConfirm: (() => void) | null = null
/** 通用确认弹窗：替代原生 confirm()，样式随外壳令牌，返回 Promise<boolean>。
 *  带焦点移入/陷阱/归还与 Esc/背板关闭；同一时间只保留一个确认弹窗。 */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  closeActiveConfirm?.()
  return new Promise((resolve) => {
    const prevFocus = document.activeElement as HTMLElement | null
    const wrap = createUiSurface()
    wrap.setAttribute('role', 'dialog')
    wrap.setAttribute('aria-modal', 'true')
    const card = el('div', 'sh-modal__card')
    card.style.width = 'min(400px, 100%)'
    const head = el('div', 'sh-modal__head')
    const title = el('h2', undefined, opts.title ?? t('confirm.title'))
    title.id = 'confirm-dialog-title'
    wrap.setAttribute('aria-labelledby', title.id)
    head.append(title)
    const body = el('div', 'sh-modal__body')
    const p = el('p')
    p.style.margin = '12px 0 0'
    p.append(document.createTextNode(opts.message))
    let linkEl: HTMLAnchorElement | null = null
    if (opts.linkText) {
      linkEl = el('a', 'sh-inline-link', opts.linkText) as HTMLAnchorElement
      linkEl.href = '#'
      linkEl.addEventListener('click', (e) => {
        e.preventDefault()
        close(false)
        opts.onLink?.()
      })
      p.append(linkEl)
    }
    body.append(p)
    const foot = el('div', 'sh-modal__foot')
    const cancel = el('button', 'sh-btn', opts.cancelText ?? t('confirm.cancel'))
    cancel.type = 'button'
    const ok = el(
      'button',
      opts.danger ? 'sh-btn sh-btn--danger' : 'sh-btn sh-btn--primary',
      opts.confirmText ?? t('confirm.ok'),
    )
    ok.type = 'button'
    foot.append(cancel, ok)
    card.append(head, body, foot)
    wrap.append(card)
    document.body.append(wrap)
    activeConfirm = wrap
    bringToFront(wrap)
    showUiSurface(wrap)

    let done = false
    const close = (result: boolean): void => {
      if (done) return
      done = true
      activeConfirm = null
      closeActiveConfirm = null
      hideUiSurface(wrap)
      wrap.remove()
      document.removeEventListener('keydown', onKey, true)
      prevFocus?.focus?.()
      resolve(result)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close(false)
      } else if (e.key === 'Enter') {
        if (document.activeElement === linkEl) return // 交给链接自身的 click
        e.preventDefault()
        e.stopPropagation()
        close(document.activeElement !== cancel)
      } else if (e.key === 'Tab') {
        e.preventDefault()
        const list: HTMLElement[] = [cancel, ok]
        if (linkEl) list.push(linkEl)
        const i = list.indexOf(document.activeElement as HTMLElement)
        const dir = e.shiftKey ? -1 : 1
        const n = i < 0 ? 0 : (i + dir + list.length) % list.length
        list[n]?.focus()
      }
    }
    closeActiveConfirm = () => close(false)
    document.addEventListener('keydown', onKey, true)
    cancel.addEventListener('click', () => close(false))
    ok.addEventListener('click', () => close(true))
    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) close(false)
    })
    ;(opts.danger ? cancel : ok).focus()
  })
}

/** 站内离开提示：确认框样式同外壳，正文后挂「工程文件」链接，点了直接开导出弹窗。
 *  返回 true 表示可以离开。 */
function confirmLeave(onExport?: () => void): Promise<boolean> {
  const opts: ConfirmOptions = {
    title: t('leave.title'),
    message: t('leave.msg'),
    confirmText: t('leave.confirm'),
    cancelText: t('leave.stay'),
  }
  if (onExport) {
    opts.linkText = t('leave.export')
    opts.onLink = onExport
  }
  return confirmDialog(opts)
}

let globalToastBox: HTMLDivElement | null = null
/** 全局轻提示（供各页复用，免自造）：ok/err 两种，4.5s 自动消失，点击即关。 */
export function showToast(msg: string, kind: 'ok' | 'err' = 'ok'): void {
  if (!globalToastBox) {
    globalToastBox = el('div', 'sh-toasts')
    globalToastBox.setAttribute('aria-live', 'polite')
    document.body.append(globalToastBox)
  }
  const box = globalToastBox
  while (box.children.length >= 3) box.firstElementChild?.remove()
  const node = el('div', `sh-toast${kind === 'ok' ? ' is-ok' : ' is-err'}`)
  node.textContent = msg
  node.addEventListener('click', () => node.remove())
  box.append(node)
  setTimeout(() => node.remove(), 4500)
}

function aboutHtml(): string {
  const isEn = getLocale() === 'en'
  const groups = OSS_GROUPS.map((g) => {
    const items = g.items
      .map((it) => {
        const internal = g.id === 'internal'
        const statusKey = it.status === 'soon' ? 'about.internal.soon' : 'about.internal.bundled'
        const lic = internal ? t(statusKey) : it.license
        const detail = internal
          ? `<div class="sh-oss__row"><span class="sh-oss__k">${t('about.oss.author')}</span><span>${it.author}</span></div>
             <div class="sh-oss__row"><span class="sh-oss__k">${t('about.oss.status')}</span><span>${t(statusKey)}</span></div>
             <div class="sh-oss__row"><span class="sh-oss__k">${t('about.oss.usage')}</span><span>${isEn ? it.useEn : it.use}</span></div>`
          : `
          <div class="sh-oss__row"><span class="sh-oss__k">${t('about.oss.author')}</span><span>${it.author}</span></div>
          <div class="sh-oss__row"><span class="sh-oss__k">${t('about.oss.license')}</span><span>${it.license}</span></div>
          <div class="sh-oss__row"><span class="sh-oss__k">${t('about.oss.usage')}</span><span>${isEn ? it.useEn : it.use}</span></div>
          ${it.url ? `<div class="sh-oss__row"><span class="sh-oss__k">${t('about.oss.home')}</span>${TOY_PACKAGE ? `<span>${it.url}</span>` : `<a href="${it.url}" target="_blank" rel="noopener">${it.url}</a>`}</div>` : ''}`
        return `<details class="sh-oss__item${internal ? ' sh-oss__item--internal' : ''}">
          <summary><span class="sh-oss__name">${it.name}</span><em>${lic}</em><i class="sh-oss__chev">▸</i></summary>
          <div class="sh-oss__detail">${detail}</div>
        </details>`
      })
      .join('')
    return `<h3>${t(`about.oss.${g.id}`)}</h3><div class="sh-oss">${items}</div>`
  }).join('')
  return `
    <p style="margin:12px 0 0">${t('about.tagline')}</p>
    <p>${t('about.intro')}</p>
    <div class="sh-about-gh">
      ${TOY_PACKAGE ? `<span class="sh-about-gh__link" aria-label="${t('settings.github.aria')}">
        <span class="sh-about-gh__icon">${icons.github(18)}</span>
        <span class="sh-about-gh__text">
          <strong>${t('about.github.label')}</strong>
          <em>${t('about.github.desc')}</em>
          <em class="sh-about-gh__url">${GITHUB_URL}</em>
        </span>
      </span>` : `<a class="sh-about-gh__link" href="${GITHUB_URL}" target="_blank" rel="noopener" aria-label="${t('settings.github.aria')}">
        <span class="sh-about-gh__icon">${icons.github(18)}</span>
        <span class="sh-about-gh__text">
          <strong>${t('about.github.label')}</strong>
          <em>${t('about.github.desc')}</em>
        </span>
      </a>`}
    </div>
    <p>${t('about.privacy')}</p>
    <h3 data-i18n="about.legal"></h3>
    <p>${t('about.legal.note')}</p>
    ${TOY_PACKAGE ? `<p>${t('about.notices.link')}<br><span>${NOTICES_URL}</span></p>` : `<p><a href="${NOTICES_URL}" target="_blank" rel="noopener">${t('about.notices.link')}</a></p>`}
    ${groups}
    <p style="margin-top:12px;font-size:12px">${t('about.copyright')} · ${APP_VERSION}</p>
  `
}

function helpHtml(helpExtra?: string): string {
  const flow = [1, 2, 3, 4, 5]
    .map(
      (n) => `<div class="sh-flow__row">
        <div class="sh-flow__n">${n}</div>
        <div>
          <div class="sh-flow__t">${t(`help.flow.${n}.t`)}</div>
          <div class="sh-flow__d">${t(`help.flow.${n}.d`)}</div>
        </div>
      </div>`,
    )
    .join('')
  const chips = FORMATS[getLocale()].map((f) => `<span class="sh-chip">${f}</span>`).join('')
  const faq = [1, 2, 3]
    .map(
      (n) => `<div class="sh-flow__row">
        <div class="sh-flow__n">?</div>
        <div>
          <div class="sh-flow__t">${t(`help.faq.${n}.q`)}</div>
          <div class="sh-flow__d">${t(`help.faq.${n}.a`)}</div>
        </div>
      </div>`,
    )
    .join('')
  // 快捷键清单分两组：
  // ① 播放控制（第 2/3/5 页的播放条）固定列出——高频键位不因当前页没有播放器而被藏掉；
  // ② 全局与本页命令动态取自注册中心：哪一页打开帮助，就列出哪一页当前可用的全部命令。
  const playRows = (
    [
      ['Space / K', 'help.keys.playPause'],
      ['← / →', 'help.keys.seekArrows'],
      ['J / L', 'help.keys.seekJL'],
      ['Ctrl', 'help.keys.nudgeCycle'],
      ['M', 'help.keys.mute'],
      ['[ / ]', 'help.keys.speed'],
    ] as const
  )
    .map(
      ([combo, key]) => `<div class="sh-keys__row">
        <kbd>${combo}</kbd>
        <span>${t(key)}</span>
      </div>`,
    )
    .join('')
  const keyRows = getCommands()
    .map((c) => {
      const combo = c.keys ? formatCombo(c.keys) : ''
      const label = typeof c.title === 'function' ? c.title() : c.title
      return `<div class="sh-keys__row">
        <kbd>${combo || '<span class="sh-keys__nokey">' + t('help.keys.nokey') + '</span>'}</kbd>
        <span>${label}</span>
      </div>`
    })
    .join('')
  return `
    <h3 data-i18n="help.flow"></h3>
    <div class="sh-flow">${flow}</div>
    <h3 data-i18n="help.keys.playback"></h3>
    <div class="sh-keys">${playRows}</div>
    <h3 data-i18n="help.keys.page"></h3>
    <div class="sh-keys">${keyRows}</div>
    <h3 data-i18n="help.formats"></h3>
    <div class="sh-chips" style="margin-top:6px">${chips}</div>
    <h3 data-i18n="help.faq"></h3>
    <div class="sh-flow">${faq}</div>
    ${helpExtra ?? ''}
  `
}

// ── 外壳挂载 ─────────────────────────────────────────────────
export function mountShell(opts: ShellOptions): ShellHandle {
  paintTheme()
  paintAccent()
  setReducedMotion(isReducedMotion())
  document.documentElement.lang = getLocale()
  mountedStep = opts.step

  // ── 离开守卫 ──
  // 有未保存改动时：回退/logo 回首页弹统一确认框，前进（下一步）不弹，刷新走浏览器原生提示。
  const dirty = opts.isDirty
  if (dirty) {
    leaveGuard = async () => !dirty() || (await confirmLeave(opts.onExport))
    window.addEventListener('beforeunload', (e) => {
      // goStep 切页（前进免提示 / 回退已过确认框）不再弹原生框；仅刷新/关闭等
      // 不经 goStep 的离开才按 dirty 提示，避免前进被拦、回退双重提示。
      if (stepNavigating || !dirty()) return
      e.preventDefault()
      e.returnValue = ''
    })
  }

  // ── 顶栏 ──
  const topbar = el('header', 'sh-topbar')
  topbar.id = 'shell-topbar'

  const brand = el('button', 'sh-brand')
  brand.type = 'button'
  brand.innerHTML =
    `<img class="sh-brand__mark" src="${PUB_ROOT}icons/lumiscore-logo.svg" alt="" /><span data-i18n="brand.name">星跃谱</span>`
  // 回首页（导入页）：切到步骤 1（iframe 内走 hash，独立页走硬跳转）
  brand.addEventListener('click', () => {
    goStep(1)
  })

  // 曲名：顶栏正中；传入 onTitleRename 时可点击直接改名
  const title = el('div', 'sh-title')
  const titleText = el('strong')
  titleText.textContent = opts.title ?? ''
  title.append(titleText)
  if (opts.onTitleRename) {
    title.classList.add('sh-title--editable')
    titleText.dataset.i18nAria = 'topbar.rename'
    titleText.setAttribute('role', 'textbox')
    titleText.setAttribute('aria-multiline', 'false')
    let titleBefore = ''
    const commitTitle = (): void => {
      titleText.contentEditable = 'inherit'
      titleText.classList.remove('is-editing')
      const next = titleText.textContent?.trim() ?? ''
      if (next && next !== titleBefore) {
        titleBefore = next
        opts.onTitleRename?.(next)
      } else {
        titleText.textContent = titleBefore
      }
    }
    titleText.addEventListener('click', () => {
      if (titleText.classList.contains('is-editing')) return
      titleBefore = titleText.textContent ?? ''
      titleText.classList.add('is-editing')
      titleText.contentEditable = 'true'
      titleText.focus()
      const range = document.createRange()
      range.selectNodeContents(titleText)
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
    })
    titleText.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        titleText.blur()
      } else if (e.key === 'Escape') {
        titleText.textContent = titleBefore
        titleText.blur()
      }
    })
    titleText.addEventListener('blur', commitTitle)
  }

  // 项目名被限制区截断时，悬停出全名气泡（点击改名不受影响）
  title.dataset.tipWrap = '1'
  bindTip(title, () => (title.scrollWidth > title.clientWidth + 1 ? titleText.textContent ?? '' : ''))

  // 步骤：顶栏左侧只显示四个文字按钮；点击弹出步骤简介菜单（可回退到已完成步骤）
  const stepsWrap = el('div', 'sh-steps-wrap')
  const steps = el('nav', 'sh-steps')
  steps.dataset.i18nAria = 'topbar.steps'
  steps.setAttribute('aria-label', t('topbar.steps'))
  const stepsDrop = el('div', 'sh-dropdown sh-steps__drop')
  stepsDrop.hidden = true
  stepsWrap.append(steps, stepsDrop)

  const spacer = el('div', 'sh-spacer')

  // 步数指示：统一放顶栏（原来在播放条左下角，桌面也会误显示）
  const pageCount = el('button', 'sh-pagecount')
  pageCount.type = 'button'
  pageCount.dataset.i18nAria = 'topbar.steps'
  pageCount.textContent = t('topbar.pagecount', { n: opts.step, total: 5 })
  pageCount.addEventListener('click', (e) => {
    e.stopPropagation()
    toggleStepsDrop(pageCount)
  })

  // 工具 ▾
  const toolsMenu = el('div', 'sh-menu')
  const toolsBtn = iconBtn(SVG.dots, 'topbar.tools')
  toolsBtn.setAttribute('aria-haspopup', 'true')
  toolsBtn.setAttribute('aria-expanded', 'false')
  const toolsDrop = el('div', 'sh-dropdown sh-dropdown--wide')
  toolsDrop.hidden = true
  toolsMenu.append(toolsBtn, toolsDrop)

  // 播控 ▾（仅 2D / 连线 / 3D 播放页传入）：与第五页工具一致的顶按钮分类——
  // ① 音色（原音轨面板） ② 混音器（预留入口，留白） ③ 播放设置（播放源/跳转步长）。
  let tracksMenu: HTMLElement | null = null
  let tracksBtn: HTMLButtonElement | null = null
  let tracksDrop: HTMLElement | null = null
  let playbackPrefs: HTMLElement | null = null
  if (opts.tracks) {
    tracksMenu = el('div', 'sh-menu')
    tracksBtn = iconBtn(SVG.tracks, 'topbar.playback')
    tracksBtn.setAttribute('aria-haspopup', 'true')
    tracksBtn.setAttribute('aria-expanded', 'false')
    tracksDrop = el('div', 'sh-dropdown sh-dropdown--playback')
    tracksDrop.hidden = true

    const tabBar = el('div', 'sh-playback-tabs')
    tabBar.setAttribute('role', 'tablist')
    tabBar.setAttribute('aria-label', playCtlLabel())
    const panels = el('div', 'sh-playback-panels')

    const soundPanel = el('section', 'sh-playback-panel')
    soundPanel.dataset.playbackPanel = 'sound'
    soundPanel.setAttribute('role', 'tabpanel')
    const tracksBody = el('div', 'sh-playback-group__body')
    tracksBody.append(opts.tracks)
    soundPanel.append(tracksBody)

    const mixerPanel = el('section', 'sh-playback-panel sh-playback-panel--mixer')
    mixerPanel.dataset.playbackPanel = 'mixer'
    mixerPanel.setAttribute('role', 'tabpanel')
    mixerPanel.hidden = true
    const emptyMixer = el('div', 'sh-playback-empty', t('playback.mixer.empty'))
    emptyMixer.dataset.i18n = 'playback.mixer.empty'
    mixerPanel.append(emptyMixer)

    playbackPrefs = el('div', 'sh-playback-prefs sh-playback-panel')
    playbackPrefs.dataset.playbackPanel = 'settings'
    playbackPrefs.setAttribute('role', 'tabpanel')
    playbackPrefs.hidden = true

    const tabDefs: Array<{ id: 'sound' | 'mixer' | 'settings'; key: string; panel: HTMLElement }> = [
      { id: 'sound', key: 'playback.tab.sound', panel: soundPanel },
      { id: 'mixer', key: 'playback.tab.mixer', panel: mixerPanel },
      { id: 'settings', key: 'playback.tab.settings', panel: playbackPrefs },
    ]
    const tabBtns: HTMLButtonElement[] = []
    const applyTab = (id: 'sound' | 'mixer' | 'settings'): void => {
      for (const b of tabBtns) {
        const on = b.dataset.playbackTab === id
        b.classList.toggle('sh-playback-tab--on', on)
        b.setAttribute('aria-selected', on ? 'true' : 'false')
      }
      for (const d of tabDefs) d.panel.hidden = d.id !== id
    }
    for (const d of tabDefs) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'sh-playback-tab'
      b.dataset.playbackTab = d.id
      b.dataset.i18n = d.key
      b.setAttribute('role', 'tab')
      b.textContent = t(d.key)
      b.addEventListener('click', (e) => {
        e.stopPropagation()
        applyTab(d.id)
      })
      tabBtns.push(b)
      tabBar.append(b)
    }
    panels.append(soundPanel, mixerPanel, playbackPrefs)
    tracksDrop.append(tabBar, panels)
    tracksMenu.append(tracksBtn, tracksDrop)
    applyTab('sound')
  }

  // 画面比例 ▾（仅 3D 页传入：裁剪辅助虚线 + 置黑）
  let aspectMenu: HTMLElement | null = null
  let aspectBtn: HTMLButtonElement | null = null
  let aspectDrop: HTMLElement | null = null
  if (opts.aspect) {
    aspectMenu = el('div', 'sh-menu')
    aspectBtn = document.createElement('button')
    aspectBtn.type = 'button'
    aspectBtn.className = 'sh-icon-btn'
    aspectBtn.innerHTML = SVG.aspect
    aspectBtn.dataset.i18nAria = 'topbar.aspect'
    addMenuLabel(aspectBtn, 'topbar.aspect')
    aspectBtn.setAttribute('aria-haspopup', 'true')
    aspectBtn.setAttribute('aria-expanded', 'false')
    aspectDrop = el('div', 'sh-dropdown sh-dropdown--wide')
    aspectDrop.hidden = true
    aspectDrop.append(opts.aspect)
    aspectMenu.append(aspectBtn, aspectDrop)
  }

  // 设置 ▾（功能区右端固定项，靠 .sh-menu--set 的 order 钉住，不参与功能区排序）
  const setMenu = el('div', 'sh-menu sh-menu--set')
  const setBtn = iconBtn(SVG.gear, 'topbar.settings')
  setBtn.setAttribute('aria-haspopup', 'true')
  setBtn.setAttribute('aria-expanded', 'false')
  const setDrop = el('div', 'sh-dropdown sh-dropdown--wide')
  setDrop.hidden = true
  setMenu.append(setBtn, setDrop)

  // 下一步（最右；悬停展开附项，如导出 SVG；小 caret 点开下拉）
  let nextWrap: HTMLElement | null = null
  let nextDrop: HTMLElement | null = null
  if (opts.next) {
    nextWrap = el('div', 'sh-next')
    const main = el('button', 'sh-btn sh-btn--primary sh-next__main')
    main.type = 'button'
    main.dataset.i18n = 'topbar.next'
    main.textContent = t('topbar.next')
    main.addEventListener('click', () => opts.next?.onNext())
    nextWrap.append(main)
    if (opts.next.items?.length) {
      const caret = el('button', 'sh-next__caret')
      caret.type = 'button'
      caret.innerHTML = SVG.caret
      caret.setAttribute('aria-haspopup', 'true')
      caret.setAttribute('aria-expanded', 'false')
      nextDrop = el('div', 'sh-dropdown sh-next__drop')
      nextDrop.hidden = true
      for (const item of opts.next.items) {
        const b = el('button', 'sh-dd-item')
        b.type = 'button'
        b.textContent = item.label
        if (item.labelKey) b.dataset.i18n = item.labelKey
        b.addEventListener('click', () => {
          if (nextDrop) nextDrop.hidden = true
          item.run()
        })
        nextDrop.append(b)
      }
      caret.addEventListener('click', (e) => {
        e.stopPropagation()
        if (!nextDrop) return
        const willOpen = nextDrop.hidden
        closeDropdowns(nextDrop)
        nextDrop.hidden = !willOpen
        caret.setAttribute('aria-expanded', String(willOpen))
        caret.classList.toggle('is-open', willOpen)
        if (willOpen) bringToFront(topbar)
      })
      nextWrap.append(caret, nextDrop)
    }
  }

  // 顶栏固定不可折叠（用户口径：全项目统一），不再提供收起按钮与拉回把手
  // 「步数 + 步骤 + 各菜单」包成一组：宽屏拍平（display: contents）按 order 排布，
  // 竖屏变成可横滚的第二行，超宽屏变成可纵滚的右侧栏
  const group = el('div', 'sh-topbar-group')
  // 功能区：设置/下一步靠 order 钉在右端，其余按钮不承诺固定顺序。
  // 播放区（将来由 dock 层注入）排在功能区最左，也就是这里 toolsMenu 之前。
  group.append(
    pageCount,
    stepsWrap,
    toolsMenu,
    ...(tracksMenu ? [tracksMenu] : []),
    ...(aspectMenu && aspectBtn ? [aspectMenu] : []),
    setMenu,
  )
  topbar.append(
    brand,
    el('div', 'sh-sep'),
    title,
    spacer,
    group,
    ...(nextWrap ? [nextWrap] : []),
  )
  document.body.append(topbar)
  document.documentElement.dataset.topbar = 'expanded'
  // 各页 main 顶层装配完成后会调用 __lumiReady()；包一层主动通知 hash 外壳
  // 撤掉启动遮罩，避免只依赖外层 load/轮询在宿主换帧时失效。
  const asmWindow = window as unknown as { __lumiReady?: () => void }
  const reportAssembled = asmWindow.__lumiReady
  const stepMatch = /\/(?:pages|src)\/([a-z0-9]+)\/index\.html/i.exec(location.pathname)
  const pageStep = stepMatch?.[1]
  asmWindow.__lumiReady = (): void => {
    reportAssembled?.()
    if (window.parent && window.parent !== window) {
      try {
        // 外层可能在 bilibili.com，而应用 iframe 在 bilibilitoy.com：targetOrigin
        // 不能填内层自己的 origin，否则浏览器会丢弃消息。这里只发送非敏感的
        // “某步骤已就绪”状态；外层仍校验 source === 当前 iframe。
        window.parent.postMessage({ lumiscore: 'ready', ready: true, step: pageStep }, '*')
      } catch { /* 独立打开或 file:// 下忽略 */ }
    }
  }

  // ── 浮层定位 ────────────────────────────────────────────────
  // 竖屏第二行与超宽屏侧栏的功能区都是滚动容器，absolute 下拉会被裁剪，
  // 所以下拉打开期间挂到 body 用 fixed 定位，关闭时放回原位。
  // 「下一步」的下拉不搬：它靠 .sh-next:hover 触发，且本来就在滚动容器之外。
  const dropHomes = new WeakMap<HTMLElement, HTMLElement>()
  const dropAnchors = new WeakMap<HTMLElement, HTMLElement>()
  const mqPortrait = matchMedia('(max-aspect-ratio: 1/1)')
  const mqUltra = matchMedia('(min-aspect-ratio: 2/1)')
  const isRailLayout = (): boolean => document.documentElement.dataset.effectiveLayout === 'rail'
  // 普通横屏标记写给 CSS 与 dock 层共用：拖出为悬浮窗、边缘横向改大小、侧编辑区吸附
  // 这些高级交互只在普通横屏开，其余断点一律回退到「能显示能操作」的既有形态。
  const paintRich = (rich: boolean): void => {
    document.documentElement.dataset.rich = rich ? '1' : '0'
  }
  paintRich(isRichLayout())
  onRichChange((rich) => {
    paintRich(rich)
    repositionDrops()
  })

  // ── 功能区溢出时的横滚：拖拽 + 滚轮 ──────────────────────────
  // 竖屏第二行放不下就横向滚动（触摸板/手指走原生滚动，这里补鼠标场景）。
  group.addEventListener('pointerdown', (e) => {
    const target = e as PointerEvent
    // 手指一律走原生滚动：自定义拖拽会 setPointerCapture 把惯性横滚一起抢掉
    if (target.pointerType === 'touch') return
    if ((target.target as HTMLElement)?.closest?.('button')) return
    const startX = target.clientX
    const startScroll = group.scrollLeft
    try {
      group.setPointerCapture(target.pointerId)
    } catch {
      /* 合成事件环境没有活动指针，监听仍挂在 group 上 */
    }
    const move = (ev: PointerEvent): void => {
      group.scrollLeft = startScroll - (ev.clientX - startX)
    }
    const up = (): void => {
      group.removeEventListener('pointermove', move)
      group.removeEventListener('pointerup', up)
      group.removeEventListener('pointercancel', up)
    }
    group.addEventListener('pointermove', move)
    group.addEventListener('pointerup', up)
    group.addEventListener('pointercancel', up)
  })
  group.addEventListener(
    'wheel',
    (e) => {
      if (!mqPortrait.matches) return
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
      if (group.scrollWidth <= group.clientWidth) return
      e.preventDefault()
      group.scrollLeft += e.deltaY
    },
    { passive: false },
  )

  const managedDrops: HTMLElement[] = [setDrop, toolsDrop, stepsDrop]
  if (tracksDrop) managedDrops.push(tracksDrop)
  if (aspectDrop) managedDrops.push(aspectDrop)

  /** 下拉定位：一律钳在画布可视区内（顶栏下沿 → 底栏上沿，左右扣除侧栏/侧编辑区）。
   *  CSS 里 .sh-dropdown 的 max-height 用的是同一组 dock 变量，限高与定位同口径，
   *  这样下拉自己的滚动条一定留在画布区内，被裁到的条目靠滚动/滑动就够得着。 */
  function placeDrop(anchor: HTMLElement, drop: HTMLElement): void {
    const a = anchor.getBoundingClientRect()
    const dw = drop.offsetWidth
    const dh = drop.offsetHeight
    const m = 8
    const c = canvasRect()
    const topMax = Math.max(c.top + m, c.bottom - m - dh) // 整块落在画布带内（放不下就靠自身滚动）
    let left: number
    let top: number
    if (mqPortrait.matches) {
      // 顶栏第二行：往下弹；步骤靠左对齐，其余贴按钮右缘。
      // 下限用画布上沿（不是锚点下沿）：dockVars 把顶栏高度向上取整写变量，
      // 按锚点弹会差 1px 压在顶栏下沿上。
      left = drop.classList.contains('sh-steps__drop') ? a.left : a.right - dw
      left = Math.min(Math.max(left, c.left + m), c.right - m - dw)
      top = Math.min(Math.max(c.top, a.bottom + 8), topMax)
    } else {
      // 右侧栏 / 顶栏：往左弹成侧边飞出，垂直对齐锚点并钳在画布区内
      left = a.left - 8 - dw
      left = Math.min(Math.max(left, c.left + m), c.right - m - dw)
      top = Math.max(c.top + m, Math.min(a.top, topMax))
    }
    drop.style.position = 'fixed'
    drop.style.left = `${left}px`
    drop.style.top = `${top}px`
    drop.style.right = 'auto'
  }

  // ── 下拉四边长按改大小 ──────────────────────────────────────
  // 每个下拉一张贴边粗线图层（挂在 body，按下拉的实际矩形贴合——下拉本体是滚动容器，
  // 把手放进去了会跟着内容滚走）。尺寸存 localStorage，位置不存：重开时仍跟着锚点走。
  const dropIds = new Map<HTMLElement, string>([
    [setDrop, 'set'],
    [toolsDrop, 'tools'],
    [stepsDrop, 'steps'],
  ])
  if (tracksDrop) dropIds.set(tracksDrop, 'tracks')
  if (aspectDrop) dropIds.set(aspectDrop, 'aspect')
  const dropLayers = new Map<HTMLElement, EdgeLayer>()

  function dropLayerOf(drop: HTMLElement): EdgeLayer {
    const have = dropLayers.get(drop)
    if (have) return have
    const id = dropIds.get(drop) ?? 'drop'
    const layer = createEdgeLayer(drop, {
      min: { w: 220, h: 120 },
      max: () => {
        const c = canvasRect()
        return { w: Math.max(220, Math.floor(c.w)), h: Math.max(120, Math.floor(c.h)) }
      },
      onResize: (box) => {
        // CSS 的 max-width / max-height 是「按视口算的兜底上限」，用户手拉过尺寸就该让位，
        // 上限改由这里的画布限幅（createEdgeLayer 已钳过）负责。
        drop.style.maxWidth = 'none'
        drop.style.maxHeight = 'none'
        drop.style.width = `${Math.round(box.w)}px`
        drop.style.height = `${Math.round(box.h)}px`
        drop.style.left = `${Math.round(box.x)}px`
        drop.style.top = `${Math.round(box.y)}px`
      },
      onEnd: (w, h) => {
        try {
          localStorage.setItem(`lumiscore.dropsize.${id}`, JSON.stringify({ w: Math.round(w), h: Math.round(h) }))
        } catch {
          /* 隐私模式：这次调的尺寸不持久，交互本身不受影响 */
        }
      },
    })
    dropLayers.set(drop, layer)
    return layer
  }

  /** 打开前把存过的尺寸套上：先定尺寸再定位，placeDrop 量到的 dw/dh 才是最终值 */
  function applyDropSize(drop: HTMLElement): void {
    drop.style.width = ''
    drop.style.height = ''
    drop.style.maxWidth = ''
    drop.style.maxHeight = ''
    let s: Size | null = null
    try {
      const raw = localStorage.getItem(`lumiscore.dropsize.${dropIds.get(drop) ?? 'drop'}`)
      if (raw) {
        const v = JSON.parse(raw) as Partial<Size>
        if (typeof v.w === 'number' && typeof v.h === 'number') s = { w: v.w, h: v.h }
      }
    } catch {
      /* 脏数据 → 用默认尺寸 */
    }
    if (!s) return
    const c = canvasRect()
    s = { w: Math.min(Math.max(220, s.w), c.w), h: Math.min(Math.max(120, s.h), c.h) }
    drop.style.width = `${Math.round(s.w)}px`
    drop.style.height = `${Math.round(s.h)}px`
    // CSS 里的 max-width/max-height 会把存回来的尺寸再压回去，只有拉过尺寸的这一层需要放开
    drop.style.maxWidth = 'none'
    drop.style.maxHeight = 'none'
  }

  function openDrop(anchor: HTMLElement, drop: HTMLElement, btn?: HTMLElement): void {
    closeDropdowns(drop)
    const home = drop.parentElement
    if (home && home !== document.body) dropHomes.set(drop, home)
    dropAnchors.set(drop, anchor)
    document.body.append(drop)
    drop.hidden = false
    applyDropSize(drop)
    placeDrop(anchor, drop)
    btn?.classList.add('is-open')
    bringToFront(drop)
    const layer = dropLayerOf(drop)
    layer.setVisible(true)
    layer.sync()
  }

  function shutDrop(drop: HTMLElement, btn?: HTMLElement): void {
    if (drop.hidden) return
    // 已经切去悬浮窗 / 侧编辑区的内容不归下拉管：点别处「收起全部下拉」时
    // 不许把它搬回顶栏，也不许把人家正显示的面板判成 hidden。
    if (drop.classList.contains('sh-dropdown--float') || drop.classList.contains('sh-dropdown--side'))
      return
    drop.hidden = true
    drop.style.position = ''
    drop.style.left = ''
    drop.style.top = ''
    drop.style.right = ''
    btn?.classList.remove('is-open')
    dropLayers.get(drop)?.setVisible(false)
    const home = dropHomes.get(drop)
    if (home) {
      home.append(drop)
      dropHomes.delete(drop)
    }
  }

  /** 打开着的下拉按当前视口重新定位（缩放、折叠、切页都要调） */
  function repositionDrops(): void {
    for (const d of managedDrops) {
      if (d.hidden) continue
      // 侧编辑区/悬浮窗里的面板由各自的容器排版，写 fixed 会把它从槽里甩出去
      if (d.classList.contains('sh-dropdown--side') || d.classList.contains('sh-dropdown--float'))
        continue
      const anchor = dropAnchors.get(d)
      if (anchor) placeDrop(anchor, d)
    }
    dockVars()
    titleZone()
  }

  /**
   * 抽屉锚点：把两条停靠栏的真实高度写成 CSS 变量。
   * 竖屏的面板要卡在顶栏与底栏之间，超宽的要卡在侧栏左边、控件条上边，
   * 这两处高度都是内容撑出来的（第二行文字按钮、控件条是否折叠），只能量。
   */
  function dockVars(): void {
    const root = document.documentElement
    const rectOf = (sel: string, byId = false): number => {
      const e = byId ? document.getElementById(sel) : document.querySelector(sel)
      return e ? e.getBoundingClientRect().bottom : 0
    }
    let topH: number
    if (isRailLayout()) {
      // 超宽段没有顶栏，但左上角那一行（行首折叠开关 + 无背板的项目名）
      // 也是浮在画面上的，抽屉不能把它盖掉；标题折叠后这里自然归零。
      topH = Math.max(rectOf('.sh-title'), rectOf('collapse-title', true)) + 8
    } else {
      topH = topbar.getBoundingClientRect().height
    }
    // 底栏/控件条到视口底边的距离 = 抽屉的下沿留白：
    // 竖屏底栏是贴边的（就是它自身高度），超宽的控件条还悬着 10px 离底，
    // 只量高度的话抽屉会压到控件条上。
    const barR = document
      .querySelector<HTMLElement>('.sh-float:has(> .sh-pb)')
      ?.getBoundingClientRect()
    let bottomH = 0
    if (barR && barR.height > 0) {
      // 控件条正常贴底时，量「条顶到视口底」（含条身 + 底部安全区/留白）；
      // 竖屏底栏 bottom:0 且 padding 已含 env(safe-area-inset-bottom)，这里会一并量到。
      // 一旦条被异常推离底部（浏览器控制台开关触发 resize，悬浮窗被夹上去后不回位），
      // 退化为条自身高度兜底——否则 --sh-dock-bottom 会爆炸、画布下边界上移，
      // 导致其它悬浮窗（如场景设置窗）出现下方隐形墙、拖不下去。
      const gapToBottom = window.innerHeight - barR.bottom
      bottomH = gapToBottom <= barR.height
        ? Math.max(0, window.innerHeight - barR.top)
        : barR.height
    }
    root.style.setProperty('--sh-dock-top', `${Math.round(Math.max(0, topH))}px`)
    root.style.setProperty('--sh-dock-bottom', `${Math.round(bottomH)}px`)
    // 画布避让「背板且非悬浮」的控件区：顶栏（超宽段无顶栏，归零）+ 右侧栏。
    // 悬浮窗（播放条/设置窗）与无背板控件不避让，画布仍铺到它们下面。
    // 比例辅助线与导出裁剪都按这块内缩可视区算，避免压到背板下造成参考/导出分歧。
    const canvasTop = isRailLayout() ? 0 : topH
    root.style.setProperty('--sh-canvas-top', `${Math.round(Math.max(0, canvasTop))}px`)
    // 开机第一步就是这一句：那时播放条还没量出自己多高，--sh-dock-bottom 是 0，
    // 侧编辑区按「视口底」画就会把下沿压到播放条上（刷新一下才恢复）。
    // 变量一落地就让侧区重画一次，别等下一次 resize。
    if (isRichLayout()) docks.refresh()
  }
  window.addEventListener('resize', repositionDrops)
  mqPortrait.addEventListener('change', repositionDrops)
  mqUltra.addEventListener('change', repositionDrops)
  window.addEventListener('lumi:layout-mode', () => {
    paintRich(isRichLayout())
    refreshDropFloatEntries()
    repositionDrops()
    paintCollapse()
    docks.refresh()
    requestAnimationFrame(titleZone)
  })

  // ── 项目名限制区：绝不画在控件上 ────────────────────────────
  // 顶栏带内（1:1 ~ 2:1）标题是绝对定位居中的，长谱名会盖住两端控件。
  // 这里按「左侧最后一个可见控件」与「右侧第一个可见控件」之间的真实空档
  // 限宽并居中，超出就出省略号，两端控件纹丝不动。
  // 竖屏（流内靠右）与超宽屏（挂左上角）由 CSS 各自处理，这里交回控制权。
  function titleZone(): void {
    if (mqPortrait.matches || isRailLayout()) {
      title.style.left = ''
      title.style.maxWidth = ''
      title.style.visibility = ''
      return
    }
    const m = 8
    const cw = document.documentElement.clientWidth
    const leftEdge = stepsWrap.getBoundingClientRect().right + m
    let rightEdge = cw - m
    // 动态 dockFloat（迷你播放条）也在 group 里；只数固定几个菜单会让标题压到它。
    for (const c of Array.from(group.children)) {
      if (c === stepsWrap || c === pageCount) continue
      const elc = c as HTMLElement
      if (elc.style.display === 'none' || elc.offsetParent === null) continue
      rightEdge = Math.min(rightEdge, elc.getBoundingClientRect().left - m)
    }
    if (nextWrap && nextWrap.style.display !== 'none' && nextWrap.offsetParent !== null) {
      rightEdge = Math.min(rightEdge, nextWrap.getBoundingClientRect().left - m)
    }
    const gap = rightEdge - leftEdge
    // 宽度真的不够时让标题让位；保留 60px 最小宽反而会侵入两侧按钮。
    title.style.visibility = gap < 140 ? 'hidden' : ''
    title.style.maxWidth = `${Math.max(0, gap)}px`
    title.style.left = `${(leftEdge + rightEdge) / 2}px`
  }
  // dockFloat 与 playerbar 的页面动作按钮是在 mountShell 之后才插入 group 的；
  // dock.add 本身不发 onChange，所以这里直接盯子节点增删，下一帧按最终布局重算。
  new MutationObserver(() => requestAnimationFrame(titleZone)).observe(group, { childList: true })

  // ── 超宽屏行首折叠开关：标题行 / 播放控件行各一个 ────────────
  // 主项目「顶栏固定不可折叠」是为了不干扰第五页的比例裁剪；
  // 这两个是贴边浮层，不参与裁剪计算，所以可以折。
  const collapseTitle = el('button', 'corner-collapse')
  collapseTitle.id = 'collapse-title'
  collapseTitle.type = 'button'
  collapseTitle.textContent = '‹'
  collapseTitle.hidden = true
  const collapsePlayer = el('button', 'corner-collapse')
  collapsePlayer.id = 'collapse-player'
  collapsePlayer.type = 'button'
  collapsePlayer.textContent = '‹'
  collapsePlayer.hidden = true
  document.body.append(collapseTitle, collapsePlayer)
  bindTip(collapseTitle, () => t(collapseTitle.dataset.i18nAria ?? 'topbar.collapseTitle'))
  bindTip(collapsePlayer, () => t(collapsePlayer.dataset.i18nAria ?? 'topbar.collapsePlayer'))

  function paintCollapse(): void {
    const on = isRailLayout()
    const root = document.documentElement
    if (!on) {
      root.dataset.ultraTitle = ''
      root.dataset.ultraPlayer = ''
    }
    // 没有曲名（第一/第四页）或没有播放条的页面，对应的折叠开关不该露出来
    collapseTitle.hidden = !on || !titleText.textContent.trim()
    collapsePlayer.hidden = !on
    const tCol = root.dataset.ultraTitle === 'collapsed'
    const pCol = root.dataset.ultraPlayer === 'collapsed'
    collapseTitle.textContent = tCol ? '›' : '‹'
    collapsePlayer.textContent = pCol ? '›' : '‹'
    const titleKey = tCol ? 'topbar.expandTitle' : 'topbar.collapseTitle'
    const playerKey = pCol ? 'topbar.expandPlayer' : 'topbar.collapsePlayer'
    collapseTitle.dataset.i18nAria = titleKey
    collapsePlayer.dataset.i18nAria = playerKey
    collapseTitle.setAttribute('aria-label', t(titleKey))
    collapsePlayer.setAttribute('aria-label', t(playerKey))
    dockVars()
    titleZone()
  }
  collapseTitle.addEventListener('click', (e) => {
    e.stopPropagation()
    const root = document.documentElement
    root.dataset.ultraTitle = root.dataset.ultraTitle === 'collapsed' ? '' : 'collapsed'
    paintCollapse()
  })
  collapsePlayer.addEventListener('click', (e) => {
    e.stopPropagation()
    const root = document.documentElement
    root.dataset.ultraPlayer = root.dataset.ultraPlayer === 'collapsed' ? '' : 'collapsed'
    paintCollapse()
  })
  mqUltra.addEventListener('change', paintCollapse)
  // 宽度拖变也重算一次：媒体查询 change 在部分环境（iframe 尺寸被外部改动）不触发
  window.addEventListener('resize', paintCollapse)

  // ── 步骤条 + 步骤简介下拉 ──
  let tools: ShellTool[] = opts.tools ?? []
  let stepBtnEl: HTMLButtonElement | null = null

  function stepState(s: ShellStep): 'current' | 'done' | 'todo' {
    return s === opts.step ? 'current' : s < opts.step ? 'done' : 'todo'
  }

  function renderSteps(): void {
    steps.textContent = ''
    // 顶栏只显示「当前步骤」一个按钮；完整四步 + 简介在点开的下拉里
    const b = el('button', 'sh-step')
    b.type = 'button'
    b.dataset.step = String(opts.step)
    b.dataset.state = 'current'
    const lab = el('span', undefined, t(`step.${opts.step}`))
    const caret = el('span', 'sh-step__caret')
    caret.innerHTML = SVG.caret
    b.append(lab, caret)
    bindTip(b, () => t('settings.steps.hint'))
    b.addEventListener('click', (e) => {
      e.stopPropagation()
      toggleStepsDrop(b)
    })
    steps.append(b)
    stepBtnEl = b
  }

  function renderStepsDrop(): void {
    stepsDrop.textContent = ''
    const list: ShellStep[] = [1, 2, 3, 4, 5]
    list.forEach((s) => {
      const state = stepState(s)
      const row = el('button', 'sh-steprow')
      row.type = 'button'
      row.dataset.state = state
      if (state === 'todo') row.disabled = true
      const top = el('span', 'sh-steprow__top')
      const name = el('span', 'sh-steprow__name', t(`step.${s}`))
      const mark = el('span', 'sh-steprow__mark')
      top.append(name, mark)
      const desc = el('span', 'sh-steprow__desc', t(`step.${s}.desc`))
      row.append(top, desc)
      row.addEventListener('click', (e) => {
        e.stopPropagation()
        shutDrop(stepsDrop, stepBtnEl ?? undefined)
        if (state === 'done') goStep(s)
      })
      stepsDrop.append(row)
    })
  }

  /** 步骤简介下拉：步骤按钮与步数按钮都开同一个，锚点取触发它的那个 */
  function toggleStepsDrop(anchor?: HTMLElement): void {
    const btn = anchor ?? stepBtnEl ?? undefined
    if (!stepsDrop.hidden) {
      shutDrop(stepsDrop, btn)
      return
    }
    openDrop(anchor ?? stepsWrap, stepsDrop, btn)
  }

  function renderTools(): void {
    toolsDrop.textContent = ''
    if (tools.length === 0) {
      toolsMenu.style.display = 'none'
      return
    }
    toolsMenu.style.display = ''
    addDropFloatEntry('tools', toolsDrop, toolsBtn)
    for (const item of tools) {
      if (item.node) {
        // 不写标题行：面板自带页签（第五页的「相机 / 时间 / 修复」）或自带标题，
        // 这里再加一行同名文字既重复又把第一项往下顶出一截空隙。
        const host = el('div', 'sh-dd-scroll')
        host.append(item.node)
        toolsDrop.append(host)
        continue
      }
      const b = el('button', 'sh-dd-item')
      b.type = 'button'
      b.textContent = item.label
      b.addEventListener('click', () => {
        closeDropdowns()
        item.run?.()
      })
      toolsDrop.append(b)
    }
  }

  // ── 设置面板 ──
  // 标注（小节标题 / 说明文字）不再占位显示，改为悬停对应控件时用气泡给出，
  // 把下拉的垂直空间留给真正的操作项。
  function renderSettings(): void {
    setDrop.textContent = ''

    const langSeg = el('div', 'sh-seg')
    const langOpts: Array<[Locale, string]> = [
      ['zh-CN', '简体中文'],
      ['en', 'English'],
    ]
    for (const [code, label] of langOpts) {
      const b = el('button', undefined, label)
      b.type = 'button'
      b.setAttribute('aria-pressed', String(getLocale() === code))
      b.addEventListener('click', () => {
        setLocale(code)
      })
      langSeg.append(b)
    }
    bindTip(langSeg, () => t('settings.language'))
    setDrop.append(langSeg)

    const themeSeg = el('div', 'sh-seg')
    const themeOpts: Array<[ThemeMode, string]> = [
      ['light', t('settings.theme.light')],
      ['dark', t('settings.theme.dark')],
      ['system', t('settings.theme.system')],
    ]
    for (const [mode, label] of themeOpts) {
      const b = el('button', undefined, label)
      b.type = 'button'
      b.setAttribute('aria-pressed', String(getThemeMode() === mode))
      b.addEventListener('click', () => {
        setThemeMode(mode)
        renderSettings()
      })
      themeSeg.append(b)
    }
    bindTip(themeSeg, () => t('settings.theme'))
    setDrop.append(themeSeg)

    // 2D 黑底白谱（仅深色模式下出现；两 2D 页共享 sessionStorage，纯显示反色不改 SVG）
    if (isDarkTheme()) {
      const dark2dOn = sessionStorage.getItem('lumiscore.dark2d') === '1'
      const dark2dItem = el('button', 'sh-dd-item')
      dark2dItem.type = 'button'
      dark2dItem.setAttribute('role', 'switch')
      dark2dItem.setAttribute('aria-checked', String(dark2dOn))
      dark2dItem.textContent = t(dark2dOn ? 'settings.dark2d.on' : 'settings.dark2d.off')
      dark2dItem.addEventListener('click', () => {
        sessionStorage.setItem('lumiscore.dark2d', dark2dOn ? '0' : '1')
        paintDark2d()
        renderSettings()
      })
      bindTip(dark2dItem, () => t('settings.dark2d.hint'))
      setDrop.append(dark2dItem)
    }

    // 颜色主题（九色色板）：悬停/键盘聚焦显示主题名；长按任一色块打开色板图鉴彩蛋。
    const accentRow = el('div', 'sh-accents')
    accentRow.setAttribute('role', 'group')
    accentRow.setAttribute('aria-label', t('settings.accent'))
    const curAccent = getAccent()
    for (const theme of THEME_ATLAS) {
      const sw = el('button', 'sh-accent')
      sw.type = 'button'
      sw.dataset.id = theme.id
      const dark = isDarkTheme()
      sw.style.background = (dark ? theme.dark.primary : theme.light.primary)
      sw.setAttribute('aria-pressed', String(theme.id === curAccent))
      sw.setAttribute('aria-label', t(`settings.accent.${theme.id}`))
      sw.dataset.tipWrap = '1'
      bindTip(sw, () => `${t(`settings.accent.${theme.id}`)} · ${theme.en}`)
      sw.addEventListener('click', () => {
        setAccent(theme.id)
        renderSettings()
      })
      bindLongPress(sw, openAtlas)
      accentRow.append(sw)
    }
    setDrop.append(accentRow)

    const motion = el('button', 'sh-dd-item')
    motion.type = 'button'
    motion.setAttribute('role', 'switch')
    motion.setAttribute('aria-checked', String(isReducedMotion()))
    motion.textContent = t('settings.motion')
    const tick = el('span', 'sh-dd-item__tick', isReducedMotion() ? '✓' : '')
    motion.append(tick)
    motion.addEventListener('click', () => {
      setReducedMotion(!isReducedMotion())
      renderSettings()
    })
    bindTip(motion, () => t('settings.motion.hint'))
    setDrop.append(motion)

    // MIDI 播放源与跳转步长已迁入「播控」面板；设置只保留全局外观、资源与帮助。
    // 帮助 / 关于 收进设置
    setDrop.append(el('div', 'sh-dd-sep'))
    const cacheItem = el('button', 'sh-dd-item')
    cacheItem.type = 'button'
    cacheItem.textContent = t('settings.cache')
    cacheItem.addEventListener('click', () => {
      closeDropdowns()
      openCache()
    })
    setDrop.append(cacheItem)
    const deviceItem = el('button', 'sh-dd-item')
    deviceItem.type = 'button'
    deviceItem.textContent = t('settings.device')
    deviceItem.addEventListener('click', () => {
      closeDropdowns()
      openDeviceCenter()
    })
    setDrop.append(deviceItem)
    const helpItem = el('button', 'sh-dd-item')
    helpItem.type = 'button'
    helpItem.textContent = t('settings.help')
    helpItem.addEventListener('click', () => {
      closeDropdowns()
      openHelp()
    })
    const aboutRow = el('div', 'sh-dd-row')
    const aboutBtn = el('button', 'sh-dd-row__label')
    aboutBtn.type = 'button'
    aboutBtn.textContent = t('settings.about')
    aboutBtn.addEventListener('click', () => {
      closeDropdowns()
      openAbout()
    })
    let ghCircle: HTMLElement
    if (TOY_PACKAGE) {
      ghCircle = el('span', 'sh-gh-circle')
    } else {
      const a = el('a', 'sh-gh-circle')
      a.href = GITHUB_URL
      a.target = '_blank'
      a.rel = 'noopener'
      ghCircle = a
    }
    ghCircle.setAttribute('aria-label', t('settings.github.aria'))
    ghCircle.title = t('settings.github.aria')
    ghCircle.innerHTML = icons.github(14)
    aboutRow.append(aboutBtn, ghCircle)
    setDrop.append(helpItem, aboutRow)

    // 反馈与建议：点开二选一 —— GitHub（Issues）优先，B站站内跳转兜底。
    // 平台静态包（TOY_PACKAGE）禁止站外跳转：GitHub 入口改为「明文地址 + 点击复制」，
    // B站入口走官方 SDK 的 toy.navigate（站内跳转，仅需用户手势，不要求登录态）。
    setDrop.append(el('div', 'sh-dd-sep'))
    const fbWrap = el('div', 'sh-fb')
    const fbToggle = el('button', 'sh-dd-item sh-fb__toggle')
    fbToggle.type = 'button'
    fbToggle.setAttribute('aria-expanded', 'false')
    fbToggle.textContent = t('settings.feedback')
    fbToggle.append(el('span', 'sh-fb__caret', '▾'))
    const fbMenu = el('div', 'sh-fb__menu')
    fbMenu.hidden = true
    fbToggle.addEventListener('click', () => {
      const open = fbMenu.hidden
      fbMenu.hidden = !open
      fbToggle.setAttribute('aria-expanded', String(open))
    })

    const ghOpt = el('button', 'sh-fb__opt')
    ghOpt.type = 'button'
    ghOpt.append(el('span', 'sh-fb__opt-title', t('feedback.gh')))
    ghOpt.append(el('span', 'sh-fb__url', FEEDBACK_GH_URL))
    ghOpt.addEventListener('click', () => {
      if (TOY_PACKAGE) {
        // 站外跳转会被审核拦截：明文给出地址并一键复制，供玩家自行在浏览器打开
        void copyText(FEEDBACK_GH_URL).then((ok) => {
          showToast(ok ? t('feedback.gh.copied') : `${t('feedback.gh')}：${FEEDBACK_GH_URL}`, ok ? 'ok' : 'err')
        })
        return
      }
      window.open(FEEDBACK_GH_URL, '_blank', 'noopener')
    })

    const biliOpt = el('button', 'sh-fb__opt')
    biliOpt.type = 'button'
    biliOpt.append(el('span', 'sh-fb__opt-title', t('feedback.bili')))
    biliOpt.addEventListener('click', () => {
      if (!TOY_PACKAGE) {
        window.open(FEEDBACK_BILI_URL, '_blank', 'noopener')
        return
      }
      const toy = (window as unknown as { toy?: { navigate?: (r: { type: string; id: string }) => Promise<void> } }).toy
      if (!toy?.navigate) {
        showToast(t('feedback.bili.failed'), 'err')
        return
      }
      void Promise.resolve(toy.navigate({ type: 'opus', id: BILI_FEEDBACK_OPUS_ID })).catch(() => {
        showToast(t('feedback.bili.failed'), 'err')
      })
    })

    fbMenu.append(ghOpt, biliOpt)
    fbWrap.append(fbToggle, fbMenu)
    setDrop.append(fbWrap)

    // 版本号（页脚式注记）
    setDrop.append(el('div', 'sh-dd-sep'))
    const verNote = el('div', 'sh-dd-note')
    verNote.style.textAlign = 'center'
    verNote.style.opacity = '0.7'
    verNote.textContent = `${t('brand.name')} ${APP_VERSION}`
    setDrop.append(verNote)
  }

  /** 播控里的两项直接读写现有偏好；每次打开都重建，保证与外部修改同步。 */
  function renderPlaybackPrefs(): void {
    if (!playbackPrefs) return
    playbackPrefs.textContent = ''

    const useOrig = readPref('lumiscore.playOriginal') === '1'
    const sourceRow = el('div', 'sh-dd-audio sh-playback-audio')
    const sourceLabel = el('span', 'sh-dd-audio__label', t('settings.midiSource'))
    const sourceKind = el('button', 'sh-dd-audio__kind')
    sourceKind.type = 'button'
    sourceKind.textContent = t(useOrig ? 'settings.midiOrig' : 'settings.midiStd')
    sourceKind.addEventListener('click', () => {
      writePref('lumiscore.playOriginal', useOrig ? '0' : '1')
      // 播放源真正换了：第 3/5 页要重建播放器并保留当前画面位置，
      // 不能只改按钮文案而继续播放旧 MIDI。
      window.dispatchEvent(new CustomEvent('lumi:playback-source'))
      // 不重建整个音轨面板：仅重建偏好区，避免打断 tracks 的展开/音色弹层。
      renderPlaybackPrefs()
    })
    const sourceState = el('span', 'sh-dd-audio__state', t(useOrig ? 'settings.midiOrig.state' : 'settings.midiStd.state'))
    sourceRow.append(sourceLabel, sourceKind, sourceState)
    const sourceBox = el('div', 'sh-dd-audiobox')
    sourceBox.append(sourceRow)
    bindTip(sourceBox, () => `${t('settings.audio')} · ${t('settings.audioNote')}`)
    playbackPrefs.append(sourceBox)

    const nudgeRow = el('div', 'sh-dd-audio sh-playback-audio')
    nudgeRow.append(el('span', 'sh-dd-audio__label', t('settings.nudge')))
    const nudgeRange = document.createElement('input')
    nudgeRange.type = 'range'
    nudgeRange.min = String(NUDGE_MIN)
    nudgeRange.max = String(NUDGE_MAX)
    nudgeRange.step = '1'
    nudgeRange.value = String(getNudgeSec())
    nudgeRange.setAttribute('aria-label', t('settings.nudge'))
    const nudgeState = el('span', 'sh-dd-audio__state')
    const paintNudge = (): void => {
      const n = getNudgeSec()
      nudgeRange.value = String(n)
      nudgeState.textContent = n === 0 ? t('settings.nudge.off') : t('settings.nudge.sec', { n })
    }
    nudgeRange.addEventListener('input', () => {
      setNudgeSec(Number(nudgeRange.value))
      paintNudge()
    })
    paintNudge()
    nudgeRow.append(nudgeRange, nudgeState)
    bindTip(nudgeRow, () => t('settings.nudge.hint'))
    playbackPrefs.append(nudgeRow)
  }
  // 开机可能直接恢复为悬浮/侧栏，不能等用户第一次点开按钮才填偏好区。
  renderPlaybackPrefs()

  // ── 弹窗 ──
  const about = createModal('shell-about', 'about.title')
  const help = createModal('shell-help', 'help.title')
  const atlasModal = createModal('shell-atlas', 'atlas.title')
  let atlasId = getAccent()
  let atlasMode: 'light' | 'dark' = isDarkTheme() ? 'dark' : 'light'

  const copyText = async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // 非安全上下文 / 剪贴板权限被拒：用临时 textarea 兜底
      try {
        const ta = document.createElement('textarea')
        ta.value = text
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.append(ta)
        ta.select()
        const ok = document.execCommand('copy')
        ta.remove()
        return ok
      } catch {
        return false
      }
    }
  }

  const renderAtlas = (): void => {
    const theme = ATLAS_BY_ID[atlasId] ?? THEME_ATLAS[0]!
    const roles = theme[atlasMode]
    const roleGroups: Array<{ label: string; keys: Array<keyof typeof roles> }> = [
      { label: t('atlas.roles'), keys: ['primary', 'hover', 'pressed', 'soft', 'onPrimary', 'onSoft', 'topbar', 'bottombar', 'card', 'rail', 'page', 'sunken', 'text', 'text2', 'text3', 'border', 'divider'] },
    ]
    const ramp = themeRamp(theme.id, atlasMode, 6).map((n) => `#${n.toString(16).padStart(6, '0')}`)
    atlasModal.fill(`
      <div class="sh-atlas">
        <div class="sh-atlas__hero">
          <div>
            <div class="sh-atlas__eyebrow">${t('atlas.eyebrow')}</div>
            <div class="sh-atlas__name">${t(`settings.accent.${theme.id}`)}<span>${theme.en}</span></div>
            <p>${t(`atlas.intro.${theme.id}`)}</p>
          </div>
          <div class="sh-seg sh-atlas__mode">
            <button type="button" data-atlas-mode="light" aria-pressed="${atlasMode === 'light'}">${t('atlas.light')}</button>
            <button type="button" data-atlas-mode="dark" aria-pressed="${atlasMode === 'dark'}">${t('atlas.dark')}</button>
          </div>
        </div>
        <div class="sh-atlas__meta">
          <span>${t('atlas.hue')} ${theme.hue}°</span>
          <span>${t('atlas.primaryOklch')} ${theme.primaryOklch.join(' / ')}</span>
          <button type="button" class="sh-atlas__use" data-atlas-use>${theme.id === getAccent() ? t('atlas.used') : t('atlas.use')}</button>
        </div>
        <p class="sh-atlas__intro">${t('atlas.intro')}</p>
        <h3>${roleGroups[0]!.label}</h3>
        <div class="sh-atlas__roles">
          ${roleGroups[0]!.keys.map((key) => `
            <button type="button" class="sh-atlas__chip" data-copy="${roles[key]}" title="${t('atlas.copy')}">
              <i style="background:${roles[key]}"></i>
              <span>${t(`atlas.role.${key}`)}</span><code>${roles[key]}</code>
            </button>`).join('')}
        </div>
        <h3>${t('atlas.ramp')}</h3>
        <div class="sh-atlas__ramp">
          ${ramp.map((hex) => `
            <button type="button" data-copy="${hex}" title="${t('atlas.copy')}">
              <i style="background:${hex}"></i><code>${hex}</code>
            </button>`).join('')}
        </div>
        <p class="sh-atlas__note">${t('atlas.rampNote')}</p>
        <div class="sh-atlas__themes">
          ${THEME_ATLAS.map((x) => `
            <button type="button" class="sh-atlas__theme${x.id === theme.id ? ' is-on' : ''}" data-atlas-id="${x.id}">
              <i style="background:${x[atlasMode].primary}"></i>${t(`settings.accent.${x.id}`)}
            </button>`).join('')}
        </div>
        <p class="sh-atlas__note">${t('atlas.longPress')}</p>
      </div>`)

    atlasModal.wrap.querySelectorAll<HTMLButtonElement>('[data-atlas-mode]').forEach((b) => {
      b.addEventListener('click', () => {
        atlasMode = b.dataset.atlasMode === 'dark' ? 'dark' : 'light'
        renderAtlas()
      })
    })
    atlasModal.wrap.querySelectorAll<HTMLButtonElement>('[data-atlas-id]').forEach((b) => {
      b.addEventListener('click', () => {
        atlasId = b.dataset.atlasId!
        renderAtlas()
      })
    })
    atlasModal.wrap.querySelector<HTMLButtonElement>('[data-atlas-use]')?.addEventListener('click', () => {
      setAccent(theme.id)
      renderSettings()
      renderAtlas()
    })
    atlasModal.wrap.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((b) => {
      b.addEventListener('click', async () => {
        const hex = b.dataset.copy!
        showToast((await copyText(hex)) ? t('atlas.copied', { hex }) : t('atlas.copyFail', { hex }))
      })
    })
  }
  const openAtlas = (): void => {
    atlasId = getAccent()
    atlasMode = isDarkTheme() ? 'dark' : 'light'
    renderAtlas()
    atlasModal.wrap.hidden = false
    bringToFront(atlasModal.wrap)
  }

  const renderModals = (): void => {
    about.fill(aboutHtml())
    help.fill(helpHtml(opts.helpExtra))
  }
  renderModals()

  const openAbout = (): void => {
    about.wrap.hidden = false
    bringToFront(about.wrap)
  }
  const openHelp = (): void => {
    // 每次打开都重填：快捷键清单随页面/注册状态变化，挂载时那份可能已过期
    help.fill(helpHtml(opts.helpExtra))
    help.wrap.hidden = false
    bringToFront(help.wrap)
  }

  // ── 缓存设置（左右两栏：左大类 / 右下载+资源列表） ──────────────
  const cache = createModal('shell-cache', 'cache.title')

  // 自定义谱子导入的隐藏文件输入（乐谱分类里点「自定义谱子」触发）
  const scoreFileInput = el('input')
  scoreFileInput.type = 'file'
  scoreFileInput.accept = '.mxl,.xml,.musicxml,.mid,.midi,.kar,.mscz,.mscx,.gp,.gp5,.gp4,.gpx'
  scoreFileInput.multiple = true
  scoreFileInput.style.display = 'none'
  document.body.append(scoreFileInput)
  scoreFileInput.addEventListener('change', () => {
    const files = Array.from(scoreFileInput.files ?? [])
    scoreFileInput.value = ''
    for (const file of files) {
      void importCustomScore(file).catch((err) => {
        showToast(t('cache.toast.importFailed', { err: String(err) }), 'err')
      })
    }
  })

  subscribePreferenceProfiles(() => {
    if (curCat === 'preferences' && !cache.wrap.hidden) void refreshPreferenceProfiles()
  })

  // ── 下载完成/失败全局浮层提示（用户不在下载资源窗口时也能知道结果） ──
  // 复用模块级 showToast（aria-live 播报），不再各页/各处自造提示容器。
  // 对比上一次状态：queued/downloading → done/failed 的转变弹提示。
  // 下载窗口开着时用户看得到进度，不打扰；离开后完成/失败才提示。
  const dlPrev = new Map<string, ResStatus>()
  subscribeRes(() => {
    const all: ResState[] = [
      ...listResources('soundfont'),
      ...listResources('texture'),
      ...listResources('engine'),
    ]
    for (const s of all) {
      const prev = dlPrev.get(s.id)
      const finished = (prev === 'queued' || prev === 'downloading') && (s.status === 'done' || s.status === 'failed' || s.status === 'error')
      if (finished && s.category === 'engine' && s.status === 'failed') {
        // 引擎下载失败的原因可能很长（逐来源汇总），资源面板内有完整展示；
        // 窗口关闭时只提示「失败」，避免 toast 被多行文本撑爆。
        if (cache.wrap.hidden) showToast(t('cache.toast.failed', { name: resourceLabel(s) }), 'err')
      } else if (finished && cache.wrap.hidden) {
        if (s.status === 'done') showToast(t('cache.toast.done', { name: resourceLabel(s) }), 'ok')
        else showToast(t('cache.toast.failed', { name: resourceLabel(s) }), 'err')
      }
      dlPrev.set(s.id, s.status)
    }
  })

  type CatKey = ResCategory | 'preferences'
  const CAT_KEYS: Record<CatKey, string> = {
    soundfont: 'cache.cat.soundfont',
    texture: 'cache.cat.texture',
    score: 'cache.cat.score',
    engine: 'cache.cat.engine',
    preferences: 'cache.cat.preferences',
  }
  const resourceLabel = (s: ResState): string => {
    if (getLocale() === 'zh-CN') return s.label ?? s.name
    return s.name.replace(/[_-]+/g, ' ').trim()
  }
  const resourceGroup = (s: ResState): string => {
    if (s.id.startsWith('custom-')) return t('cache.score.mine')
    const fallback = t(CAT_KEYS[s.category] ?? 'cache.cat.other')
    if (getLocale() === 'en') return s.groupEn ?? s.group ?? fallback
    return s.group ?? fallback
  }
  let curCat: CatKey = 'soundfont'
  let unsubscribeRes: (() => void) | null = null
  let unsubscribeEngine: (() => void) | null = null

  function statusLabel(s: ResState): string {
    switch (s.status) {
      case 'queued': return t('cache.status.queued')
      case 'downloading': return t('cache.status.downloading', { n: s.progress })
      case 'failed': return t('cache.status.failed')
      case 'error': return t('cache.status.error')
      case 'done': return s.inUse ? t('cache.status.inUse') : t('cache.status.idle')
      default: return ''
    }
  }
  function statusClass(s: ResState): string {
    if (s.status === 'queued') return 'is-wait'
    if (s.status === 'downloading') return 'is-dl'
    if (s.status === 'failed' || s.status === 'error') return 'is-bad'
    if (s.status === 'done') return s.inUse ? 'is-use' : 'is-ok'
    return ''
  }

  /** 按搜索词过滤下载树（renderCachePanel 重建后也要复用） */
  function applyDlFilter(search: HTMLInputElement | null, tree: HTMLElement | null): void {
    if (!search || !tree) return
    const q = search.value.trim().toLowerCase()
    tree.querySelectorAll<HTMLElement>('.sh-cache__dlitem').forEach((item) => {
      const name = item.querySelector('.sh-cache__dlitem-name')?.textContent ?? ''
      item.hidden = q !== '' && !name.toLowerCase().includes(q)
    })
    tree.querySelectorAll<HTMLDetailsElement>('.sh-cache__grp').forEach((grp) => {
      const visible = grp.querySelectorAll('.sh-cache__dlitem:not([hidden])').length
      grp.hidden = visible === 0
    })
  }

  // 面板结构签名：只有「已下载项 / 可下载项」的成员变化时才整窗重建。
  // 下载进度每秒会 emit 多次，若每次都 innerHTML 重建会明显卡顿——
  // 进度变化只就地改状态标签与体积文本。
  let cacheStructSig = ''
  let prefsStructSig = ''
  function cacheSignature(): string {
    if (curCat === 'preferences')
      return `preferences:${prefsStructSig}:${getActiveProfileId()}:${isAutosave() ? 1 : 0}:${shouldAutoClearImported() ? 1 : 0}`
    if (curCat === 'engine') {
      const st = engineStatus()
      const dl = listDownloaded('engine')
        .map((s) => `${s.id}:${s.status}:${s.error ?? ''}`)
        .join(',')
      return `engine|${st.phase}|${st.source?.id ?? ''}|${st.attemptIndex}|${st.attemptTotal}|${st.offline ? 1 : 0}|${dl}`
    }
    const cat = curCat as ResCategory
    const dl = listDownloaded(cat).map((s) => s.id)
    const idle = listResources(cat).filter((r) => r.status === 'idle').map((r) => r.id)
    return `${cat}|${dl.join(',')}|${idle.join(',')}`
  }
  function patchCacheStatus(): void {
    if (curCat === 'preferences') return
    if (curCat === 'engine') {
      patchEnginePrefs()
      return
    }
    for (const s of listDownloaded(curCat as ResCategory)) {
      const row = cache.wrap.querySelector<HTMLElement>(`.sh-cache__row[data-res="${CSS.escape(s.id)}"]`)
      if (!row) continue
      const tag = row.querySelector<HTMLElement>('.sh-cache__tag')
      if (tag) {
        const cls = `sh-cache__tag ${statusClass(s)}`
        const txt = statusLabel(s)
        // 值没变就不写 DOM：避免无意义的重绘（下载中每帧都会走到这里）
        if (tag.className !== cls) tag.className = cls
        if (tag.textContent !== txt) tag.textContent = txt
      }
      const meta = row.querySelector<HTMLElement>('.sh-cache__meta')
      if (meta) {
        const txt = s.bytes ? formatBytes(s.bytes) : ''
        if (meta.textContent !== txt) meta.textContent = txt
      }
    }
  }
  // 显示内容签名：进度/状态/占用/体积都没变时整帧跳过，不再触碰 DOM。
  // 进度文案只精确到整数百分比，天然把每 chunk 一次的 emit 收敛到 ~100 次。
  let cacheStatusSig = ''
  function cacheStatusSignature(): string {
    if (curCat === 'preferences') return cacheSignature()
    if (curCat === 'engine') {
      const st = engineStatus()
      return `engine:${st.phase}:${st.attemptIndex}:${st.attemptTotal}:${st.error ?? ''}:${st.attempts.map((a) => `${a.source.id}:${a.stage}:${a.ok}`).join(',')}`
    }
    return listDownloaded(curCat as ResCategory)
      .map((s) => `${s.id}:${s.status}:${s.progress}:${s.inUse ? 1 : 0}:${s.bytes}`)
      .join('|')
  }
  let cacheRefreshRaf = 0
  function scheduleCacheRefresh(): void {
    if (cacheRefreshRaf) return
    cacheRefreshRaf = requestAnimationFrame(() => {
      cacheRefreshRaf = 0
      if (cache.wrap.hidden) return
      if (cacheSignature() !== cacheStructSig) {
        renderCachePanel()
        return
      }
      const sig = cacheStatusSignature()
      if (sig === cacheStatusSig) return
      cacheStatusSig = sig
      patchCacheStatus()
    })
  }

  let audioPrefsHandle: AudioPrefsHandle | null = null
  function renderCachePanel(): void {
    // 重建前销毁上一份音频偏好控件，避免 onAudioPrefChange/onLocaleChange 监听累积
    audioPrefsHandle?.destroy()
    audioPrefsHandle = null
    // 记住搜索词与展开的分组，重建后恢复，避免下载开始时输入/展开状态被重置
    const keepSearch = cache.wrap.querySelector<HTMLInputElement>('[data-dl-search]')?.value ?? ''
    const keepOpen = [...cache.wrap.querySelectorAll<HTMLDetailsElement>('.sh-cache__grp[open]')]
      .map((d) => d.querySelector('summary span')?.textContent ?? '')
      .filter(Boolean)

    // 下载资源窗口只展示外链拉取的分类（音色 / 贴图）；
    // 字体分片、钢琴采样是本项目自带的本地资源，不在此窗口出现。
    const cats: CatKey[] = [...listCategories(), 'preferences'] as CatKey[]
    const nav = cats.map((c) =>
      `<button class="sh-cache__nav${c === curCat ? ' is-active' : ''}" type="button" data-cat="${c}">${t(CAT_KEYS[c])}</button>`,
    ).join('')

    let right = ''
    if (curCat === 'preferences') {
      right = renderPreferencesCat()
    } else {
      right = renderResCat(curCat as ResCategory)
    }

    cache.fill(`
      <div class="sh-cache sh-cache--2col">
        <nav class="sh-cache__sidebar">${nav}</nav>
        <div class="sh-cache__main">${right}</div>
      </div>`)
    cacheStructSig = cacheSignature()
    cacheStatusSig = cacheStatusSignature()

    // 恢复搜索词与展开状态
    const searchEl = cache.wrap.querySelector<HTMLInputElement>('[data-dl-search]')
    if (searchEl && keepSearch) searchEl.value = keepSearch
    applyDlFilter(searchEl, cache.wrap.querySelector<HTMLElement>('[data-dl-tree]'))
    cache.wrap.querySelectorAll<HTMLDetailsElement>('.sh-cache__grp').forEach((d) => {
      const k = d.querySelector('summary span')?.textContent ?? ''
      // 引擎分组默认展开：下载按钮是这一页的主要操作，不能藏在折叠区里。
      if (keepOpen.includes(k) || (curCat === 'engine' && !keepOpen.length)) d.open = true
    })

    // 音色分类：挂载共享音频偏好控件（替换占位符）
    const prefsMount = cache.wrap.querySelector('[data-aprefs-mount]')
    if (prefsMount) {
      audioPrefsHandle = createAudioPrefs({
        sf: 'cache.pref.autoSf', sfHint: 'cache.pref.autoSf.desc',
        poll: 'cache.pref.poll', pollHint: 'cache.pref.poll.desc',
        mirror: 'cache.pref.mirror', mirrorHint: 'cache.pref.mirror.desc',
      })
      prefsMount.replaceWith(audioPrefsHandle.el)
    }
    // 引擎分类：挂载来源自绘下拉（替换占位符）
    if (curCat === 'engine') {
      mountEngineSourceSelect()
      renderEngineProbeResults()
    }

    bindCacheEvents()
    if (curCat === 'preferences') void refreshPreferenceProfiles()
  }

  /** 引擎状态行：就绪 / 正在尝试第几个来源 / 失败；失败时给重试入口。 */
  function engineStatusHtml(): string {
    const st = engineStatus()
    let cls = ''
    let text = ''
    if (st.phase === 'ready') {
      cls = 'is-ok'
      text = st.offline ? t('engine.status.readyOffline') : t('engine.status.ready')
    } else if (st.phase === 'failed') {
      cls = 'is-bad'
      text = t('engine.status.failed')
    } else if (st.phase === 'probing' || st.phase === 'loading') {
      cls = 'is-wait'
      const source = st.source ? t(st.source.labelKey) : t('engine.status.preparing')
      text = st.attemptTotal > 1
        ? t('engine.status.trying', { source, i: st.attemptIndex, n: st.attemptTotal })
        : source
    } else {
      text = t('engine.status.idle')
    }
    return `<span class="sh-apref__tag ${cls}" data-engine-status>${escapeHtml(text)}</span>
      <button class="sh-btn sh-btn--sm" type="button" data-engine-retry ${st.phase === 'probing' || st.phase === 'loading' ? 'hidden' : ''}>${escapeHtml(t('engine.action.retry'))}</button>`
  }

  /**
   * 引擎分类的来源选择区：手动指定来源、检测全部来源、查看当前尝试进度与失败明细。
   * 下载按钮在下方资源行里；这里的「重试加载」只重新初始化引擎，不重复下载。
   */
  function renderEnginePrefs(): string {
    return `
      <div class="sh-cache__prefs sh-engine">
        <div class="sh-engine__status">
          ${engineStatusHtml()}
        </div>
        <div class="sh-apref sh-apref--src">
          <span>${escapeHtml(t('engine.src.label'))}</span>
          <div data-engine-source-mount></div>
        </div>
        <div class="sh-engine__actions">
          <button class="sh-btn sh-btn--sm" type="button" data-engine-check>${escapeHtml(t('engine.src.checkAll'))}</button>
          <span class="sh-engine__check-summary" data-engine-check-summary></span>
        </div>
        <div class="sh-engine__probes" data-engine-probes hidden></div>
        <div class="sh-engine__error" data-engine-error hidden></div>
        <p class="sh-cache__note">${escapeHtml(t('engine.src.hint'))}</p>
        <p class="sh-cache__note">${escapeHtml(t('engine.dl.hint'))}</p>
      </div>`
  }

  /** 只更新状态相关节点，避免探测/加载期间整棵下拉被重建。 */
  function patchEnginePrefs(): void {
    const box = cache.wrap.querySelector<HTMLElement>('.sh-engine__status')
    if (box) box.innerHTML = engineStatusHtml()
    const errBox = cache.wrap.querySelector<HTMLElement>('[data-engine-error]')
    if (errBox) {
      const st = engineStatus()
      errBox.hidden = !st.error
      errBox.textContent = st.error ?? ''
    }
  }

  /** 挂载引擎来源的自绘下拉（原生 select 在各浏览器弹层不可控，故用统一组件） */
  function mountEngineSourceSelect(): void {
    const mount = cache.wrap.querySelector('[data-engine-source-mount]')
    if (!mount) return
    const handle = createSelect({
      options: [
        { v: '', l: t('engine.src.auto') },
        ...ENGINE_SOURCES.map((s) => ({ v: s.id, l: t(s.labelKey) })),
      ],
      value: preferredEngineSource() ?? '',
      onChange: (v) => {
        selectEngineSource(v || null)
        renderCachePanel()
      },
      ariaLabel: t('engine.src.label'),
    })
    mount.replaceWith(handle.el)
  }

  /** 渲染一次「检测全部来源」的逐文件结果。 */
  function paintEngineProbes(results: EngineProbeResult[]): void {
    const box = cache.wrap.querySelector<HTMLElement>('[data-engine-probes]')
    if (!box) return
    box.hidden = false
    box.innerHTML = results.map((r) => {
      const title = t(r.source.labelKey)
      const bad = r.files.filter((f) => !f.ok)
      const state = r.ok
        ? `<span class="is-ok">${escapeHtml(t('engine.src.ok'))}</span>`
        : `<span class="is-bad">${escapeHtml(t('engine.src.unavailableShort'))}</span>`
      const detail = r.ok
        ? ''
        : `<div class="sh-engine__probe-detail">${escapeHtml(bad.map((f) => `${f.file}：${f.reason ?? `HTTP ${f.status}`}`).join('；'))}</div>`
      return `<div class="sh-engine__probe">
        <div class="sh-engine__probe-head"><b>${escapeHtml(title)}</b>${state}</div>
        ${detail}
      </div>`
    }).join('')
  }

  function renderEngineProbeResults(): void {
    // 打开面板时若已有加载探测结果，直接复用，不必再发一轮 HEAD。
    const probes = engineStatus().probes
    if (probes.length) paintEngineProbes(probes)
    patchEnginePrefs()
  }

  function renderResCat(cat: ResCategory): string {
    const driver = getDriver(cat)
    if (!driver) return `<p class="sh-cache__none">${t('cache.none')}</p>`
    const items = listDownloaded(cat)
    // 可下载资源（仅未下载的 idle，天然防重复）：按 group 折叠分组
    const all = listResources(cat)
    const idle = all.filter((r) => r.status === 'idle')
    let dlHtml = ''
    if (driver.downloadable) {
      // 音色分类顶部：全局音频偏好（共享控件）+ 自定义导入（即将支持）
      const prefsHtml = cat === 'soundfont' ? `
        <div class="sh-cache__prefs">
          <div data-aprefs-mount></div>
          <div class="sh-apref sh-apref--soon" title="${t('cache.dl.soonTip')}">
            <span>${t('cache.pref.custom')}</span>
            <em>${t('cache.dl.soon')}</em>
          </div>
        </div>` : cat === 'texture' ? `
        <div class="sh-cache__prefs">
          <div class="sh-apref sh-apref--src">
            <span>${t('cache.pref.mirror')}</span>
            <em>${t('cache.pref.texSrc')}</em>
          </div>
          <div class="sh-apref sh-apref--soon" title="${t('cache.dl.soonTip')}">
            <span>${t('cache.pref.custom')}</span>
            <em>${t('cache.dl.soon')}</em>
          </div>
        </div>` : cat === 'score' ? `
        <div class="sh-cache__prefs">
          <div class="sh-apref sh-apref--src">
            <span>${t('cache.score.note')}</span>
          </div>
          <button class="sh-apref" type="button" data-score-custom style="background:none;border:none;padding:0;font:inherit">
            <span>${t('cache.score.custom')}</span>
            <em>${t('cache.dl.go')}</em>
          </button>
        </div>` : cat === 'engine' ? renderEnginePrefs() : ''
      if (!idle.length) {
        dlHtml = `${prefsHtml}<p class="sh-cache__none">${t('cache.dl.allDone')}</p>`
      } else {
        // 按 group 分组
        const groups = new Map<string, ResState[]>()
        for (const r of idle) {
          const g = resourceGroup(r)
          if (!groups.has(g)) groups.set(g, [])
          groups.get(g)!.push(r)
        }
        const tree = [...groups.entries()].map(([g, rs]) => `
          <details class="sh-cache__grp"${cat === 'engine' ? ' open' : ''}>
            <summary class="sh-cache__grp-head">
              <span>${escapeHtml(g)}</span>
              <span class="sh-cache__grp-cnt">${rs.length}</span>
            </summary>
            <div class="sh-cache__grp-body">
              ${rs.map((r) => `
                <button class="sh-cache__dlitem" type="button" data-dl="${escapeHtml(r.id)}">
                  <span class="sh-cache__dlitem-name">${escapeHtml(resourceLabel(r))}</span>
                  <span class="sh-cache__dlitem-idle">${t('cache.dl.go')}</span>
                </button>`).join('')}
            </div>
          </details>`).join('')
        dlHtml = `
          ${prefsHtml}
          <div class="sh-cache__dlbox">
            <input class="sh-cache__search" type="search" placeholder="${t('cache.dl.search')}" data-dl-search>
            <div class="sh-cache__tree" data-dl-tree>${tree}</div>
          </div>`
      }
    }

    const rows = items.length
      ? items.map((s) => `
          <div class="sh-cache__row" data-res="${escapeHtml(s.id)}">
            <div class="sh-cache__info">
              <div class="sh-cache__name">${escapeHtml(resourceLabel(s))}</div>
              <div class="sh-cache__desc">${escapeHtml(resourceGroup(s))}</div>
            </div>
            <span class="sh-cache__tag ${statusClass(s)}">${statusLabel(s)}</span>
            <span class="sh-cache__meta">${s.bytes ? formatBytes(s.bytes) : ''}</span>
            ${cat === 'engine' && s.status === 'failed' && s.error ? `<div class="sh-cache__row-error">${escapeHtml(s.error)}</div>` : ''}
            ${cat === 'score' ? `<button class="sh-btn sh-btn--sm" type="button" data-use="${escapeHtml(s.id)}">${t('cache.use')}</button>` : ''}
            ${s.id.startsWith('custom-') ? '' : `<button class="sh-btn sh-btn--sm" type="button" data-redl="${escapeHtml(s.id)}" title="${t('cache.redl')}">↻</button>`}
            <button class="sh-btn sh-btn--sm" type="button" data-del="${escapeHtml(s.id)}" title="${t('cache.del')}">✕</button>
          </div>`).join('')
      : `<p class="sh-cache__none">${t('cache.emptyList')}</p>`

    return `${dlHtml}<div class="sh-cache__list">${rows}</div><p class="sh-cache__note">${t('cache.note')}</p>`
  }

  function renderPreferencesCat(): string {
    return `
      <div class="sh-prefs">
        <div class="sh-prefs__controls">
          <label class="sh-apref"><input type="checkbox" data-pref-autosave${isAutosave() ? ' checked' : ''}><span>${t('cache.prefs.autosave')}</span></label>
          <label class="sh-apref"><input type="checkbox" data-pref-autoclear${shouldAutoClearImported() ? ' checked' : ''}><span>${t('cache.prefs.autoclear')}</span></label>
          <button class="sh-btn sh-btn--sm" type="button" data-pref-clear>${t('cache.prefs.clear')}</button>
        </div>
        <p class="sh-cache__note">${t('cache.prefs.note')}</p>
        <div class="sh-cache__list" data-pref-list><p class="sh-cache__none">${t('cache.prefs.loading')}</p></div>
      </div>`
  }

  async function refreshPreferenceProfiles(): Promise<void> {
    const list = cache.wrap.querySelector<HTMLElement>('[data-pref-list]')
    if (!list) return
    try {
      const profiles = await getPreferenceProfiles()
      prefsStructSig = profiles.map((p) => `${p.id}:${p.updatedAt}`).join('|')
      const active = getActiveProfileId()
      list.innerHTML = profiles.map((profile) => {
        const checked = active === profile.id
        const remove = profile.kind === 'imported'
          ? `<button class="sh-btn sh-btn--sm" type="button" data-pref-delete="${escapeHtml(profile.id)}" title="${t('cache.del')}">✕</button>`
          : ''
        return `<div class="sh-cache__row" data-pref-row="${escapeHtml(profile.id)}">
          <label class="sh-prefs__name"><input type="checkbox" data-pref-activate="${escapeHtml(profile.id)}"${checked ? ' checked' : ''}><span>${escapeHtml(profile.name)}</span></label>
          <span class="sh-cache__tag ${checked ? 'is-use' : 'is-ok'}">${checked ? t('cache.prefs.active') : t('cache.prefs.saved')}</span>
          <span class="sh-cache__meta">${Object.keys(profile.values).length} ${t('cache.unit')}</span>
          ${remove}
        </div>`
      }).join('')
      const autosave = cache.wrap.querySelector<HTMLInputElement>('[data-pref-autosave]')
      const autoclear = cache.wrap.querySelector<HTMLInputElement>('[data-pref-autoclear]')
      if (autosave) autosave.checked = isAutosave()
      if (autoclear) autoclear.checked = shouldAutoClearImported()
      cacheStructSig = cacheSignature()
      cacheStatusSig = cacheStatusSignature()
      bindPreferenceEvents()
    } catch (err) {
      list.innerHTML = `<p class="sh-cache__none">${t('cache.prefs.error', { err: String(err) })}</p>`
    }
  }

  function bindPreferenceEvents(): void {
    const autosave = cache.wrap.querySelector<HTMLInputElement>('[data-pref-autosave]')
    const autoclear = cache.wrap.querySelector<HTMLInputElement>('[data-pref-autoclear]')
    autosave?.addEventListener('change', () => setAutosave(autosave.checked))
    autoclear?.addEventListener('change', () => setAutoClearImported(autoclear.checked))
    cache.wrap.querySelectorAll<HTMLInputElement>('[data-pref-activate]').forEach((input) => {
      input.addEventListener('change', () => {
        const id = input.dataset.prefActivate!
        void activatePreferenceProfile(input.checked ? id : null)
          .then(() => location.reload())
          .catch((err) => showToast(String(err), 'err'))
      })
    })
    cache.wrap.querySelectorAll<HTMLButtonElement>('[data-pref-delete]').forEach((button) => {
      button.addEventListener('click', () => {
        const id = button.dataset.prefDelete!
        void confirmDialog({
          title: t('cache.prefs.deleteTitle'),
          message: t('cache.prefs.deleteMsg'),
          confirmText: t('cache.del'),
          danger: true,
        }).then((ok) => {
          if (!ok) return
          void deleteImportedProfile(id)
            .then(() => refreshPreferenceProfiles())
            .catch((err) => showToast(String(err), 'err'))
        })
      })
    })
    cache.wrap.querySelector<HTMLButtonElement>('[data-pref-clear]')?.addEventListener('click', () => {
      void confirmDialog({
        title: t('cache.prefs.clearTitle'),
        message: t('cache.prefs.clearMsg'),
        confirmText: t('cache.prefs.clear'),
        danger: true,
      }).then((ok) => {
        if (!ok) return
        void clearImportedProfiles()
          .then(() => refreshPreferenceProfiles())
          .catch((err) => showToast(String(err), 'err'))
      })
    })
  }

  function bindCacheEvents(): void {
    cache.wrap.querySelectorAll<HTMLButtonElement>('[data-cat]').forEach((b) => {
      b.addEventListener('click', () => {
        curCat = b.dataset.cat as CatKey
        refreshInUse(curCat as ResCategory)
        // 选中贴图时拉取 Poly Haven 清单（懒加载，已加载则跳过）
        if (curCat === 'texture') void ensureTextureCatalog().then(renderCachePanel)
        // 选中乐谱时拉取 GitHub 目录（懒加载，已加载则跳过）
        if (curCat === 'score') void ensureScoreCatalog().then(renderCachePanel)
        renderCachePanel()
      })
    })
    // 引擎来源可用性检测：一次列出所有来源，以及具体哪个文件、什么状态码失败。
    cache.wrap.querySelectorAll<HTMLButtonElement>('[data-engine-check]').forEach((b) => {
      b.addEventListener('click', () => {
        const summary = cache.wrap.querySelector<HTMLElement>('[data-engine-check-summary]')
        const box = cache.wrap.querySelector<HTMLElement>('[data-engine-probes]')
        b.disabled = true
        if (summary) {
          summary.textContent = t('engine.src.checking')
          summary.className = 'sh-engine__check-summary'
        }
        if (box) box.hidden = true
        void checkAllEngineSources().then((results) => {
          b.disabled = false
          const okCount = results.filter((r) => r.ok).length
          if (summary) {
            summary.textContent = t('engine.src.checkSummary', { ok: okCount, total: results.length })
            summary.className = `sh-engine__check-summary ${okCount ? 'is-ok' : 'is-bad'}`
          }
          paintEngineProbes(results)
        }).catch((err: unknown) => {
          b.disabled = false
          if (summary) {
            summary.textContent = String(err)
            summary.className = 'sh-engine__check-summary is-bad'
          }
        })
      })
    })
    // 失败后原地重试；加载中的按钮隐藏，防止并发重复初始化。
    cache.wrap.querySelectorAll<HTMLButtonElement>('[data-engine-retry]').forEach((b) => {
      b.addEventListener('click', () => {
        void retryEngineLoad().catch(() => { /* 失败原因已写入 engineStatus，面板会刷新 */ })
      })
    })
    // 下载树里的单项：点击即下载（已下好的不在树里，天然防重复）
    cache.wrap.querySelectorAll<HTMLButtonElement>('[data-dl]').forEach((b) => {
      b.addEventListener('click', () => void downloadResource(b.dataset.dl!))
    })
    // 搜索过滤
    const search = cache.wrap.querySelector<HTMLInputElement>('[data-dl-search]')
    const tree = cache.wrap.querySelector<HTMLElement>('[data-dl-tree]')
    if (search && tree) {
      search.addEventListener('input', () => applyDlFilter(search, tree))
    }
    cache.wrap.querySelectorAll<HTMLButtonElement>('[data-redl]').forEach((b) => {
      b.addEventListener('click', () => void redownloadResource(b.dataset.redl!))
    })
    cache.wrap.querySelectorAll<HTMLButtonElement>('[data-del]').forEach((b) => {
      b.addEventListener('click', () => void deleteResource(b.dataset.del!))
    })
    // 乐谱分类：「使用」直接走导入（其内部含切谱确认与 goStep）
    cache.wrap.querySelectorAll<HTMLButtonElement>('[data-use]').forEach((b) => {
      b.addEventListener('click', () => {
        if (b.dataset.use) void useScore(b.dataset.use)
      })
    })
    // 自定义谱子：触发隐藏文件输入
    cache.wrap.querySelectorAll<HTMLButtonElement>('[data-score-custom]').forEach((b) => {
      b.addEventListener('click', () => scoreFileInput.click())
    })
  }

  const openCache = (cat?: string): void => {
    curCat = 'soundfont'
    if (cat && cat in CAT_KEYS) curCat = cat as CatKey
    // 直接打开到乐谱分类时也触发目录懒加载（与侧栏点击一致）
    if (curCat === 'score') void ensureScoreCatalog().then(renderCachePanel)
    renderCachePanel()
    cache.wrap.hidden = false
    bringToFront(cache.wrap)
    if (!unsubscribeRes) {
      // 进度事件高频触发：合并到下一帧，仅在结构变化时重建，其余就地打补丁
      unsubscribeRes = subscribeRes(scheduleCacheRefresh)
    }
    if (!unsubscribeEngine) {
      unsubscribeEngine = subscribeEngine(() => {
        if (!cache.wrap.hidden && curCat === 'engine') scheduleCacheRefresh()
      })
    }
  }

  // ── 低性能设备一次性提示（进入网站只弹一次） ──
  function maybePerfWarn(): void {
    try {
      if (localStorage.getItem('lumiscore.perfWarnShown') === '1') return
    } catch { /* noop */ }
    const weak = getDevicePolicy().tier <= 2
    if (!weak) return
    const notice = (window as unknown as { LumiRuntimeNotice?: { show: (opts: unknown) => HTMLElement; close: (node?: HTMLElement) => void } }).LumiRuntimeNotice
    if (!notice) return
    const box = notice.show({
      title: t('runtime.title'),
      message: `${t('perf.title')}：${t('perf.body')}`,
      tone: 'warning',
      actions: [{ label: t('perf.ok'), primary: true, onClick: dismiss }],
    })
    function dismiss(): void {
      notice?.close(box)
      try { localStorage.setItem('lumiscore.perfWarnShown', '1') } catch { /* noop */ }
    }
  }
  maybePerfWarn()

  // ── 下拉开合 ──
  const menus: Array<{ btn: HTMLElement; drop: HTMLElement }> = [
    { btn: setBtn, drop: setDrop },
    { btn: toolsBtn, drop: toolsDrop },
    ...(tracksBtn && tracksDrop ? [{ btn: tracksBtn, drop: tracksDrop }] : []),
    ...(aspectBtn && aspectDrop ? [{ btn: aspectBtn, drop: aspectDrop }] : []),
  ]
  function closeDropdowns(except?: HTMLElement): void {
    for (const m of menus) {
      if (m.drop === except) continue
      shutDrop(m.drop, m.btn)
      m.btn.setAttribute('aria-expanded', 'false')
    }
    const caret = nextWrap?.querySelector<HTMLButtonElement>('.sh-next__caret')
    if (nextDrop && nextDrop !== except) {
      nextDrop.hidden = true
      caret?.setAttribute('aria-expanded', 'false')
      caret?.classList.remove('is-open')
    }
    if (stepsDrop !== except) {
      shutDrop(stepsDrop)
      pageCount.classList.remove('is-open')
      stepBtnEl?.classList.remove('is-open')
    }
  }
  /** 按钮 ↔ 下拉的开合绑定；页面注册的 dockable 也走这一套，closeDropdowns 才管得到它 */
  function bindMenu(btn: HTMLElement, drop: HTMLElement): void {
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      // 设置/播控每次打开重建对应偏好区，确保外部改动与当前语言已同步。
      if (btn === setBtn) renderSettings()
      if (btn === tracksBtn) renderPlaybackPrefs()
      if (!drop.hidden) {
        shutDrop(drop, btn)
        btn.setAttribute('aria-expanded', 'false')
      } else {
        btn.setAttribute('aria-expanded', 'true')
        openDrop(btn, drop, btn)
      }
    })
    drop.addEventListener('click', (e) => {
      e.stopPropagation()
      bringToFront(drop)
    })
  }
  for (const m of menus) bindMenu(m.btn, m.drop)
  document.addEventListener('click', () => closeDropdowns())

  // ── 形态注册表：工具 / 音轨 / 比例可整块切成悬浮窗 ──────────────
  // 设置与步骤不参与（用户口径：那两项保持顶栏下拉）；同一内容只有一种形态，
  // 切到悬浮窗就把顶栏那颗图标收掉，图标拖出顶栏带 / 窗体拖回顶栏带来回切换。
  type DockItem = {
    id: string
    titleKey: string
    iconHTML: string
    btn: HTMLButtonElement
    drop: HTMLElement
    home: HTMLElement
  }
  const dockItems: DockItem[] = [
    { id: 'tools', titleKey: 'topbar.tools', iconHTML: SVG.dots, btn: toolsBtn, drop: toolsDrop, home: toolsMenu },
    ...(tracksBtn && tracksDrop && tracksMenu
      ? [{ id: 'tracks', titleKey: 'topbar.playback', iconHTML: SVG.tracks, btn: tracksBtn, drop: tracksDrop, home: tracksMenu }]
      : []),
    ...(aspectBtn && aspectDrop && aspectMenu
      ? [{ id: 'aspect', titleKey: 'topbar.aspect', iconHTML: SVG.aspect, btn: aspectBtn, drop: aspectDrop, home: aspectMenu }]
      : []),
  ]
  const dockFloats = new Map<string, FloatingHandle>()
  /** 左右两块侧编辑区：内容进来/出去都由 dock 形态切换驱动，宽度存 localStorage */
  const docks = createSideDocks()
  // 拖中缝改宽度时同样要让画布跟着重算（侧区内部自己 paint，不会触发 window resize）
  window.addEventListener('pointerup', () => {
    if (isRichLayout()) docks.refresh()
  })
  const dock: DockRegistry = createDockRegistry(docks)

  /** 下拉顶部的显式浮窗入口。普通横屏走现有 dock；其他布局没有浮窗形态，
   *  按钮保持可见但禁用，并通过 title 解释，不偷偷维护第二套窗口。 */
  function paintDropFloatEntry(b: HTMLButtonElement): void {
    const label = b.querySelector<HTMLElement>('.sh-dd-float__label')
    if (label) label.textContent = floatPanelLabel()
    const rich = isRichLayout()
    b.disabled = !rich
    b.title = rich ? floatPanelLabel() : (getLocale() === 'en' ? 'Available in standard landscape view' : '普通横屏可拖出为悬浮窗')
    b.setAttribute('aria-label', floatPanelLabel())
  }

  function refreshDropFloatEntries(): void {
    document.querySelectorAll<HTMLButtonElement>('.sh-dd-float').forEach(paintDropFloatEntry)
  }

  function addDropFloatEntry(id: string, drop: HTMLElement, anchorBtn: HTMLElement): void {
    if (drop.querySelector(':scope > .sh-dd-float')) return
    const b = el('button', 'sh-dd-float')
    b.type = 'button'
    b.innerHTML = `${SVG.detach}<span class="sh-dd-float__label"></span>`
    paintDropFloatEntry(b)
    b.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (!isRichLayout()) return
      const a = dropAnchors.get(drop) ?? anchorBtn
      const ar = a.getBoundingClientRect()
      const c = canvasRect()
      const pos = {
        x: Math.min(Math.max(c.left + 8, ar.left - 24), Math.max(c.left + 8, c.right - 280)),
        y: Math.min(Math.max(c.top + 8, ar.bottom + 8), Math.max(c.top + 8, c.bottom - 180)),
      }
      closeDropdowns(drop)
      dock.setForm(id, 'float', pos, false)
    })
    drop.prepend(b)
  }

  /** id → 那块内容本体，用来事后核对它究竟落在哪一格 */
  const sideContents = new Map<string, HTMLElement>()
  function syncSideSlots(): void {
    for (const [id, content] of sideContents) {
      const cell = content.closest<HTMLElement>('.sh-sidedock__slot')
      const zone = content.closest<HTMLElement>('.sh-sidedock')
      if (!cell || !zone) continue
      const side: Side = zone.dataset.side === 'left' ? 'left' : 'right'
      const slot: SideSlot = cell.classList.contains('sh-sidedock__slot--top')
        ? 'top'
        : cell.classList.contains('sh-sidedock__slot--bottom')
          ? 'bottom'
          : 'full'
      dock.rememberSlot(id, side, slot)
    }
  }

  /** 侧区一有进出/宽度变化，画布避让变量就变。第五页有 ResizeObserver 盯着容器，
   *  但第 2/3 页只监听 window resize —— 这里补发一次，否则画布还按旧宽度画。 */
  function syncCanvasAfterSide(): void {
    repositionDrops()
    window.dispatchEvent(new Event('resize'))
  }
  /** 形态切换时清掉「下拉时代」写过的内联尺寸：
   *  拉过大小的下拉换到悬浮窗/侧区后，那套 fixed 尺寸会盖住新容器的排版。 */
  function clearDropInlineSize(drop: HTMLElement): void {
    drop.style.width = ''
    drop.style.height = ''
    drop.style.maxWidth = ''
    drop.style.maxHeight = ''
    drop.style.position = ''
    drop.style.left = ''
    drop.style.top = ''
    drop.style.right = ''
  }

  /** 侧编辑区的包装层：一条标题行 + 内容。
   *  标题行不能塞进 content 自己的 children——工具下拉每次重绘都 textContent=''，
   *  会把唯一的「还原」出口一起抹掉，侧区就成了只进不出的死格。 */
  const sideWrap = new WeakMap<HTMLElement, HTMLElement>()
  function wrapOf(content: HTMLElement, titleKey: string, onRelease: () => void): HTMLElement {
    const cached = sideWrap.get(content)
    if (cached) return cached
    const box = el('div', 'sh-sidedock__panel')
    const bar = el('div', 'sh-sidedock__bar')
    const name = el('span', 'sh-sidedock__title')
    if (titleKey !== 'topbar.playback') name.dataset.i18n = titleKey
    name.textContent = dockTitleLabel(titleKey)
    const btn = el('button', 'sh-btn sh-btn--sm')
    btn.type = 'button'
    btn.dataset.i18n = 'dock.sideRelease'
    btn.textContent = t('dock.sideRelease')
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      onRelease()
    })
    bar.append(name, btn)
    box.append(bar, content)
    sideWrap.set(content, box)
    return box
  }

  function sideMount(
    content: HTMLElement,
    side: 'left' | 'right',
    slot: 'full' | 'top' | 'bottom',
    titleKey: string,
    onRelease: () => void,
  ): void {
    content.classList.add('sh-dropdown--side')
    // 换形态 = 换排版的负责人：下拉时代存下来的内联尺寸与贴边粗线都不该跟过来
    clearDropInlineSize(content)
    dropLayers.get(content)?.setVisible(false)
    // 进槽前内容是「收起的下拉」，hidden 还挂着 true；.sh-dropdown[hidden]{display:none}
    // 会把整块面板藏没，侧区只剩一条空框——必须在这里显式放开。
    content.hidden = false
    docks.zones[side].mount(wrapOf(content, titleKey, onRelease), slot)
    applyI18n(content)
    syncCanvasAfterSide()
    // 整条被挤成两块时，搬家的那块要按它现在的真实格子记回去
    syncSideSlots()
  }

  function sideUnmount(content: HTMLElement): void {
    if (!content.classList.contains('sh-dropdown--side')) return
    content.classList.remove('sh-dropdown--side')
    // 包装层是侧区专属的：先把内容捞出来再拆盒子，别让它跟着回顶栏/悬浮窗
    const box = sideWrap.get(content)
    if (box) {
      for (const z of [docks.zones.left, docks.zones.right]) z.unmount(box)
      sideWrap.delete(content)
    } else {
      for (const z of [docks.zones.left, docks.zones.right]) z.unmount(content)
    }
    content.remove()
    syncCanvasAfterSide()
  }
  for (const d of dockItems) {
    addDropFloatEntry(d.id, d.drop, d.btn)
    dock.add({
      id: d.id,
      titleKey: d.titleKey,
      iconHTML: d.iconHTML,
      btn: d.btn,
      // 这三块下拉本体是纵向排版，就是给侧编辑区准备的：拖到左/右边缘要能吸附。
      // 播放条/场景窗不在这份名单里（那两条按用户口径先不做吸附）。
      forms: ['drop', 'float', 'side'],
      showFloat: (pos, collapsed) => {
        let win = dockFloats.get(d.id)
        if (!win) {
          win = createFloatingWindow({
            storageKey: `lumiscore.float.${d.id}`,
            host: d.drop,
            ariaLabel: dockTitleLabel(d.titleKey),
            // 缩成悬浮小图标时沿用顶栏那颗图标，两套形态看着是同一个东西
            reopenHTML: d.iconHTML,
            reopenLabel: () => dockTitleLabel(d.titleKey),
            resizable: { min: { w: 240, h: 140 }, max: { w: 900, h: 720 } },
            autoHide: { isPlaying: isPlayingNow },
            onDragMove: (x, y) => {
              if (isRichLayout()) docks.hover(x, y)
            },
            onDragEnd: (r) => dock.dragEnded(d.id, r),
          })
          // 标题行和场景窗同一套：六点把手 / 名称 / 图钉 / ×。
          // 这三件是 createFloatingWindow 交回调用方摆放的，之前没摆 = 拖下来的窗
          // 只能拖窗体、既关不掉也钉不住。
          const handle = win
          const bar = el('div', 'sh-float__bar')
          const icon = el('span', 'sh-float__icon')
          icon.innerHTML = d.iconHTML
          const name = el('strong', 'sh-float__name')
          name.textContent = dockTitleLabel(d.titleKey)
          bar.append(handle.grip, icon, name, handle.pinBtn, handle.closeBtn)
          handle.root.prepend(bar)
          onLocaleChange(() => {
            name.textContent = dockTitleLabel(d.titleKey)
            handle.root.setAttribute('aria-label', dockTitleLabel(d.titleKey))
            handle.reopen.setAttribute('aria-label', dockTitleLabel(d.titleKey))
          })
          dockFloats.set(d.id, win)
        }
        if (d.drop.parentElement !== win.root) win.root.append(d.drop)
        clearDropInlineSize(d.drop)
        dropLayers.get(d.drop)?.setVisible(false)
        d.drop.hidden = false
        d.drop.classList.add('sh-dropdown--float')
        win.root.hidden = false
        if (pos) win.setPos(pos)
        win.setCollapsed(collapsed)
      },
      hideFloat: () => {
        const win = dockFloats.get(d.id)
        if (win) {
          win.setCollapsed(true)
          win.root.hidden = true
          win.reopen.hidden = true
        }
        d.drop.classList.remove('sh-dropdown--float')
        d.drop.hidden = true
        if (d.drop.parentElement !== d.home) d.home.append(d.drop)
      },
      closeDrop: () => shutDrop(d.drop, d.btn),
      sideSlot: { side: 'right', slot: 'full' },
      mountSide: (side, slot) => {
        shutDrop(d.drop, d.btn)
        const win = dockFloats.get(d.id)
        if (win) {
          win.setCollapsed(true)
          win.root.hidden = true
          win.reopen.hidden = true
        }
        sideMount(d.drop, side, slot, d.titleKey, () => dock.setForm(d.id, 'drop'))
      },
      unmountSide: () => {
        sideUnmount(d.drop)
        if (d.drop.parentElement !== d.home) d.home.append(d.drop)
        d.drop.hidden = true
      },
    })
    sideContents.set(d.id, d.drop)
    dock.bindButton(d.id)
    // 工具/音轨/比例：只有下拉顶部的隐形热区能拖出面板；其余区域用于滚动与操作。设置与步骤不参与（保持顶栏下拉）。
    attachBlankDrag(d.drop, {
      // 只有下拉最顶部的隐形热区可以拖出面板；列表空白、滑块和滚动条
      // 一律保留给点击/滚轮/触摸滚动，避免拖滚动条反而把面板变成悬浮窗。
      dragOnly: true,
      enabled: () => dock.formOf(d.id) === 'drop',
      onMove: (x, y) => {
        if (isRichLayout()) docks.hover(x, y)
        d.drop.style.position = 'fixed'
        d.drop.style.left = `${Math.round(x)}px`
        d.drop.style.top = `${Math.round(y)}px`
        d.drop.style.right = 'auto'
        dropLayers.get(d.drop)?.sync()
      },
      onEnd: () => {
        const r = d.drop.getBoundingClientRect()
        const form = dock.dropDragEnded(d.id, r.left + 10, r.top + 10)
        if (form === 'drop') {
          const a = dropAnchors.get(d.drop)
          if (a) placeDrop(a, d.drop)
        }
      },
    })
  }
  /** 页面悬浮窗 ↔ 顶栏控件：内容还是页面那一份 DOM，只是父节点在
   *  「悬浮窗 root」与「外壳造的下拉」之间来回搬；两者互斥，同一时刻只存在一处。 */
  function dockFloat(spec: ShellDockFloatSpec): void {
    const menu = el('div', 'sh-menu')
    menu.dataset.dock = spec.id
    if (spec.leftmost) menu.style.order = '-1'
    const drop = el('div', 'sh-dropdown sh-dropdown--wide')
    drop.hidden = true
    const caret = spec.mini
      ? (spec.mini.querySelector<HTMLElement>('[data-dock-caret]') ?? spec.mini)
      : iconBtn(spec.iconHTML, spec.titleKey)
    menu.append(spec.mini ?? caret, drop)
    // 尺寸按 id 存：不登记就会和内置下拉一起落到 lumiscore.dropsize.drop，互相覆盖拉出来的大小
    dropIds.set(drop, spec.id)
    group.insertBefore(menu, setMenu)
    bindMenu(caret, drop)
    managedDrops.push(drop)
    dock.add({
      id: spec.id,
      titleKey: spec.titleKey,
      iconHTML: spec.iconHTML,
      btn: menu,
      // 六点把手才是拖出点：按在播放键或秒数上拖出去会误伤那两个操作
      dragFrom: spec.mini?.querySelector<HTMLElement>('[data-dock-grip]') ?? caret,
      defaultForm: 'float',
      showFloat: (pos, collapsed) => {
        if (spec.host.parentElement !== spec.win.root) spec.win.root.append(spec.host)
        spec.win.root.hidden = false
        if (pos) spec.win.setPos(pos)
        spec.win.setCollapsed(collapsed)
      },
      hideFloat: () => {
        spec.win.setCollapsed(true)
        spec.win.root.hidden = true
        spec.win.reopen.hidden = true
        drop.append(spec.host)
      },
      closeDrop: () => shutDrop(drop, caret),
      sideSlot: { side: 'right', slot: 'full' },
      mountSide: (side, slot) => {
        shutDrop(drop, caret)
        spec.win.setCollapsed(true)
        spec.win.root.hidden = true
        spec.win.reopen.hidden = true
        sideMount(drop, side, slot, spec.titleKey, () => dock.setForm(spec.id, 'drop'))
      },
      unmountSide: () => {
        sideUnmount(drop)
        if (spec.host.parentElement !== drop) drop.append(spec.host)
      },
    })
    dock.bindButton(spec.id)
  }

  // 顶栏按钮收掉后，项目名限制区要按剩下的控件重算；
  // 转进/转出普通横屏时按各自存下来的形态重新装配一次。
  dock.onChange(() => {
    titleZone()
    requestAnimationFrame(titleZone)
  })
  onRichChange(() => {
    dock.reapplyAll()
    titleZone()
  })

  // 命令面板（Ctrl/Cmd+K）+ 全局快捷键。步骤切换已有顶栏步骤条 / 页码菜单，
  // 不再占用 Alt+[ / Alt+] / Alt+1..5 这类没人用的键位；播放等高频键位在
  // 播放条（playerbar）与各页注册。页面自己的画布 / 列表键（方向键、Delete 等）
  // 由各页 listener 先处理并 preventDefault；这里只注册不与它们冲突的修饰键组合。
  const palette = mountCommandPalette()
  registerCommands('shell', [
    {
      id: 'palette.open',
      title: () => t('cmd.openPalette'),
      keys: 'mod+k',
      group: 'global',
      priority: 100,
      run: () => palette.toggle(true),
    },
    { id: 'app.help', title: () => t('cmd.openHelp'), group: 'global', run: openHelp },
    { id: 'app.about', title: () => t('cmd.openAbout'), group: 'global', run: openAbout },
    { id: 'app.resources', title: () => t('cmd.openResources'), group: 'global', run: () => openCache() },
    { id: 'app.settings', title: () => t('cmd.openSettings'), group: 'global', run: () => setBtn.click() },
  ])

  document.addEventListener('keydown', (e) => {
    const tgt = e.target as HTMLElement | null
    const typing =
      tgt?.tagName === 'INPUT' ||
      tgt?.tagName === 'TEXTAREA' ||
      tgt?.tagName === 'SELECT' ||
      !!tgt?.isContentEditable
    if (e.key === 'Escape') {
      // 正在弹窗里的输入框打字时（缓存面板的搜索框），Esc 先退出输入框而不是把整个
      // 弹窗关掉：想中止搜索却把面板关了，得重新点开再找，是最容易被误会成「按键坏了」的那种手感
      if (typing && tgt?.closest('.sh-modal')) {
        tgt.blur()
        return
      }
      closeDropdowns()
      palette.wrap.hidden = true
      about.wrap.hidden = true
      help.wrap.hidden = true
      cache.wrap.hidden = true
      return
    }
    // ? 打开帮助（输入框/可编辑区内不触发）
    if (e.key === '?' && !typing && about.wrap.hidden && help.wrap.hidden && cache.wrap.hidden && palette.wrap.hidden) openHelp()
  })

  // 系统主题变化（mode = system 时跟随）
  media?.addEventListener('change', () => {
    if (getThemeMode() !== 'system') return
    paintTheme()
    // 设置面板可能正开着：黑底白谱开关只在深色下出现，色板也按深浅取色，得跟着重建
    renderSettings()
  })

  renderSteps()
  renderStepsDrop()
  renderTools()
  renderSettings()
  applyI18n(topbar)
  titleZone()
  paintCollapse()
  // 各页 head 里那段内联看门狗的收工信号：撤掉首屏令牌副本的 data-boot 标记
  // （真 CSS 这时已经生效），并收起可能已经亮出来的「加载未完成」横幅。
  ;(window as unknown as { __lumiBooted?: () => void }).__lumiBooted?.()
  // 播放条通常是页面在 mountShell 之后才建的。等它一出现就量抽屉锚点，并盯着它的
  // 尺寸：手动折行（双击把手）、折行宽度自检、超宽折叠都会改控件条的高度，
  // 只靠 rAF 补一次的话 --sh-dock-bottom 会停在旧值，抽屉就压在变高了的条上。
  const watchDockBar = (): void => {
    const el = document.querySelector<HTMLElement>('.sh-float:has(> .sh-pb)')
    if (!el) return
    new ResizeObserver(() => dockVars()).observe(el)
    dockVars()
  }
  dockVars()
  watchDockBar()
  if (!document.querySelector('.sh-float:has(> .sh-pb)')) {
    const mo = new MutationObserver(() => {
      if (!document.querySelector('.sh-float:has(> .sh-pb)')) return
      mo.disconnect()
      watchDockBar()
    })
    mo.observe(document.body, { childList: true, subtree: true })
  }
  // 字体/折行稳定后再校一次（旧行为，保留兜底）
  requestAnimationFrame(dockVars)

  // 语言切换后：重建动态区块 + 重新翻译静态标记
  onLocaleChange(() => {
    renderSteps()
    renderStepsDrop()
    renderTools()
    renderSettings()
    renderPlaybackPrefs()
    if (tracksDrop) applyI18n(tracksDrop)
    refreshDropFloatEntries()
    for (const d of dockItems) {
      if (dock.formOf(d.id) === 'side') {
        const name = d.drop.closest('.sh-sidedock__panel')?.querySelector<HTMLElement>('.sh-sidedock__title')
        if (name) name.textContent = dockTitleLabel(d.titleKey)
      }
    }
    applyI18n(topbar)
    // 挂到 body 上的打开中下拉不在 topbar 子树里，单独补翻
    for (const d of managedDrops) if (!d.hidden) applyI18n(d)
    pageCount.textContent = t('topbar.pagecount', { n: opts.step, total: 5 })
    if (tracksBtn) {
      tracksBtn.setAttribute('aria-label', playCtlLabel())
      const label = tracksBtn.querySelector<HTMLElement>('.sh-menu__label')
      if (label) label.textContent = playCtlLabel()
    }
    paintCollapse()
    renderModals()
    if (!atlasModal.wrap.hidden) renderAtlas()
    if (!cache.wrap.hidden) renderCachePanel()
    const docTitleKey = DOC_TITLE_KEYS[opts.step]
    if (docTitleKey) document.title = t(docTitleKey)
  })

  return {
    topbar,
    dockFloat,
    setTitle: (text: string) => {
      if (titleText.classList.contains('is-editing')) return
      titleText.textContent = text
    },
    setTools: (next: ShellTool[]) => {
      tools = next
      renderTools()
    },
    openAbout,
    openHelp,
    openCache,
  }
}
