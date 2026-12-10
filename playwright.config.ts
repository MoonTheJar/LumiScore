import { defineConfig } from '@playwright/test'

/**
 * 最小真实流程冒烟。默认假定静态包已构建，由 webServer 启动静态服务器；
 * 不跑重型 3D 场景、音色下载或视频导出。
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:19998',
    viewport: { width: 1440, height: 900 },
    headless: true,
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
      : {},
  },
  webServer: {
    command: 'node scripts/serve-lumiscore.cjs 19998 lumiscore',
    url: 'http://127.0.0.1:19998/pages/import/index.html',
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
})
