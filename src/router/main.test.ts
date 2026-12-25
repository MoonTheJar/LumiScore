import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const frame = {
  src: 'http://localhost/pages/import/index.html',
  contentWindow: {
    location: { replace: vi.fn() },
    postMessage: vi.fn(),
    close: vi.fn(),
  },
  contentDocument: null as Document | null,
  addEventListener: vi.fn(),
  readySource: null as unknown as MessageEventSource,
}
let bootAdd: ReturnType<typeof vi.spyOn>
let bootRemove: ReturnType<typeof vi.spyOn>
let bootSetAria: ReturnType<typeof vi.spyOn>

describe('hash 外壳启动看门狗', () => {
  beforeAll(() => {
    // 路由测试替换了 iframe，jsdom 卸载时可能尝试关闭被模拟的 contentWindow。
    vi.spyOn(window, 'close').mockImplementation(() => {})
  })

  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    document.body.innerHTML = '<iframe id="stage"></iframe><div id="boot"></div>'
    const stage = document.getElementById('stage') as unknown as typeof frame
    Object.defineProperty(stage, 'src', { configurable: true, get: () => frame.src })
    Object.defineProperty(stage, 'contentWindow', { configurable: true, get: () => frame.contentWindow })
    frame.readySource = frame.contentWindow as unknown as MessageEventSource
    Object.defineProperty(stage, 'contentDocument', { configurable: true, get: () => frame.contentDocument })
    stage.addEventListener = vi.fn()
    const bootEl = document.getElementById('boot')!
    bootAdd = vi.spyOn(bootEl.classList, 'add')
    bootRemove = vi.spyOn(bootEl.classList, 'remove')
    bootSetAria = vi.spyOn(bootEl, 'setAttribute')
    history.replaceState(null, '', '/#/import')
    // 前一个用例可能把 frame.contentDocument 重定义成只读 getter（模拟跨源抛错），
    // 这里用 defineProperty 重置成可写数据属性，避免影响后续用例赋值。
    Object.defineProperty(frame, 'contentDocument', {
      configurable: true,
      writable: true,
      value: {
        location: { href: new URL('pages/import/index.html', document.baseURI).href },
        documentElement: { dataset: { topbar: 'expanded' } },
      } as unknown as Document,
    })
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it('切页后轮询不能用旧文档的 topbar 隐藏新步骤遮罩', async () => {
    await import('./main')
    // 第一次 render 的 import 与当前 hash 相同，因此不会导航；先让首屏就绪。
    await vi.advanceTimersByTimeAsync(300)
    expect(bootAdd).toHaveBeenCalledWith('is-hidden')

    bootAdd.mockClear()
    bootRemove.mockClear()
    history.replaceState(null, '', '/#/link2d')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    // 新 URL 已请求，但 iframe 还停留在旧 import 文档，且旧 topbar=expanded。
    await vi.advanceTimersByTimeAsync(3000)
    expect(bootAdd).not.toHaveBeenCalledWith('is-hidden')
    expect(bootRemove).toHaveBeenCalledWith('is-hidden')
  })

  it('当前目标文档完成装配后才隐藏遮罩', async () => {
    await import('./main')
    history.replaceState(null, '', '/#/link2d')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    frame.contentDocument = {
      location: { href: new URL('pages/link2d/index.html', document.baseURI).href },
      documentElement: { dataset: { topbar: 'expanded' } },
    } as unknown as Document
    await vi.advanceTimersByTimeAsync(300)
    expect(bootAdd).toHaveBeenCalledWith('is-hidden')
    expect(bootSetAria).toHaveBeenCalledWith('aria-hidden', 'true')
  })

  it('开发环境 /src/ 路径也匹配当前步骤', async () => {
    frame.contentDocument = {
      location: { href: new URL('src/import/index.html', document.baseURI).href },
      documentElement: { dataset: { topbar: 'expanded' } },
    } as unknown as Document
    await import('./main')
    await vi.advanceTimersByTimeAsync(300)
    expect(bootAdd).toHaveBeenCalledWith('is-hidden')
  })

  for (const mode of ['throw', 'null'] as const) {
    it(`跨源（contentDocument ${mode === 'throw' ? '抛错' : '为 null'}）当前 iframe 的匹配 ready 可隐藏；旧步骤或其他窗口不能`, async () => {
      if (mode === 'throw') {
        Object.defineProperty(frame, 'contentDocument', { configurable: true, get: () => { throw new DOMException('cross-origin', 'SecurityError') } })
      } else {
        frame.contentDocument = null
      }
      await import('./main')
      await vi.advanceTimersByTimeAsync(3000)
      expect(bootAdd).not.toHaveBeenCalledWith('is-hidden')
      const sendReady = (step: string, source: MessageEventSource | null = frame.readySource) => {
        window.dispatchEvent(new MessageEvent('message', {
          data: { lumiscore: 'ready', ready: true, step }, origin: 'https://cross-origin.example', source,
        }))
      }
      sendReady('link2d')
      expect(bootAdd).not.toHaveBeenCalledWith('is-hidden')
      sendReady('import', {} as MessageEventSource)
      expect(bootAdd).not.toHaveBeenCalledWith('is-hidden')
      sendReady('import')
      expect(bootAdd).toHaveBeenCalledWith('is-hidden')
    })
  }
})
