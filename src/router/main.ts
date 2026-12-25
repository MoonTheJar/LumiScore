export {}

// lumiscore hash 路由外壳：URL 形如 index.html#/import … #/3dpreview。
// 五个步骤页是独立 HTML（各自初始化 Verovio/Tone/WASM，与原多页应用同构），
// 由全屏 iframe 承载；页间「下一步/步骤切换」通过 postMessage 通知外壳改 hash，
// 浏览器前进/后退与 URL 分享均可用。直接访问某页（dev/独立打开）时页内跳转
// 仍走普通 location.href，不依赖外壳（见 shell.ts goStep）。
const STEPS = ['import', '2dpreview', 'link2d', '3dconfig', '3dpreview'] as const
type StepName = (typeof STEPS)[number]

const frame = document.getElementById('stage') as HTMLIFrameElement
const boot = document.getElementById('boot') as HTMLDivElement
let current = ''
let navigationGeneration = 0
let hideBoot: (() => void) | null = null
let bootWatchdog = 0
let bootWaited = 0
let bootGeneration = 0
const BOOT_MSG = '星跃谱 LumiScore · 正在载入…'

function hashToStep(): StepName {
  const m = /^#\/([a-z0-9]+)/i.exec(location.hash)
  const s = m?.[1]
  return (STEPS as readonly string[]).includes(s ?? '') ? (s as StepName) : 'import'
}

// 历史只由外壳自己的 hash 变化记录：换页时外壳改 hash（一条历史），
// 内层用 replace 换文档（不压历史条目）。若内层用 src 换页（压一条联合历史），
// 外壳再改 hash 又压一条，一步就会留下两条历史 —— 浏览器后退键第一下只退内容、
// 地址栏不动（内容与 URL 对不上），得按第二下才真的退回上一步。
function render(step?: StepName): void {
  const s = step ?? hashToStep()
  if (s === current) return
  current = s
  navigationGeneration++
  bootWaited = 0
  boot?.classList.remove('is-hidden')
  boot?.removeAttribute('aria-hidden')
  if (boot) {
    boot.textContent = BOOT_MSG
    boot.style.pointerEvents = 'none'
    boot.style.cursor = ''
    boot.onclick = null
  }
  const url = new URL(`pages/${s}/index.html`, document.baseURI).href
  try {
    frame.contentWindow?.location.replace(url)
  } catch {
    frame.src = url
  }
  ensureBootWatchdog()
}

/** true=已确认目标步骤；false=确认不是；null=跨源无法读取，只能信 ready 消息。 */
function innerDocumentMatchesStep(): boolean | null {
  try {
    // 跨源 iframe 的 contentDocument 在浏览器里返回 null（并非抛异常）；
    // 读不到文档 ≠ 确认不是目标文档，返回 null 交给 ready 消息按来源窗口与步骤确认。
    const doc = frame.contentDocument
    if (!doc) return null
    const expectedSuffix = `/${current}/index.html`
    const actual = new URL(doc.location.href)
    return actual.origin === location.origin
      && /\/(?:pages|src)\//.test(actual.pathname)
      && actual.pathname.replace(/\/+$/, '').endsWith(expectedSuffix)
  } catch {
    return null
  }
}

/** 同源时确认内层外壳已挂载；跨源无法检查，不能靠轮询盲目隐藏遮罩。 */
function innerBooted(): boolean {
  try {
    if (innerDocumentMatchesStep() !== true) return false
    return (frame.contentDocument?.documentElement.dataset.topbar ?? '') === 'expanded'
  } catch {
    return false
  }
}

function showBootRetry(): void {
  if (!boot || boot.classList.contains('is-hidden')) return
  boot.textContent = '这一步没能加载完成，点此重试'
  boot.style.pointerEvents = 'auto'
  boot.style.cursor = 'pointer'
  boot.onclick = () => {
    current = '' // 让 render() 真的重挂一次，而不是被同一步骤名短路
    render()
  }
}

