// legacy 降级包结构校验（CI 门禁）。
//
// 背景：legacy 管线发的是 SystemJS 而非原生 ESM，两类路径坑只在运行时才暴露：
//   1) 子页 HTML 的 System.import data-src 缺 "./" 前缀 → SystemJS 当 bare
//      specifier 解析，直接报 #8（模块找不到，连请求都不发）；
//   2) chunk 内 System.register 依赖写成裸名 → 同上。
// 这两类问题都不会让构建失败，只在浏览器里白屏，所以必须有静态门禁。
//
// 用法：node scripts/verify-legacy-package.mjs [包目录]（默认 lumiscore-legacy）
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const OUT = process.argv[2] ?? 'lumiscore-legacy'
const errors = []

const walk = (dir, out = []) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) walk(p, out)
    else out.push(p)
  }
  return out
}

if (!existsSync(OUT)) {
  console.error(`✗ 降级包不存在：${OUT}（先跑 npm run build:lumiscore-legacy）`)
  process.exit(1)
}

// 1) 子页 HTML：System.import 的 data-src 必须带 ./ 或 ../ 前缀
const pagesDir = join(OUT, 'pages')
if (existsSync(pagesDir)) {
  for (const step of readdirSync(pagesDir, { withFileTypes: true })) {
    if (!step.isDirectory()) continue
    const htmlPath = join(pagesDir, step.name, 'index.html')
    if (!existsSync(htmlPath)) continue
    const html = readFileSync(htmlPath, 'utf8')
    for (const m of html.matchAll(/data-src="([^"]+)"/g)) {
      const src = m[1]
      if (!src.startsWith('./') && !src.startsWith('../')) {
        errors.push(`${relative(OUT, htmlPath)}: System.import data-src="${src}" 缺少 ./ 或 ../ 前缀（SystemJS 会当 bare specifier 报 #8）`)
      }
    }
  }
}

// 2) chunk 内 System.register 依赖：必须是相对路径或完整 URL，不能是裸名
const assetsDir = join(OUT, 'assets')
if (existsSync(assetsDir)) {
  for (const file of walk(assetsDir)) {
    if (!file.endsWith('.js')) continue
    const src = readFileSync(file, 'utf8')
    for (const m of src.matchAll(/System\.register\(\[([^\]]*?)\]/g)) {
      for (const d of m[1].matchAll(/`([^`]+)`/g)) {
        const dep = d[1]
        if (/^(https?:)?\/\//.test(dep)) continue
        if (!dep.startsWith('./') && !dep.startsWith('../')) {
          errors.push(`${relative(OUT, file)}: System.register 依赖 "${dep}" 缺少 ./ 或 ../ 前缀`)
        }
      }
    }
  }
}

// 3) 入口 index.html 必须存在且解压后 < 1MB（平台硬限制）
const entry = join(OUT, 'index.html')
if (!existsSync(entry)) {
  errors.push('入口 index.html 缺失')
} else if (statSync(entry).size > 1024 * 1024) {
  errors.push(`入口 index.html 超过 1MB（${(statSync(entry).size / 1024 / 1024).toFixed(2)}MB），平台会拒收（307000）`)
}

if (errors.length) {
  console.error(`✗ 降级包结构校验失败（${errors.length} 项）：`)
  for (const e of errors) console.error('  - ' + e)
  process.exit(1)
}
console.log(`✓ 降级包结构校验通过：${OUT}`)
