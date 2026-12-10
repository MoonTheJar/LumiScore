import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSelect } from './select'

describe('createSelect UI fallback', () => {
  beforeEach(() => {
    document.body.replaceChildren()
    document.documentElement.dataset.uiMode = 'rich'
    document.documentElement.dataset.uiPref = 'rich'
    localStorage.clear()
  })

  afterEach(() => {
    document.body.replaceChildren()
  })

  it('keeps the custom button in rich mode', () => {
    const handle = createSelect({ options: [{ v: 'a', l: 'A' }], value: 'a', onChange: vi.fn() })
    expect(handle.el.tagName).toBe('BUTTON')
    expect(handle.el.getAttribute('aria-haspopup')).toBe('listbox')
  })

  it('allows a per-control native override while global UI stays custom', () => {
    localStorage.setItem('lumiscore.uiOverride.select', 'native')
    const handle = createSelect({ options: [{ v: 'a', l: 'A' }], value: 'a', onChange: vi.fn() })
    expect(handle.el.tagName).toBe('SELECT')
  })

  it('uses a native select with the same value and change contract', () => {
    document.documentElement.dataset.uiPref = 'native'
    document.documentElement.dataset.uiMode = 'native'
    const onChange = vi.fn()
    const handle = createSelect({
      options: [
        { v: 'a', l: 'A' },
        { v: 'b', l: 'B', grp: 'Group' },
      ],
      value: 'a',
      onChange,
      ariaLabel: 'Choice',
    })
    const select = handle.el as HTMLSelectElement
    expect(select.tagName).toBe('SELECT')
    expect(select.getAttribute('aria-label')).toBe('Choice')
    expect(select.options).toHaveLength(2)
    expect(select.value).toBe('a')

    select.value = 'b'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    expect(handle.value()).toBe('b')
    expect(onChange).toHaveBeenCalledWith('b')

    handle.setValue('a')
    expect(select.value).toBe('a')
    handle.setDisabled(true)
    expect(select.disabled).toBe(true)
  })

  it('rebuilds native options and repairs an unknown current value', () => {
    document.documentElement.dataset.uiPref = 'native'
    document.documentElement.dataset.uiMode = 'native'
    const handle = createSelect({ options: [{ v: 'a', l: 'A' }], value: 'a', onChange: vi.fn() })
    handle.setOptions([
      { v: 'b', l: 'B' },
      { v: 'c', l: 'C' },
    ])
    const select = handle.el as HTMLSelectElement
    expect(Array.from(select.options, (option) => option.value)).toEqual(['b', 'c'])
    expect(handle.value()).toBe('b')
    expect(select.value).toBe('b')
  })
})
