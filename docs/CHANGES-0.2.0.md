# 星跃谱 LumiScore 0.2.0 改动清单

> 日期：2026-12-18；2026-12-25 补充导入、启动外壳与第五页特效修复；2026-12-26 补充音色加载、播控三分类、预设冻结与视频导出降级提示，并完成发布整理。  
> 范围：本清单记录 **0.2.0 相对 0.1.9 的本轮增量**，主题为倚音/装饰音的识别、自动连线、端点时间、AI 数据交换与第五页播放，以及后续核实的拍号切换导入阻塞、hash 外壳加载遮罩和圆晕并发/性能问题；不重复罗列 0.1.9 的既有功能。

## 2026-12-25 追加修复

| 改动 | 为什么 |
|---|---|
| 第五页圆晕不再用 `eventId % 8` 覆盖固定槽位；保留特效窗口内的全部撞击事件，渲染池按实际并发量扩容并复用，`slot` 仅作紧凑渲染序号。 | 修复同刻和弦或密集经过句发生哈希碰撞时，前一个圆晕尚未结束就被新事件替换、个别和弦只看到一个圆晕的问题。每个事件仍按自己的 `ringDur` 和年龄衰减，seek/回拖由确定性状态重建。 |
| 圆晕平面按当前半径、线宽和高斯可见尾部逐帧收缩；`r0` 随谱线间距更新，保留着色器最小带宽的覆盖余量。 | 旧实现所有环都使用 20 个谱线间距的大平面，早期小环也产生大量透明/discard 片元；收缩包围范围可减少无效填充，同时避免大扩散/窄线宽裁边。 |
| 旧工程的倚音补边改为每路径一次性、随 `lumiscore.links` 保存 `graceEdgesMigrated`；AI 返回和 ZIP 工程导入视为明确最终结果。 | 避免 AI replace 或工程包中刻意未保留的边在下次进入第三页时被再次补回；`removed` 中的明确删除仍不会复活。 |
| 外壳就绪轮询校验当前 iframe 的目标步骤 URL，切页重新武装当前导航代的看门狗，旧文档 `load/topbar/ready` 不能隐藏新步骤遮罩；计时不再被旧 `load` 清零。 | 修复切页时旧文档尚未卸载会提前隐藏新页遮罩，以及引入导航代次后旧回调使新页轮询停摆的边界问题。 |
| 分谱表 `<time number="N">` 只记录该谱表拍号，不覆盖全局 `expected` 或拉长其他谱表的整小节休止；新增回归。 | 修复仅谱表 2 声明 9/8 时，谱表 2 的 4/4 整小节休止被归一化成 4.5 拍并误报溢出。 |
| 场景预设导入拒绝 `__proto__/prototype/constructor`，递归校验 `base` 对象/标量类型、绑定路径和 `to` 映射；颜色预设允许引用已声明的调色板 ID。 | 防止恶意预设原型污染、`mat:null` 等错误数据导致第五页崩溃，以及合法调色板 ID 被误拒。材质颜色的 `number|null` 合法可空值继续保留。 |
| 预设控件修改 `trailPct` 时同步 `lumiscore.trailPct` 并标记工程场景未保存；预设本地存储失败会明确提示。 | 修复预设里拖尾长度变化后，刷新又被旧独立存储覆盖，以及工程 ZIP 中两份拖尾值冲突。 |
| 火花关闭时跳过 360 粒子数组清零和 position/color GPU 缓冲上传；撞击事件继续通过二分查找只扫描活跃窗口。 | 减少默认关闭火花时的每帧 CPU/带宽开销；不改变开启火花后的确定性状态。 |

## 2026-12-24 追加修复

| 改动 | 为什么 |
|---|---|
| ScoreGate 在小节起始拍号变化时立即更新当前 `expected`，不再让整小节休止沿用前一小节长度；新增 9/8 → 4/4 + 整小节休止 + `backup` 回归。 | 修复 FOREVER `.mscz` 第 103 小节被误报“声部 5 / 谱表 2 超出半拍”：旧拍号 9/8 的 4.5 拍被用于新 4/4 小节休止，`backup` 后留下 0.5 拍偏移。实际转换、MIDI、ZIP 和中文名均正常。修复后该文件完成 Verovio 渲染，共 137 小节、2777 个音符，并生成 XML/MIDI。 |
| hash 外壳首次渲染即启动加载看门狗，不再只依赖 iframe `load`；内层装配完成经 `__lumiReady()` 主动发送就绪消息，外层保留同源轮询、15 秒重试和切页重置；隐藏时增加 `visibility:hidden`。 | 线上旧版在 `load` 事件丢失时不会启动轮询，内层已完整显示但“正在载入”永久不消失；另修复首次隐藏后计时器 ID 未清零，导致后续切页可能无法重新武装的问题。 |
| 更正 ScoreGate 适配器“内核一字未改”的过时注释。 | 记录当前仅保留有回归覆盖的本地修复，避免后续升级内核时误覆盖。 |

