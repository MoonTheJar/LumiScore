// 把 lumiscore 静态包需要的 public 子集同步到 deploy/public。
// 只包含五步骤流程运行时需要、且在平台后缀白名单内的资源：
//   icons(lumiscore 2 个 svg) / fonts(Bravura+Liberation woff2) /
//   webmscore(.data + 2 .wasm + .js.mem 旧名副本) / samples(示例曲 .md，内容为 MusicXML) /
//   instrument-samples/piano(8 个 A/C 基音 mp3 ≈1.2MB，钢琴音色本地兜底采样)
// 不含：samples/*.mid（后缀不允许，仅主站用）、soundfont(.sf3)、
//       主站 favicon png、manifest、sitemap 等。
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const src = resolve(root, 'public')
const dst = resolve(root, 'deploy/public')

const copies = [
  'runtime-notice.js', // 各页内联看门狗用的弹窗组件（缺了首屏报错横幅永远不出）
  'icons/lumiscore-favicon.svg',
  'icons/lumiscore-logo.svg',
  'fonts/Bravura.woff2',
  'fonts/Bravura.ttf', // SMuFL 音乐字形轮廓（text→path 用原字体，非 leland）
  'fonts/Liberation.woff2',
  'fonts/Liberation.ttf', // 3D 文字矢量挤出（opentype.js 解析字体轮廓）
  'fonts/leland.otf', // SMuFL 音乐字形轮廓（VexFlow Leland Text）
  'fonts/noto-7000.ttf', // 中文 7000 子集（3D opentype.js 转 path）
  'fonts/noto-7000.woff2', // 同子集 woff2（2D 页 @font-face CSS 兜底）
  'fonts/woff2.wasm', // fonteditor-core 的 Google WOFF2 解码器（网络字体转轮廓时按需加载）
  'webmscore/webmscore.lib.data',
  'webmscore/webmscore.lib.wasm',
  'webmscore/webmscore.lib.mem.wasm',
  'instrument-samples/piano',
]

// samples 目录只同步 .md（示例曲 MusicXML 数据包），排除 .mid/README 等
const SAMPLES_DST = 'samples'

function copyTree(fromDir, toDir) {
  mkdirSync(toDir, { recursive: true })
  for (const name of readdirSync(fromDir)) {
    const a = join(fromDir, name)
    const b = join(toDir, name)
    if (statSync(a).isDirectory()) copyTree(a, b)
    else cpSync(a, b)
  }
}

rmSync(dst, { recursive: true, force: true })
mkdirSync(dst, { recursive: true })
for (const rel of copies) {
  const a = resolve(src, rel)
  const b = resolve(dst, rel)
  if (statSync(a).isDirectory()) copyTree(a, b)
  else { mkdirSync(dirname(b), { recursive: true }); cpSync(a, b) }
  console.log('copied', rel)
}

// 内存初始化镜像只有一份：webmscore.lib.mem.wasm。
// emscripten 的 glue 原本按旧名 webmscore.lib.js.mem 请求它，而上游 compile 脚本
// 早已把文件改名成 .mem.wasm，两边对不上。仓库过去靠复制一份 4MB 别名兜住，但那份
// 副本的后缀 .mem 不在 B站 TOY 的后缀白名单内 → 线上 CDN 直接丢弃 → 引擎报
// "could not load memory initializer" 永远起不来。
// 现在由 vite-plugin-webmscore-mem 在构建期把 glue 里的旧名改成新名，包里只留
// 一份 .mem.wasm：名字与上游一致、后缀在白名单内，dev/构建/TOY 三处通吃。

// 示例曲：仅 .md（MusicXML 数据包）
const samplesSrc = resolve(src, 'samples')
const samplesOut = resolve(dst, SAMPLES_DST)
if (statSync(samplesSrc).isDirectory()) {
  mkdirSync(samplesOut, { recursive: true })
  for (const name of readdirSync(samplesSrc)) {
    // 仅示例数据包；README 等说明文档不打包
    if (name.toLowerCase() === 'readme.md') continue
    if (!name.toLowerCase().endsWith('.md')) continue
    cpSync(resolve(samplesSrc, name), resolve(samplesOut, name))
    console.log('copied', `${SAMPLES_DST}/${name}`)
  }
}
// 许可证与第三方署名随静态包一起分发；字体、WASM 和采样的许可不能只留在源码仓库。
for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
  const from = resolve(root, file)
  if (existsSync(from)) cpSync(from, resolve(dst, file))
}
const licensesSrc = resolve(root, 'THIRD_PARTY_LICENSES')
if (existsSync(licensesSrc)) copyTree(licensesSrc, resolve(dst, 'THIRD_PARTY_LICENSES'))

console.log('deploy/public synced →', dst)
