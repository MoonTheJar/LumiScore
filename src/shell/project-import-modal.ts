import './project-import-modal.css'
import { getLocale } from './i18n'
import { bringToFront } from './layer'
import { createUiSurface, hideUiSurface, showUiSurface } from './ui-mode'
import type { ProjectInspection } from './project-import'

function tr(zh: string, en: string): string {
  return getLocale() === 'en' ? en : zh
}

function line(text: string, kind: 'ok' | 'warn' | 'error'): HTMLDivElement {
  const el = document.createElement('div')
  el.className = `pim-line pim-line--${kind}`
  const mark = document.createElement('span')
  mark.className = 'pim-line__mark'
  mark.textContent = kind === 'ok' ? '✓' : kind === 'warn' ? '!' : '×'
  const body = document.createElement('span')
  body.textContent = text
  el.append(mark, body)
  return el
}

export function openProjectImportModal(
  inspection: ProjectInspection,
  onConfirm: (options: { usePreferences: boolean; allowUnboundSvg: boolean }) => void,
): { close: () => void } {
  const wrap = createUiSurface('project-import')
  wrap.classList.add('project-import-modal')
  wrap.setAttribute('role', 'dialog')
  wrap.setAttribute('aria-modal', 'true')
  wrap.setAttribute('aria-labelledby', 'project-import-title')

  const card = document.createElement('div')
  card.className = 'sh-modal__card pim-card'
  const head = document.createElement('div')
  head.className = 'sh-modal__head'
  const title = document.createElement('h2')
  title.id = 'project-import-title'
  title.textContent = tr('导入工程', 'Import project')
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'sh-icon-btn'
  closeBtn.textContent = '×'
  closeBtn.setAttribute('aria-label', tr('关闭', 'Close'))
  closeBtn.addEventListener('click', close)
  const spacer = document.createElement('div')
  spacer.className = 'sh-spacer'
  head.append(title, spacer, closeBtn)

  const body = document.createElement('div')
  body.className = 'sh-modal__body pim-body'
  const name = document.createElement('p')
  name.className = 'pim-name'
  name.textContent = inspection.state.name || tr('未命名工程', 'Untitled project')
  body.append(name)

  const summary = document.createElement('div')
  summary.className = 'pim-summary'
  summary.append(
    line(
      inspection.errors.some((text) => text.includes('SHA-256') || text.includes('大小不一致'))
        ? tr('核心文件哈希校验失败', 'Core file hash verification failed')
        : inspection.legacy
          ? tr('旧版工程包：无哈希清单', 'Legacy project: no hash manifest')
          : tr('核心文件 SHA-256 校验通过', 'Core file SHA-256 verification passed'),
      inspection.errors.some((text) => text.includes('SHA-256') || text.includes('大小不一致'))
        ? 'error'
        : inspection.legacy
          ? 'warn'
          : 'ok',
    ),
    line(
      inspection.idMap
        ? tr(`ID 映射：${inspection.idMap.stats.heads} 个符头，${inspection.idMap.stats.matched} 个匹配事件`, `ID map: ${inspection.idMap.stats.heads} heads, ${inspection.idMap.stats.matched} matched events`)
        : tr('正在使用旧版会话数据', 'Using legacy session data'),
      inspection.errors.some((text) => text.includes('ID 映射')) ? 'error' : inspection.legacy ? 'warn' : 'ok',
    ),
    line(
      inspection.errors.length
        ? tr(`发现 ${inspection.errors.length} 个阻断问题`, `Found ${inspection.errors.length} blocking issues`)
        : tr('参数语法与引用 ID 校验通过', 'Parameter syntax and referenced IDs passed'),
      inspection.errors.length ? 'error' : 'ok',
    ),
  )
  body.append(summary)

  if (inspection.errors.length) {
    const errors = document.createElement('div')
    errors.className = 'pim-list pim-list--error'
    for (const text of inspection.errors) {
      const item = document.createElement('div')
      item.textContent = text
      errors.append(item)
    }
    body.append(errors)
  }
  if (inspection.warnings.length) {
    const warnings = document.createElement('div')
    warnings.className = 'pim-list pim-list--warn'
    for (const text of inspection.warnings) {
      const item = document.createElement('div')
      item.textContent = text
      warnings.append(item)
    }
    body.append(warnings)
  }

  let unboundSvgBox: HTMLInputElement | null = null
  if (inspection.scoreSvgStatus === 'unbound') {
    const label = document.createElement('label')
    label.className = 'pim-pref pim-pref--warn'
    unboundSvgBox = document.createElement('input')
    unboundSvgBox.type = 'checkbox'
    const text = document.createElement('span')
    text.textContent = tr(
      '兼容采用未校验谱面：包内冻结 SVG 没有符头绑定。默认不勾选，导入后重新渲染；勾选后仍采用该画面，但可能与当前乐谱坐标、连线不一致。',
      'Use unverified SVG anyway: the frozen score has no note-ID binding. Leave off to re-render; turn on to use it anyway, but its coordinates and links may not match this score.',
    )
    label.append(unboundSvgBox, text)
    body.append(label)
  }

  let prefBox: HTMLInputElement | null = null
  if (inspection.hasPreferences) {
    const label = document.createElement('label')
    label.className = 'pim-pref'
    prefBox = document.createElement('input')
    prefBox.type = 'checkbox'
    const text = document.createElement('span')
    text.textContent = tr('使用工程内的偏好（创建并启用独立“导入偏好”配置）', 'Use project preferences (create and activate a separate imported profile)')
    label.append(prefBox, text)
    body.append(label)
  }

  const foot = document.createElement('div')
  foot.className = 'sh-modal__foot'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'sh-btn'
  cancel.textContent = tr('取消', 'Cancel')
  cancel.addEventListener('click', close)
  const confirm = document.createElement('button')
  confirm.type = 'button'
  confirm.className = 'sh-btn sh-btn--primary'
  confirm.textContent = tr('校验并导入', 'Verify and import')
  confirm.disabled = inspection.errors.length > 0
  confirm.addEventListener('click', () => {
    const usePreferences = !!prefBox?.checked
    const allowUnboundSvg = !!unboundSvgBox?.checked
    close()
    onConfirm({ usePreferences, allowUnboundSvg })
  })
  foot.append(cancel, confirm)
  card.append(head, body, foot)
  wrap.append(card)
  wrap.addEventListener('click', (event) => {
    if (event.target === wrap) close()
  })
  wrap.addEventListener('cancel', (event) => {
    event.preventDefault()
    close()
  })
  document.body.append(wrap)
  bringToFront(wrap)
  showUiSurface(wrap)
  confirm.focus()

  function close(): void {
    hideUiSurface(wrap)
    wrap.remove()
  }

  return { close }
}