## 问题背景

此前单倚音常见“进入倚音后无法继续到主音”，复倚音可能出现内部断链、整组没有端点或不生成球轨。排查确认不是 Verovio 没有渲染倚音，也不是音符 ID 在 SVG 中丢失，而是几层规则叠加：

1. 自动图虽然生成部分倚音边，但第三页随后把所有同 `measure/onset` 的边一律删除；倚音不占正常时值，常与主音共用拍位。
2. 第三页和第五页的 MIDI 对齐集合排除倚音；当普通主音全部匹配 MIDI 时，旧的 timemap 兜底条件不会成立，倚音因此缺少秒级时间，端点扫描直接跳过。
3. 手动连线、最终方向校验和 AI 导入对“同刻边”的定义不一致，且 AI 导出/导入把倚音排除在可连接端点之外。
4. 测试台时期已有 `graceRole/graceMainId/graceOrder` 基础模型，但移植到主项目后缺少后续的步骤分组、和弦成员区分及各页面统一消费规则。

## 结构识别与自动连线

| 改动 | 为什么 |
|---|---|
| 在 `XmlHead` 中保留并完善 `graceRole`、`graceMainId`、`graceOrder`，新增 `graceGroup` 与 `chordRootId`。 | 区分“哪个连续倚音段、第几个装饰步骤、依附哪个主音、属于哪个主音和弦”，不再只凭 `grace` 布尔值处理。 |
| `graceOrder` 改为装饰步骤号：普通复倚音逐音递增；同一步骤的 `<chord/>` 成员共享步骤号。 | 避免把和弦式倚音的同时发声成员误当成相邻装饰音串联。 |
| 后倚音的 `graceMainId` 回溯到主音和弦的基础音；`chordRootId` 记录每个和弦成员所属的根音。 | 主音为和弦时，依赖关系不会错误绑定到 XML 文档中的最后一个副音；跨谱表/声部的明确依附也不会被误拒或扩大到其他同拍位和弦。 |
| 自动图按“倚音步骤”组织端口：前倚音/夹心倚音逐级连接，最后一步接入主音和弦；后倚音按 `graceMainId` 挂回各自的主音，再逐级向后。 | 覆盖单倚音、复倚音、和弦式倚音、复倚音中夹和弦、主音和弦和多后倚音等组合，减少孤立端点与错误合并。 |
| 同拍位过滤改为 `isAllowedSameOnsetEdge()` / `isBlockedSameOnsetEdge()` 统一判定。 | 只放行有结构依据的倚音步骤边；普通同刻和弦、同一倚音步骤内的和弦成员、无步骤依据的外部同刻边仍然禁止。 |
| 新增 `isForwardStructuralEdge()`，供 AI 等结构数据判断跨小节、正常拍位和合法倚音同拍位的先后关系。 | 结构方向不再简单等价于 `onset` 数值大小；普通音符倒流仍被拒绝。 |

## 端点、时间与手动操作

| 改动 | 为什么 |
|---|---|
| `isLinkableHead()` 统一第三页端点扫描、MIDI 对齐候选和 AI 导出资格：有 ID、有音高、非休止、非 tie 延续的倚音可以作为独立端点。 | 不再出现“自动图有节点，但覆盖层不创建端点”的半失效状态。 |
| 第三页只要发现倚音缺少时间，就读取 Verovio timemap 补齐；普通主音仍优先使用逐头 MIDI 对齐，已有时间不被覆盖。 | 修复“普通主音全部命中 MIDI 后，反而不执行 timemap 兜底”的回归条件；不改变普通主音的权威时间源。 |
| 新增 `normalizeGraceTimes()`：真实且顺序正确的 timemap 时间原样保留；缺失、相同、倒流或与主音完全同刻时，按装饰步骤和相邻主音生成细微有序间隔。 | 保证复倚音有先后顺序，同时让同一步骤的和弦成员共享时间，不被错误琶音化。普通主音时间不被改写。 |
| 手动连线、第三页问题检查和最终路径校验仅对“XML 同拍位且结构合法的倚音边”放宽同刻/等时限制。 | 可以手动连接合法装饰步骤，但不会赦免普通 MIDI 时间倒流或随意跨声部同刻连接。 |
| 旧工程首次进入第三页时，将新图中缺失的合法倚音自动边补入现有路径；每条路径用 `graceEdgesMigrated` 记录一次性迁移完成。 | 不必清空整个工程或重新排版即可修复旧存档；`removed` 仍生效，用户明确删除的边不会复活，手动边、锚点和其他自动边不被整份覆盖；AI/工程导入的明确结果不会被重复改写。 |

