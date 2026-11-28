// 测试台（bilibili TOY 51035314058240）专用构建配置。
// 目的：把 hand-written 单页转成真正的构建产物，并用 plugin-legacy
// 产出 es2015 及以下的兼容代码，用于验证老内核 WebView 白屏是否与语法/构建有关。
import { defineConfig } from 'vite'
import legacy from '@vitejs/plugin-legacy'

export default defineConfig({
  root: 'shell-test',
  base: './',
  publicDir: false,
  build: {
    outDir: '../shell-test-dist',
    emptyOutDir: true,
    // 现代 chunk 也压到 es2015，避免 module 能力但语法较新的内核直接报错
    target: 'es2015',
    assetsDir: 'assets',
  },
  plugins: [
    legacy({
      // 降级 chunk 覆盖到更老的浏览器（含旧 Android WebView）
      targets: ['chrome >= 49', 'ios >= 10', 'ie >= 11'],
      additionalLegacyPolyfills: ['regenerator-runtime/runtime'],
      // 关键：插件会用 modernTargets 覆盖 build.target。
      // 这里把「现代 chunk」也压到 es5 级语法，保证老内核即使进了 module 分支
      // 也不会因为箭头函数/可选链等语法直接白屏——这才是本次要验证的变量。
      modernTargets: 'ie 11',
    }),
  ],
})
