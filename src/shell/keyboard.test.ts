import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  eventCombo,
  executeCommand,
  formatCombo,
  isModalOpen,
  isNativeControl,
  isTextEntry,
  normalizeCombo,
  registerCommands,
  searchCommands,
  __testing,
} from './keyboard'

const fire = (key: string, opts: Partial<KeyboardEventInit> = {}, target?: Element): boolean => {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts })
  const t = target ?? document.body
  // 让 isTextEntry / isNativeControl 看到正确的 target
  Object.defineProperty(ev, 'target', { value: t })
  t.dispatchEvent(ev)
  return ev.defaultPrevented
}

const setPlatform = (value: string): void => {
  Object.defineProperty(navigator, 'platform', { value, configurable: true })
}

beforeEach(() => {
  __testing.reset()
  document.body.innerHTML = ''
  setPlatform('Win32')
})

describe('normalizeCombo', () => {
  it('统一修饰键顺序并忽略大小写', () => {
    expect(normalizeCombo('Shift+Mod+k')).toBe('mod+shift+k')
    expect(normalizeCombo('Ctrl+K')).toBe('ctrl+k')
    expect(normalizeCombo('alt+1')).toBe('alt+1')
  })

  it('符号键不强制要求 Shift（不同布局可按）', () => {
    expect(normalizeCombo('alt+[')).toBe('alt+[')
    expect(normalizeCombo('alt+]')).toBe('alt+]')
    expect(normalizeCombo('?')).toBe('?')
  })

  it('字母 / 数字键保留 Shift', () => {
    expect(normalizeCombo('shift+k')).toBe('shift+k')
    expect(normalizeCombo('shift+1')).toBe('shift+1')
  })

  it('别名归一（space / esc / arrow）', () => {
    expect(normalizeCombo('Space')).toBe('space')
    expect(normalizeCombo('Esc')).toBe('escape')
    expect(normalizeCombo('Left')).toBe('arrowleft')
  })

  it('无主键返回空串', () => {
    expect(normalizeCombo('mod+shift')).toBe('')
  })
})

describe('eventCombo', () => {
  it('非苹果平台 Ctrl → mod', () => {
    setPlatform('Win32')
    expect(eventCombo(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))).toBe('mod+k')
  })

  it('苹果平台 Cmd → mod，Ctrl 仍为 ctrl', () => {
    setPlatform('MacIntel')
    expect(eventCombo(new KeyboardEvent('keydown', { key: 'k', metaKey: true }))).toBe('mod+k')
    expect(eventCombo(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))).toBe('ctrl+k')
  })

  it('空格归一为 space', () => {
    expect(eventCombo(new KeyboardEvent('keydown', { key: ' ' }))).toBe('space')
  })

  it('Alt+数字 / Alt+括号与注册侧一致', () => {
    expect(eventCombo(new KeyboardEvent('keydown', { key: '1', altKey: true }))).toBe('alt+1')
    expect(eventCombo(new KeyboardEvent('keydown', { key: '[', altKey: true }))).toBe('alt+[')
    expect(eventCombo(new KeyboardEvent('keydown', { key: ']', altKey: true }))).toBe('alt+]')
  })
})

describe('formatCombo', () => {
  it('Windows 用 Ctrl，mac 用 ⌘', () => {
    expect(formatCombo('mod+k', 'Win32')).toBe('Ctrl+K')
    expect(formatCombo('mod+k', 'MacIntel')).toBe('⌘K')
    expect(formatCombo('alt+1', 'Win32')).toBe('Alt+1')
  })
})

describe('isTextEntry / isNativeControl', () => {
  it('输入框 / 文本域 / contenteditable 算文本输入', () => {
    const input = document.createElement('input')
    expect(isTextEntry(input)).toBe(true)
    const ta = document.createElement('textarea')
    expect(isTextEntry(ta)).toBe(true)
    const div = document.createElement('div')
    div.setAttribute('contenteditable', 'true')
    document.body.append(div)
    expect(isTextEntry(div)).toBe(true)
  })

  it('button / link 算原生控件（但不是文本输入）', () => {
    const btn = document.createElement('button')
    expect(isTextEntry(btn)).toBe(false)
    expect(isNativeControl(btn)).toBe(true)
  })
})

describe('isModalOpen', () => {
  it('hidden 的模态不阻塞快捷键', () => {
    const dlg = document.createElement('dialog')
    dlg.className = 'sh-modal'
    dlg.hidden = true
    document.body.append(dlg)
    expect(isModalOpen()).toBe(false)
  })

  it('打开的 <dialog> 会阻塞快捷键', () => {
    const dlg = document.createElement('dialog')
    dlg.open = true
    document.body.append(dlg)
    expect(isModalOpen()).toBe(true)
  })
})

