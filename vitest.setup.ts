// 0.1.9 起主流程不再使用 Solid，原先的 @solidjs/testing-library cleanup
// 已无对应挂载树，依赖也已从 package.json 移除；保留导入会让干净环境
// （CI）因找不到模块而 typecheck 失败。
//
// 当前无需全局测试钩子，保留空文件以维持 vite.config.ts 的 setupFiles 引用。
export {}