## AI 数据交换

| 改动 | 为什么 |
|---|---|
| AI 导出的每个符头新增 `chordRootId`、`grace`、`graceRole`、`graceMainId`、`graceOrder`、`graceGroup`，倚音标记为 `endpoint: true`。 | 外部工具可以依据真实装饰结构修改连线，而不是只看到相同的 `measure/onset`。 |
| AI 导入的 `noteIds/positions` 使用统一端点集合，接受合法倚音 ID 和步骤边。 | 修复“数据里有正确倚音边，却在校验阶段被判为不存在或不可连接”。 |
| AI 校验复用结构向前规则，并同步更新返回给 AI 的修改规范。 | 自动、手动和 AI 对同刻边采用同一口径；普通和弦及同步骤倚音和弦仍不能互连。 |
| `lumiscore-link-ai` 数据格式版本保持 `1`，新增字段均为补充信息；旧数据缺少步骤字段时不会被当作已验证的倚音同刻边批量放行。 | 保持既有 Markdown/JSON 交换流程可用，避免无依据地放宽旧外部数据。 |

## 第五页播放与球轨

| 改动 | 为什么 |
|---|---|
| 第五页复用 `isLinkableHead()` 和 `normalizeGraceTimes()`，并在缺少倚音时间时允许 timemap 只补未绑定节点。 | 第三页保存下来的倚音端点和边不会在第五页因缺少时间再次被跳过。 |
| 倚音不参与针对长延音的横坐标插值覆盖，也不套用普通旋律的横向密度下限。 | 快速装饰音不会被按普通音符间距强行拉宽或延后；普通主音和长延音的既有修正保持不变。 |
| 时间单调化为不同横向位置的装饰步骤保留最小正间隔，同位置的和弦成员仍可同时发声。 | 避免零时长运动段、除零或球在相邻装饰音之间闪烁。 |

## 兼容性与未改动范围

- 不修改原始 MusicXML、MIDI、工程中的音符 ID 或第二页冻结 SVG 数据。
- 不改变既有导入补零策略：缺少 `<duration>` 的装饰音仍由原自动矫正补 `0`；已写非零时长的情况仍按原校验和用户确认流程处理。
- 不新增需要持久化的全局偏好字段，不改变 `lumiscore.links` 的 v5 基本结构；ZIP 仍是原格式，仅在导入旧连线数据时补写可选的 `graceEdgesMigrated` 完成标记。
- 普通主音的 MIDI 逐头对齐、原始演奏 MIDI 矫正、普通和弦过滤、手动锚点及播放时钟原则保持原逻辑。
- 旧 AI 数据可以继续导入；但缺少 `graceOrder/graceGroup` 等依据的同刻倚音边不会仅因 `grace=true` 被放行，建议使用 0.2.0 重新导出的完整数据包。

## 回归与实测