function armBootWatchdog(): void {
  window.clearInterval(bootWatchdog)
  bootWaited = 0
  bootGeneration = navigationGeneration
  hideBoot = () => {
    if (bootGeneration !== navigationGeneration) return
    window.clearInterval(bootWatchdog)
    bootWatchdog = 0
    hideBoot = null
    bootWaited = 0
    if (boot) {
      boot.classList.add('is-hidden')
      boot.setAttribute('aria-hidden', 'true')
    }
  }
  // load 只代表 HTML 到手，不能直接隐藏遮罩；但也不能把所有退出希望都押在
  // 一次 load 事件上（B 站宿主更换 iframe 文档/历史时可能错过）。轮询独立于
  // load 持续运行，内层 __lumiReady 的 postMessage 会再主动确认一次。
  const generation = navigationGeneration
  bootWatchdog = window.setInterval(() => {
    if (generation !== navigationGeneration) return
    bootWaited += 300
    if (innerBooted()) {
      hideBoot?.()
      return
    }
    if (bootWaited >= 15000) {
      window.clearInterval(bootWatchdog)
      bootWatchdog = 0
      showBootRetry()
    }
  }, 300)
}

frame.addEventListener('load', () => {
  // 首帧可能是 about:blank；只在真页面载入后开始等。旧文档延迟触发的 load
  // 既不能清零当前步骤的 15 秒计时，也不能凭 topbar 隐藏新步骤遮罩。
  if (!frame.src || /about:blank/.test(frame.src)) return
  if (innerDocumentMatchesStep() === false) return
  armBootWatchdog()
  if (innerBooted()) hideBoot?.()
})

// 即使 load 丢失，首次 render 后也有看门狗；同一导航代内重复调用复用计时，
// 切页后必须替换旧回调，否则旧回调会因代次不符直接返回、新页面无人检查。
function ensureBootWatchdog(): void {
  if (!bootWatchdog || bootGeneration !== navigationGeneration) armBootWatchdog()
}

// hashchange 只在用户改地址栏/前进后退时触发（外壳自己切步走 location.hash，
// 内层切步由消息驱动），这时按新 hash 重挂内层。
window.addEventListener('hashchange', () => render())

// 页内导航消息：{ lumiscore: 'nav', step: 1..5 }
window.addEventListener('message', (e) => {
  const d = e.data as { lumiscore?: string; step?: number | string; ready?: boolean } | null
  if (d?.lumiscore === 'ready' && d.ready === true) {
    // B 站宿主与玩具域可能不同源：无法读取内层 URL/origin，但消息来源窗口
    // 必须仍是当前 iframe，且新内层会报告自己的步骤名，防止旧页延迟 ready。
    const stepMatches = d.step === undefined || d.step === current
    if (e.source === frame.contentWindow && stepMatches && innerDocumentMatchesStep() !== false) hideBoot?.()
    return
  }
  // 导航消息涉及 hash/重挂，仍只接受同源内层，不能因 ready 放宽。
  if (e.origin !== window.location.origin) return
  if (d?.lumiscore !== 'nav' || typeof d.step !== 'number') return
  const s = STEPS[d.step - 1]
  if (!s) return
  const want = `#/${s}`
  if (location.hash !== want) {
    // 改 hash = 压一条历史（浏览器后退键一次退回上一步）
    location.hash = want // hashchange → render()
  } else {
    // 已经是目标步骤：内层明确要求过去，就重挂一次 iframe 让它真的换过去。
    current = '' // 让 render() 不被同一步骤名短路
    render(s)
  }
  // 回执：内层收到就撤掉自己的硬跳转兜底。没有这道确认，内层会在换 iframe src
  // 之前抢先导航，联合历史里多出一条 iframe 记录 —— 浏览器后退键第一下只退
  // iframe、地址栏还停在原步骤，页面内容与 URL 对不上，得按第二下才真退回。
  try {
    frame.contentWindow?.postMessage({ lumiscore: 'nav-ack', step: d.step }, window.location.origin)
  } catch {
    /* iframe 已卸载或跨域：忽略，内层会走自己的兜底 */
  }
})

// 静默补一个起始 hash（不产生多余历史记录）
if (!location.hash) history.replaceState(null, '', '#/import')
render()
