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
import { rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const STEPS = ['import', '2dpreview', 'link2d', '3dconfig', '3dpreview', 'bench'] as const
const MIRROR = '.lumiscore-entry-legacy'
const OUT = 'lumiscore-legacy'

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
          const html = readFileSync(from, 'utf8').replaceAll('../../../', '../../')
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

export default defineConfig({
  base: './',
  publicDir: 'deploy/public',
  plugins: [
    flowMirror(process.cwd()),
    legacy({
      // 降级 chunk：老 Android WebView / 旧 Safari 也能跑
      targets: ['chrome >= 49', 'ios >= 10', 'ie >= 11'],
      additionalLegacyPolyfills: ['regenerator-runtime/runtime'],
      // 关键：插件会用 modernTargets 覆盖 build.target，且映射到 esbuild 目标。
      // 'ie 11' 会被映射成 esbuild 不认的目标、实际不降级；'chrome 49' 能真正
      // 把 ?. / ?? / async 等 ES2017+ 语法降下来，现代 chunk 稳定停在 es2015 级。
      modernTargets: 'chrome 49',
    }),
  ],
  resolve: {
    alias: { events: 'events' },
  },
  build: {
    outDir: OUT,
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2015',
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
