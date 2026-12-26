/// <reference types="node" />
// lumiscore 静态托管包专用构建（hash 路由版）：
//   根 index.html 是 hash 路由外壳（#/import … #/3dpreview），全屏 iframe 承载
//   pages/<步骤>/index.html 五个物理页；音色采样走 smplr 在线源（不打包），
//   示例曲为 samples/*.md（MusicXML 数据包）。
//
// 平台约束：根 index.html；整包相对路径（base: './'）可放任意子目录；
//   后缀白名单（无 .map/.mid/.sf3/.webmanifest）→ sourcemap 关闭、public 用子集。
import { defineConfig, type Plugin } from 'vite'
import { rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import webmscoreMemNamePlugin from './vite-plugin-webmscore-mem'

// 主流程 5 步 + 独立测试台页（bench 不进 hash 路由/UI，仅直接 URL 打开 pages/bench/index.html）
const STEPS = ['import', '2dpreview', 'link2d', '3dconfig', '3dpreview', 'bench'] as const
const MIRROR = '.lumiscore-entry'

// 平台官方 Toy SDK：反馈入口的站内跳转（toy.navigate）依赖 window.toy。
// 由 B站自家 CDN 提供，属站内资源（非站外跳转链接），平台要求站内跳转统一走它。
const TOY_SDK_SRC = '//s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js'

// 给每个入口注入固定 <base>：宿主（托管平台）可能吐 /pages/import 这种不带尾斜杠
// 也不补 index.html 的 URL，document.baseURI 会把最后一段当文件名丢掉，基准少算
// 一级 → 所有相对引用（assets chunk / webmscore / icons）多上一级全部 404，页面
// 白屏，任何 JS 内的自纠（pub-root 探针）根本没机会执行 ——「打补丁不生效」的根源。
// <base href> 相对文档真实 URL 解析，无论宿主吐什么形态都指向包根，治本。
const injectBase = (): Plugin => ({
  name: 'lumiscore-inject-base',
  apply: 'build',
  transformIndexHtml: {
    order: 'pre',
    handler(html, ctx) {
      if (/<base\s/i.test(html)) return html
      const isPage = /[\\/]pages[\\/][^\\/]+[\\/]index\.html$/.test(ctx.filename ?? '')
      const base = isPage ? '../../' : './'
      // 托管平台审核不允许包内出现站外链接：2dpreview 的 zeoseven 外链字体
      //（preconnect + 非阻塞 stylesheet）在静态包内移除，本地 NotoSC 子集兜底。
      return html
        .replace(/^.*fonts\.zeoseven\.com.*$(\r?\n)?/gm, '')
        .replace(
          /<head(\s[^>]*)?>/i,
          (m) => `${m}\n    <base href="${base}">\n    <script src="${TOY_SDK_SRC}"></script>`,
        )
    },
  },
})

const flowMirror = (root: string): Plugin => ({
  name: 'lumiscore-flow-mirror',
  apply: 'build',
  buildStart() {
    rmSync(join(root, MIRROR), { recursive: true, force: true })
    for (const step of STEPS) {
      const html = readFileSync(join(root, 'src', step, 'index.html'), 'utf8')
        // 同目录 TS 入口改成项目根绝对路径（镜像目录里没有 main.ts）
        .replace('src="./main.ts"', `src="/src/${step}/main.ts"`)
      const dir = join(root, MIRROR, 'pages', step)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'index.html'), html)
    }
  },
  closeBundle() {
    const out = join(root, 'lumiscore')
    // 五页首帧都请求包根的 ../../shell-theme.css；publicDir 指向 deploy/public，
    // 所以这里单独把令牌副本补到发布包根，避免首帧 404 与样式闪动。
    // 注意：CI 全新检出时 outDir 可能尚未生成，写入前必须先建目录。
    const theme = join(root, 'public', 'shell-theme.css')
    if (existsSync(theme)) {
      mkdirSync(out, { recursive: true })
      writeFileSync(join(out, 'shell-theme.css'), readFileSync(theme))
    }
    // 镜像前缀 .lumiscore-entry/ 去掉：lumiscore/.lumiscore-entry/pages → lumiscore/pages。
    // 镜像深度与最终深度都是两级（pages/<step>），Vite 注入的 ../../assets 引用无需改写。
    const staged = join(out, MIRROR, 'pages')
    if (existsSync(staged)) {
      for (const step of STEPS) {
        const from = join(staged, step, 'index.html')
        const toDir = join(out, 'pages', step)
        mkdirSync(toDir, { recursive: true })
        if (existsSync(from)) {
          // Vite 按镜像三级深度注入 ../../../assets；最终 HTML 位于两级深度
          // pages/<step>。但页面保留了指向包根的 <base href="../../">，因此
          // 所有 HTML URL 都已按包根解析，不能再保留任何相对目录前缀：
          // 正确形式是 assets/...、icons/...、fonts/...、shell-theme.css。
          const html = readFileSync(from, 'utf8')
            .replaceAll('../../../assets/', 'assets/')
            .replaceAll('../../assets/', 'assets/')
            .replaceAll('../../icons/', 'icons/')
            .replaceAll('../../fonts/', 'fonts/')
            .replaceAll('../../shell-theme.css', 'shell-theme.css')
            .replaceAll('../../runtime-notice.js', 'runtime-notice.js')
          writeFileSync(join(toDir, 'index.html'), html)
          rmSync(from, { force: true })
        }
      }
      rmSync(join(out, MIRROR), { recursive: true, force: true })
    }
    // 根入口：deploy/index.html → lumiscore/index.html
    // （注入的资源引用按 deploy/ 一级深度生成 assets/…，移到根后同样有效）
    const rootHtml = join(out, 'deploy', 'index.html')
    if (existsSync(rootHtml)) {
      // 入口原在 deploy/（一级深度），Vite 注入 ../assets/…；移到包根后去掉 ../
      const html = readFileSync(rootHtml, 'utf8').replaceAll('../assets/', 'assets/')
      writeFileSync(join(out, 'index.html'), html)
      rmSync(rootHtml, { force: true })
      rmSync(join(out, 'deploy'), { recursive: true })
    }
    rmSync(join(root, MIRROR), { recursive: true, force: true })
  },
})

export default defineConfig({
  base: './',
  publicDir: 'deploy/public',
  // 平台静态包标记：外壳据此不渲染站外跳转入口（审核要求「包内不得包含站外跳转链接」）
  define: { 'import.meta.env.VITE_LUMISCORE_TOY': '"1"' },
  plugins: [injectBase(), flowMirror(process.cwd()), webmscoreMemNamePlugin()],
  build: {
    outDir: 'lumiscore',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: {
        // 根入口（hash 外壳）：产物由 deploy/index.html → lumiscore/index.html
        root: 'deploy/index.html',
        ...Object.fromEntries(
          STEPS.map((step) => [
            `pages/${step}/index`,
            `${MIRROR}/pages/${step}/index.html`,
          ]),
        ),
      },
      output: {
        // 大依赖单独成块：verovio 与 three 体积最大且被多个页面共用，
        // 拆出来可与页面主包并行下载并跨页面复用缓存。
        manualChunks(id: string) {
          if (id.includes('node_modules/verovio')) return 'verovio'
          if (id.includes('node_modules/three')) return 'three'
        },
      },
    },
  },
})
