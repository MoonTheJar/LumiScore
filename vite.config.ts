import { defineConfig } from 'vitest/config'
import apiPlugin from './vite-plugin-api'
import webmscoreMemNamePlugin from './vite-plugin-webmscore-mem'

export default defineConfig({
  plugins: [apiPlugin(), webmscoreMemNamePlugin()],
  // Pre-bundle deps reached only via dynamic `import()` from the export path. Lazy
  // discovery can re-run the dep optimizer while the tab still references old
  // `node_modules/.vite/deps/*` URLs → 504 (Outdated Optimize Dep) + failed dynamic
  // import. Mediabunny → `import('./export/VideoExporter')`；fonteditor-core → woff2 解码。
  optimizeDeps: {
    include: ['mediabunny', 'fonteditor-core'],
    // webmscore 必须排除预打包：它的内存初始化镜像文件名要在构建期改写
    // （vite-plugin-webmscore-mem），而预打包走 esbuild，不经过插件的 transform。
    // 排除后 dev 直接以源码形式提供，改写生效，dev 与构建产物行为一致。
    exclude: ['webmscore'],
  },
  build: {
    // 'hidden' emits .map files next to the .js bundles but omits the
    // `//# sourceMappingURL=` comment, so prod users never download maps and
    // their stack traces stay opaque from devtools. Maps stay in the local
    // build output only; no upload step runs in this pipeline.
    sourcemap: 'hidden',
    rollupOptions: {
      input: {
        // 根 index.html 现在只是开发入口跳转，不作为构建入口；
        // 旧经典应用 src/main.tsx 已删除，不能继续出现在 rollup input。
        '3dpreview': 'src/3dpreview/index.html',
        '2dpreview': 'src/2dpreview/index.html',
        '3dconfig': 'src/3dconfig/index.html',
        'import': 'src/import/index.html',
        'link2d': 'src/link2d/index.html',
      },
    },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    setupFiles: ['./vitest.setup.ts'],
    coverage: {
      // Advisory only — no thresholds yet. `npm run test:coverage` prints a
      // text summary and writes an HTML report to coverage/. Provider is v8
      // (@vitest/coverage-v8) to match the installed vitest major.
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.test.{ts,tsx}',
        'src/test/**',
        'src/**/*.d.ts',
      ],
    },
  },
})
