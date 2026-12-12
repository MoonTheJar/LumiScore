// 导入处理弹窗（简化版，设计来自「导入页美化」实验稿的 process-card）：
// 整窗只有三块——状态行（单行主状态 + 明细）、日志区（默认折叠、4 栏分级、
// 记住手动折叠状态）、底栏（左侧「外链音色」快捷开关，右侧 取消/继续/同意）。
//
// 真实阶段实时驱动：管线每个阶段 setStage、每条日志 push 即时刷新，
// 不再有任何"最后一次性端出来"的批次渲染。
//
// 结束模式：
//   running     执行中（spinner + 当前阶段，只有取消）
//   unsupported 文件不支持（红 × + 取消）
//   fatal       有无法处理的错误（红 ! + 取消，日志自动展开）
//   confirm     自动矫正 / 反复展开（黄 ⚠ + "我同意自动更改 继续"）
//   perfect     完全正确（绿 ✓，自动进入下一步）
//
// 时值校验闸门（ScoreGate）的待确认项走 requestConsent：日志区强制展开、
// 状态行显示该项，底栏出现 取消 / 我同意更改；一次只弹一条，
// 用户答复一次、管线写入一条日志，再弹下一条。关闭弹窗一律视为拒绝。

import './import-modal.css'
import { applyI18n, onLocaleChange, t } from '../shell/i18n'
import { bringToFront } from '../shell/layer'
import { createUiSurface, hideUiSurface, showUiSurface } from '../shell/ui-mode'
import { getAutoSoundfont, setAutoSoundfont } from './audio-prefs'

export type StageState = 'wait' | 'run' | 'done' | 'error'
export type FinishMode = 'running' | 'unsupported' | 'fatal' | 'confirm' | 'perfect'
export type ProcessTone = 'running' | 'success' | 'error' | 'warning' | 'neutral'

export interface ImportLogs {
  fatal: string[]
  auto: string[]
  repeat: string[]
  ok: string[]
}

/** 时值校验闸门的单条待确认项（一次只展示一条） */
export interface ConsentItem {
  title: string
  detail?: string
}

export interface ImportModalHandle {
  setStage(i: number, state: StageState, note?: string): void
  setLogs(logs: ImportLogs): void
  /** 逐条确认：resolve(true)=同意，resolve(false)=取消/关闭。settle 恰好一次。 */
  requestConsent(item: ConsentItem): Promise<boolean>
  isClosed(): boolean
  finish(mode: FinishMode, opts?: {
    hint?: string
    hintName?: string
    onContinue?: () => void
    autoMs?: number
    /** 终态时显示「打开引擎设置」；点击后关闭本弹窗并回调 */
    onOpenEngine?: () => void
  }): void
  close(): void
}

interface SectionDef {
  level: keyof ImportLogs
  titleKey: string
  open: (n: number) => boolean
}

