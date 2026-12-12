# 第三方许可与资源署名 / Third-Party Notices

[中文](#中文) · [English](#english)

本文件记录 LumiScore 0.1.8 开发工作区中，**五步主流程实际使用的组件、随项目分发的素材、开发与测试工具，以及设计参考**。根目录 [LICENSE](LICENSE) 适用于 LumiScore 项目代码；第三方代码、字体、采样和贴图仍分别适用其原许可证。

本文件不把以下内容声称为当前主流程功能：仓库中尚未清理的旧经典应用依赖、`preset-lab` 实验页的全部独立实现、用户自行下载但未打入工程包的资源。旧依赖只有在实际进入构建或仍随仓库分发时，才继续保留其原有许可义务。

<a id="中文"></a>
## 中文

### 1. 运行时与浏览器包组件

下表“用途”说明当前代码中的实际用途；版本以 `package-lock.json` 为准。许可证原文见 `THIRD_PARTY_LICENSES/` 中对应文件，或通过主页核对。

| 组件 / 作者 | 许可证 | 当前用途与说明 | 主页 / 许可文本 |
|---|---|---|---|
| **three.js** — three.js authors / mrdoob & contributors | MIT | 3D 场景、相机、几何体、材质与后期处理 | [主页](https://github.com/mrdoob/three.js) · [MIT](THIRD_PARTY_LICENSES/three-MIT.txt) |
| **Tone.js** — Yotam Mann & contributors | MIT | Web Audio 播放、合成器、采样器、增益与限制器 | [主页](https://github.com/Tonejs/Tone.js) · [MIT](THIRD_PARTY_LICENSES/tone-MIT.txt) |
| **@tonejs/midi** — Yotam Mann & contributors | MIT | 解析标准 MIDI 文件 | [主页](https://github.com/Tonejs/Midi) · [MIT](THIRD_PARTY_LICENSES/tonejs-midi-MIT.txt) |
| **smplr** — danigb & contributors | 上游 package.json 标为 MIT；当前 npm 包未附独立 LICENSE 文件 | 加载和播放在线 SoundFont 采样 | [主页与上游许可](https://github.com/danigb/smplr) |
| **opentype.js** — Frederik De Bleser & contributors | MIT | 解析 TTF/OTF，提取字形轮廓，用于文字转路径和 3D 文字 | [主页](https://github.com/opentypejs/opentype.js) · [MIT](THIRD_PARTY_LICENSES/opentype-MIT.txt) |
| **fonteditor-core** — kekee000、junmer、pumpkinzomb & contributors / ecomfe | MIT | 将网络字体 WOFF2 解码为 sfnt，供 opentype.js 提取轮廓 | [主页](https://github.com/kekee000/fonteditor-core) · [MIT](THIRD_PARTY_LICENSES/fonteditor-core-MIT.txt) |
| **fflate** — Arjun Barrett (101arrowz) | MIT | MXL 与工程 ZIP 的压缩、解压 | [主页](https://github.com/101arrowz/fflate) · [MIT](THIRD_PARTY_LICENSES/fflate-MIT.txt) |
| **polygon-clipping** — Mike Fogel & contributors；含 Alexander Milevski 的 martinez 相关代码 | MIT | 第五页 SVG 轮廓的二维多边形并集 | [主页](https://github.com/mfogel/polygon-clipping) · [MIT](THIRD_PARTY_LICENSES/polygon-clipping-MIT.txt) |
| **Verovio** — Laurent Pugin & contributors / RISM Digital | LGPL-3.0-or-later | MusicXML 排版、2D SVG 与时间映射；使用 6.3.0 | [主页](https://github.com/rism-digital/verovio) · [GPLv3](THIRD_PARTY_LICENSES/verovio-COPYING.txt) · [LGPLv3 附加条款](THIRD_PARTY_LICENSES/verovio-COPYING.LESSER.txt) |
| **webmscore** — LibreScore contributors；内含 MuseScore 转换代码 | 上游 `LICENSE.GPL` 为 **GPLv3**；npm `package.json` 仅标为 `GPL`，各组成部分仍以上游许可和源文件声明为准 | 浏览器内 MuseScore / Guitar Pro 等格式转换；分发其 WASM、data 与运行时文件 | [主页与许可](https://github.com/LibreScore/webmscore) · [LICENSE.GPL](THIRD_PARTY_LICENSES/webmscore-LICENSE.GPL.txt) |
| **MuseScore** — MuseScore contributors | 见上游 `LICENSE.txt` 及各源文件声明 | 由 webmscore 承载的乐谱解析和转换代码 | [主页](https://github.com/musescore/MuseScore) · [许可](https://github.com/MuseScore/MuseScore/blob/main/LICENSE.txt) |
| **mediabunny** — Vanilagy & contributors | MPL-2.0 | MP4 封装、WebCodecs 音视频编码输出 | [主页](https://github.com/vanilagy/mediabunny) · [MPL-2.0](THIRD_PARTY_LICENSES/mediabunny-MPL-2.0.txt) |

`fonteditor-core` 的 WOFF2 解码使用 Google WOFF2 的 WebAssembly 构建，其上游说明明确写到 “woff2 use wasm build of google woff2”。WOFF2 与 Brotli 的许可原文已一并收录：[Google WOFF2 MIT](THIRD_PARTY_LICENSES/google-woff2-LICENSE.txt)、[Google Brotli MIT](THIRD_PARTY_LICENSES/google-brotli-LICENSE.txt)。当前仓库的 `public/fonts/woff2.wasm` 来自既有资源；仍应在下次更新该二进制时核对其对应上游版本。

### 2. 字体与随包字体文件

以下字体文件会随静态包或作为系统/网络字体回退使用。除表格说明外，SIL OFL 1.1 允许与软件一起打包和嵌入，但要求保留版权与许可声明；修改后的字体不得擅自使用保留字体名。完整文本见对应文件。

| 字体与版权信息 | 许可证 / 来源 | 使用范围 |
|---|---|---|
| **Bravura** — Copyright © Steinberg Media Technologies GmbH，保留字体名 “Bravura” | SIL OFL 1.1 · [原文](THIRD_PARTY_LICENSES/Bravura-OFL-1.1.txt) · [SMuFL](https://www.smufl.org/fonts/bravura/) | 随包 SMuFL 乐谱字形与文本转路径 |
| **Leland** — Martin Keary、Simon Smith 为 MuseScore 设计；版权与保留字体名见上游字体许可 | SIL OFL 1.1 · [MuseScore 字体目录](https://github.com/MuseScore/MuseScore/tree/master/fonts/leland) | 随包 `leland.otf`，用于 SMuFL 字形轮廓 |
| **Liberation** — Copyright © Google Corporation（Arimo/Tinos/Cousine 保留名）及 Red Hat, Inc.（Liberation 保留名） | SIL OFL 1.1 · [原文](THIRD_PARTY_LICENSES/Liberation-OFL-1.1.txt) | 随包 Liberation 字体与西文谱面文字 |
| **Noto 中文子集** — The Noto Project Authors | SIL OFL 1.1 · [原文](THIRD_PARTY_LICENSES/Noto-OFL-1.1.txt) | 随包 `noto-7000.ttf/.woff2` 中文常用字子集；子集仍按 OFL 提供 |
| **Inter** — The Inter Project Authors | SIL OFL 1.1 · [原文](THIRD_PARTY_LICENSES/Inter-OFL-1.1.txt) · [主页](https://github.com/rsms/inter) | 字体栈首选名；未随包内嵌字体文件，缺失时回退系统 UI 字体 |
| **JetBrains Mono** — The JetBrains Mono Project Authors | SIL OFL 1.1 · [原文](THIRD_PARTY_LICENSES/JetBrainsMono-OFL-1.1.txt) | 历史许可保留；当前界面使用系统等宽字体，未打包该字体 |
| **Instrument Serif** — The Instrument Serif Project Authors | SIL OFL 1.1 · [原文](THIRD_PARTY_LICENSES/InstrumentSerif-OFL-1.1.txt) | 历史许可保留；依赖已从主工程移除 |

### 3. 音频采样、在线资源与示例乐谱

| 资源 | 作者与许可证 | 分发和使用边界 |
|---|---|---|
| **FluidR3_GM / midi-js-soundfonts** | FluidR3_GM 音色由 **Frank Wen** 制作，按 **CC BY 3.0** 发布；预渲染 GM 音频与整理来自 [gleitz/midi-js-soundfonts](https://github.com/gleitz/midi-js-soundfonts)。上游 README 对 Fluid Soundfont 给出同一 CC BY 3.0 声明。 | 应用默认保存重下链接，不把完整音色库作为主静态包分发。用户下载到 IndexedDB，或在导出 ZIP 时选择“打包音色”后，相应文件才随本机/工程包分发；此时 ZIP 写入 `soundfonts/ATTRIBUTION.txt` 与 `soundfontAttribution`。许可：<https://creativecommons.org/licenses/by/3.0/> |
| **tonejs-instruments 钢琴采样** | 代码为 **MIT**；采样为 **CC BY 3.0**。上游说明采样来自多个公共领域来源，并经剪辑、音量匹配等处理。具体原始来源见上游 [`sample-source-info.txt`](https://github.com/nbrosowsky/tonejs-instruments/blob/master/sample-source-info.txt)。 | 主静态包实际包含 `instrument-samples/piano/A1–A7.mp3` 与 `C8.mp3`，用于在线音色失败后的钢琴兜底。**不能把这些采样仅标为 MIT。** 项目内另附 [采样来源说明](THIRD_PARTY_LICENSES/tonejs-instruments-sample-source-info.txt) 与 [上游代码许可](THIRD_PARTY_LICENSES/tonejs-instruments-MIT.md)。 |
| **Poly Haven Textures** | Poly Haven 及各材质作者；上游通常以 **CC0** 发布，具体以每个资产页面为准。 | 仅在用户从材质面板选择下载后从 Poly Haven 获取；不默认随仓库或静态包分发完整材质库。主页：<https://polyhaven.com/textures> |
| **内置示例曲目** | 巴赫、肖邦等作曲者的作品本身属于公共领域；具体 MusicXML/MuseScore **制谱版本、排版与来源**仍需按原页面核对。 | 示例包来自 `public/samples/`。其中 G 大调小步舞曲数据含 `Public Domain (PianoXML typeset)` 声明；C 大调前奏曲与肖邦前奏曲数据分别记录了 MuseScore 来源。正式公开发布前，应逐一打开数据中的原始来源，保存对应制谱者与授权说明；不能仅凭作曲者去世年份推定第三方制谱文件也无限制。 |

### 4. 开发、测试与图标生成工具

这些工具用于源码检查、测试或构建，通常不进入浏览器运行包：

- **TypeScript** — Microsoft，Apache-2.0：[许可](THIRD_PARTY_LICENSES/typescript-Apache-2.0.txt)。
- **Vite** — VoidZero & contributors，MIT：<https://github.com/vitejs/vite>。
- **Vitest** — Vitest contributors，MIT：[许可](THIRD_PARTY_LICENSES/vitest-MIT.txt)。
- **Biome** — Biome contributors，MIT OR Apache-2.0：<https://github.com/biomejs/biome>。
- **esbuild** — Evan Wallace & contributors，MIT：<https://github.com/evanw/esbuild>。
- **Playwright** — Microsoft，Apache-2.0：<https://github.com/microsoft/playwright>。
- **jsdom** — jsdom contributors，MIT：<https://github.com/jsdom/jsdom>。
- **@vitest/coverage-v8** — Vitest contributors，MIT：<https://github.com/vitest-dev/vitest>。
- **@resvg/resvg-js** — yisibl & contributors，MPL-2.0；用于把 SVG 图标源渲染为 PNG：<https://github.com/yisibl/resvg-js>。
- **meshline** — 第五页拖尾丝带的运行时依赖，MIT：[meshline MIT](THIRD_PARTY_LICENSES/meshline-MIT.txt)。`three.quarks` 的依赖已移除，历史许可文本保留在 `THIRD_PARTY_LICENSES/`；若日后重新引入，需恢复对应署名。

### 5. 设计参考与项目自研代码

- **midee** — Aayush Dutt：早期界面与艺术风格参考，**未引入其代码**。主页：<https://github.com/aayushdutt/midee>。
- **LumiScore 项目自研模块**：五步流程、外壳与快捷键、导入管线、2D 编辑、连线与 AI 数据契约、3D 场景、MIDI 对齐和导出等，随本项目提供。项目代码许可证见 [LICENSE](LICENSE)。
- **MusicXML 结构 / 小节时值校验内核与修复闸门**：当前为 `measure-core` v2.1 与 `score-gate` v1.1，随项目提供；**计划整理后单独开源，但目前没有独立仓库、独立发布版本或单独许可证**。在单独发布前，不应写成“已经独立开源”或另行赋予其他许可证。

### 6. 仍待发布前补齐的许可动作

1. 按三首内置示例数据中的来源链接核对具体制谱版本的再分发授权，必要时替换为明确许可的排版或补充制谱者署名。
2. `smplr` 当前 npm 包未包含独立 LICENSE 文件；保留其 package.json 的 MIT 声明，并在上游或许可存档完善后补全文。
3. 下次更新 `woff2.wasm` 时核对其 Google WOFF2 / Brotli 上游版本与许可是否变化。
4. 若重新启用仓库中尚未清理的旧经典应用依赖（如 PixiJS、VexFlow、SolidJS、PostHog、lamejs 等），必须按实际打包结果恢复/更新其署名，不能因当前未使用就删除历史许可，也不能继续把它们列成现用主流程功能。

---

<a id="english"></a>
## English

### 1. Runtime and browser-bundle components

The “Usage” column describes actual use in the current code. Versions are locked by `package-lock.json`. Full license texts are in `THIRD_PARTY_LICENSES/` where available, or through the linked upstream project.

| Component / author | License | Current usage and notes | Home / license |
|---|---|---|---|
| **three.js** — three.js authors / mrdoob & contributors | MIT | 3D scene, cameras, geometry, materials and post-processing | [Project](https://github.com/mrdoob/three.js) · [MIT](THIRD_PARTY_LICENSES/three-MIT.txt) |
| **Tone.js** — Yotam Mann & contributors | MIT | Web Audio playback, synths, samplers, gain and limiting | [Project](https://github.com/Tonejs/Tone.js) · [MIT](THIRD_PARTY_LICENSES/tone-MIT.txt) |
| **@tonejs/midi** — Yotam Mann & contributors | MIT | Standard MIDI parsing | [Project](https://github.com/Tonejs/Midi) · [MIT](THIRD_PARTY_LICENSES/tonejs-midi-MIT.txt) |
| **smplr** — danigb & contributors | package.json says MIT; the current npm package has no separate LICENSE file | Online SoundFont loading and playback | [Project and upstream license](https://github.com/danigb/smplr) |
| **opentype.js** — Frederik De Bleser & contributors | MIT | TTF/OTF glyph parsing, text-to-path and 3D text | [Project](https://github.com/opentypejs/opentype.js) · [MIT](THIRD_PARTY_LICENSES/opentype-MIT.txt) |
| **fonteditor-core** — kekee000, junmer, pumpkinzomb & contributors / ecomfe | MIT | Decodes web-font WOFF2 to sfnt for opentype.js | [Project](https://github.com/kekee000/fonteditor-core) · [MIT](THIRD_PARTY_LICENSES/fonteditor-core-MIT.txt) |
| **fflate** — Arjun Barrett (101arrowz) | MIT | ZIP creation/extraction for MXL and project packages | [Project](https://github.com/101arrowz/fflate) · [MIT](THIRD_PARTY_LICENSES/fflate-MIT.txt) |
| **polygon-clipping** — Mike Fogel & contributors; includes martinez work by Alexander Milevski | MIT | 2D polygon unions for page-5 SVG outlines | [Project](https://github.com/mfogel/polygon-clipping) · [MIT](THIRD_PARTY_LICENSES/polygon-clipping-MIT.txt) |
| **Verovio** — Laurent Pugin & contributors / RISM Digital | LGPL-3.0-or-later | MusicXML engraving, 2D SVG and timemaps; version 6.3.0 | [Project](https://github.com/rism-digital/verovio) · [GPLv3](THIRD_PARTY_LICENSES/verovio-COPYING.txt) · [LGPLv3 additional terms](THIRD_PARTY_LICENSES/verovio-COPYING.LESSER.txt) |
| **webmscore** — LibreScore contributors; includes MuseScore conversion code | Upstream `LICENSE.GPL` is **GPLv3**; npm package.json says only `GPL`; follow upstream terms and source headers for each component | In-browser MuseScore/Guitar Pro conversion; distributes WASM, data and runtime files | [Project and license](https://github.com/LibreScore/webmscore) · [LICENSE.GPL](THIRD_PARTY_LICENSES/webmscore-LICENSE.GPL.txt) |
| **MuseScore** — MuseScore contributors | See upstream `LICENSE.txt` and per-source notices | Score parsing/conversion code carried through webmscore | [Project](https://github.com/musescore/MuseScore) · [License](https://github.com/MuseScore/MuseScore/blob/main/LICENSE.txt) |
| **mediabunny** — Vanilagy & contributors | MPL-2.0 | MP4 muxing and WebCodecs audio/video encoding | [Project](https://github.com/vanilagy/mediabunny) · [MPL-2.0](THIRD_PARTY_LICENSES/mediabunny-MPL-2.0.txt) |

The WOFF2 decoder used by `fonteditor-core` is a WebAssembly build of Google WOFF2 according to its upstream documentation. Google WOFF2 and Brotli license texts are included: [WOFF2 MIT](THIRD_PARTY_LICENSES/google-woff2-LICENSE.txt), [Brotli MIT](THIRD_PARTY_LICENSES/google-brotli-LICENSE.txt). The existing `public/fonts/woff2.wasm` came from the pre-existing project assets; verify its upstream version when the binary is next updated.

### 2. Fonts

The following fonts are bundled or used as system/web-font fallbacks. SIL OFL 1.1 permits bundling and embedding with software while requiring preservation of copyright and license notices; modified versions may not use reserved font names without permission.

| Font and copyright | License / source | Usage |
|---|---|---|
| **Bravura** — Copyright © Steinberg Media Technologies GmbH; reserved name “Bravura” | SIL OFL 1.1 · [text](THIRD_PARTY_LICENSES/Bravura-OFL-1.1.txt) · [SMuFL](https://www.smufl.org/fonts/bravura/) | Bundled SMuFL glyphs and text-to-path |
| **Leland** — designed by Martin Keary and Simon Smith for MuseScore; see upstream font license for exact copyright and reserved names | SIL OFL 1.1 · [MuseScore fonts](https://github.com/MuseScore/MuseScore/tree/master/fonts/leland) | Bundled `leland.otf` for SMuFL outlines |
| **Liberation** — Copyright © Google Corporation (Arimo/Tinos/Cousine reserved names) and Red Hat, Inc. (Liberation reserved name) | SIL OFL 1.1 · [text](THIRD_PARTY_LICENSES/Liberation-OFL-1.1.txt) | Bundled Liberation files and Latin score text |
| **Noto Chinese subset** — The Noto Project Authors | SIL OFL 1.1 · [text](THIRD_PARTY_LICENSES/Noto-OFL-1.1.txt) | Bundled `noto-7000.ttf/.woff2` common-character subset |
| **Inter** — The Inter Project Authors | SIL OFL 1.1 · [text](THIRD_PARTY_LICENSES/Inter-OFL-1.1.txt) · [project](https://github.com/rsms/inter) | First choice in the UI font stack; no font file is bundled, so systems without Inter fall back to system UI fonts |
| **JetBrains Mono** — The JetBrains Mono Project Authors | SIL OFL 1.1 · [text](THIRD_PARTY_LICENSES/JetBrainsMono-OFL-1.1.txt) | Historical notice retained; current UI uses system monospace fonts and does not bundle this font |
| **Instrument Serif** — The Instrument Serif Project Authors | SIL OFL 1.1 · [text](THIRD_PARTY_LICENSES/InstrumentSerif-OFL-1.1.txt) | Historical notice retained; dependency removed from the main project |

### 3. Audio samples, online assets and bundled scores

| Asset | Author and license | Distribution boundary |
|---|---|---|
| **FluidR3_GM / midi-js-soundfonts** | FluidR3_GM by **Frank Wen**, released under **CC BY 3.0**; pre-rendered GM audio and repository organization by [gleitz/midi-js-soundfonts](https://github.com/gleitz/midi-js-soundfonts). The upstream README states CC BY 3.0 for Fluid Soundfont. | The app normally stores download links rather than bundling the full soundfont library in the main static site. Files are distributed only after user download to IndexedDB or when the user chooses to bundle them into a project ZIP. Such ZIPs include `soundfonts/ATTRIBUTION.txt` and `soundfontAttribution`. License: <https://creativecommons.org/licenses/by/3.0/> |
| **tonejs-instruments piano samples** | Code is **MIT**; samples are **CC BY 3.0**. Upstream states that samples come from various public-domain sources and were edited/normalized. See upstream [`sample-source-info.txt`](https://github.com/nbrosowsky/tonejs-instruments/blob/master/sample-source-info.txt). | The main static package includes `instrument-samples/piano/A1–A7.mp3` and `C8.mp3` as piano fallback samples. They must not be credited as MIT alone. See [sample sources](THIRD_PARTY_LICENSES/tonejs-instruments-sample-source-info.txt) and [upstream code license](THIRD_PARTY_LICENSES/tonejs-instruments-MIT.md). |
| **Poly Haven Textures** | Poly Haven and individual texture authors; generally **CC0** upstream, subject to each asset page. | Downloaded only when selected in the material panel; the full texture library is not bundled by default. <https://polyhaven.com/textures> |
| **Bundled example scores** | compositions by Bach, Chopin and others are public domain; the rights in a particular MusicXML/MuseScore **typesetting, edition and source file** still require separate verification. | Example data comes from `public/samples/`. The G-major minuet data declares `Public Domain (PianoXML typeset)`; the C-major prelude and Chopin prelude record MuseScore sources. Before public release, verify each original source and record the typesetter and redistribution terms. Public-domain composition alone does not establish the status of every third-party engraving. |

### 4. Development, testing and icon-generation tools

These tools support source checks, tests or builds and normally do not enter the browser runtime bundle:

- **TypeScript** — Microsoft, Apache-2.0: [license](THIRD_PARTY_LICENSES/typescript-Apache-2.0.txt).
- **Vite** — VoidZero & contributors, MIT: <https://github.com/vitejs/vite>.
- **Vitest** — Vitest contributors, MIT: [license](THIRD_PARTY_LICENSES/vitest-MIT.txt).
- **Biome** — Biome contributors, MIT OR Apache-2.0: <https://github.com/biomejs/biome>.
- **esbuild** — Evan Wallace & contributors, MIT: <https://github.com/evanw/esbuild>.
- **Playwright** — Microsoft, Apache-2.0: <https://github.com/microsoft/playwright>.
- **jsdom** — jsdom contributors, MIT: <https://github.com/jsdom/jsdom>.
- **@vitest/coverage-v8** — Vitest contributors, MIT: <https://github.com/vitest-dev/vitest>.
- **@resvg/resvg-js** — yisibl & contributors, MPL-2.0; used to render SVG icon sources to PNG: <https://github.com/yisibl/resvg-js>.
- **meshline** — runtime dependency for page-5 trail ribbons, MIT: [meshline MIT](THIRD_PARTY_LICENSES/meshline-MIT.txt). The `three.quarks` dependency has been removed; its historical license text remains in `THIRD_PARTY_LICENSES/` and must be re-attributed if reintroduced.

### 5. Design reference and project-developed code

- **midee** — Aayush Dutt: early UI and art-direction reference; **no code copied from it**. <https://github.com/aayushdutt/midee>.
- **LumiScore-developed modules** — the five-step workflow and shell, shortcuts, import pipeline, 2D editing, linking and AI data contract, 3D scene, MIDI alignment and export are provided with this project. See [LICENSE](LICENSE).
- **MusicXML structure / measure-duration validation core and repair gate** — currently `measure-core` v2.1 and `score-gate` v1.1, bundled with the project. A separate open-source release is planned, but **there is currently no standalone repository, release or separate license**. Do not describe them as already independently open-sourced or assign another license before that release.

### 6. Items to complete before release

1. Verify redistribution terms for the three bundled example typesettings through the source links in their data, and add typesetter credits or replace unclear files.
2. The current `smplr` npm package lacks a separate license file; retain its package.json MIT declaration and add the full upstream text when available.
3. When `woff2.wasm` is next updated, verify its Google WOFF2 / Brotli upstream versions and any license changes.
4. If legacy dependencies such as PixiJS, VexFlow, SolidJS, PostHog or lamejs are re-enabled, update notices for the actual build. Do not present them as active main-workflow components while unused, and do not discard historical notices merely because they are currently unused.