describe('registerCommands / handleKeyDown', () => {
  it('匹配命中时 preventDefault + 停止冒泡，执行 run', () => {
    const run = vi.fn()
    registerCommands('test', [{ id: 'a', title: 'A', keys: 'mod+k', run }])
    const prevented = fire('k', { ctrlKey: true })
    expect(run).toHaveBeenCalledTimes(1)
    expect(prevented).toBe(true)
  })

  it('未注册的组合不触发', () => {
    const run = vi.fn()
    registerCommands('test', [{ id: 'a', title: 'A', keys: 'mod+k', run }])
    fire('k', { ctrlKey: false })
    expect(run).not.toHaveBeenCalled()
  })

  it('输入框内默认不触发（allowInInput 可豁免）', () => {
    const normal = vi.fn()
    const always = vi.fn()
    registerCommands('test', [
      { id: 'n', title: 'N', keys: 'k', run: normal },
      { id: 'a', title: 'A', keys: 'mod+k', allowInInput: true, run: always },
    ])
    const input = document.createElement('input')
    document.body.append(input)
    fire('k', {}, input)
    expect(normal).not.toHaveBeenCalled()
    fire('k', { ctrlKey: true }, input)
    expect(always).toHaveBeenCalledTimes(1)
  })

  it('模态打开时默认不触发后台命令', () => {
    const run = vi.fn()
    registerCommands('test', [{ id: 'a', title: 'A', keys: 'k', run }])
    const dlg = document.createElement('dialog')
    dlg.open = true
    document.body.append(dlg)
    fire('k')
    expect(run).not.toHaveBeenCalled()
  })

  it('按钮聚焦时 K 仍触发（仅 Space/Enter 让位给原生）', () => {
    const run = vi.fn()
    registerCommands('test', [{ id: 'a', title: 'A', keys: 'k', run }])
    const btn = document.createElement('button')
    document.body.append(btn)
    fire('k', {}, btn)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('按钮聚焦时 Space 不重复触发（让位原生）', () => {
    const run = vi.fn()
    registerCommands('test', [{ id: 'a', title: 'A', keys: 'space', run }])
    const btn = document.createElement('button')
    document.body.append(btn)
    fire(' ', {}, btn)
    expect(run).not.toHaveBeenCalled()
  })

  it('when 返回 false 时跳过，继续匹配下一条', () => {
    const low = vi.fn()
    const high = vi.fn()
    registerCommands('test', [
      { id: 'high', title: 'H', keys: 'k', priority: 10, when: () => false, run: high },
      { id: 'low', title: 'L', keys: 'k', priority: 0, run: low },
    ])
    fire('k')
    expect(high).not.toHaveBeenCalled()
    expect(low).toHaveBeenCalledTimes(1)
  })

  it('同组合按 priority 降序、注册 order 升序', () => {
    const a = vi.fn(), b = vi.fn()
    registerCommands('test', [{ id: 'a', title: 'A', keys: 'k', priority: 5, run: a }])
    registerCommands('test', [{ id: 'b', title: 'B', keys: 'k', priority: 10, run: b }])
    fire('k')
    expect(b).toHaveBeenCalledTimes(1)
    expect(a).not.toHaveBeenCalled()
  })

  it('dispose 后命令不再响应', () => {
    const run = vi.fn()
    const reg = registerCommands('test', [{ id: 'a', title: 'A', keys: 'k', run }])
    fire('k')
    expect(run).toHaveBeenCalledTimes(1)
    reg.dispose()
    fire('k')
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe('executeCommand / searchCommands', () => {
  it('executeCommand 直接执行（不受 when 的模态限制之外，仍检查 when）', () => {
    const run = vi.fn()
    registerCommands('test', [{ id: 'a', title: 'A', keys: 'k', run }])
    expect(executeCommand('a')).toBe(true)
    expect(run).toHaveBeenCalledTimes(1)
    expect(executeCommand('missing')).toBe(false)
  })

  it('searchCommands 按标题 / 键位过滤', () => {
    registerCommands('test', [
      { id: 'a', title: '打开帮助', keys: '?', group: 'global', run: () => {} },
      { id: 'b', title: '下一步', keys: 'alt+]', group: 'global', run: () => {} },
    ])
    expect(searchCommands('帮助').map((c) => c.id)).toEqual(['a'])
    expect(searchCommands('alt').map((c) => c.id)).toEqual(['b'])
    expect(searchCommands('')).toHaveLength(2)
  })
})
