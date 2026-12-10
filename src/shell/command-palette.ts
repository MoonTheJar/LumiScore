import {
  executeCommand,
  formatCombo,
  getCommands,
  searchCommands,
  setPaletteController,
  type RegisteredCommand,
} from './keyboard'
import { t } from './i18n'
import './command-palette.css'

export interface CommandPaletteHandle {
  wrap: HTMLElement
  toggle: (show?: boolean) => void
}

export function mountCommandPalette(): CommandPaletteHandle {
  const wrap = document.createElement('div')
  wrap.className = 'sh-modal sh-cmd-palette'
  wrap.id = 'sh-cmd-palette'
  wrap.hidden = true
  wrap.setAttribute('role', 'dialog')
  wrap.setAttribute('aria-modal', 'true')
  wrap.setAttribute('aria-label', t('cmd.palette'))

  const card = document.createElement('div')
  card.className = 'sh-modal__card sh-cmd-palette__card'

  const search = document.createElement('input')
  search.type = 'text'
  search.className = 'sh-cmd-palette__search'
  search.setAttribute('aria-label', t('cmd.search'))
  search.spellcheck = false
  search.autocomplete = 'off'
  search.autocapitalize = 'off'

  const list = document.createElement('div')
  list.className = 'sh-cmd-palette__list'
  list.setAttribute('role', 'listbox')

  const hint = document.createElement('div')
  hint.className = 'sh-cmd-palette__hint'
  hint.textContent = t('cmd.hint')

  card.append(search, list, hint)
  wrap.append(card)
  document.body.append(wrap)

  let active = 0
  let items: RegisteredCommand[] = []
  let prevFocus: HTMLElement | null = null

  const titleOf = (cmd: RegisteredCommand): string =>
    typeof cmd.title === 'function' ? cmd.title() : cmd.title

  function render(): void {
    items = searchCommands(search.value)
    list.innerHTML = ''
    if (!items.length) {
      const empty = document.createElement('div')
      empty.className = 'sh-cmd-palette__empty'
      empty.textContent = t('cmd.empty')
      list.append(empty)
      return
    }
    active = Math.max(0, Math.min(active, items.length - 1))
    items.forEach((cmd, i) => {
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'sh-cmd-palette__row' + (i === active ? ' is-active' : '')
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', String(i === active))
      const left = document.createElement('span')
      left.className = 'sh-cmd-palette__title'
      left.textContent = titleOf(cmd)
      const desc = document.createElement('span')
      desc.className = 'sh-cmd-palette__desc'
      const d = cmd.description
      desc.textContent = d ? (typeof d === 'function' ? d() : d) : ''
      const key = document.createElement('kbd')
      key.className = 'sh-cmd-palette__key'
      key.textContent = cmd.keys ? formatCombo(cmd.keys) : ''
      row.append(left, desc, key)
      row.addEventListener('mousemove', () => {
        if (active !== i) {
          active = i
          syncActive()
        }
      })
      row.addEventListener('click', () => run(i))
      list.append(row)
    })
    list.scrollTop = 0
  }

  function syncActive(): void {
    const rows = list.querySelectorAll<HTMLElement>('.sh-cmd-palette__row')
    rows.forEach((r, i) => {
      const on = i === active
      r.classList.toggle('is-active', on)
      r.setAttribute('aria-selected', String(on))
      if (on) r.scrollIntoView({ block: 'nearest' })
    })
  }

  function run(i: number): void {
    const cmd = items[i]
    if (!cmd) return
    close()
    // 关闭后再执行：模态层会拦截 isModalOpen，先收起面板命令才能通过 when 检查。
    queueMicrotask(() => executeCommand(cmd.id))
  }

  function open(): void {
    if (!wrap.hidden) return
    prevFocus = document.activeElement as HTMLElement | null
    active = 0
    search.value = ''
    wrap.hidden = false
    render()
    search.focus()
  }

  function close(): void {
    if (wrap.hidden) return
    wrap.hidden = true
    const p = prevFocus
    prevFocus = null
    if (p && p.isConnected) p.focus()
  }

  function toggle(show?: boolean): void {
    if (show === undefined) wrap.hidden ? open() : close()
    else if (show) open()
    else close()
  }

  // 点击遮罩关闭；点卡片内部不响应（行按钮自己处理）
  wrap.addEventListener('mousedown', (e) => {
    if (e.target === wrap) close()
  })
  search.addEventListener('input', () => {
    active = 0
    render()
  })
  search.addEventListener('keydown', (e) => {
    // 面板内部按键不外泄：避免被页面 / 全局快捷键再处理一遍
    e.stopPropagation()
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      active = Math.min(active + 1, items.length - 1)
      syncActive()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      active = Math.max(active - 1, 0)
      syncActive()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      run(active)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      close()
    }
  })

  setPaletteController({ toggle })
  return { wrap, toggle }
}

/** 当前面板是否打开（供其它模块判断，例如顶栏按钮高亮） */
export function isCommandPaletteOpen(): boolean {
  const el = document.getElementById('sh-cmd-palette')
  return !!el && !el.hidden
}

// 命令列表随注册动态变化：面板每次打开都重新取，所以无需在此订阅。
export function commandCount(): number {
  return getCommands().length
}
