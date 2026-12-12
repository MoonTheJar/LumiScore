/**
 * 全站命令与快捷键注册中心。
 *
 * 设计约束：
 * - 只在 document 冒泡阶段处理，目标元素自己的 keydown 可以先 preventDefault；
 * - 输入框、中文组词、按钮/链接等原生控件默认不抢键；
 * - 模态框、自绘下拉和命令面板打开时，不执行后台命令；
 * - 页面命令优先级高于播放等通用命令，注销后不留下全局监听。
 */

export type KeyGroup = 'global' | 'playback' | 'page' | 'edit' | 'view'

export interface CommandContext {
  event: KeyboardEvent
  combo: string
}

export interface ShortcutCommand {
  id: string
  title: string | (() => string)
  description?: string | (() => string)
  keys?: string
  /** 额外等价键位（不在命令面板展示），用于兼容同一操作的其它习惯按键。 */
  aliasKeys?: string[]
  /** 数字越大越优先；同优先级按注册顺序。 */
  priority?: number
  group?: KeyGroup
  keywords?: string
  when?: (ctx: CommandContext) => boolean
  enabled?: (ctx: CommandContext) => boolean
  run: (ctx: CommandContext) => void | Promise<void>
  /** 仅用于命令面板/快捷键表，不注册按键。 */
  noKey?: boolean
  allowInInput?: boolean
  allowOnControl?: boolean
  allowInModal?: boolean
}

export interface RegisteredCommand extends ShortcutCommand {
  scope: string
  order: number
}

export interface CommandRegistration {
  dispose: () => void
}

const MOD_ALIASES: Record<string, string> = {
  mod: 'mod',
  cmd: 'mod',
  command: 'mod',
  meta: 'meta',
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  option: 'alt',
  shift: 'shift',
}

const KEY_ALIASES: Record<string, string> = {
  esc: 'escape',
  spacebar: 'space',
  ' ': 'space',
  del: 'delete',
  ins: 'insert',
  left: 'arrowleft',
  right: 'arrowright',
  up: 'arrowup',
  down: 'arrowdown',
  pageup: 'pageup',
  pagedown: 'pagedown',
  return: 'enter',
  // '+' 不能直接写进组合键字符串：normalizeCombo 用 '+' 分隔修饰键，
  // 所以统一用 'plus' 作为主键名（事件里的 '+' 也映射到这里）。
  plus: 'plus',
  '+': 'plus',
}

export function normalizeKeyToken(token: string): string {
  const raw = token.trim()
  const lower = raw.toLowerCase()
  if (MOD_ALIASES[lower]) return MOD_ALIASES[lower]
  return KEY_ALIASES[lower] ?? (raw.length === 1 ? lower : lower)
}

/** 将 "Mod+Shift+Z" 统一成可比较、可展示的组合键。 */
export function normalizeCombo(combo: string): string {
  const parts = combo.split('+').filter(Boolean).map(normalizeKeyToken)
  const mods = new Set(parts.filter((p) => ['mod', 'ctrl', 'meta', 'alt', 'shift'].includes(p)))
  const main = parts.find((p) => !['mod', 'ctrl', 'meta', 'alt', 'shift'].includes(p))
  if (!main) return ''
  // ?、+、> 等符号本身已经表达了 Shift；要求额外 Shift 会让不同键盘布局无法匹配。
  const shiftMatters = /^[a-z0-9]$/.test(main) || main.startsWith('arrow') ||
    ['enter', 'space', 'tab', 'delete', 'backspace', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12'].includes(main)
  const ordered: string[] = []
  if (mods.has('mod')) ordered.push('mod')
  if (mods.has('ctrl')) ordered.push('ctrl')
  if (mods.has('alt')) ordered.push('alt')
  if (mods.has('shift') && shiftMatters) ordered.push('shift')
  if (mods.has('meta') && !mods.has('mod')) ordered.push('meta')
  ordered.push(main)
  return ordered.join('+')
}

function applePlatform(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform)
}