- `auto-links.test.ts` 新增/扩展：单倚音、复倚音、和弦式倚音、复倚音中的和弦副音、后倚音、跨声部主音和弦、普通和弦拦截、真实/缺失/同刻时间整理。
- `link-ai.test.ts` 新增：合法复倚音 AI 边可导入，同步骤倚音和弦与普通同刻和弦仍被拒绝。
- `midiAlign.test.ts` 补齐新增结构字段，原有逐头对齐测试继续通过。
- 真实谱例 `symbols.xml` 的 56 个倚音、63 条相关自动边经过扫描：没有边再被同刻过滤误删，也没有生成同步骤和弦成员互连。
- Chromium 最小综合谱实测：10 个符头全部创建第三页端点；`g1→g2`、`g1c→g2`、`g2→n1/n1c`、`n4→p1` 均存在；普通和弦副音没有互连。
- 第五页实测：`g1/g1c=0.44s`、`g2=0.47s`、主音 `n1=1s`、末尾后倚音 `p1=4.04s`，生成完整音符运动段，无页面运行错误。
- 旧存档实测：清空 `auto` 后，合法的 `g1→g2` 会补回；`removed` 中的 `g2→n1` 不会复活。
- 最终验证（2026-12-26）：TypeScript 类型检查通过；36 个测试文件、247 项单元测试全部通过；7 条 Playwright E2E 全部通过；`npm run build:pages` 与 `npm run build:lumiscore` 成功。构建仅保留原有的大 chunk 与运行时资源路径警告。
- 真实 FOREVER `.mscz` 已在生产包完成导入、确认安全修正、第二页、第三页连线与第五页：121 条小节线、2401 个 SVG 符头（第五页 2777 个 3D 符头）、2 条路径、2943 条自动边，无页面异常。AMD 860M / D3D11、1440×900 下第五页约 27–29 FPS；五个时间轴采样点的活跃圆晕分别为 11、10、18、12、9，验证超过旧 8 槽的并发。小型 8/20 同拍位和弦谱另完成圆晕到期、seek/回拖和下一组和弦检查；4 套内置预设及拖尾持久化通过浏览器检查。该帧率仅代表本次测试机与测试场景，不是所有设备的保证；真实 B 站跨域宿主仍需发布后做线上确认。

## 版本与文件范围

版本统一为 `0.2.0`：

- `package.json`、`package-lock.json`
- `src/shell/shell.ts`
- `src/shell/i18n.ts`（中英文 `app.version`）
- `README.md` 当前版入口与中英文摘要
- `.gitignore` 允许跟踪本清单

本轮核心源码：

- 倚音结构与连线：`src/shared/auto-links.ts`、`src/shared/link-ai.ts`、`src/link2d/main.ts`、`src/score/midiAlign.test.ts`
- 校验内核：`src/shared/kernel/measure-core.js`、`src/shared/score-gate.ts`
- 启动外壳：`src/router/main.ts`、`deploy/index.html`
- 圆晕内核：`src/engine/kernel/derive.ts`、`src/engine/kernel/ring-metrics.ts`
- 音色与播控：`src/3dpreview/sound-tasks.ts`、`src/3dpreview/smplr-soundfont.ts`、`src/3dpreview/instruments.ts`、`src/3dpreview/player.ts`、`src/shell/tracks.ts`
- 预设与导出：`src/shared/scene-presets.ts`、`src/shared/scene-presets/*.json`、`src/3dpreview/video-export-plan.ts`、`src/3dpreview/VideoExporter.ts`、`src/3dpreview/export-modal.ts`
- 材质与工程包：`src/3dpreview/materials3d.ts`、`src/shell/project-import.ts`、`src/shell/project-state.ts`、`src/shared/track-prefs.ts`
- 新增回归：`src/shared/auto-links.test.ts`、`src/shared/link-ai.test.ts`、`src/shared/scene-presets.test.ts`、`src/shared/track-prefs.test.ts`、`src/engine/kernel/ring-metrics.test.ts`、`src/engine/kernel/derive.test.ts`、`src/router/main.test.ts`、`src/3dpreview/materials3d.test.ts`、`src/3dpreview/sound-tasks.test.ts`、`src/3dpreview/video-export-plan.test.ts`

## 音色加载 / 切换与播控三分类

- **音色切换不生效 / 慢任务覆盖新选择**：
  - 抽出纯逻辑调度器 `src/3dpreview/sound-tasks.ts`（`SoundTaskRunner`），每轨递增序号实现 latest-wins：慢旧任务晚完成只销毁自身实例，绝不覆盖当前音色、不回写进度；连续快速切换只生效最后一次。
  - `instruments.ts` 修复鼓轨 / 拨弦轨在 `force` 判断前被硬编码成合成器导致选择完全无效的问题；显式选择在线音色 / 钢琴采样失败时向上抛错，不再静默回退后仍显示目标音色名。
  - 加载失败保留当前发声音色，按钮下方就地显示「未生效 · 点击重试」并提供重试入口；旧实例热替换时先 `releaseAll` 再延迟释放，避免爆音。
- **加载与进度提示**：
  - `player.ts` 接入 `onDetail` 分阶段回调（`download` / `decode` / `activate`），`tracks.ts` 在音色按钮下方显示实时下载百分比（含排队态）、解码进度（已解码数/总数）与细进度条，并订阅 `player.onTrackSound` 只局部刷新对应按钮，不重建面板、不打断已打开的下拉。
  - 下拉列出全部 GM 128 音色（16 族分组），未下载项带 `↓` 标识与自动下载提示；修复按钮初次挂载前 `isConnected` 为 false 导致初始标签不绘制的问题。
