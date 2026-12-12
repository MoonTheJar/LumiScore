/**
 * Vite plugin: 修正 webmscore 内存初始化镜像的文件名，并允许注入已下载的文件字节。
 *
 * 【为什么需要改名】
 * 上游 webmscore@1.2.1 的 npm 包只发布 `webmscore.lib.mem.wasm`，但
 * `webmscore/src/index.js` 依赖的 glue（`webmscore/webmscore.lib.js`）里
 * 写死的是**旧名** `webmscore.lib.js.mem`：
 *
 *   var memoryInitializer="webmscore.lib.js.mem";
 *
 * 上游 compile 脚本早已 `mv webmscore.lib.js.mem webmscore.lib.mem.wasm` 改名，
 * 于是「按旧名请求」与「实际发布名」对不上。仓库过去靠复制一份 4MB 别名兜住，
 * 但那份副本的后缀 `.mem` 不在 B站 TOY 的后缀白名单内 → 线上 CDN 直接丢弃它 →
 * 引擎报 "could not load memory initializer" 永远起不来。
 *
 * 这里把 glue 里的旧名改成上游自己的新名：一个文件、名字与上游一致、后缀在
 * 白名单内，dev / 构建 / TOY 三处通吃（且省掉 4MB 重复文件）。
 *
 * 【为什么要加预加载钩子】
 * 资源管理器允许用户把三个文件下载到 IndexedDB。要让这份离线副本真正生效，
 * glue 必须能在发请求前拿到 wasm 本体与内存镜像；否则「已下载」只是一份
 * 占空间的备份。这里在每次 glue 工厂执行时读取本次传入的 `Module.lumiEngineBytes`：
 *   - wasmBinary：跳过 webmscore.lib.wasm 的网络请求；
 *   - memoryInitializerRequest：用 Blob URL 承载内存镜像，沿用 Emscripten 自带的
 *     request 分支把字节写进堆；
 *   - getPreloadedPackage：拦截 webmscore.lib.data（字体资源包）的 XHR。
 *
 * 改不到就构建失败，不静默产出坏包——上游改名后必须重新核对。
 */
import type { Plugin } from 'vite'

const OLD_NAME = 'webmscore.lib.js.mem'
const NEW_NAME = 'webmscore.lib.mem.wasm'

/** 只在 webmscore 的 glue 上动手，别误伤同名子串（dev 下 id 可能带 ?v= 查询串） */
const GLUE_RE = /webmscore[\\/]webmscore\.lib\.js(\?.*)?$/

const PRELOAD_HOOK = `
/* lumiscore-engine-preload: 使用资源管理器下载的离线字节，缺省字段仍走网络。 */
var __lumiEngineBytes = Module["lumiEngineBytes"];
if (__lumiEngineBytes) {
  if (__lumiEngineBytes.wasmBinary) Module["wasmBinary"] = __lumiEngineBytes.wasmBinary;
  if (__lumiEngineBytes.memBlobUrl) {
    var __lumiMemRequest = new XMLHttpRequest();
    __lumiMemRequest.open("GET", __lumiEngineBytes.memBlobUrl, true);
    __lumiMemRequest.responseType = "arraybuffer";
    Module["memoryInitializerRequest"] = __lumiMemRequest;
    __lumiMemRequest.send();
  }
  if (__lumiEngineBytes.data) {
    Module["getPreloadedPackage"] = function () { return __lumiEngineBytes.data; };
  }
}
`

export default function webmscoreMemNamePlugin(): Plugin {
  let patched = false
  return {
    name: 'lumiscore-webmscore-mem-name',
    enforce: 'pre',
    apply: () => true,
    transform(code, id) {
      if (!GLUE_RE.test(id)) return null
      let next = code
      if (next.includes(OLD_NAME)) {
        next = next.split(OLD_NAME).join(NEW_NAME)
        patched = true
      }
      if (!next.includes('lumiscore-engine-preload')) {
        // glue 的外层是 `function(Module) { Module = Module || {}; ...`，
        // 在第一个 `Module = Module || {};` 之后插入，确保 Module 已存在。
        const anchor = /Module\s*=\s*Module\s*\|\|\s*\{\}\s*;/
        if (!anchor.test(next)) {
          throw new Error('webmscore 预加载钩子注入失败：找不到 Module 初始化位置。')
        }
        next = next.replace(anchor, (m) => `${m}\n${PRELOAD_HOOK}`)
      }
      return next === code ? null : { code: next, map: null }
    },
    buildEnd() {
      if (!patched) {
        throw new Error(
          `webmscore 内存初始化镜像改名失败：未在 glue 里找到 "${OLD_NAME}"。` +
            `上游 webmscore 若改了 memoryInitializer 的文件名，需同步更新本插件与` +
            `src/shared/engine-source.ts 的 ENGINE_FILES。`,
        )
      }
    },
  }
}
