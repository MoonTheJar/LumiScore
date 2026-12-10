import './device-center.css'
import { getLocale } from './i18n'
import { getLandscapeChrome, setLandscapeChrome, type LandscapeChrome } from './layout-mode'
import { getControlUiPreference, getUiPreference, setControlUiMode, setUiPreference, type UiControlType, type UiPreference } from './ui-mode'
import {
  detectDevice,
  getDevicePolicy,
  initDevicePolicy,
  resetDeviceDetection,
  setDeviceTier,
  setPerfMode,
  setRendererMode,
  setCustomFpsLimit,
  setCustomDprLimit,
  tierLabel,
  type DevicePolicy,
  type DeviceTier,
  type PerfMode,
  type RendererMode,
} from '../shared/device-capabilities'

let active: HTMLDialogElement | null = null

function tr(zh: string, en: string): string {
  return getLocale() === 'en' ? en : zh
}

function row(label: string, control: HTMLElement, hint?: string): HTMLDivElement {
  const wrap = document.createElement('div')
  wrap.className = 'dc-row'
  const text = document.createElement('div')
  text.className = 'dc-row__text'
  const name = document.createElement('label')
  name.textContent = label
  text.append(name)
  if (hint) {
    const note = document.createElement('small')
    note.textContent = hint
    text.append(note)
  }
  wrap.append(text, control)
  return wrap
}

function select(options: Array<[string, string]>, value: string, onChange: (value: string) => void): HTMLSelectElement {
  const el = document.createElement('select')
  for (const [v, label] of options) {
    const option = document.createElement('option')
    option.value = v
    option.textContent = label
    el.append(option)
  }
  el.value = value
  el.addEventListener('change', () => onChange(el.value))
  return el
}

function numberInput(value: number, min: number, max: number, step: number, onChange: (value: number) => void): HTMLInputElement {
  const el = document.createElement('input')
  el.type = 'number'
  el.min = String(min)
  el.max = String(max)
  el.step = String(step)
  el.value = String(value)
  el.addEventListener('change', () => {
    const next = Number(el.value)
    if (!Number.isFinite(next)) return
    el.value = String(Math.max(min, Math.min(max, next)))
    onChange(Number(el.value))
  })
  return el
}

function checkBox(checked: boolean, onChange: (checked: boolean) => void): HTMLInputElement {
  const el = document.createElement('input')
  el.type = 'checkbox'
  el.checked = checked
  el.addEventListener('change', () => onChange(el.checked))
  return el
}

function rangeInput(value: number, min: number, max: number, step: number, onChange: (value: number) => void): HTMLInputElement {
  const el = document.createElement('input')
  el.type = 'range'
  el.min = String(min)
  el.max = String(max)
  el.step = String(step)
  el.value = String(value)
  el.addEventListener('input', () => onChange(Number(el.value)))
  return el
}

function readCustom(key: string): number {
  try {
    const value = Number(localStorage.getItem(key))
    return Number.isFinite(value) && value > 0 ? value : 0
  } catch {
    return 0
  }
}

function readSurfNumber(key: string, fallback: number): number {
  try {
    const surf = JSON.parse(localStorage.getItem('lumiscore.surf3d') ?? '{}') as Record<string, unknown>
    const value = Number(surf[key])
    return Number.isFinite(value) ? value : fallback
  } catch {
    return fallback
  }
}

function patchSurf(patch: Record<string, unknown>): void {
  try {
    const surf = JSON.parse(localStorage.getItem('lumiscore.surf3d') ?? '{}') as Record<string, unknown>
    localStorage.setItem('lumiscore.surf3d', JSON.stringify({ ...surf, ...patch }))
  } catch {
    // 页面主循环仍会应用本次 patch。
  }
  window.dispatchEvent(new CustomEvent('lumi:scene-perf', { detail: patch }))
}

function section(title: string): HTMLElement {
  const el = document.createElement('section')
  el.className = 'dc-section'
  const h2 = document.createElement('h2')
  h2.textContent = title
  el.append(h2)
  return el
}

