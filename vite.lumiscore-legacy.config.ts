/// <reference types="node" />
// lumiscore「降级编译」独立管线（与主管线 vite.lumiscore.config.ts 完全隔离）。
//
// 用途：产出语法级 es5（配合 plugin-legacy 的 SystemJS 降级 chunk）的整包，
//       用于验证/兼容老内核 WebView。主管线的源码、入口、输出目录一概不动：
//   · 镜像目录用 .lumiscore-entry-legacy（不与主管线的 .lumiscore-entry 抢）
//   · 输出目录用 lumiscore-legacy（不覆盖主管线的 lumiscore/）
//
// 平台约束沿用主管线：根 index.html、相对路径、后缀白名单、sourcemap 关闭。
import { defineConfig, type Plugin } from 'vite'
import legacy from '@vitejs/plugin-legacy'
import { rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const STEPS = ['import', '2dpreview', 'link2d', '3dconfig', '3dpreview', 'bench'] as const
const MIRROR = '.lumiscore-entry-legacy'
const OUT = 'lumiscore-legacy'

// 与主管线同款 <base> 注入：宿主吐 /pages/import（不带尾斜杠）时 document.baseURI
// 少算一级，SystemJS chunk 与 webmscore 相对路径全部多上一级 404 —— 页面挂掉后
// JS 探针没机会跑，手工补路径也总有一处漏网。<base> 治本（两份配置必须同步）。
const injectBase = (): Plugin => ({
  name: 'lumiscore-inject-base-legacy',
  apply: 'build',
  transformIndexHtml: {
    order: 'pre',
    handler(html, ctx) {
      if (/<base\s/i.test(html)) return html
      const isPage = /[\\/]pages[\\/][^\\/]+[\\/]index\.html$/.test(ctx.filename ?? '')
      const base = isPage ? '../../' : './'
      return html.replace(/<head(\s[^>]*)?>/i, (m) => `${m}\n    <base href="${base}">`)
    },
  },
})

// 降级包只产 legacy chunk（renderModernChunks: false）：
// plugin-legacy 的“现代浏览器探测”片段（import'data:text/javascript,if(!import.meta.resolve)throw …'）
// 只在同时出现代 chunk 时插入，入口 chunk 开头那句 __vite_legacy_guard 同理。
// 老内核（Chrome 8x / 部分安卓 WebView）没有 import.meta.resolve，一抛就停在那儿，
// 所以这里干脆不出 module 脚本：插进来的全是普通脚本，任何内核都直接跑 SystemJS 降级包。

const flowMirror = (root: string): Plugin => ({
  name: 'lumiscore-flow-mirror-legacy',
  apply: 'build',
  buildStart() {
    rmSync(join(root, MIRROR), { recursive: true, force: true })
    for (const step of STEPS) {
      const html = readFileSync(join(root, 'src', step, 'index.html'), 'utf8')
        .replace('src="./main.ts"', `src="/src/${step}/main.ts"`)
      const dir = join(root, MIRROR, 'pages', step)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'index.html'), html)
    }
  },
  closeBundle() {
    const out = join(root, OUT)
    const theme = join(root, 'public', 'shell-theme.css')
    if (existsSync(theme)) {
      mkdirSync(out, { recursive: true })
      writeFileSync(join(out, 'shell-theme.css'), readFileSync(theme))
    }
    const staged = join(out, MIRROR, 'pages')
    if (existsSync(staged)) {
      for (const step of STEPS) {
        const from = join(staged, step, 'index.html')
        const toDir = join(out, 'pages', step)
        mkdirSync(toDir, { recursive: true })
        if (existsSync(from)) {
          // 最终 HTML 位于 pages/<step>/，但页面已注入 <base href="../../">（= 包根），
          // 所有引用都必须按「相对包根」书写，否则会解析到包外 404。
          // 与主管线 vite.lumiscore.config.ts 保持同一套重写规则。
          //
          // legacy 专属：System.import 的 data-src 必须带 `./` 前缀，
          // 否则 SystemJS 当成 bare specifier 直接报 #8（连请求都不发）。
          // 主管线发的是 type="module"，浏览器按 URL 解析 import，无此前缀要求。
          const html = readFileSync(from, 'utf8')
            .replaceAll('../../../assets/', './assets/')
            .replaceAll('../../assets/', './assets/')
            .replaceAll('../../icons/', './icons/')
            .replaceAll('../../fonts/', './fonts/')
            .replaceAll('../../shell-theme.css', './shell-theme.css')
            .replaceAll('../../runtime-notice.js', './runtime-notice.js')
          writeFileSync(join(toDir, 'index.html'), html)
          rmSync(from, { force: true })
        }
      }
      rmSync(join(out, MIRROR), { recursive: true, force: true })
    }
    const rootHtml = join(out, 'deploy', 'index.html')
    if (existsSync(rootHtml)) {
      const html = readFileSync(rootHtml, 'utf8').replaceAll('../assets/', './assets/')
      writeFileSync(join(out, 'index.html'), html)
      rmSync(rootHtml, { force: true })
      rmSync(join(out, 'deploy'), { recursive: true })
    }
    rmSync(join(root, MIRROR), { recursive: true, force: true })
  },
})