export function eventCombo(event: KeyboardEvent): string {
  const key = event.key === ' ' ? 'space' : event.key === '+' ? 'plus' : event.key
  const apple = applePlatform()
  const parts: string[] = []
  // Mod 跟随平台：Windows/Linux 的 Ctrl、Apple 的 Cmd。另一个修饰键仍按原样保留，
  // 因此显式 Ctrl 组合在 mac 上不会被误当成 Cmd。
  if (event.ctrlKey) parts.push(apple ? 'ctrl' : 'mod')
  if (event.metaKey) parts.push(apple ? 'mod' : 'meta')
  if (event.altKey) parts.push('alt')
  if (event.shiftKey) parts.push('shift')
  parts.push(key)
  return normalizeCombo(parts.join('+'))
}

export function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  const el = target as HTMLElement
  if (el.isContentEditable) return true
  const tag = el.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag === 'INPUT') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase()
    // range/checkbox 等仍由原生键盘处理；也不应该触发后台单键命令。
    return !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'color'].includes(type)
  }
  return !!el.closest('[contenteditable="true"], [role="textbox"], [role="combobox"]')
}

export function isNativeControl(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  const el = target as HTMLElement
  if (isTextEntry(target)) return true
  if (el.closest('.sh-select.is-open, [role="listbox"], [role="menu"]')) return true
  return !!el.closest('button, a[href], [role="button"], [role="option"], [role="switch"], summary, audio, video')
}

/** 仅统计真正打开的模态层；已关闭的 <dialog> 不应继续锁死页面快捷键。 */
export function openModalElement(): Element | null {
  const dialogs = Array.from(document.querySelectorAll('dialog[open]'))
  if (dialogs.length) return dialogs[dialogs.length - 1] ?? null
  const selectors = [
    '[role="dialog"][aria-modal="true"]:not([hidden])',
    '.sh-modal-backdrop:not([hidden])',
    '.sh-overlay:not([hidden])',
    '.process-overlay:not([hidden])',
    '.project-import-overlay:not([hidden])',
  ]
  for (const selector of selectors) {
    const nodes = Array.from(document.querySelectorAll(selector))
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i] as HTMLElement
      if (node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden') return node
    }
  }
  return null
}

export function isModalOpen(): boolean {
  return openModalElement() !== null
}

export function isPaletteOpen(): boolean {
  // 富 UI 模式下面板是 div[hidden]，原生模式才是 dialog[open]，两种都要认。
  const el = document.getElementById('sh-cmd-palette')
  if (!el) return false
  return el.tagName === 'DIALOG' ? el.hasAttribute('open') : !el.hasAttribute('hidden')
}

const commands = new Map<string, RegisteredCommand>()
let sequence = 0
let listening = false
let paletteController: { toggle: (show?: boolean) => void } | null = null

function commandTitle(command: ShortcutCommand): string {
  return typeof command.title === 'function' ? command.title() : command.title
}

function commandDescription(command: ShortcutCommand): string {
  return command.description
    ? (typeof command.description === 'function' ? command.description() : command.description)
    : ''
}

function canRun(command: RegisteredCommand, event: KeyboardEvent, combo: string): boolean {
  const ctx = { event, combo }
  if (command.when && !command.when(ctx)) return false
  if (command.enabled && !command.enabled(ctx)) return false
  const entry = isTextEntry(event.target)
  const inModal = isModalOpen()
  if (inModal && !command.allowInModal) return false
  if (entry && !command.allowInInput) return false
  // 原生控件只会消费 Enter/Space（激活按钮/链接）；其余单键即使焦点在按钮上也应
  // 继续走命令，否则点过播放键后按 K 就「失灵」了。
  const nativeConsumes = combo === 'enter' || combo === 'space'
  if (nativeConsumes && isNativeControl(event.target) && !command.allowOnControl) return false
  return true
}

function handleKeyDown(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
  const combo = eventCombo(event)
  if (!combo) return
  const matches = Array.from(commands.values())
    .filter((command) => {
      if (command.keys && normalizeCombo(command.keys) === combo) return true
      return command.aliasKeys?.some((k) => normalizeCombo(k) === combo) ?? false
    })
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.order - b.order)
  for (const command of matches) {
    if (!canRun(command, event, combo)) continue
    event.preventDefault()
    event.stopPropagation()
    try {
      void command.run({ event, combo })
    } catch (error) {
      console.error(`[shortcuts] ${command.id} failed`, error)
    }
    return
  }
}

