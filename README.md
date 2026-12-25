# 星跃谱 LumiScore

[中文](#星跃谱-lumiscore) · [English](#english)

浏览器中的 3D 乐谱可视化、音符连线与视频导出工具。导入乐谱，检查 2D 谱面，编辑连线与轨迹，再进入 3D 场景调整材质、相机和播放效果。

A browser-based workflow for turning scores into interactive 3D scenes: inspect the notation, connect notes, shape trajectories, and export video, models, SVG outlines or a project archive.

![星跃谱导入页 / LumiScore import page](docs/images/home-dark.png)

[浅色首页截图 / Light homepage screenshot](docs/images/home-light.png) · [第三方许可与署名 / Third-party notices](THIRD_PARTY_NOTICES.md) · [当前版本改动汇总 / Current changes](docs/CHANGES-0.2.0.md) · [0.1.9 改动汇总 / 0.1.9 changes](docs/CHANGES-0.1.9.md) · [0.1.8 改动汇总 / 0.1.8 changes](docs/CHANGES-0.1.8.md)

## 功能

- **导入与校验**：支持 MIDI、MusicXML、MXL、MuseScore `.mscz/.mscx` 和 Guitar Pro 常见格式；显示识别、转换、校验和反复展开日志。结构问题与可修复的小节时值问题分别处理，修改前需要用户确认。
- **2D 谱面检查**：Verovio 排版、缩放、符号拖动、文字修改、字体与字号调整、删除和恢复、排版宽度调整；可导出当前完整乐谱 SVG。
- **音符连线**：按声部、谱表、起音或延音策略自动生成连线，也可手动改边、重连、设置首尾锚点、路径名称与颜色。
- **AI 辅助数据交换**：导出包含音符、路径、锚点和 MusicXML 的 Markdown 数据包，再把外部 AI 工具返回的 Markdown/JSON 拖回第三页；写入前校验并确认，应用本身不内置 AI 服务。
- **轨迹与 3D 场景**：选择轨迹形式后进入第五页；调整小球、拖尾、路径、材质、光照、水面、辉光、相机和音画偏移。
- **导出与工程包**：MP4 视频、GLB/OBJ/STL 模型、SVG 轮廓、工程 ZIP；ZIP 保存乐谱、MIDI、连线、编辑状态、设置和完整性清单，也可按需携带音轨偏好与音色文件。
- **中英文界面**：提供中文和英文文案、明暗主题、响应式布局、命令面板与播放快捷键。

解析、谱面渲染、场景计算和音频合成主要在浏览器本地完成，不需要注册账号。在线音色、Poly Haven 贴图和用户主动请求的网络乐谱会产生相应网络请求；乐谱文件不会仅因本地解析而上传到 LumiScore 服务器。

## 五步工作流

1. **导入**：选择或拖入乐谱，查看校验与修正日志。
2. **2D 检查**：修正视觉文字、位置和排版，导出 SVG 或工程包。
3. **连线**：生成并调整音符之间的路径与首尾连接。
4. **轨迹配置**：选择小球轨迹和相关参数，确认后手动进入 3D 预览。
5. **3D 预览**：调整场景、播放和导出。

## 本地运行

要求 **Node.js 22+** 与 npm。

```bash
npm ci
npm run dev
```

开发入口为 `/src/import/index.html`，根路径会跳转到导入页。

生成部署到 `lumiscore/` 的静态包：

```bash
npm run build:pages
```

完整 TOY 发布包会重新生成示例数据并同步发布资源：

```bash
npm run build:lumiscore
```

## 检查

```bash
npm run typecheck
npm test
npm run lint
npm run build:pages
```

`npm run check` 依次运行类型检查、lint 和单元测试。lint 当前以确定性错误为失败条件，既有 warning/info 仍可能输出。

可选的真实浏览器冒烟测试：

```bash
npx playwright install chromium
npm run build:pages
npm run test:e2e
```

也可通过 `PLAYWRIGHT_CHROMIUM_EXECUTABLE` 指定本机 Chromium。E2E 的静态服务器配置见 `playwright.config.ts`。

## 工程数据说明

- 工程 ZIP 中的 `lumiscore.xml`、`lumiscore.midi`、`id-map.json` 和 `manifest.json` 用于恢复与完整性校验。
- 有 ID 绑定且校验通过的 `score.svg` 才可自动作为冻结谱面；无绑定或绑定不符的包按导入提示处理。
- `score.text.json` 是供外部工具或手工恢复使用的文字 sidecar，不是正常导入的主恢复链路。完整视觉编辑状态由 `project.json` 中的 `lumiscore.symbolEdits` 恢复。
- `measure-core` 与 `score-gate` 校验内核当前随项目提供，计划整理后单独开源；目前没有独立仓库或单独许可证声明。其他自研模块在本项目内随项目源码和构建产物提供。

## 更新日志（0.2.0 当前版）

- 完善倚音/装饰音全链路：区分连续装饰步骤、同步骤和弦成员、前/后/夹心倚音及其主音和弦；自动连线、手动连线、AI 数据导入导出和第五页球轨统一规则，修复单倚音断链、复倚音缺边缺端点，并为缺少时间的倚音补充 timemap/结构顺序时间；旧工程首次进入第三页时补齐合法倚音自动边。
- 重做音色加载与播控：音色切换按最新选择生效（latest-wins），修复鼓轨/拨弦轨选择无效；新增下载百分比、解码进度与失败重试，GM 128 音色分组下拉，L1/L2 缓存与跨页 PCM 共享；播控面板拆分为音色、混音器与播放设置三类。
- 第五页预设与导出：四个内置场景预设冻结保留（默认仅自定义），预设导入增加原型污染与非法材质校验；视频导出按「设备与性能」档位和真实浏览器编码能力判定，发生降级时弹窗说明原因，并可选择无视风险按原清晰度导出。
- 稳定性与性能：圆晕按实际并发扩容复用并逐帧收缩平面，修复同刻和弦圆晕碰撞；修复拍号切换与分谱表拍号校验；hash 外壳加载看门狗、跨源 iframe 就绪判断与加载遮罩修复。
- 版本号统一为 `0.2.0`，补齐回归测试与独立改动清单。

详细改动及原因见 [0.2.0 改动汇总](docs/CHANGES-0.2.0.md)。

## 更新日志（0.1.9 历史版）

0.1.9 包含引擎加载与多源降级、原始 MIDI 逐小节矫正、统一 SVG 导出、3D 相机跟随与球轨、第五页初始化性能等改动。详见 [0.1.9 改动汇总](docs/CHANGES-0.1.9.md)。

## 更新日志（0.1.8 历史版）

- 完成五步流程与旧经典钢琴卷帘应用拆分，更新导入页、外壳、响应式布局和中英文化。
- 加入结构/时值校验与逐项确认、第三页 AI 连线数据交换、第二页统一 SVG 导出。
- 重做第五页 SVG 轮廓导出、三渲二、拖尾材质与球面衔接、选择性 Bloom 和确定性时间轴。
- 加入命令面板、播放快捷键、工程包绑定校验、完整类型检查与最小 Playwright 流程。

详细改动及原因见 [0.1.8 改动汇总](docs/CHANGES-0.1.8.md)。0.1.8 清单保留其记录日期的状态，不代表当前所有文件路径和测试数字。

## 在线体验

- GitHub Pages：<https://moonthejar.github.io/LumiScore/>
- bilibili TOY：<https://www.bilibili.com/toy/lumiscore/index.html>

## 目录

- `src/import`、`src/2dpreview`、`src/link2d`、`src/3dconfig`、`src/3dpreview`：五步流程。
- `src/shared`：预处理、自动连线、校验内核、引擎加载与资源管理、工程包和跨页工具。
- `src/score`：MIDI 事件与音画对齐、原始演奏时间矫正、相机跟随与分裂球诊断。
- `src/engine`：确定性场景状态、帧事务、资源和诊断。
- `src/shell`：外壳、播放条、快捷键、偏好、主题和关于页。
- `public`：示例、字体、WebMscore 与本地兜底采样。
- `e2e`：真实浏览器流程测试。

## 贡献与许可

欢迎 issue 和 PR。提交前请运行相关类型检查与测试；涉及导入、连线、播放或工程包时，请附最小谱例或复现步骤。详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

项目代码按 [GPL-3.0-or-later](LICENSE) 提供。第三方库、字体、采样、贴图和设计参考的作者、许可证与用途见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 及应用内“关于”页。

---

# English

[中文](#星跃谱-lumiscore) · [English](#english)

## Features

- **Import and validation**: MIDI, MusicXML, MXL, MuseScore `.mscz/.mscx`, and common Guitar Pro formats. Conversion, repeat expansion and validation logs stay visible. Structural issues and repairable measure-duration issues are handled separately, and score modifications require confirmation.
- **2D inspection**: Verovio layout, zoom, dragging, text and font edits, deletion/restoration, spacing controls, and full-score SVG export.
- **Note links**: automatic linking by voice/staff and onset/release policy, plus manual edges, reconnects, start/end anchors, path names and colors.
- **Optional AI-assisted exchange**: export a Markdown packet containing heads, paths, anchors and MusicXML, then drop Markdown/JSON returned by an external AI tool back into page 3. Data is validated and confirmed before anything is written. No AI service is built into the application.
- **Trajectories and 3D**: choose a trajectory, then adjust balls, trails, paths, materials, lighting, water, bloom, camera and audio/visual offset.
- **Export and project archives**: MP4 video, GLB/OBJ/STL models, SVG outlines and project ZIPs. ZIPs contain the score, MIDI, links, edits, settings and an integrity manifest; track preferences and soundfont files are optional.
- **Bilingual UI**: Chinese and English, light/dark themes, responsive layouts, a command palette and playback shortcuts.

Parsing, rendering, scene calculation and audio synthesis run mainly in the browser without an account. Online soundfonts, Poly Haven textures and network scores requested by the user still make network requests; importing a local score does not upload it to a LumiScore server merely for parsing.

## Workflow

1. **Import** a score and inspect validation and repair logs.
2. **Inspect in 2D** and adjust text, positions, spacing or SVG export.
3. **Connect notes** automatically or manually and configure path endpoints.
4. **Configure the trajectory**, then continue to 3D manually.
5. **Preview in 3D**, adjust the scene, play and export.

## Development

Requires **Node.js 22+** and npm.

```bash
npm ci
npm run dev
```

The development entry is `/src/import/index.html`; the root redirects there.

Build the static site into `lumiscore/`:

```bash
npm run build:pages
```

Build the complete TOY package, including sample-data regeneration and release asset synchronization:

```bash
npm run build:lumiscore
```

## Checks

```bash
npm run typecheck
npm test
npm run lint
npm run build:pages
```

`npm run check` runs typecheck, lint and unit tests in sequence. Lint fails on deterministic errors; existing warnings/info may still be printed.

Optional browser smoke tests:

```bash
npx playwright install chromium
npm run build:pages
npm run test:e2e
```

Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to use an existing Chromium installation. The test server is configured in `playwright.config.ts`.

## Project data

- Project ZIPs use `lumiscore.xml`, `lumiscore.midi`, `id-map.json` and `manifest.json` for restoration and integrity checks.
- A `score.svg` is automatically reused as the frozen score only when its ID binding passes validation. Follow the import prompt for unbound or mismatched packages.
- `score.text.json` is a sidecar for external tools or manual recovery, not the primary import path. Normal visual edits are restored from `lumiscore.symbolEdits` inside `project.json`.
- The `measure-core` and `score-gate` validation modules are currently bundled with the project and planned for a separate open-source release. No standalone repository or separate license is claimed yet. Other project-developed modules are provided within this repository and its builds.

## 0.2.0 changelog (current)

- Completed the grace-note pipeline: sequential ornament steps are distinguished from simultaneous chord members, with explicit ownership of pre-, post- and bridge-grace groups and their main-note chords. Auto-linking, manual linking, AI import/export and page-5 trajectories share the same rules; broken single-grace links and missing compound-grace edges/endpoints are fixed, and grace notes receive timemap or structurally ordered times. Existing projects receive missing valid grace auto-edges on their first visit to page 3.
- Reworked soundfont loading and playback controls: track sound changes are latest-wins, drum and plucked-string selections are fixed, and download percentage, decode progress and retry are shown. The GM 128 preset list is grouped, L1/L2 and cross-page PCM caches are shared, and playback controls are split into Sound, Mixer and Playback settings.
- Page-5 presets and export: the four built-in scene presets are frozen but retained (custom only by default), and preset import now validates against prototype pollution and invalid material data. Video export follows the Device & Performance tier and real browser codec capability; when quality is reduced, a dialog explains why and allows exporting at the original quality at the user's own risk.
- Stability and performance: ring effects scale and reuse slots by real concurrency with per-frame plane shrinking, fixing simultaneous-chord collisions; time-signature changes and per-staff signatures are validated correctly; the hash-shell loading watchdog, cross-origin iframe readiness check and loading overlay are fixed.
- Unified the version at `0.2.0`, expanded regression coverage and added a standalone change log.

See the [detailed 0.2.0 changes](docs/CHANGES-0.2.0.md) for what changed and why.

## 0.1.9 changelog (historical)

0.1.9 covered the reworked engine loading and mirror fallback, per-measure raw-MIDI correction, unified SVG export, page-5 camera and trajectory changes, and initialisation performance. See the [detailed 0.1.9 changes](docs/CHANGES-0.1.9.md).

## 0.1.8 changelog (historical)

- Completed the five-step workflow and separated it from the legacy piano-roll application; refreshed the import page, shell, responsive layout and bilingual UI.
- Added structural/duration validation with per-item consent, AI-assisted link-data exchange and unified SVG export from page 2.
- Reworked page-5 SVG outlines, toon rendering, shared trail materials and tangent transitions, selective bloom and the deterministic timeline.
- Added the command palette, playback shortcuts, bound project-SVG validation, full typecheck coverage and minimal Playwright flows.

See the [detailed 0.1.8 changes](docs/CHANGES-0.1.8.md). The 0.1.8 log keeps the state as of its record date; its paths, counts and statuses should be read by date.

## Online

- GitHub Pages: <https://moonthejar.github.io/LumiScore/>
- bilibili TOY: <https://www.bilibili.com/toy/lumiscore/index.html>

## Contributing and license

Issues and pull requests are welcome. Run the relevant typecheck and tests before submitting, and include a minimal score or reproduction steps for import, linking, playback or project-package issues. See [CONTRIBUTING.md](CONTRIBUTING.md).

Project code is provided under [GPL-3.0-or-later](LICENSE). Third-party libraries, fonts, samples, textures and design references are credited in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and the in-app About dialog.
