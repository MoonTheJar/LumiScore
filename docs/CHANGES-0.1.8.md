# 星跃谱 LumiScore 0.1.8 详细改动汇总

[中文](#中文) · [English](#english)

> 日期：2026-12-09。范围：0.1.7 之后至当前 0.1.8 开发工作区。按最终功能归并改动；同一模块的中间实现和随后撤销的临时状态不重复列为最终功能。本文只记录“改了什么、为什么”。

<a id="中文"></a>
## 中文

### 1. 产品结构与旧应用剥离

| 改动 | 原因 | 主要位置 |
|---|---|---|
| 将产品收敛为“导入 → 2D 检查 → 连线 → 轨迹配置 → 3D 预览”五步流程，第四页确认后手动进入第五页。 | 让乐谱检查、连线和 3D 配置的顺序明确，避免自动跳页打断操作。 | `src/import`、`src/2dpreview`、`src/link2d`、`src/3dconfig`、`src/3dpreview`、`src/router` |
| 删除经典钢琴卷帘、Learn、Loop Station、MIDI 控制器、旧混音与练习模式等已脱离当前产品的源码和入口。 | 避免旧应用与五步流程共享状态、类型和依赖，减小维护面。 | 旧 `src/ui`、`src/learn`、`src/modes`、`src/renderer`、`src/audio`、`src/midi` 等 |
| 将 `VideoExporter` 迁入 `3dpreview`，将流程所需引擎迁入 `src/engine/{frame,kernel,diagnostics,playback}`，保留 `src/score` 与流程共享代码。 | 切断流程页对经典应用目录的跨边界引用，按职责组织代码。 | `src/3dpreview/VideoExporter.ts`、`src/engine`、`src/score` |
| 恢复各入口一次性 `midee.* → lumiscore.*` 偏好迁移，仅在新键不存在时复制，随后删除旧键。 | 让从根入口或具体流程页进入的老用户都能保留已有偏好，同时不新增业务层旧键依赖。 | 根与各流程页 `index.html`、`src/preset-lab/index.html` |
| 重写根页面标题、描述、关键词、Open Graph、Twitter、JSON-LD 与 noscript。 | 使搜索和分享信息对应现有的 3D 乐谱流程，不再宣传已删除的钢琴卷帘和练习功能。 | `index.html` |

### 2. 导入、结构校验与反复展开

| 改动 | 原因 | 主要位置 |
|---|---|---|
| 保留 MIDI、MusicXML、MXL、MuseScore、Guitar Pro 的自动识别与转换，并将识别、矫正、反复、校验日志实时显示在简化后的导入窗。 | 让用户知道当前阶段和具体问题，而不是只看到等待或失败。 | `src/import/main.ts`、`src/shared/import-pipeline.ts`、`src/shared/import-modal.ts` |
| 增加空 part、part 无 measure、全谱无音符、非法 divisions、音符缺少 pitch/rest/unpitched 等非时值结构检查。 | 在进入排版和连线前拦截无法可靠处理的 XML，不把这些检查混入小节总时值算法。 | `src/shared/score-preprocess.ts` |
| 引入 `measure-core` v2.1 与 `score-gate` v1.1，用精确有理数和备份/前进时间线检查小节时值；对缺拍、溢出、弱起和需确认项分别给出修复或审核动作。 | 替代此前把各 voice 直接相加的错误模型，处理和弦、forward、backup、跨谱表声部等 MusicXML 语义。 | `src/shared/kernel`、`src/shared/score-gate.ts` |
| 将校验闸门接入导入管线；安全修复、补休止和审核逐项征求用户同意，每次操作后重新校验，取消则中止且不覆盖当前会话。 | 不替用户静默删音或改变乐谱，同时让可修复问题有明确处理路径。 | `src/shared/import-pipeline.ts`、`src/shared/import-modal.ts`、`src/shell/i18n.ts` |
| 自动补缺失 `<type>`、装饰音零时长和唯一音符 ID；反复展开后重新标 ID，并检查二次矫正的 fatal。 | 保证 Verovio 排版、第三页音符绑定和第五页锚定使用一致且唯一的身份。 | `src/shared/score-preprocess.ts` |
| 反复展开改为只有“长度相同且顺序逐项相同”才跳过；等长但顺序变化的 D.C./D.S. 等情况仍重建小节、清理反复标记和跳转信息。 | 防止仅因展开前后小节数量相等而漏掉曲式线性化。 | `src/shared/score-preprocess.ts` |
| 导入页替换为新的 hero、谱线装饰、拖入卡片、示例乐谱和格式说明；保留外壳步骤导航、真实文件识别与网络乐谱入口。 | 提升首屏产品表达和导入操作清晰度，同时不搬入实验页的模拟类型选择和主题弹层。 | `src/import/index.html`、`src/import/main.ts`、`src/shared/import-modal.css` |
| 导入窗增加“外链音色”快捷开关，并保留资源管理中的完整音色设置。 | 让用户可在导入阶段关闭在线音色请求，同时不取消镜像、轮询等高级选项。 | `src/shared/import-modal.ts`、`src/shared/audio-prefs.ts` |

### 3. 第二页编辑与 SVG 导出

| 改动 | 原因 | 主要位置 |
|---|---|---|
| 重构渐进挂载的重入控制，嵌套的光标刷新只安排后续帧，挂载数为零时退出，并释放异常路径锁。 | 避免补挂小节与光标几何更新相互递归，减少长谱卡顿和栈增长。 | `src/shared/reveal-controller.ts`、`src/2dpreview/main.ts` |
| 每次重新渲染清空旧锁定序号、选择集和组映射；换谱指纹变化时清理旧视觉编辑。 | 防止旧谱的结构锚点和同序号编辑误作用于新谱。 | `src/2dpreview/main.ts` |
| 统一拖动取消与捏合中断处理，取消时恢复原始偏移和 transform，并清理框选、缩放状态。 | 防止系统手势打断后元素停在临时位置或后续指针状态残留。 | `src/2dpreview/main.ts` |
| 增加触屏文字/框选工具；框选时按需补挂右方小节并在结束时重新计算命中。 | 让没有右键的设备也能新增文字、选择多个元素，并覆盖尚未挂载的区域。 | `src/2dpreview/main.ts`、`src/2dpreview/index.html` |
| 自由文字和普通符号的空输入分别处理；新增时空内容不创建记录，编辑已有文字时遵循当前删除/恢复语义。 | 避免空节点、旧文本无法清除和无效存档。 | `src/2dpreview/main.ts` |
| 明确“恢复原状”只清除视觉编辑、自由文字和排版，不删除独立的标题、作者与工程名，并同步确认文案。 | 让重置范围与用户预期一致。 | `src/2dpreview/main.ts`、`src/shell/i18n.ts` |
| 检查 `loadData`、SVG 根、parsererror 和小节节点；失败时停止导出和进入下一页并显示原因。 | 避免排版失败后继续产生空白工程或把错误 SVG 带到下游。 | `src/2dpreview/main.ts` |
| 将第二页导出并入统一导出弹窗，默认乐谱 SVG，可切换工程 ZIP；导出前补挂全部小节、等待布局并处理异步错误。 | 让 SVG 与工程包入口一致，同时保证导出的是完整谱面而非仅已挂载部分。 | `src/shell/project-export.ts`、`src/2dpreview/main.ts` |
| SVG 导出前移除隐藏编辑节点和编辑辅助状态，设置真实宽高；保留用户的视觉修改。 | 避免把选择框、拖动属性和内部索引当成正式乐谱内容。 | `src/2dpreview/main.ts` |
| 加粗、字体、偏移、缩放和自由文字在重排及跨页编辑链路中统一重放。 | 防止刷新、重排或进入第三、五页后丢失已有视觉设置。 | `src/2dpreview/main.ts`、`src/shared/symbol-text.ts` |

### 4. 第三页连线、时间与 AI 数据

| 改动 | 原因 | 主要位置 |
|---|---|---|
| 修正端口配对在 target 覆盖方向上的 S/T 索引，抽取带空端口、重复下标和数量不等防护的配对函数。 | 避免自动连线在拆分/合并分支读取不存在的端点，并让不同数量的声线按音高合理对接。 | `src/shared/auto-links.ts` |
| 第三页改为复用 `alignHeadsToEvents` 逐头绑定 MIDI 时间，仅对未命中的单个符头使用 timemap 或画面插值兜底。 | 避免符头数与事件数稍有差异就整曲退回第二时间源。 | `src/link2d/main.ts`、`src/score/midiAlign.ts` |
| 增加头尾缺失锚点、孤立端点、倒流边和空路径校验；重连、删边后失效缓存及时作废。 | 让断链和连接问题可见，并避免边表缓存导致误判或漏边。 | `src/link2d/main.ts` |
| 支持路径重命名、路径颜色选择和持久化；自动策略、手动边、锚点和 removed 状态分开保存。 | 方便多轨识别和后续维护，同时保留用户对自动结果的修正。 | `src/link2d/main.ts`、`src/3dpreview/colorPicker.ts` |
| 新增 AI 连线数据导出：包含谱面指纹、heads、paths、edges、锚点、策略和完整 MusicXML。 | 让外部 AI 工具能基于真实 ID 和当前路径给出可应用的修改，而不是猜测音符身份。 | `src/shared/link-ai.ts`、`src/link2d/main.ts` |
| 支持拖入 Markdown、JSON 代码块或裸 JSON；先校验指纹、ID、自环、同刻/倒流边、锚点、颜色和路径唯一性，再经确认应用 replace/merge。 | 防止 AI 返回的错误数据直接覆盖工程；校验失败时不改变现有连线。 | `src/shared/link-ai.ts`、`src/link2d/main.ts` |
| 应用 AI 数据后重算锚点、清理失效缓存、持久化并重绘。 | 使返回数据进入现有连线与第五页消费链路。 | `src/link2d/main.ts` |

### 5. 工程包、资源与偏好

| 改动 | 原因 | 主要位置 |
|---|---|---|
| 工程 ZIP v2 分离 XML、MIDI、links、score.svg 与 project.json，加入 manifest 和 SHA-256 校验、ID map、参数及引用 ID 检查。 | 提高工程包完整性和跨机器恢复可靠性，避免大 SVG 内嵌 sessionStorage。 | `src/shell/project-export.ts`、`project-import.ts`、`src/shared/project-integrity.ts`、`id-map.ts` |
| 区分 `score.svg` 的 bound/unbound/mismatch/missing：绑定通过才自动采用，无绑定需在导入弹窗显式选择兼容采用，不匹配始终阻断。 | 防止未校验或配错谱的冻结 SVG 造成画面、坐标和音符身份错位，并统一提示与实际行为。 | `src/shell/project-import.ts`、`project-import-modal.ts`、`src/shared/id-map.ts` |
| 明确 `score.text.json` 仅供外部文字恢复，正常导入仍恢复 `project.json` 内的 `symbolEdits`。 | 避免 sidecar 与完整编辑状态重复应用到已经冻结的 SVG。 | `src/shell/project-export.ts`、`src/shell/project-import.ts` |
| 增加逐轨音色、音量、静音和自定义名称，按谱名保存；工程包可选择携带音轨偏好。 | 让换页、重新打开和换机后的混音设置跟随乐谱。 | `src/shared/track-prefs.ts`、`src/3dpreview/player.ts`、`src/shell/tracks.ts` |
| 音色下载统一走资源管理器队列和 IndexedDB；在线失败时使用本地钢琴采样，再退回合成器。 | 消除第二套音色下载逻辑，并降低网络失败对播放的影响。 | `src/shared/resource-manager.ts`、`src/3dpreview/smplr-soundfont.ts`、`piano-samples.ts`、`instruments.ts` |
| 工程包可选外链重下或打包音色本体；打包时写入 `soundfonts/ATTRIBUTION.txt` 和项目署名。 | 满足 CC BY 3.0 音色再分发署名要求，并让离线工程包可恢复音色。 | `src/shell/project-export.ts`、`src/shared/soundfont-urls.ts` |
| 增加偏好配置集、导入偏好询问、自动保存与自动清理 imported profiles。 | 将本机全局设置与随工程导入的偏好分开，避免覆盖用户日常配置。 | `src/shared/preference-profiles.ts`、`src/shell/project-import.ts` |
| 完善乐谱库、资源管理、设备档位和主题色图鉴；九个主题色支持长按查看介绍。 | 让乐谱、资源、性能和主题入口适应新的五步外壳。 | `src/shared/score-library.ts`、`src/shell/device-center.ts`、`src/shared/theme-atlas.ts`、`src/shell/shell.ts` |

### 6. 第五页渲染、场景与导出

| 改动 | 原因 | 主要位置 |
|---|---|---|
| 将播放推进统一到 MusicTime 播放头，`ScorePlayer` 作为音频执行器；场景使用确定性内核和逻辑帧。 | 消除两套播放子系统和 seek、变速、刷新后的时间漂移。 | `src/engine/playback/PlaybackEngine.ts`、`src/3dpreview/player.ts`、`src/engine/kernel` |
| 第五页无 `pathSvg` 时按 `lumiscore.layout` 的三个排版参数调用 Verovio；有缓存时直接消费已应用编辑的 SVG。 | 修复回退渲染忽略第二页宽度的问题，同时保留跨页视觉编辑。 | `src/3dpreview/main.ts`、`src/shared/symbol-text.ts` |
| 拖尾长度上限提至 500%，按设备档位限制；删除独立拖尾颜色、透明度、强度和跟随开关，拖尾与所属球共享材质。 | 统一球体与拖尾外观，减少重复状态和每帧材质同步。 | `src/3dpreview/main.ts`、`settings-panel.ts`、`src/engine/kernel/types.ts` |
| 拖尾采用固定容量、有效绘制区间、时间窗采样和头部球面切点/法线。 | 降低长谱历史数组开销，并改善球与拖尾连接处的缝隙和深度闪烁。 | `src/engine/kernel/derive.ts`、`src/3dpreview/main.ts` |
| 增加正常/三渲二、透视/正交、轮廓颜色与线宽、色阶控制；三渲二使用临时 Toon 材质并处理缓存、替换、恢复和释放。 | 提供可切换的风格化画面，同时避免修改或误释放原 PBR 材质。 | `src/3dpreview/render-camera.ts`、`toon-materials.ts`、`toon-outline.ts`、`settings-panel.ts` |
| 三渲二下统一停用 Bloom、光晕、火花、圆环和水面等不兼容表现，并在状态写入处再次守卫。 | 防止切换后被下一帧重新打开，或特效与 Toon 画面冲突。 | `src/3dpreview/main.ts`、`settings-panel.ts` |
| Bloom 使用独立发光层和真实符头目标，统一 seek、重建、点亮与主题变化后的层生命周期。 | 避免圆形代理白片、主画面误显示发光层对象和 seek 后旧层累积。 | `src/3dpreview/selectiveBloom.ts`、`src/3dpreview/main.ts` |
| 删除无调用的旧本地播放、火花、圆环和撞击函数，特效统一由内核状态驱动。 | 避免重建和手动摆球产生重复撞击副作用及旧路径干扰。 | `src/3dpreview/main.ts`、`src/engine/kernel/derive.ts` |
| 相机、材质、水面相位、点亮和拖尾接入帧状态、epoch、延迟释放与脏渲染；暂停且画面不变时跳过场景更新。 | 提高 seek、长谱、导出恢复和上下文恢复时的稳定性，减少静止帧 GPU/CPU 工作。 | `src/engine/frame`、`src/3dpreview/main.ts`、`water3d.ts` |
| 新增 SVG 几何提取、共面轮廓、硬边、屏幕多边形和 polygon-clipping 路径联合；导出实际场景分类、颜色、透明度、背景和尺寸。 | 将旧的逐三角面线框导出改为可编辑的轮廓 SVG，并消除球与拖尾接合处的内部线。 | `src/3dpreview/svg-outline-geometry.ts`、`svg-outline-exporter.ts` |
| 统一图片、视频、SVG、模型和预览导出的 UI 冻结、相机裁剪、viewOffset 与 finally 恢复。 | 防止导出时播放条和浮层入镜，以及失败或取消后画面尺寸和相机无法恢复。 | `src/3dpreview/export-ui-freeze.ts`、`aspect-ratio.ts`、`aspect-overlay.ts`、`export-modal.ts`、`main.ts` |
| 视频导出使用 WebCodecs、mediabunny、原子抓帧、编码队列背压和音频跟随混音；GLB 球与拖尾共用导出材质。 | 让导出时间、音频混音和材质与预览一致，并降低帧内存压力。 | `src/3dpreview/VideoExporter.ts`、`main.ts` |
| 增加自定义比例、居中遮罩、比例持久化和合法数值清洗。 | 让预览、裁剪和导出共享同一比例与裁剪矩形。 | `src/3dpreview/aspect-ratio.ts`、`aspect-overlay.ts`、`export-modal.ts` |
| 增加第五页命令与播放快捷键，移除左右方向键的旧轨道移动占用。 | 统一 Space/K、J/L、←/→、M、[ / ] 和 Ctrl 单按切步长等操作，避免与第二页和相机键冲突。 | `src/shell/keyboard.ts`、`command-palette.ts`、`playerbar.ts`、`src/3dpreview/main.ts` |

### 7. 外壳、响应式与可访问交互

| 改动 | 原因 | 主要位置 |
|---|---|---|
| 新增命令注册中心、Ctrl/Cmd+K 命令面板、搜索、键盘选择和焦点恢复；帮助中动态列出全局命令与播放快捷键。 | 为高频操作提供统一入口，并让快捷键可发现。 | `src/shell/keyboard.ts`、`command-palette.ts/.css`、`shell.ts` |
| 播放条增加按可配置步长快退/快进、速度循环、静音和进度文本按需更新；单按 Ctrl 循环切换步长。 | 减少固定秒数与设置不一致，并避免拖动时重复写 DOM。 | `src/shell/playerbar.ts`、`src/shell/i18n.ts` |
| 第二页纯左右方向键滚动交给播放进度，上下方向键保留谱面垂直滚动；Alt+方向键仍微调选中元素。 | 避免同一按键同时滚动乐谱和移动播放头。 | `src/2dpreview/main.ts` |
| 修复移动端底栏控件高度、顶栏重复品牌与多余“下一步”、logo 主题反相、装饰 SVG 溢出和首页彩带分侧配色。 | 消除窄屏和首页的可见回归，保持品牌与主题一致。 | `src/shell/shell.css`、`src/import/index.html`、`src/import/main.ts` |
| 增加设备能力分级、DPR/FPS 策略、原生/自绘控件回退、对话框焦点处理和横屏布局。 | 让不同性能与输入方式的设备使用合适的渲染和控件策略。 | `src/shared/device-capabilities.ts`、`src/shell/device-center.ts`、`ui-mode.ts`、`layout-mode.ts` |
| 修正第三页及取色器在主题、路径选择和弹层中的关闭/目标保留行为。 | 防止编辑路径颜色时取色器丢失目标或确认框重复弹出。 | `src/link2d/main.ts`、`src/3dpreview/colorPicker.ts` |

### 8. 构建、部署、类型与工程化

| 改动 | 原因 | 主要位置 |
|---|---|---|
| 从 Vite 根入口删除已不存在的 `src/main.tsx`，加入第三页等现有 HTML 入口。 | 恢复完整构建，避免构建继续解析已删除的经典应用。 | `vite.config.ts` |
| 静态包搬运到 `pages/<step>/` 后重写资源 URL，并让 `PUB_ROOT` 优先使用 `<base>`，保留无尾斜杠宿主的探针自纠；等待资源根后再初始化 WebMscore。 | 修复子目录和无尾斜杠 URL 下脚本、字体、WASM 与页面跳转 404，以及资源根竞态。 | `vite.lumiscore.config.ts`、`src/shared/pub-root.ts`、`src/import/main.ts` |
| 字体、采样和 WASM URL 统一基于 `PUB_ROOT` 现算；同步 `runtime-notice.js` 和实际存在的字体、采样资源。 | 避免模块顶层缓存错误资源根，并补齐静态包漏文件。 | `src/shared/webfont.ts`、`symbol-text.ts`、`piano-samples.ts`、`scripts/sync-deploy-public.mjs` |
| `tsconfig` 覆盖全部 `src/**/*.ts(x)`、测试、E2E 和 Vite 配置，并修复严格可选属性、类型缺失和测试夹具漂移。 | 让第三页、乐谱对齐、引擎和测试真正进入类型检查，而不是只由 esbuild 转译。 | `tsconfig.json` 及相关源码 |
| 引入 Biome 并清除阻断级 error，保留既有 warning/info；CI 增加类型检查、单元测试和 lint。 | 让代码检查可执行，并在 Pages 构建前拦截类型、测试和确定性 lint 问题。 | `biome.json`、`.github/workflows/pages.yml` |
| 新增 Playwright 配置和最小真实流程测试，覆盖第二页、第三页 AI 数据、第四页停留与 SVG 下载。 | 为核心跨页流程提供可重复的浏览器回归。 | `playwright.config.ts`、`e2e` |
| 更新依赖和安全 overrides，重新生成锁文件并统一 npm 安装配置。 | 保持依赖树可复现，处理传递依赖安全版本和 peer 安装问题。 | `package.json`、`package-lock.json`、`.npmrc` |
| 新增贡献说明、Bug/Feature 模板和 issue config。 | 让复现谱例、检查命令和数据兼容要求有统一入口。 | `CONTRIBUTING.md`、`.github/ISSUE_TEMPLATE` |
| 重写 README、第三方署名和本汇总；完善“关于”页的现用组件、素材、开发工具、设计参考和自研模块状态。 | 使介绍、许可和致谢与当前五步产品及实际资源一致。 | `README.md`、`THIRD_PARTY_NOTICES.md`、`docs/CHANGES-0.1.8.md`、`src/shell/shell.ts`、`i18n.ts` |

---

<a id="english"></a>
## English

### 1. Product structure and separation from the legacy app

| Change | Reason | Locations |
|---|---|---|
| Consolidated the product into Import → 2D inspection → Links → Trajectory setup → 3D preview; page 4 now proceeds manually to page 5. | Keeps inspection, linking and trajectory setup in a clear order without automatic navigation interrupting the user. | `src/import`, `src/2dpreview`, `src/link2d`, `src/3dconfig`, `src/3dpreview`, `src/router` |
| Removed legacy piano-roll, Learn, Loop Station, MIDI-controller, practice and related classic application code and entry points. | Prevented the old application from sharing state, types and dependencies with the five-step workflow and reduced maintenance surface. | Former `src/ui`, `src/learn`, `src/modes`, `src/renderer`, `src/audio`, `src/midi` and others |
| Moved `VideoExporter` into `3dpreview`, placed required engine code under `src/engine/{frame,kernel,diagnostics,playback}`, and retained `src/score` plus workflow-shared modules. | Removed workflow imports from classic application directories and organized code by responsibility. | `src/3dpreview/VideoExporter.ts`, `src/engine`, `src/score` |
| Restored one-time `midee.* → lumiscore.*` preference migration in every entry, copying only missing new keys before removing old ones. | Preserved existing preferences for users entering through either the root or a specific workflow page without adding legacy storage dependencies to business code. | Root and workflow `index.html`, `src/preset-lab/index.html` |
| Rewrote root title, description, keywords, Open Graph, Twitter, JSON-LD and noscript content. | Aligned search and share metadata with the current score workflow instead of removed piano-roll and practice features. | `index.html` |

### 2. Import, structural validation and repeat expansion

| Change | Reason | Locations |
|---|---|---|
| Kept automatic detection/conversion for MIDI, MusicXML, MXL, MuseScore and Guitar Pro, and showed recognition, conversion, validation and repeat-expansion logs in a simplified import dialog. | Made the current stage and concrete problems visible instead of showing only waiting or failure. | `src/import/main.ts`, `src/shared/import-pipeline.ts`, `src/shared/import-modal.ts` |
| Added non-duration structural checks for empty parts, parts without measures, no notes, invalid divisions, and notes lacking pitch/rest/unpitched data. | Intercepted XML that cannot be processed reliably before layout and linking, without mixing these checks into measure-duration accounting. | `src/shared/score-preprocess.ts` |
| Integrated `measure-core` v2.1 and `score-gate` v1.1 using exact rational arithmetic and backup/forward timeline traversal; added actions for missing beats, overflow, pickup measures and review items. | Replaced the previous model that incorrectly summed every voice, accounting for chords, forward, backup and cross-staff voices. | `src/shared/kernel`, `src/shared/score-gate.ts` |
| Connected the gate to the import pipeline. Safe corrections, rests and review decisions are confirmed item by item, with full revalidation after every action; cancellation aborts without replacing the current session. | Avoided silently deleting notes or changing scores and provided an explicit path for repairable problems. | `src/shared/import-pipeline.ts`, `src/shared/import-modal.ts`, `src/shell/i18n.ts` |
| Added missing `<type>` values, zero duration for grace notes and unique note IDs; repeat expansion triggers re-identification and propagates fatal errors from the second correction pass. | Kept consistent, unique identities for Verovio layout, page-3 linking and page-5 note anchoring. | `src/shared/score-preprocess.ts` |
| Repeat expansion now skips only when both measure count and order are identical. Equal-length D.C./D.S. sequences still rebuild measures and clear repeat/jump metadata. | Prevented equal-length but reordered structures from bypassing linearization. | `src/shared/score-preprocess.ts` |
| Replaced the import landing page with a new hero, score-line artwork, drop card, examples and format guide while retaining real shell navigation, format detection and network-score entry. | Improved product presentation and import clarity without importing the prototype’s mock format selector or theme popover. | `src/import/index.html`, `src/import/main.ts`, `src/shared/import-modal.css` |
| Added an “online soundfonts” shortcut to the import dialog while retaining full soundfont settings in Resource Manager. | Let users disable online instrument requests during import without removing mirror and polling options. | `src/shared/import-modal.ts`, `src/shared/audio-prefs.ts` |

### 3. Page-2 editing and SVG export

| Change | Reason | Locations |
|---|---|---|
| Reworked progressive-reveal reentrancy: nested cursor refreshes schedule a later frame, zero mounted measures exits immediately, and exceptional paths release the lock. | Prevented recursive interaction between measure mounting and cursor geometry updates on long scores. | `src/shared/reveal-controller.ts`, `src/2dpreview/main.ts` |
| Cleared stale locked indices, selection and group maps on every render; score-fingerprint changes also clear old visual edits. | Prevented old structural locks and same-index edits from affecting a different score. | `src/2dpreview/main.ts` |
| Unified cancellation for pointer interruption and pinch gestures, restoring original offsets and transforms and clearing marquee/zoom state. | Prevented elements from remaining at temporary positions or pointer state from leaking after system gestures. | `src/2dpreview/main.ts` |
| Added touch text and marquee tools; marquee selection reveals off-screen measures as needed and recalculates hits on release. | Let touch-only devices add text and select multiple elements, including content not yet mounted. | `src/2dpreview/main.ts`, `src/2dpreview/index.html` |
| Handled empty input separately for new free text and existing text/symbol edits. | Avoided empty nodes, uncleared old text and invalid saved state. | `src/2dpreview/main.ts` |
| Clarified that Revert removes visual edits, free text and layout only; independent title, author and project name remain, with confirmation copy updated accordingly. | Matched the reset boundary to user expectations. | `src/2dpreview/main.ts`, `src/shell/i18n.ts` |
| Checked `loadData`, the SVG root, parser errors and measure nodes; failed rendering blocks export and navigation and displays the reason. | Avoided blank projects and invalid downstream SVG after layout failure. | `src/2dpreview/main.ts` |
| Moved page-2 export into the shared export dialog, defaulting to score SVG with project ZIP as the alternative; export reveals all measures, waits for layout and handles asynchronous errors. | Unified export entry points and ensured the complete score, not only mounted measures, is exported. | `src/shell/project-export.ts`, `src/2dpreview/main.ts` |
| Removed hidden edited nodes and editor-only state before SVG serialization while retaining visible user edits. | Prevented selection outlines, drag attributes and internal indices from becoming part of the score artifact. | `src/2dpreview/main.ts` |
| Replayed bold, font, offset, scale and free-text edits during relayout and cross-page processing. | Prevented visual settings from disappearing after refresh, relayout or transfer to pages 3 and 5. | `src/2dpreview/main.ts`, `src/shared/symbol-text.ts` |

### 4. Page-3 links, timing and AI data

| Change | Reason | Locations |
|---|---|---|
| Fixed S/T indexing for target-side port coverage and extracted guarded pair matching for empty ports, duplicate indices and unequal counts. | Prevented automatic linking from reading missing endpoints during split/merge branches and matched unequal voice counts by pitch. | `src/shared/auto-links.ts` |
| Switched page 3 to per-head `alignHeadsToEvents` MIDI alignment; only unmatched heads use timemap or positional interpolation fallback. | Avoided abandoning MIDI timing for the whole score when head and event counts differ slightly. | `src/link2d/main.ts`, `src/score/midiAlign.ts` |
| Added validation for missing start/end anchors, isolated endpoints, backward edges and empty paths; invalidated stale edge caches after reconnect/delete operations. | Made broken connections visible and prevented stale edge data from causing incorrect validation. | `src/link2d/main.ts` |
| Added path renaming, color selection and persistence; automatic edges, manual edges, removed edges and anchors are stored separately. | Made multiple paths easier to identify and maintain while preserving user corrections to automatic results. | `src/link2d/main.ts`, `src/3dpreview/colorPicker.ts` |
| Added AI-link Markdown export containing score fingerprints, heads, paths, edges, anchors, policy and full MusicXML. | Let an external AI tool propose changes using real note IDs and current paths instead of guessed identities. | `src/shared/link-ai.ts`, `src/link2d/main.ts` |
| Accepted dropped Markdown, JSON code blocks or raw JSON; fingerprints, IDs, self-loops, equal-time/backward edges, anchors, colors and path uniqueness are validated before confirmed replace/merge application. | Prevented invalid AI output from overwriting a project and left existing links untouched on validation failure. | `src/shared/link-ai.ts`, `src/link2d/main.ts` |
| Recomputed anchors, cleared stale caches, persisted and redrew after applying AI data. | Made returned data usable by the existing link and page-5 consumption pipeline. | `src/link2d/main.ts` |

### 5. Project packages, resources and preferences

| Change | Reason | Locations |
|---|---|---|
| Separated XML, MIDI, links, score.svg and project.json in project ZIP v2; added manifests, SHA-256 verification, ID maps and parameter/reference checks. | Improved package integrity and cross-machine restoration while avoiding multi-megabyte SVG strings in sessionStorage. | `src/shell/project-export.ts`, `project-import.ts`, `src/shared/project-integrity.ts`, `id-map.ts` |
| Distinguished bound, unbound, mismatched and missing score.svg: only valid bindings are reused automatically; unbound SVG requires explicit compatibility consent and mismatch always blocks import. | Prevented unverified or wrong-score SVG from causing coordinate and note-identity mismatches and aligned messages with behavior. | `src/shell/project-import.ts`, `project-import-modal.ts`, `src/shared/id-map.ts` |
| Clarified that `score.text.json` is for external text recovery while normal import restores `symbolEdits` from project.json. | Prevented the sidecar and full edit state from being applied twice to an already frozen SVG. | `src/shell/project-export.ts`, `src/shell/project-import.ts` |
| Added per-track instrument, volume, mute and custom-name preferences saved by score; project ZIPs can optionally include them. | Preserved mix settings across pages, reopening and machine transfer. | `src/shared/track-prefs.ts`, `src/3dpreview/player.ts`, `src/shell/tracks.ts` |
| Unified soundfont downloads through Resource Manager and IndexedDB; online failure falls back to bundled piano samples and then synthesis. | Removed a second download path and reduced the impact of network failures on playback. | `src/shared/resource-manager.ts`, `src/3dpreview/smplr-soundfont.ts`, `piano-samples.ts`, `instruments.ts` |
| Project export can use download links or bundled soundfont files; bundled files include `soundfonts/ATTRIBUTION.txt` and project attribution. | Met CC BY 3.0 attribution requirements for redistributed samples and allowed offline package restoration. | `src/shell/project-export.ts`, `src/shared/soundfont-urls.ts` |
| Added preference profiles, import-preference prompts, autosave and imported-profile cleanup. | Separates global local settings from preferences imported with a project and avoids overwriting daily configuration. | `src/shared/preference-profiles.ts`, `src/shell/project-import.ts` |
| Improved score library, resource manager, device tiers and theme atlas; nine theme colors support long-press descriptions. | Adapted score, resource, performance and theme entry points to the new five-step shell. | `src/shared/score-library.ts`, `src/shell/device-center.ts`, `src/shared/theme-atlas.ts`, `src/shell/shell.ts` |

### 6. Page-5 rendering, scene and export

| Change | Reason | Locations |
|---|---|---|
| Unified playback around a MusicTime clock with `ScorePlayer` as the audio executor; scene state uses the deterministic kernel and logical frames. | Removed the second playback subsystem and time drift after seek, speed changes and refresh. | `src/engine/playback/PlaybackEngine.ts`, `src/3dpreview/player.ts`, `src/engine/kernel` |
| When `pathSvg` is unavailable, page 5 passes the three `lumiscore.layout` spacing values to Verovio; cached edited SVG is consumed directly. | Fixed fallback rendering that ignored page-2 width settings while preserving visual edits across pages. | `src/3dpreview/main.ts`, `src/shared/symbol-text.ts` |
| Raised trail length to 500% with device-tier limits; removed independent trail color, opacity, intensity and follow switches, and shared materials with the owning ball. | Unified ball/trail appearance and removed redundant state and per-frame material synchronization. | `src/3dpreview/main.ts`, `settings-panel.ts`, `src/engine/kernel/types.ts` |
| Added fixed-capacity trail geometry, effective draw ranges, time-window sampling and tangent contact rings with vertex normals. | Reduced historical-array work on long scores and improved seams and depth flicker at the ball/trail junction. | `src/engine/kernel/derive.ts`, `src/3dpreview/main.ts` |
| Added normal/toon, perspective/orthographic, outline color/width and color-level controls; temporary toon materials are cached, replaced, restored and disposed safely. | Provided stylized rendering without modifying or releasing original PBR materials incorrectly. | `src/3dpreview/render-camera.ts`, `toon-materials.ts`, `toon-outline.ts`, `settings-panel.ts` |
| Disabled incompatible bloom, halos, sparks, rings and water in toon mode with guards at state-write points. | Prevented effects from reappearing on the next frame or conflicting with the toon presentation. | `src/3dpreview/main.ts`, `settings-panel.ts` |
| Used a separate bloom layer and real notehead targets with unified lifecycle after seek, rebuild, lighting and theme changes. | Removed circular proxy artifacts, prevented bloom-only objects from appearing in the main view and stopped stale layers accumulating. | `src/3dpreview/selectiveBloom.ts`, `src/3dpreview/main.ts` |
| Removed uncalled legacy local playback, spark, ring and impact functions; effects are driven by kernel state. | Prevented duplicate impacts from rebuilds or manual ball placement and eliminated interference from old paths. | `src/3dpreview/main.ts`, `src/engine/kernel/derive.ts` |
| Connected camera, materials, water phase, lighting and trails to frame state, epochs, deferred disposal and dirty rendering; static paused frames skip scene updates. | Improved stability during seek, long-score use, export restoration and context recovery while reducing idle GPU/CPU work. | `src/engine/frame`, `src/3dpreview/main.ts`, `water3d.ts` |
| Added SVG geometry extraction, coplanar outlines, hard edges, screen polygons and polygon-clipping unions; export includes scene categories, colors, opacity, background and dimensions. | Replaced per-triangle wireframe output with editable outlines and removed internal lines at ball/trail junctions. | `src/3dpreview/svg-outline-geometry.ts`, `svg-outline-exporter.ts` |
| Unified UI freezing, camera cropping, viewOffset and finally-based restoration for image, video, SVG, model and preview export. | Prevented playback bars and overlays from appearing in exports and restored camera/size after cancellation or failure. | `src/3dpreview/export-ui-freeze.ts`, `aspect-ratio.ts`, `aspect-overlay.ts`, `export-modal.ts`, `main.ts` |
| Video export uses WebCodecs, mediabunny, atomic frame capture, encoding-queue backpressure and mix-following audio; GLB balls and trails share export materials. | Aligned export timing, audio mix and materials with preview while reducing frame-memory pressure. | `src/3dpreview/VideoExporter.ts`, `main.ts` |
| Added custom aspect ratios, centered crop overlays, persistence and numeric sanitization. | Shared one crop rectangle across preview, framing and export. | `src/3dpreview/aspect-ratio.ts`, `aspect-overlay.ts`, `export-modal.ts` |
| Added command and playback shortcuts and removed the old arrow-key track movement on page 5. | Unified Space/K, J/L, arrows, M, brackets and Ctrl-tap step cycling without page-2 or camera-key conflicts. | `src/shell/keyboard.ts`, `command-palette.ts`, `playerbar.ts`, `src/3dpreview/main.ts` |

### 7. Shell, responsive layout and interaction

| Change | Reason | Locations |
|---|---|---|
| Added a command registry, Ctrl/Cmd+K palette, search, keyboard selection and focus restoration; Help dynamically lists global commands and playback shortcuts. | Made frequent actions and shortcuts discoverable through one entry point. | `src/shell/keyboard.ts`, `command-palette.ts/.css`, `shell.ts` |
| Added configurable-step seeking, speed cycling, mute and on-demand progress text updates; tapping Ctrl alone cycles the seek step. | Aligned seek amounts with settings and avoided repeated DOM writes during playback. | `src/shell/playerbar.ts`, `src/shell/i18n.ts` |
| Reserved left/right arrow keys on page 2 for playback seeking while retaining vertical score scrolling with up/down; Alt+arrows still nudges selected elements. | Prevented one key from simultaneously scrolling the score and moving playback. | `src/2dpreview/main.ts` |
| Fixed mobile playback-control heights, duplicate brands and redundant Next buttons, dark-theme logo inversion, decorative SVG overflow and split-side homepage ribbon colors. | Removed visible narrow-screen and homepage regressions and kept branding consistent. | `src/shell/shell.css`, `src/import/index.html`, `src/import/main.ts` |
| Added device tiers, DPR/FPS policies, native/custom control fallback, dialog focus handling and landscape layout behavior. | Adapted rendering and controls to different performance levels and input methods. | `src/shared/device-capabilities.ts`, `src/shell/device-center.ts`, `ui-mode.ts`, `layout-mode.ts` |
| Corrected page-3 color-picker and target retention across path selection and popover closure. | Prevented losing the target path while editing colors and avoided repeated confirmation dialogs. | `src/link2d/main.ts`, `src/3dpreview/colorPicker.ts` |

### 8. Build, deployment, typing and engineering

| Change | Reason | Locations |
|---|---|---|
| Removed the nonexistent `src/main.tsx` Vite input and added current HTML entries such as page 3. | Restored full builds and stopped resolving the deleted classic application. | `vite.config.ts` |
| Rewrote asset URLs after static pages were moved to `pages/<step>/`; `PUB_ROOT` prefers `<base>` and retains favicon-based correction for extensionless-host URLs. WebMscore initialization waits for root resolution. | Fixed scripts, fonts, WASM and navigation 404s under subdirectories and extensionless URLs, plus the resource-root race. | `vite.lumiscore.config.ts`, `src/shared/pub-root.ts`, `src/import/main.ts` |
| Made font, sample and WASM URLs calculate from current `PUB_ROOT`; synchronized `runtime-notice.js` and actual font/sample assets. | Prevented module-level stale resource roots and missing static-package files. | `src/shared/webfont.ts`, `symbol-text.ts`, `piano-samples.ts`, `scripts/sync-deploy-public.mjs` |
| Expanded `tsconfig` to all `src/**/*.ts(x)`, tests, E2E and Vite configs; fixed strict optional properties, missing types and fixture drift. | Brought page 3, score alignment, engine code and tests into real typechecking instead of transpile-only handling. | `tsconfig.json` and related source files |
| Introduced Biome, removed blocking errors and retained existing warnings/info; CI now runs typecheck, unit tests and lint. | Made checks executable and caught type, test and deterministic lint failures before Pages build. | `biome.json`, `.github/workflows/pages.yml` |
| Added Playwright configuration and minimal real-browser coverage for page 2, page-3 AI data, staying on page 4 and SVG download. | Provided repeatable browser regression coverage for the core cross-page flow. | `playwright.config.ts`, `e2e` |
| Updated dependencies and security overrides, regenerated the lockfile and standardized npm installation configuration. | Kept the dependency tree reproducible, addressed transitive security versions and resolved peer installation issues. | `package.json`, `package-lock.json`, `.npmrc` |
| Added contribution guidance and Bug/Feature issue templates. | Standardized minimal score examples, check commands and data-compatibility information. | `CONTRIBUTING.md`, `.github/ISSUE_TEMPLATE` |
| Rewrote README, third-party notices and this summary; corrected About-page credits for active components, bundled assets, development tools, design reference and project-developed modules. | Aligned introduction, licensing and attribution with the current five-step product and actual resources. | `README.md`, `THIRD_PARTY_NOTICES.md`, `docs/CHANGES-0.1.8.md`, `src/shell/shell.ts`, `i18n.ts` |