function ensureListening(): void {
  if (listening || typeof document === 'undefined') return
  document.addEventListener('keydown', handleKeyDown)
  listening = true
}

export function registerCommands(scope: string, definitions: ShortcutCommand[]): CommandRegistration {
  ensureListening()
  const registered: RegisteredCommand[] = []
  for (const definition of definitions) {
    if (commands.has(definition.id)) {
      console.warn(`[shortcuts] duplicate command id: ${definition.id}`)
    }
    const command: RegisteredCommand = { ...definition, scope, order: sequence++ }
    commands.set(definition.id, command)
    registered.push(command)
  }
  return {
    dispose() {
      for (const command of registered) {
        if (commands.get(command.id) === command) commands.delete(command.id)
      }
    },
  }
}

export function updateCommand(id: string, patch: Partial<ShortcutCommand>): void {
  const command = commands.get(id)
  if (command) Object.assign(command, patch)
}

export function getCommands(): RegisteredCommand[] {
  return Array.from(commands.values()).sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.order - b.order)
}

export function getCommand(id: string): RegisteredCommand | undefined {
  return commands.get(id)
}

export function executeCommand(id: string): boolean {
  const command = commands.get(id)
  if (!command) return false
  const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  const combo = 'enter'
  const ctx = { event, combo }
  if (command.when && !command.when(ctx)) return false
  if (command.enabled && !command.enabled(ctx)) return false
  try {
    void command.run(ctx)
    return true
  } catch (error) {
    console.error(`[shortcuts] ${id} failed`, error)
    return false
  }
}

export function formatCombo(combo: string | undefined, platform = typeof navigator === 'undefined' ? '' : navigator.platform): string {
  if (!combo) return ''
  const mac = /Mac|iPhone|iPad|iPod/i.test(platform)
  return normalizeCombo(combo)
    .split('+')
    .map((part) => {
      if (part === 'mod') return mac ? '⌘' : 'Ctrl'
      if (part === 'ctrl') return mac ? '⌃' : 'Ctrl'
      if (part === 'meta') return '⌘'
      if (part === 'alt') return mac ? '⌥' : 'Alt'
      if (part === 'shift') return mac ? '⇧' : 'Shift'
      const labels: Record<string, string> = {
        arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓',
        escape: 'Esc', delete: 'Del', backspace: '⌫', enter: 'Enter', space: 'Space',
        pageup: 'PgUp', pagedown: 'PgDn', home: 'Home', end: 'End', tab: 'Tab',
        bracketleft: '[', bracketright: ']', plus: '+', equal: '=', minus: '-',
      }
      if (labels[part]) return labels[part]
      return part.length === 1 ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1)
    })
    .join(mac ? '' : '+')
}

export function setPaletteController(controller: { toggle: (show?: boolean) => void } | null): void {
  paletteController = controller
}

export function toggleCommandPalette(show?: boolean): void {
  paletteController?.toggle(show)
}

/** 供命令面板搜索；标题、键位、分组、命令 id 都参与匹配。 */
export function searchCommands(query: string): RegisteredCommand[] {
  const q = query.trim().toLocaleLowerCase()
  const all = getCommands().filter((command) => !command.id.startsWith('internal.'))
  if (!q) return all
  return all.filter((command) => {
    const haystack = [command.id, commandTitle(command), commandDescription(command), command.keys, command.group, command.keywords]
      .filter(Boolean).join(' ').toLocaleLowerCase()
    return q.split(/\s+/).every((word) => haystack.includes(word))
  })
}

export const __testing = {
  reset() {
    commands.clear()
    sequence = 0
    if (listening && typeof document !== 'undefined') {
      document.removeEventListener('keydown', handleKeyDown)
      listening = false
    }
  },
  canRun,
  commandTitle,
}