export function openImportProcess(
  stages: string[],
  onCancel: () => void,
): ImportModalHandle {
  const root = createUiSurface()
  root.classList.add('imp-modal')
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-modal', 'true')
  root.setAttribute('aria-labelledby', 'import-process-title')
  root.innerHTML = `
    <div class="process-card" data-tone="running">
      <div class="process-status">
        <span class="process-spinner" aria-hidden="true"></span>
        <span class="process-symbol" aria-hidden="true"></span>
        <div class="process-state-copy">
          <p class="process-state" id="import-process-title"></p>
          <p class="process-detail"></p>
        </div>
      </div>
      <div class="process-log-wrap">
        <button class="process-log-toggle" type="button" aria-expanded="false" hidden>
          <span class="process-log-caret">▸</span><span class="process-log-label"></span>
        </button>
        <div class="process-log" hidden></div>
      </div>
      <div class="process-foot">
        <label class="sound-check" data-i18n-title="imp.pref.sfHint">
          <input type="checkbox" class="process-soundfont" />
          <span data-i18n="imp.soundfontLink"></span>
        </label>
        <div class="process-hint"></div>
        <div class="process-actions">
          <button class="sh-btn process-cancel" type="button" data-i18n="confirm.cancel"></button>
          <button class="sh-btn process-engine-settings" type="button" data-i18n="engine.open" hidden></button>
          <button class="sh-btn sh-btn--primary process-continue" type="button" data-i18n="imp.continue" hidden></button>
          <button class="sh-btn sh-btn--primary process-agree" type="button" data-i18n="imp.consent.agree" hidden></button>
        </div>
      </div>
    </div>`
  document.body.appendChild(root)
  showUiSurface(root)
  applyI18n(root)
  bringToFront(root)

  const card = root.querySelector<HTMLElement>('.process-card')!
  const stateEl = root.querySelector<HTMLElement>('.process-state')!
  const detailEl = root.querySelector<HTMLElement>('.process-detail')!
  const spinnerEl = root.querySelector<HTMLElement>('.process-spinner')!
  const symbolEl = root.querySelector<HTMLElement>('.process-symbol')!
  const logToggle = root.querySelector<HTMLButtonElement>('.process-log-toggle')!
  const logEl = root.querySelector<HTMLElement>('.process-log')!
  const hintEl = root.querySelector<HTMLElement>('.process-hint')!
  const cancelBtn = root.querySelector<HTMLButtonElement>('.process-cancel')!
  const continueBtn = root.querySelector<HTMLButtonElement>('.process-continue')!
  const engineSettingsBtn = root.querySelector<HTMLButtonElement>('.process-engine-settings')!
  const agreeBtn = root.querySelector<HTMLButtonElement>('.process-agree')!
  const soundCheck = root.querySelector<HTMLInputElement>('.process-soundfont')!

  // 外链音色快捷开关：与「下载资源 → 音色」的完整设置是同一个偏好
  // （lumiscore.autoSoundfont）。关掉 = 播放不发起任何在线音色请求，
  // 直接走本地采样/合成器兜底；镜像/轮询等完整设置只留在资源管理里。
  soundCheck.checked = getAutoSoundfont()
  soundCheck.addEventListener('change', () => {
    setAutoSoundfont(soundCheck.checked)
  })

  let closed = false
  let currentLogs: ImportLogs = { fatal: [], auto: [], repeat: [], ok: [] }
  let stageIdx = 0
  let stageCount = Math.max(1, stages.length)

  const setTone = (tone: ProcessTone): void => {
    card.dataset.tone = tone
  }

  function renderLog(): void {
    const total =
      currentLogs.fatal.length + currentLogs.auto.length +
      currentLogs.repeat.length + currentLogs.ok.length
    logToggle.hidden = total === 0
    const badCount = currentLogs.fatal.length + currentLogs.auto.length + currentLogs.repeat.length
    logToggle.querySelector('.process-log-label')!.textContent =
      badCount ? t('imp.logAttention', { n: badCount }) : t('imp.log')
    logEl.textContent = ''
    for (const sec of SECTIONS) {
      const items = currentLogs[sec.level]
      if (!items.length) continue
      const wrap = document.createElement('div')
      wrap.className = 'imp-log__section'
      wrap.dataset.level = sec.level
      const head = document.createElement('button')
      head.type = 'button'
      head.className = 'imp-log__head'
      const isOpen = userToggled.has(sec.level)
        ? logEl.dataset[`open_${sec.level}`] === '1'
        : sec.open(items.length)
      head.setAttribute('aria-expanded', String(isOpen))
      head.innerHTML =
        `<span class="imp-log__caret">▸</span><span class="imp-log__title"></span><span class="imp-log__count"></span>`
      head.querySelector('.imp-log__title')!.textContent = t(sec.titleKey)
      head.querySelector('.imp-log__count')!.textContent = t('imp.logCount', { n: items.length })
      const ul = document.createElement('ul')
      ul.className = 'imp-log__items'
      ul.hidden = !isOpen
      for (const msg of items) {
        const li = document.createElement('li')
        li.textContent = msg
        ul.appendChild(li)
      }
      head.addEventListener('click', () => {
        const next = ul.hidden
        ul.hidden = !next
        head.setAttribute('aria-expanded', String(next))
        userToggled.add(sec.level)
        logEl.dataset[`open_${sec.level}`] = next ? '1' : '0'
      })
      wrap.append(head, ul)
      logEl.appendChild(wrap)
    }
    // 任一"需关注"栏有内容 → 默认展开整个日志栏
    const autoOpenLog =
      currentLogs.fatal.length > 0 || currentLogs.auto.length > 0 || currentLogs.repeat.length > 0
    if (!pendingConsent) {
      logEl.hidden = !autoOpenLog
      logToggle.setAttribute('aria-expanded', String(autoOpenLog))
    }
  }

  const SECTIONS: SectionDef[] = [
    { level: 'fatal', titleKey: 'imp.sec.fatal', open: () => true },
    { level: 'auto', titleKey: 'imp.sec.auto', open: (n) => n > 0 },
    { level: 'repeat', titleKey: 'imp.sec.repeat', open: (n) => n > 0 },
    { level: 'ok', titleKey: 'imp.sec.ok', open: () => false },
  ]
  // 各栏手动折叠状态优先（用户手动关过的栏，刷新日志时不再强制弹开）
  const userToggled = new Set<string>()

  logToggle.addEventListener('click', () => {
    const next = logEl.hidden
    logEl.hidden = !next
    logToggle.setAttribute('aria-expanded', String(next))
  })

  // 底部提示语随语言切换重绘（动态文本不走 data-i18n，故单独保存重绘闭包）
  let repaintHint: () => void = () => { hintEl.textContent = '' }

  // ── 逐条确认（时值校验闸门）：一次一条，答复一次写一条日志 ──
  let pendingConsent: ((ok: boolean) => void) | null = null
  function settleConsent(ok: boolean): void {
    const resolve = pendingConsent
    if (!resolve) return
    pendingConsent = null
    agreeBtn.hidden = true
    resolve(ok)
  }

  cancelBtn.addEventListener('click', () => {
    if (pendingConsent) {
      // 确认态里的"取消" = 拒绝当前项，窗口留给管线显示中止结果
      settleConsent(false)
      return
    }
    onCancel()
    close()
  })
  agreeBtn.addEventListener('click', () => {
    settleConsent(true)
  })
  const offLocale = onLocaleChange(() => {
    applyI18n(root)
    renderLog()
    repaintHint()
  })
  function close(): void {
    if (closed) return
    closed = true
    settleConsent(false)
    offLocale()
    hideUiSurface(root)
    root.remove()
  }
  root.addEventListener('cancel', (e) => {
    e.preventDefault()
    close()
  })

  const handle: ImportModalHandle = {
    setStage(i, state, note) {
      if (closed || pendingConsent) return
      stageIdx = i
      stageCount = Math.max(stageCount, i + 1)
      if (state === 'run') {
        setTone('running')
        stateEl.textContent = stages[i] ?? ''
        detailEl.textContent =
          `${t('imp.stepProgress', { i: i + 1, n: stageCount })}${note ? ` · ${note}` : ''}`
        return
      }
      if (state === 'done') {
        setTone('success')
        stateEl.textContent = note || stages[i] || ''
        detailEl.textContent = ''
        return
      }
      if (state === 'error') {
        setTone('error')
        stateEl.textContent = stages[i] ?? ''
        detailEl.textContent = note ?? ''
      }
      // 'wait' 不显示（单行状态只呈现当前阶段）
    },
    setLogs(logs) {
      if (closed) return
      currentLogs = logs
      renderLog()
    },
    requestConsent(item) {
      if (closed) return Promise.resolve(false)
      if (pendingConsent) pendingConsent(false) // 异常叠加：先拒绝上一条，保证 settle-once
      return new Promise<boolean>((resolve) => {
        pendingConsent = resolve
        setTone('warning')
        stateEl.textContent = item.title
        detailEl.textContent = item.detail ?? ''
        continueBtn.hidden = true
        agreeBtn.hidden = false
        // 日志区强制展开，让用户看着明细做决定
        logEl.hidden = false
        logToggle.setAttribute('aria-expanded', 'true')
        agreeBtn.focus()
      })
    },
    isClosed() {
      return closed
    },
    finish(mode, opts) {
      if (closed) return
      settleConsent(false) // 终态到来时不应还有挂起的确认
      agreeBtn.hidden = true
      engineSettingsBtn.hidden = true
      engineSettingsBtn.onclick = null
      const { hint, hintName, onContinue, autoMs = 900, onOpenEngine } = opts ?? {}
      if (onOpenEngine) {
        engineSettingsBtn.hidden = false
        engineSettingsBtn.onclick = () => {
          close()
          onOpenEngine()
        }
      }
      const tones: Record<FinishMode, ProcessTone> = {
        running: 'running',
        unsupported: 'error',
        fatal: 'error',
        confirm: 'warning',
        perfect: 'success',
      }
      setTone(tones[mode])
      if (mode === 'running') {
        repaintHint = () => { hintEl.textContent = hint ?? t('imp.hint.running') }
      } else {
        const mainText =
          mode === 'unsupported'
            ? (hint ?? (hintName !== undefined
              ? t('imp.err.unsupported', { name: hintName })
              : t('imp.hint.unsupported')))
            : mode === 'fatal'
              ? (hint ?? t('imp.hint.fatal'))
              : mode === 'confirm'
                ? ((hint ? `${hint} ` : '') + t('imp.hint.confirm'))
                : (hint ?? t('imp.hint.perfect'))
        repaintHint = () => { hintEl.textContent = mainText }
        stateEl.textContent = mainText
        detailEl.textContent = ''
        if (mode === 'confirm') {
          continueBtn.hidden = false
          continueBtn.onclick = () => {
            onContinue?.()
            close()
          }
        } else if (mode === 'perfect') {
          cancelBtn.hidden = true
          window.setTimeout(() => {
            if (root.isConnected) {
              onContinue?.()
              close()
            }
          }, autoMs)
        }
      }
      repaintHint()
    },
    close,
  }

  handle.setStage(0, 'run')
  handle.finish('running')
  return handle
}