function policyLines(policy: DevicePolicy): string[] {
  return [
    `${tr('实时帧率上限', 'Live FPS cap')}: ${policy.maxFps}`,
    `${tr('像素比上限', 'Pixel ratio cap')}: ${policy.maxDpr}`,
    `${tr('Bloom', 'Bloom')}: ${policy.bloom ? tr('开', 'On') : tr('关', 'Off')}`,
    `${tr('水面', 'Water')}: ${policy.water ? tr('开', 'On') : tr('关', 'Off')}`,
    `${tr('光线追踪', 'Ray tracing')}: ${policy.raytrace ? tr('开', 'On') : tr('关', 'Off')}`,
    `${tr('导出上限', 'Export cap')}: ${policy.exportMaxHeight}p / ${policy.exportMaxFps}fps`,
  ]
}

export function openDeviceCenter(): void {
  if (active?.open) {
    active.focus()
    return
  }
  initDevicePolicy()
  const dialog = document.createElement('dialog')
  dialog.className = 'device-center'
  dialog.id = 'device-center'
  dialog.setAttribute('aria-labelledby', 'device-center-title')
  active = dialog

  const head = document.createElement('div')
  head.className = 'dc-head'
  const title = document.createElement('h1')
  title.id = 'device-center-title'
  title.textContent = tr('性能与设备', 'Performance & device')
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'dc-close'
  close.textContent = '×'
  close.setAttribute('aria-label', tr('关闭', 'Close'))
  close.addEventListener('click', () => dialog.close())
  head.append(title, close)

  const body = document.createElement('div')
  body.className = 'dc-body'

  const infoSection = section(tr('设备检测', 'Device detection'))
  const info = document.createElement('dl')
  info.className = 'dc-info'
  infoSection.append(info)
  const rescan = document.createElement('button')
  rescan.type = 'button'
  rescan.className = 'dc-native-btn'
  rescan.textContent = tr('重新检测', 'Detect again')
  rescan.addEventListener('click', () => {
    resetDeviceDetection()
    setDeviceTier(null)
    sync()
  })
  infoSection.append(rescan)

  const profileSection = section(tr('性能策略', 'Performance policy'))
  const tierPick = select(
    [['auto', tr('自动识别', 'Automatic')], ...([1, 2, 3, 4, 5] as DeviceTier[]).map((tier) => [String(tier), `T${tier} · ${tierLabel(tier, getLocale())}`] as [string, string])],
    'auto',
    (value) => {
      setDeviceTier(value === 'auto' ? null : Number(value) as DeviceTier)
      sync()
    },
  )
  const modePick = select(
    [['performance', tr('性能', 'Performance')], ['balanced', tr('均衡（默认）', 'Balanced (default)')], ['extreme', tr('极致', 'Extreme')]],
    'balanced',
    (value) => { setPerfMode(value as PerfMode); sync() },
  )
  const rendererPick = select(
    [['auto', tr('自动（推荐）', 'Automatic (recommended)')], ['gpu', 'GPU'], ['cpu', 'CPU']],
    'auto',
    (value) => {
      const next = value as RendererMode
      if (next !== 'auto' && !window.confirm(tr('将销毁并重建 WebGL 上下文，当前未保存的 scene 调整可能丢失。继续？', 'This destroys and recreates the WebGL context. Unsaved scene changes may be lost. Continue?'))) {
        rendererPick.value = getDevicePolicy().renderer
        return
      }
      setRendererMode(next)
      if (next !== 'auto') location.reload()
      else sync()
    },
  )
  const customFpsPick = numberInput(0, 0, 240, 1, (value) => {
    setCustomFpsLimit(value > 0 ? value : null)
    patchSurf({ fpsLimit: value > 0 ? value : 0 })
    sync()
  })
  const customDprPick = numberInput(0, 0, 3, 0.25, (value) => {
    setCustomDprLimit(value > 0 ? value : null)
    sync()
  })
  profileSection.append(
    row(tr('能力档位', 'Capability tier'), tierPick, tr('手动覆盖会显示提示；低档限制功能，高档可能增加耗电与发热。', 'Manual overrides show a warning. Lower tiers limit features; higher tiers may use more power and heat.')),
    row(tr('性能模式', 'Performance mode'), modePick),
    row(tr('渲染后端', 'Renderer backend'), rendererPick, tr('CPU/GPU 非自动选项需要确认并刷新页面。', 'Non-automatic CPU/GPU choices require confirmation and a page reload.')),
    row(tr('自定义帧率上限', 'Custom FPS cap'), customFpsPick, tr('0 = 跟随设备策略；自定义值只会继续降低上限。', '0 = follow device policy; a custom value can only lower the cap.')),
    row(tr('自定义像素比上限', 'Custom pixel-ratio cap'), customDprPick, tr('0 = 跟随设备策略；范围 0.5–3。', '0 = follow device policy; range 0.5–3.')),
  )
  const manualWarning = document.createElement('p')
  manualWarning.className = 'dc-warning'
  manualWarning.hidden = true
  profileSection.append(manualWarning)
  const limits = document.createElement('ul')
  limits.className = 'dc-limits'
  profileSection.append(limits)

  const sceneSection = section(tr('场景性能', 'Scene performance'))
  const showFpsPick = checkBox(true, (checked) => patchSurf({ showFps: checked }))
  const rtPick = checkBox(false, (checked) => patchSurf({ rt: checked }))
  const viewRadiusPick = rangeInput(14, 2, 40, 0.5, (value) => patchSurf({ viewRadius: value }))
  const viewFeatherPick = rangeInput(1, 0, 3, 0.05, (value) => patchSurf({ viewFeather: value }))
  sceneSection.append(
    row(tr('显示实时帧率', 'Show live FPS'), showFpsPick),
    row(tr('光线追踪', 'Ray tracing'), rtPick, tr('低于 T4 或性能模式下由设备策略强制关闭。', 'Forced off below T4 or in performance mode.')),
    row(tr('渲染半径', 'View radius'), viewRadiusPick),
    row(tr('边缘过渡', 'Edge feather'), viewFeatherPick),
  )
  const resetCustom = document.createElement('button')
  resetCustom.type = 'button'
  resetCustom.className = 'dc-native-btn'
  resetCustom.textContent = tr('清除自定义上限', 'Clear custom caps')
  resetCustom.addEventListener('click', () => {
    setCustomFpsLimit(null)
    setCustomDprLimit(null)
    patchSurf({ fpsLimit: 0 })
    sync()
  })
  sceneSection.append(resetCustom)

  const uiSection = section(tr('UI 控件回退', 'UI control fallback'))
  const uiPick = select(
    [['auto', tr('自动', 'Automatic')], ['native', tr('原生', 'Native')], ['rich', tr('自绘', 'Custom')]],
    'auto',
    (value) => { setUiPreference(value as UiPreference); sync() },
  )
  uiSection.append(row(tr('全局模式', 'Global mode'), uiPick, tr('自动按设备能力选择；手动切换在刷新页面后完整生效。', 'Automatic follows device capability. Manual changes fully apply after reload.')))
  const controlPicks: Partial<Record<UiControlType, HTMLSelectElement>> = {}
  for (const type of ['select', 'slider', 'color', 'dialog'] as UiControlType[]) {
    const names = {
      select: tr('选择控件', 'Select controls'),
      slider: tr('滑轨', 'Sliders'),
      color: tr('取色器', 'Color pickers'),
      dialog: tr('弹窗', 'Dialogs'),
    }
    const pick = select(
      [['auto', tr('跟随全局', 'Follow global')], ['native', tr('原生', 'Native')], ['rich', tr('自绘', 'Custom')]],
      'auto',
      (value) => { setControlUiMode(type, value as UiPreference); sync() },
    )
    uiSection.append(row(names[type], pick))
    controlPicks[type] = pick
  }

  const layoutSection = section(tr('横屏布局', 'Landscape layout'))
  const layoutPick = select(
    [['auto', tr('自动', 'Automatic')], ['topbar', tr('顶栏', 'Top bar')], ['rail', tr('侧栏', 'Side rail')]],
    'auto',
    (value) => { setLandscapeChrome(value as LandscapeChrome); sync() },
  )
  layoutSection.append(row(tr('顶栏 / 侧栏', 'Top bar / side rail'), layoutPick, tr('竖屏保持自动布局；此选项只影响普通横屏与超宽屏。', 'Portrait stays automatic. This affects regular landscape and ultra-wide layouts.')))

  body.append(infoSection, profileSection, sceneSection, uiSection, layoutSection)
  const foot = document.createElement('div')
  foot.className = 'dc-foot'
  const refresh = document.createElement('button')
  refresh.type = 'button'
  refresh.className = 'dc-native-btn dc-native-btn--primary'
  refresh.textContent = tr('刷新并应用', 'Reload & apply')
  refresh.addEventListener('click', () => location.reload())
  const done = document.createElement('button')
  done.type = 'button'
  done.className = 'dc-native-btn'
  done.textContent = tr('完成', 'Done')
  done.addEventListener('click', () => dialog.close())
  foot.append(refresh, done)

  dialog.append(head, body, foot)
  dialog.addEventListener('close', () => {
    if (active === dialog) active = null
    dialog.remove()
  })
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close() })
  document.body.append(dialog)
  dialog.showModal()
  let liveFps = 0

  function sync(): void {
    const policy = getDevicePolicy()
    const device = detectDevice()
    const rows: Array<[string, string]> = [
      [tr('检测档位', 'Detected tier'), `T${device.tier} · ${tierLabel(device.tier, getLocale())}`],
      [tr('生效档位', 'Effective tier'), `T${policy.tier} · ${tierLabel(policy.tier, getLocale())}`],
      [tr('CPU 核心', 'CPU cores'), String(device.cores)],
      [tr('设备内存', 'Device memory'), device.memory ? `${device.memory} GB` : tr('未知', 'Unknown')],
      [tr('WebGL', 'WebGL'), device.webgl ? `WebGL ${device.webgl}` : tr('不可用', 'Unavailable')],
      [tr('渲染器', 'Renderer'), device.renderer],
      [tr('像素比', 'Pixel ratio'), String(device.dpr)],
      [tr('实时帧率', 'Live FPS'), liveFps > 0 ? `${liveFps.toFixed(1)} FPS` : '--'],
    ]
    info.replaceChildren(...rows.flatMap(([key, value]) => {
      const dt = document.createElement('dt')
      dt.textContent = key
      const dd = document.createElement('dd')
      dd.textContent = value
      if (key === tr('实时帧率', 'Live FPS')) dd.dataset.fps = '1'
      return [dt, dd]
    }))
    let manual = false
    try { manual = localStorage.getItem('lumiscore.deviceTier') !== null } catch { /* noop */ }
    tierPick.value = manual ? String(policy.tier) : 'auto'
    modePick.value = policy.mode
    rendererPick.value = policy.renderer
    customFpsPick.value = String(readCustom('lumiscore.customFpsLimit'))
    customDprPick.value = String(readCustom('lumiscore.customDprLimit'))
    showFpsPick.checked = readSurfNumber('showFps', 1) !== 0
    rtPick.checked = readSurfNumber('rt', 0) !== 0
    rtPick.disabled = !policy.raytrace
    viewRadiusPick.value = String(readSurfNumber('viewRadius', 14))
    viewFeatherPick.value = String(readSurfNumber('viewFeather', 1))
    manualWarning.hidden = !manual || policy.tier === policy.detectedTier
    manualWarning.textContent = tr('正在使用手动档位：可能卡顿、耗电或功能受限。可随时恢复自动识别。', 'Manual tier active: you may see lag, higher power use, or limited features. Restore automatic detection at any time.')
    limits.replaceChildren(...policyLines(policy).map((line) => {
      const li = document.createElement('li')
      li.textContent = line
      return li
    }))
    uiPick.value = getUiPreference()
    for (const type of Object.keys(controlPicks) as UiControlType[]) {
      const pick = controlPicks[type]
      if (pick) pick.value = getControlUiPreference(type)
    }
    layoutPick.value = getLandscapeChrome()
  }

  const onFps = ((event: CustomEvent<number>) => {
    liveFps = event.detail
    const dd = info.querySelector<HTMLElement>('dd[data-fps]')
    if (dd) dd.textContent = Number.isFinite(liveFps) && liveFps > 0 ? `${liveFps.toFixed(1)} FPS` : '--'
  }) as EventListener
  window.addEventListener('lumi:fps', onFps)
  dialog.addEventListener('close', () => window.removeEventListener('lumi:fps', onFps), { once: true })

  sync()
}