- **音色加载提速与跨页一致性**：
  - `smplr-soundfont.ts` 去掉 15 秒硬超时判死；基于 smplr 官方 `Instrument` 插件接口实现 L1 `AudioBuffer` + preset 缓存与同音色并发解码任务共享、L2 跨页共享 PCM 缓存（同源挂 `window.top`，上限 256MB LRU），跨页重建免 `decodeAudioData`；已下载音色直接读 IndexedDB，未下载统一走资源管理器队列下载与落库。
  - `player.load` 先用本地合成器占位立即进入 `ready`（不阻塞乐谱与下一步），目标在线音色后台按 4 路并发热替换，保留原音量 / 静音 / gain。
  - 曲名改名时自动迁移并字段级合并 `lumiscore.trackPrefs.<曲名>`（`migrateTrackPrefsName`）；工程包未携带 `trackPrefs` 时清除同名本机旧偏好，防止串音色。
- **播控 UI 三分类**（`shell.ts` / `shell.css` / `i18n.ts`）：与第五页工具 `.sp-objtab` 同款顶按钮——① 音色（原音轨面板，默认选中）② 混音器（留白写「敬请期待」）③ 播放设置（播放源 / 跳转步长）；中英文文案同步补齐。
- **验证范围**：`tsc --noEmit` 通过；`sound-tasks.test.ts`、`track-prefs.test.ts`、`project-state.test.ts` 在 `--pool=vmThreads` 下 11 项全过。Playwright Chromium 在第三页实测：三分类顺序与切换、混音器留白、全量 132 项下拉与 `↓` 标记、慢速下载出现 `下载音色 x%` 进度并落盘持久化、同音色第二轨约 110ms 生效且 0 次新增网络请求、404 失败出现重试按钮且网络恢复后重试成功、慢任务未完成时切合成器最终保持合成器、刷新后音色偏好恢复，全程 0 页面 JS 异常。

## 复核报告 5 项修复

- **谱表拍号跨 staff/声部继承误阻断**（`src/shared/kernel/measure-core.js`）：全局拍号与谱表专用拍号（`<time number="...">`）分开记录，按谱表跨小节继承；谱表专用拍号不再覆盖整行拍号、不再跨声部借用、不再把整行长度断言套到所有声部，长度不一致时转 `STAFF_TIME_DIFFERS` 人工确认而非 `OVERFLOW` 阻断。`score-gate.test.ts` 新增 3 项回归（不泄漏到下一小节、左手 9/8 持续生效、分谱不借用他人谱表拍号）。
- **跨源 iframe 合法 ready 被误拒**（`src/router/main.ts`）：跨源 iframe 的 `contentDocument` 在浏览器里返回 `null`（而非抛异常），原 `if (!doc) return false` 把它当成"确认不是目标文档"从而拒绝 ready。现改为返回 `null`（无法判断），由 ready 消息按来源窗口 + 步骤确认。`router/main.test.ts` 参数化覆盖"抛错"和"为 null"两种跨源形态。
- **`mat.*.preset: null` 导致第五页崩溃**：
  - `src/3dpreview/materials3d.ts`：新增 `isAnyPreset`，`defOf` 对 null/未知/原型键回退 `paper`，材质函数不再读 `undefined.base`。
  - `src/3dpreview/main.ts`：`normalizeSurf` 与 `applySurf` 对 `mat`/`matTune` 做防御性归一化（preset/source/tex/color/inkColor/texScale/rough/metal），并清理 `pathStrs` 非法球材质预设。
  - `src/shared/scene-presets.ts`：预设校验拒绝字符串枚举字段（如 `mat.*.preset`、`source`）为 `null`，仍保留 `number|null` 颜色字段的合法 `null`。
  - 新增 `materials3d.test.ts` 与 `scene-presets.test.ts` 用例。
