# 贡献指南

感谢参与星跃谱 LumiScore。

## 开发准备

- Node.js 22+
- npm
- 先运行 `npm ci`，再运行 `npm run dev`
- 开发入口：`/src/import/index.html`

## 提交前检查

```bash
npm run typecheck
npm test
npm run lint
npm run build:pages
```

涉及导入、自动连线、播放对齐、工程 ZIP 或 SVG 时，请额外提供：

1. 能复现问题的最小 MusicXML / MIDI / 工程包（不要包含版权或个人数据）；
2. 操作步骤与预期结果；
3. 若修改数据契约，附上旧数据兼容方式和回归用例。

`npm run lint` 当前以确定性错误为门禁，既有风格与未使用声明等提示暂不阻断。不要在功能 PR 中做无关的全仓格式化；可只检查自己修改的文件。

## 代码约定

- 不修改原始 XML / MIDI 来实现纯视觉拖动；视觉编辑与乐谱数据必须分离。
- 时间计算以共享 MIDI 事件源和 `midiAlign` 为准，不让 Verovio timemap 静默接管整曲。
- 自动连线使用稳定音符 ID / 轨道键，不依赖易变的数组序号或“数量恰好相等”。
- 跨页数据使用 `lumiscore.*` 键，不要再引入 `midee.*`。
- 工程包新增字段需要考虑旧包读取、校验和 README 说明。
- 用户可见文案同时补中英文。

## E2E（可选）

```bash
npm run build:pages
npx playwright install chromium
npm run test:e2e
```

已有本机 Chromium 时可设置 `PLAYWRIGHT_CHROMIUM_EXECUTABLE` 为浏览器可执行文件路径。

## Issue 与 PR

- Bug：使用 Bug 模板，附浏览器、操作系统、谱例和控制台错误。
- 功能建议：说明使用场景，而不仅是界面位置。
- PR：保持单一目标，列出修改点、验证命令和已知限制。

未经确认不要提交构建产物、大型音色文件、个人乐谱或调试备份目录。