// legacy 管线用的是 SystemJS（renderModernChunks: false），不是原生 ESM。
// 差异点：ESM 的 import 路径由浏览器按【chunk 文件自身所在目录】解析，
// 而 SystemJS 的 System.register 依赖列表里写的是构建期算出的相对路径
// （如 `../../i18n-legacy-xxx.js`）——它相对 chunk 所在目录 assets/pages/<step>/
// 解析，但那些共享 chunk 实际躺在包根 assets/ 下，于是 SystemJS 报 #8（模块找不到）。
//
// 主管线不受影响是因为它发的是 type="module"，浏览器按文件位置解析 import，
// `../../xxx` 恰好解析到 assets/xxx，是对的。
//
// 修法：把 chunk 依赖声明里的 `../../` 前缀剥掉，让 SystemJS 相对【包根】解析
// （SystemJS 的 baseURL 由页面 <base href="../../"> 决定，即包根）。
const fixSystemJsDeps = (): Plugin => ({
  name: 'lumiscore-fix-systemjs-deps',
  apply: 'build',
  closeBundle() {
    const out = join(process.cwd(), OUT)
    const assets = join(out, 'assets')
    if (!existsSync(assets)) return
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name)
        if (entry.isDirectory()) walk(p)
        else if (entry.name.endsWith('.js')) {
          const src = readFileSync(p, 'utf8')
          // SystemJS 的依赖名必须是「带 ./ 或 ../ 前缀的相对路径」或完整 URL；
          // 裸名（foo.js）会被当成 bare specifier，SystemJS 直接报 #8 且不发请求。
          //
          // chunk 内依赖由 Vite 按【chunk 文件自身所在目录】算出（如
          // assets/pages/<step>/ 里写 `../../i18n-legacy-x.js`），SystemJS 解析时
          // 以【当前模块 URL】为基准，两者恰好一致 —— 主管线发的是原生 ESM，
          // 浏览器按文件位置解析 import，行为一致，故两条管线都无需改写。
          // 这里只做一件事：把裸名补成 ./ 开头（相对当前模块 URL 解析）。
          const fixed = src.replace(
            /(System\.register\(\[[^\]]*?\])/g,
            (block: string) =>
              block.replace(/`([A-Za-z0-9_@.\/-]+\.js)`/g, (_m, dep: string) =>
                dep.startsWith('.') ? `\`${dep}\`` : `\`./${dep}\``,
              ),
          )
          if (fixed !== src) writeFileSync(p, fixed)
        }
      }
    }
    walk(assets)
  },
})

export default defineConfig({
  base: './',
  publicDir: 'deploy/public',
  plugins: [
    injectBase(),
    flowMirror(process.cwd()),
    legacy({
      // 只产 legacy chunk：页面上不再有 type="module" 脚本，也就没有 import.meta.resolve 探测。
      renderModernChunks: false,
      // 降级 chunk：老 Android WebView / 旧 Safari 也能跑
      targets: ['chrome >= 49', 'ios >= 10', 'ie >= 11'],
      additionalLegacyPolyfills: ['regenerator-runtime/runtime'],
    }),
    fixSystemJsDeps(),
  ],
  resolve: {
    alias: { events: 'events' },
  },
  build: {
    outDir: OUT,
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2015',
    // import map 是 Vite 8 的实验特性（依赖 import.meta.resolve），老内核没有该 API，强制关掉。
    chunkImportMap: false,
    rollupOptions: {
      input: {
        root: 'deploy/index.html',
        ...Object.fromEntries(
          STEPS.map((step) => [
            `pages/${step}/index`,
            `${MIRROR}/pages/${step}/index.html`,
          ]),
        ),
      },
      output: {
        manualChunks(id: string) {
          if (id.includes('node_modules/pixi.js')) return 'pixi'
        },
      },
    },
  },
})