- **极端圆晕参数裁切**：新增纯函数 `src/engine/kernel/ring-metrics.ts`（`ringMetrics`），按片元丢弃阈值与 shader 最小归一化带宽（0.002）联立求解平面半宽，保证「环半径 + 可见高斯尾部」始终落在平面内；`main.ts` 圆晕渲染改用该函数并钳位 `ringSoft`（1–8）、`ringSpread`、`ringWidth`、`ringWave`，几何与 shader 参数完全一致。新增 `ring-metrics.test.ts`（默认参数全生命周期 + 极端/非法参数不裁切）。
- **极高并发圆晕性能预算**（`src/engine/kernel/derive.ts`）：`RING_MAX_ACTIVE = 64`，超过预算时保留最新（最亮）的 64 个圆晕并重排紧凑槽位，旧环此时已接近寿命末端、alpha 很低。`derive.test.ts` 新增 80 轨同刻撞击裁剪到 64 且保留最新事件的回归。
- **验证**：`tsc --noEmit` 通过；9 个相关测试文件 66 项全过（`ring-metrics`、`derive`、`score-gate`、`scene-presets`、`materials3d`、`router/main`、`sound-tasks`、`track-prefs`、`project-state`）。Playwright 实测第五页注入损坏存档（`mat.*.preset: null`、`source: 'bogus'`、`texScale: -1`、`pathStrs` 非法值）与极端圆晕参数（`ringSpread=8`、`ringWidth=1.5`、`ringSoft=1`、`ringWave=1`）后正常加载并播放 5 秒：材质面板回退为「纸张」，0 页面 JS 异常。

## 第五页预设冻结与视频导出降级提示

- **第五页四个内置场景预设冻结（隐藏且不可用，不删除）**：
  - `src/shared/scene-presets/*.json`（湖畔倒影 / 月色回响 / 青瓷晨光 / 胡桃夜曲）标记 `"frozen": true`，数据与加载代码保留；`scene-presets.ts` 校验并保留 `frozen` 字段（非布尔值拒绝）。
  - `src/3dpreview/main.ts` 的预设列表过滤冻结项：第五页预设栏只保留「自定义」；旧存档里 `lumiscore.preset.active.v1` 指向冻结预设时自动回落自定义；用户导入的预设会去掉 `frozen` 标记，仍可作为自定义预设使用。
  - `scene-presets.test.ts` 新增冻结字段校验与四个内置预设均冻结且数据仍加载的回归。
- **视频导出能力判定与自动降级改用顶栏「设备与性能」口径**：
  - 新增纯逻辑模块 `src/3dpreview/video-export-plan.ts`：设备上限直接读取 `getDevicePolicy()` 的 `exportMaxHeight / exportMaxFps`（与顶栏「设备与性能」显示的导出上限一致，含手动档位、性能模式、自定义上限）；浏览器编码能力按 H.264 level 宏块数/吞吐上限挑选候选 codec（`avc1.640028/640032/640033/640034` 等）并按真实分辨率/帧率探测，不再对所有档位固定探测 Baseline 3.1（`avc1.42001f`）导致 1080p+/60fps 误判。
  - `VideoExporter.ts` 与探测共用同一候选表：按最低够用 level 起试，硬件加速优先、失败再回退软件（`no-preference`）；`pickCodec` 实际记录并使用选中的 `hardwareAcceleration`。
  - 导出弹窗不再按设备策略隐藏或强行改写帧率/画质选项，始终列出全部档位；视频设置中显示顶栏「设备与性能」当前档位与导出上限，所选参数超出时以警告样式说明。
- **导出自动降级明确告知用户，并提供「无视风险，继续原清晰度导出不降级」**：
  - 主流程 `exportVideoFile` 在真正编码前，若参数被设备上限或浏览器编码能力压低，先通过 `onDegrade` 回传降级前后参数与原因；弹窗以确认层明确展示，并提供「接受降级并导出」「无视风险，继续原清晰度导出不降级」「取消」三个选择。
  - 选择无视风险时跳过设备上限与编码探测，按原清晰度/帧率直接导出（`forceCodec`），可能编码失败或耗电/卡顿的风险由用户确认承担；取消、重开弹窗都会正确结束等待。
  - 中英文案同步补齐（`ex.videoDesc / ex.videoNote / ex.videoDevice / ex.videoCapWarn / ex.degrade.* / ex.note.checkParams`），`export-css.ts` 增加降级确认层与警告提示样式。
- **验证**：`tsc --noEmit` 通过；7 个测试文件 65 项全过（新增 `video-export-plan.test.ts` 8 项、`scene-presets.test.ts` 新增 2 项）。Playwright Chromium（1440×900，最小谱）实测：第五页预设栏仅「自定义」且旧 active 存档回落自定义；T2 档选择 4K60 时弹窗提示上限 1080p/30fps，接受降级实际按 1080p/30fps 编码，选择无视风险按 3676×2160/60fps 启动且不增加探测；T5 档模拟浏览器最高仅支持 1080p 时探测日志为 `avc1.640034` 等按 level 候选（非 Baseline 3.1），弹窗给出浏览器编码能力原因；全程 0 页面 JS 异常。
