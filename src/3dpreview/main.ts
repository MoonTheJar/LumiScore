// LumiScore 3D 乐谱 —— WebGL + 全量立体构建（全量立体构建渲染核心）+ 轨道相机 v7
//
// 坐标系（用户规则）：
//   x = 时间轴（谱子延伸），y = 音高（谱面上下宽度），z = 高度（谱面 z=0）
//   谱面 = 竖直站立的 xy 平面；中线（最上谱线+最下谱线中点）与 x 轴重合
//   立体化：音符/谱线/符号向 +z 凸起（浮雕，凸起高度可调）
// 相机（轨道约束）：
//   焦点 P = 光轴(Principal Axis)与 x 轴交点；播放/←/→ 只改 P.x
//   高度 r = 镜头沿光轴到 x 轴距离；θxy（水平角/xy 平面）、θyz（竖直角/yz 平面，±80°）
//   摄像机 = P + r·(cosθyz·sinθxy, sinθyz, cosθyz·cosθxy)，lookAt P
//   r 绑定谱面宽：r_max = 8×H、r_min = 0.6×H（H = 谱面世界高度）
// 渲染（无 LOD、无底纹理、全量构建）：
//   open（谱线/符干/连谱号/小节线/分页符…）→ ribbon 扁管（中心线 ±strokeW/2，端面封口，厚=rise）
//   fill（谱号/拍号/符头/附点/休止符/力度…）→ 多轮廓 Extrude（fillFlip=-1 翻转对齐）
//   text（指法/歌词/力度/英文…）→ CanvasTexture 薄片（浏览器字体渲染）

import '../shared/preference-profiles'
import { Midi } from "@tonejs/midi";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { VerovioToolkit as VrvToolkitClass } from "verovio/esm";
import createVerovioModule from "verovio/wasm";
// 现成特效库（用户指定）：拖尾丝带 = meshline
// （threejs-trail-ribbon 在 npm 不存在，meshline 为同类丝带线库）。
import {
	BLOOM_LAYER,
	createSelectiveBloom,
	type GlowMat,
} from "./selectiveBloom";
import { applyI18n, getLocale, onLocaleChange, t } from "../shell/i18n";
import { registerCommands } from "../shell/keyboard";
import { createContrastProbe } from "../shell/contrast";
import { createSelect, isSelectUI } from "../shell/select";
import { bindSliderPair, setupSlider, refreshSliderFill } from "../shell/slider";
import { smoothCameraFollowX, clampCameraFocus, legacyToleranceToViewRatio, type CameraFollowPhase } from "../score/camera-follow";
import { createPlayerBar, type PlayerBarHandle } from "../shell/playerbar";
import { getEffectiveLayout } from "../shell/layout-mode";
import { goStep, mountShell, confirmDialog, getAccent, isDarkTheme, type ShellTool } from "../shell/shell";
import { downloadProjectZip } from "../shell/project-export";
import { createAspectOverlay, visibleViewRect } from "./aspect-overlay";
import {
	mountCenterGuide,
	showCenterGuide,
	hideCenterGuide,
	isCenterGuideShown,
} from "./center-guide";
import { cropRectFor, ratioById } from "./aspect-ratio";
import { injectLitAnimation } from "./gltf-lit-anim";
import { createTrackPanel, type TrackPanelHandle } from "../shell/tracks";
import { audioClockNow } from "../shared/audio-clock";
import { playbackEngine } from "../engine/playback/PlaybackEngine";
import {
	getStored,
	refreshInUse,
} from "../shared/resource-manager";
import {
	getDevicePolicy,
	getRendererMode,
	initDevicePolicy,
	subscribeDevicePolicy,
} from "../shared/device-capabilities";
import { setTextureHooks, ensureTextureCatalog } from "./texture-resource";
import { Epoch } from "../engine/frame/epoch";
import { FrameGraph } from "../engine/frame/frame-graph";
import { FrameScope } from "../engine/frame/frame-scope";
import { DeferredDisposer } from "../engine/frame/deferred-disposer";
import { ResourceTable, type ResourceHandle } from "../engine/frame/resource-table";
import { PreviewSnapshot } from "../engine/frame/preview-snapshot";
import { RecordingController } from "../engine/frame/recording-controller";
import { exportFrameToLogical } from "../engine/kernel/time";
import { ballPositionAt, DeterministicKernel, invalidateImpactEventCache } from "../engine/kernel/derive";
import { RING_DISCARD_ALPHA, ringMetrics } from "../engine/kernel/ring-metrics";
import type { BallState, DerivedScore, KernelSegment, SceneState } from "../engine/kernel/types";
import { hash32 } from "../engine/kernel/rng";
import { TransactionalEditor } from "../engine/frame/transaction";
import type { ProjectSpec } from "../engine/frame/spec";
import { compareSceneStates, hashSceneState } from "../engine/diagnostics/frame-hash";
import { ColorBus } from "../shared/color-bus";
import {
	ATLAS_BY_ID,
	ATLAS_DEFAULT,
	ATLAS_IDS,
	hexToNum,
	themeRamp,
} from "../shared/theme-atlas";
import { mergeTieEvents, parseMidiEvents, type PlayEvent } from "../score/midiEvents";
import { alignHeadsToEvents, audioAtVis, corrAt, measureCorrectionAnchors, type CorrAnchor } from "../score/midiAlign";
import { diagnoseSplit, type SplitPlan } from "../score/split-branch";
import { isLinkableHead, normalizeGraceTimes, parseXmlHeads } from "../shared/auto-links";
import { ensureNoteTypes } from "../shared/score-preprocess";
import { PUB_ROOT } from "../shared/pub-root";
import {
	defaultControlValues,
	diffSurfPatch,
	loadBuiltinPresets,
	presetFromSurf,
	resolvePresetSurf,
	serializePreset,
	validatePreset,
	type PresetColorValue,
	type PresetControl,
	type ScenePreset,
	type ScenePresetPanelApi,
} from "../shared/scene-presets";
import {
	applySymbolEdits,
	convertSvgTextsToPaths,
	ensurePathFonts,
	loadSymbolEdits,
	preloadTextFonts,
} from "../shared/symbol-text";
import {
	baseColorOf,
	defaultObjMat,
	ensureEnvironment,
	inkColorOf,
	isAnyPreset,
	isGlassPreset,
	type MatOverrides,
	type MatTune,
	makeBallMaterial,
	type AnyPreset,
	makeBaseMaterial,
	makeInkMaterial,
	makeLitMaterial,
	type ObjMatConfig,
	presetDefaultTune,
	resetEnvironment,
	stampTexSet,
	type TexSetRef,
} from "./materials3d";
import { ScorePlayer, playbackMidiB64 } from "./player";
import { createRenderProgress } from "../shared/render-progress";
import { fetchAssetInfo, mapUrl as phMapUrl } from "./polyhaven";
import {
	createSettingsPanel,
	type LightSettings,
	type LitMode,
	type PathNumKey,
	type PathStrKey,
	type RepairSettings,
	type SurfSettings,
	type SettingsPanelHandle,
} from "./settings-panel";
import { WaterSurface } from "./water3d";
import { updateSceneProjection, type CameraProjection } from "./render-camera";
import { ExportUiFreeze } from "./export-ui-freeze";
import { buildOutlineSvg } from "./svg-outline-exporter";
import { ToonOutlineLayer } from "./toon-outline";
import { ToonMaterialOverride } from "./toon-materials";
import { VideoExporter } from "./VideoExporter";
import {
	openExportModal,
	type ExportApi,
	type ExportProgress,
	type ImageExportOpts,
	type ModelExportOpts,
	type VideoDegradeChoice,
	type VideoDegradeInfo,
	type VideoExportOpts,
} from "./export-modal";
import {
	BITRATE_TIER_MUL,
	QUALITY_HEIGHT,
	codecCandidatesFor,
	planVideoConfig,
} from "./video-export-plan";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { OBJExporter } from "three/examples/jsm/exporters/OBJExporter.js";
import { STLExporter } from "three/examples/jsm/exporters/STLExporter.js";
import {
	OfflineContext,
	getContext,
	setContext,
	getDestination,
	Gain,
	Limiter,
} from "tone";
import { createInstrument, type CreateInstrumentOptions } from "./instruments";
import { midiToNoteName } from "./player";

interface VrvToolkit {
	loadData(xml: string): boolean;
	setOptions(opts: Record<string, unknown>): void;
	renderToSVG(pageNo?: number, xmlDeclaration?: boolean): string;
	renderToTimemap?(): { tstamp?: number; on?: string[] }[];
	getPageCount(): number;
	destroy(): void;
}

// ── 布局令牌 ──────────────────────────────────────────────────
const PX_PER_UNIT = 170; // SVG px → 世界单位
/** 乐谱整体放大倍数：谱/球/圆片/拖尾/凸起都在 world 组内，一起放大即可保持既有比例；
 *  组外的东西（相机距离、地面组）必须各自乘一次，见下方 SCORE_SCALE 的用法。 */
const SCORE_SCALE = 50;
// 凸起高度已迁入「3D 场景设置 → 环境 → 通用」（surf.rise，世界单位；面板显示 ×100）
const FOV = 50;
const R_FACTOR_MAX = 8; // r_max = 8 × 谱面高
const R_FACTOR_MIN = 0.6; // r_min = 0.6 × 谱面高
const ROT_LIMIT = 180; // 三个旋转角范围 ±180°

// 播放器（提前声明：animate 每帧引用 player?.currentTime，音轨面板构造时也会读取）
let player: ScorePlayer | null = null;
let playerEpoch = 0;
let renderDirty = true;
let exportHold = false;
let previewHold = false;
const exportUiFreeze = new ExportUiFreeze();
let pendingSize: { w: number; h: number } | null = null;
let editor: TransactionalEditor | null = null;
let derivedDirty = true;
let derivedScore: DerivedScore | null = null;
let pendingSpecLabel = "";
let specCommitRaf = 0;
const pendingSurfPatches: Partial<SurfSettings>[] = [];
let pendingAvOffset: number | null = null;
let pendingDevicePolicy: ReturnType<typeof getDevicePolicy> | null = null;
let lastFrameHash = "";
let lastSceneState: SceneState | null = null;
const deterministicKernel = new DeterministicKernel();

// ── 外壳先挂载 ────────────────────────────────────────────────
// 必须排在渲染器之前：WebGL 创建失败时（显卡被禁用 / 沙箱 / 驱动问题）
// 会在 new WebGLRenderer() 处同步抛出，若外壳还没挂上，整页会变成一片空白。
// 先挂外壳 → 顶栏、设置始终可用，画布留空并给出可操作的报错。
// 音轨面板稍后创建（须在 player 声明之后），先给顶栏下拉占一个插槽。
const tracksSlot = document.createElement("div");
// 本页改动标记：设置面板任何一项被调整、或顶栏改名后置真（视觉偏好已存 localStorage，
// 但刷新会丢掉「本次会话里调出来的画面」，所以离开前仍给一次确认）
let surfaceDirty = false;
// 测试台模式（src/bench 入口置标记）：锁定场景编辑、不读不写用户场景存档，
// 数据来自测试台写死的 fixture（sessionStorage）。开关关闭时主项目行为零变化。
const BENCH = (window as unknown as Record<string, unknown>).__LUMI_BENCH__ === true;
// 相机对中辅助层：与画面比例层一样是纯 DOM 覆盖层，挂 body 即可（不进 3D 场景）
mountCenterGuide();
const shell = mountShell({
	step: 5,
	title: sessionStorage.getItem("lumiscore.name") ?? t("common.untitled"),
	...(BENCH ? {} : { tracks: tracksSlot }),
	aspect: createAspectOverlay().menu,
	...(BENCH
		? {}
		: {
				onTitleRename: (text) => {
					surfaceDirty = true;
					try {
						sessionStorage.setItem("lumiscore.name", text);
					} catch {
						/* noop */
					}
				},
			}),
	// 最右主按钮 = 导出（视频 / 模型 / 图片 / 工程文件）。默认文案是「下一步」，挂载后改写成「导出」。
	next: {
		onNext: () => openExportDialog(),
	},
	isDirty: () => surfaceDirty,
	onExport: () => openExportDialog(),
});

// 顶栏最右主按钮默认叫「下一步」，本页它是终点 → 把 i18n 绑定改指「导出」。
// 不能只改 textContent：applyI18n（含切换语言）会按 data-i18n 把文案刷回去。
(() => {
	const mainBtn = shell.topbar.querySelector<HTMLButtonElement>(".sh-next__main");
	if (mainBtn) {
		mainBtn.dataset.i18n = "ex.export";
		mainBtn.textContent = t("ex.export");
	}
})();

/** WebGL 不可用时的兜底界面：顶栏保留，画布留空，给出排查建议 */
function showFatal(detail: string): void {
	const hintEl = document.getElementById("hint");
	if (hintEl) hintEl.hidden = true;
	const emptyEl = document.getElementById("empty");
	if (emptyEl) emptyEl.hidden = true;
	const box = document.createElement("div");
	box.className = "p4-fatal";
	const esc = detail.replace(/[<>&]/g, (c) =>
		c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&amp;",
	);
	box.innerHTML = `
    <div class="box">
      <h2 data-i18n="p4.fatal.title"></h2>
      <p data-i18n="p4.fatal.desc"></p>
      <ul>
        <li data-i18n="p4.fatal.tip1"></li>
        <li data-i18n="p4.fatal.tip2"></li>
        <li data-i18n="p4.fatal.tip3"></li>
      </ul>
      <pre>${esc}</pre>
    </div>`;
	document.body.append(box);
	applyI18n(document.body);
}

// ── 场景 ──────────────────────────────────────────────────────
const container = document.getElementById("canvas-container")!;


const initialPolicy = initDevicePolicy();

// 渲染后端：按设备模式（auto 逐级降级 / gpu 强制高性能显卡 / cpu 低功耗软渲染）创建；
// three.js 的 WebGLRenderer 会自动选择 WebGL2/WebGL1。全部失败才落 showFatal。
function createRenderer(mode: "auto" | "gpu" | "cpu"): THREE.WebGLRenderer {
	// 抗锯齿统一关掉：dpr 1.5 下 MSAA 收益小、填充率翻数倍（第五页实测 5-10 FPS 主凶之一），
	// 低性能路径本来就是 false。保留逐级降级 fallback 链（gpu 失败 → 软 caveat 兜底）。
	const attempts: THREE.WebGLRendererParameters[] =
		mode === "gpu"
			? [
					{
						antialias: false,
						powerPreference: "high-performance",
						failIfMajorPerformanceCaveat: true,
					},
					{ antialias: false, failIfMajorPerformanceCaveat: false },
				]
			: mode === "cpu"
				? [{ antialias: false, powerPreference: "low-power" }]
				: [
						{ antialias: false, powerPreference: "high-performance" },
						{ antialias: false, failIfMajorPerformanceCaveat: false },
					];
	let lastErr: unknown;
	for (const attrs of attempts) {
		try {
			const r = new THREE.WebGLRenderer(attrs);
			r.info.autoReset = false;
			// cpu 软渲染填满率有限：像素比固定 1、无抗锯齿；gpu/auto 按 DPR 上限 2
			r.setPixelRatio(
				mode === "cpu"
					? 1
					: Math.min(window.devicePixelRatio, initialPolicy.maxDpr),
			);
			r.setSize(container.clientWidth, container.clientHeight);
			return r;
		} catch (err) {
			lastErr = err;
			console.warn("[渲染] WebGL 创建降级", attrs, err);
		}
	}
	throw lastErr;
}
/** 渲染器上下文相关资源（贴图等）：设备重建后统一 needsUpdate 重传 */
const managedTextures = new Set<THREE.Texture>();
const retainedGeometries = new Set<THREE.BufferGeometry>();

function deferGeometry(geo: THREE.BufferGeometry | null | undefined, tag: string): void {
	if (!geo || retainedGeometries.has(geo)) return;
	deferredDisposer.defer(tag, () => geo.dispose());
}

function deferTexture(tex: THREE.Texture, tag: string): void {
	managedTextures.delete(tex);
	deferredDisposer.defer(tag, () => tex.dispose());
}

function deferMaterial(
	mat: THREE.Material | THREE.Material[] | null | undefined,
	tag: string,
	withMap = false,
): void {
	if (!mat) return;
	const list = Array.isArray(mat) ? mat : [mat];
	for (const item of list) {
		if (item === inkMat) continue;
		deferredDisposer.defer(tag, () => {
			if (withMap) {
				const map = (item as THREE.MeshBasicMaterial).map;
				if (map && !managedTextures.has(map)) map.dispose();
			}
			item.dispose();
		});
	}
}
/** 挂接 WebGL 上下文丢失/恢复事件（渲染器重建后重新绑定用） */
let gpuOverlay: HTMLDivElement | null = null;
function showGpuOverlay(key: string): void {
	if (!gpuOverlay) {
		gpuOverlay = document.createElement("div");
		gpuOverlay.style.cssText =
			"position:fixed;left:50%;bottom:64px;transform:translateX(-50%);z-index:40;" +
			"padding:8px 16px;border-radius:999px;background:rgba(20,22,30,.88);color:#fff;" +
			"font-size:12.5px;backdrop-filter:blur(8px);box-shadow:0 4px 18px rgba(0,0,0,.35);pointer-events:none;";
		document.body.append(gpuOverlay);
	}
	// 绑 data-i18n 而不是只写一次文案：上下文丢失期间用户照样能切语言
	gpuOverlay.dataset.i18n = key;
	gpuOverlay.textContent = t(key);
	gpuOverlay.style.display = "block";
}
function hideGpuOverlay(): void {
	if (gpuOverlay) gpuOverlay.style.display = "none";
}
function attachRendererEvents(r: THREE.WebGLRenderer): void {
	r.domElement.addEventListener("webglcontextlost", (e) => {
		e.preventDefault();
		console.error("[渲染] WebGL 上下文丢失（GPU 重置/驱动恢复），等待自动恢复");
		epoch.bump("context-lost", "world");
		frameGraph.invalidateWorld();
		resourceTable.invalidateWorld();
		showGpuOverlay("p4.gpuLost");
	});
	r.domElement.addEventListener("webglcontextrestored", () => {
		console.info("[渲染] WebGL 上下文已恢复");
		hideGpuOverlay();
		// 恢复≠原样：GL 侧的贴图、composer 的 RenderTarget、PMREM 环境贴图全作废了。
		// 以前只把遮罩收掉，于是 GPU 重置之后必然留下黑块/残影/不更新的贴图——
		// 正是「像死模型一样赖在画面里」的一类。这里按硬重置那一档自动补回来。
		recoverGpuResources();
		// 上下文恢复是残留问题最高发的时刻：补扫一次，把还能自动修的当场修掉。
		// 延后一拍 —— recoverGpuResources 里的全量重画排在下一帧，立刻扫会看到
		// stage 刚清空、计数还没跟上的中间态，误报成「节点漂移」。
		setTimeout(() => patrol("context"), 1500);
	});
}
let renderer: THREE.WebGLRenderer;
try {
	renderer = createRenderer(getRendererMode());
} catch (err) {
	showFatal(String(err));
	throw err;
}
const epoch = new Epoch();
const frameGraph = new FrameGraph(renderer);
const frameScope = new FrameScope(renderer, frameGraph, () => epoch.value);
const deferredDisposer = new DeferredDisposer(frameScope, () => epoch.world);
const resourceTable = new ResourceTable();
frameScope.onEnd = () => deferredDisposer.drain();

const hasWebGPU =
	typeof (navigator as Navigator & { gpu?: unknown }).gpu !== "undefined";
console.info(
	`[lumiscore] renderer=WebGL${renderer.capabilities.isWebGL2 ? "2" : "1"} webgpu=${hasWebGPU ? "available" : "n/a"}`,
);
container.appendChild(renderer.domElement);
attachRendererEvents(renderer);

const scene = new THREE.Scene();
const skyColor = new THREE.Color(0xffffff); // 天空亮度复用，避免每次面板改动都新建
scene.background = new THREE.Color(0xffffff);

const camera = new THREE.PerspectiveCamera(
	FOV,
	container.clientWidth / container.clientHeight,
	1, // 相机最近也在 rMin（≈33 世界单位）之外，近裁剪面放大后不必再留 0.1
	20000, // 地面组放大 50× 后有 2 万单位长
);

// ── 选择性 Bloom（照搬测试台四源结构）：只有登记过的材质进发光缓冲 ──
// 全局 bloom 会把白底当光源，加色合成后整幅泛白、符头掉色；这里固定走选择性路径。
// 两个 EffectComposer 绑定创建时的 renderer：切换渲染设备重建 renderer 后必须一并
// 重建 bloom（见 rebuildRenderer），否则合成器仍往已 dispose 的旧上下文渲染 → 黑屏。
let bloom: ReturnType<typeof createSelectiveBloom>;
let bloomHandle: ResourceHandle;
bloom = createSelectiveBloom({
	renderer,
	scene,
	camera,
	width: container.clientWidth,
	height: container.clientHeight,
	matsOf: glowMatsOf,
});
bloom.registerFrameGraph(frameGraph);
bloomHandle = resourceTable.register("bloom", bloom, "composer");

/** glowMatsOf 的复用输出：每帧三次调用（ball/lit/ground）都写进同一个缓冲，
 *  消费端（boostBloomColors / peakLuma）每次都即时读完、不会跨次持有引用，
 *  因此复用是安全的——消除每帧三次 new 数组 + 上千个对象字面量带来的 GC 压力。 */
const _glowMatsOut: GlowMat[] = [];
const _glowMatPool: GlowMat[] = [];
/** 三条几何源当前要进发光缓冲的材质 + 各自的光效权重（每帧现取：材质会被预设重建、被拖尾/地面替换）。
 *  权重逐路径取：小球亮度/光效、点亮亮度/光效都能按路径各一份。 */
function glowMatsOf(which: "ball" | "lit" | "ground"): GlowMat[] {
	const out = _glowMatsOut;
	out.length = 0;
	let n = 0;
	const add = (m: THREE.Material | THREE.Material[], w: number) => {
		const put = (x: THREE.Material) => {
			let g = _glowMatPool[n];
			if (!g) g = _glowMatPool[n] = { mat: x, w };
			else {
				g.mat = x;
				g.w = w;
			}
			out[n++] = g;
		};
		if (Array.isArray(m)) for (const x of m) put(x);
		else put(m);
	};
	if (which === "ground") {
		add(bgGround.material, surf.glowGround);
		return out;
	}
	// 谱面和球轨都还没建（空状态 / 首帧之前）：点亮与小球两条源必然为空，
	// 提前交白卷，省掉每帧两次上千元素的热循环（peakLuma 也在按拍调用）。
	if (!allElems.length && !ballTracks.length) return out;
	if (which === "lit") {
		// 直接使用真实符头网格，不再创建圆形代理贴片；只收集本帧位于发光层的对象。
		for (const [mesh, targetIdx] of litBloomTargets) {
			if (!mesh.visible || !(mesh.layers.mask & (1 << BLOOM_LAYER))) continue;
			add(mesh.material, litGlowFor(targetIdx));
		}
		// 撞击圆晕按「点亮」源进发光缓冲（权重 = 该符头所在路径的 glowLit）
		for (const r of ringPool)
			if (r.mesh.visible && r.targetIdx >= 0) add(r.mat, litGlowFor(r.targetIdx));
		if (sparkPoints.visible) add(sparkMat, surf.glowLit);
		return out;
	}
	for (const bt of ballTracks) {
		const w = effNum("glowBall", bt.pathIdx);
		for (const b of bt.pool) {
			if (!b.visible) continue;
			add(b.material, w);
			const tr = b.userData.trail as TrailObj | undefined;
			if (tr?.mesh.visible) add(tr.mat, w);
		}
		const sp = bt.split;
		if (sp?.splitBall.visible) add(sp.splitBall.material, w);
		if (sp?.trailB.mesh.visible) add(sp.trailB.mat, w);
	}
	return out;
}

// ── 平躺（Y-up / Z-up）最小补丁 ─────────────────────────────────
// 内部构建仍沿用「立式」坐标：乐谱在 XY 平面、凸起厚度/抛物线高度沿 +Z。
// world 绕 X 轴 −90°（(x,y,z)→(x,z,−y)）让谱面平浮在世界 XZ 平面、凸起朝世界
// +Y（真正的“上”）。相机不随 world 旋转，直接在 Y-up 世界用水平轨道球（见
// applyCam）：俯角控高度、偏航绕竖直轴，永远在水面上方不会钻到谱下。
const world = new THREE.Group();
world.rotation.x = -Math.PI / 2;
world.scale.setScalar(SCORE_SCALE); // 乐谱+球+拖尾+特效整体放大，内部坐标一律不变
scene.add(world);

const stage = new THREE.Group(); // 谱面/立体层
world.add(stage);

// ── 灯光与 PBR 环境 ───────────────────────────────────────────
// v2：光源全面可控（环境光颜色/强度、主光颜色/强度/方位/仰角），另提供
// 「全局光照（无光源）」模式——关掉所有直射光，只用 PMREM 环境贴图 IBL 照明，
// 靠 scene.environmentIntensity 调整整体曝光（金属/玻璃/微表面质感最均匀）。
ensureEnvironment(renderer, scene);
const ambientLight = new THREE.AmbientLight(0xffffff, 0.85);
scene.add(ambientLight);
const keyLight = new THREE.DirectionalLight(0xffffff, 1.25);
scene.add(keyLight);
// 小球点光源按路径各一盏（见 BallTrack.light）：跟着本路径当前可见球走、颜色 = 本路径色。
// 挂在 world 里 → 位置直接用球的内部坐标；衰减按世界单位算，所以照程要乘 SCORE_SCALE。
const fillLight = new THREE.DirectionalLight(0xdfeaff, 0.4);
fillLight.position.set(-6, 5, -6);
scene.add(fillLight);
scene.add(keyLight.target); // 光追模式：target 跟随焦点（阴影投在谱面附近）
/** 把 surf.lighting 打到场景（studio=环境光+主光；ibl=纯环境贴图无光源） */
function applyLighting(): void {
	renderDirty = true;
	const L = surf.lighting;
	// 环境反射强度：three ≥ r163 支持 scene.environmentIntensity 全局缩放
	const sc = scene as THREE.Scene & { environmentIntensity?: number };
	if ("environmentIntensity" in sc) sc.environmentIntensity = L.env;
	ambientLight.intensity = L.ambient;
	ambientLight.color.setHex(L.ambientColor);
	keyLight.intensity = L.keyIntensity;
	keyLight.color.setHex(L.keyColor);
	// 辅光跟随主光（主光关=辅光同步关，保证「无光源」状态纯净）
	fillLight.intensity = L.keyIntensity * 0.32;
	const az = deg2rad(L.keyAzimuth);
	const el = deg2rad(L.keyElevation);
	// 方位角绕竖直轴、仰角抬升：位置只定方向（平行光）
	keyLight.position
		.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az))
		.multiplyScalar(12);
}

/** 光线追踪（实验）：主光实时阴影 PCFSoft（近似光追，非逐像素路径追踪）；开启有性能代价 */
function applyRT(): void {
	const on = effectiveSurf().rt;
	renderer.shadowMap.enabled = on;
	if (!on) return;
	renderer.shadowMap.type = THREE.PCFSoftShadowMap;
	renderer.shadowMap.autoUpdate = false;
	renderer.shadowMap.needsUpdate = true;
	keyLight.castShadow = true;
	keyLight.shadow.mapSize.set(1024, 1024);
	const c = 24; // 阴影相机正交范围（谱面横向长，取大覆盖）
	keyLight.shadow.camera.left = -c;
	keyLight.shadow.camera.right = c;
	keyLight.shadow.camera.top = c;
	keyLight.shadow.camera.bottom = -c;
	keyLight.shadow.camera.near = 0.5;
	keyLight.shadow.camera.far = 80;
	keyLight.shadow.bias = -0.0006;
	keyLight.target.position.set(focusX, 0, 0);
	// 谱面元素/球/轨迹线投阴影；地面/底板接收
	for (const m of stage.children) m.castShadow = true;
	for (const ch of ballGroup.children) ch.castShadow = true;
	bgGround.receiveShadow = true;
	backplate.receiveShadow = true;
}

/** 重建选择性 bloom 的两个 composer：弃旧建新，迁移四源光效权重与 bloom 参数。
 *  换渲染器时必走；后期状态自己坏了（残影/黑屏/uniform 不更新）也可以单独走这一档。 */
function rebuildPost(worldInvalid = false): void {
	const prevGlow = { ...bloom.glow };
	const prevBloomParams = bloom.params();
	if (worldInvalid) {
		frameGraph.invalidateWorld();
		resourceTable.invalidateWorld();
	} else {
		const old = bloom;
		const oldHandle = bloomHandle;
		deferredDisposer.defer("bloom", () => {
			if (resourceTable.release(oldHandle)) old.dispose();
		});
	}
	bloom = createSelectiveBloom({
		renderer,
		scene,
		camera,
		width: container.clientWidth,
		height: container.clientHeight,
		matsOf: glowMatsOf,
	});
	bloom.registerFrameGraph(frameGraph);
	bloomHandle = resourceTable.register("bloom", bloom, "composer");
	Object.assign(bloom.glow, prevGlow);
	bloom.setParams(prevBloomParams);
}

/** 上下文恢复后的自动补画：renderer 还活着，但它名下的 GL 资源已全部作废。
 *  与 rebuildRenderer 的区别是不换 canvas、不重建 renderer 本体。 */
function recoverGpuResources(): void {
	renderer.resetState();
	keyLight.shadow.map = null;
	for (const t of managedTextures) t.needsUpdate = true;
	if (groundFadeTex) groundFadeTex.needsUpdate = true;
	resetEnvironment(scene, false);
	rebuildPost(true);
	if (water) {
		bgGroup.remove(water.mesh);
		water = null;
		waterHandle = null;
		if (surf.waterOn) ensureWater();
	}
	ensureEnvironment(renderer, scene);
	applyBloomSurf();
	applyRT();
	applyLighting();
	if (allElems.length) {
		renderProg.show(t("p4.prog.device"));
		requestAnimationFrame(() => {
			buildAll();
			renderProg.done(t("p4.prog.deviceDone"));
			renderer.resetState();
			const gl = renderer.getContext();
			for (let i = 0; i < 8; i++) {
				const error = gl.getError();
				if (error === gl.NO_ERROR) break;
				console.warn("[渲染] 上下文重建后清理过期 GL 错误", error);
			}
		});
	}
	resize();
	renderer.resetState();
	const gl = renderer.getContext();
	for (let i = 0; i < 8; i++) {
		const error = gl.getError();
		if (error === gl.NO_ERROR) break;
		console.warn("[渲染] 上下文恢复后清理过期 GL 错误", error);
	}
}

/** 按 surf.device 重建渲染器（切换 gpu/cpu/auto）；旧上下文资源全部失效，
 *  统一重传贴图 + 重烘环境贴图 + 重建谱面 mesh（共享材质不再安全，保守全量重建）。 */
function rebuildRenderer(): void {
	epoch.bump("renderer-rebuild", "world");
	keyLight.shadow.map = null;
	frameGraph.invalidateWorld();
	resourceTable.invalidateWorld();
	resetEnvironment(scene, false);
	renderer.dispose();
	renderer.domElement.remove();
	try {
		renderer = createRenderer(surf.device);
	} catch (err) {
		console.warn("[渲染] 目标设备模式创建失败，回退自动降级链", err);
		renderer = createRenderer(getRendererMode());
	}
	container.appendChild(renderer.domElement);
	attachRendererEvents(renderer);
	frameGraph.replaceRenderer(renderer);
	frameScope.replaceRenderer(renderer);
	// bloom 的两个 EffectComposer 绑死旧 renderer：弃旧建新，并迁移四源光效权重与 bloom 参数
	rebuildPost(true);
	// 旧 GL 上下文下上传的贴图作废：needsUpdate 触发重传
	for (const t of managedTextures) t.needsUpdate = true;
	if (groundFadeTex) groundFadeTex.needsUpdate = true;
	ensureEnvironment(renderer, scene);
	// 水面反射平面内部纹理绑定旧上下文：弃旧建新（水面暂未开放，仅作保险）
	if (water) {
		bgGroup.remove(water.mesh);
		water = null;
		waterHandle = null;
		if (surf.waterOn) ensureWater();
	}
	if (allElems.length) {
		renderProg.show(t("p4.prog.device"));
		requestAnimationFrame(() => {
			buildAll();
			renderProg.done(t("p4.prog.deviceDone"));
			renderer.resetState();
			const gl = renderer.getContext();
			for (let i = 0; i < 8; i++) {
				const error = gl.getError();
				if (error === gl.NO_ERROR) break;
				console.warn("[渲染] 上下文重建后清理过期 GL 错误", error);
			}
		});
	}
	applyRT();
	applyLighting();
	resize();
}

// ── 第 5 页外观状态（材质/水面/视野/发光/拖尾/轨迹线，由悬浮窗控制） ──
// 状态类型 SurfSettings / LightSettings 定义在 settings-panel（与 UI 共用一份，
// 避免双份接口漂移）；材质组配置 ObjMatConfig 见 materials3d。
// 第四页保存的轨迹形状（默认抛物线）
const readTrajShape = (): "parabola" | "line" => {
	const v = sessionStorage.getItem("lumiscore.trajShape");
	return v === "line" ? "line" : "parabola";
};
let staffCount = 1;
const surf: SurfSettings = {
	renderMode: "normal",
	projection: "perspective",
	outlineColor: 0x171a1e,
	outlineWidth: 1.2,
	toonLevels: 3,
	viewRadius: 14,
	// 边缘过渡带宽度（以 viewRadius 为单位）：地面在这段里从全实淡到全透，
	// 淡到 0 的位置 = 元素硬裁剪的位置，两条线对齐才没有「中间亮、边上突然一道 cutoff」
	viewFeather: 1,
	mat: {
		score: defaultObjMat("paper"),
		ground: defaultObjMat("paper"),
		ball: defaultObjMat("flat"),
	},
	matTune: {
		score: presetDefaultTune("paper"),
		ground: presetDefaultTune("paper"),
		ball: presetDefaultTune("flat"),
	},
	selectedObject: "score",
	// ── 选择性 bloom 四源：每源「亮度」（正式画面里的颜色强度）+「光效」（发光缓冲权重）──
	// 四条亮度默认一律 0.5（用户反馈：1.0 的白底把发光和高光全冲掉了，一进来太白）
	brightBall: 0.5, // 小球/拖尾亮度（原 ballGlow：材质自发光强度）
	glowBall: 0.25, // 小球光效（进发光缓冲的 HDR 权重 0-1）
	brightLit: 0.5, // 点亮符头亮度（原 litGlow）
	glowLit: 0.25, // 点亮符头光效
	brightGround: 0.2, // 底面亮度（深色默认；浅色由场景默认切换为 0.7）
	groundWidth: 2, // 自动模式 = 谱表数 × 2
	groundWidthAuto: true,
	groundFade: 1, // 底面两侧边缘渐变强度 0-1
	glowGround: 0.08, // 底面轻微辉光：保留地面层次，避免整块白底过曝
	brightSky: 0, // 天空/背景亮度（深色默认；浅色为 0.5）
	glowSky: 0, // 天空光效（深色 0；浅色 0.05）
	bloomStrength: 1.0, // 发光缓冲的整体放大倍率
	selectiveBloom: true,
	bloomRadius: 0.5, // 光晕扩散半径
	bloomThreshold: 0.25, // 亮度阈值：发光缓冲里高于此值才出晕
	// 阈值自动钉在「本帧最亮源」下方：手动阈值一旦高于峰值，整层被高通滤成纯黑，
	// 强度/半径全成空转（看起来像滑杆坏了）。关掉即回到完全手动态。
	bloomAutoThreshold: true,
	ballLightIntensity: 0, // 小球作为点光源亮度（默认 0 = 不作光源）
	scoreGlow: 0, // 乐谱本身（未点亮谱面）自发光强度，0=不发光
	lighting: {
		ambient: 0.5, // 环境光照亮乐谱（面板项「环境光亮度」，按「亮度一律 0.5」的反馈改的）
		ambientColor: 0xffffff,
		keyColor: 0xffffff,
		keyIntensity: 1.25,
		keyAzimuth: 30,
		keyElevation: 55,
		env: 0.3,
	},
	// ── 环境 · 通用 ──
	device: "auto",
	rt: false, // 光线追踪（实验：实时阴影）
	fpsLimit: 60,
	showFps: true,
	rise: 0.015, // 凸起高度（世界单位；面板显示 ×100 → 1.5，范围 0.1–3）
	theme: "auto", // 预设点亮：auto = 跟随站点主题（强调色），或 9 套 atlas id
	sceneTheme: "auto", // 预设场景色：auto = 跟随站点强调色
	// ── 运动 · 小球 ──
	ballSize: 1 / 3, // 球半径 = 该倍数 × 一个谱线间距；原默认 0.5 偏大，按反馈缩到 2/3
	fx: {
		flashEnabled: false,
		flash: 0.8, // 短闪强度 0-1（落点符头向白 lerp）
		ringEnabled: false,
		ring: 0.8, // 圆晕强度 0-1
		ringSpread: 3.2, // 圆晕扩散倍数：终止半径 = r0×(1+倍数)
		ringDur: 0.6, // 圆晕时长（秒）
		ringWidth: 0.35, // 圆晕环带半宽（×谱线间距 staffSpace）
		ringSoft: 2, // 圆晕软边指数：2=高斯；越大越硬边
		ringWave: 0, // 冲击波：带宽随扩散变宽（末端带宽 ×(1+wave×3)）
		sparkCount: 24,
		sparkEnabled: false,
		sparkSpeed: 1.4,
		sparkSize: 0.09,
	},
	flightMs: 700, // 下落时间 ms（= 第三页 offStart 0.7s，两页首尾偏移一致）
	// ── 运动 · 拖尾 ──
	// 仅长度独立；外观与所属小球共用同一材质。
	// ── 运动 · 点亮 ──
	litEnabled: true, // 音符点亮总开关
	litFollowBall: true, // 点亮色默认跟随小球/路径色（开着时面板隐藏下面的颜色项）
	litColor: 0xffd166, // 不跟随时的自定义点亮色
	litTie: "stream", // 连音线：默认流式点亮
	litSlur: "off", // 圆滑线：默认关闭
	litFingering: "off", // 指法：默认关闭
	litChordMark: "off", // 和弦标记：默认关闭
	litLyric: "off", // 歌词：默认关闭（只控制发光，不控制显示）
	waterOn: false,
	waterAmp: 0.03,
	waterSpeed: 0.6,
	waterWaveLen: 1.4,
	waterColor: 0x16324a,
	trajShape: readTrajShape(),
	jumpHeight: 0.4,
	// ── 运动 · 路径（起点/终点线） ──
	// 距离：与第三页竖线拖拽同一份数据（SVG 用户单位，默认同 TERM_MARGIN 90）
	termLeadGap: 90,
	termTailGap: 90,
	// 高度：跟随主路径弧高（默认开）= jumpHeight × 段水平距离；关掉才吃下面的绝对值
	termLeadHFollow: true,
	termTailHFollow: true,
	termLeadH: 4, // ×谱线间距
	termTailH: 4, // ×谱线间距
	// 拖尾长度（0–500%）；颜色/亮度/透明度不再单独配置。
	trailPct: 100,
	trackLine: {
		style: "none",
		opacity: 0.45,
		color: 0x888888,
		followTrack: true,
	},
	startLine: { style: "none", opacity: 0.7, color: 0x9aa7b5 },
	endLine: { style: "none", opacity: 0.7, color: 0x9aa7b5 },
	pathNames: [], // 导入曲子后由 main.ts 更新
	pathColors: [], // 每条路径的自定义色（null = 用该路径默认色）
	pathDefaultColors: [], // 每条路径的默认色（连线页带过来的颜色）
	selectedPaths: [], // 空数组 = 全选
	pathNums: {}, // 逐路径数值覆盖（小球/点亮），缺省 = 吃上面的全局值
	pathStrs: {}, // 逐路径字符串覆盖（材质预设/光晕样式），缺省 = 吃全局
	repair: {
		patrolOn: true,
		autoApply: true,
		intervalSec: 30,
		onBoot: true,
		onSetting: true,
		onVisible: true,
		onContext: true,
	},
};

// 3D 场景设置持久化：整份 surf 存本机（lumiscore.surf3d），刷新/重开不再丢，
// 也供工程 zip 导出/导入携带（见 shell/project-state.ts）。只覆盖已存字段，缺省仍用默认。
const SURF_KEY = "lumiscore.surf3d";
// 存档可能来自旧版（缺新字段）、被改坏（NaN/字符串/越界）或别的构建，直接吃下去会让
// 后面每一层计算都带上 NaN。这里先留一份默认值快照，读完再逐项校验。
const surfDefaults = JSON.parse(JSON.stringify(surf)) as SurfSettings;
const SCENE_DEFAULTS_KEY = "lumiscore.surf3d.sceneDefaultsV2";
const GROUND_GLOW_MIGRATION_KEY = "lumiscore.surf3d.groundGlowNormalizedV1";
const BEHAVIOR_DEFAULTS_KEY = "lumiscore.surf3d.behaviorDefaultsV3";

function accentHexFor(id: string, dark: boolean): number {
	const atlas = ATLAS_BY_ID[id] ?? ATLAS_BY_ID[ATLAS_DEFAULT]!;
	return hexToNum(atlas[dark ? "dark" : "light"].primary);
}
function sceneAccentHex(): number {
	const id = surf.sceneTheme === "auto" ? getAccent() : surf.sceneTheme;
	return accentHexFor(ATLAS_BY_ID[id] ? id : ATLAS_DEFAULT, isDarkTheme());
}
function sceneDefaultPatch(): Partial<SurfSettings> {
	const dark = isDarkTheme();
	const accent = accentHexFor(getAccent(), dark);
	return {
		sceneTheme: "auto",
		mat: {
			...surfDefaults.mat,
			ground: { ...defaultObjMat("paper"), color: accent },
		},
		matTune: {
			...surfDefaults.matTune,
			ground: presetDefaultTune("paper"),
		},
		brightGround: dark ? 0.2 : 0.7,
		glowGround: 0.08,
		groundWidth: Math.max(2, staffCount * 2),
		groundWidthAuto: true,
		groundFade: 1,
		brightSky: dark ? 0 : 0.5,
		glowSky: dark ? 0 : 0.05,
		litFollowBall: true,
		lighting: {
			...surfDefaults.lighting,
			ambient: 0.5,
			ambientColor: accent,
			env: 0.3,
		},
	};
}
/** 材质组配置的防御性归一化：存档 / 工程包 / 预设里 preset 为 null 或未知值、
 *  source 非法、颜色/缩放不是有限数时，按默认材质配置补齐，避免第五页材质构造崩溃。 */
function normalizeObjMatConfig(cfg: ObjMatConfig, def: ObjMatConfig): void {
	const c = cfg as unknown as Record<string, unknown>;
	const d = def as unknown as Record<string, unknown>;
	if (c.source !== "preset" && c.source !== "network") c.source = d.source;
	if (!isAnyPreset(c.preset)) c.preset = d.preset;
	if (typeof c.tex !== "string") c.tex = d.tex;
	for (const k of ["color", "inkColor"] as const) {
		const v = c[k];
		if (v !== null && !(typeof v === "number" && Number.isFinite(v))) c[k] = d[k];
	}
	if (typeof c.texScale !== "number" || !Number.isFinite(c.texScale) || c.texScale <= 0)
		c.texScale = d.texScale;
}

/** 逐项把 surf 里的数值修成「有限数」，并对有口径要求的几项钳回合法区间；
 *  嵌套的 lighting / mat / matTune 缺项时按默认补。不认识的键原样留着。 */
function normalizeSurf(): void {
	const rec = surf as unknown as Record<string, unknown>;
	const def = surfDefaults as unknown as Record<string, unknown>;
	for (const k of Object.keys(def)) {
		const want = def[k];
		if (typeof want === "number") {
			const got = rec[k];
			rec[k] =
				typeof got === "number" && Number.isFinite(got) ? got : want;
		}
	}
	if (typeof surf.groundWidthAuto !== "boolean") surf.groundWidthAuto = true;
	if (typeof surf.selectiveBloom !== "boolean") surf.selectiveBloom = true;
	if (typeof surf.showFps !== "boolean") surf.showFps = true;
	if (typeof surf.sceneTheme !== "string") surf.sceneTheme = "auto";
	if (!Number.isInteger(surf.fpsLimit) || surf.fpsLimit < 0 || surf.fpsLimit > 240) surf.fpsLimit = 60;
	// 有明确口径的几项：越界不报错但会静默改变画面
	surf.viewRadius = clamp(surf.viewRadius, 2, 40);
	surf.viewFeather = clamp(surf.viewFeather, 0, 3);
	surf.bloomThreshold = clamp(surf.bloomThreshold, 0, 1);
	surf.bloomRadius = clamp(surf.bloomRadius, 0, 1);
	surf.groundFade = clamp(surf.groundFade, 0, 1);
	if (surf.renderMode !== "toon") surf.renderMode = "normal";
	if (surf.projection !== "orthographic") surf.projection = "perspective";
	surf.outlineColor = Number.isFinite(surf.outlineColor) ? surf.outlineColor! : 0x171a1e;
	surf.outlineWidth = clamp(surf.outlineWidth ?? 1.2, 0.2, 8);
	surf.toonLevels = Math.round(clamp(surf.toonLevels ?? 3, 1, 5));
	surf.trailPct = clamp(surf.trailPct, 0, 500);
	// 旧版本的拖尾独立外观已移除：统一由所属小球材质决定。
	for (const key of ["trailFollowBall", "trailColor", "trailAlpha", "trailIntensity"])
		delete rec[key];
	if (!surf.lighting || typeof surf.lighting !== "object") surf.lighting = structuredClone(surfDefaults.lighting);
	const light = surf.lighting as unknown as Record<string, unknown>;
	const lightDef = surfDefaults.lighting as unknown as Record<string, unknown>;
	for (const k of Object.keys(lightDef)) {
		if (typeof light[k] !== "number" || !Number.isFinite(light[k] as number))
			light[k] = lightDef[k];
	}
	if (!surf.mat || typeof surf.mat !== "object") surf.mat = structuredClone(surfDefaults.mat);
	if (!surf.matTune || typeof surf.matTune !== "object") surf.matTune = structuredClone(surfDefaults.matTune);
	for (const o of ["score", "ground", "ball"] as const) {
		if (!surf.mat[o] || typeof surf.mat[o] !== "object") surf.mat[o] = structuredClone(surfDefaults.mat[o]);
		normalizeObjMatConfig(surf.mat[o], surfDefaults.mat[o]);
		if (!surf.matTune[o] || typeof surf.matTune[o] !== "object")
			surf.matTune[o] = structuredClone(surfDefaults.matTune[o]);
		const tune = surf.matTune[o] as unknown as Record<string, unknown>;
		const tuneDef = surfDefaults.matTune[o] as unknown as Record<string, unknown>;
		for (const k of ["rough", "metal"]) {
			if (typeof tune[k] !== "number" || !Number.isFinite(tune[k] as number)) tune[k] = tuneDef[k];
		}
		surf.matTune[o].trans = clamp(
			Number.isFinite(surf.matTune[o].trans) ? surf.matTune[o].trans : 1,
			0,
			1,
		);
	}
	// 逐路径字符串（球材质预设）同样可能来自旧存档/外部工程：非法值直接丢弃
	for (const [k, v] of Object.entries(surf.pathStrs as Record<string, unknown>)) {
		if (!v || typeof v !== "object") { delete (surf.pathStrs as Record<string, unknown>)[k]; continue }
		for (const [idx, val] of Object.entries(v as Record<string, unknown>)) {
			if (!isAnyPreset(val)) delete (v as Record<string, unknown>)[idx];
		}
	}
	if (!Array.isArray(surf.pathColors)) surf.pathColors = [];
	if (!Array.isArray(surf.pathDefaultColors)) surf.pathDefaultColors = [];
	if (!Array.isArray(surf.selectedPaths)) surf.selectedPaths = [];
	if (!surf.pathNums || typeof surf.pathNums !== "object")
		surf.pathNums = {};
	if (!surf.pathStrs || typeof surf.pathStrs !== "object")
		surf.pathStrs = {};
	delete rec.ballGlowStyle;
	delete rec.ballGlowRange;
	delete (surf.pathNums as Record<string, unknown>).ballGlowRange;
	delete (surf.pathStrs as Record<string, unknown>).ballGlowStyle;
	// 撞击特效设置：老存档缺整块或个别字段，浅合并不会补 → 逐项按默认补齐
	{
		const s = surf as unknown as { fx?: Record<string, number | boolean> };
		const d = surfDefaults as unknown as { fx: Record<string, number | boolean> };
		if (!s.fx || typeof s.fx !== "object") s.fx = { ...d.fx };
		for (const k of Object.keys(d.fx)) {
			const v = s.fx[k];
			const want = d.fx[k];
			if (typeof want === "boolean") {
				if (typeof v !== "boolean") s.fx[k] = want;
			} else if (typeof v !== "number" || !Number.isFinite(v)) {
				s.fx[k] = want ?? 0;
			}
		}
	}
	// 巡检设置单独补：老存档整块都没有，浅层 Object.assign 不会替嵌套对象补洞
	const rp = surf.repair as Partial<typeof surfDefaults.repair> | undefined;
	surf.repair = { ...surfDefaults.repair, ...(rp ?? {}) };
	surf.repair.intervalSec = clamp(surf.repair.intervalSec, 5, 600);
	for (const k of ["patrolOn", "autoApply", "onBoot", "onSetting", "onVisible", "onContext"] as const) {
		if (typeof surf.repair[k] !== "boolean") surf.repair[k] = surfDefaults.repair[k];
	}
}
if (BENCH) {
	// 测试台：场景参数写死（window.__LUMI_BENCH_SURF__，src/bench/flag.ts 置入），
	// 不读用户真实存档。mat/matTune 需二级合并，浅合并会丢掉嵌套的 mat.ball 等整块。
	const preset = (window as unknown as Record<string, unknown>)
		.__LUMI_BENCH_SURF__ as Partial<SurfSettings> | undefined;
	if (preset && typeof preset === "object") {
		Object.assign(surf, preset);
		if (preset.mat && typeof preset.mat === "object")
			Object.assign(surf.mat, preset.mat);
		if (preset.matTune && typeof preset.matTune === "object")
			Object.assign(surf.matTune, preset.matTune);
	}
} else {
	try {
		const saved = JSON.parse(localStorage.getItem(SURF_KEY) ?? "null") as
			| Partial<SurfSettings>
			| null;
		if (saved && typeof saved === "object") Object.assign(surf, saved);
	} catch {
		/* 损坏的存档忽略，用默认 */
	}
}
normalizeSurf();
if (!BENCH) {
	try {
		// 仅首次把底面光效 0 迁到 0.08；其他数值不动。旧版未记录用户是否手动选过 0，
		// 因此无法区分旧默认 0 与主动设为 0；迁移标记写入后，再设 0 不会被覆盖。
		if (localStorage.getItem(GROUND_GLOW_MIGRATION_KEY) !== "1") {
			if (surf.glowGround === 0) surf.glowGround = 0.08;
			localStorage.setItem(GROUND_GLOW_MIGRATION_KEY, "1");
			localStorage.setItem(SURF_KEY, JSON.stringify(surf));
		}
	} catch {
		if (surf.glowGround === 0) surf.glowGround = 0.08;
	}
	try {
		if (localStorage.getItem(SCENE_DEFAULTS_KEY) !== "1") {
			Object.assign(surf, sceneDefaultPatch());
			localStorage.setItem(SURF_KEY, JSON.stringify(surf));
			localStorage.setItem(SCENE_DEFAULTS_KEY, "1");
		}
	} catch {
		/* 隐私模式：本次会话仍使用新默认 */
		Object.assign(surf, sceneDefaultPatch());
	}
	try {
		if (localStorage.getItem(BEHAVIOR_DEFAULTS_KEY) !== "1") {
			surf.litFollowBall = true;
			surf.fx.flashEnabled = false;
			surf.fx.ringEnabled = false;
			surf.fx.sparkEnabled = false;
			surf.trackLine.style = "none";
			surf.startLine.style = "none";
			surf.endLine.style = "none";
			localStorage.setItem(SURF_KEY, JSON.stringify(surf));
			localStorage.setItem(BEHAVIOR_DEFAULTS_KEY, "1");
		}
	} catch {
		/* 隐私模式：本次会话仍使用新默认 */
		surf.litFollowBall = true;
		surf.fx.flashEnabled = false;
		surf.fx.ringEnabled = false;
		surf.fx.sparkEnabled = false;
		surf.trackLine.style = "none";
		surf.startLine.style = "none";
		surf.endLine.style = "none";
	}
}
const startupPolicy = getDevicePolicy();
surf.device = startupPolicy.renderer;
surf.fpsLimit = Math.min(surf.fpsLimit > 0 ? surf.fpsLimit : startupPolicy.maxFps, startupPolicy.maxFps);
surf.trailPct = Math.min(surf.trailPct, startupPolicy.trailPct);
if (!startupPolicy.raytrace) surf.rt = false;
if (!startupPolicy.water) surf.waterOn = false;
if (!startupPolicy.bloom) surf.selectiveBloom = false;
if (startupPolicy.particles === 0) {
	surf.fx.sparkEnabled = false;
	surf.fx.ringEnabled = false;
}
// 主题迁移：旧的 Dark/Midnight/Neon/Sunset/Ocean 或任何不认识的存档值 → auto
if (surf.theme !== "auto" && !ATLAS_IDS.includes(surf.theme)) surf.theme = "auto";
if (surf.sceneTheme !== "auto" && !ATLAS_IDS.includes(surf.sceneTheme)) surf.sceneTheme = "auto";
let surfSaveTimer: number | undefined;
function writeSurfNow(): void {
	if (BENCH) return;
	window.clearTimeout(surfSaveTimer);
	try {
		localStorage.setItem(SURF_KEY, JSON.stringify(surf));
	} catch {
		/* 隐私模式忽略 */
	}
}
/** 防抖落盘：滑杆高频 input 时不必每次都写 localStorage */
function saveSurf(): void {
	if (BENCH) return;
	window.clearTimeout(surfSaveTimer);
	surfSaveTimer = window.setTimeout(writeSurfNow, 250);
}
window.addEventListener('lumi:flush-state', writeSurfNow);

// 背景组：地面板 + 水面同组（水面归于背景），整体跟随相机焦点平移，
// 沿谱长方向做边缘淡出——谱面元素被视野裁剪时，背景同步渐隐到页面包底色，
// 视野内外观感一致，不再出现"谱子消失了、地面还铺到天边"的割裂。
const bgGroup = new THREE.Group();
bgGroup.scale.setScalar(SCORE_SCALE); // 地面/水面跟着乐谱同比例（否则相对尺寸会缩 50 倍）
scene.add(bgGroup);
let bgGroundMat = makeBaseMaterial(
	surf.mat.ground.preset,
	overridesFor("ground"),
);
// 默认无光源：底面靠白色自发光呈现（groundGlow=0 时等效关闭）
bgGroundMat.emissive.setHex(0xffffff);
bgGroundMat.emissiveIntensity = surf.brightGround;
const GROUND_LEN = 400; // 沿谱长方向的固定长度，两端靠 alphaMap 渐隐
const bgGround = new THREE.Mesh(
	new THREE.PlaneGeometry(GROUND_LEN, Math.max(2, surf.groundWidth)),
	bgGroundMat,
);
bgGround.layers.enable(BLOOM_LAYER); // 底面是四条发光源之一（光效 0 时置黑，不进缓冲）
bgGround.rotation.x = -Math.PI / 2;
bgGround.position.set(0, -0.18, 0);
bgGround.frustumCulled = false; // 跟随焦点平移，包围盒始终覆盖相机，无需剔除
bgGroup.add(bgGround);

// 地面边缘淡出：alphaMap 横向渐变（中心实、|x|>淡出半径渐隐），随 viewRadius 重建
let groundFadeTex: THREE.CanvasTexture | null = null;
let groundFadeTimer: number | undefined;
function refreshGroundFade(): void {
	// 与 applyViewCrop 同一条线：元素在 |dx|>win 处被硬裁剪，地面必须在此之前
	// 已经淡到 0，否则裁剪线上「元素没了、地板还是实的」= 用户看到的那道分界。
	const win = Math.max(0.5, surf.viewRadius);
	const feather = Math.max(0, surf.viewFeather);
	const end = win; // u=0.5±end 处完全透明（正好是裁剪线）
	const solid = Math.min(
		0.49,
		(win / (1 + feather)) / GROUND_LEN,
	); // u∈[0.5±solid] 内完全不透明
	const e = Math.min(0.5, end / GROUND_LEN);
	const strength = Math.min(1, Math.max(0, surf.groundFade)); // 两侧边缘渐变强度
	const W = 256;
	const H = 128;
	const c = groundFadeTex?.image as HTMLCanvasElement | undefined;
	const canvas = c ?? document.createElement("canvas");
	canvas.width = W;
	canvas.height = H;
	const ctx = canvas.getContext("2d")!;
	const img = ctx.createImageData(W, H);
	for (let y = 0; y < H; y++) {
		// v = 宽度方向（局部 y → 世界 z）：0.5 是中轴线，两侧边缘淡出
		const side = Math.abs((y + 0.5) / H - 0.5) * 2;
		const across = 1 - strength * Math.pow(side, 1.5);
		for (let x = 0; x < W; x++) {
			const d = Math.abs((x + 0.5) / W - 0.5);
			const along = d <= solid ? 1 : d >= e ? 0 : 1 - (d - solid) / (e - solid);
			const v = Math.max(0, Math.min(1, along * across)) * 255;
			const i = (y * W + x) * 4;
			img.data[i] = v;
			img.data[i + 1] = v; // alphaMap 取绿色通道
			img.data[i + 2] = v;
			img.data[i + 3] = 255;
		}
	}
	ctx.putImageData(img, 0, 0);
	if (!groundFadeTex) {
		groundFadeTex = new THREE.CanvasTexture(canvas);
		bgGroundMat.alphaMap = groundFadeTex;
		bgGroundMat.transparent = true;
		bgGroundMat.needsUpdate = true;
	}
	groundFadeTex.needsUpdate = true;
}
/** 底面宽度变化：重建几何体（贴图 u/v 比例不变，无需重画） */
function rebuildGroundPlane(): void {
	deferGeometry(bgGround.geometry, "ground-geometry");
	bgGround.geometry = new THREE.PlaneGeometry(
		GROUND_LEN,
		Math.max(2, surf.groundWidth),
	);
	refreshGroundFade();
}
/** 视野半径变化 → 防抖重建淡出贴图 */
function scheduleGroundFade(): void {
	window.clearTimeout(groundFadeTimer);
	groundFadeTimer = window.setTimeout(refreshGroundFade, 120);
}
refreshGroundFade();

// 乐谱底板（内部坐标：乐谱在 XY，板放在 z<0 一层；经 world 旋转后成为 XZ 板）。
// 底板归环境「地面」管（与地面同预设/底色/贴图），乐谱设置只作用于挤出的立体谱面本身。
const backplate = new THREE.Mesh(
	new THREE.PlaneGeometry(1, 1),
	makeBaseMaterial(surf.mat.ground.preset, overridesWithColor("ground")),
);
const backplateMat = backplate.material as THREE.MeshStandardMaterial;
backplateMat.emissive.setHex(0xffffff);
backplateMat.emissiveIntensity = surf.brightGround;
backplate.position.z = -0.02;
backplate.visible = false;
backplate.userData.keepVisible = true; // 保留材质引用，但不参与视野裁剪
backplate.userData.keepHidden = true;
backplate.frustumCulled = false;
stage.add(backplate);

// 水面（世界水平；归入背景组 bgGroup 与地面同进退；不透明纯反射，
// 波浪幅度受乐谱浮起高度钳制）
let water: WaterSurface | null = null;
let waterHandle: ResourceHandle | null = null;
function ensureWater(): WaterSurface {
	if (water) return water;
	water = new WaterSurface({
		width: 120,
		depth: 40,
		x: focusX,
		z: 0,
		y: -0.12,
		color: surf.waterColor,
		maxAmplitude: 0.1,
	});
	water.setAmplitude(surf.waterAmp);
	water.setSpeed(surf.waterSpeed);
	water.setWaveLength(surf.waterWaveLen);
	water.setVisible(effectiveSurf().waterOn);
	bgGroup.add(water.mesh);
	const reflectorTarget = water.getRenderTarget();
	if (reflectorTarget) frameGraph.registerTarget("water.reflector", reflectorTarget, 1, false);
	waterHandle = resourceTable.register("water", water.mesh, "mesh");
	return water;
}

// ── 轨道相机状态 ──────────────────────────────────────────────
let focusX = 0; // 地面焦点 X（沿谱长，内部轨道单位）
let focusY = 0; // 地面焦点 Y（沿谱面高低方向，内部单位；世界 Z 取负）
let radius = 4; // 相机离锚点的直线距离
let rotX = 52; // 俯角（度）：0=贴水面平视，90=正上方垂直俯视
let rotY = 0; // 偏航（度）：绕世界 +Y 在水面上方环绕
let rotZ = 0; // 翻滚（度）：绕视线
let rMin = 1;
let rMax = 20;
let trackLength = 40;
// 相机跟随：播放中始终跟随时间轴，手动旋转/缩放只调整视角不打断跟随；
// 暂停时手动操作才接管，下次起播恢复。
let camFollowing = true;
function takeOverCamera(): void {
	if (player?.playing !== true) camFollowing = false;
}
// 相机模式：'timeline'=时间轴相机（默认，按进度平滑跟随小球，保证在视野内居中）；
// 'free'=自由相机（无任何约束，用户自由旋转缩放，双击中键聚焦当前小球）。
let camMode: "timeline" | "free" = "timeline";
/** 主路径（连线段）时间窗：lo=第一条连线出发、hi=最后一条到达，x0=首音位置。
 *  镜头只在这段跟随小球；null = 没有任何连线 → 退回按进度线性平移（老行为）。 */
let mainWin: { lo: number; hi: number; edgeHi: number; x0: number; startX: number } | null = null;
let ballTailEnd = 0;
// 自由相机用户已接管：applyCam 不再用球坐标覆盖相机位置/角度
let freeTouched = false;
const PITCH_MIN = 5; // 俯角下限：不允许钻到水面以下/与桌面齐平
const PITCH_MAX = 87; // 俯角上限：避免 gimbal
const CAM_DEFAULT = { focus: 0, r: 4 * SCORE_SCALE, rx: 52, ry: 0, rz: 0 }; // r 是世界单位，跟着 SCORE_SCALE 走，否则会被 rMin 钳死
const CAM_OFFSET_WORLD_SCALE = 0.5;
const CAM_TAN_HALF_FOV = Math.tan((FOV * Math.PI) / 360);
function effectiveProjection(): CameraProjection {
	return surf.renderMode === "toon" ? "orthographic" : (surf.projection ?? "perspective");
}
function applyToonPresentation(): void {
	const toon = surf.renderMode === "toon";
	toonOutlines.group.visible = toon;
	toonOutlines.setSize(container.clientWidth, container.clientHeight);
	toonOutlines.setStyle(surf.outlineColor ?? 0x171a1e, surf.outlineWidth ?? 1.2);
	water?.setVisible(!toon && effectiveSurf().waterOn);
	for (const bt of ballTracks) {
		bt.haloMat.visible = !toon;
		for (const b of [...bt.pool, ...(bt.split ? [bt.split.splitBall] : [])]) {
			if (b.userData.halo) (b.userData.halo as THREE.Sprite).visible = false;
		}
	}
	for (const ring of ringPool) if (toon) ring.mesh.visible = false;
	if (toon) clearSparks();
}
function setRenderMode(mode: "normal" | "toon"): void {
	if (surf.renderMode === mode) return;
	surf.renderMode = mode;
	applyBloomSurf();
	applyCam();
	applyToonPresentation();
	if (mode === "normal") {
		// 恢复正常 PBR/发光材质；不重建几何。
		toonMaterials.restore(scene);
		for (const obj of ["score", "ground", "ball"] as const) rebuildObjectMaterial(obj, surf.mat[obj]);
	}
	if (mode === "toon") toonOutlines.rebuild(stage, ballGroup, trailGroup);
	updateRenderPanel();
	panelHandle?.refresh();
	renderDirty = true;
	saveSurf();
}
function camOffsetXInternal(): number {
	return camCenterOffset * radius * CAM_TAN_HALF_FOV * CAM_OFFSET_WORLD_SCALE / SCORE_SCALE;
}
/** 当前相机在焦点平面上的水平可见半宽（轨道单位）。
 *  不能用 surf.viewRadius：那是性能裁剪半径（常为 14），与屏幕实际取景无关。 */
function camViewHalfWidthInternal(): number {
	const aspect = Number.isFinite(camera.aspect) && camera.aspect > 0 ? camera.aspect : 16 / 9;
	return Math.max(1e-4, (radius * CAM_TAN_HALF_FOV * aspect) / SCORE_SCALE
		* (camera.view?.enabled ? camera.view.width / Math.max(1, camera.view.fullWidth) : 1));
}
/** 容忍度比例对应的实际轨道距离 */
function camToleranceInternal(): number {
	return camViewHalfWidthInternal() * camCenterTol;
}
function camOffsetYInternal(): number {
	return camCenterOffsetY * radius * CAM_TAN_HALF_FOV * CAM_OFFSET_WORLD_SCALE / SCORE_SCALE;
}

// ── 相机设置持久化（lumiscore.cam3d）：模式/焦点/球坐标/居中参数/自由位姿 ──
// 与 surf3d 同一套思路：整份 JSON 存本机，刷新/重开不再丢；工程 zip 经
// project.json 的 cam 字段携带（见 shell/project-state.ts）。损坏/缺省用默认。
const CAM_KEY = "lumiscore.cam3d";
interface CamFreePose {
	x: number;
	y: number;
	z: number;
	yaw: number;
	pitch: number;
	roll: number;
	touched: boolean;
}
interface CamPrefs {
	mode: "timeline" | "free";
	focus: number;
	focusY?: number;
	r: number;
	rx: number;
	ry: number;
	rz: number;
	tol: number;
	/** 0..1，越大镜头响应越慢；旧存档没有该字段 */
	smooth?: number;
	/** true = tol 已按「视野半宽比例」保存；缺省按旧轨道单位兼容 */
	tolView?: boolean;
	off: number;
	offY?: number;
	free: CamFreePose | null;
}
function finite(v: unknown, dflt: number): number {
	return typeof v === "number" && Number.isFinite(v) ? v : dflt;
}
let camSaved: CamPrefs | null = null;
try {
	const raw = JSON.parse(localStorage.getItem(CAM_KEY) ?? "null") as CamPrefs | null;
	if (raw && typeof raw === "object") camSaved = raw;
} catch {
	/* 损坏的存档忽略，用默认 */
}
if (camSaved) {
	camMode = camSaved.mode === "free" ? "free" : "timeline";
	camFollowing = camMode === "timeline";
	radius = Math.max(0.1, finite(camSaved.r, radius));
	focusX = Math.max(0, finite(camSaved.focus, 0));
	focusY = finite(camSaved.focusY, 0);
	rotX = clamp(finite(camSaved.rx, rotX), -180, 180);
	rotY = clamp(finite(camSaved.ry, rotY), -180, 180);
	rotZ = clamp(finite(camSaved.rz, rotZ), -180, 180);
}

const deg2rad = (d: number): number => (d * Math.PI) / 180;

applyLighting(); // 初始光照（surf / deg2rad 均已就绪）
// applyBloomSurf 不能放这里：它要量发光缓冲的峰值，而那份数据（ballTracks /
// targetMeshes）在文件后段才声明，此刻取会踩 TDZ。挪到 animate 启动前那一行。

let lastPlayPanelSync = 0;
function applyCam(sync = true): void {
	renderDirty = true;
	// 自由相机且用户已接管：保持用户摆好的位置/角度，不被球坐标覆盖
	if (camMode === "free" && freeTouched) {
		if (sync) syncPanel();
		return;
	}
	// 地面十字坐标：X 沿谱长，Y 沿谱面高低方向（内部 +Y = 世界 -Z）。
	// 偏移直接移动轨道焦点，世界位移随相机半径缩放，保持不同高度下相近的视觉校正量。
	const fx = (focusX + camOffsetXInternal()) * SCORE_SCALE;
	const fz = -(focusY + camOffsetYInternal()) * SCORE_SCALE;
	const theta = deg2rad(camMode === "free" ? rotX : clamp(rotX, PITCH_MIN, PITCH_MAX));
	const phi = deg2rad(rotY);
	const rh = radius * Math.cos(theta);
	camera.position.set(
		fx + rh * Math.sin(phi),
		radius * Math.sin(theta),
		fz + rh * Math.cos(phi),
	);
	camera.up.set(0, 1, 0);
	camera.lookAt(fx, 0, fz);
	if (rotZ) camera.rotateZ(deg2rad(rotZ));
	updateSceneProjection(camera, effectiveProjection(), camera.position.distanceTo(
		new THREE.Vector3(fx, 0, fz),
	));
	if (sync) syncPanel();
}

// ── 相机面板：焦点 x + 高度 r / 旋转 x/y/z（滑轨 + 手动输入）──
const focusInput = document.getElementById("focusX")! as HTMLInputElement;
const radiusInput = document.getElementById("radius")! as HTMLInputElement;
const radiusSlide = document.getElementById("radiusSlide")! as HTMLInputElement;
const rxInput = document.getElementById("rotX")! as HTMLInputElement;
const rxSlide = document.getElementById("rotXSlide")! as HTMLInputElement;
const ryInput = document.getElementById("rotY")! as HTMLInputElement;
const rySlide = document.getElementById("rotYSlide")! as HTMLInputElement;
const rzInput = document.getElementById("rotZ")! as HTMLInputElement;
const rzSlide = document.getElementById("rotZSlide")! as HTMLInputElement;
// 自由相机：世界位置 xyz + 姿态角（偏航/俯仰/翻滚），直接读写 camera 矩阵
const freeNum = (id: string): HTMLInputElement =>
	document.getElementById(id)! as HTMLInputElement;
const freeInputs = {
	x: [freeNum("freeXSlide"), freeNum("freeX")],
	y: [freeNum("freeYSlide"), freeNum("freeY")],
	z: [freeNum("freeZSlide"), freeNum("freeZ")],
	yaw: [freeNum("freeYawSlide"), freeNum("freeYaw")],
	pitch: [freeNum("freePitchSlide"), freeNum("freePitch")],
	roll: [freeNum("freeRollSlide"), freeNum("freeRoll")],
} as const;
const camSetTimeline = document.getElementById("camSetTimeline")!;
const camSetFree = document.getElementById("camSetFree")!;
// 居中跟随：容忍度 = 球可偏离画面中心多少（按视野半宽比例）后才开始追；
// 平滑度 = 越过死区后镜头响应的快慢。偏移只移动构图中心。
const camTolSlide = document.getElementById("camTolSlide")! as HTMLInputElement;
const camTolInput = document.getElementById("camTol")! as HTMLInputElement;
const camSmoothSlide = document.getElementById("camSmoothSlide")! as HTMLInputElement;
const camSmoothInput = document.getElementById("camSmooth")! as HTMLInputElement;
const camOffSlide = document.getElementById("camOffSlide")! as HTMLInputElement;
const camOffInput = document.getElementById("camOff")! as HTMLInputElement;
const camOffYSlide = document.getElementById("camOffYSlide")! as HTMLInputElement;
const camOffYInput = document.getElementById("camOffY")! as HTMLInputElement;
// 存档里有居中参数 → 先写回输入框（bindSliderPair 的初值填充要吃到它）
if (camSaved) {
	const savedTol = finite(camSaved.tol, 0.08);
	const ts = String(camSaved.tolView === true ? savedTol : legacyToleranceToViewRatio(savedTol, camViewHalfWidthInternal()));
	const ss = String(finite(camSaved.smooth, 0.45));
	const os = String(finite(camSaved.off, 0));
	const osY = String(finite(camSaved.offY, 0));
	camTolSlide.value = ts;
	camTolInput.value = ts;
	camOffSlide.value = os;
	camOffInput.value = os;
	camOffYSlide.value = osY;
	camOffYInput.value = osY;
}
const savedCamTol = Number(camTolSlide.value) || 0;
let camCenterTol = clamp(savedCamTol, 0, 0.5);
let camFollowSmooth = clamp(Number(camSmoothSlide.value) || 0, 0, 1);
let camCenterOffset = clamp(Number(camOffSlide.value) || 0, -3, 3);
let camCenterOffsetY = clamp(Number(camOffYSlide.value) || 0, -3, 3);
let camAnchorX = focusX;
/** 最近一帧内核给出的原始跟随目标，供暂停时判断相机是否仍需收尾 */
let lastCameraTargetX = focusX;
/** 预览层黏住的跟随球；确定性内核仍输出无状态目标，seek/导出可复现。 */
let cameraFollowBallId: string | null = null;
let cameraFollowVelocityX = 0;
let lastCameraFollowTime: number | null = null;
let lastCameraFollowX = 0;
const syncCamTol = bindSliderPair(camTolSlide, camTolInput, (v) => {
	camCenterTol = clamp(v, 0, 0.5);
	renderDirty = true;
	saveCamPrefs();
}, { min: 0, max: 0.5 });
const syncCamSmooth = bindSliderPair(camSmoothSlide, camSmoothInput, (v) => {
	camFollowSmooth = clamp(v, 0, 1);
	renderDirty = true;
	saveCamPrefs();
}, { min: 0, max: 1 });
/** 偏移只移动显示锚点，不改变播放时间；X/Y 都按高度归一化。 */
let camOffRaf = 0;
const scheduleCamOffsetSync = (): void => {
	if (camOffRaf) return;
	camOffRaf = requestAnimationFrame(() => {
		camOffRaf = 0;
		if (camMode !== "timeline") return;
		// 偏移只进入 applyCam 的画面位置，不需要重新选择跟随球或推进时间。
		renderDirty = true;
		applyCam();
	});
};
const syncCamOff = bindSliderPair(camOffSlide, camOffInput, (v) => {
	camCenterOffset = v;
	saveCamPrefs();
	scheduleCamOffsetSync();
}, { min: -3, max: 3 });
const syncCamOffY = bindSliderPair(camOffYSlide, camOffYInput, (v) => {
	camCenterOffsetY = v;
	saveCamPrefs();
	scheduleCamOffsetSync();
}, { min: -3, max: 3 });
syncCamTol(camCenterTol);
syncCamSmooth(camFollowSmooth);
syncCamOff(camCenterOffset);
syncCamOffY(camCenterOffsetY);
camOffSlide.addEventListener("pointerdown", () => showCenterGuide());
camOffYSlide.addEventListener("pointerdown", () => showCenterGuide());
const hideGuideIfShown = (): void => {
	if (isCenterGuideShown()) hideCenterGuide();
};
window.addEventListener("pointerup", hideGuideIfShown);
window.addEventListener("pointercancel", hideGuideIfShown);
// 数字框手动输入时也给参考线
camOffInput.addEventListener("focus", () => showCenterGuide());
camOffInput.addEventListener("blur", () => hideCenterGuide());
camOffYInput.addEventListener("focus", () => showCenterGuide());
camOffYInput.addEventListener("blur", () => hideCenterGuide());
// ── 顶栏「工具 ▾」：首尾 Mid 偏移量 = 第三页「播放 → 起点/终点留白」同一份数据
// （进来先读第三页的值，改完写回 store，回第三页看到的就是这个数） ──
const axisLeadSlide = document.getElementById("axisLeadSlide")! as HTMLInputElement;
const axisLeadNum = document.getElementById("axisLeadNum")! as HTMLInputElement;
const axisTailSlide = document.getElementById("axisTailSlide")! as HTMLInputElement;
const axisTailNum = document.getElementById("axisTailNum")! as HTMLInputElement;
bindSliderPair(axisLeadSlide, axisLeadNum, (v) => setAxisLead(v));
bindSliderPair(axisTailSlide, axisTailNum, (v) => setAxisTail(v));
// ── 工具下拉：相机模式（自绘下拉，不用浏览器原生 select） ──
const rad2deg = (r: number): number => (r * 180) / Math.PI;
const camModeOptions = (): { v: string; l: string }[] => [
	{ v: "timeline", l: t("cam.mode.timeline") },
	{ v: "free", l: t("cam.mode.free") },
];
/** 切换相机模式：下拉与命令面板/快捷键共用同一入口 */
function setCamMode(v: string): void {
	camMode = v === "free" ? "free" : "timeline";
	camFollowing = camMode === "timeline";
	freeTouched = false; // 切模式时先按当前球坐标初始化一次，再交给用户自由控制
	camModePick?.setValue(camMode);
	applyCamModeUI();
	applyCam();
}
let camModePick: ReturnType<typeof createSelect> | null = null;
camModePick = createSelect({
	options: camModeOptions(),
	value: camMode,
	ariaLabel: t("cam.mode"),
	onChange: setCamMode,
});
document.getElementById("camModePick")!.append(camModePick.el);

// ── 工具 → 渲染：正常 3D / 三渲二、投影和轮廓 ──
const renderModePick = createSelect({
	options: [
		{ v: "normal", l: t("render.normal") },
		{ v: "toon", l: t("render.toon") },
	],
	value: surf.renderMode ?? "normal",
	onChange: (v) => setRenderMode(v === "toon" ? "toon" : "normal"),
});
document.getElementById("renderModePick")!.append(renderModePick.el);
/** 切换投影：下拉与命令面板/快捷键共用同一入口 */
function setProjection(v: "perspective" | "orthographic"): void {
	if (surf.renderMode === "toon") return; // 三渲二锁定正交，与下拉禁用口径一致
	surf.projection = v;
	updateRenderPanel();
	applyCam();
	saveCamPrefs();
	saveSurf();
	renderDirty = true;
}
const projectionPick = createSelect({
	options: [
		{ v: "perspective", l: t("render.perspective") },
		{ v: "orthographic", l: t("render.orthographic") },
	],
	value: effectiveProjection(),
	onChange: (v) => setProjection(v === "orthographic" ? "orthographic" : "perspective"),
});
document.getElementById("projectionPick")!.append(projectionPick.el);
const outlineWidthSlide = document.getElementById("outlineWidth") as HTMLInputElement;
const outlineWidthNum = document.getElementById("outlineWidthNum") as HTMLInputElement;
const toonLevelsSlide = document.getElementById("toonLevels") as HTMLInputElement;
const toonLevelsNum = document.getElementById("toonLevelsNum") as HTMLInputElement;
const outlineColorInput = document.getElementById("outlineColor") as HTMLInputElement;
function updateRenderPanel(): void {
	const toon = surf.renderMode === "toon";
	renderModePick.setValue(surf.renderMode ?? "normal");
	projectionPick.setValue(effectiveProjection());
	projectionPick.setDisabled(toon);
	outlineWidthSlide.value = String(surf.outlineWidth ?? 1.2);
	outlineWidthNum.value = String(surf.outlineWidth ?? 1.2);
	toonLevelsSlide.value = String(surf.toonLevels ?? 3);
	toonLevelsNum.value = String(surf.toonLevels ?? 3);
	outlineColorInput.value = "#" + (surf.outlineColor ?? 0x171a1e).toString(16).padStart(6, "0");
	toonLevelsSlide.disabled = !toon;
	toonLevelsNum.disabled = !toon;
	const note = document.getElementById("renderModeNote");
	if (note) {
		note.removeAttribute("data-i18n");
		note.textContent = toon
			? t("render.toonNote") + " " + t("render.orthoLocked")
			: t("render.normalNote");
	}
}
bindSliderPair(outlineWidthSlide, outlineWidthNum, (v) => {
	surf.outlineWidth = clamp(v, 0.2, 8);
	toonOutlines.setStyle(surf.outlineColor ?? 0x171a1e, surf.outlineWidth);
	renderDirty = true;
	saveSurf();
});
bindSliderPair(toonLevelsSlide, toonLevelsNum, (v) => {
	surf.toonLevels = Math.round(clamp(v, 1, 5));
	renderDirty = true;
});
outlineColorInput.addEventListener("input", () => {
	surf.outlineColor = Number.parseInt(outlineColorInput.value.slice(1), 16);
	toonOutlines.setStyle(surf.outlineColor, surf.outlineWidth ?? 1.2);
	renderDirty = true;
	saveSurf();
});
updateRenderPanel();

/** 模式决定相机 tab 里露哪一套：时间轴=焦点/容忍度/半径/角度，自由=xyz+三角度 */
function applyCamModeUI(): void {
	camSetTimeline.hidden = camMode !== "timeline";
	camSetFree.hidden = camMode !== "free";
}
applyCamModeUI();
// 存档里是自由相机且用户当时已接管 → 把六个框填回存档位姿并打到相机上
// （applyFreePose 会置 freeTouched，applyCam 从此不再用球坐标覆盖它）
if (camMode === "free" && camSaved?.free) {
	const f = camSaved.free;
	const put = (pair: readonly [HTMLInputElement, HTMLInputElement], v: number): void => {
		const s = String(Math.round(v * 100) / 100);
		pair[0].value = s;
		pair[1].value = s;
	};
	put(freeInputs.x, finite(f.x, 0));
	put(freeInputs.y, finite(f.y, 300));
	put(freeInputs.z, finite(f.z, 300));
	put(freeInputs.yaw, finite(f.yaw, 0));
	put(freeInputs.pitch, finite(f.pitch, 0));
	put(freeInputs.roll, finite(f.roll, 0));
	if (f.touched) applyFreePose();
}

// ── 工具下拉的两个 tab：相机 / 时间 ──
{
	const tabs = Array.from(
		document.querySelectorAll<HTMLElement>("#camPanel .cam-tab"),
	);
	const panes = Array.from(
		document.querySelectorAll<HTMLElement>("#camPanel .cam-pane"),
	);
	for (const t of tabs) {
		t.addEventListener("click", () => {
			for (const o of tabs) o.classList.toggle("is-on", o === t);
			for (const p of panes) p.hidden = p.dataset.pane !== t.dataset.tab;
			if (t.dataset.tab === "fix") {
				// 打开就重扫一遍（只判定不动手）：面板关着时巡检照跑，
				// 但列表必须拿当下的判定回填，不能显示上一次的旧结论
				lastPatrolAt = Date.now();
				renderFixList(runSelfCheck(false));
				paintFixDiag();
			}
		});
	}
}

// ── 修复页签：自检 + 巡检调度 + 四级手动刷新 ──────────────────────
// 思路：能靠确定性信号判定的问题都写成一个「检测 + 修法」对。修法可以自动执行
// （巡检开着且没关自动修复），但每一项永远同时给手动按钮——自动只是省事，
// 不是唯一路径；用户关掉自动修复后，同一批问题照样逐条按得动。
type FixLevel = "ok" | "auto" | "fixable" | "manual";
interface FixItem {
	id: string;
	level: FixLevel;
	detail: string;
	/** level=fixable / manual 时的手动入口（fixable = 能自动修但这次没动手） */
	fix?: () => void;
	fixLabel?: string;
}

/** buildAll 结束时 stage 的子节点数：之后对不上就说明有节点是在重建之外被加/减的 */
let stageBuiltCount = 0;
/** 载入本页时上游 XML 的长度：之后变了说明第 2/3 页改过谱而本页没重画 */
let bootXmlLen = 0;
/** 上一次自检的资源计数，用来判断是不是单调增长（疑似泄漏） */
let fixBaseline: { geo: number; tex: number } | null = null;

/** 内联看门狗（index.html 头部那段）公开的装配状态：ready=模块顶层求值全部走完，
 *  err=走完之前收到的第一条脚本运行时错误原文。 */
interface AsmState {
	ready: boolean;
	err: string;
}
function asmState(): AsmState {
	const w = window as unknown as { __lumiAsm?: Partial<AsmState> };
	return { ready: w.__lumiAsm?.ready ?? false, err: w.__lumiAsm?.err ?? "" };
}

/** 必须由脚本装配出来的控件容器，按各自在 main.ts 里的装配点先后排列（950 → 1552 → 7449），
 *  缺哪个就说明求值停在哪一段——顺序本身就是诊断线索。
 *  空着 = 顶层求值中途抛错，后半段一个都没执行：页面看着正常，下拉却全没了。 */
const ASM_SLOTS: { id: string; min?: number; probe?: () => boolean }[] = [
	{ id: "camModePick", min: 1 },
	{ id: "fixPatrol", min: 6 },
	{ id: "surfPanel", probe: () => !!document.querySelector(".sp-host") },
];

/** 找出没装上的容器名 */
function missingAsmSlots(): string[] {
	return ASM_SLOTS.filter((s) => {
		if (s.probe) return !s.probe();
		const el = document.getElementById(s.id);
		return !el || el.children.length < (s.min ?? 1);
	}).map((s) => s.id);
}

/** 当前谱面的 x 跨度（含 2 个单位余量）：越界的就是不属于这张谱的旧节点 */
function scoreXSpan(): { lo: number; hi: number } {
	let lo = Infinity;
	let hi = -Infinity;
	for (const e of allElems) {
		const x0 = e.worldX - e.w / 2;
		const x1 = e.worldX + e.w / 2;
		if (x0 < lo) lo = x0;
		if (x1 > hi) hi = x1;
	}
	return Number.isFinite(lo)
		? { lo: lo - 2, hi: hi + 2 }
		: { lo: -Infinity, hi: Infinity };
}

/** 找出不属于当前谱面的节点，但不摘除。
 *  只认「x 区间完全落在谱面之外」这一条硬证据，宁可漏报也不误删用户的谱。 */
function findStaleNodes(): THREE.Object3D[] {
	const span = scoreXSpan();
	return stage.children.filter((m) => {
		if (m.userData.keepVisible) return false;
		const x0 = m.userData.worldX0 as number | undefined;
		if (x0 === undefined) return false;
		const x1 = (m.userData.worldX1 as number | undefined) ?? x0;
		return x1 < span.lo || x0 > span.hi;
	});
}

/** 摘除给定节点并释放其 GPU 资源 */
function removeStaleNodes(list: THREE.Object3D[]): number {
	for (const o of list) {
		stage.remove(o);
		const m = o as THREE.Mesh;
		deferGeometry(m.geometry, "stale-geometry");
		deferMaterial(m.material, "stale-material", true);
	}
	return list.length;
}

async function reloadScoreData(): Promise<void> {
	const xml = sessionStorage.getItem("lumiscore.xml");
	if (!xml) return;
	await renderScore(
		sessionStorage.getItem("lumiscore.name") ?? t("common.untitled"),
		xml,
	);
	if (!BENCH) await initPlayer();
}

/** 跑一轮自检。
 *  apply=true  → 检出的问题当场修掉，条目记为 auto；
 *  apply=false → 只判定不动手，条目记为 fixable，修法挂在按钮上。
 *  两种情况下条目都带 fix 闭包：自动只是省一次点击，不是唯一路径。
 */
function runSelfCheck(apply: boolean): FixItem[] {
	const out: FixItem[] = [];
	const i = renderer.info;

	// 1) 场景树残留：x 落在当前谱面之外的节点（上一张谱没重画干净）+ 节点数漂移
	//    （buildAll 中途报错会少建一半，只靠 x 判不出来）
	const stale = allElems.length ? findStaleNodes() : [];
	const removed = stale.length && apply ? removeStaleNodes(stale) : 0;
	const drift = Math.abs(stage.children.length - stageBuiltCount);
	if (stale.length)
		out.push({
			id: "residue",
			level: apply ? "auto" : "fixable",
			detail: apply
				? t("fix.residueRemoved", { n: removed })
				: t("fix.residueFound", { n: stale.length }),
			fixLabel: t("fix.residueSweep"),
			fix: () => removeStaleNodes(findStaleNodes()),
		});
	else if (drift > 0)
		out.push({
			id: "residue",
			level: "manual",
			detail: t("fix.residueDrift", { n: drift }),
			fixLabel: t("fix.scene"),
			fix: rebuildSceneTier,
		});
	else
		out.push({
			id: "residue",
			level: "ok",
			detail: t("fix.residueOk", { n: stage.children.length }),
		});

	// 2) 发光层可达性。两种「拖了没反应」：
	//    ① 峰值为 0 —— 四条源（小球/点亮/底面/天空）的光效全是 0，缓冲里根本没有光源；
	//    ② 阈值 ≥ 峰值 —— 高通把整层滤成纯黑。开着「阈值自动」时这多半只是派生值
	//       还没补算（页面在后台 rAF 被节流就是一例），所以先现算一遍再判；
	//       手动态就是用户自己的设置了，只给按钮。
	const peak = bloom.peakLuma();
	if (peak <= 0 && !allElems.length)
		// 谱面还没建出来（刚进页面 / 空状态）：峰值为 0 属正常，别报成故障
		out.push({ id: "bloom", level: "ok", detail: t("fix.bloomIdle") });
	else if (peak <= 0)
		out.push({
			id: "bloom",
			level: "manual",
			detail: t("fix.bloomNoSource"),
		});
	else {
		if (apply && surf.bloomAutoThreshold) syncBloomThreshold();
		const gated = surf.bloomThreshold >= peak;
		out.push({
			id: "bloom",
			level: gated ? "manual" : "ok",
			detail: gated
				? t("fix.bloomGated", {
						thr: surf.bloomThreshold.toFixed(2),
						peak: peak.toFixed(2),
					})
				: t("fix.bloomOk", {
						thr: surf.bloomThreshold.toFixed(2),
						peak: peak.toFixed(2),
					}),
			fixLabel: surf.bloomAutoThreshold
				? t("fix.bloomRecalc")
				: t("sp.bloomAuto"),
			fix: () => {
				if (surf.bloomAutoThreshold) syncBloomThreshold();
				else applySurf({ bloomAutoThreshold: true });
			},
		});
	}

	// 3) 网络贴图掉缓存（材质说要贴图，缓存里却没有 → 画面是纯色）
	const lostTex: ("score" | "ground" | "ball")[] = [];
	for (const o of ["score", "ground", "ball"] as const) {
		const cfg = surf.mat[o];
		if (cfg.source === "network" && cfg.tex && !texObjDone.has(`${o}|${cfg.tex}`))
			lostTex.push(o);
	}
	if (lostTex.length) {
		if (apply) for (const o of lostTex) applyTexAsync(o, surf.mat[o]);
		out.push({
			id: "tex",
			level: apply ? "auto" : "fixable",
			detail: apply
				? t("fix.texReloaded", { n: lostTex.length })
				: t("fix.texMissing", { n: lostTex.length }),
			fixLabel: t("fix.texReload"),
			fix: () => {
				// 只重拉缓存里没有的那几组：已经加载成功的别重复传一遍显存
				for (const o of ["score", "ground", "ball"] as const) {
					const cfg = surf.mat[o];
					if (cfg.source === "network" && cfg.tex) applyTexAsync(o, cfg);
				}
			},
		});
	} else
		out.push({
			id: "tex",
			level: "ok",
			detail: t("fix.texOk"),
			fixLabel: t("fix.texReload"),
			fix: () => {
				for (const o of ["score", "ground", "ball"] as const)
					applyTexAsync(o, surf.mat[o]);
			},
		});

	// 4) 音频被浏览器挂起（有 player 却没在跑）：resume 是唯一解，也绝对安全
	let audioState = "";
	try {
		audioState = player ? getContext().state : "";
	} catch {
		audioState = "";
	}
	if (audioState === "suspended") {
		if (apply) void getContext().resume().catch(() => undefined);
		out.push({
			id: "audio",
			level: apply ? "auto" : "fixable",
			detail: apply ? t("fix.audioResumed") : t("fix.audioSuspended"),
			fixLabel: t("fix.audioRetry"),
			fix: () => {
				void getContext().resume().catch(() => undefined);
			},
		});
	} else if (audioState)
		out.push({
			id: "audio",
			level: "ok",
			detail: t("fix.audioOk"),
			fixLabel: t("fix.audioRetry"),
			fix: () => {
				void getContext().resume().catch(() => undefined);
			},
		});

	// 5) 上游数据与本页场景不一致（第 2/3 页改过谱）。
	//    重画会打断播放，绝不自动做 —— 只给入口。
	const nowXml = (sessionStorage.getItem("lumiscore.xml") ?? "").length;
	if (bootXmlLen > 0 && nowXml > 0 && nowXml !== bootXmlLen)
		out.push({
			id: "upstream",
			level: "manual",
			detail: t("fix.upstreamStale", { a: bootXmlLen, b: nowXml }),
			fixLabel: t("fix.upstreamReload"),
			fix: () => void reloadScoreData(),
		});
	else
		out.push({ id: "upstream", level: "ok", detail: t("fix.upstreamOk") });

	// 6) 资源账本趋势（只报不删：判不出「合法共享」和「泄漏」，删错就是黑模）
	const grew =
		fixBaseline !== null &&
		(i.memory.geometries > fixBaseline.geo + Math.max(20, fixBaseline.geo * 0.25) ||
			i.memory.textures > fixBaseline.tex + Math.max(6, fixBaseline.tex * 0.25));
	if (grew && fixBaseline)
		out.push({
			id: "res",
			level: "manual",
			detail: t("fix.resGrew", {
				g0: fixBaseline.geo,
				g: i.memory.geometries,
				t0: fixBaseline.tex,
				t: i.memory.textures,
			}),
			fixLabel: t("fix.post"),
			fix: rebuildPostTier,
		});
	else
		out.push({
			id: "res",
			level: "ok",
			detail: t("fix.resOk", {
				g: i.memory.geometries,
				t: i.memory.textures,
				p: i.programs?.length ?? 0,
			}),
		});
	fixBaseline = { geo: i.memory.geometries, tex: i.memory.textures };

	// 7) GL 上下文状态
	if (renderer.getContext().isContextLost?.() ?? false)
		out.push({
			id: "ctx",
			level: "manual",
			detail: t("fix.ctxLost"),
			fixLabel: t("fix.context"),
			fix: () => void resetContextTier(),
		});
	else out.push({ id: "ctx", level: "ok", detail: t("fix.ctxOk") });

	// 9) 渲染循环心跳：rAF 链断了（切后台被节流后没恢复）画面就冻住
	const stalled = !document.hidden && !exportHold && performance.now() - lastFrameAt > 4000;
	if (stalled && apply) ensureLoop();
	if (stalled)
		out.push({
			id: "loop",
			level: apply ? "auto" : "fixable",
			detail: apply
				? t("fix.loopRestarted")
				: t("fix.loopStalled", {
						s: ((performance.now() - lastFrameAt) / 1000).toFixed(1),
					}),
			fixLabel: t("fix.loopRetry"),
			fix: ensureLoop,
		});
	else
		out.push({
			id: "loop",
			level: "ok",
			detail: exportHold
				? t("fix.loopExport")
				: t("fix.loopOk", { s: ((performance.now() - lastFrameAt) / 1000).toFixed(1) }),
		});

	// 10) 外壳装配：顶层求值一旦中断，自绘下拉、巡检面板、场景窗这些「脚本造出来的控件」
	//     根本不存在，而页面骨架看着一切正常——内联看门狗会弹横幅，这里留下可复查的账。
	{
		const empty = missingAsmSlots();
		const st = asmState();
		if (!empty.length && st.ready)
			out.push({
				id: "asm",
				level: "ok",
				detail: t("fix.asmOk", {
					n: document.querySelectorAll(".sh-select").length,
				}),
			});
		else {
			const parts: string[] = [
				empty.length
					? t("fix.asmEmpty", { ids: empty.join(" · ") })
					: t("fix.asmNoReport"),
				st.err ? t("fix.asmErr", { msg: st.err }) : t("fix.asmNoErr"),
			];
			out.push({
				id: "asm",
				level: "manual",
				detail: parts.join(" · "),
				fixLabel: t("fix.asmReload"),
				fix: () => location.reload(),
			});
		}
	}

	// 11) 时间轴一致性：time 是否随画面 x 单调（残余音符 / 轨迹断裂的根因）。
	//     regressions 是硬不变量（绑定末尾 enforce 后必须为 0，运行时不改 .time）；
	//     diverged / longEdges 在变速谱里可能天然 >0（x 与 time 非线性），只作信息展示。
	//     无论是否异常都留一个「重算」按钮给用户手动兜底（该问题难以一次性根除）。
	{
		const d = diagnoseTimeline();
		const bad = d.regressions > 0;
		if (bad && apply) recomputeTimeline();
		const info = `倒退 ${d.regressions} · 偏离 ${d.diverged} · 长跨度边 ${d.longEdges}`;
		out.push({
			id: "timeline",
			level: bad ? (apply ? "auto" : "fixable") : "ok",
			detail:
				(bad ? (apply ? t("fix.timelineRepaired") : t("fix.timelineFound")) : t("fix.timelineOk")) +
				`（${info}）`,
			fixLabel: t("fix.timelineReload"),
			fix: recomputeTimeline,
		});
	}

	// 12) 分裂球口径：中心落点必须是真实分支音符，主副球各阶段共用同步时间窗。
	//     只在「确实存在分裂计划」时显示条目；没有任何分叉的谱子不刷无关的正常项。
	//     该项只重建球轨，不碰 playTargets.time，因此不会与第 11 项互相覆盖。
	{
		const plans = readSplitPlansForCheck();
		const planned = plans.filter((p) => p.branches).length;
		if (planned > 0) {
			const problems = diagnoseSplitBranches(plans);
			const bad = problems.length > 0;
			if (bad && apply) repairSplitBranches();
			const issueText = problems
				.flatMap((p) => p.issues.map((i) => `#${p.track + 1} ${t("fix.split.issue." + i.code)}`))
				.slice(0, 3)
				.join("；");
			out.push({
				id: "split",
				level: bad ? (apply ? "auto" : "fixable") : "ok",
				detail: bad
					? (apply ? t("fix.splitRepaired", { n: problems.length }) : t("fix.splitFound", { detail: issueText }))
					: t("fix.splitOk"),
				fixLabel: t("fix.splitRepair"),
				fix: repairSplitBranches,
			});
		}
	}

	return out;
}

const fixDiagEl = document.getElementById("fixInfo");
const fixListEl = document.getElementById("fixList");
const fixStampEl = document.getElementById("fixStamp");

function renderFixList(items: FixItem[]): void {
	if (!fixListEl || !camPanelShown()) return;
	fixListEl.textContent = "";
	for (const it of items) {
		const row = document.createElement("div");
		row.className = "fix-item fix-item--" + it.level;
		const mark = document.createElement("span");
		mark.className = "fix-item__mark";
		mark.textContent =
			it.level === "ok"
				? "✓"
				: it.level === "auto"
					? "⚙"
					: it.level === "fixable"
						? "◆"
						: "!";
		const name = document.createElement("span");
		name.className = "fix-item__name";
		name.textContent = t("fix.item." + it.id);
		const detail = document.createElement("span");
		detail.className = "fix-item__detail";
		detail.textContent = it.detail;
		row.append(mark, name, detail);
		// auto 档也留按钮：修过一次不等于以后不用再修，而且用户有权手动重来
		if (it.fix) {
			const btn = document.createElement("button");
			btn.type = "button";
			btn.className = "sh-btn sh-btn--sm fix-item__btn";
			btn.textContent = it.fixLabel ?? t("fix.run");
			btn.addEventListener("click", () => {
				it.fix?.();
				renderFixList(runSelfCheck(false));
				paintFixDiag();
			});
			row.append(btn);
		}
		fixListEl.append(row);
	}
	if (fixStampEl)
		fixStampEl.textContent = t("fix.stamp", {
			time: new Date(lastPatrolAt || Date.now()).toLocaleTimeString(),
			n: items.filter((x) => x.level !== "ok").length,
		});
}
function paintFixDiag(): void {
	if (!fixDiagEl || !camPanelShown()) return;
	const i = renderer.info;
	fixDiagEl.textContent = [
		`${t("fix.diag.geo")} ${i.memory.geometries} · ${t("fix.diag.tex")} ${i.memory.textures} · ${t("fix.diag.prog")} ${i.programs?.length ?? 0}`,
		`${t("fix.diag.calls")} ${i.render.calls} · ${t("fix.diag.tris")} ${i.render.triangles.toLocaleString()}`,
		`${t("fix.diag.elems")} ${allElems.length} · ${t("fix.diag.tracks")} ${ballTracks.length} · ${t("fix.diag.ties")} ${elemLights.length}`,
		`${t("fix.diag.stage")} ${stage.children.length}/${stageBuiltCount} · ${t("fix.diag.frame")} ${lastFrameAt ? ((performance.now() - lastFrameAt) / 1000).toFixed(1) + "s" : "-"}`,
		`${t("fix.diag.asm")} ${ASM_SLOTS.length - missingAsmSlots().length}/${ASM_SLOTS.length} · ${t("fix.diag.selects")} ${document.querySelectorAll(".sh-select").length}`,
	].join("\n");
}

// ── 巡检调度：定时器 + 四个触发时机，全部可关 ─────────────────────
let patrolTimer: number | null = null;
let patrolSettingTimer: number | null = null;
let lastPatrolAt = 0;
/** 触发时机 → surf.repair 里的开关字段；interval（定时器）不受单项开关约束 */
const PATROL_TRIGGER_KEY = {
	boot: "onBoot",
	setting: "onSetting",
	visible: "onVisible",
	context: "onContext",
	interval: null,
} as const;
type PatrolTrigger = keyof typeof PATROL_TRIGGER_KEY;

/** 巡检一次：判定 → （开着自动修复就）当场修 → 回填列表。
 *  分级：判定（runSelfCheck，含 DOM/场景树遍历与 peakLuma 全量扫材质）属重活；
 *  播放中它与渲染帧叠加（还可能触发自动重建），是周期卡顿来源之一。因此周期性
 *  interval 在播放期间直接跳过——暂停/播完后的下一拍自然补扫，事件性触发
 *  （boot/setting/visible/context）频率极低，保留原样。 */
function patrol(trigger: PatrolTrigger): void {
	const rp = surf.repair;
	const key = PATROL_TRIGGER_KEY[trigger];
	if (!rp.patrolOn || (key && !rp[key])) return;
	// 后台标签页里 rAF 被节流，心跳/资源计数全是噪声，回来时 onVisible 会补扫
	if (document.visibilityState === "hidden") return;
	// 播放中跳过周期性巡检（轻量守卫：只拦 interval，事件性触发不受影响）
	if (trigger === "interval" && player?.playing === true) return;
	lastPatrolAt = Date.now();
	const items = runSelfCheck(rp.autoApply);
	renderFixList(items);
	paintFixDiag();
}

/** 改设置后延后一拍再扫：滑杆拖动时别每帧都跑判定 */
function scheduleSettingPatrol(): void {
	if (patrolSettingTimer !== null) clearTimeout(patrolSettingTimer);
	patrolSettingTimer = window.setTimeout(() => {
		patrolSettingTimer = null;
		patrol("setting");
	}, 1500);
}

/** 按当前间隔重排定时器；关掉巡检就彻底不排 */
function applyPatrolSchedule(): void {
	if (patrolTimer !== null) {
		clearInterval(patrolTimer);
		patrolTimer = null;
	}
	if (!surf.repair.patrolOn) return;
	patrolTimer = window.setInterval(
		() => patrol("interval"),
		Math.max(5, surf.repair.intervalSec) * 1000,
	);
}

/** 巡检设置控件（复选框 + 间隔滑轨），全部走 applySurf → 自动持久化 + 重排定时器 */
function buildPatrolUi(): void {
	const box = document.getElementById("fixPatrol");
	if (!box) return;
	box.textContent = "";
	const rp = () => surf.repair;
	const set = (k: keyof RepairSettings, v: number | boolean): void => {
		applySurf({ repair: { ...rp(), [k]: v } });
		syncPatrolState();
	};
	const check = (k: keyof RepairSettings, labelKey: string): void => {
		const row = document.createElement("label");
		row.className = "cam-row fix-check";
		const inp = document.createElement("input");
		inp.type = "checkbox";
		inp.checked = Boolean(rp()[k]);
		inp.addEventListener("change", () => set(k, inp.checked));
		const sp = document.createElement("span");
		sp.textContent = t(labelKey);
		sp.setAttribute("data-i18n", labelKey);
		row.append(sp, inp);
		box.append(row);
	};
	check("patrolOn", "fix.p.on");
	check("autoApply", "fix.p.autoApply");
	const sub = document.createElement("div");
	sub.className = "cam-note";
	sub.setAttribute("data-i18n", "fix.p.autoApplyHint");
	sub.textContent = t("fix.p.autoApplyHint");
	box.append(sub);
	const head = document.createElement("div");
	head.className = "fix-prompt";
	head.setAttribute("data-i18n", "fix.p.triggers");
	head.textContent = t("fix.p.triggers");
	box.append(head);
	check("onBoot", "fix.p.boot");
	check("onSetting", "fix.p.setting");
	check("onVisible", "fix.p.visible");
	check("onContext", "fix.p.context");
	// 扫描间隔：滑轨 + 数字框一对（与相机面板同款控件）
	const row = document.createElement("div");
	row.className = "cam-row cam-row--slide";
	const lab = document.createElement("span");
	lab.setAttribute("data-i18n", "fix.p.interval");
	lab.textContent = t("fix.p.interval");
	const slide = document.createElement("input");
	slide.type = "range";
	slide.min = "5";
	slide.max = "600";
	slide.step = "5";
	const num = document.createElement("input");
	num.type = "number";
	num.min = "5";
	num.max = "600";
	num.step = "5";
	bindSliderPair(slide, num, (v) =>
		set("intervalSec", clamp(Math.round(v || 5), 5, 600)),
	);
	slide.value = num.value = String(rp().intervalSec);
	row.append(lab, slide, num);
	box.append(row);
	applyI18n(box);
}

/** 巡检状态汇总（页签标题行那句「开 · 每 30s · 自动修」）：改了开关或定时器都要刷新 */
function syncPatrolState(): void {
	applyPatrolSchedule();
	const state = document.getElementById("fixPatrolState");
	if (state)
		state.textContent = surf.repair.patrolOn
			? t("fix.p.onState", {
					s: surf.repair.intervalSec,
					m: surf.repair.autoApply ? t("fix.p.stateAuto") : t("fix.p.stateScan"),
				})
			: t("fix.p.offState");
}

// 四级手动刷新：越往下越慢也越彻底，各档只动自己那一层
function refreshBuffersTier(): void {
	// 轻刷：不新建任何对象，只把当前 surf 重新打到现有材质/uniform/裁剪/淡出贴图上
	applySurf({});
	updateBallMaterials();
	refreshLitColors();
	refreshElemColors();
	applyViewCrop();
	syncPanel();
}
function refreshBallsTier(): void {
	if (!allElems.length) return;
	initBalls(); // 球池/光晕网格/分支状态整套重建
	clearAllTrailHist(); // 拖尾历史留在旧轨迹上会拖出「幽灵线」
	updateBalls(visTime);
	relightToCurrent(); // 球轨重建后 litCount 停在旧值，按当前位置重点亮避免残余/漏亮
}
function rebuildSceneTier(): void {
	if (!allElems.length) return;
	renderProg.show(t("p4.prog.geo"));
	// 让出一帧再算：同步重建大谱面会卡住弹窗绘制，看起来像没响应
	requestAnimationFrame(() => {
		buildAll();
		refreshLitColors();
		updateBalls(visTime);
		relightToCurrent(); // buildAll 会把 litCount 归零，场景重建后按当前位置重点亮
		renderProg.done(t("p4.prog.geoDone"));
		renderFixList(runSelfCheck(false));
	});
}
function rebuildPostTier(): void {
	rebuildPost();
	applyBloomSurf();
}
async function resetContextTier(): Promise<void> {
	const ok = await confirmDialog({
		title: t("fix.context"),
		message: t("fix.contextConfirm"),
		danger: true,
	});
	if (!ok) return;
	rebuildRenderer(); // 内含 bloom 重建 + 贴图重传 + 全量重画几何
	renderFixList(runSelfCheck(false));
}

function repaintAfterTier(): void {
	renderFixList(runSelfCheck(false));
	paintFixDiag();
}
// 手动扫描 = 只判定不动手；手动执行 = 判定 + 当场全修（无视自动修复开关）
document.getElementById("fixCheck")?.addEventListener("click", () => {
	lastPatrolAt = Date.now();
	renderFixList(runSelfCheck(false));
	paintFixDiag();
});
document.getElementById("fixApplyAll")?.addEventListener("click", () => {
	lastPatrolAt = Date.now();
	renderFixList(runSelfCheck(true));
	paintFixDiag();
});
document.getElementById("fixBuffers")?.addEventListener("click", () => {
	refreshBuffersTier();
	repaintAfterTier();
});
document.getElementById("fixBalls")?.addEventListener("click", () => {
	refreshBallsTier();
	repaintAfterTier();
});
document.getElementById("fixScene")?.addEventListener("click", () => {
	rebuildSceneTier();
});
document.getElementById("fixPost")?.addEventListener("click", () => {
	rebuildPostTier();
	repaintAfterTier();
});
document.getElementById("fixContext")?.addEventListener("click", () => {
	void resetContextTier();
});
buildPatrolUi();
syncPatrolState();

/** 面板是否真在屏幕上（camPanel 被外壳搬进「工具 ▾」，下拉关着就不用回填输入框） */
function camPanelShown(): boolean {
	const host = document
		.getElementById("camPanel")
		?.closest<HTMLElement>(".sh-dropdown");
	return !host?.hidden;
}

/** 自由相机位姿 → 六个输入框（拖拽/滚轮/捏合后也走这里，前提是下拉开着） */
function readFreePoseToPanel(): void {
	if (camMode !== "free" || !camPanelShown()) return;
	const e = new THREE.Euler().setFromQuaternion(camera.quaternion, "YXZ");
	const set = (
		pair: readonly [HTMLInputElement, HTMLInputElement],
		v: number,
	): void => {
		const s = r2(v);
		pair[0].value = s;
		pair[1].value = s;
	};
	set(freeInputs.x, camera.position.x);
	set(freeInputs.y, camera.position.y);
	set(freeInputs.z, camera.position.z);
	set(freeInputs.yaw, rad2deg(e.y));
	// three 的相机 +X 是抬头，面板按「正=俯视」的直觉取反（与时间轴相机的俯角同向）
	set(freeInputs.pitch, -rad2deg(e.x));
	set(freeInputs.roll, rad2deg(e.z));
}
/** 六个输入框 → 相机位姿（YXZ 欧拉序：偏航绕世界 up、俯仰绕相机右、翻滚绕视线） */
function applyFreePose(): void {
	const v = (pair: readonly [HTMLInputElement, HTMLInputElement]): number =>
		Number.parseFloat(pair[1].value || pair[0].value) || 0;
	camera.position.set(v(freeInputs.x), v(freeInputs.y), v(freeInputs.z));
	camera.quaternion.setFromEuler(
		new THREE.Euler(
			-deg2rad(v(freeInputs.pitch)),
			deg2rad(v(freeInputs.yaw)),
			deg2rad(v(freeInputs.roll)),
			"YXZ",
		),
	);
	updateSceneProjection(camera, effectiveProjection(), radius || CAM_DEFAULT.r);
	freeTouched = true; // 手动摆位 → 视为用户接管，applyCam 不再用球坐标覆盖
	readFreePoseToPanel();
}
for (const pair of Object.values(freeInputs)) {
	bindSliderPair(pair[0], pair[1], () => applyFreePose());
}

// ── 音画对齐（毫秒，持久化）：只搬可视时钟，音频时刻不动 ──
const AV_KEY = "lumiscore.avOffset";
let avOffset = 0; // 秒：visTime = 音频时刻 + avOffset（正=画面超前）
try {
	const raw = Number(localStorage.getItem(AV_KEY));
	if (Number.isFinite(raw)) avOffset = Math.max(-2, Math.min(2, raw));
} catch {
	/* 读不到就 0 */
}
const avSlide = document.getElementById("avOffsetSlide")! as HTMLInputElement;
const avNum = document.getElementById("avOffsetNum")! as HTMLInputElement;
function syncAvInputs(): void {
	const ms = String(Math.round(avOffset * 1000));
	avSlide.value = ms;
	avNum.value = ms;
}
/** 音画对齐改值：写状态 + 持久化 + 回填（不动音频，画面整体前后挪） */
function setAvOffset(ms: number): void {
	const next = Math.max(-2, Math.min(2, (Number(ms) || 0) / 1000));
	if (exportHold || previewHold) {
		pendingAvOffset = next;
		return;
	}
	avOffset = next;
	try {
		localStorage.setItem(AV_KEY, String(avOffset));
	} catch {
		/* 存不进就只在本次生效 */
	}
	syncAvInputs();
	queueSpecCommit("av-offset");
}
bindSliderPair(avSlide, avNum, (v) => setAvOffset(v));

function readJsonObject(key: string): Record<string, unknown> {
	try {
		const value = JSON.parse(sessionStorage.getItem(key) ?? "null") as unknown;
		return value && typeof value === "object" && !Array.isArray(value)
			? value as Record<string, unknown>
			: {};
	} catch {
		return {};
	}
}

function currentFreePose(): number[] {
	if (camMode === "free" && freeTouched) {
		return [
			camera.position.x,
			camera.position.y,
			camera.position.z,
			rad2deg(camera.rotation.y),
			-rad2deg(camera.rotation.x),
			rad2deg(camera.rotation.z),
		];
	}
	const free = camSaved?.free;
	return free
		? [free.x, free.y, free.z, free.yaw, free.pitch, free.roll]
		: [0, 300, 300, 0, 0, 0];
}

function makeProjectSpec(revision = editor?.spec.revision ?? 0): ProjectSpec {
	const xml = sessionStorage.getItem("lumiscore.xml") ?? "";
	const name = sessionStorage.getItem("lumiscore.name") ?? "";
	// 第二页存的是对象格式 {o,h,x,f,s,bw,fb}，用共享加载器净化读取
	const symbolEdits = loadSymbolEdits() ?? { o: [], h: [], x: {}, f: [], s: {}, bw: [], fb: {} };
	return {
		schemaVersion: 1,
		revision,
		scoreId: hash32(xml || name || "empty").toString(16),
		seed: hash32(`${xml}\n${name}`) >>> 0,
		score: {
			xml,
			...(sessionStorage.getItem("lumiscore.pathSvg")
				? { pathSvg: sessionStorage.getItem("lumiscore.pathSvg")! }
				: {}),
			symbolEdits,
			links: readJsonObject("lumiscore.links"),
			trajShape: { shape: surf.trajShape },
		},
		surf: structuredClone(effectiveSurf()),
		camera: {
			mode: camMode,
			focusX,
			focusY,
			radius,
			rot: [rotX, rotY, rotZ],
			freePose: currentFreePose(),
			followTargetId: null,
			tol: camCenterTol,
			smooth: camFollowSmooth,
			tolView: true,
			off: camCenterOffset,
			offY: camCenterOffsetY,
		},
		time: {
			avOffsetSec: avOffset,
			axisLead,
			axisTail,
			speed: playbackEngine.speed,
		},
		device: { ...getDevicePolicy() },
	};
}

function queueSpecCommit(label: string): void {
	if (!editor) return;
	pendingSpecLabel = label;
	if (specCommitRaf) return;
	specCommitRaf = requestAnimationFrame(() => {
		specCommitRaf = 0;
		flushLegacySpec();
	});
}

function flushLegacySpec(): void {
	if (!editor || !pendingSpecLabel) return;
	const label = pendingSpecLabel;
	pendingSpecLabel = "";
	const next = makeProjectSpec();
	editor.transact(label, (draft) => Object.assign(draft, next));
}

function replayQueuedInputs(): void {
	if (pendingDevicePolicy) {
		const policy = pendingDevicePolicy;
		pendingDevicePolicy = null;
		applyPolicyRuntime(policy);
	}
	if (pendingAvOffset !== null) {
		const value = pendingAvOffset;
		pendingAvOffset = null;
		setAvOffset(value * 1000);
	}
	if (!pendingSurfPatches.length) return;
	const patch = Object.assign({}, ...pendingSurfPatches) as Partial<SurfSettings>;
	pendingSurfPatches.length = 0;
	applySurf(patch);
}

document.getElementById("avZero")!.addEventListener("click", () => {
	setAvOffset(0);
});

// ── 视觉时钟 = MIDI 播放头 + 用户音画偏移 ──────────────────────────
// 全站只有这一条换算式：小球、点亮、连音线前沿、镜头、播放条都必须先过它，
// 否则「球到了但灯没亮」这类错位又会长回来。
let musicDuration = 0;

/** 原始演奏 MIDI 的小节级反矫正：与第三页 audioToGridSec 使用同一纯函数。
 *  标准 MIDI / 无原始轨 / 锚点不足时为空表，映射恒等。 */
let playbackCorr: { key: string; anchors: CorrAnchor[] } = { key: "", anchors: [] };
let playbackGridRevision = 0;
let playbackSourceKey = "";
let playbackSourceRaw: string | null = null;
let playbackActiveOriginal = false;
let playbackXml = "";
let playbackXmlRevision = -1;
function playbackCorrAnchors(): readonly CorrAnchor[] {
	const played = playbackMidiB64() ?? "";
	if (played !== playbackSourceRaw) {
		// 只在播放源变化时读取另一份 MIDI 并哈希整段 Base64；播放帧不得反复拼大字符串。
		const original = sessionStorage.getItem("lumiscore.midiOrig") ?? "";
		const standard = sessionStorage.getItem("lumiscore.midi") ?? "";
		playbackActiveOriginal = !!played && played === original && played !== standard;
		let hash = 2166136261;
		for (let i = 0; i < played.length; i++) hash = Math.imul(hash ^ played.charCodeAt(i), 16777619);
		playbackSourceKey = `${played.length}:${hash >>> 0}`;
		playbackSourceRaw = played;
	}
	if (playbackXmlRevision !== playbackGridRevision) {
		playbackXml = sessionStorage.getItem("lumiscore.xml") ?? "";
		playbackXmlRevision = playbackGridRevision;
	}
	const key = `${playbackSourceKey}|${playbackActiveOriginal ? 1 : 0}|${playTargets.length}|${playbackGridRevision}`;
	if (playbackCorr.key === key) return playbackCorr.anchors;
	const anchors: CorrAnchor[] = [];
	if (playbackActiveOriginal && playbackXml && playTargets.length) {
		try {
			const heads = parseXmlHeads(playbackXml).filter(
				(h) => !h.rest && !h.tieCont && !h.grace && h.midi !== null && h.noteId,
			);
			const grid = new Map<string, number>();
			for (const t of playTargets) if (t.id) grid.set(t.id, t.time);
			anchors.push(...measureCorrectionAnchors(heads, grid, parseMidiEvents(played)));
		} catch {
			/* 对齐失败保持恒等，不能阻断播放 */
		}
	}
	playbackCorr = { key, anchors };
	return anchors;
}

/** MIDI 播放时间 → 画面秒：原始演奏源先映射回标准网格，再叠加用户音画偏移。 */
const toVisTime = (audio: number): number => audio + corrAt(playbackCorrAnchors(), audio) + avOffset;
const scoreTimeToVis = (midi: number): number => midi + avOffset;
const visualToScoreTime = (visual: number): number => visual - avOffset;
/** 只做反函数；播放边界与时长钳制由下面的 visualToAudio 统一处理。 */
function visualToAudioClock(t: number): number {
	const v = t - avOffset;
	return audioAtVis(playbackCorrAnchors(), v);
}
/** 起播落点（音频秒）：留白要长到装得下音画对齐偏移，见 togglePlay */
const audioFloor = (): number => -axisLead - Math.max(0, avOffset);

syncAvInputs();

const r2 = (n: number): string => String(Math.round(n * 100) / 100);

function syncPanel(): void {
	// 面板里的框正被编辑/拖着时不回填：syncPanel 会在滚轮、方向键、播放每帧被调用，
	// 无条件写 value 会把「打到一半的半径」冲掉，也会跟正在拖的滑轨抢手柄位置。
	const act = document.activeElement;
	const put = (input: HTMLInputElement, v: string): void => {
		if (input !== act && input.value !== v) input.value = v;
	};
	put(focusInput, r2(focusX));
	if (radiusSlide !== act) {
		const min = r2(rMin), max = r2(rMax);
		if (radiusSlide.min !== min) radiusSlide.min = min;
		if (radiusSlide.max !== max) radiusSlide.max = max;
	}
	put(radiusSlide, r2(radius));
	put(radiusInput, r2(radius));
	const rx = String(Math.round(rotX));
	const ry = String(Math.round(rotY));
	const rz = String(Math.round(rotZ));
	put(rxSlide, rx);
	put(rySlide, ry);
	put(rzSlide, rz);
	put(rxInput, rx);
	put(ryInput, ry);
	put(rzInput, rz);
	// 滑轨填充只在值变化时写 style，避免播放中每帧重写四条不变的渐变。
	for (const slide of [radiusSlide, rxSlide, rySlide, rzSlide]) {
		const value = slide.value;
		if (slide.dataset.lastFillValue === value) continue;
		slide.dataset.lastFillValue = value;
		refreshSliderFill(slide);
	}
	readFreePoseToPanel(); // 自由相机：xyz + 三角度随时跟着真实位姿回填（面板没开就直接返回）
	saveCamPrefs(); // 视角变了 → 防抖落盘（拖拽/播放跟随的高频调用由防抖合并）
}
let camSaveTimer = 0;
function writeCamNow(): void {
	if (BENCH) return;
	window.clearTimeout(camSaveTimer);
	const e = new THREE.Euler().setFromQuaternion(camera.quaternion, "YXZ");
	const pose: CamPrefs = {
		mode: camMode,
		focus: focusX,
		focusY,
		r: radius,
		rx: rotX,
		ry: rotY,
		rz: rotZ,
		tol: camCenterTol,
		smooth: camFollowSmooth,
		tolView: true,
		off: camCenterOffset,
		offY: camCenterOffsetY,
		free:
			camMode === "free"
				? {
						x: camera.position.x,
						y: camera.position.y,
						z: camera.position.z,
						yaw: rad2deg(e.y),
						pitch: -rad2deg(e.x),
						roll: rad2deg(e.z),
						touched: freeTouched,
					}
				: null,
	};
	try {
		localStorage.setItem(CAM_KEY, JSON.stringify(pose));
	} catch {
		/* 隐私模式忽略 */
	}
}
/** 相机设置防抖落盘（800ms）：播放跟随/拖拽会高频经过 syncPanel，静止后才真正写。 */
function saveCamPrefs(): void {
	queueSpecCommit("camera");
	window.clearTimeout(camSaveTimer);
	camSaveTimer = window.setTimeout(writeCamNow, 800);
}
window.addEventListener('lumi:flush-state', writeCamNow);
/** 统一焦点入口：只改相机（全量构建，无需 LOD 跟随）；播放中手动改 → 同步音频 seek */
function setFocusX(v: number, fromPlay = false): void {
	const clamped = Math.max(0, Math.min(trackLength, v));
	if (!fromPlay) camAnchorX = clamped;
	if (Math.abs(clamped - focusX) < 0.001) return;
	focusX = clamped;
	applyCam(!fromPlay);
	if (fromPlay) {
		const now = performance.now();
		if (now - lastPlayPanelSync >= 120) {
			lastPlayPanelSync = now;
			syncPanel();
		}
	}
	applyViewCrop();
	water?.setCenterX(focusX);
	// 手动改焦点 → 音频跳转（相机与播放位置绑定；player 未就绪时忽略）
	// 用与球轨迹一致的 x→time 逆映射，避免线性 seek 被非播放帧的 focusXAtTime 拉回
	if (player && player.duration > 0 && !fromPlay) {
		const tt = trackLength > 0 ? xToTime(clamped) : null;
		player.seek(
			tt !== null
				? tt
				: trackLength > 0
					? (clamped / trackLength) * player.duration
					: 0,
		);
	}
}
/** 偏航/翻滚钳制到 ±180（手动输入用；滑轨本身无法越界） */
function clampAngle(v: number): number {
	return clamp(v, -ROT_LIMIT, ROT_LIMIT);
}
/** 俯角钳制：始终在水面上方、不正顶（避免水平环绕 gimbal） */
function clampPitch(v: number): number {
	return clamp(v, PITCH_MIN, PITCH_MAX);
}

// ── 视野裁剪：以锚点 (focusX, 0, 0) 为中心、surf.viewRadius 为半宽的窗口 ──
// 判据是元素 x 区间 [worldX0, worldX1] 与窗口 [focusX-r, focusX+r] 是否重叠
// （不是中心点距离！合并谱线横贯全谱、中心在谱中间，按中心裁剪会把整条谱线
// 误杀成"谱线丢失"）。背景组（地面/水面）不在此裁剪：它们整体跟随焦点 +
// 边缘淡出，见 bgGroup。
function applyViewCrop(): void {
	const r = Math.max(0.5, surf.viewRadius);
	const lo = focusX - r;
	const hi = focusX + r;
	for (const m of stage.children) {
		if (m.userData.keepHidden) {
			m.visible = false;
			continue;
		}
		// 底板/光照辅助等常驻元素不参与裁剪（否则谱面"飘起来"像错位）
		if (m.userData.keepVisible) {
			m.visible = true;
			continue;
		}
		const x0 =
			(m.userData.worldX0 as number | undefined) ??
			(m.userData.worldX as number | undefined) ??
			Number(m.position.x);
		const x1 = (m.userData.worldX1 as number | undefined) ?? x0;
		m.visible = x1 >= lo && x0 <= hi;
	}
	// 小球与轨迹线的视野裁剪在 updateBalls 里逐帧处理（球每帧重定位）
}

/** 安全解析 #rrggbb / rrggbb；非法/缺失时回退 fallback（避免 NaN 导致材质变黑） */
function parseColorHex(
	hex: string | undefined | null,
	fallback: number,
): number {
	const n = parseInt((hex ?? "").replace("#", ""), 16);
	return Number.isFinite(n) ? n : fallback;
}

/** 只 dispose 材质本身，不 dispose 其贴图（网络贴图由缓存统一管理、跨材质复用） */
function disposeMaterialOnly(
	mat: THREE.Material | THREE.Material[] | null | undefined,
): void {
	if (!mat) return;
	deferMaterial(mat, "material");
}

/** 某对象当前配置 + 物理调参 → 材质构造覆盖（粗糙度/金属度/玻璃不透明度/颜色着色）。
 *  ball 的 rough/metal 支持逐路径：传 pathIdx 时取该路径覆盖值，缺省回落全局。 */
function overridesFor(
	obj: "score" | "ground" | "ball",
	pathIdx = -1,
): MatOverrides {
	const tune = surf.matTune[obj];
	const cfg = surf.mat[obj];
	const rough = obj === "ball" ? effNum("ballRough", pathIdx) : tune.rough;
	const metal = obj === "ball" ? effNum("ballMetal", pathIdx) : tune.metal;
	const ov: MatOverrides = { roughness: rough, metalness: metal };
	ov.opacity = tune.trans;
	return ov;
}

// ── 场景主题（9 套色板）：主题 id + 明暗模式 → 路径色阶 ──
// auto 跟随站点强调色（data-accent），其余为 9 个 atlas id；旧存档的 Dark/Midnight/...
// 或任何不认识的值在加载时已迁到 auto。mode 跟外壳实际深浅色，不再跟天空亮度。
let curThemeRamp: number[] = themeRamp(ATLAS_DEFAULT, "dark", 8); // 当前解析主题的色阶（pathColorFor 兜底 / 撞击色用）
let curThemeMode: "light" | "dark" = "dark"; // 当前解析主题的明暗模式（brightSky 翻转判定用）
let lastShellDark = isDarkTheme();
// 主题解析只在「进入加载」那一步做一次：initBalls 后续重建（改光晕/重算时间轴等）
// 不再重新判定自定义，避免把用户已选的「恢复默认」又冲回第三页颜色
let themeResolved = false;
/** 解析当前主题 → { id, mode }（auto 读站点 accent；不认识回落默认主题） */
function resolveTheme(): { id: string; mode: "light" | "dark" } {
	let id: string;
	if (surf.theme === "auto") {
		const acc = document.documentElement.dataset.accent;
		id = acc && ATLAS_BY_ID[acc] ? acc : ATLAS_DEFAULT;
	} else {
		id = ATLAS_BY_ID[surf.theme] ? surf.theme : ATLAS_DEFAULT;
	}
	return { id, mode: isDarkTheme() ? "dark" : "light" };
}
/** 第三页默认色板（与 link2d/main.ts 的 PALETTE 同源）：判定用户是否自定义过路径色 */
const PAGE3_PALETTE = [
	"#2266ff", "#e11d48", "#16a34a", "#ea580c", "#7c3aed", "#0891b2",
	"#ca8a04", "#be185d", "#15803d", "#4f46e5", "#9333ea", "#0d9488",
];
// 第三页已改用主题色阶：这些颜色只用于识别「旧存档里从未手动改过的默认色」，
// 不再作为任何新路径的配色来源。
const PAGE3_PALETTE_SET = new Set(PAGE3_PALETTE.map((h) => h.slice(1)));

/**
 * 颜色只有一个来源：路径色。小球、点亮符头和分支目标全走这里。
 * 原先还叠加了「音轨色 trackColors / 小球材质底色 / 乐谱色」三级兜底，
 * 同一颗音和它的球各自取不同色板，第三页增删路径后必然错位——已整体撤销。
 * pathIdx < 0 = 该音符不在任何球轨上（孤立音），按轨号回到默认色板。
 */
function pathColorFor(pathIdx: number, fallbackChannel = 0): number {
	if (pathIdx >= 0) {
		const c = surf.pathColors[pathIdx];
		if (c != null) return c;
		const d = surf.pathDefaultColors[pathIdx];
		if (d != null) return d;
	}
	const len = surf.pathDefaultColors.length || 1;
	return surf.pathDefaultColors[fallbackChannel % len] ?? curThemeRamp[0]!;
}
/** 小球表面色（沿用旧签名，材质重建处直接调） */
function cfgBallColor(track: number, pathIdx = -1): number {
	return pathIdx >= 0 ? pathColorFor(pathIdx) : track;
}
/** 逐路径数值的全局回落值：rough/metal/trailPct 不在 surf 顶层，单独映射；
 *  其余 7 项直接取 surf 同名字段。 */
function globalNumVal(key: PathNumKey): number {
	switch (key) {
		case "ballRough":
			return surf.matTune.ball.rough;
		case "ballMetal":
			return surf.matTune.ball.metal;
		case "trailPct":
			return surf.trailPct;
		default:
			return (surf as unknown as Record<PathNumKey, number>)[key];
	}
}
/** 逐路径数值：路径覆盖优先，没单独设过就吃全局默认。
 *  面板上选中多条路径且取值不一致时，滑轨旁的输入框显示「多值」。 */
function effNum(key: PathNumKey, pathIdx: number): number {
	const v = pathIdx >= 0 ? surf.pathNums[key]?.[pathIdx] : undefined;
	return v ?? globalNumVal(key);
}
function globalStrVal(_key: PathStrKey): string {
	return surf.mat.ball.preset;
}
/** 逐路径字符串：材质预设 */
function effStr(key: PathStrKey, pathIdx: number): string {
	const v = pathIdx >= 0 ? surf.pathStrs[key]?.[pathIdx] : undefined;
	return v ?? globalStrVal(key);
}
/** 某条路径的小球半径（= 倍数 × 一个谱线间距，贴在谱面上不随谱面缩放漂） */
function ballRadiusOf(pathIdx: number): number {
	return clamp(effNum("ballSize", pathIdx) * staffSpace, 1e-4, 10);
}
/** 点亮亮度/光效：跟随小球开着就整套沿用小球的值（多路径同落一音时取最亮）。
 *  多路径分支改用显式循环取 max，避免 ps.map(...) 每帧分配临时数组（glowMatsOf 每帧
 *  对每个点亮目标调用 litGlowFor，热路径上几千次小数组分配会累积成 GC 压力）。 */
function litBrightFor(i: number): number {
	const ps = targetPaths[i];
	if (ps && ps.length > 1) {
		let best = -Infinity;
		for (const pi of ps)
			best = Math.max(best, surf.litFollowBall ? effNum("brightBall", pi) : effNum("brightLit", pi));
		return best;
	}
	const pi = targetPath[i] ?? -1;
	return surf.litFollowBall ? effNum("brightBall", pi) : effNum("brightLit", pi);
}
function litGlowFor(i: number): number {
	const ps = targetPaths[i];
	if (ps && ps.length > 1) {
		let best = -Infinity;
		for (const pi of ps)
			best = Math.max(best, surf.litFollowBall ? effNum("glowBall", pi) : effNum("glowLit", pi));
		return best;
	}
	const pi = targetPath[i] ?? -1;
	return surf.litFollowBall ? effNum("glowBall", pi) : effNum("glowLit", pi);
}

/**
 * 统一「小球亮度」语义（自洽性修复核心）：面板上「小球亮度 brightBall」在两种材质
 * 下必须表现一致——
 * - PBR 预设（metal/glass/paper/……）：材质有 emissive → 写真实自发光（emissive +
 *   emissiveIntensity），它既是 bloom 的光源，也会被环境光/点光源叠加。
 * - flat 纯色预设：材质是 MeshBasicMaterial，本身没有 emissive → 用颜色明度缩放
 *   表达同等亮度（0→1 倍）。以前这里只写 emissive，flat 下拖滑杆毫无反应，
 *   这就是「自发光不自洽」。
 * 每次都先 setHex(color) 再缩放/赋值，保证幂等：反复调用不会把颜色越乘越暗。
 */
function applyBallBrightness(
	mat: THREE.Material,
	color: number,
	bright: number,
): void {
	const b = Math.min(1, Math.max(0, bright));
	const sm = mat as THREE.MeshStandardMaterial;
	if (sm.emissive) {
		sm.emissive.setHex(color);
		sm.emissiveIntensity = b;
		return;
	}
	const bm = mat as THREE.MeshBasicMaterial;
	if (bm.color) bm.color.setHex(color).multiplyScalar(b);
}

/** 仅替换小球材质（不重建几何体/轨迹线）：预设/发光/调参改变时调用，旧材质 dispose */
function updateBallMaterials(): void {
	if (surf.renderMode === "toon") toonMaterials.restore(scene);
	if (!ballTracks.length) return;
	const cfg = surf.mat.ball;
	for (const bt of ballTracks) {
		const ballColor = cfgBallColor(bt.color, bt.pathIdx); // 路径自定义色优先
		const bright = effNum("brightBall", bt.pathIdx); // 小球亮度逐路径一份
		const mat = makeBallMaterial(
			effStr("ballPreset", bt.pathIdx) as AnyPreset,
			ballColor,
			bright,
			overridesFor("ball", bt.pathIdx),
		);
		applyBallBrightness(mat, ballColor, bright);
		bt.light.color.setHex(ballColor); // 路径色变了，小球灯跟着变
		bt.splitLight.color.setHex(ballColor);
		bt.haloMat.color.setHex(ballColor);
		bt.haloMat.opacity = clamp(effNum("glowBall", bt.pathIdx) * (0.7 + bright * 0.7), 0, 0.85);
		const oldMats = new Set<THREE.Material>();
		for (const b of bt.pool) {
			oldMats.add(b.material as THREE.Material);
			b.material = mat;
			const trail = b.userData.trail as TrailObj | undefined;
			if (trail) {
				trail.mat = mat;
				trail.mesh.material = mat;
			}
		}
		// 副球（分裂分支球）与主球共用同一份材质，必须一起换：否则旧材质被
		// dispose 后副球仍持有它 → 渲染成黑球并「死在那里」。这是「更新小球
		// 设置残留旧球」的根因之一。
		if (bt.split) {
			oldMats.add(bt.split.splitBall.material as THREE.Material);
			bt.split.splitBall.material = mat;
			bt.split.trailB.mat = mat;
			bt.split.trailB.mesh.material = mat;
		}
		for (const m of oldMats) disposeMaterialOnly(m);
	}
	syncAllBallHaloScales();
}

/** 按各路径生效半径重设球（含副球）缩放：几何体共享，尺寸一律靠 scale */
function syncBallScales(): void {
	for (const bt of ballTracks) {
		const k = ballRadiusOf(bt.pathIdx) / BALL_GEO_R;
		for (const ball of bt.pool) ball.scale.setScalar(k);
		if (bt.split) bt.split.splitBall.scale.setScalar(k);
	}
	syncAllBallHaloScales();
}

// ── 设置应用：把 surf 的变更打到材质/水面/轨迹线 ──
// v2：三对象组（乐谱/背景/小球）各自独立——只重建配置真正发生变化的组，
// 组内材质全部从该组的 ObjMatConfig 派生；重建后若该组是网络贴图模式，
// 自动从缓存恢复贴图（改滑杆/切预设不再把贴图冲掉）。
function matCfgEq(a: ObjMatConfig, b: ObjMatConfig): boolean {
	return (
		a.source === b.source &&
		a.preset === b.preset &&
		a.tex === b.tex &&
		a.color === b.color &&
		a.inkColor === b.inkColor &&
		a.texScale === b.texScale
	);
}
function matTuneEq(a: MatTune, b: MatTune): boolean {
	return a.rough === b.rough && a.metal === b.metal && a.trans === b.trans;
}
/** 面板派生值回填用的引用（面板建好前为 null：boot 期 applyBloomSurf 会先跑几轮） */
let panelHandle: SettingsPanelHandle | null = null;

/** 阈值自动：把高通门槛钉在「本帧发光缓冲峰值」下方。
 *  阈值一旦高于峰值，整层被滤成纯黑，strength/radius 全部空转（用户反馈
 *  「光晕半径拖动无效」的根因）。峰值现算，所以面板滑杆显示的就是生效值。
 *  单独成函数是因为峰值会在 applyBloomSurf 之外变化（buildAll 重建 mesh、
 *  refreshLitColors 改点亮色），只挂在设置回调上就永远是上一轮的数 —— 每帧
 *  循环里按 1s 一拍补算（peakLuma 要遍历上千个材质，逐帧量不划算）。 */
function syncBloomThreshold(): void {
	if (!surf.bloomAutoThreshold || surf.renderMode === "toon" || surf.bloomStrength <= 0) return;
	const peak = bloom.peakLuma();
	// 向下取整到 0.01：四舍五入在峰值很低时会把阈值抬到 ≥ 峰值（peak=0.02 → 0.02），
	// 于是「自动」自己把整层重新滤黑，自检就永远报同一个修不掉的问题。
	const t = peak <= 0 ? 1 : Math.min(1, Math.floor(clamp(peak * 0.75, 0, 1) * 100) / 100);
	if (t === surf.bloomThreshold) return;
	surf.bloomThreshold = t;
	bloom.setParams({ threshold: t });
	panelHandle?.syncDerived();
}

/** 把 bloom 参数、四源光效权重与天空亮度推进选择性发光管线（面板任何改动都走这里） */
function applyBloomSurf(): void {
	renderDirty = true;
	const effective = effectiveSurf();
	// 小球/点亮/底面的光效权重不再走这里：每帧由 glowMatsOf 逐材质给出（点亮还能
	// 跟随小球、两者都能按路径各一份）。只有天空是整幅共用的，留在这里。
	bloom.glow.sky = effective.glowSky;
	bloom.selective = effective.selectiveBloom;
	// 天空亮度：深色 0 = 黑底；浅色按场景主题色乘以亮度
	const g = Math.min(1, Math.max(0, effective.brightSky));
	if (g <= 0) scene.background = skyColor.setRGB(0, 0, 0, THREE.SRGBColorSpace);
	else scene.background = skyColor.setHex(sceneAccentHex(), THREE.SRGBColorSpace).multiplyScalar(g);
	// 半径钳到 [0,1]：旧存档里可能有 1.5（面板当时给到这个上限），而 three 的
	// bloomRadius 是 5 级模糊权重的插值系数，>1 会把最紧那级权重拖成负数
	surf.bloomRadius = clamp(surf.bloomRadius, 0, 1);
	bloom.setParams({
		strength: effective.bloomStrength,
		radius: surf.bloomRadius,
		threshold: surf.bloomThreshold,
	});
	syncAllBallHaloScales();
	// 天空/背景刚落到 scene 上，peakLuma 这才量得到天空那一源 → 立刻校正自动阈值
	syncBloomThreshold();
	// 上面把阈值/半径改成了「生效值」，面板那两行得跟着显示，否则数字与实际脱节
	panelHandle?.syncDerived();
}

function effectiveSurf(): SurfSettings {
	const policy = getDevicePolicy();
	const fx = { ...surf.fx };
	if (policy.particles === 0) {
		fx.sparkEnabled = false;
		fx.ringEnabled = false;
	}
	if (surf.renderMode === "toon") {
		fx.sparkEnabled = false;
		fx.ringEnabled = false;
	}
	return {
		...surf,
		fpsLimit: surf.fpsLimit > 0 ? Math.min(surf.fpsLimit, policy.maxFps) : policy.maxFps,
		trailPct: Math.min(surf.trailPct, policy.trailPct),
		rt: policy.raytrace && surf.rt,
		waterOn: surf.renderMode !== "toon" && policy.water && surf.waterOn,
		selectiveBloom: policy.bloom && surf.selectiveBloom,
		bloomStrength: surf.renderMode === "toon" ? 0 : policy.bloom ? surf.bloomStrength : 0,
		fx,
	};
}

function applySurf(patch: Partial<SurfSettings>): void {
	if (exportHold || previewHold) {
		pendingSurfPatches.push(structuredClone(patch));
		return;
	}
	renderDirty = true;
	// 先记录快照，便于只重建真正发生变化的对象材质（滑杆高频 input 避免无谓重建）
	const prevDevice = surf.device;
	const prevMat: Record<"score" | "ground" | "ball", ObjMatConfig> = {
		score: { ...surf.mat.score },
		ground: { ...surf.mat.ground },
		ball: { ...surf.mat.ball },
	};
	const prevTune: Record<"score" | "ground" | "ball", MatTune> = {
		score: { ...surf.matTune.score },
		ground: { ...surf.matTune.ground },
		ball: { ...surf.matTune.ball },
	};
	Object.assign(surf, patch);
	// 任何来源（预设 / 工程包 / 面板）写入 mat 后都再兜底一次 preset 合法性，
	// 防止 null 或未知预设穿透到材质构造；缺省对象按默认补回。
	if (patch.mat !== undefined || patch.matTune !== undefined) {
		if (!surf.mat || typeof surf.mat !== "object") surf.mat = structuredClone(surfDefaults.mat);
		if (!surf.matTune || typeof surf.matTune !== "object") surf.matTune = structuredClone(surfDefaults.matTune);
		for (const o of ["score", "ground", "ball"] as const) {
			if (!surf.mat[o] || typeof surf.mat[o] !== "object") surf.mat[o] = structuredClone(surfDefaults.mat[o]);
			normalizeObjMatConfig(surf.mat[o], surfDefaults.mat[o]);
			if (!surf.matTune[o] || typeof surf.matTune[o] !== "object")
				surf.matTune[o] = structuredClone(surfDefaults.matTune[o]);
		}
	}
	surf.device = getDevicePolicy().renderer;
	if (surf.renderMode === "toon" && (patch.mat !== undefined || patch.matTune !== undefined)) {
		// 后续 rebuild/update 必须写原始 PBR 材质，不能写到当前帧的临时 Toon 材质。
		toonMaterials.restore(scene);
	}
	if (patch.fpsLimit !== undefined) {
		lastRenderAt = 0;
		renderFps = 0;
	}
	if (patch.sceneTheme !== undefined) {
		const accent = sceneAccentHex();
		surf.mat.ground = { ...surf.mat.ground, color: accent };
		surf.lighting = { ...surf.lighting, ambientColor: accent };
	}
	syncTermHeights(); // 跟随项：面板里的高度滑轨始终显示生效值（staffSpace 未量到时自动跳过）

	// 三对象组：任一配置/调参变化 → 只更新该组（贴图在全量重建后自动恢复）
	for (const obj of ["score", "ground", "ball"] as const) {
		if (
			!matCfgEq(prevMat[obj], surf.mat[obj]) ||
			!matTuneEq(prevTune[obj], surf.matTune[obj])
		) {
			const cfgChanged = !matCfgEq(prevMat[obj], surf.mat[obj]);
			rebuildObjectMaterial(obj, prevMat[obj]);
			// 仅颜色/透明度/粗糙度变化时复用缓存；材质对象被替换才重新扫描。
			if (cfgChanged) toonMaterials.invalidate();
		}
		// 贴图缩放（texScale）只影响 repeat：克隆纹理并重打
		if (
			prevMat[obj].texScale !== surf.mat[obj].texScale &&
			surf.mat[obj].source === "network" &&
			surf.mat[obj].tex
		) {
			const key = `${obj}|${prevMat[obj].tex}|${prevMat[obj].texScale}`;
			// 光删 texObjCache 不够：texObjDone 里的旧克隆会被下一轮同名写入无声覆盖，
			// 而每张克隆各自占一份 GPU 贴图（clone 共享 image，但 uuid 与上传是各一份）。
			// 拖一格泄一套三张，几十格就是几百 MB 显存。
			const stale = texObjDone.get(key);
			if (stale) {
				for (const tx of [stale.diff, stale.nor, stale.rough]) deferTexture(tx, "stale-texture");
				texObjDone.delete(key);
			}
			texObjCache.delete(key);
			applyTexAsync(obj, surf.mat[obj]);
		}
	}

	// 光照
	if (patch.lighting !== undefined) applyLighting();

	// ── 环境 · 通用 ──
	// 凸起高度（世界单位；面板显示 ×100，范围 0.1–3 → 0.001–0.03）→ 全量重建
	if (patch.rise !== undefined) {
		surf.rise = clamp(patch.rise, 0.001, 0.03);
		recalcBallBaseZ();
		if (allElems.length) {
			renderProg.show(t("p4.prog.geo"));
			// 让出一帧让弹窗绘制，再做同步的全量几何重建（大谱下可能阻塞数百毫秒）
			requestAnimationFrame(() => {
				buildAll(); // buildAll 内部也会重算球基准高
				renderProg.done(t("p4.prog.geoDone"));
			});
		}
	}
	// 渲染设备（gpu/cpu/auto）→ 重建渲染器（放最后集中处理，见函数尾部）
	// 光线追踪（实验：实时阴影）
	if (patch.rt !== undefined) applyRT();
	// 预设点亮主题 → 音轨颜色表
	if (patch.theme !== undefined) applyLitTheme(surf.theme);

	// ── 运动 · 小球 ──
	if (patch.ballSize !== undefined) {
		// 实时：只改球半径变量 + 缩放现有球，不重建几何体（避免卡顿/拖尾清空）
		ballRadius = clamp(patch.ballSize * staffSpace, 1e-4, 10);
		recalcBallBaseZ();
	}
	if (patch.ballSize !== undefined || patch.pathNums !== undefined)
		syncBallScales();
	if (patch.flightMs !== undefined) onFlightChanged();
	// 起/终点线：距离改了要重画竖线（球轨重建），高度改了只重算弧（原地补顶点）
	if (patch.termLeadGap !== undefined || patch.termTailGap !== undefined) {
		onTermGapChanged();
	}
	if (
		patch.termLeadH !== undefined ||
		patch.termTailH !== undefined ||
		patch.termLeadHFollow !== undefined ||
		patch.termTailHFollow !== undefined
	) {
		refreshTrackArcs();
	}
	// 逐路径数值变了：材质（亮度）、球半径（scale 已在上面同步）、点亮亮度/颜色全部按各自路径重算
	if (patch.pathNums !== undefined) {
		updateBallMaterials();
		refreshLitColors();
	}
	// 逐路径字符串变了：球材质预设 → 重建球材质
	if (patch.pathStrs !== undefined) {
		const sk = Object.keys(patch.pathStrs);
		if (sk.includes("ballPreset")) updateBallMaterials();
	}

	// ── 运动 · 点亮 / 路径颜色（pathColors 是唯一颜色来源）──
	if (
		patch.litEnabled !== undefined ||
		patch.litFollowBall !== undefined ||
		patch.litColor !== undefined
	) {
		if (patch.litEnabled !== undefined) relightToCurrent();
		else refreshLitColors();
		refreshElemColors();
	}
	// ── 元素点亮三档：连音线/圆滑线/指法/和弦标记/歌词 ──
	// 任一变化 → 按当前位置重点亮（overlay 的流式/逐块/关闭在 updateElemLights 统一判定）
	if (
		patch.litTie !== undefined ||
		patch.litSlur !== undefined ||
		patch.litFingering !== undefined ||
		patch.litChordMark !== undefined ||
		patch.litLyric !== undefined
	) {
		relightToCurrent();
	}
	if (patch.pathColors !== undefined) {
		updateBallMaterials(); // 小球表面色
		refreshLitColors(); // 已点亮的符头
		refreshElemColors(); // 连音线点亮色跟随路径
		applyGuideStyles(); // 轨迹线同样跟随路径色
		publishPathColors(); // 跟随下拉里的「路径N」
	}

	// 水面（背景组）
	const effective = effectiveSurf();
	const w = ensureWater();
	w.setVisible(effective.waterOn);
	w.setAmplitude(surf.waterAmp);
	w.setSpeed(surf.waterSpeed);
	w.setWaveLength(surf.waterWaveLen);
	w.setColor(surf.waterColor);

	// 三类辅助线（轨迹线 / 起点线 / 终点线）样式、透明度、颜色
	applyGuideStyles();

	// 轨迹形状 / 跳动高度改变 → 轨迹几何/球段需整体重建；
	// 仅小球材质（预设/发光/调参）改变 → 只换材质，不重建几何
	if (patch.trajShape !== undefined || patch.jumpHeight !== undefined) {
		// 只改曲线形状：原地重写每段轨迹线顶点（球位置下一帧自动跟上），
		// 不再 initBalls 全量重建球池/材质/分支状态
		refreshTrackArcs();
	}
	// 小球发光强度若未触发整材质重建，就地改 emissiveIntensity 兜底（逐路径）
	if (patch.brightBall !== undefined || patch.pathNums !== undefined) {
		for (const bt of ballTracks) {
			const e = effNum("brightBall", bt.pathIdx);
			for (const b of bt.pool) {
				const bm = b.material as THREE.MeshStandardMaterial;
				if (bm.emissive) bm.emissiveIntensity = e;
			}
		}
	}
	// 选择性 bloom：参数 + 四源光效权重 + 天空亮度一起同步
	applyBloomSurf();
	refreshLitBloomLayers();
	// 已点亮音符发光（litGlow 改变）
	if (
		patch.brightLit !== undefined ||
		patch.litFollowBall !== undefined ||
		patch.pathNums !== undefined
	) {
		for (let i = 0; i < litCount; i++) {
			const lit = isNoteLit(i);
			const e = lit ? litBrightFor(i) : inkMat.emissiveIntensity;
			for (const m of targetMeshes.get(i) ?? []) {
				const mm = m.material as THREE.MeshStandardMaterial;
				if (!lit) {
					// unlit 等未实际点亮的符头保持乐谱墨色，不吃 brightLit。
					mm.color.copy(inkMat.color);
					mm.emissive.copy(inkMat.emissive);
				}
				mm.emissiveIntensity = e;
			}
		}
		refreshElemColors(); // 连音线点亮亮度同步
	}
	// 乐谱本身（谱线/符干/符号 + 未点亮符头）自发光：白色自发光，0=不发光靠漫反射。
	// 未点亮符头是独立材质实例，必须一起同步，否则谱线亮了符头还是暗的（半截乐谱发光）。
	if (patch.scoreGlow !== undefined && inkMat) {
		const im = inkMat as THREE.MeshStandardMaterial;
		if (im.emissive) {
			im.emissive.setHex(0xffffff);
			im.emissiveIntensity = surf.scoreGlow;
		}
		for (const [i, list] of targetMeshes) {
			if (isNoteLit(i)) continue; // 实际点亮：保持轨色发光，不吃乐谱自发光
			for (const m of list) {
				const mm = m.material as THREE.MeshStandardMaterial;
				// unlit 音符与其他未到进度的音符一样使用乐谱墨色和自发光。
				mm.color.copy(im.color);
				mm.emissive.copy(im.emissive);
				mm.emissiveIntensity = surf.scoreGlow;
			}
		}
	}
	// 底面宽度 / 两侧边缘渐变
	if (patch.groundWidthAuto === true && patch.groundWidth === undefined)
		surf.groundWidth = Math.max(2, staffCount * 2);
	if (patch.groundWidth !== undefined || patch.groundWidthAuto === true) rebuildGroundPlane();
	if (patch.groundFade !== undefined) refreshGroundFade();
	if (patch.viewFeather !== undefined) scheduleGroundFade();
	// 整个底面（背景板）自发光
	if (patch.brightGround !== undefined) {
		const gm = bgGroundMat as THREE.MeshStandardMaterial;
		if (gm.emissive) {
			gm.emissive.setHex(0xffffff);
			gm.emissiveIntensity = surf.brightGround;
		}
		const bm = backplate.material as THREE.MeshStandardMaterial;
		if (bm.emissive) {
			bm.emissive.setHex(0xffffff);
			bm.emissiveIntensity = surf.brightGround;
		}
	}

	// 视野半径变化 → 元素裁剪 + 背景淡出重建
	if (patch.viewRadius !== undefined) {
		scheduleGroundFade();
	}
	applyViewCrop();

	// 渲染设备切换放在最后：会重建渲染器/谱面 mesh，避免与上面各项互相干扰
	if (patch.device !== undefined && patch.device !== prevDevice)
		rebuildRenderer();

	// 巡检设置本身变了：立刻重排定时器 + 刷新摘要（不等 1.5s 防抖）。
	// 其余任何设置改动 → 延后一拍扫一次：改参是残留问题最高发的时刻。
	if (patch.repair !== undefined) syncPatrolState();
	// 落盘收在这里，不留给各调用点自觉：修复页签的按钮、巡检开关都直接走
	// applySurf，靠面板回调里那句 saveSurf 的话，它们改的东西一刷新就没了。
	panelHandle?.setPerfVisible(surf.showFps);
	saveSurf();
	queueSpecCommit("surf");
	scheduleSettingPatrol();
}

/**
 * 就地更新单对象组的物理参数与颜色（滑杆/颜色高频路径）：
 * 不重建材质实例——网络贴图 map/normalMap/roughnessMap 原样保留，
 * 每次拖动只写几个标量，无 GPU 资源重建开销。
 */
function updateObjectMaterialParams(obj: "score" | "ground" | "ball"): void {
	if (surf.renderMode === "toon") toonMaterials.restore(scene);
	const cfg = surf.mat[obj];
	const tune = surf.matTune[obj];
	const patchOne = (m: THREE.MeshStandardMaterial): void => {
		m.roughness = tune.rough;
		m.metalness = tune.metal;
		const opacity = Math.max(0, Math.min(1, tune.trans));
		m.opacity = opacity;
		m.transparent = opacity < 1 || isGlassPreset(cfg.preset);
		m.depthWrite = opacity >= 1;
		m.needsUpdate = true;
	};
	if (obj === "ground") {
		const m = bgGround.material as THREE.MeshStandardMaterial;
		patchOne(m);
		m.color.setHex(cfg.color ?? (m.map ? 0xffffff : baseColorOf(cfg.preset)));
		// 底板与地面同组：环境「地面」的颜色/粗糙度/金属度一起作用于底板
		const bm = backplate.material as THREE.MeshStandardMaterial;
		patchOne(bm);
		bm.color.setHex(cfg.color ?? (bm.map ? 0xffffff : baseColorOf(cfg.preset)));
		refreshTextPlanes(); // 文字块纸色跟随底板（地面）色
		return;
	}
	if (obj === "ball") {
		for (const bt of ballTracks) {
			const c = cfgBallColor(bt.color, bt.pathIdx);
			bt.light.color.setHex(c); // 小球灯也吃路径色：白灯会把谱面洗白
			bt.splitLight.color.setHex(c);
			bt.haloMat.color.setHex(c);
			const rough = effNum("ballRough", bt.pathIdx);
			const metal = effNum("ballMetal", bt.pathIdx);
			for (const b of [...bt.pool, ...(bt.split ? [bt.split.splitBall] : [])]) {
				const m = b.material as THREE.MeshStandardMaterial;
				m.roughness = rough;
				m.metalness = metal;
				const opacity = Math.max(0, Math.min(1, tune.trans));
				m.opacity = opacity;
				m.transparent = opacity < 1 || isGlassPreset(cfg.preset);
				m.depthWrite = opacity >= 1;
				m.color.setHex(c);
				if (m.emissive) m.emissive.setHex(c);
				m.needsUpdate = true;
			}
		}
		return;
	}
	// score 组：整个挤出谱面（共享 inkMat + 符头 + 连音线 + 文字），不含底板（底板归环境地面）
	patchOne(inkMat);
	const inkBase =
		cfg.inkColor ?? (inkMat.map ? 0xffffff : inkColorOf(cfg.preset));
	inkMat.color.setHex(inkBase);
	for (const [i, list] of targetMeshes) {
		for (const m of list) {
			const mm = m.material as THREE.MeshStandardMaterial;
			patchOne(mm);
			// 未实际点亮的符头跟墨色（含 unlit 排除项）；不能只看进度边界。
			// scoreGlow>0 时未点亮符头自发光>0，不能用 emissiveIntensity<=0 判定。
			if (!isNoteLit(i)) mm.color.setHex(inkBase);
		}
	}
	// 连音线 overlay 与乐谱同质感：粗糙度/金属度/玻璃透明度一起跟
	for (const tl of elemLights) patchOne(tl.mat);
	refreshTextPlanes(); // 文字块（CJK 回退）同步纸色/墨色 + PBR
}

/**
 * 重建单个对象组的全部材质（组内一起变、组间互不影响）：
 *   ground → 背景地面板
 *   score  → 乐谱底板 + 共享 inkMat（谱线/符干/符号）+ 点亮符头材质
 *   ball   → 全部小球材质
 * 只动了滑杆/颜色（预设/来源/贴图未变）→ 走就地更新（零重建）；
 * 结构变化（切预设/切来源/换贴图）→ 全量重建，网络贴图随后从缓存自动恢复。
 */
/** 带用户底色着色的覆盖（cfg.color 为 null 时不带 color 字段，回落预设默认色） */
function overridesWithColor(obj: "score" | "ground" | "ball"): MatOverrides {
	const ov = overridesFor(obj);
	const c = surf.mat[obj].color;
	if (c !== null) ov.color = c;
	return ov;
}
/** score 组墨色覆盖（inkColor 为 null 时回落预设墨色） */
function inkOverrides(): MatOverrides {
	const ov = overridesFor("score");
	const c = surf.mat.score.inkColor;
	if (c !== null) ov.color = c;
	return ov;
}

function rebuildObjectMaterial(
	obj: "score" | "ground" | "ball",
	prev?: ObjMatConfig,
): void {
	const cfg = surf.mat[obj];
	const structuralChange =
		!prev ||
		prev.source !== cfg.source ||
		prev.preset !== cfg.preset ||
		prev.tex !== cfg.tex;
	if (!structuralChange) {
		updateObjectMaterialParams(obj);
		return;
	}
	if (obj === "ground") {
		disposeMaterialOnly(bgGround.material);
		const m = makeBaseMaterial(cfg.preset, overridesWithColor("ground"));
		// 重建后补回视野淡出 alphaMap（它挂在旧材质上，已随 dispose 失效）
		if (groundFadeTex) {
			m.alphaMap = groundFadeTex;
			m.transparent = true;
		}
		bgGround.material = m;
		bgGroundMat = m; // 保持引用同步（groundGlow 就地生效靠它）
		m.emissive.setHex(0xffffff);
		m.emissiveIntensity = surf.brightGround;
		m.needsUpdate = true;
		// 底板与地面同预设/底色（不带地面淡出 alphaMap，底板是完整垫板）
		disposeMaterialOnly(backplate.material);
		const bm = makeBaseMaterial(cfg.preset, overridesWithColor("ground"));
		backplate.material = bm;
		bm.emissive.setHex(0xffffff);
		bm.emissiveIntensity = surf.brightGround;
		bm.needsUpdate = true;
		refreshTextPlanes(); // 文字块纸色跟随底板（地面）色
		if (cfg.source === "network" && cfg.tex) applyTexAsync("ground", cfg);
		return;
	}
	if (obj === "ball") {
		updateBallMaterials();
		if (cfg.source === "network" && cfg.tex) applyTexAsync("ball", cfg);
		return;
	}
	// ── score 组：整个挤出谱面（共享 inkMat + 符头 + 连音线 + 文字），不含底板 ──
	// 玻璃切换检测看 inkMat（谱面材质），底板已归环境地面，不再参与乐谱预设重建
	const wasGlass =
		(inkMat as unknown as { isMeshPhysicalMaterial?: boolean })
			.isMeshPhysicalMaterial === true;
	const nowGlass = isGlassPreset(cfg.preset);
	if (nowGlass !== wasGlass) {
		// 线条材质需在 MeshStandard / MeshPhysical 之间切换：替换共享 inkMat 并重建谱面 mesh
		inkMat = makeInkMaterial(cfg.preset, inkOverrides());
		inkMat.emissive.setHex(0xffffff); // 新实例补回自发光（默认无光源靠它）
		inkMat.emissiveIntensity = surf.scoreGlow;
		if (allElems.length) {
			renderProg.show(t("p4.prog.mat"));
			requestAnimationFrame(() => {
				buildAll(); // buildAll 会 dispose 旧 mesh（含旧 inkMat）
				renderProg.done(t("p4.prog.matDone"));
			});
		}
	} else {
		// 同类材质：共享 inkMat（所有 mesh 共用此实例）就地更新参数，不新建临时材质
		const ink = makeInkMaterial(cfg.preset, inkOverrides());
		inkMat.color.copy(ink.color);
		inkMat.roughness = ink.roughness;
		inkMat.metalness = ink.metalness;
		inkMat.envMapIntensity = ink.envMapIntensity;
		if (
			inkMat instanceof THREE.MeshPhysicalMaterial &&
			ink instanceof THREE.MeshPhysicalMaterial
		) {
			inkMat.transparent = ink.transparent;
			inkMat.opacity = ink.opacity;
			inkMat.transmission = ink.transmission;
		}
		inkMat.needsUpdate = true;
		disposeMaterialOnly(ink);
	}
	// 已点亮音符是独立材质实例：按新预设/调参重建，保留当前点亮状态的颜色与发光
	rebuildLitMaterials();
	rebuildTieMaterials(); // 连音线 overlay 也按新预设重建（保留点亮色）
	refreshTextPlanes(); // 文字块同步新预设参数/纸色/墨色
	if (cfg.source === "network" && cfg.tex) applyTexAsync("score", cfg);
}

/** 连音线 overlay 材质按新预设重建（保留当前点亮色/亮度）；score 预设结构变化时调用。
 *  着色器随新材质下次渲染重新编译，点亮前沿 uniform 由 updateElemLights 每帧重写。 */
function rebuildTieMaterials(): void {
	for (const tl of elemLights) {
		const color = tl.mat.color.getHex();
		const glow = tl.mat.emissiveIntensity;
		const old = tl.mat;
		const nm = makeTieMaterial(color, glow);
		tl.overlay.material = nm;
		tl.mat = nm;
		disposeMaterialOnly(old);
	}
}

/** 异步加载（缓存）贴图集并应用到指定对象组；应用前二次确认配置未被切走 */
function applyTexAsync(
	obj: "score" | "ground" | "ball",
	cfg: ObjMatConfig,
): void {
	const requestEpoch = epoch.value;
	void getTexSet(obj, cfg.tex, cfg.texScale)
		.then((set) => {
			const cur = surf.mat[obj];
			if (
				epoch.value !== requestEpoch ||
				cur.source !== "network" ||
				cur.tex !== set.id ||
				cur.texScale !== cfg.texScale
			) return;
			applyTextureSet(obj, set);
		})
		.catch((e) => {
			console.warn("[材质] 贴图加载失败", e);
		});
}

/** 重建符头材质（score 配置变化后）：遍历【全部】符头而非仅已点亮的前 litCount 个。
 *  原来只 loop i<litCount，暂停在开头（litCount=0）时改乐谱预设一个符头都不重建，
 *  谱线（inkMat）变了符头却不变——正是「乐谱设置只作用于部分乐谱」的根因。
 *  实际点亮（isNoteLit）保留当前点亮色与发光；未到进度及 unlit 音符跟随 inkMat。 */
function rebuildLitMaterials(): void {
	const cfg = surf.mat.score;
	const ov = overridesFor("score");
	for (const [i, list] of targetMeshes) {
		const isLit = isNoteLit(i);
		for (const m of list) {
			const old = m.material as THREE.MeshStandardMaterial;
			const litColor = old.emissive.getHex();
			const nm = makeLitMaterial(
				cfg.preset,
				isLit ? litColor : 0x000000,
				isLit ? litBrightFor(i) : 0,
				ov,
			);
			if (!isLit) {
				// 未点亮符头跟随乐谱整体设置（材质/颜色/自发光），不再纯黑
				nm.color.copy(inkMat.color);
				nm.emissive.copy(inkMat.emissive);
				nm.emissiveIntensity = inkMat.emissiveIntensity;
			}
			m.material = nm;
			disposeMaterialOnly(old);
		}
	}
}

// ── Poly Haven 贴图集双层缓存 ──
// 底层 texBaseCache：同一资产 id 只下载一次（重复贴片包装、SRGB、分类元数据）。
// 上层 texObjCache：按「对象|id」克隆出独立 repeat 的贴图集（克隆共享 GPU 图像，
// 只多占极少显存）——贴图 1:1 覆盖不拉伸，缩放 = repeat 次数（surf.mat[obj].texScale）。
interface TexSet extends TexSetRef {
	cats: string[];
}
const texBaseCache = new Map<string, Promise<TexSet>>();
const texObjCache = new Map<string, Promise<TexSet>>();
/** 已解析完成的贴图集（统计 / 卸载用；失败的不进这里） */
const texBaseDone = new Map<string, TexSet>();
const texObjDone = new Map<string, TexSet>();
function loadTexBase(id: string): Promise<TexSet> {
	let p = texBaseCache.get(id);
	if (!p) {
		p = (async (): Promise<TexSet> => {
			const loader = new THREE.TextureLoader();
			loader.setCrossOrigin("anonymous");
			const load = (u: string): Promise<THREE.Texture> =>
				new Promise((resolve, reject) =>
					loader.load(u, resolve, undefined, reject),
				);
			// 优先用资源管理器里已下载的贴图 blob（全站共享）
			const stored = (await getStored(id)) as
				| { diff: Blob; nor: Blob; rough: Blob }
				| undefined;
			let diffUrl = phMapUrl(id, "diff");
			let norUrl = phMapUrl(id, "nor_gl");
			let roughUrl = phMapUrl(id, "rough");
			const objUrls: string[] = [];
			if (stored) {
				diffUrl = URL.createObjectURL(stored.diff);
				norUrl = URL.createObjectURL(stored.nor);
				roughUrl = URL.createObjectURL(stored.rough);
				objUrls.push(diffUrl, norUrl, roughUrl);
			}
			const [diff, nor, rough] = await Promise.all([
				load(diffUrl),
				load(norUrl),
				load(roughUrl),
			]);
			for (const u of objUrls) URL.revokeObjectURL(u);
			for (const t of [diff, nor, rough]) {
				t.wrapS = t.wrapT = THREE.RepeatWrapping;
				managedTextures.add(t);
			}
			diff.colorSpace = THREE.SRGBColorSpace;
			let cats: string[] = [];
			try {
				cats = (await fetchAssetInfo(id)).categories ?? [];
			} catch {
				cats = [];
			}
			return { id, diff, nor, rough, cats };
		})().then((set) => {
			texBaseDone.set(id, set);
			return set;
		});
		texBaseCache.set(id, p);
		p.catch(() => texBaseCache.delete(id));
	}
	return p;
}
function getTexSet(
	obj: "score" | "ground" | "ball",
	id: string,
	scale = Math.max(0.05, surf.mat[obj].texScale || 4),
): Promise<TexSet> {
	const key = `${obj}|${id}|${scale}`;
	let p = texObjCache.get(key);
	if (!p) {
		p = loadTexBase(id).then((base) => {
			const diff = base.diff.clone();
			const nor = base.nor.clone();
			const rough = base.rough.clone();
			diff.needsUpdate = nor.needsUpdate = rough.needsUpdate = true;
			diff.repeat.set(scale, scale);
			nor.repeat.copy(diff.repeat);
			rough.repeat.copy(diff.repeat);
			const set = { id: base.id, diff, nor, rough, cats: base.cats };
			texObjDone.set(key, set);
			return set;
		});
		texObjCache.set(key, p);
		p.catch(() => texObjCache.delete(key));
	}
	return p;
}

// ── 资源管理器：网络贴图可手动下载，全站共用 ─────────────────────
// 分类注册已移至 ./texture-resource（shell 也会导入，保证非 3D 页能看到贴图）。
// 这里只注入 3D 专用的 inUse / deactivate（管理 GPU 贴图生命周期）。
function texInUse(id: string): boolean {
	return (["score", "ground", "ball"] as const).some(
		(o) => surf.mat[o].source === "network" && surf.mat[o].tex === id,
	);
}
setTextureHooks({
	inUse: texInUse,
	deactivate: (id) => {
		// 移除内存中的基础贴图集（若当前场景在用，会触发重新拉取）
		const set = texBaseDone.get(id);
		if (set) {
			for (const tx of [set.diff, set.nor, set.rough]) {
				deferTexture(tx, "texture-cache");
			}
			texBaseDone.delete(id);
			texBaseCache.delete(id);
		}
		// 清理引用该 id 的对象克隆
		for (const [key, s] of texObjDone) {
			if (s.id === id) {
				for (const tx of [s.diff, s.nor, s.rough]) deferTexture(tx, "texture-cache");
				texObjDone.delete(key);
				texObjCache.delete(key);
			}
		}
		if (texInUse(id)) {
			for (const obj of ["score", "ground", "ball"] as const) {
				const cfg = surf.mat[obj];
				if (cfg.source === "network" && cfg.tex === id) applyTexAsync(obj, cfg);
			}
		}
	},
});

// 拉取 Poly Haven 清单后回填到资源管理器（懒加载）
void ensureTextureCatalog();

/**
 * 把贴图集打到指定对象组内【全部】材质上（组概念：乐谱=底板+谱线/符号+符头；
 * 背景=地面板；小球=所有球）。贴图与颜色相乘（three 标准行为）：
 * 乐谱组未指定颜色时贴图原色显示，指定后做着色。
 * 只 dispose 材质、不 dispose 贴图（贴图由缓存统一管理、跨材质复用）。
 */
function applyTextureSet(obj: "score" | "ground" | "ball", set: TexSet): void {
	renderDirty = true;
	const cfg = surf.mat[obj];
	// 1:1 覆盖不拉伸：repeat = 平铺次数（texScale）；克隆集已按此设好，这里兜底刷新
	const scale = Math.max(0.05, cfg.texScale || 4);
	for (const t of [set.diff, set.nor, set.rough]) {
		t.wrapS = t.wrapT = THREE.RepeatWrapping;
		t.repeat.set(scale, scale);
		t.needsUpdate = true;
	}
	if (obj === "ground") {
		const m = bgGround.material as THREE.MeshStandardMaterial;
		stampTexSet(m, set);
		m.color.setHex(cfg.color ?? 0xffffff);
		if (groundFadeTex) {
			m.alphaMap = groundFadeTex;
			m.transparent = true;
		}
		m.needsUpdate = true;
		// 底板与地面同贴图（不带淡出 alphaMap）
		const bm = backplate.material as THREE.MeshStandardMaterial;
		stampTexSet(bm, set);
		bm.color.setHex(cfg.color ?? 0xffffff);
		bm.needsUpdate = true;
		return;
	}
	if (obj === "ball") {
		for (const bt of ballTracks) {
			for (const b of bt.pool) {
				const m = b.material as THREE.MeshStandardMaterial;
				stampTexSet(m, set);
				m.color.setHex(cfg.color ?? bt.color); // 贴图 × 轨道色（或底色覆盖）着色
				m.needsUpdate = true;
			}
		}
		return;
	}
	// score 组：整个挤出谱面（共享 inkMat + 全部符头），不含底板（底板归环境地面贴图）
	const texturedInk = cfg.inkColor ?? 0xffffff; // 贴图模式下墨色默认白色，让贴图原色可见
	inkMat.map = set.diff;
	inkMat.normalMap = set.nor;
	inkMat.roughnessMap = set.rough;
	inkMat.color.setHex(texturedInk);
	inkMat.needsUpdate = true;
	for (const [i, list] of targetMeshes) {
		for (const m of list) {
			const mm = m.material as THREE.MeshStandardMaterial;
			stampTexSet(mm, set);
			// 未实际点亮符头底色跟墨色（含 unlit）；点亮中保持轨色（emissive 已带色，map 相乘提亮质感）
			if (!isNoteLit(i)) mm.color.setHex(texturedInk);
			mm.needsUpdate = true;
		}
	}
}

/** 连续操作（按键 / 拖拽）后归一化到 -180..180，保证可以无限转 */
function normAngle(v: number): number {
	return ((((v + 180) % 360) + 360) % 360) - 180;
}
function readPanel(): void {
	if (camMode === "free") {
		// 自由相机：「应用」= 把 xyz + 三角度六个框写进相机，不碰时间轴那套球坐标
		freeTouched = true;
		applyFreePose();
		return;
	}
	takeOverCamera(); // 手动输入相机参数 → 接管相机
	setFocusX(Number(focusInput.value) || 0);
	radius = clamp(Number(radiusInput.value) || 0, rMin, rMax);
	rotX = clampPitch(Number(rxInput.value) || 0);
	rotY = clampAngle(Number(ryInput.value) || 0);
	rotZ = clampAngle(Number(rzInput.value) || 0);
	applyCam();
}
function clamp(v: number, lo: number, hi: number): number {
	return Math.min(hi, Math.max(lo, v));
}
// 手动输入框：实时生效
for (const el of [focusInput, radiusInput, rxInput, ryInput, rzInput]) {
	el.addEventListener("input", readPanel);
}
// 滑轨：拖哪个改哪个，数字框由 syncPanel() 自动同步
const takeOver = (): void => {
	takeOverCamera(); // 拖滑块 → 接管相机
};
// 统一自绘外观 + 拖动隐藏浮窗（这几条不走 bindSliderPair，单独装配）
for (const s of [radiusSlide, rxSlide, rySlide, rzSlide]) setupSlider(s);
radiusSlide.addEventListener("input", () => {
	takeOver();
	radius = clamp(Number(radiusSlide.value) || 0, rMin, rMax);
	applyCam();
});
rxSlide.addEventListener("input", () => {
	takeOver();
	rotX = clampPitch(Number(rxSlide.value) || 0);
	applyCam();
});
rySlide.addEventListener("input", () => {
	takeOver();
	rotY = Number(rySlide.value) || 0;
	applyCam();
});
rzSlide.addEventListener("input", () => {
	takeOver();
	rotZ = Number(rzSlide.value) || 0;
	applyCam();
});
document.getElementById("applyCam")!.addEventListener("click", readPanel);
/** 重置相机到预设（相机面板按钮 + 顶栏「工具 ▾」共用）。
 *  自由相机也走这里：清掉接管标记后由球坐标算出一个预设位姿，六个框随之回填。 */
function resetCam(): void {
	focusX = CAM_DEFAULT.focus;
	focusY = 0;
	radius = clamp(CAM_DEFAULT.r, rMin, rMax);
	rotX = CAM_DEFAULT.rx;
	rotY = CAM_DEFAULT.ry;
	rotZ = CAM_DEFAULT.rz;
	camCenterTol = 0.08;
	camFollowSmooth = 0.45;
	camCenterOffset = 0;
	camCenterOffsetY = 0;
	camAnchorX = 0;
	syncCamTol(camCenterTol);
	syncCamSmooth(camFollowSmooth);
	syncCamOff(camCenterOffset);
	syncCamOffY(camCenterOffsetY);
	freeTouched = false;
	camFollowing = camMode === "timeline";
	saveCamPrefs();
	applyCam();
}
document.getElementById("resetCam")!.addEventListener("click", resetCam);

/** 键盘/命令面板共用的视角转动：angle 为度，三个轴每次 3° */
function nudgeView(axis: "yaw" | "pitch" | "roll", delta: number): void {
	takeOverCamera();
	if (axis === "yaw") rotY = normAngle(rotY + delta);
	else if (axis === "pitch") rotX = clampPitch(rotX + delta);
	else rotZ = normAngle(rotZ + delta);
	applyCam();
}

/** 镜头推拉：时间轴模式改轨道半径；自由模式沿视线 dolly（方向与滚轮/捏合一致） */
function dollyView(direction: -1 | 1): void {
	takeOverCamera();
	if (camMode === "free") {
		freeTouched = true;
		const fwd = new THREE.Vector3();
		camera.getWorldDirection(fwd);
		camera.position.addScaledVector(fwd, direction * radius * 0.12);
		syncPanel();
		return;
	}
	radius = clamp(radius * (direction > 0 ? 1 / 1.15 : 1.15), rMin, rMax);
	applyCam();
}

// 页面级相机命令：a/w/s/d/q/e 与 r/c/p、+/- 同时出现在 Ctrl+K 命令面板。
// 输入框/中文组词/模态层由命令中心统一拦截；自绘下拉展开时额外排除，
// 避免焦点在列表项上按字母键把相机转走（与旧 window keydown 口径一致）。
const notInSelect = (ctx: { event: KeyboardEvent }): boolean => !isSelectUI(ctx.event.target);
// 旧 window keydown 用 /^[adwsqe]$/i 判断，Shift+字母同样生效；命令中心会把
// Shift 计入组合键，所以这里把 shift 变体登记为等价键位，保持原手感。
const shift = (k: string): string[] => [`shift+${k}`];
registerCommands("3dpreview", [
	{ id: "p3.rotLeft", title: () => t("cmd.p3.rotLeft"), keys: "a", aliasKeys: shift("a"), group: "view", when: notInSelect, run: () => nudgeView("yaw", -3) },
	{ id: "p3.rotRight", title: () => t("cmd.p3.rotRight"), keys: "d", aliasKeys: shift("d"), group: "view", when: notInSelect, run: () => nudgeView("yaw", 3) },
	{ id: "p3.rotUp", title: () => t("cmd.p3.rotUp"), keys: "w", aliasKeys: shift("w"), group: "view", when: notInSelect, run: () => nudgeView("pitch", 3) },
	{ id: "p3.rotDown", title: () => t("cmd.p3.rotDown"), keys: "s", aliasKeys: shift("s"), group: "view", when: notInSelect, run: () => nudgeView("pitch", -3) },
	{ id: "p3.rollLeft", title: () => t("cmd.p3.rollLeft"), keys: "q", aliasKeys: shift("q"), group: "view", when: notInSelect, run: () => nudgeView("roll", -3) },
	{ id: "p3.rollRight", title: () => t("cmd.p3.rollRight"), keys: "e", aliasKeys: shift("e"), group: "view", when: notInSelect, run: () => nudgeView("roll", 3) },
	{ id: "p3.zoomIn", title: () => t("cmd.p3.zoomIn"), keys: "plus", group: "view", keywords: "zoom 缩放 推近", run: () => dollyView(1) },
	{ id: "p3.zoomOut", title: () => t("cmd.p3.zoomOut"), keys: "-", group: "view", keywords: "zoom 缩放 拉远", run: () => dollyView(-1) },
	{ id: "p3.camReset", title: () => t("cmd.p3.camReset"), keys: "r", group: "view", keywords: "camera reset 相机 复位", run: resetCam },
	{
		id: "p3.camMode", title: () => t("cmd.p3.camMode"), keys: "c", group: "view",
		keywords: "camera mode 相机 模式 自由 时间轴",
		run: () => setCamMode(camMode === "timeline" ? "free" : "timeline"),
	},
	{
		id: "p3.projection", title: () => t("cmd.p3.projection"), keys: "p", group: "view",
		keywords: "projection 透视 正交",
		run: () => {
			// 三渲二锁定正交：此时「切投影」的意图就是回到可切换的正常渲染并使用透视
			if (surf.renderMode === "toon") {
				setRenderMode("normal");
				setProjection("perspective");
				return;
			}
			setProjection(effectiveProjection() === "orthographic" ? "perspective" : "orthographic");
		},
	},
]);
// 滚轮调整 r（高度），clamp 到 r_min/r_max
container.addEventListener(
	"wheel",
	(e) => {
		e.preventDefault();
		takeOverCamera(); // 滚轮缩放 → 接管相机
		if (camMode === "free") {
			// 自由相机：沿视线推近/拉远
			freeTouched = true;
			const fwd = new THREE.Vector3();
			camera.getWorldDirection(fwd);
			const step = radius * (e.deltaY > 0 ? 0.12 : -0.12);
			camera.position.addScaledVector(fwd, step);
			syncPanel();
			return;
		}
		radius = clamp(radius * (e.deltaY > 0 ? 1.08 : 1 / 1.08), rMin, rMax);
		applyCam();
	},
	{ passive: false },
);

// 按住拖拽 = 旋转视角（时间轴：绕锚点轨道；自由：绕相机自身任意角度）
// 双指 = 缩放：触屏没有滚轮，捏合是唯一的双指手势（下面 ptrs / pinch）
let dragging = false;
let dragButton = 0;
let lastPX = 0;
let lastPY = 0;
/** 当前按在画面上的指针（手指/鼠标）；两个即进入捏合缩放 */
const ptrs = new Map<number, { x: number; y: number; sx: number; sy: number; tookOver: boolean }>();
let pinch: { d0: number; prevD: number; r0: number } | null = null;
const pinchDist = (): number => {
	const it = ptrs.values();
	const a = it.next().value;
	const b = it.next().value;
	return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
};

container.addEventListener("pointerdown", (e) => {
	ptrs.set(e.pointerId, {
		x: e.clientX,
		y: e.clientY,
		sx: e.clientX,
		sy: e.clientY,
		tookOver: false,
	});
	if (ptrs.size >= 2) {
		// 第二根手指落下：这一笔不再当旋转用，否则单指转视角会和捏合互相打架
		dragging = false;
		const d = pinchDist();
		pinch = { d0: d, prevD: d, r0: radius };
		return;
	}
	dragging = true;
	dragButton = e.button;
	lastPX = e.clientX;
	lastPY = e.clientY;
	container.classList.add("dragging");
	if (camMode === "free") freeTouched = true;
	try {
		container.setPointerCapture(e.pointerId);
	} catch {
		/* noop */
	}
});
window.addEventListener("pointermove", (e) => {
	const ptr = ptrs.get(e.pointerId);
	if (ptr) {
		ptr.x = e.clientX;
		ptr.y = e.clientY;
	}
	if (pinch && ptrs.size >= 2) {
		const d = pinchDist();
		if (d < 2 || pinch.d0 < 2) return;
		if (Math.abs(d - pinch.prevD) > 3) takeOverCamera();
		if (camMode === "free") {
			// 自由相机：沿视线推近/拉远（增量式，跟滚轮同一套手感）
			freeTouched = true;
			const fwd = new THREE.Vector3();
			camera.getWorldDirection(fwd);
			camera.position.addScaledVector(fwd, radius * (1 - pinch.prevD / d));
			pinch.prevD = d;
			syncPanel(); // 位姿变了 → 自由相机的 xyz 框跟着回填
			return;
		}
		radius = clamp((pinch.r0 * pinch.d0) / d, rMin, rMax);
		pinch.prevD = d;
		applyCam();
		return;
	}
	if (!dragging) return;
	if (ptr && !ptr.tookOver && (camMode === "free" || dragButton === 0) &&
		Math.hypot(e.clientX - ptr.sx, e.clientY - ptr.sy) > 3) {
		takeOverCamera();
		ptr.tookOver = true;
	}
	const dx = e.clientX - lastPX;
	const dy = e.clientY - lastPY;
	lastPX = e.clientX;
	lastPY = e.clientY;
	if (camMode === "free") {
		// 自由相机：左键=自由旋转；右键/中键=自由平移
		if (dragButton === 0) {
			const q = new THREE.Quaternion();
			// 绕世界 up 偏航
			q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -dx * 0.005);
			camera.quaternion.premultiply(q);
			// 绕相机右轴俯仰
			const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
			q.setFromAxisAngle(right, -dy * 0.005);
			camera.quaternion.premultiply(q);
		} else {
			// 平移：沿相机右/上方向
			const dist = 0.01 * radius;
			const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
			const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
			camera.position.addScaledVector(right, -dx * dist);
			camera.position.addScaledVector(up, dy * dist);
		}
		syncPanel(); // 拖完这一步就把位姿回填进六个框（下拉没开时内部直接返回）
		return;
	}
	if (dragButton !== 0) return;
	rotY = normAngle(rotY + dx * 0.25);
	rotX = clampPitch(rotX - dy * 0.25);
	applyCam();
});
/** 抬手/手势中断：剩下的一根手指继续当旋转拖拽，全部抬起才收摊 */
function endPointer(e: PointerEvent): void {
	ptrs.delete(e.pointerId);
	if (ptrs.size < 2) pinch = null;
	if (ptrs.size === 1) {
		const p = ptrs.values().next().value;
		if (p) {
			lastPX = p.x;
			lastPY = p.y;
			dragButton = 0;
			dragging = true;
		}
		return;
	}
	if (ptrs.size === 0) {
		dragging = false;
		container.classList.remove("dragging");
	}
}
window.addEventListener("pointerup", endPointer);
window.addEventListener("pointercancel", endPointer);

// 双击中键（自由相机模式下）→ 聚焦到当前小球位置
// 帮助文案里这条一直是承诺，但原来写成 container.addEventListener("dblclick", e =>
// e.button !== 1 → return)：dblclick 事件的 button 恒为 0，那个分支从没进去过。
// 中键单击走 auxclick。与「中键拖动=平移」共存的判据：两次轻点间隔 <350ms 且
// 位移 <8px 才算双击，平移收尾时那一下 auxclick 不会误触发。
let lastMidClick = { t: 0, x: 0, y: 0 };
container.addEventListener("auxclick", (e) => {
	if (e.button !== 1) return;
	e.preventDefault();
	const now = performance.now();
	const again =
		now - lastMidClick.t < 350 &&
		Math.hypot(e.clientX - lastMidClick.x, e.clientY - lastMidClick.y) < 8;
	lastMidClick = again ? { t: 0, x: 0, y: 0 } : { t: now, x: e.clientX, y: e.clientY };
	if (!again) return;
	const dur = player?.duration ?? 0;
	if (dur > 0) setFocusX(focusXAtTime(visTime, dur), true);
});

// ── Verovio ───────────────────────────────────────────────────
let vtk: VrvToolkit | null = null;
async function initVerovio(): Promise<boolean> {
	try {
		const Module = await createVerovioModule();
		const t = new VrvToolkitClass(Module as never);
		vtk = t;
		// 回退自渲染与第二/三页同排版：读 lumiscore.layout（宽度/行距/谱表间距），
		// 缺省值与第二页一致；否则未经过第三页时第二页的宽度编辑会丢失。
		let spacingLinear = 0.25;
		let spacingSystem = 4;
		let spacingStaff = 12;
		try {
			const l = JSON.parse(sessionStorage.getItem("lumiscore.layout") ?? "null") as {
				spacingLinear?: unknown; spacingSystem?: unknown; spacingStaff?: unknown;
			} | null;
			if (l && typeof l === "object") {
				if (typeof l.spacingLinear === "number" && Number.isFinite(l.spacingLinear)) spacingLinear = l.spacingLinear;
				if (typeof l.spacingSystem === "number" && Number.isFinite(l.spacingSystem)) spacingSystem = l.spacingSystem;
				if (typeof l.spacingStaff === "number" && Number.isFinite(l.spacingStaff)) spacingStaff = l.spacingStaff;
			}
		} catch {
			/* 无排版数据时用默认 */
		}
		t.setOptions({
			pageWidth: 1200,
			scale: 45,
			spacingLinear,
			spacingNonLinear: 0.6,
			spacingSystem,
			spacingStaff,
			breaks: "none",
			footer: "none",
			header: "none",
			font: "Bravura",
		});
		return true;
	} catch (err) {
		console.error("Verovio 初始化失败", err);
		return false;
	}
}

// ── 数据：SVG 解析 → 世界坐标 ────────────────────────────────
type ElKind = "open" | "fill" | "text";
interface MappedEl {
	kind: ElKind;
	shapes: THREE.Shape[] | null; // fill 用（多子路径，SVG 坐标系）
	textPath?: boolean; // <text> 转来的 path：parseD 已按 winding 挂孔，makeFill 直接挤出（跳过 bbox 判孔）
	pts: { x: number; y: number }[] | null; // open 用（中心线点列，世界坐标）
	txt: string | null; // text 用
	w: number; // 世界尺寸
	h: number;
	worldX: number; // 世界坐标（元素中心）
	worldY: number;
	strokeW: number; // open 线宽（世界）
	sx: number; // SVG 屏幕坐标（调试/对照）
	sy: number;
	sw: number;
	sh: number;
	tag: string;
	el: Element;
	noteId: string | null; // 所属 <g class="note"> 的 id（演奏标记：notehead/artic 等共享同一 noteId）
	staffIdx: number; // 所属谱行的 getBBox().y 取整（聚类键：同一声部谱行 = 同一值，跨小节稳定）
	staffLine?: boolean; // 五线谱线（凸起 depth × 0.7）
	barLine?: boolean; // 小节线（凸起 depth × 0.85）
	anchor?: string | undefined; // <text> 的 text-anchor（start/middle/end，矢量文字 x 定位用）
}

let scoreH = 2.6; // 谱面世界高度
let allElems: MappedEl[] = [];
const renderProg = createRenderProgress();
const staffLineYCache = new WeakMap<Element, number>();
// 调试钩子（验证用）
(window as unknown as { __lumiDebug: unknown }).__lumiDebug = (limit = 200) => ({
	elems: allElems.map((e) => ({
		kind: e.kind,
		wx: Math.round(e.worldX * 100) / 100,
		wy: Math.round(e.worldY * 100) / 100,
		w: Math.round(e.w * 1000) / 1000,
		h: Math.round(e.h * 1000) / 1000,
		txt: e.kind === "text" ? (e.txt || "").slice(0, 8) : undefined,
		sw: Math.round(e.strokeW * 10000) / 10000,
		sk: (e.tag || "").slice(0, 12),
		staffIdx: e.staffIdx,
		np: e.pts?.length ?? 0,
		p0:
			e.pts && e.pts.length
				? `${Math.round(e.pts[0]!.x * 100) / 100},${Math.round(e.pts[0]!.y * 100) / 100}`
				: "",
		pL:
			e.pts && e.pts.length
				? `${Math.round(e.pts[e.pts.length - 1]!.x * 100) / 100},${Math.round(e.pts[e.pts.length - 1]!.y * 100) / 100}`
				: "",
	})),
	scoreH,
	trackLength,
	focusX,
	radius,
	rise: surf.rise,
	nElem: allElems.length,
	targets: playTargets.slice(0, limit).map((t, i) => ({
		i: i + 1,
		id: t.id,
		x: Math.round(t.x * 100) / 100,
		y: Math.round(t.y * 100) / 100,
		time: Math.round(t.time * 100) / 100,
		ch: t.channel,
		mk: t.mark,
	})),
	events: playEvents.length,
	ballSegs: ballTracks.map((bt) =>
		bt.segs.map((s) => ({
			kind: s.kind,
			ta: Math.round(s.ta * 100) / 100,
			tb: Math.round(s.tb * 100) / 100,
		})),
	),
	branches: ballTracks.map((bt) => bt.split ? {
		phase: bt.split.phase,
		ta: bt.segs[bt.split.mainSeg]?.ta,
		tb: bt.segs[bt.split.mainSeg2]?.tb,
		centerNode: bt.split.centerNode,
		joinNode: bt.split.joinNode,
	} : null),
	repeats: repeatInfo,
	// 材质调试：地面/底板/球是否已应用贴图（网络贴图验证用）
	groundMat: {
		hasMap: !!(bgGround.material as THREE.MeshStandardMaterial).map,
		metalness: (bgGround.material as THREE.MeshStandardMaterial).metalness,
		roughness: (bgGround.material as THREE.MeshStandardMaterial).roughness,
	},
	scoreMat: {
		hasMap: !!(backplate.material as THREE.MeshStandardMaterial).map,
	},
	// 时间线：画面秒换算（音画同步验证用）
	avOffset,
	toVisTime,
	audioFloor,
});
(window as unknown as { __lumiScene: unknown }).__lumiScene = () => {
	// 诊断：遍历整个 scene，按 x 区间过滤（定位"X 方块"真身用）
	const out: {
		type: string;
		src: string;
		x: number;
		y: number;
		z: number;
		visible: boolean;
		gtype: string;
		parent: string;
	}[] = [];
	scene.traverse((o) => {
		const ox = o.position.x;
		if (ox > 0.5 && ox < 3.5) {
			out.push({
				type: o.type,
				src:
					o.name ||
					(o as unknown as { userData?: { src?: string; kind?: string } })
						.userData?.src ||
					(o as unknown as { userData?: { kind?: string } }).userData?.kind ||
					"",
				x: Math.round(o.position.x * 100) / 100,
				y: Math.round(o.position.y * 100) / 100,
				z: Math.round(o.position.z * 100) / 100,
				visible: o.visible,
				gtype:
					(o as unknown as { geometry?: { type?: string } }).geometry?.type ??
					"",
				parent: o.parent?.type ?? "",
			});
		}
	});
	return out.slice(0, 120);
};
(window as unknown as { __lumiMesh: unknown }).__lumiMesh = () => {
	const out: {
		x: number;
		y: number;
		w: number;
		h: number;
		d: number;
		v: number;
		src: string;
		gtype: string;
	}[] = [];
	stage.traverse((o) => {
		const m = o as THREE.Mesh;
		if (!(m as unknown as { isMesh?: boolean }).isMesh) return;
		m.geometry.computeBoundingBox();
		const bb = m.geometry.boundingBox;
		const s = bb ? bb.getSize(new THREE.Vector3()) : new THREE.Vector3();
		out.push({
			x: Math.round(m.position.x * 100) / 100,
			y: Math.round(m.position.y * 100) / 100,
			w: Math.round(s.x * 1000) / 1000,
			h: Math.round(s.y * 1000) / 1000,
			d: Math.round(s.z * 1000) / 1000,
			v: m.geometry.attributes.position?.count ?? 0,
			src: (m.userData.src as string) || "",
			gtype: m.geometry.type,
		});
	});
	return out;
};

// ── SVG transform 解析（matrix/translate/scale/rotate，按出现顺序连乘） ──
function parseTransformToMatrix(s: string | null): {
	a: number;
	b: number;
	c: number;
	d: number;
	e: number;
	f: number;
} {
	let a = 1,
		b = 0,
		c = 0,
		d = 1,
		e = 0,
		f = 0;
	if (!s) return { a, b, c, d, e, f };
	const re = /(matrix|translate|scale|rotate)\(([^)]*)\)/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(s)) !== null) {
		const vals = (m[2] ?? "")
			.split(/[,\s]+/)
			.map((v) => parseFloat(v))
			.filter((v) => !Number.isNaN(v));
		const a0 = a,
			b0 = b,
			c0 = c,
			d0 = d,
			e0 = e,
			f0 = f;
		switch (m[1]) {
			case "matrix": {
				const [ma = 1, mb = 0, mc = 0, md = 1, me = 0, mf = 0] = vals;
				a = a0 * ma + c0 * mb;
				b = b0 * ma + d0 * mb;
				c = a0 * mc + c0 * md;
				d = b0 * mc + d0 * md;
				e = a0 * me + c0 * mf + e0;
				f = b0 * me + d0 * mf + f0;
				break;
			}
			case "translate": {
				const tx = vals[0] ?? 0,
					ty = vals[1] ?? 0;
				e = a0 * tx + c0 * ty + e0;
				f = b0 * tx + d0 * ty + f0;
				break;
			}
			case "scale": {
				const sx = vals[0] ?? 1,
					sy = vals[1] ?? sx;
				a = a0 * sx;
				b = b0 * sx;
				c = c0 * sy;
				d = d0 * sy;
				break;
			}
			case "rotate": {
				const ang = ((vals[0] ?? 0) * Math.PI) / 180;
				const ca = Math.cos(ang),
					sa = Math.sin(ang);
				a = a0 * ca + c0 * sa;
				b = b0 * ca + d0 * sa;
				c = -a0 * sa + c0 * ca;
				d = -b0 * sa + d0 * ca;
				break;
			}
		}
	}
	return { a, b, c, d, e, f };
}

/** SVG path 的 d → { shapes, pts, closed }
 *  groupWinding=true：<text> 转来的 path（data-text-path），按 nonzero 绕向 + 点在多边形内
 *    直接在本函数挂好孔（修复中文相交笔画"田/日/中/目"误填，见下）。
 *  groupWinding=false（默认）：Verovio 原始 path（谱号/升降号/拍号等 SMuFL），每个闭合环
 *    独立成 Shape，孔洞交 makeFill 按 bbox 归属——保持原管线，避免文字补丁影响音乐符号。 */
function parseD(
	d: string,
	transform?: string | null,
	groupWinding = false,
): {
	shapes: THREE.Shape[] | null;
	pts: { x: number; y: number }[] | null;
	closed: boolean;
} {
	// 按 M 拆分子路径（Bravura 字形 path 是多段独立闭合轮廓，合并会破坏三角化）
	const segs: { pts: { x: number; y: number }[]; closed: boolean }[] = [];
	let cur: { pts: { x: number; y: number }[]; closed: boolean } | null = null;
	let cx = 0,
		cy = 0,
		sx = 0,
		sy = 0;
	const nums = d.match(/[-+]?\d*\.?\d+(?:e[-+]?\d+)?/gi) || [];
	const cmds = d.replace(/[-+]?\d*\.?\d+(?:e[-+]?\d+)?/g, " ").trim();
	let ni = 0;
	const rd = (): number => {
		const v = Number(nums[ni]);
		ni++;
		return Number.isFinite(v) ? v : 0;
	};
	const pushT = (x: number, y: number): void => {
		if (!cur) return;
		const last = cur.pts[cur.pts.length - 1];
		if (!last || Math.abs(last.x - x) > 1e-3 || Math.abs(last.y - y) > 1e-3)
			cur.pts.push({ x, y });
	};
	const cubic = (
		c1x: number,
		c1y: number,
		c2x: number,
		c2y: number,
		ex: number,
		ey: number,
	): void => {
		const p0x = cx,
			p0y = cy;
		const len =
			Math.hypot(c1x - p0x, c1y - p0y) +
			Math.hypot(c2x - c1x, c2y - c1y) +
			Math.hypot(ex - c2x, ey - c2y);
		const n = Math.max(6, Math.ceil(len / 10));
		for (let i = 1; i <= n; i++) {
			const t = i / n,
				mt = 1 - t;
			pushT(
				mt * mt * mt * p0x +
					3 * mt * mt * t * c1x +
					3 * mt * t * t * c2x +
					t * t * t * ex,
				mt * mt * mt * p0y +
					3 * mt * mt * t * c1y +
					3 * mt * t * t * c2y +
					t * t * t * ey,
			);
		}
		cx = ex;
		cy = ey;
	};
	const quad = (c1x: number, c1y: number, ex: number, ey: number): void => {
		const p0x = cx,
			p0y = cy;
		const len =
			Math.hypot(c1x - p0x, c1y - p0y) + Math.hypot(ex - c1x, ey - c1y);
		const n = Math.max(6, Math.ceil(len / 10));
		for (let i = 1; i <= n; i++) {
			const t = i / n,
				mt = 1 - t;
			pushT(
				mt * mt * p0x + 2 * mt * t * c1x + t * t * ex,
				mt * mt * p0y + 2 * mt * t * c1y + t * t * ey,
			);
		}
		cx = ex;
		cy = ey;
	};
	for (const c of cmds) {
		const rel = c !== c.toUpperCase() && c !== "z" && c !== "Z";
		switch (c.toUpperCase()) {
			case "M":
				if (rel) {
					cx += rd();
					cy += rd();
				} else {
					cx = rd();
					cy = rd();
				}
				sx = cx;
				sy = cy;
				cur = { pts: [], closed: false };
				segs.push(cur);
				pushT(cx, cy);
				break;
			case "L":
				if (rel) {
					cx += rd();
					cy += rd();
				} else {
					cx = rd();
					cy = rd();
				}
				pushT(cx, cy);
				break;
			case "H":
				if (rel) {
					cx += rd();
				} else {
					cx = rd();
				}
				pushT(cx, cy);
				break;
			case "V":
				if (rel) {
					cy += rd();
				} else {
					cy = rd();
				}
				pushT(cx, cy);
				break;
			case "C": {
				let c1x = 0, c1y = 0, c2x = 0, c2y = 0, ex = 0, ey = 0;
				if (rel) {
					c1x = cx + rd();
					c1y = cy + rd();
					c2x = cx + rd();
					c2y = cy + rd();
					ex = cx + rd();
					ey = cy + rd();
				} else {
					c1x = rd();
					c1y = rd();
					c2x = rd();
					c2y = rd();
					ex = rd();
					ey = rd();
				}
				cubic(c1x, c1y, c2x, c2y, ex, ey);
				break;
			}
			case "S":
			case "Q": {
				let c1x = 0, c1y = 0, ex = 0, ey = 0;
				if (rel) {
					c1x = cx + rd();
					c1y = cy + rd();
					ex = cx + rd();
					ey = cy + rd();
				} else {
					c1x = rd();
					c1y = rd();
					ex = rd();
					ey = rd();
				}
				if (c.toUpperCase() === "S") {
					const c2x = c1x,
						c2y = c1y;
					cubic(cx, cy, c2x, c2y, ex, ey);
				} else {
					quad(c1x, c1y, ex, ey);
				}
				break;
			}
			case "T":
				if (rel) {
					cx += rd();
					cy += rd();
				} else {
					cx = rd();
					cy = rd();
				}
				pushT(cx, cy);
				break;
			case "A": {
				rd();
				rd();
				rd();
				rd();
				rd();
				if (rel) {
					cx += rd();
					cy += rd();
				} else {
					cx = rd();
					cy = rd();
				}
				pushT(cx, cy);
				break;
			}
			case "Z":
				if (cur) {
					cur.closed = true;
					pushT(sx, sy);
				}
				break;
		}
	}
	if (!segs.length) return { shapes: null, pts: null, closed: false };
	// 应用 path 自身 transform（如 scale(1,-1)）：让 shape/pts 与 getBBox（渲染几何）同坐标系
	const tf = parseTransformToMatrix(transform ?? null);
	const applyPts = (
		pts: { x: number; y: number }[],
	): { x: number; y: number }[] =>
		pts.map((p) => ({
			x: tf.a * p.x + tf.c * p.y + tf.e,
			y: tf.b * p.x + tf.d * p.y + tf.f,
		}));
	// 逐轮廓独立判定闭合。opentype 文字 path（toPathData）对 TrueType 字体不写 Z，
	// 靠首末点重合隐式闭合，且一个 <path> 常含多个轮廓（外轮廓/内孔/多个字符）。
	// 旧逻辑要求所有子路径都显式 Z 才判 fill，否则把所有轮廓拼成一条做闭合判定——
	// 多轮廓的首末点分属不同轮廓、相距很远，必然误判 open，文字被拉成只有侧壁、
	// 没有顶底的细管。这里每个 M 轮廓单独按面积判定——围出面积即闭合区域（无 Z
	// 也强制封口）；面积≈0 的往返细线才是开放线（ribbon）。
	//
	// 孔洞归类（关键，修复中文相交笔画"田/日/中/目"误填）：字体按 nonzero winding
	// 成字——正绕（面积同号于外框）的环各自是独立填充笔画，反绕环才是真正的孔。
	// 中文的中空（口/田外框）不是独立孔环，而是"接缝式凹多边形"单环（外框顶部留
	// 缝，另配横条笔画），田字横/竖笔画的 bbox 虽被外框 bbox 包住，但其中心落在
	// 外框凹口（非多边形内部），绝不能当孔。因此：
	//   1) 面积符号分外环 / 孔候选（外框方向由 transform 行列式决定，兼容 scale(1,-1)）；
	//   2) 孔候选只在"中心真实落在某外环多边形内（点在多边形内，非 bbox）"时挂为该外环的洞；
	//   3) 每个外环独立 Shape 挤出，相交/重叠的独立笔画几何重叠 → 视觉并集（nonzero 效果）。
	const contourArea2 = (pts: { x: number; y: number }[]): number => {
		let a = 0;
		for (let i = 0; i < pts.length; i++) {
			const p = pts[i]!;
			const q = pts[(i + 1) % pts.length]!;
			a += p.x * q.y - q.x * p.y;
		}
		return a;
	};
	/** 点是否在多边形内（射线法，含凹多边形；pts 首尾可重合） */
	const pointInRing = (
		px: number,
		py: number,
		pts: { x: number; y: number }[],
	): boolean => {
		let inside = false;
		for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
			const xi = pts[i]!.x,
				yi = pts[i]!.y,
				xj = pts[j]!.x,
				yj = pts[j]!.y;
			if (
				yi > py !== yj > py &&
				px < ((xj - xi) * (py - yi)) / (yj - yi) + xi
			)
				inside = !inside;
		}
		return inside;
	};
	interface Ring {
		pts: { x: number; y: number }[];
		area: number; // 带符号面积（鞋带公式，未除 2）
		cx: number;
		cy: number;
	}
	const closedRings: Ring[] = [];
	const openPts: { x: number; y: number }[] = [];
	for (const s of segs) {
		if (s.pts.length < 2) continue;
		const raw = s.pts;
		const first = raw[0]!;
		const last = raw[raw.length - 1]!;
		// 显式 Z 已在 Z 分支补过首点；未显式闭合则把首点追加到末尾强制封口
		const closedPts =
			Math.hypot(first.x - last.x, first.y - last.y) > 1e-6
				? [...raw, { x: first.x, y: first.y }]
				: raw;
		if (closedPts.length >= 3) {
			const ap = applyPts(closedPts);
			const a2 = contourArea2(ap);
			const area = Math.abs(a2) / 2;
			let minX = Infinity,
				maxX = -Infinity,
				minY = Infinity,
				maxY = -Infinity,
				cx = 0,
				cy = 0;
			for (const p of ap) {
				minX = Math.min(minX, p.x);
				maxX = Math.max(maxX, p.x);
				minY = Math.min(minY, p.y);
				maxY = Math.max(maxY, p.y);
				cx += p.x;
				cy += p.y;
			}
			const span = Math.hypot(maxX - minX, maxY - minY) || 1e-9;
			if (area > span * span * 0.005) {
				closedRings.push({ pts: ap, area: a2, cx: cx / ap.length, cy: cy / ap.length });
				continue;
			}
		}
		// 开放线：用未封口的原始点（避免首尾多出一条闭合边）
		openPts.push(...raw);
	}
	// 只要有闭合区域就按 fill 渲染（文字/符号场景，混入的零散开放线无意义）；
	// 否则全是开放线，保持原行为拼成一条点列交 ribbon（makeRibbon 会按折返断开）。
	if (closedRings.length) {
		const buildShape = (pts: { x: number; y: number }[]): THREE.Shape => {
			const sh = new THREE.Shape();
			sh.moveTo(pts[0]!.x, pts[0]!.y);
			for (let i = 1; i < pts.length; i++) sh.lineTo(pts[i]!.x, pts[i]!.y);
			sh.closePath();
			return sh;
		};
		// Verovio 原始 path（谱号/升降号/拍号等 SMuFL）：每环独立 Shape，孔洞交 makeFill
		// 按 bbox 归属——保持原管线，不套用文字的 winding 补丁。
		if (!groupWinding) {
			return {
				shapes: closedRings.map((r) => buildShape(r.pts)),
				pts: null,
				closed: true,
			};
		}
		// path 自身 transform（如 SMuFL 的 scale(1,-1)）会翻转绕向：负行列式时外框符号取反
		const flipped = tf.a * tf.d - tf.b * tf.c < 0;
		const outerSign = flipped ? -1 : 1;
		const outerRings = closedRings.filter((r) => r.area * outerSign > 0);
		const holeRings = closedRings.filter((r) => r.area * outerSign < 0);
		const closedShapes = outerRings.map((o) => buildShape(o.pts));
		// 每个孔挂到"中心落在其内部、且面积最小（最内层）"的外环；反转点序使孔绕向与外框一致
		for (const h of holeRings) {
			let bestIdx = -1;
			let bestArea = Infinity;
			for (let oi = 0; oi < outerRings.length; oi++) {
				const o = outerRings[oi]!;
				if (
					pointInRing(h.cx, h.cy, o.pts) &&
					Math.abs(o.area) < bestArea
				) {
					bestArea = Math.abs(o.area);
					bestIdx = oi;
				}
			}
			if (bestIdx >= 0) {
				const rev = [...h.pts].reverse();
				const path = new THREE.Path();
				path.moveTo(rev[0]!.x, rev[0]!.y);
				for (let i = 1; i < rev.length; i++) path.lineTo(rev[i]!.x, rev[i]!.y);
				path.closePath();
				closedShapes[bestIdx]!.holes.push(path);
			} else {
				// 兜底：找不到所属外环（极少，退化/接缝），按独立外环挤出避免消失
				closedShapes.push(buildShape([...h.pts].reverse()));
			}
		}
		return { shapes: closedShapes, pts: null, closed: true };
	}
	return {
		shapes: null,
		pts: openPts.length >= 2 ? applyPts(openPts) : null,
		closed: false,
	};
}

/** 元素屏幕左上角 + 尺寸（getBoundingClientRect 含祖先 transform 与 CSS 缩放；返回左上角，parseScore 自行取中心） */
function screenRect(el: Element): {
	x: number;
	y: number;
	w: number;
	h: number;
} {
	const r = (el as SVGGraphicsElement).getBoundingClientRect();
	return { x: r.left, y: r.top, w: r.width, h: r.height };
}

// ── SVG 解析（parseScore + 谱面 y 居中） ─────────────────────
// 入口预处理：<text> → <path>（用户方案，一步到位）：文字在进入解析管线前就
// 转成字体轮廓 path，之后与拍号/三连音数字等 SMuFL 字形走**完全同一条 fill
// 管线**（bbox→世界映射 + fillFlip + 裁剪 + 凸起 + 材质），不再有任何 text
// 特殊映射。轮廓由 opentype.js 从 Liberation.ttf 生成（toPathData 直接输出
// SVG path d，y-down 与 SVG 同向）。规则：
//   · 按叶子 tspan 取文本与字号（font-family=Bravura 的 SMuFL 部分跳过——
//     和弦延续线等私有区字符系统字体画不出，是"X 豆腐框"的根因）
//   · 剔除换行与缺字形字符（glyph.index===0，含 CJK——无字形的 text 保留，
//     由 makeTextPlane 贴图字块回退）
//   · x 按 text-anchor（start/middle/end）+ 基线 y 定位，与 2D 渲染同语义
function svgTextsToPaths(host: HTMLElement): void {
	if (!textFont) return;
	const SVG_NS = "http://www.w3.org/2000/svg";
	/**
	 * 一段文本（叶子 tspan）→ path d。按字符选字体（SMuFL→Leland、拉丁→Liberation、
	 * 中文→Noto 7000 子集），同字体连续段合串（保留 kerning），跨字体段按 advance 推进。
	 * 返回 { d, x1, x2 }（字形墨迹水平范围，供 text-anchor 定位）。
	 */
	const runToPath = (
		txt: string,
		fs2: number,
		bx: number,
		by: number,
	): string | null => {
		// 字符 → 字体 分段
		const segs: { font: NonNullable<typeof textFont>; chars: string[] }[] = [];
		for (const ch of txt) {
			if (/\s/.test(ch) && !/[\uE000-\uF8FF]/.test(ch)) {
				// 空白：advance 推进（挂到当前段外单独处理）
				const tail = segs[segs.length - 1];
				if (tail) tail.chars.push(ch);
				else segs.push({ font: textFont!, chars: [ch] });
				continue;
			}
			const font = fontForChar(ch);
			if (!font) continue; // 三套字体都缺字形 → 跳过该字符
			const last = segs[segs.length - 1];
			if (last && last.font === font) last.chars.push(ch);
			else segs.push({ font, chars: [ch] });
		}
		let x = bx;
		let any = false;
		let dAll = "";
		for (const seg of segs) {
			const str = seg.chars.join("");
			// 段内 path（起点 x、基线 by；opentype y-down 与 SVG 同向）
			try {
				const p = seg.font.getPath(str, x, by, fs2);
				if (p.commands.length) {
					dAll += (dAll ? " " : "") + p.toPathData(2);
					any = true;
				}
				x += seg.font.getAdvanceWidth(str, fs2);
			} catch {
				/* 段失败跳过 */
			}
		}
		return any ? dAll : null;
	};
	const inkWidth = (
		txt: string,
		fs2: number,
	): number => {
		let w = 0;
		let cur = "";
		let curFont: NonNullable<typeof textFont> | null = null;
		const flush = (): void => {
			if (cur && curFont) w += curFont.getAdvanceWidth(cur, fs2);
			cur = "";
		};
		for (const ch of txt) {
			const font = /[\uE000-\uF8FF]/.test(ch) ? musicFont : fontForChar(ch);
			if (font && font === curFont) cur += ch;
			else {
				flush();
				curFont = font;
				cur = ch;
			}
		}
		flush();
		return w;
	};
	for (const t of [...host.querySelectorAll("text")]) {
		const x = parseFloat(t.getAttribute("x") ?? "0") || 0;
		const y = parseFloat(t.getAttribute("y") ?? "0") || 0;
		const anchor = t.getAttribute("text-anchor") ?? "start";
		let replacedAny = false;
		for (const leaf of t.querySelectorAll("tspan")) {
			if (leaf.querySelector("tspan")) continue; // 只取叶子
			const isBravura = (leaf.getAttribute("font-family") ?? "").includes("Bravura");
			const fs = parseFloat(leaf.getAttribute("font-size") ?? "0");
			if (!(fs > 0)) continue;
			// Bravura tspan = SMuFL 音乐字形（和弦延续线等）：Leland 轮廓渲染（不再跳过）
			// 常规 tspan = 文本：剔换行制表，逐字符选字体（Leland/Noto 兜底后仍缺的跳过）
			const raw = [...(leaf.textContent ?? "")]
				.filter((ch) => !(ch === "\n" || ch === "\r" || ch === "\t"))
				.join("");
			const usable = [...raw].filter((ch) => /[\uE000-\uF8FF]/.test(ch) ? !!musicFont : !!fontForChar(ch)).join("");
			if (!usable.trim() && !/[\uE000-\uF8FF]/.test(usable)) continue;
			const w = inkWidth(usable, fs);
			let x0 = x; // start：直接从锚点排
			if (anchor === "middle") x0 = x - w / 2;
			else if (anchor === "end") x0 = x - w;
			const d = runToPath(usable, fs, x0, y);
			if (!d) continue;
			const pathEl = document.createElementNS(SVG_NS, "path");
			pathEl.setAttribute("d", d);
			pathEl.setAttribute("data-text-path", "1"); // 标记：文字轮廓，3D 走 winding 判孔补丁
			t.before(pathEl);
			replacedAny = true;
		}
		if (replacedAny) t.remove(); // 原文本元素移除（已全部转成 path）
	}
}

function parseScore(svgStr: string, hasText = false): {
	elems: MappedEl[];
	natW: number;
	natH: number;
} {
	const host = document.createElement("div");
	host.innerHTML = svgStr;
	// 不重编号 g.note id：导入流水线已为每个音符注入稳定 id（msN…，score-preprocess.ts），
	// Verovio 原样透传 → 与第 3 页连线存储的 id 完全一致，跨页直接映射，无需翻译。
	document.body.appendChild(host); // 挂载后 getBBox/getComputedStyle 才有布局
	try {
		// hasText 由调用方在 DOMParser 阶段判定；无 <text> 时即使后台字体
		// 尚未就绪也不必再扫描/等待字体转换。
		if (hasText) svgTextsToPaths(host); // <text> → <path>：文字从此走 fill 管线（与拍号/三连音数字同一条）
		const svg = host.querySelector("svg") as unknown as SVGSVGElement;

		// defs 字形
		const defShapes = new Map<
			string,
			{ shapes: THREE.Shape[]; w: number; h: number }
		>();
		// Verovio 对字体缺字符（如 CJK）渲染的占位：一个"带 X 的方框" symbol
		// （def 轮廓仅两条对角线）——记录其 id，use 分支跳过（文字本体由 text 管线渲染）
		const placeholderIds = new Set<string>();
		for (const g of host.querySelectorAll("defs g[id]")) {
			const p = g.querySelector("path");
			const d = p?.getAttribute("d");
			if (!d) continue;
			const pd = parseD(d, p?.getAttribute("transform"));
			if (pd.shapes) {
				const b = (p as SVGGraphicsElement).getBBox();
				defShapes.set(g.id, { shapes: pd.shapes, w: b.width, h: b.height });
				// X 占位特征：恰好两条直线段（M+L ×2，无曲线），且接近正方形
				const cmds = (d.match(/[MLCQZ]/gi) || []).length;
				const ms = (d.match(/M/gi) || []).length;
				if (ms === 2 && cmds === 4 && b.width > 0 && Math.abs(b.width - b.height) < b.width * 0.3) {
					placeholderIds.add(g.id);
				}
			}
		}

		interface RawEl {
			kind: ElKind;
			shapes: THREE.Shape[] | null;
			pts: { x: number; y: number }[] | null;
			txt: string | null;
			el: Element;
			textPath?: boolean;
			oW: number;
			oH: number;
			oCX: number;
			oCY: number;
			strokeW: number;
			flipY: boolean;
			anchor?: string | undefined;
		}
		const raws: RawEl[] = [];
		const push = (r: {
			kind: ElKind;
			shapes: THREE.Shape[] | null;
			pts: { x: number; y: number }[] | null;
			txt: string | null;
			el: Element;
			textPath?: boolean;
			oW?: number;
			oH?: number;
			oCX?: number;
			oCY?: number;
			strokeW: number;
			flipY?: boolean;
			anchor?: string | undefined;
		}): void => {
			const rc = screenRect(r.el);
			const oW = (r.oW ?? 0) > 0 ? (r.oW ?? 0) : 1;
			const oH = (r.oH ?? 0) > 0 ? (r.oH ?? 0) : 1;
			raws.push({
				kind: r.kind,
				shapes: r.shapes,
				pts: r.pts,
				txt: r.txt,
				el: r.el,
				textPath: r.textPath === true,
				oW,
				oH,
				oCX: r.oCX ?? 0,
				oCY: r.oCY ?? 0,
				strokeW: r.strokeW,
				flipY: r.flipY !== false,
				anchor: r.anchor,
			});
		};

		for (const p of host.querySelectorAll("path")) {
			if (p.closest("defs")) continue;
			const d = p.getAttribute("d");
			if (!d) continue;
			const b = (p as SVGGraphicsElement).getBBox();
			// data-text-path：<text> 转来的文字轮廓走 winding 判孔补丁；无此标记的 Verovio
			// 原始 path（谱号/升降号等 SMuFL）走原 bbox 管线。
			const isTextPath = p.getAttribute("data-text-path") === "1";
			const pd = parseD(d, p.getAttribute("transform"), isTextPath);
			const swC = parseFloat(getComputedStyle(p).strokeWidth) || 0;
			const strokeAttr =
				swC > 0
					? swC
					: parseFloat(p.getAttribute("stroke-width") ?? "0") || 0.3;
			push({
				kind: pd.closed ? "fill" : "open",
				shapes: pd.closed ? pd.shapes : null,
				pts: pd.closed ? null : pd.pts,
				txt: null,
				el: p,
				textPath: isTextPath,
				oW: b.width,
				oH: b.height,
				oCX: b.x + b.width / 2,
				oCY: b.y + b.height / 2,
				strokeW: strokeAttr,
			});
		}
		for (const u of host.querySelectorAll("use")) {
			const href = u.getAttribute("href") ?? u.getAttribute("xlink:href") ?? "";
			const sh = defShapes.get(href.replace(/^#/, ""));
			if (!sh) continue;
			if (placeholderIds.has(href.replace(/^#/, ""))) continue; // 缺字符 X 占位框：跳过（文字本体走 text 管线）
			push({
				kind: "fill",
				shapes: sh.shapes.map((s) => s.clone()),
				pts: null,
				txt: null,
				el: u,
				oW: sh.w,
				oH: sh.h,
				oCX: 0,
				oCY: 0,
				strokeW: 0,
				flipY: false,
			});
		}
		for (const t of host.querySelectorAll("text")) {
			// 按叶子 tspan 逐个解析：Verovio 的 <text> 常含多层 tspan（外层仅定位、
			// 叶子带真实字号），有的一个 <text> 里拼了多个不同位置的文本——
			// 用整段 <text> 的 rect/内容会得到跨小节的大框 + 拼接串（渲染成
			// 巨型长条）。叶子 tspan 各有精确 rect，逐个入列。
			const leaves = [...t.querySelectorAll("tspan")].filter(
				(ts) =>
					(ts.textContent?.trim() ?? "") !== "" &&
					!ts.querySelector("tspan"),
			);
			const nodes: Element[] = leaves.length ? leaves : [t];
			for (const node of nodes) {
				// 剔除 SMuFL 私有区字符（U+E000–F8FF）：Verovio 会把和弦的 Bravura
				// 音乐字形部分（延续线等）放进独立 tspan——canvas fillText 用系统
				// 字体画不出这些字符，会渲染成"X 豆腐框"；只保留常规文本部分
				//（其余字符由 use/fill 管线按矢量字形处理）。
				const txt = (node.textContent ?? "")
					.replace(/[\uE000-\uF8FF]/g, "")
					.trim();
				if (!txt) continue;
				push({
					kind: "text",
					shapes: null,
					pts: null,
					txt,
					el: node,
					oW: 1,
					oH: 1,
					oCX: 0,
					oCY: 0,
					strokeW: 0,
					anchor:
						t.getAttribute("text-anchor") ?? undefined, // 矢量文字 x 定位（start/middle/end）
				});
			}
		}
		for (const e of host.querySelectorAll("ellipse")) {
			const rx = parseFloat(e.getAttribute("rx") ?? "0") || 1;
			const ry = parseFloat(e.getAttribute("ry") ?? "0") || rx;
			const b = (e as SVGGraphicsElement).getBBox();
			push({
				kind: "fill",
				shapes: [makeCircleShape(rx, ry)],
				pts: null,
				txt: null,
				el: e,
				oW: b.width,
				oH: b.height,
				oCX: b.x + b.width / 2,
				oCY: b.y + b.height / 2,
				strokeW: 0,
			});
		}
		for (const r of host.querySelectorAll("rect")) {
			const wA = parseFloat(r.getAttribute("width") ?? "0") || 0;
			const hA = parseFloat(r.getAttribute("height") ?? "0") || 0;
			if (!wA && !hA) continue;
			const b = (r as SVGGraphicsElement).getBBox();
			const swC = parseFloat(getComputedStyle(r).strokeWidth) || 0;
			const vertical = hA > wA;
			push({
				kind: "open",
				shapes: null,
				pts: vertical
					? [
							{ x: b.x + b.width / 2, y: b.y },
							{ x: b.x + b.width / 2, y: b.y + b.height },
						]
					: [
							{ x: b.x, y: b.y + b.height / 2 },
							{ x: b.x + b.width, y: b.y + b.height / 2 },
						],
				txt: null,
				el: r,
				oW: b.width,
				oH: b.height,
				oCX: b.x + b.width / 2,
				oCY: b.y + b.height / 2,
				strokeW: swC > 0 ? swC : Math.min(wA, hA),
			});
		}
		// <line>：Verovio 小节线/谱线常用 <line x1 y1 x2 y2> 画，之前漏遍历导致部分小节线消失
		for (const l of host.querySelectorAll("line")) {
			if (l.closest("defs")) continue;
			const swC = parseFloat(getComputedStyle(l).strokeWidth) || 0;
			const b = (l as SVGGraphicsElement).getBBox();
			const vertical = b.height > b.width;
			push({
				kind: "open",
				shapes: null,
				pts: vertical
					? [
							{ x: b.x + b.width / 2, y: b.y },
							{ x: b.x + b.width / 2, y: b.y + b.height },
						]
					: [
							{ x: b.x, y: b.y + b.height / 2 },
							{ x: b.x + b.width, y: b.y + b.height / 2 },
						],
				txt: null,
				el: l,
				oW: b.width,
				oH: b.height,
				oCX: b.x + b.width / 2,
				oCY: b.y + b.height / 2,
				strokeW: swC > 0 ? swC : 0.3,
			});
		}
		// <polyline>：Verovio 三连音括号（tupletBracket）用 polyline 画，之前漏遍历
		// 导致三连音细线在 3D 缺失。points="x1,y1 x2,y2 ..." → 折线 pts（open 丝带）。
		for (const pl of host.querySelectorAll("polyline")) {
			if (pl.closest("defs")) continue;
			const rawPts = (pl.getAttribute("points") ?? "")
				.trim()
				.split(/[\s,]+/)
				.map((v) => parseFloat(v))
				.filter((v) => Number.isFinite(v));
			if (rawPts.length < 4) continue;
			const pts: { x: number; y: number }[] = [];
			for (let pi = 0; pi + 1 < rawPts.length; pi += 2)
				pts.push({ x: rawPts[pi]!, y: rawPts[pi + 1]! });
			const swC = parseFloat(getComputedStyle(pl).strokeWidth) || 0;
			const b = (pl as SVGGraphicsElement).getBBox();
			push({
				kind: "open",
				shapes: null,
				pts,
				txt: null,
				el: pl,
				oW: b.width,
				oH: b.height,
				oCX: b.x + b.width / 2,
				oCY: b.y + b.height / 2,
				strokeW: swC > 0 ? swC : 0.3,
			});
		}
		// 注意：不能在此 remove host——下方归一化/映射还要用 getBoundingClientRect（脱离 DOM 返回 0）→ 在 finally 统一移除

		if (!raws.length) return { elems: [], natW: 0, natH: 0 };
		// 归一化：内容屏幕范围 → 世界尺寸
		const xs = raws.map((r) => screenRect(r.el).x);
		const ys = raws.map((r) => screenRect(r.el).y);
		const xMin = Math.min(...xs);
		const yMin = Math.min(...ys);
		const xMax = Math.max(
			...xs.map(
				(_, i) => screenRect(raws[i]!.el).x + screenRect(raws[i]!.el).w,
			),
		);
		const yMax = Math.max(
			...ys.map(
				(_, i) => screenRect(raws[i]!.el).y + screenRect(raws[i]!.el).h,
			),
		);
		const spanX = Math.max(1e-6, xMax - xMin);
		const spanY = Math.max(1e-6, yMax - yMin);
		// 世界尺寸基准 = 内容范围（Verovio 的 width/height 只是页面尺寸，元素坐标带偏移且溢出）
		const natW = spanX;
		const natH = spanY;
		// 谱面 y 居中：内容顶部为 0 → 平移使中线（内容中心）与 x 轴重合（用户坐标轴规则）
		const yOff = natH / 2 / PX_PER_UNIT;

		// 锚点换算映射：世界 Y = (内容中线 − 屏幕Y)/PX_PER_UNIT，屏幕Y 与 SVG 用户Y 成比例。
		// 内容顶（SVG bb.y）→ 世界 +scoreH/2，内容底 → −scoreH/2，据此拟合 a/b。
		try {
			const bb = svg.getBBox();
			const scoreHLocal = natH / PX_PER_UNIT;
			const scoreWLocal = natW / PX_PER_UNIT;
			const ctm = svg.getScreenCTM();
			const screenScaleX = ctm ? Math.hypot(ctm.a, ctm.b) : 0;
			const screenScaleY = ctm ? Math.hypot(ctm.c, ctm.d) : 0;
			if (ctm && screenScaleX > 1e-9 && screenScaleY > 1e-9) {
				// parseScore 的归一化：worldX=(screenX-xMin)*scoreWLocal/spanX，
				// worldY=scoreHLocal/2-(screenY-yMin)*scoreHLocal/spanY。
				svgUserToWorldX = screenScaleX * scoreWLocal / Math.max(1e-6, xMax - xMin);
				svgUserToWorldY = screenScaleY * scoreHLocal / Math.max(1e-6, yMax - yMin);
				anchorYMap = {
					a: -ctm.d * scoreHLocal / Math.max(1e-6, yMax - yMin),
					b: scoreHLocal / 2 - (ctm.f - yMin) * scoreHLocal / Math.max(1e-6, yMax - yMin),
				};
			} else {
				// 无 CTM 的环境（部分测试/非浏览器实现）退回内容包围盒拟合。
				if (bb.width > 1e-6) svgUserToWorldX = scoreWLocal / bb.width;
				if (bb.height > 1e-6) {
					const a = -scoreHLocal / bb.height;
					svgUserToWorldY = -a;
					anchorYMap = { a, b: scoreHLocal / 2 - a * bb.y };
				} else {
					anchorYMap = null;
				}
			}
		} catch {
			anchorYMap = null;
		}

		const elems: MappedEl[] = raws.map((r) => {
			const rc = screenRect(r.el);
			const scaleX = r.oW > 0 ? rc.w / r.oW : 1;
			const scaleY =
				r.oH > 0 ? (r.flipY ? -rc.h / r.oH : rc.h / r.oH) : r.flipY ? -1 : 1;
			// 线元素（bbox 某一维为 0）的缩放：取非零维度比例（竖线宽 0 → 用高度比例，横线高 0 → 用宽度比例）
			const sScale =
				r.oW > 0 && rc.w > 0
					? rc.w / r.oW
					: r.oH > 0 && rc.h > 0
						? Math.abs(rc.h / r.oH)
						: 1;
			const cx = rc.x + rc.w / 2;
			const cy = rc.y + rc.h / 2;
			const wx = (((cx - xMin) / spanX) * natW) / PX_PER_UNIT;
			const wy = (((yMax - cy) / spanY) * natH) / PX_PER_UNIT - yOff;
			let pts: { x: number; y: number }[] | null = null;
			if (r.kind === "open" && r.pts && r.pts.length >= 2) {
				pts = r.pts.map((pt) => ({
					x: wx + ((pt.x - r.oCX) * scaleX) / PX_PER_UNIT,
					y: wy + ((pt.y - r.oCY) * scaleY) / PX_PER_UNIT,
				}));
			}
			return {
				kind: r.kind,
				worldX: wx,
				worldY: wy,
				w: ((rc.w / spanX) * natW) / PX_PER_UNIT,
				h: ((rc.h / spanY) * natH) / PX_PER_UNIT,
				strokeW: (r.strokeW * sScale) / PX_PER_UNIT,
				pts,
				shapes: r.kind === "fill" ? r.shapes : null,
				textPath: r.textPath === true,
				txt: r.kind === "text" ? r.txt : null,
				anchor: r.anchor,
				sx: rc.x,
				sy: rc.y,
				sw: rc.w,
				sh: rc.h,
				tag: r.el.tagName,
				el: r.el,
				// 小节线：Verovio 输出形式为 <g class="barLine"> 内多条垂直单段 path/line
				barLine: r.kind === "open" && !!r.el.closest("g.barLine"),
				noteId: r.el.closest("g.note")
					? r.el.closest("g.note")!.getAttribute("id")
					: null,
				staffIdx: (() => {
					const s = r.el.closest("g.staff");
					if (!s) return -1;
					// 谱行标识：谱行内五线谱线（横向细长 path）的最小 y（跨小节稳定）→ 后续按 y 聚类分链
					let v = staffLineYCache.get(s);
					if (v === undefined) {
						const lines = Array.from(s.querySelectorAll("path")).filter((p) => {
							const bb = (p as SVGGraphicsElement).getBBox();
							return bb.width > 50 && bb.height < 1;
						});
						v = lines.length
							? Math.min(
									...lines.map((l) => (l as SVGGraphicsElement).getBBox().y),
								)
							: (s as SVGGraphicsElement).getBBox().y;
						staffLineYCache.set(s, v);
					}
					return Math.round(v);
				})(),
			};
		});
		return { elems, natW, natH };
	} finally {
		// 无论解析成功/中途抛异常（getBBox 等），都移除挂载的隐藏 host，避免残留 DOM
		host.remove();
	}
}

/** 谱线合并：Verovio 把每条五线谱线画成多段（段间留缝 ~0.1 世界），3D 局部放大时"隔一段断开"。
 *  把同 y 的横长线（谱线）段按 x 排序后首尾相连成一条连续线；短横线（加线/小节内装饰）不动。 */
function mergeStaffLines(elems: MappedEl[]): MappedEl[] {
	const lines = elems.filter(
		(e) =>
			e.kind === "open" &&
			e.pts &&
			e.pts.length >= 2 &&
			Math.abs(e.pts[0]!.y - e.pts[e.pts.length - 1]!.y) < 0.0005 && // 水平线
			e.w > 0.5, // 谱线级长线（加线短，跳过）
	);
	if (lines.length < 2) return elems;
	// 按 y 分组（同一谱线所有段的 y 中心一致；容差 0.001 世界）
	const groups: MappedEl[][] = [];
	for (const l of lines) {
		const y = l.pts![0]!.y;
		const g = groups.find((gr) => Math.abs(gr[0]!.pts![0]!.y - y) < 0.001);
		if (g) g.push(l);
		else groups.push([l]);
	}
	const merged = groups
		.filter((g) => g.length > 1)
		.map((g) => {
			g.sort((a, b) => a.pts![0]!.x - b.pts![0]!.x);
			// 段的 pts 是绝对世界坐标（parseScore 已含 wx/wy）——直接拼接，不能再加 seg.worldX（否则双重偏移）
			const abs: { x: number; y: number }[] = [];
			for (const seg of g) {
				for (const pt of seg.pts!) abs.push({ x: pt.x, y: pt.y });
			}
			const clean: { x: number; y: number }[] = [];
			for (const pt of abs) {
				const last = clean[clean.length - 1];
				if (
					!last ||
					Math.abs(last.x - pt.x) > 1e-6 ||
					Math.abs(last.y - pt.y) > 1e-6
				)
					clean.push(pt);
			}
			if (clean.length < 2) return null;
			const minX = Math.min(...clean.map((p) => p.x));
			const maxX = Math.max(...clean.map((p) => p.x));
			const cX = (minX + maxX) / 2;
			const baseY = g[0]!.worldY;
			const m = { ...g[0]! };
			m.staffLine = true; // 合并后的长横线 = 五线谱线（凸起 depth × 0.7）
			m.pts = clean.map((p) => ({ x: p.x - cX, y: p.y - baseY }));
			m.worldX = cX;
			m.w = maxX - minX;
			return m;
		})
		.filter((m): m is MappedEl => !!m);
	if (!merged.length) return elems;
	const lineSet = new Set(lines);
	return [...elems.filter((e) => !lineSet.has(e)), ...merged];
}

function makeCircleShape(rx: number, ry: number): THREE.Shape {
	const s = new THREE.Shape();
	const k = 0.5522847498;
	const cx = 0,
		cy = 0;
	s.moveTo(cx + rx, cy);
	s.bezierCurveTo(cx + rx, cy + ry * k, cx + rx * k, cy + ry, cx, cy + ry);
	s.bezierCurveTo(cx - rx * k, cy + ry, cx - rx, cy + ry * k, cx - rx, cy);
	s.bezierCurveTo(cx - rx, cy - ry * k, cx - rx * k, cy - ry, cx, cy - ry);
	s.bezierCurveTo(cx + rx * k, cy - ry, cx + rx, cy - ry * k, cx + rx, cy);
	return s;
}

// ═══════════ 演奏打标（识别"需要演奏"的音符/和弦 → 小球跳目标） ═══════════
// 数据来源：
//   SVG 层：<g class="note"> 是演奏单位（notehead use 是位置锚点）——3D 位置（worldX/worldY）
//   MIDI 层：演奏事件（音高/时间/时值）——将来小球跳动的规则数据（MIDI 优先，无则从 XML 提取）
interface PlayTarget {
	x: number;
	y: number;
	id: string | null;
	time: number; // 演奏时间（秒；绑定自 MIDI 事件或 x 线性映射）
	channel: number; // 轨号（决定点亮颜色）
	mark: number; // 轨道标记（谱行聚类）：轨迹线/球只连接标记相同的音符
	staffY: number; // 所属 g.staff 的 getBBox().y（聚类键）
}
//   MIDI 层：演奏事件（音高/时间/时值）——小球跳动规则数据（统一来自 score/midiEvents）
interface RepeatInfo {
	type: "forward" | "backward";
	measure: number;
}

let playTargets: PlayTarget[] = [];
let playEvents: PlayEvent[] = [];
let repeatInfo: RepeatInfo[] = [];

/** 从 3D 元素（带 noteId 标记）提取演奏目标：每个 g.note = 一个演奏单位 */
function extractPlayTargets(elems: MappedEl[]): PlayTarget[] {
	const byNote = new Map<string, MappedEl[]>();
	for (const e of elems) {
		if (!e.noteId) continue;
		const a = byNote.get(e.noteId) ?? [];
		a.push(e);
		byNote.set(e.noteId, a);
	}
	const targets: PlayTarget[] = [];
	for (const [id, list] of byNote) {
		const nh = list.find((e) => e.el.closest(".notehead")) ?? list[0]!;
		targets.push({
			x: nh.worldX,
			y: nh.worldY,
			id,
			time: 0,
			channel: 0,
			mark: 0,
			staffY: nh.staffIdx,
		});
	}
	// 谱行聚类：staffY（谱线 y，fallback 内容顶）按 800 桶归并（谱行间距>1500 分开、内容浮动<800 合并）→ 每谱行唯一 mark（钢琴左右手=两条链）
	const ys = [...new Set(targets.map((t) => Math.floor(t.staffY / 800)))];
	ys.sort((a, b) => a - b);
	const mkMap = new Map(ys.map((y, i) => [y, i]));
	targets.forEach((t) => {
		t.mark = mkMap.get(Math.floor(t.staffY / 800))!;
	});
	targets.sort((a, b) => a.x - b.x);
	return targets;
}

function midiFromStep(step: string, alter: number, octave: number): number {
	const base: Record<string, number> = {
		C: 0,
		D: 2,
		E: 4,
		F: 5,
		G: 7,
		A: 9,
		B: 11,
	};
	return (octave + 1) * 12 + (base[step] ?? 0) + alter;
}

/** XML 提取演奏事件（MusicXML/MEI；MIDI 缺失时的 fallback；多声部按文档序合流） */
function extractXmlEvents(xmlStr: string): PlayEvent[] {
	const doc = new DOMParser().parseFromString(xmlStr, "application/xml");
	const out: PlayEvent[] = [];
	if (doc.querySelector("score-partwise, score-timewise")) {
		// MusicXML：pitch/duration/divisions；rest 只推进时间
		const notes = doc.getElementsByTagName("note");
		const divisions =
			parseFloat(doc.querySelector("divisions")?.textContent ?? "1") || 1;
		let t = 0;
		for (let i = 0; i < notes.length; i++) {
			const n = notes[i]!;
			const d =
				parseFloat(n.querySelector("duration")?.textContent ?? "0") || 0;
			if (n.querySelector("grace")) continue; // 装饰音：跳过且不推进
			const p = n.querySelector("pitch");
			if (!p) {
				t += d / divisions;
				continue;
			}
			const step = p.querySelector("step")?.textContent ?? "C";
			const alter =
				parseFloat(p.querySelector("alter")?.textContent ?? "0") || 0;
			const octave = parseInt(p.querySelector("octave")?.textContent ?? "4", 10);
			out.push({
				midi: midiFromStep(step, alter, octave),
				time: t,
				dur: d / divisions,
				vel: 90,
				channel: 0,
			});
			t += d / divisions;
		}
	} else if (doc.querySelector("mei")) {
		// MEI：pname/oct/dur/dots（dur="4" = 四分音符 1 拍）
		const durBeats: Record<string, number> = {
			"1": 4,
			"2": 2,
			"4": 1,
			"8": 0.5,
			"16": 0.25,
			"32": 0.125,
			"64": 0.0625,
			breve: 8,
			long: 16,
		};
		const base: Record<string, number> = {
			c: 0,
			d: 2,
			e: 4,
			f: 5,
			g: 7,
			a: 9,
			b: 11,
		};
		const notes = doc.getElementsByTagName("note");
		let t = 0;
		for (let i = 0; i < notes.length; i++) {
			const n = notes[i]!;
			const dr = n.getAttribute("dur");
			if (!dr) continue; // 无 dur（grace 等）跳过
			const pname = (n.getAttribute("pname") ?? "c").toLowerCase();
			const oct = parseInt(n.getAttribute("oct") ?? "4", 10);
			const dots = parseInt(n.getAttribute("dots") ?? "0", 10) || 0;
			let beats = durBeats[dr] ?? 1;
			for (let k = 0; k < dots; k++)
				beats += (durBeats[dr] ?? 1) / (2 * (k + 1));
			out.push({
				midi: (oct + 1) * 12 + (base[pname] ?? 0),
				time: t,
				dur: beats,
				vel: 90,
				channel: 0,
			});
			t += beats;
		}
	}
	return out;
}

/** 反复记号识别（MusicXML <barline repeat> / MEI measure left/right 属性）——为"展开反复"准备 */
function extractRepeats(xmlStr: string): RepeatInfo[] {
	const doc = new DOMParser().parseFromString(xmlStr, "application/xml");
	const out: RepeatInfo[] = [];
	const measures = doc.getElementsByTagName("measure");
	for (let i = 0; i < measures.length; i++) {
		const m = measures[i]!;
		const rep = m.querySelector("barline repeat");
		if (rep)
			out.push({
				type:
					rep.getAttribute("direction") === "backward" ? "backward" : "forward",
				measure: i + 1,
			});
		const right = m.getAttribute("right") ?? "";
		const left = m.getAttribute("left") ?? "";
		if (right.includes("rptend"))
			out.push({ type: "backward", measure: i + 1 });
		if (left.includes("rptstart"))
			out.push({ type: "forward", measure: i + 1 });
	}
	return out;
}

/** 演奏事件：唯一事件源 score/midiEvents（MIDI 精确时间/音高）；无 MIDI 时才从 XML 提取 */
let midiEventsCache: { key: string; events: PlayEvent[] } | null = null;
function cachedMidiEvents(): PlayEvent[] {
	const key = playbackMidiB64() ?? "";
	if (midiEventsCache?.key === key) return midiEventsCache.events;
	const events = parseMidiEvents(key);
	midiEventsCache = { key, events };
	return events;
}

function loadPlayEvents(): PlayEvent[] {
	const evs = cachedMidiEvents();
	if (evs.length) return evs;
	const xml = sessionStorage.getItem("lumiscore.xml");
	return xml ? extractXmlEvents(xml) : [];
}

// ── 演奏点亮（进度驱动：演奏过的音符变轨色，进度回退恢复黑色） ──
// 颜色来源只有路径色（pathColorFor），主题色板见 resolveTheme / themeRamp（9 套 atlas）。
/** 把每条路径的当前色注册+广播到 ColorBus（跟随下拉里看到的就是「路径1..N」） */
function publishPathColors(): void {
	surf.pathNames.forEach((name, i) => {
		const c = pathColorFor(i, i);
		const id = `path.${i}`;
		ColorBus.register(id, name, c);
		ColorBus.publish(id, c);
	});
}
const targetMeshes = new Map<number, THREE.Mesh[]>(); // targetIdx → 它的所有 mesh（notehead/artic 等）
let bloomLayersDirty = true;
let lastBloomLitCount = 0;
const litBloomTargets = new Map<THREE.Mesh, number>();
let litCount = 0; // 播放进度已经越过的目标数量（不等同于实际允许点亮的数量）
/** 第三页确认「有漏音仍继续」后选择不再点亮的 MusicXML noteId。
 *  每次 loadLinkTracks 都从当前存档重建，旧存档缺字段时为空集。 */
let unlitNoteIds = new Set<string>();

/** 该目标是否被用户明确排除点亮；无 id 的目标不受 unlit 影响。 */
function isUnlitTarget(i: number): boolean {
	const id = playTargets[i]?.id;
	return !!id && unlitNoteIds.has(id);
}

/** 进度已到、点亮开关打开且用户未将该音标为不点亮。 */
function isNoteLit(i: number): boolean {
	return surf.litEnabled && i < litCount && !isUnlitTarget(i);
}

function resetLitBloomLayers(): void {
	for (const mesh of litBloomTargets.keys()) mesh.layers.disable(BLOOM_LAYER);
	litBloomTargets.clear();
	bloomLayersDirty = true;
	lastBloomLitCount = 0;
}

function setTargetBloomLayer(targetIdx: number, enabled: boolean): void {
	for (const mesh of targetMeshes.get(targetIdx) ?? []) {
		if (enabled) {
			mesh.layers.enable(BLOOM_LAYER);
			litBloomTargets.set(mesh, targetIdx);
		} else {
			mesh.layers.disable(BLOOM_LAYER);
			litBloomTargets.delete(mesh);
		}
	}
}

/** 点亮符头直接进入 Bloom 层，不再使用圆形 InstancedMesh 代理。
 *  普通渲染位（layer 0）始终保留；关闭点亮/光效或回退进度时只关闭 Bloom 位。 */
function updateLitBloomLayers(): void {
	if (!bloomLayersDirty && litCount === lastBloomLitCount) return;
	for (const targetIdx of targetMeshes.keys())
		setTargetBloomLayer(targetIdx, isNoteLit(targetIdx) && litGlowFor(targetIdx) > 0);
	lastBloomLitCount = litCount;
	bloomLayersDirty = false;
}

/** 播放进度 → 点亮状态（二分定位边界，只改变化的区间）。
 *  边界定位改成从上次边界 litCount 继续扫（playTargets 按 time 升序），只在进度
 *  回退（seek）时从 0 重扫——消除播放中每帧 O(litCount) 的全量线性扫描。 */
function setLitProgress(t: number): void {
	renderDirty = true;
	// DIAG-TEMP 诊断锁定点亮数时跳过每帧重置，定位后删除
	if ((globalThis as unknown as { __diagLitLock?: boolean }).__diagLitLock) return;
	let k = litCount;
	// 进度回退：上次边界前最后一个已点亮音符的时间已跑到 t 之后 → 从 0 重扫，
	// 保证被回退越过的音符正确熄灭（前进时该条件恒为假，直接从上边界续扫）。
	const prevTime = k > 0 ? playTargets[k - 1]?.time : undefined;
	if (prevTime !== undefined && prevTime > t) k = 0;
	while (k < playTargets.length && playTargets[k]!.time <= t) k++;
	if (k === litCount) return;
	const from = Math.min(k, litCount);
	const to = Math.max(k, litCount);
	// 先同步进度边界：isNoteLit 只过滤视觉状态，不改变 k / litCount 的推进。
	litCount = k;
	for (let i = from; i < to; i++) {
		const on = isNoteLit(i);
		for (const m of targetMeshes.get(i) ?? []) {
			const mm = m.material as THREE.MeshStandardMaterial;
			if (on) {
				const color = litColorFor(i);
				const b = litBrightFor(i);
				mm.color.setHex(color);
				mm.emissive.setHex(color);
				mm.emissiveIntensity = b;
				m.layers.disable(BLOOM_LAYER);
			} else {
				// 未点亮：跟随乐谱整体材质/颜色/自发光
				mm.color.copy(inkMat.color);
				mm.emissive.copy(inkMat.emissive);
				mm.emissiveIntensity = inkMat.emissiveIntensity;
				m.layers.disable(BLOOM_LAYER);
			}
		}
	}
	updateLitBloomLayers();
}
function refreshLitBloomLayers(): void {
	renderDirty = true;
	bloomLayersDirty = true;
	updateLitBloomLayers();
}
function resetLit(): void {
	renderDirty = true;
	// DIAG-TEMP 诊断锁定点亮数时跳过，定位后删除
	if ((globalThis as unknown as { __diagLitLock?: boolean }).__diagLitLock) return;
	clearImpacts(); // 点亮重置 = 撞击（短闪列表 + 圆晕）一并清空
	for (const [, list] of targetMeshes) {
		for (const m of list) {
			const mm = m.material as THREE.MeshStandardMaterial;
			mm.color.copy(inkMat.color);
			mm.emissive.copy(inkMat.emissive);
			mm.emissiveIntensity = inkMat.emissiveIntensity;
			m.layers.disable(BLOOM_LAYER);
		}
	}
	for (const tl of elemLights) {
		tl.overlay.visible = false;
		const sh = tl.mat.userData.shader as
			| { uniforms: { uLitX: { value: number } } }
			| undefined;
		if (sh) sh.uniforms.uLitX.value = -1e9;
	}
	litCount = 0;
	updateLitBloomLayers();
}

// ── 时间轴一致性：time 必须随画面 x 单调（残余音符 / 轨迹断裂的结构性根因） ──
// tie 延音延续音、装饰音、边界符头从 Verovio timemap 拿到的是「起音时间」，与画面 x
// 位置不符 → setLitProgress 在画面到达前点亮（残余），球轨段 ta/tb 错位（轨迹在某音
// 终止、下个音才续接）。interp 兜底只修 >1s 的大错位，亚阈值倒退会 relocation 到新位置
// （如 0:04–0:05）。这里在绑定末尾做一次全局单调化保证，并提供手动重算入口兜底。

/** 按画面 x（次按 y）排序的 playTargets 下标 */
function playTargetOrderByX(): number[] {
	return playTargets
		.map((_, i) => i)
		.sort((a, b) => playTargets[a]!.x - playTargets[b]!.x || playTargets[a]!.y - playTargets[b]!.y);
}

interface TimelineDiag {
	regressions: number; // 按 x 排序后 time 倒退的相邻对数
	diverged: number; // |time − x 线性估计| > 1s 的音符数
	longEdges: number; // 球轨段时间跨度 > 2s 的边数（错位端点产生）
}

/** 检测当前时间轴一致性（给扫描面板用；ballTracks 尚未构建时 longEdges=0） */
function diagnoseTimeline(): TimelineDiag {
	const order = playTargetOrderByX();
	let regressions = 0;
	for (let i = 1; i < order.length; i++) {
		if (playTargets[order[i]!]!.time < playTargets[order[i - 1]!]!.time - 1e-9) regressions++;
	}
	let diverged = 0;
	if (order.length > 1) {
		const a = playTargets[order[0]!]!;
		const b = playTargets[order[order.length - 1]!]!;
		const span = b.x - a.x;
		if (span > 1e-6) {
			for (const idx of order) {
				const pt = playTargets[idx]!;
				const est = ((pt.x - a.x) / span) * b.time;
				if (Math.abs(pt.time - est) > 1) diverged++;
			}
		}
	}
	let longEdges = 0;
	for (const bt of ballTracks) {
		for (const s of bt.segs) {
			if (s.kind === "edge" && s.tb - s.ta > 2) longEdges++;
		}
	}
	return { regressions, diverged, longEdges };
}

/**
 * 全局时间轴修复：保证 playTarget.time 随画面 x 单调不下降，且沿 x 的推进速度有界。
 * - trusted（MIDI 对齐命中）的音符是锚点，本身已随 x 单调（alignHeadsToEvents 单调对齐）；
 * - 未命中的符头（timemap/线性兜底）若相对前一个 x 更大的音符时间倒退，则被推到
 *   「前一时间 + 最小步长」；同 x（和弦）允许相等但不许倒退。
 * - 密度下界（本函数的关键修复）：timemap 可能把一段音符的时间压成亚毫秒间隔，
 *   使小球在 0.03s 内瞬移过数个画面单位 → 相机（带居中容忍度）跟不上 → 播放头未到、
 *   音符先亮（残余）；同时球轨段近零时长 → 轨迹看似断裂。这里以全曲线性密度
 *   dur/trackLength 为基准，允许 MAX_SPEED_MULT 倍的局部节奏，超过就把未命中音符的
 *   时间向后拉到「前一时间 + dx·基准密度/倍速」，保证球速有界、相机跟得上、点亮与镜头一致。
 * 最小步长极小（亚毫秒），只用于消除球轨零时长段与点亮顺序歧义，不改变可感知节奏。
 * 返回被推进的音符数。
 */
function enforceTimelineMonotonic(trustedIds: Set<string>, durHint = 0, graceIds: ReadonlySet<string> = new Set()): number {
	const order = playTargetOrderByX();
	const trusted: number[] = [];
	for (const idx of order) {
		const pt = playTargets[idx]!;
		if (pt.id != null && trustedIds.has(pt.id)) trusted.push(pt.time);
	}
	let tEps = 1e-4;
	if (trusted.length > 1) {
		const avg = (trusted[trusted.length - 1]! - trusted[0]!) / (trusted.length - 1);
		tEps = Math.max(1e-4, avg * 0.001);
	}
	// 小球沿 x 的最大速度 = MAX_SPEED_MULT × 全曲线性速度（trackLength/dur）。
	// 等价于相邻音符的时间间隔不得小于 dx × (dur/trackLength) / MAX_SPEED_MULT。
	// 时长必须取绑定时就就绪的数据源：boot 里 bindTargetTimes（renderScore 内）先于
	// initPlayer 执行，此刻 player 还是 null，读 player.duration 恒为 0 → 密度分支
	// 整段跳过 → 修复变 no-op（"问题依旧"的根因）。优先用调用方传入的 dur（bindTargetTimes
	// 已从 playEvents 算出），其次自己从 playEvents 重算，最后才回退 player.duration。
	const evDur = playEvents.length
		? Math.max(...playEvents.map((e) => e.time + e.dur))
		: 0;
	const dur = durHint > 0 ? durHint : evDur > 0 ? evDur : player?.duration ?? 0;
	const refDensity = dur > 0 && trackLength > 0 ? dur / trackLength : 0;
	const MAX_SPEED_MULT = 2.5;
	const minDtPerX = refDensity > 0 ? refDensity / MAX_SPEED_MULT : 0;
	let repaired = 0;
	let prevX = -Infinity;
	let prevT = -Infinity;
	for (const idx of order) {
		const pt = playTargets[idx]!;
		const isTrusted = pt.id != null && trustedIds.has(pt.id);
		const isGrace = pt.id != null && graceIds.has(pt.id);
		// 倚音可以在很小的横向距离内连续出现，不能套用普通旋律的密度下限。
		const useDensityFloor = !isTrusted && !isGrace;
		let t = pt.time;
		if (pt.x > prevX + 1e-9) {
			const dx = pt.x - prevX;
			let minT = prevT + (isGrace ? Math.min(tEps, 0.002) : tEps);
			if (useDensityFloor && minDtPerX > 0) minT = Math.max(minT, prevT + dx * minDtPerX);
			if (!isTrusted && t < minT - 1e-9) {
				t = minT;
				repaired++;
			}
		} else if (!isTrusted && t < prevT - 1e-9) {
			// MIDI 已命中的时间戳永不改写；只修复兜底值的倒退。
			t = prevT;
			repaired++;
		}
		pt.time = t;
		prevX = pt.x;
		prevT = t;
	}
	return repaired;
}

/** 按当前播放位置重点亮 + 重摆球位（重建 / seek / 后台切回后清残余） */
function relightToCurrent(): void {
	const vt = visTime;
	const scoreT = visualToScoreTime(vt);
	resetLit();
	setLitProgress(scoreT);
	updateBalls(vt);
	updateElemLights(scoreT);
}

/** 手动重算时间轴兜底：仅做幂等单调化 + 重建球轨 + 按当前位置重点亮。
 *  供「工具 → 修复 → 扫描」发现时间轴不一致时一键修复。 */
function recomputeTimeline(): void {
	if (!playTargets.length) return;
	// 幂等修复：只对「已经绑定过」的时间跑单调化，绝不重新执行 bindTargetTimes。
	// 旧实现每次都重新对齐 + x 插值 + 线性兜底，会把上一轮刚修好的兜底值再次
	// 覆盖（用户反馈「修复动作本身又跑了一遍违规逻辑」），且每次结果可能不同。
	const trusted = new Set<string>();
	for (const t of playTargets) if (t.id) trusted.add(t.id);
	enforceTimelineMonotonic(trusted);
	invalidateElemTimeRanges();
	targetsByX = playTargetOrderByX();
	if (ballTracks.length) initBalls(); // 用修正后的 time 重建球轨段（ta/tb）
	clearAllTrailHist();
	relightToCurrent();
	derivedDirty = true;
	queueSpecCommit("timeline");
}

/** 自检只读推导：loadLinkTracks 会顺带重建 unlit / 跟随窗口，巡检不应改这些运行时状态。 */
function readSplitPlansForCheck(): LinkTrack[] {
	const savedMainWin = mainWin;
	const savedTailEnd = ballTailEnd;
	const savedUnlit = new Set(unlitNoteIds);
	try {
		return loadLinkTracks();
	} finally {
		mainWin = savedMainWin;
		ballTailEnd = savedTailEnd;
		unlitNoteIds = savedUnlit;
	}
}

/**
 * 分裂球自检：重新从连线图推导计划，与当前挂载状态逐项比对。
 * 返回异常条目（空数组 = 全部符合口径）。只做判定，不改场景。
 */
function diagnoseSplitBranches(
	plans: ReturnType<typeof loadLinkTracks>,
): { track: number; issues: ReturnType<typeof diagnoseSplit> }[] {
	const problems: { track: number; issues: ReturnType<typeof diagnoseSplit> }[] = [];
	plans.forEach((lt, track) => {
		const plan = lt.branches ?? null;
		if (!plan) return;
		const bt = ballTracks[track];
		if (!bt) {
			problems.push({ track, issues: [{ code: "missing-main-leg", message: "球轨未建立" }] });
			return;
		}
		const sp = bt.split;
		const s3 = sp ? bt.segs[sp.mainSeg] : undefined;
		const s4 = sp ? bt.segs[sp.mainSeg2] : undefined;
		const sb = sp ? bt.segs[sp.branchSeg] : undefined;
		const sb2 = sp && sp.branchJoinSeg >= 0 ? bt.segs[sp.branchJoinSeg] : undefined;
		const missing: ReturnType<typeof diagnoseSplit> = [];
		if (!sp || !s3) missing.push({ code: "missing-main-leg", message: "主球第一腿未挂载" });
		if (sp && !s4) missing.push({ code: "missing-join-leg", message: "主球第二腿（会合段）缺失" });
		if (sp && !sb) missing.push({ code: "missing-branch-leg", message: "副球分支段缺失" });
		if (sp && plan.branchJoinSeg >= 0 && !sb2) missing.push({ code: "missing-branch-join-leg", message: "副球中心→会合段缺失" });
		if (missing.length) {
			problems.push({ track, issues: missing });
			return;
		}
		// 上面已排除空值；这里再次取 state 是为了让 mounted 的字段来源保持集中。
		const state = bt.split!;
		const mounted = {
			splitX: state.p3.x,
			splitY: state.p3.y,
			centerX: state.centerPos.x,
			centerY: state.centerPos.y,
			joinX: state.p5.x,
			joinY: state.p5.y,
			firstMainTa: state.wFirstMain.ta,
			firstMainTb: state.wFirstMain.tb,
			firstBranchTa: state.wFirstBranch.ta,
			firstBranchTb: state.wFirstBranch.tb,
			secondMainTa: state.wSecondMain.ta,
			secondMainTb: state.wSecondMain.tb,
			secondBranchTa: state.wSecondBranch.ta,
			secondBranchTb: state.wSecondBranch.tb,
			expectedBranchJoinSeg: plan.branchJoinSeg,
			mountedBranchJoinSeg: state.branchJoinSeg,
		};
		const issues = diagnoseSplit(plan, mounted);
		if (issues.length) problems.push({ track, issues });
	});
	return problems;
}

/** 手动/自动修复分裂球：只重建球轨层，不重跑时间轴绑定，避免与旧修复互相覆盖。 */
function repairSplitBranches(): void {
	if (!allElems.length) return
	initBalls()
	clearAllTrailHist()
	updateBalls(visTime)
	relightToCurrent()
	derivedDirty = true
}

























/** target ↔ 播放 MIDI 事件关联：命中事件的时间戳原样保留，未命中才走兜底。 */
function bindTargetTimes(): void {
	// XML 可发声符头逐个绑到当前播放源 MIDI 事件秒；原始 MIDI 也使用真实事件戳。
	// 旧写法要求「符头数 == tie 合并后事件数」才绑，差一个就整体退回 Verovio
	// timemap —— 那是第二时间源，网格对不上时会整段跑偏，正是「第五页球到端点
	// 与点亮/音乐对不齐」的根因。现在改成逐个头绑，绑得上的全绑。
	const headTime = new Map<string, number>();
	const xml = sessionStorage.getItem("lumiscore.xml") ?? "";
	const midiEvs = cachedMidiEvents();
	musicDuration = midiEvs.reduce((end, e) => Math.max(end, e.time + e.dur), 0);
	const allXmlHeads = xml ? parseXmlHeads(xml) : [];
	const soundingHeads = allXmlHeads.filter((h) => isLinkableHead(h) && !h.grace);
	if (soundingHeads.length) {
		if (midiEvs.length)
			for (const [id, t] of alignHeadsToEvents(soundingHeads, midiEvs))
				headTime.set(id, t);
	}
	// MIDI 命中项是普通主音的权威时间戳；没有 MIDI，或仍有倚音缺时间时，
	// 允许 timemap 只补这些未绑定节点，已有 MIDI 时间不覆盖。
	const trustedIds = new Set(headTime.keys());
	const needsGraceTime = allXmlHeads.some((h) => h.grace && isLinkableHead(h) && !headTime.has(h.noteId));
	if ((!midiEvs.length || needsGraceTime) && playTargets.some((t) => !t.id || !headTime.has(t.id)) && vtk) {
		try {
			for (const row of vtk.renderToTimemap?.() ?? []) {
				if (!row.on || row.tstamp === undefined) continue;
				const sec = row.tstamp / 1000;
				for (const id of row.on) if (!headTime.has(id)) headTime.set(id, sec);
			}
		} catch {
			/* timemap 不可用 → 未覆盖符头走线性兜底 */
		}
	}
	// 倚音只整理自身步骤时间；普通主音的 MIDI 时间和对齐结果完全不变。
	const normalizedGrace = normalizeGraceTimes(allXmlHeads, headTime);
	headTime.clear();
	for (const [id, t] of normalizedGrace) headTime.set(id, t);
	// 画面一致性兜底：timemap 给 tie 延续/装饰音的是「起音时间」，长延音跨小节时会
	// 远早于该符头的画面 x 位置（如 x=49 却拿到 37s）。后果是球轨段 ta/tb 错位、轨迹
	// 在某音终止后从下下个音才续接，且 setLitProgress 在画面到达前就点亮（残余音符）。
	// 对未被 MIDI 命中的符头，若 timemap/线性给的时间与「按 x 在可信邻居间插值」的
	// 画面时间差超过 1s，改用插值时间——保证 time 随 x 单调，视觉与轨迹都连续。
	const graceIds = new Set(allXmlHeads.filter((h) => h.grace && h.noteId).map((h) => h.noteId));
	const anchorPts = playTargets
		.filter((t) => t.id && trustedIds.has(t.id) && !graceIds.has(t.id))
		.map((t) => ({ x: t.x, t: headTime.get(t.id!)! }))
		.sort((a, b) => a.x - b.x);
	const interpTimeAtX = (x: number): number => {
		if (!anchorPts.length) return Number.NaN;
		if (x <= anchorPts[0]!.x) return anchorPts[0]!.t;
		const last = anchorPts[anchorPts.length - 1]!;
		if (x >= last.x) return last.t;
		let lo = 0,
			hi = anchorPts.length - 1;
		while (lo + 1 < hi) {
			const mid = (lo + hi) >> 1;
			if (anchorPts[mid]!.x <= x) lo = mid;
			else hi = mid;
		}
		const a = anchorPts[lo]!,
			b = anchorPts[hi]!;
		const span = b.x - a.x;
		return span <= 1e-6 ? a.t : a.t + ((x - a.x) / span) * (b.t - a.t);
	};
	const precedingMidiTimeAtX = (x: number): number => {
		if (!anchorPts.length) return Number.NaN;
		let lo = 0,
			hi = anchorPts.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (anchorPts[mid]!.x <= x) lo = mid + 1;
			else hi = mid;
		}
		return anchorPts[Math.max(0, lo - 1)]!.t;
	};
	const dur = playEvents.length
		? Math.max(...playEvents.map((e) => e.time + e.dur))
		: 0;
	const fallbackDur = dur > 0 ? dur : trackLength / 1.5;
	for (const t of playTargets) {
		let hit = t.id ? headTime.get(t.id) : undefined;
		if (hit !== undefined && t.id && !trustedIds.has(t.id) && !graceIds.has(t.id)) {
			const et = interpTimeAtX(t.x);
			if (!Number.isNaN(et) && Math.abs(hit - et) > 1) hit = et;
		}
		if (hit === undefined && midiEvs.length) {
			const preceding = precedingMidiTimeAtX(t.x);
			const midiIdx = Math.min(midiEvs.length - 1, Math.max(0, Math.floor((t.x / Math.max(1e-6, trackLength)) * midiEvs.length)));
			hit = Number.isNaN(preceding) ? midiEvs[midiIdx]!.time : preceding;
			if (t.id) trustedIds.add(t.id);
		}
		t.time = hit !== undefined ? hit : (t.x / Math.max(1e-6, trackLength)) * fallbackDur;
	}
	// 全局兜底：无论 timemap / 线性给了什么，最终保证 time 随画面 x 单调——
	// 这是「残余音符 / 轨迹断裂」的结构性根因，亚阈值错位（如 0:04–0:05）也一并消除
	enforceTimelineMonotonic(trustedIds, dur, graceIds);
	// time 升序；同 time 按 y 升序（高音谱表在上）
	playTargets.sort((a, b) => a.time - b.time || a.y - b.y);
	// 同 time 桶内按序绑定 channel（events 原始轨序 = staff 顺序，与 y 顺序对应）
	const eps = 0.005;
	const tgByTime = new Map<number, PlayTarget[]>();
	for (const t of playTargets) {
		const key = Math.round(t.time / eps);
		const a = tgByTime.get(key) ?? [];
		a.push(t);
		tgByTime.set(key, a);
	}
	const evByTime = new Map<number, PlayEvent[]>();
	for (const e of mergeTieEvents(playEvents)) {
		const key = Math.round(e.time / eps);
		const a = evByTime.get(key) ?? [];
		a.push(e);
		evByTime.set(key, a);
	}
	for (const [key, tgList] of tgByTime) {
		const evList = evByTime.get(key);
		if (!evList) continue;
		// 桶内按音高升序（events 按 midi、targets 按 y）→ 高音对高音、低音对低音，避免跨轨错绑
		evList.sort((a, b) => (a.midi ?? 0) - (b.midi ?? 0));
		for (let k = 0; k < Math.min(tgList.length, evList.length); k++) {
			tgList[k]!.channel = evList[k]!.channel ?? 0;
		}
	}
	// 轨道标记统一：同一 staff（mark）的音符强制同一 channel（点亮颜色整轨一致，球链严格按 mark 分组）
	const markCh = new Map<number, number>();
	for (const t of playTargets) {
		const m = t.mark >= 0 ? t.mark : 0;
		if (!markCh.has(m)) markCh.set(m, t.channel);
	}
	for (const t of playTargets)
		t.channel = markCh.get(t.mark >= 0 ? t.mark : 0) ?? 0;
	// time 可能被整批重写（首次绑定 / 音画对齐 / 首尾留白 / 手动修复）：
	// 所有元素的 x→time 缓存必须失效，不能只依赖某个调用方记得调用。
	invalidateElemTimeRanges();
	playbackGridRevision++;
}
/** MusicXML tie 语义 → 延续音 noteId 挂回它延续的那颗音的 noteId（一条 tie 链统一指向链首）。
 *  分组键与 auto-links 的 tie 链合并完全一致（part|staff|voice|midi）；这里只读 XML，
 *  不动连线逻辑。 */
function tieSourceById(xml: string): Map<string, string> {
	const src = new Map<string, string>();
	const open = new Map<string, string>();
	for (const h of parseXmlHeads(xml)) {
		if (h.rest || !h.noteId) continue;
		const key = `${h.part}|${h.staff}|${h.voice}|${h.midi}`;
		if (h.tieStart && !h.tieStop) open.set(key, h.noteId);
		else if (h.tieStop) {
			const from = open.get(key);
			if (from) src.set(h.noteId, from);
			if (!h.tieStart) open.delete(key);
		}
	}
	return src;
}
/** 多个路径色叠加（screen 混合：越叠越亮，模拟两束光打在同一符头上） */
function blendPathColors(pathIdxs: number[]): number {
	if (pathIdxs.length <= 1) return pathColorFor(pathIdxs[0] ?? -1);
	let r = 0,
		g = 0,
		b = 0;
	for (const pi of pathIdxs) {
		const c = pathColorFor(pi);
		const cr = (c >> 16) & 255,
			cg = (c >> 8) & 255,
			cb = c & 255;
		// screen: 1 - (1-a)(1-b)
		r = 255 - ((255 - r) * (255 - cr)) / 255;
		g = 255 - ((255 - g) * (255 - cg)) / 255;
		b = 255 - ((255 - b) * (255 - cb)) / 255;
	}
	return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b);
}
/** 点亮色：跟随小球（默认）= 该音符所在路径的路径色；多条路径同落一音时取叠加色 */
function litColorFor(i: number): number {
	if (!surf.litFollowBall) return surf.litColor;
	const ps = targetPaths[i];
	if (ps && ps.length > 1) return blendPathColors(ps);
	return pathColorFor(targetPath[i] ?? -1, playTargets[i]!.channel ?? 0);
}
/** 重刷当前进度已点亮的音符颜色（主题/模式/自定义色改变时；未点亮的保持黑） */
function refreshLitColors(): void {
	if (surf.renderMode === "toon") toonMaterials.restore(scene);
	if (derivedScore) invalidateImpactEventCache(derivedScore);
	bloomLayersDirty = true;
	for (let i = 0; i < litCount; i++) {
		if (!isNoteLit(i)) {
			// 主题/路径色刷新不能把 unlit 等未实际点亮的音符重新点亮。
			for (const m of targetMeshes.get(i) ?? []) {
				const mm = m.material as THREE.MeshStandardMaterial;
				mm.color.copy(inkMat.color);
				mm.emissive.copy(inkMat.emissive);
				mm.emissiveIntensity = inkMat.emissiveIntensity;
			}
			continue;
		}
		const color = litColorFor(i);
		const b = litBrightFor(i);
		for (const m of targetMeshes.get(i) ?? []) {
			const mm = m.material as THREE.MeshStandardMaterial;
			mm.color.setHex(color);
			mm.emissive.setHex(color);
			mm.emissiveIntensity = b;
		}
	}
	updateLitBloomLayers();
}
/** 预设点亮主题 → 音轨颜色表（音轨面板同步刷新）。key="auto" 跟随站点主题。 */
function applyLitTheme(key: string): void {
	// 解析主题 id（auto→站点 accent，不认识→默认）+ 明暗模式（brightSky>0.5 亮色）
	const { id, mode } = resolveTheme();
	curThemeMode = mode;
	const n = Math.max(1, surf.pathNames.length || ballTracks.length || 1);
	curThemeRamp = themeRamp(id, mode, n);
	// 主题 = 默认色：pathDefaultColors 重配成这套色阶，自定义覆盖全部清掉
	surf.pathDefaultColors = surf.pathNames.map((_, i) => curThemeRamp[i % curThemeRamp.length]!);
	surf.pathColors = surf.pathNames.map(() => null);
	updateBallMaterials(); // 小球表面色 / 轨迹光晕（pathDefaultColors 变了要等价重刷）
	refreshLitColors(); // 符头
	refreshElemColors(); // 连音线/圆滑线/指法/和弦标记/歌词 overlay（漏刷会让它们停在旧主题色，与符头不一致）
	applyGuideStyles(); // 轨迹线默认「跟随路径色」，也要随主题色阶一起换
	publishPathColors();
}

// ── 小球轨迹系统（每轨一主球 + 和弦并行球） ───────────────────────
// 规则：小球不跨轨道（按 channel 分组）；同轨和弦（同刻多符头）拆成多个球并行飞向各自符头；
//       同轨同刻同音高（重复音）合并为一次点亮；球在点亮时刻前 axisLead（起始留白）起飞，
//       到达时刻 = 音符点亮时刻；弧线高度与音符间距成正比（离得越远飞得越高）
/** 一个谱线间距（内部世界单位）：构建后按谱线实测。球/圆片这类"贴在谱面上"的尺寸一律以它为基准，
 *  否则换个谱子或改映射缩放，绝对值就对不上符头了。 */
let staffSpace = 0.05;
let ballRadius = staffSpace * 0.5; // 球半径 = 球大小倍数 × 谱线间距
/** 第三页起点/终点锚点（ayStart/ayEnd）存的是 SVG 用户坐标 Y；本页符头 worldY 经过
 *  「内容居中 + 上下翻转 + ÷PX_PER_UNIT」归一化，量纲不同。此仿射映射把锚点 SVG Y 换算成
 *  世界 Y（parseScore 按内容包围盒拟合）。缺它时头/尾段会把 SVG 锚点当世界 Y，竖直跨度暴涨
 *  → 起落弧高、起终点竖线范围全部失真（不同宽高/多谱表/休止开头的谱各有异常的共同根因）。 */
let anchorYMap: { a: number; b: number } | null = null;
/** 第三页 SVG 用户单位 → 第五页内部世界单位（含当前谱面实际显示缩放）。
 *  起终点线距离、首尾锚点 Y 与符头坐标必须共用这一比例，不能固定除以 170。 */
let svgUserToWorldX = 1 / PX_PER_UNIT;
let svgUserToWorldY = 1 / PX_PER_UNIT;
/** 谱线 = 又宽又扁的 open 元素；取相邻 y 的中位差即一个谱线间距 */
function measureStaffSpace(): void {
	const ys = [
		...new Set(
			allElems
				.filter((e) => e.kind === "open" && e.h < 0.02 && e.w > 0.3)
				.map((e) => Math.round(e.worldY * 1e4) / 1e4),
		),
	].sort((a, b) => a - b);
	const gaps: number[] = [];
	for (let i = 1; i < ys.length; i++) {
		const g = ys[i]! - ys[i - 1]!;
		if (g > 1e-4 && g < 1) gaps.push(g);
	}
	if (!gaps.length) return;
	gaps.sort((a, b) => a - b);
	const med = gaps[Math.floor(gaps.length / 2)]!;
	if (med > 0) staffSpace = med;
	ballRadius = clamp(surf.ballSize * staffSpace, 1e-4, 10);
	recalcBallBaseZ();
	// 圆晕起始半径跟随谱线间距；实际平面尺寸在每帧按当前扩散半径设置。
	for (const r of ringPool) r.r0 = staffSpace * 0.5;
}
const MAX_PARALLEL = 8; // 每轨最大并行球（和弦拆球上限）

/** 抛物线插值点：peak 随两点距离增大（近音低飞、远音高飞） */
function arcPoint(
	px: number,
	py: number,
	tx: number,
	ty: number,
	u: number,
	zBase = 0.02,
): THREE.Vector3 {
	const dist = Math.hypot(tx - px, ty - py);
	const peak = Math.min(0.7, 0.08 + dist * 0.3);
	return new THREE.Vector3(
		px + (tx - px) * u,
		py + (ty - py) * u,
		zBase + peak * 4 * (u - u * u),
	);
}

// ── 分裂分支（一拆二 → 副球去中线落点 → 同时飞下一落点会合） ──
interface SplitState {
	phase: "normal" | "split1" | "split2"; // 测试台同款三态
	triggered: boolean; // 到达落点3已触发分裂（一次循环一次；seek/重播复位）
	splitBall: THREE.Mesh; // 副球（分裂时可见）
	trailB: TrailObj; // 副球拖尾
	histB: HistPt[]; // 副球拖尾采样
	centerPos: THREE.Vector3; // 中心点（副球分道目的地）
	splitFrom: THREE.Vector3; // 副球当前起跳点
	splitTo: THREE.Vector3; // 副球当前目标
	p3: THREE.Vector3; // 落点3（分裂点）
	p5: THREE.Vector3; // 落点5（会合点）
	mainSeg: number; // 分裂期主球当前 seg 索引（split1=第3edge，split2=第4edge）
	mainSeg2: number; // split2 主球 seg 索引（第4edge）
	branchSeg: number; // 被副球替代、不再独立活动的 SPLIT→CENTER 段
	branchJoinSeg: number; // 同理，CENTER→JOIN 段也由副球负责；-1 = 图中无此边
	centerNode: number; // 副球中心落点
	joinNode: number; // 副球会合落点
	centerHit: boolean;
	joinHit: boolean;
	/** 四条腿自己的时间窗（视觉秒）：主/副第一腿、主/副第二腿。 */
	wFirstMain: { ta: number; tb: number };
	wFirstBranch: { ta: number; tb: number };
	wSecondMain: { ta: number; tb: number };
	wSecondBranch: { ta: number; tb: number };
	prevT: number | null;
	/** 副球并回主球的时刻（绝对播放时间；-1 = 尚未合并）。合并后副球拖尾不截断，
	 *  而是按「点龄」把每一环逐步折到主球同一时刻的位置上（见 renderTrailPipe 的 bend）。 */
	joinT: number;
}

interface BallTrack {
	segs: BallSeg[];
	prevSeg: number[]; // 与 segs 同序的上游段下标（拖尾段间接力用，见 loadLinkTracks）
	pool: THREE.Mesh[]; // 每个 seg 一个球，常驻、仅活动时可见
	color: number; // 该轨颜色（用于不重建几何、仅换材质）
	pathIdx: number; // 路径序号（= ballTracks 下标 = 面板「路径N」）；per-path 颜色按它取
	light: THREE.PointLight; // 该轨主球点光源
	splitLight: THREE.PointLight; // 分裂副球独立点光源
	haloMat: THREE.SpriteMaterial; // 不依赖 Bloom 的球晕
	split?: SplitState; // 分裂分支（该轨 edge 段不足时不挂载）
}
let ballTracks: BallTrack[] = [];
/** playTarget 下标 → 所属路径序号（-1 = 不在任何球轨上），点亮色按它取 */
let targetPath: number[] = [];
/** playTarget 下标 → 所有经过它的路径序号（手动跨轨连线时同一音符可被多条路径串到）；
 *  点亮色取这些路径色的叠加，避免「两球同落一音却只显一色」的歧义 */
let targetPaths: number[][] = [];
// ── 时间线首尾偏移（权威数据 = 第三页 links store.offStart/offEnd） ──
// axisLead：音乐开始前的留白 = 小球下落时间（surf.flightMs，两者同源）；
// axisTail：末音后的留白 = 尾球飞出时间。第三页「播放 → 首尾留白」输入框
// 改动后 persist() 落盘，本页读入保持两页显示轴/球弧完全一致；本页改
// 「下落时间」也写回 store，回第三页时生效。
// 同源的还有起/终点线「远离乐谱距离」（store.termStartGap/termEndGap，SVG 用户
// 单位）：第三页拖竖线、本页「路径」页拖滑轨，写的都是同一个数。
let axisLead = Math.max(0, surf.flightMs / 1000);
let axisTail = axisLead;
/** 从 sessionStorage lumiscore.links 读第三页的首尾偏移（无数据/旧格式用本页默认） */
function readOffsets(): void {
	try {
		const raw = sessionStorage.getItem("lumiscore.links");
		if (!raw) return;
		const o = JSON.parse(raw) as {
			offStart?: number;
			offEnd?: number;
			termStartGap?: number;
			termEndGap?: number;
		};
		const lead = Number(o.offStart);
		const tail = Number(o.offEnd);
		if (Number.isFinite(lead) && lead >= 0) axisLead = Math.min(5, lead);
		if (Number.isFinite(tail) && tail >= 0) axisTail = Math.min(5, tail);
		surf.flightMs = Math.round(axisLead * 1000); // 面板「下落时间」回显为生效值
		const gl = Number(o.termStartGap);
		const gt = Number(o.termEndGap);
		if (Number.isFinite(gl) && gl > 0) surf.termLeadGap = Math.min(600, Math.max(12, gl));
		if (Number.isFinite(gt) && gt > 0) surf.termTailGap = Math.min(600, Math.max(12, gt));
	} catch {
		/* 无 links 数据：维持默认 */
	}
}
/** 把首尾偏移/首尾线距离写回第三页 store（只合并这几个字段，不动 paths/removed） */
function writeOffsets(lead?: number, tail?: number): void {
	try {
		const raw = sessionStorage.getItem("lumiscore.links");
		const o = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
		if (lead !== undefined) o.offStart = lead;
		if (tail !== undefined) o.offEnd = tail;
		o.termStartGap = surf.termLeadGap;
		o.termEndGap = surf.termTailGap;
		sessionStorage.setItem("lumiscore.links", JSON.stringify(o));
	} catch {
		/* 写不进就只在本地生效 */
	}
}
let ballEnded = false; // 播放自然结束 → 球跳终点线并保持；重新播放/手动停止时重置
let ballEndAudioClock = 0;
const TERM_GAP_DEF = 90; // 默认起终点线「远离乐谱距离」（SVG 用户单位，=第三页 TERM_MARGIN）
/** 起点/终点线「远离乐谱距离」（内部单位）：吃面板滑轨，与第三页竖线拖拽同一份数据。
 *  所有轨共用同一条竖线（下面的归一保证这一点）。 */
const gapLeadU = (): number => Math.max(12, surf.termLeadGap || TERM_GAP_DEF) * svgUserToWorldX;
const gapTailU = (): number => Math.max(12, surf.termTailGap || TERM_GAP_DEF) * svgUserToWorldX;
/** 开着「跟随主路径高度」时，把生效弧高（抛物线高度 × 本段水平距离）写回高度滑轨的
 *  数值：面板显示的就是当前真实高度，关掉跟随或直接拖滑轨都不会凭空跳一段。 */
function syncTermHeights(): void {
	if (staffSpace <= 0) return;
	const h = Math.max(0, surf.jumpHeight);
	if (surf.termLeadHFollow) surf.termLeadH = (h * gapLeadU()) / staffSpace;
	if (surf.termTailHFollow) surf.termTailH = (h * gapTailU()) / staffSpace;
}
const ballGroup = new THREE.Group();
world.add(ballGroup);
let flightRebuildTimer: number | undefined;
/** 防抖重建球轨：head/tail 段的起止时刻与起点/终点线位置都依赖这些值 */
function scheduleTrackRebuild(): void {
	if (!playTargets.length) return;
	window.clearTimeout(flightRebuildTimer);
	flightRebuildTimer = window.setTimeout(() => {
		if (playTargets.length) initBalls();
	}, 150);
}
/** 下落时间（surf.flightMs）→ axisLead（=第三页 offStart）并防抖重建球轨（head/tail 段起止时间依赖它） */
function onFlightChanged(): void {
	axisLead = Math.max(0, surf.flightMs / 1000);
	writeOffsets(axisLead); // 起始留白同源回写第三页（尾留白只在第三页调）
	scheduleTrackRebuild();
}
/** 起点/终点线「远离乐谱距离」改了（面板滑轨）：写回第三页 + 重建球轨与两条竖线 */
function onTermGapChanged(): void {
	writeOffsets();
	refreshTermSegs(); // 拖动期间先把 head/tail 球端点挪到新距离，避免残留小球
	scheduleTrackRebuild();
}
/** 首偏移量（=第三页 offStart）：顶栏「工具 ▾」滑轨与面板「下落时间」都走这里 */
function setAxisLead(v: number): void {
	axisLead = Math.min(5, Math.max(0, v));
	surf.flightMs = Math.round(axisLead * 1000);
	writeOffsets(axisLead);
	queueSpecCommit("axis-lead");
	scheduleTrackRebuild();
}
/** 尾偏移量（=第三页 offEnd）：所有尾球用这么久同时抵达终点线 */
function setAxisTail(v: number): void {
	axisTail = Math.min(5, Math.max(0, v));
	writeOffsets(undefined, axisTail);
	queueSpecCommit("axis-tail");
	scheduleTrackRebuild();
}

editor = new TransactionalEditor(makeProjectSpec(), {
	invalidate: () => { derivedDirty = true; },
});
editor.subscribe((_spec, tags) => {
	derivedDirty = true;
	renderDirty = true;
	if (tags.includes("layout")) epoch.bump("spec-layout", "content");
});
/** 读回第三页的值之后，把首尾偏移量刷进顶栏下拉里的滑轨/数字框 */
function syncAxisInputs(): void {
	for (const [el, v] of [
		[axisLeadSlide, axisLead],
		[axisLeadNum, axisLead],
		[axisTailSlide, axisTail],
		[axisTailNum, axisTail],
	] as const) {
		el.value = String(Math.round(v * 100) / 100);
	}
}

// ── 小球运动拖尾（播放条第 12 项控制；3D 页此项不改乐谱） ───────
// 每个球一条 Points 拖尾：沿播放时间轴等间隔采样，越旧越淡。
// 谱面是白底，不能用加色混合（彩色加到白上会变白消失），故用自定义
// ShaderMaterial：per-vertex 颜色 + alpha，圆形软边点，普通 alpha 混合。
const TRAIL_MAX_PCT = 500; // 原 200% 上限提高 2.5 倍
const TRAIL_MAX_SEC = 4.0; // 500% × 0.8s；容量仍有硬上限，避免无限增长
const TRAIL_REF_SEC = 0.8; // 100% 对应 0.8s
const TRAIL_SAMPLE_DT = 0.012; // 采样间隔（播放时间轴秒）：短抛物线也要有足够环数，否则拖尾成多边形
const TRAIL_KEY = "lumiscore.trailPct";
const TRAIL_PCT_MIN = 0;
const TRAIL_PCT_MAX = TRAIL_MAX_PCT;
// 恢复上次拖尾长度偏好（拖尾长度/强度由 3D 设置悬浮窗控制）
try {
	// 注意：Number(null) 和 Number("") 都是 0（不是 NaN），必须用 parseFloat 让空值返回 NaN
	const n = parseFloat(localStorage.getItem(TRAIL_KEY) ?? "");
	if (Number.isFinite(n))
		surf.trailPct = Math.min(TRAIL_PCT_MAX, Math.max(TRAIL_PCT_MIN, n));
} catch {
	/* noop */
}
const TRAIL_CAPACITY = Math.ceil(TRAIL_MAX_SEC / TRAIL_SAMPLE_DT) + 2;
const trailGroup = new THREE.Group();
world.add(trailGroup);
const toonOutlines = new ToonOutlineLayer();
world.add(toonOutlines.group);
const toonMaterials = new ToonMaterialOverride();

/** 拖尾采样点回收池：hist.shift()/清空时把对象还回来，热路径不再产生垃圾 */
const histPool: HistPt[] = [];
function takeHist(): HistPt {
	return histPool.pop() ?? { t: 0, p: new THREE.Vector3() };
}
function recycleHist(list: HistPt[]): void {
	for (const h of list) if (histPool.length < TRAIL_CAPACITY * 8) histPool.push(h);
	list.length = 0;
}
interface HistPt {
	t: number;
	p: THREE.Vector3;
}
// 拖尾（照搬测试台：水滴形变截面 3D 管道——头大尾尖，实体网格）
const TRAIL_RADIAL_SEGS = 24; // 横截面圆分段（14 段在球缩小后能看出一棱一棱的）
const TRAIL_COS = Float32Array.from({ length: TRAIL_RADIAL_SEGS }, (_, k) =>
	Math.cos((k / TRAIL_RADIAL_SEGS) * Math.PI * 2),
);
const TRAIL_SIN = Float32Array.from({ length: TRAIL_RADIAL_SEGS }, (_, k) =>
	Math.sin((k / TRAIL_RADIAL_SEGS) * Math.PI * 2),
);
const TRAIL_TAPER_POWER = 1.6; // 锥度：越大尾越尖
const trailResolution = new THREE.Vector2(
	window.innerWidth,
	window.innerHeight,
);
type BallMaterial = THREE.MeshStandardMaterial | THREE.MeshBasicMaterial;
interface TrailObj {
	mesh: THREE.Mesh;
	geo: THREE.BufferGeometry;
	/** 与所属小球共享同一材质引用；Toon 覆盖和材质重建也随球同步。 */
	mat: BallMaterial;
}
const kernelTrailTargets = new Map<string, { trail: TrailObj; hist: HistPt[] }>();

/** 为一个球创建水滴形拖尾管道（固定容量，drawRange 裁剪） */
function makeTrail(mat: BallMaterial): TrailObj {
	const capacity = TRAIL_CAPACITY;
	const verts = new Float32Array(capacity * TRAIL_RADIAL_SEGS * 3);
	const normals = new Float32Array(capacity * TRAIL_RADIAL_SEGS * 3);
	const geo = new THREE.BufferGeometry();
	geo.setAttribute("position", new THREE.BufferAttribute(verts, 3));
	geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
	// 索引一次构建：相邻两圈之间三角化
	const idx: number[] = [];
	for (let i = 0; i < capacity - 1; i++) {
		for (let k = 0; k < TRAIL_RADIAL_SEGS; k++) {
			const a = i * TRAIL_RADIAL_SEGS + k;
			const b = i * TRAIL_RADIAL_SEGS + ((k + 1) % TRAIL_RADIAL_SEGS);
			const c = (i + 1) * TRAIL_RADIAL_SEGS + k;
			const d = (i + 1) * TRAIL_RADIAL_SEGS + ((k + 1) % TRAIL_RADIAL_SEGS);
			idx.push(a, c, b, b, c, d);
		}
	}
	geo.setIndex(idx);
	geo.setDrawRange(0, 0);
	const mesh = new THREE.Mesh(geo, mat);
	mesh.visible = false;
	mesh.frustumCulled = false;
	mesh.renderOrder = 6;
	mesh.layers.enable(BLOOM_LAYER); // Bloom 开启时随球发光，关闭时仍有独立球晕回退
	trailGroup.add(mesh);
	return { mesh, geo, mat };
}

function disposeTrails(): void {
	while (trailGroup.children.length) {
		const mesh = trailGroup.children[0] as THREE.Mesh;
		trailGroup.remove(mesh);
		deferGeometry(mesh.geometry, "trail-geometry");
		// 材质归球所有并由 ballGroup 统一释放；拖尾只共享引用，不能重复 dispose。
	}
}

// 水滴管道渲染公共段（主球/副球共用；hist[0]=尾 oldest、hist[n-1]=头 最新采样）
const _tUp = new THREE.Vector3(0, 1, 0);
const _tTan = new THREE.Vector3();
const _tRight = new THREE.Vector3();
const _tUp2 = new THREE.Vector3();
const _tBent = new THREE.Vector3();
const _tHead = new THREE.Vector3();
// 环心暂存（预分配，逐帧只覆写有效前缀，不 new）
const _ringX = new Float32Array(TRAIL_CAPACITY);
const _ringY = new Float32Array(TRAIL_CAPACITY);
const _ringZ = new Float32Array(TRAIL_CAPACITY);
const _ringDist = new Float32Array(TRAIL_CAPACITY);
const _ringRadius = new Float32Array(TRAIL_CAPACITY);

/** 会合处折回参数（方案一）：副球并回主球后，拖尾不截断，而是按「点龄」把每一环
 *  逐步折到主球同一时刻的位置上 —— 折完的那一段与主球拖尾完全重合，就不再画。 */
interface TrailBend {
	bt: BallTrack;
	joinT: number; // 合并时刻（绝对播放时间，不用帧数）
	now: number; // 当前时刻
}
const _bend: TrailBend = { bt: null as unknown as BallTrack, joinT: 0, now: 0 };

/** 主球在任意时刻的位置：按时间选段，沿用实时球的水平匀速参数，不遍历主球历史数组 */
function mainBallPosAt(bt: BallTrack, sp: SplitState, time: number, out: THREE.Vector3): void {
	const s4 = bt.segs[sp.mainSeg2];
	const s = (s4 && time >= s4.ta ? s4 : bt.segs[sp.mainSeg])!;
	const dist = s.dist ??= Math.hypot(s.bx - s.ax, s.by - s.ay);
	const par = Math.min(1, Math.max(0, (time - s.ta) / (s.span ??= Math.max(1e-6, s.tb - s.ta))));
	const u = par;
	out.set(
		s.ax + (s.bx - s.ax) * u,
		s.ay + (s.by - s.ay) * u,
		BALL_Z + arcHeightAt(s.kind, u, dist),
	);
}

function renderTrailPipe(
	trail: TrailObj,
	hist: HistPt[],
	headR: number,
	headScale: number,
	bend?: TrailBend,
): void {
	const n = hist.length;
	if (n < 2 || headScale < 0.01) {
		trail.mesh.visible = false;
		return;
	}
	// 材质引用由所属球共享：颜色、亮度、透明度、预设与 Toon 效果均无需在此复制。

	// hist 按 t 升序 ⇒ 点龄 a=joinT-t 降序 ⇒ "已折完"总是靠头的一段后缀，二分找分界
	let rings = n;
	const el = bend ? bend.now - bend.joinT : 0;
	if (bend) {
		let lo = 0;
		let hi = n;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			const a = bend.joinT - hist[mid]!.t;
			if (a <= 1e-6 || el >= a) hi = mid;
			else lo = mid + 1;
		}
		rings = lo; // 只画 [0, rings)：折完的环与主球拖尾重合，不再重复绘制
		if (rings < 2) {
			trail.mesh.visible = false;
			return;
		}
	}

	// ──  环心 ──
	for (let j = 0; j < rings; j++) {
		const p = hist[j]!.p;
		let x = p.x;
		let y = p.y;
		let z = p.z;
		if (bend) {
			const a = bend.joinT - hist[j]!.t; // 该环在合并那一刻已经存在多久
			const w = Math.min(1, el / Math.max(a, 1e-6)); // 折回进度：0=原位 1=贴上主路径
			// lerp 两端分清：起点=副球历史点，终点=主球「同一时刻」的位置（同年龄→同半径，接缝不跳）
			mainBallPosAt(bend.bt, bend.bt.split!, hist[j]!.t + el, _tBent);
			x += (_tBent.x - x) * w;
			y += (_tBent.y - y) * w;
			z += (_tBent.z - z) * w;
		}
		_ringX[j] = x;
		_ringY[j] = y;
		_ringZ[j] = z;
	}
	_ringDist[rings - 1] = 0;
	for (let j = rings - 2; j >= 0; j--) {
		const dx = _ringX[j + 1]! - _ringX[j]!;
		const dy = _ringY[j + 1]! - _ringY[j]!;
		const dz = _ringZ[j + 1]! - _ringZ[j]!;
		_ringDist[j] = _ringDist[j + 1]! + Math.sqrt(dx * dx + dy * dy + dz * dz);
	}

	// ──  横截面：平行输运 ──
	// 每环 cross(切线, 固定参考轴) 在切线转向参考轴时会退化（叉积→0，归一化出 NaN/翻转），
	// 这就是原来一棱一棱和折痕的来源；改成把上一环的 right 投到新切平面上连续搬运。
	const posAttr = trail.geo.attributes.position as THREE.BufferAttribute;
	const normalAttr = trail.geo.attributes.normal as THREE.BufferAttribute;
	const Rh = headR * headScale;
	const pathLen = _ringDist[0] ?? 0;
	// 普通拖尾：只有轨迹伸出球外才需要绘制。切点 x0=R²/L；
	// 锥率 m=R/√(L²-R²)，在该点与球面截面的半径和导数一致。
	const tangentDist = (Rh * Rh) / Math.max(pathLen, 1e-6);
	const coneSlope = pathLen > Rh ? Rh / Math.sqrt(Math.max(1e-12, pathLen * pathLen - Rh * Rh)) : 0;
	const hasBallHead = !bend && headScale >= 0.999999;
	let contactIndex = rings - 1;
	let frameRings = rings;
	if (hasBallHead) {
		if (rings < 3 || pathLen <= Rh) {
			trail.mesh.visible = false;
			return;
		}
		let firstInside = -1;
		for (let j = 0; j < rings; j++) {
			if (_ringDist[j]! < tangentDist) { firstInside = j; break; }
		}
		contactIndex = firstInside > 0 ? firstInside - 1 : rings - 1;
		// 接触环之前至少还要有一个环，否则形成不了可见锥面。
		if (contactIndex < 1) {
			trail.mesh.visible = false;
			return;
		}
		frameRings = contactIndex + 1;

		// 用当前头部切线把接触圆精确放到球面上，而不是落在相邻两个历史采样点之间。
		const head = rings - 1;
		_tHead.set(_ringX[head]! - _ringX[head - 1]!, _ringY[head]! - _ringY[head - 1]!, _ringZ[head]! - _ringZ[head - 1]!);
		if (_tHead.lengthSq() < 1e-12) _tHead.set(_ringX[head - 1]! - _ringX[head - 2]!, _ringY[head - 1]! - _ringY[head - 2]!, _ringZ[head - 1]! - _ringZ[head - 2]!);
		if (_tHead.lengthSq() > 1e-12) _tHead.normalize();
		else _tHead.set(1, 0, 0);
		_ringX[contactIndex] = _ringX[head]! - _tHead.x * tangentDist;
		_ringY[contactIndex] = _ringY[head]! - _tHead.y * tangentDist;
		_ringZ[contactIndex] = _ringZ[head]! - _tHead.z * tangentDist;
		_ringDist[contactIndex] = tangentDist;
		// 更老环的累计路径长度保持不变；contact 的微小位置修正不重算整段参数。
	}
	for (let j = 0; j < frameRings; j++) {
		const i0 = j === 0 ? 0 : j - 1;
		const i1 = j === rings - 1 ? rings - 1 : j + 1;
		_tTan.set(
			_ringX[i1]! - _ringX[i0]!,
			_ringY[i1]! - _ringY[i0]!,
			_ringZ[i1]! - _ringZ[i0]!,
		);
		if (_tTan.lengthSq() > 1e-12) _tTan.normalize(); // 重合点（暂停/折回末端）沿用上一环切线
		if (hasBallHead && j === contactIndex) _tTan.copy(_tHead);
		if (j === 0) {
			_tRight.crossVectors(_tTan, _tUp);
			if (_tRight.lengthSq() < 1e-8) _tRight.set(1, 0, 0);
			else _tRight.normalize();
		} else {
			_tRight.addScaledVector(_tTan, -_tRight.dot(_tTan)); // 去掉切线分量 → 仍在垂直面内
			if (_tRight.lengthSq() < 1e-8) _tRight.crossVectors(_tTan, _tUp);
			_tRight.normalize();
		}
		_tUp2.crossVectors(_tRight, _tTan).normalize();
		const d = _ringDist[j]!; // 距最新球头的向后路径长度
		let r: number;
		let drds: number; // dr/ds，s 从尾指向头；用于解析法线
		if (!hasBallHead) {
			// 折回态或球已消失的衰退段没有完整球头，保留原锥度与主拖尾对接。
			const t = j / (n - 1); // 0=尾，1=头（按原始环数归一，折完掉点不改轮廓）
			r = Math.max(0.001, Rh * Math.pow(t, TRAIL_TAPER_POWER));
			const segLen = j > 0 ? Math.max(1e-6, _ringDist[j - 1]! - _ringDist[j]!) : 1;
			drds = j > 0 ? (r - _ringRadius[j - 1]!) / segLen : 0;
		} else {
			// 直锥从历史尾尖延伸到球面切点。切点处 r=R√(1-(R/L)²)，
			// 且 dr/ds=R/√(L²-R²)，与球面截面的半径和导数完全相同。
			r = Math.max(0.001, coneSlope * (pathLen - d));
			drds = coneSlope;
		}
		_ringRadius[j] = r;
		for (let k = 0; k < TRAIL_RADIAL_SEGS; k++) {
			const cx = TRAIL_COS[k]!;
			const sy = TRAIL_SIN[k]!;
			const ox = cx * r;
			const oy = sy * r;
			const vi = j * TRAIL_RADIAL_SEGS + k;
			posAttr.setXYZ(
				vi,
				_ringX[j]! + _tRight.x * ox + _tUp2.x * oy,
				_ringY[j]! + _tRight.y * ox + _tUp2.y * oy,
				_ringZ[j]! + _tRight.z * ox + _tUp2.z * oy,
			);
			// 圆锥/球面的法线 = 径向方向 - 半径沿前进方向的变化率 × 切线。
			// 只写法线而不依赖 computeVertexNormals，避免每帧遍历全部三角形。
			const nx = _tRight.x * cx + _tUp2.x * sy - _tTan.x * drds;
			const ny = _tRight.y * cx + _tUp2.y * sy - _tTan.y * drds;
			const nz = _tRight.z * cx + _tUp2.z * sy - _tTan.z * drds;
			const inv = 1 / Math.max(1e-8, Math.hypot(nx, ny, nz));
			normalAttr.setXYZ(vi, nx * inv, ny * inv, nz * inv);
		}
	}
	posAttr.needsUpdate = true;
	normalAttr.needsUpdate = true;
	const visibleRings = hasBallHead ? contactIndex + 1 : rings;
	trail.geo.setDrawRange(0, (visibleRings - 1) * TRAIL_RADIAL_SEGS * 6);
	trail.mesh.visible = true;
}

function clearAllTrailHist(): void {
	renderDirty = true;
	clearImpacts(); // seek/重定位与拖尾同源清空：撞击短闪与圆晕一并清掉
	followBallRef = null;
	cameraFollowBallId = null;
	cameraFollowVelocityX = 0;
	lastCameraFollowTime = null;
	for (const bt0 of ballTracks) {
		bt0.splitLight.visible = false;
		for (const b of bt0.pool) {
			b.userData.hit = false;
			b.userData.prevT = null;
			const hist = b.userData.hist as HistPt[] | undefined;
			const trail = b.userData.trail as TrailObj | undefined;
			if (hist) recycleHist(hist);
			if (trail) trail.mesh.visible = false;
		}
		// 测试台副球：清采样 + 复位分裂状态（跳转/重播/切歌后从零重来）
		const sp = bt0.split;
		if (sp) {
			if (sp.histB.length) recycleHist(sp.histB);
			sp.trailB.mesh.visible = false;
			sp.phase = "normal";
			sp.triggered = false;
			sp.centerHit = false;
			sp.joinHit = false;
			sp.prevT = null;
			sp.joinT = -1;
			sp.splitBall.visible = false;
			sp.splitBall.userData.active = false;
			sp.splitBall.userData.hit = false;
		}
	}
}

// ── 撞击特效（短闪 + 高斯软边圆晕）：小球落到符头点亮瞬间触发 ──
// 短闪：落点符头材质色向白 lerp（0.18s 衰减）；圆晕：池化平面 + shader 画高斯软边环带
// （照搬测试台 RING shader，火花/粒子不做）。两者都跟随该音的点亮色 litColorFor。
const IMPACT_FLASH_DUR = 0.18; // 内核撞击短闪时长（秒）

const RING_VS = /* glsl */ `
	varying vec2 vLocal;
	void main() { vLocal = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const RING_FS = /* glsl */ `
	varying vec2 vLocal;
	uniform vec3 uColor;
	uniform float uR;
	uniform float uW;
	uniform float uAlpha;
	uniform float uP;
	void main() {
		float d = length(vLocal);
		float w = max(uW, 0.002);
		// 广义高斯：带宽内峰值，两侧按 |偏移/w| 的 uP 次幂衰减（uP=2 即标准高斯）
		float band = exp(-0.5 * pow(abs((d - uR) / w), uP));
		float a = band * uAlpha;
		if (a < 0.002) discard;
		gl_FragColor = vec4(uColor * a, a);
	}`;
// 每个圆晕按「当前环半径 + 可见高斯尾部」单独设置平面尺寸。旧实现所有环
// 都使用 20 个谱线间距的大平面，早期小小的环也要填满整块屏幕的片元；
// 尺寸随环扩散增长后，既不裁边，也显著减少透明/ discard 像素。
// 本页 z 向上、谱面在 XY 平面，PlaneGeometry 默认法线 +z 正好平躺在谱面上。
const ringGeo = new THREE.PlaneGeometry(2, 2);
const RING_INITIAL_POOL = 16;
/** 圆晕 shader 的 uniform 集（类型化，避免 ShaderMaterial.uniforms 索引返回 undefined） */
interface RingUniforms {
	uColor: { value: THREE.Color };
	uR: { value: number };
	uW: { value: number };
	uAlpha: { value: number };
	uP: { value: number };
}
interface RingSlot {
	mesh: THREE.Mesh;
	mat: THREE.ShaderMaterial;
	u: RingUniforms;
	color: THREE.Color;
	targetIdx: number; // 落点音符（发光权重 litGlowFor 用）
	t: number; // 已进行时间（秒）；>= ringDur 为空闲
	r0: number; // 起始半径（内部单位）
}
const ringPool: RingSlot[] = [];
function createRingSlot(): RingSlot {
	const color = new THREE.Color(0xffffff);
	const u: RingUniforms = {
		uColor: { value: color },
		uR: { value: 0 },
		uW: { value: 0.01 },
		uAlpha: { value: 0 },
		uP: { value: 2 },
	};
	const mat = new THREE.ShaderMaterial({
		uniforms: u as unknown as Record<string, THREE.IUniform>,
		vertexShader: RING_VS,
		fragmentShader: RING_FS,
		transparent: true,
		blending: THREE.AdditiveBlending,
		depthWrite: false,
		side: THREE.DoubleSide,
	});
	mat.userData.glowColor = color; // selectiveBloom 对该材质改的是这个颜色实例
	const mesh = new THREE.Mesh(ringGeo, mat);
	mesh.frustumCulled = false;
	mesh.layers.enable(BLOOM_LAYER); // 圆晕进发光缓冲（像符头一样）
	mesh.visible = false;
	world.add(mesh); // 圆晕属于常驻特效层，不能随谱面 buildAll 清空
	const slot: RingSlot = { mesh, mat, u, color, targetIdx: -1, t: 0, r0: staffSpace * 0.5 };
	ringPool.push(slot);
	return slot;
}
for (let ri = 0; ri < RING_INITIAL_POOL; ri++) createRingSlot();

const SPARK_MAX = 360;
const sparkPos = new Float32Array(SPARK_MAX * 3);
const sparkCol = new Float32Array(SPARK_MAX * 3);
const sparkLife = new Float32Array(SPARK_MAX);
const sparkCanvas = document.createElement("canvas");
sparkCanvas.width = sparkCanvas.height = 64;
const sparkCtx = sparkCanvas.getContext("2d")!;
const sparkGrad = sparkCtx.createRadialGradient(32, 32, 0, 32, 32, 32);
sparkGrad.addColorStop(0, "rgba(255,255,255,1)");
sparkGrad.addColorStop(0.4, "rgba(255,255,255,0.6)");
sparkGrad.addColorStop(1, "rgba(255,255,255,0)");
sparkCtx.fillStyle = sparkGrad;
sparkCtx.fillRect(0, 0, 64, 64);
const sparkTex = new THREE.CanvasTexture(sparkCanvas);
const sparkGeo = new THREE.BufferGeometry();
sparkGeo.setAttribute("position", new THREE.BufferAttribute(sparkPos, 3));
sparkGeo.setAttribute("color", new THREE.BufferAttribute(sparkCol, 3));
const sparkMat = new THREE.PointsMaterial({
	size: surf.fx.sparkSize,
	map: sparkTex,
	vertexColors: true,
	blending: THREE.AdditiveBlending,
	depthWrite: false,
	transparent: true,
	sizeAttenuation: true,
});
const sparkPoints = new THREE.Points(sparkGeo, sparkMat);
sparkPoints.frustumCulled = false;
sparkPoints.visible = false;
world.add(sparkPoints);

function clearSparks(): void {
	sparkLife.fill(0);
	sparkCol.fill(0);
	sparkGeo.attributes.color!.needsUpdate = true;
	sparkPoints.visible = false;
}

const flashWhite = new THREE.Color(0xffffff);
const flashBase = new THREE.Color();

/** 清空撞击（短闪列表 + 圆晕）：seek / 重定位 / 切歌时调用 */
function clearImpacts(): void {
	clearSparks();
	for (const r of ringPool) {
		r.mesh.visible = false;
		r.u.uAlpha.value = 0;
		r.t = surf.fx.ringDur;
	}
}

interface ArcProfile {
	/** 曲线参数序列（单调递增，首 0 尾 1）：轨迹线顶点和球定位共用这一份 */
	us: Float32Array;
	/** 对应的累计弧长（与 us 同长，只有前 n 个有效） */
	slen: Float64Array;
	n: number;
	total: number;
}
interface BallSeg {
	kind: "head" | "edge" | "tail";
	/** 本段的自适应弧采样（惰性构建；jumpHeight/段长变了才重填，数组本身复用） */
	arc?: ArcProfile;
	/** 上次采样时的弧高/段水平距离：变了就重填 */
	arcH?: number;
	arcD?: number;
	/** 本段的轨迹线（与球共用 arc）：改弧高时原地重写顶点 + drawRange */
	line?: THREE.Line;
	lineBuf?: Float32Array;
	ta: number;
	tb: number; // ta/tb 均为视觉时间（MIDI 时间 + 音画偏移）
	dist?: number;
	span?: number;
	ax: number;
	ay: number; // 起点（平躺 XZ 平面）
	bx: number;
	by: number; // 终点
	/** 两端对应的 playTarget 下标（-1 = 起点线/终点线这种"不是音符"的端点）。
	 *  有了它，链上的相邻关系可以按节点身份查，不必依赖 segs 数组的顺序。 */
	aNode: number;
	bNode: number;
}
interface LinkTrack {
	color: string;
	/** 该路径在所有连线中的序号；轨迹线颜色随主题刷新时用它取当前 pathColorFor */
	pathIdx: number;
	segs: BallSeg[]; // 供球走的段：每条真实连线一条 + 无入边头段 + 无出边尾段（按 ta 排序）
	/** segs[i] 的上游段下标（同一 track 里 bNode === segs[i].aNode 的那一段；-1 = 没有）。
	 *  拖尾段间接力用它找"前一颗球"，head→edge、edge→tail 才不会断。 */
	prevSeg: number[];
	edges: [number, number][]; // 该 path 全部连线（含同刻），用于画静态轨迹线
	manualEdges: [number, number][]; // 用户手动连线（第三页手动加的线）
	/** 预计算分支（loadLinkTracks 一次性分析出度>1节点；无分叉时为 undefined） */
	branches?: SplitPlan;
}
/** 球轨加载：与第三页 link2d.ballPositionsAt 完全一致——每条连线边对应一个球，
 *  沿两端点时间匀速插值；无入边头端点从起点线飞入、无出边尾端点飞向终点线。
 *  不做 DFS/声线猜测：分叉/合并/琶音完全由连线本身决定。 */
function loadLinkTracks(): LinkTrack[] {
	// 每次读取都先清空：无 links / JSON 解析失败时不能沿用上一张谱的 unlit。
	unlitNoteIds = new Set<string>();
	// 下面多处提前 return（没 links 数据/解析失败），先把跟随窗清掉，
	// 否则上一张谱的窗口会留着把镜头冻在错误的时间段。
	mainWin = null;
	ballTailEnd = 0;
	const byId = new Map<string, number>();
	playTargets.forEach((t, i) => {
		if (t.id) byId.set(t.id, i);
	});
	let raw: string | null = null;
	try {
		raw = sessionStorage.getItem("lumiscore.links");
	} catch {
		/* noop */
	}
	if (!raw) {
		console.warn("[球轨] sessionStorage 无 lumiscore.links");
		return [];
	}
	let store: {
		paths?: {
			id?: string;
			color?: string;
			auto?: [string, string][];
			manual?: [string, string][];
			/** 第三页起点/终点竖线上的锚点 Y（用户可拖拽，球从这里起飞/抵达） */
			ayStart?: number[];
			ayEnd?: number[];
			anchorIdsStart?: string[];
			anchorIdsEnd?: string[];
			startLinks?: Record<string, string>;
			endLinks?: Record<string, string>;
			linksMigrated?: boolean;
		}[];
		removed?: [string, string][];
		/** 用户确认漏音后不再点亮的 MusicXML noteId；旧存档没有此字段 */
		unlit?: string[];
	};
	try {
		store = JSON.parse(raw);
	} catch {
		console.warn("[球轨] lumiscore.links JSON 解析失败");
		return [];
	}
	// 只接受字符串数组；缺失/类型异常均按空集合处理，避免污染点亮判定。
	if (Array.isArray(store.unlit)) {
		for (const id of store.unlit) {
			if (typeof id === "string") unlitNoteIds.add(id);
		}
	}
	// 第三页删除自动边时，auto 数组会同步移除并把原边写入 removed；
	// 因此这里必须同时尊重 auto/manual 与 removed 的无向语义，但不能只靠
	// removed 再过滤一遍——manual 中与 removed 同端点的新边（重连/拆边）
	// 是用户明确保留的最终结果，第三页 pathEdges 也不会过滤 manual。
	const removed = new Set((store.removed ?? []).flatMap((r) => [r[0] + "|" + r[1], r[1] + "|" + r[0]]));
	const isRemovedAuto = (e: [string, string]): boolean => removed.has(e[0] + "|" + e[1]);
	const departT = visualStart();
	const arriveT = visualEnd();
	// 第三页起点/终点竖线上的锚点 Y：优先按显式 startLinks/endLinks 选择，
	// 旧存档没有连接表时才退回最近锚点。没有锚点时退回音符自身 Y。
	const toWorldAnchorY = (svgY: number): number =>
		anchorYMap ? anchorYMap.a * svgY + anchorYMap.b : -svgY * svgUserToWorldY;
	const nearestY = (ys: number[] | undefined, y: number): number => {
		if (!ys || !ys.length) return y;
		// 锚点是第三页 SVG 用户 Y，先换算成本页世界 Y 再与符头 Y 比较/取值，
		// 否则头/尾段竖直跨度混入 SVG 量纲（弧高与竖线范围暴涨）。
		let best = toWorldAnchorY(ys[0]!);
		let bd = Infinity;
		for (const a of ys) {
			const aw = toWorldAnchorY(a);
			const d = Math.abs(aw - y);
			if (d < bd) {
				bd = d;
				best = aw;
			}
		}
		return best;
	};
	/** 多锚点时必须使用第三页显式 noteId→anchorId 连接；旧存档缺字段才退回最近锚点。 */
	const linkedY = (
		p: NonNullable<typeof store.paths>[number],
		which: "start" | "end",
		noteId: string | null | undefined,
		fallbackY: number,
	): number | null => {
		const ys = which === "start" ? p.ayStart : p.ayEnd;
		if (!ys?.length) return p.linksMigrated === true ? null : fallbackY;
		const ids = which === "start" ? p.anchorIdsStart : p.anchorIdsEnd;
		const links = which === "start" ? p.startLinks : p.endLinks;
		const anchorId = noteId ? links?.[noteId] : undefined;
		const index = anchorId && ids ? ids.indexOf(anchorId) : -1;
		if (index >= 0 && ys[index] !== undefined) return toWorldAnchorY(ys[index]!);
		// 新存档（含已完成迁移的旧档）里没有显式连接 = 第三页认定的漏音。
		// 不能再退回 nearestY 偷偷生成头/尾飞行段；只有尚未迁移的旧档保留旧行为。
		if (p.linksMigrated === true || links) return null;
		return nearestY(ys, fallbackY);
	};
	const out: LinkTrack[] = [];
	for (const p of store.paths ?? []) {
		const edges: [number, number][] = [];
		const pushEdge = (e: [string, string], manual: boolean): void => {
			if (!manual && isRemovedAuto(e)) return;
			const fi = byId.get(e[0]);
			const ti = byId.get(e[1]);
			if (fi === undefined || ti === undefined) return;
			edges.push([fi, ti]);
		};
		(p.auto ?? []).forEach((e) => { pushEdge(e, false); });
		(p.manual ?? []).forEach((e) => { pushEdge(e, true); });
		if (!edges.length) continue;
		const manualEdges: [number, number][] = [];
		(p.manual ?? []).forEach((e) => {
			const fi = byId.get(e[0]);
			const ti = byId.get(e[1]);
			if (fi === undefined || ti === undefined) return;
			manualEdges.push([fi, ti]);
		});
		const segs: BallSeg[] = [];
		const nodes = new Set<number>();
		const indeg = new Set<number>();
		const outdeg = new Set<number>();
		for (const [fi, ti] of edges) {
			const A = playTargets[fi]!,
				B = playTargets[ti]!;
			nodes.add(fi);
			nodes.add(ti);
			indeg.add(ti);
			outdeg.add(fi);
			segs.push({
				kind: "edge",
				ta: scoreTimeToVis(A.time),
				tb: scoreTimeToVis(B.time),
				ax: A.x,
				ay: A.y,
				bx: B.x,
				by: B.y,
				aNode: fi,
				bNode: ti,
			});
		}
		for (const ni of nodes) {
			const E = playTargets[ni]!;
			if (!indeg.has(ni)) {
				const ay = linkedY(p, "start", playTargets[ni]?.id, E.y);
				// 明确漏接：不生成从起点线飞入的段，和第三页 ballPositionsAt 一致。
				if (ay !== null) segs.push({
					kind: "head",
					ta: departT,
					tb: Math.max(departT, scoreTimeToVis(E.time)),
					ax: E.x - gapLeadU(),
					ay,
					bx: E.x,
					by: E.y,
					aNode: -1, // 起点线不是音符
					bNode: ni,
				});
			}
			if (!outdeg.has(ni)) {
				const by = linkedY(p, "end", playTargets[ni]?.id, E.y);
				if (by !== null) segs.push({
					kind: "tail",
					ta: Math.min(scoreTimeToVis(E.time), arriveT),
					tb: arriveT,
					ax: E.x,
					ay: E.y,
					bx: E.x + gapTailU(),
					by,
					aNode: ni,
					bNode: -1, // 终点线不是音符
				});
			}
		}
		// 段按时间排序：pool 与 segs 同序，"最后一条可见球"就等于"时间上最新的那一段"，
		// 光晕/小球点光源的取值不再靠数组顺序碰运气。
		segs.sort((p, q) => p.ta - q.ta || p.tb - q.tb);
		// 上游段：按节点身份查（head 段原先追加在数组尾，和它自己的第一条 edge 永不相邻，
		// 段间拖尾只能靠数组相邻去猜就必然断在这里）
		const byB = new Map<number, number>();
		segs.forEach((s, i) => {
			if (s.bNode >= 0) byB.set(s.bNode, i);
		});
		const prevSeg = segs.map((s) =>
			s.aNode >= 0 ? (byB.get(s.aNode) ?? -1) : -1,
		);
		out.push({ color: p.color ?? "#888888", pathIdx: out.length, segs, prevSeg, edges, manualEdges });
	}
	// 第三页的每一条边都是用户可见、可改的最终轨迹。此处不得再按“分叉/会合”
	// 推导一套演示用副球：否则普通分支边会被隐藏，改由另一套阶段插值接管，
	// 看起来就是第五页擅自改道。分叉/合并与第三页一样，每条边各自一个球。
	// 起点/终点归一（用户规则）：不管各轨首音前有多少休止/空拍，起点线只画
	// 一条 = MIDI 最早发音符头的位置（所有 head 段都从这条线起飞）；终点线同理
	// = 最晚发音符头位置（所有 tail 段都飞向这条线）。多轨/两手首音 x 不同时
	// 不再出现两条起点线。
	const headXs = out.flatMap((t) =>
		t.segs.filter((s) => s.kind === "head").map((s) => s.ax),
	);
	const tailXs = out.flatMap((t) =>
		t.segs.filter((s) => s.kind === "tail").map((s) => s.bx),
	);
	if (headXs.length) {
		const startX = Math.min(...headXs);
		for (const t of out)
			for (const s of t.segs) if (s.kind === "head") s.ax = startX;
	}
	if (tailXs.length) {
		const endX = Math.max(...tailXs);
		for (const t of out)
			for (const s of t.segs) if (s.kind === "tail") s.bx = endX;
	}
	let winLo = Infinity;
	let winHi = -Infinity;
	let edgeHi = -Infinity;
	let winX0 = 0;
	let hasTail = false;
	for (const t of out) {
		for (const s of t.segs) {
			if (s.kind === "edge" && s.ta < winLo) {
				winLo = s.ta;
				winX0 = s.ax;
			}
			if (s.kind === "edge") edgeHi = Math.max(edgeHi, s.tb);
			if (s.kind === "tail") hasTail = true;
			if (s.kind !== "edge" && s.kind !== "tail") continue;
			if (s.tb > winHi) winHi = s.tb;
		}
	}
	ballTailEnd = hasTail ? arriveT : 0;
	// 起点线 x = 最早 head 段起点（已归一为全曲最早发音符头位置）。
	// 镜头进入/首段前应对准这条起点线，而不是首音 x0（首音前有大段休止时
	// x0 会落在谱面中间，正是「进入时在中间」的根因）。
	const startLineX = headXs.length ? Math.min(...headXs) : winX0;
	mainWin = Number.isFinite(winLo)
		? { lo: winLo, hi: winHi, edgeHi: Number.isFinite(edgeHi) ? edgeHi : winHi, x0: winX0, startX: startLineX }
		: null;
	if (typeof console !== "undefined") {
		console.log(
			`[球轨] ${out.length} 个 track，共 ${out.reduce((n, t) => n + t.segs.length, 0)} 个运动段（每条连线一个球）`,
		);
	}
	return out;
}

// 球/轨迹线在乐谱平面上的基准高度（内部 z；经 world 旋转后贴谱面）。
// 动态 = 符头高度 9/10×rise + 球半径：轻微穿模，更容易触发碰撞特效。
let BALL_Z = 0.02;
function recalcBallBaseZ(): void {
	BALL_Z = surf.rise * 0.9 + ballRadius;
}
recalcBallBaseZ();

/** 抛物线高度（内部 z，world 旋转后 = 世界竖直向上）。
 *  edge：两端点间整弧，u=0.5 最高 H；head：从空中最高点落下 H→0；tail：抛出 0→H。
 *  弧高 H = jumpHeight × 该段水平距离（比例可调）；trajShape=line 时恒为 0。 */
function arcHeightAt(kind: BallSeg["kind"], u: number, dist: number): number {
	const H = arcHeightOf(dist, kind); // 拱高 ∝ 段水平距离（head/tail 可改吃绝对高度）
	return arcZ(kind, u, dist, H);
}
/** 弧段对 parameter u 的 z 导数（dz/du）：edge 4H(1-2u)、head -2H(1-u)、tail 2Hu */
function arcDz(kind: BallSeg["kind"], u: number, H: number): number {
	if (kind === "edge") return 4 * H * (1 - 2 * u);
	if (kind === "head") return -2 * H * (1 - u);
	return 2 * H * u;
}
/**
 * 球弧长参数化（64 段中点积分累计弧长表）：
 * 轨迹 = 水平直线插值 + 竖直抛物线 z(u)，段长 ∫√(dist² + z'(u)²) du。
 * 小球在弧上按「弧长匀速」推进（各落点时刻仍锚定 MIDI 时间不变）。
 * H≈0 / 非抛物线时弧即直线，返回 null（u=p 直接线性推进）。
 * 表按 (trajShape, jumpHeight, kind, dist) 缓存：播放中每帧大量段反复求同一张表，
 * 无缓存的 64×N 次分配会产生明显 GC 压力（偶发掉帧）。
 */
const ARC_MAX_PTS = 128; // 每段预分配上限（细分再密也不会超）
const ARC_REFINE_MAX = 14; // 递归深度硬上限
/** 弧高（世界单位）：edge = jumpHeight × 段水平距离；非抛物线时为 0（直线）。
 *  head/tail（起点/终点线那一段）默认「跟随主路径高度」= 与 edge 同一算法；
 *  关掉跟随就吃面板里的绝对高度（×谱线间距）。 */
function arcHeightOf(dist: number, kind: BallSeg["kind"] = "edge"): number {
	if (surf.trajShape !== "parabola") return 0;
	if (kind === "edge") return Math.max(0, surf.jumpHeight) * dist;
	const follow = kind === "head" ? surf.termLeadHFollow : surf.termTailHFollow;
	if (follow) return Math.max(0, surf.jumpHeight) * dist;
	return Math.max(0, kind === "head" ? surf.termLeadH : surf.termTailH) * staffSpace;
}
/** 曲线上的高度（内部 z）：与 arcHeightAt 同一条曲线，抽出来给细分用 */
function arcZ(kind: BallSeg["kind"], u: number, dist: number, H: number): number {
	if (H <= 0) return 0;
	if (kind === "edge") return 4 * H * u * (1 - u);
	if (kind === "head") return H * (1 - u) * (1 - u);
	return H * u * u;
}
/**
 * 双重自适应采样：先按固定份数粗分，再对「弦中点与曲线的偏离 > 容差」的区间递归劈半。
 * 抛物线曲率在弧顶最大 → 弧顶自动变密、平直段自动变疏，总点数比定长采样少而贴线得多。
 */
function refineArc(
	a: ArcProfile,
	kind: BallSeg["kind"],
	dist: number,
	H: number,
	tol: number,
	u0: number,
	u1: number,
	depth: number,
): void {
	const um = (u0 + u1) * 0.5;
	const dev = Math.abs((arcZ(kind, u0, dist, H) + arcZ(kind, u1, dist, H)) * 0.5 - arcZ(kind, um, dist, H));
	if (dev > tol && depth < ARC_REFINE_MAX && a.n < ARC_MAX_PTS - 1) {
		refineArc(a, kind, dist, H, tol, u0, um, depth + 1);
		refineArc(a, kind, dist, H, tol, um, u1, depth + 1);
		return;
	}
	const i = a.n++;
	a.us[i] = u1;
	const seg = Math.hypot(dist * (u1 - a.us[i - 1]!), Math.abs(arcZ(kind, u1, dist, H) - arcZ(kind, a.us[i - 1]!, dist, H)));
	a.slen[i] = a.slen[i - 1]! + seg;
}
/** 填一条弧（数组复用，只改有效部分） */
function fillArc(a: ArcProfile, kind: BallSeg["kind"], dist: number, H: number): void {
	// 容差 = 2% 个谱线间距：贴着"看不看得出折角"定，而不是拍一个绝对小数
	const tol = Math.max(1e-5, staffSpace * 0.02);
	a.n = 1;
	a.us[0] = 0;
	a.slen[0] = 0;
	const coarse = 8; // 粗分份数：先保证有基本形状，再靠偏差细分
	for (let k = 0; k < coarse; k++) {
		refineArc(a, kind, dist, H, tol, k / coarse, (k + 1) / coarse, 0);
	}
	a.us[a.n - 1] = 1;
	a.total = a.slen[a.n - 1]!;
}
function makeArc(): ArcProfile {
	return { us: new Float32Array(ARC_MAX_PTS), slen: new Float64Array(ARC_MAX_PTS), n: 0, total: 0 };
}
/** 取本段的弧采样：弧高或段长没变就直接复用 */
function segArc(s: BallSeg, dist: number): ArcProfile {
	const H = arcHeightOf(dist, s.kind);
	let a = s.arc;
	if (!a) {
		a = s.arc = makeArc();
		fillArc(a, s.kind, dist, H);
		s.arcH = H;
		s.arcD = dist;
		return a;
	}
	if (s.arcH !== H || s.arcD !== dist) {
		fillArc(a, s.kind, dist, H);
		s.arcH = H;
		s.arcD = dist;
	}
	return a;
}
/** 弧长比例 p∈[0,1] → 曲线参数 u（球沿轨迹线等速走，到达时刻仍 = 锚定的 MIDI 时间） */
function arcParamAt(a: ArcProfile, p: number): number {
	if (a.n < 2 || a.total <= 0) return p;
	const target = Math.min(1, Math.max(0, p)) * a.total;
	let lo = 0;
	let hi = a.n - 1;
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if (a.slen[mid]! < target) lo = mid;
		else hi = mid;
	}
	const l0 = a.slen[lo]!;
	const l1 = a.slen[hi]!;
	const f = l1 > l0 ? (target - l0) / (l1 - l0) : 0;
	return a.us[lo]! + (a.us[hi]! - a.us[lo]!) * f;
}
/** 分裂分支用的临时弧（距离每帧可能不同，写进一块 scratch，不缓存、不分配） */
const _arcScratch = makeArc();
function arcScratch(kind: BallSeg["kind"], dist: number, p: number): number {
	const H = arcHeightOf(dist);
	if (H <= 0) return p;
	const key = `${kind}|${dist.toFixed(4)}|${H.toFixed(5)}`;
	if (_arcScratchKey !== key) {
		_arcScratchKey = key;
		fillArc(_arcScratch, kind, dist, H);
	}
	return arcParamAt(_arcScratch, p);
}
let _arcScratchKey = "";
/** 一段运动（连线/头/尾）对应的抛物轨迹采样点（轨迹线与球共用同一曲线） */
/** 把本段弧写进 xyz 数组（内部坐标系），返回顶点数——轨迹线和球读的是同一份采样 */
function writeSegPoints(s: BallSeg, out: Float32Array): number {
	const dx = s.bx - s.ax;
	const dy = s.by - s.ay;
	const dist = Math.hypot(dx, dy);
	const a = segArc(s, dist);
	for (let i = 0; i < a.n; i++) {
		const u = a.us[i]!;
		const o = i * 3;
		out[o] = s.ax + dx * u;
		out[o + 1] = s.ay + dy * u;
		out[o + 2] = BALL_Z + arcHeightAt(s.kind, u, dist);
	}
	return a.n;
}
/** Vector3 版：只给导出/关键帧用，渲染热路径一律走 writeSegPoints */
function segPoints(s: BallSeg): THREE.Vector3[] {
	const buf = new Float32Array(ARC_MAX_PTS * 3);
	const n = writeSegPoints(s, buf);
	const out: THREE.Vector3[] = [];
	for (let i = 0; i < n; i++) {
		out.push(new THREE.Vector3(buf[i * 3]!, buf[i * 3 + 1]!, buf[i * 3 + 2]!));
	}
	return out;
}
/** 弧高/凸起变了：原地重写每段轨迹线顶点 + drawRange（不重建几何、不换材质） */
function refreshTrackArcs(): void {
	for (const bt of ballTracks)
		for (const s of bt.segs) {
			if (!s.line || !s.lineBuf) continue;
			const n = writeSegPoints(s, s.lineBuf);
			const attr = s.line.geometry.getAttribute("position") as THREE.BufferAttribute;
			attr.needsUpdate = true;
			s.line.geometry.setDrawRange(0, n);
			s.line.geometry.computeBoundingSphere();
		}
}
/** 起点/终点线距离变了：head/tail 段的线外侧端点依赖 gapLeadU/gapTailU，但整段重建
 *  （initBalls）有 150ms 防抖——拖动期间竖线已实时移动、球却停在旧端点，看起来就是
 *  「谱面残留小球」。这里就地把 head/tail 端点挪到新距离并重写弧线（不动 edge 段、
 *  不重建网格），球下一帧自动跟上；防抖到期仍会整段重建以刷新 mainWin 时间窗。 */
function refreshTermSegs(): void {
	const lead = gapLeadU();
	const tail = gapTailU();
	for (const bt of ballTracks)
		for (const s of bt.segs) {
			if (s.kind === "head") s.ax = s.bx - lead;
			else if (s.kind === "tail") s.bx = s.ax + tail;
			else continue;
			s.arcD = -1; // 段长变了，强制 segArc 重算弧采样
		}
	refreshTrackArcs();
}
type LineStyle = "solid" | "dashed" | "none";
function setLineMaterial(
	line: THREE.Line,
	style: LineStyle,
	color: number,
	opacity: number,
): void {
	const cur = line.material as THREE.LineBasicMaterial &
		THREE.LineDashedMaterial;
	const isDashed =
		(cur as { isLineDashedMaterial?: boolean }).isLineDashedMaterial === true;
	if (style === "dashed" && !isDashed) {
		deferMaterial(cur, "guide-material");
		line.material = new THREE.LineDashedMaterial({
			color,
			transparent: true,
			opacity,
			dashSize: 0.18,
			gapSize: 0.12,
		});
		line.computeLineDistances();
	} else if (style === "solid" && isDashed) {
		deferMaterial(cur, "guide-material");
		line.material = new THREE.LineBasicMaterial({
			color,
			transparent: true,
			opacity,
		});
	} else {
		cur.color.setHex(color);
		cur.opacity = opacity;
	}
	line.userData.hiddenByStyle = style === "none";
}
/** 按 surf 设置刷新三类辅助线（轨迹线 / 起点线 / 终点线）的线形/透明度/颜色 */
function applyGuideStyles(): void {
	renderDirty = true;
	for (const ch of ballGroup.children) {
		const kind = ch.userData.kind as string;
		if (kind !== "trackArc" && kind !== "startLine" && kind !== "endLine")
			continue;
		const line = ch as THREE.Line;
		const g =
			kind === "trackArc"
				? surf.trackLine
				: kind === "startLine"
					? surf.startLine
					: surf.endLine;
		const color =
			kind === "trackArc" && surf.trackLine.followTrack
				? pathColorFor((line.userData.pathIdx as number) ?? -1)
				: g.color;
		setLineMaterial(line, g.style, color, g.opacity);
	}
}

// 所有球共享一个几何体（重建时跨实例复用）；球半径由 surf.ballSize 控制
const BALL_GEO_R = 0.035; // 共享球几何的固定半径：尺寸一律靠 scale，避免几何半径和 scale 双重放大
let sharedBallGeo: THREE.SphereGeometry | null = null;
function ensureBallGeo(): THREE.SphereGeometry {
	if (!sharedBallGeo) {
		sharedBallGeo = new THREE.SphereGeometry(BALL_GEO_R, 32, 32); // 照搬测试台分段
		retainedGeometries.add(sharedBallGeo);
	}
	return sharedBallGeo;
}
let ballHaloTex: THREE.CanvasTexture | null = null;
function ensureBallHaloTex(): THREE.CanvasTexture {
	if (ballHaloTex) return ballHaloTex;
	const canvas = document.createElement("canvas");
	canvas.width = canvas.height = 128;
	const ctx = canvas.getContext("2d")!;
	const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
	gradient.addColorStop(0, "rgba(255,255,255,0.32)");
	gradient.addColorStop(0.22, "rgba(255,255,255,0.2)");
	gradient.addColorStop(0.55, "rgba(255,255,255,0.055)");
	gradient.addColorStop(1, "rgba(255,255,255,0)");
	ctx.fillStyle = gradient;
	ctx.fillRect(0, 0, 128, 128);
	ballHaloTex = new THREE.CanvasTexture(canvas);
	return ballHaloTex;
}
function makeBallHaloMaterial(color: number, pathIdx: number): THREE.SpriteMaterial {
	const glow = effNum("glowBall", pathIdx);
	const bright = effNum("brightBall", pathIdx);
	return new THREE.SpriteMaterial({
		map: ensureBallHaloTex(),
		color,
		transparent: true,
		opacity: clamp(glow * (0.7 + bright * 0.7), 0, 0.85),
		depthTest: false,
		depthWrite: false,
		blending: THREE.NormalBlending,
		toneMapped: false,
	});
}
function attachBallHalo(ball: THREE.Mesh, mat: THREE.SpriteMaterial): void {
	const halo = new THREE.Sprite(mat);
	halo.renderOrder = 7;
	halo.frustumCulled = false;
	halo.userData.kind = "ballHalo";
	ball.add(halo);
	ball.userData.halo = halo;
}
function syncBallHaloScale(ball: THREE.Mesh, pathIdx: number): void {
	const halo = ball.userData.halo as THREE.Sprite | undefined;
	if (!halo) return;
	if (surf.renderMode === "toon") {
		halo.visible = false;
		return;
	}
	const glow = effNum("glowBall", pathIdx);
	const diameter = ballRadiusOf(pathIdx) * (5 + glow * 4);
	halo.scale.setScalar(diameter / Math.max(1e-6, ball.scale.x));
	halo.visible = glow > 0 && bloom.params().strength <= 0;
}
function syncAllBallHaloScales(): void {
	for (const bt of ballTracks) {
		for (const ball of bt.pool) syncBallHaloScale(ball, bt.pathIdx);
		if (bt.split) syncBallHaloScale(bt.split.splitBall, bt.pathIdx);
	}
}
/** 球大小改变 → 重建共享球几何 + 弧线落点高度（拖尾宽度每帧按半径刷新） */
function applyBallSize(): void {
	if (sharedBallGeo) {
		const old = sharedBallGeo;
		retainedGeometries.delete(old);
		sharedBallGeo = null;
		deferGeometry(old, "shared-ball-geometry");
	}
	recalcBallBaseZ();
	initBalls();
}

function initBalls(): void {
	// 先恢复原材质：下面的旧球/拖尾释放必须拿到 PBR 原材质，而不是临时 Toon 副本。
	if (surf.renderMode === "toon") toonMaterials.restore(scene);
	kernelTrailTargets.clear();
	const geos = new Set<THREE.BufferGeometry>();
	const mats = new Set<THREE.Material>();
	for (const child of ballGroup.children) {
		const m = child as THREE.Mesh;
		ballGroup.remove(m);
		if (m.geometry) geos.add(m.geometry);
		if (m.material) {
			if (Array.isArray(m.material)) {
				m.material.forEach((x) => { mats.add(x); });
			} else {
				mats.add(m.material);
			}
		}
	}
	geos.forEach((g) => { deferGeometry(g, "ball-geometry"); });
	mats.forEach((m) => { deferMaterial(m, "ball-material"); });
	followBallRef = null; // 旧球池要没了，别留着引用
	// 旧路径的点光源摘出场景（Light 无 GPU 资源，摘掉即可被回收）
	for (const bt of ballTracks) {
		world.remove(bt.light);
		world.remove(bt.splitLight);
		deferMaterial(bt.haloMat, "ball-halo-material");
	}
	disposeTrails();
	toonOutlines.clear();
	toonMaterials.invalidate();
	ballTracks = [];
	targetPath = new Array<number>(playTargets.length).fill(-1);
	targetPaths = Array.from({ length: playTargets.length }, () => [] as number[]);
	resetLitBloomLayers();
	// 重建一开始就清掉旧的主路径时间窗：下面任一 early-return（无符头/无连线）若
	// 留着旧 mainWin，updateFollowFocus 会以为还有主路径却取不到球（followBallX=null）
	// → 镜头原地冻住（用户反馈「改设置后镜头不跟随」）。loadLinkTracks 成功时重新算回。
	mainWin = null;
	if (!playTargets.length) {
		// 空谱/无播放目标也不能留下被 clear 后的空三渲二轮廓层。
		if (surf.renderMode === "toon") toonOutlines.rebuild(stage, ballGroup, trailGroup);
		return;
	}

	const linkTracks = loadLinkTracks();
	if (!linkTracks.length) {
		updateLitBloomLayers();
		// 无连线/无球轨也要恢复乐谱静态轮廓，不能在上面的 clear 后留下空三渲二。
		if (surf.renderMode === "toon") toonOutlines.rebuild(stage, ballGroup, trailGroup);
		return;
	}

	// 一条轨迹线（trackArc）：默认跟随轨道色，关闭“跟随轨道色”后用自定义颜色
	const makeTrackLine = (
		s: BallSeg,
		trackColor: number,
		pathIdx: number,
		worldX0: number,
		worldX1: number,
	): THREE.Line => {
		const useColor = surf.trackLine.followTrack
			? trackColor
			: surf.trackLine.color;
		// 一条段的顶点缓冲一次分配到底，之后改弧高只重写有效部分（见 refreshTrackArcs）
		const buf = new Float32Array(ARC_MAX_PTS * 3);
		const n = writeSegPoints(s, buf);
		const geo = new THREE.BufferGeometry();
		geo.setAttribute("position", new THREE.BufferAttribute(buf, 3));
		geo.setDrawRange(0, n);
		const line = new THREE.Line(
			geo,
			new THREE.LineBasicMaterial({
				color: useColor,
				transparent: true,
				opacity: surf.trackLine.opacity,
			}),
		);
		s.line = line;
		s.lineBuf = buf;
		line.userData.kind = "trackArc";
		line.userData.trackColor = trackColor;
		line.userData.pathIdx = pathIdx;
		line.userData.worldX0 = worldX0; // 视野裁剪：区间重叠判据
		line.userData.worldX1 = worldX1;
		ballGroup.add(line);
		return line;
	};

	// 路径色表必须先于材质建立填好：小球材质在下面循环里就调 pathColorFor，
	// 晚一步就全部落到兜底色（这就是"所有球同一个颜色"的根因）
	surf.pathNames = linkTracks.map((_, i) => t("sp.pathN", { n: i + 1 }));
	if (!themeResolved) {
		// 首次进入：解析主题（theme=auto → 站点 accent；mode 按 brightSky）得到当前色阶
		const { id, mode } = resolveTheme();
		curThemeMode = mode;
		curThemeRamp = themeRamp(id, mode, Math.max(1, linkTracks.length));
		// 判定「第三页自定义过路径色」：任一 track.color 不在第三页默认色板里，或持久化覆盖里有非 null
		const customColor = linkTracks.some(
			(lt) => !PAGE3_PALETTE_SET.has(lt.color.toLowerCase().replace("#", "")),
		);
		const customSaved = surf.pathColors.some((c) => c != null);
		if (surf.theme !== "auto") {
			// 用户明确选过预设：整份走主题色，覆盖全清
			surf.pathDefaultColors = linkTracks.map((_, i) => curThemeRamp[i % curThemeRamp.length]!);
			surf.pathColors = linkTracks.map(() => null);
		} else if (!customColor && !customSaved) {
			// auto 且无自定义：主题默认色
			surf.pathDefaultColors = linkTracks.map((_, i) => curThemeRamp[i % curThemeRamp.length]!);
			surf.pathColors = linkTracks.map(() => null);
		} else {
			// auto 且有自定义：第三页颜色直接作为第五页路径默认色，不再弹同步确认。
			// 保留第五页已有的逐路径覆盖；没有覆盖的路径使用第三页颜色。
			surf.pathDefaultColors = linkTracks.map((lt) =>
				parseColorHex(lt.color, curThemeRamp[0] ?? hexToNum("#4aa3ff")),
			);
			surf.pathColors = linkTracks.map((_, i) => surf.pathColors[i] ?? null);
		}
		themeResolved = true;
	} else {
		// 后续重建：保留已定的颜色，只按当前路径数对齐长度（不重新判定自定义）
		surf.pathDefaultColors = linkTracks.map(
			(_, i) => surf.pathDefaultColors[i] ?? curThemeRamp[i % curThemeRamp.length]!,
		);
		surf.pathColors = linkTracks.map((_, i) => surf.pathColors[i] ?? null);
	}
	// 每个 track（一种颜色）共享一个材质，避免几百份重复资源
	const ballGeo = ensureBallGeo();
	for (let pi = 0; pi < linkTracks.length; pi++) {
	const lt = linkTracks[pi]!;
		const c = parseColorHex(lt.color, curThemeRamp[pi] ?? curThemeRamp[0] ?? 0x888888);
		// 轨迹线：逐段画抛物轨迹（连线整弧 + 起点落弧 + 终点抛弧），球严格沿它走。
		// 这是“从头到尾连接所有音符的小球轨迹”，与拖尾（运动残影）是两个东西。
		for (const s of lt.segs) {
			makeTrackLine(s, c, pi, Math.min(s.ax, s.bx), Math.max(s.ax, s.bx));
		}
		const mat = makeBallMaterial(
			effStr("ballPreset", pi) as AnyPreset,
			cfgBallColor(c, pi), // 路径自定义色优先
			effNum("brightBall", pi), // 小球亮度逐路径一份
			overridesFor("ball", pi),
		);
		// 共享几何体半径固定，尺寸一律靠 scale → 每条路径可以各大各的
		const scaleK = ballRadiusOf(pi) / BALL_GEO_R;
		// 每路径一盏点光源：只跟着「本路径」的可见球，不再用全局单灯跨轨挑最近球
		// （那是"灯在两条路径之间来回抖"的根因）。颜色取路径色，白色灯会把白谱面洗白。
		const ballColor = cfgBallColor(c, pi);
		const light = new THREE.PointLight(ballColor, 0, 0, 1);
		light.visible = false;
		world.add(light);
		const splitLight = new THREE.PointLight(ballColor, 0, 0, 1);
		splitLight.visible = false;
		world.add(splitLight);
		const haloMat = makeBallHaloMaterial(ballColor, pi);
		const bt: BallTrack = {
			segs: lt.segs,
			prevSeg: lt.prevSeg,
			pool: [],
			color: c,
			pathIdx: pi,
			light,
			splitLight,
			haloMat,
		};
		// 每个运动段一个球（每条连线一个），常驻、仅在其时间窗内可见
		for (let segIndex = 0; segIndex < lt.segs.length; segIndex++) {
			const s = lt.segs[segIndex]!;
			const ball = new THREE.Mesh(ballGeo, mat);
			// 共享几何体半径是固定基准，必须在这里就按该路径的半径缩放：
			// 以前只有拖滑轨那条分支会设 scale，于是首屏/重建后球恒为旧基准 0.035，
			// 而拖尾头读的是 ballRadius → 拖尾天生比球小一圈。
			ball.scale.setScalar(scaleK);
			attachBallHalo(ball, haloMat);
			syncBallHaloScale(ball, pi);
			ball.visible = false;
			ball.userData.kind = "ball";
			ball.userData.segKind = s.kind; // 镜头只跟主路径（edge）球，见 followBall()
			ball.layers.enable(BLOOM_LAYER); // Bloom 开启时与测试台一致，关闭时走 sprite 回退
			ball.userData.hist = [] as HistPt[];
			ball.userData.trail = makeTrail(mat);
			const kernelId = `track-${pi}:seg-${segIndex}`;
			ball.userData.kernelId = kernelId;
			kernelTrailTargets.set(kernelId, {
				trail: ball.userData.trail as TrailObj,
				hist: ball.userData.hist as HistPt[],
			});
			ball.userData.hit = false; // 到达端点已触发撞击（一次/段）
			ball.userData.prevT = null;
			ballGroup.add(ball);
			bt.pool.push(ball);
		}
			// 消费 loadLinkTracks 预计算的分支信息（分离/合并是功能，不随测试台开关）
			if (lt.branches && lt.branches.mainSeg >= 0 && lt.branches.mainSeg2 >= 0) {
				const br = lt.branches;
				const p3 = new THREE.Vector3(br.split.x, br.split.y, BALL_Z);
				const p5 = new THREE.Vector3(br.join.x, br.join.y, BALL_Z);
				const centerPos = new THREE.Vector3(br.center.x, br.center.y, BALL_Z);
				const splitBall = new THREE.Mesh(ballGeo, mat);
				splitBall.scale.setScalar(scaleK);
				attachBallHalo(splitBall, haloMat);
				syncBallHaloScale(splitBall, pi);
				splitBall.layers.enable(BLOOM_LAYER);
				splitBall.visible = false;
				splitBall.userData.kind = "splitBall";
				splitBall.userData.active = false;
				splitBall.userData.prevT = null;
				ballGroup.add(splitBall);
				const splitKernelId = `track-${pi}:split`;
				splitBall.userData.kernelId = splitKernelId;
				const splitTrail = makeTrail(mat);
				kernelTrailTargets.set(splitKernelId, { trail: splitTrail, hist: [] });
				bt.split = {
					phase: "normal",
					triggered: false,
					splitBall,
					trailB: splitTrail,
					histB: kernelTrailTargets.get(splitKernelId)!.hist,
					centerPos,
					splitFrom: new THREE.Vector3(),
					splitTo: new THREE.Vector3(),
					p3,
					p5,
					mainSeg: br.mainSeg,
					mainSeg2: br.mainSeg2,
					branchSeg: br.branchSeg,
					branchJoinSeg: br.branchJoinSeg,
					centerNode: br.center.index,
					joinNode: br.join.index,
					centerHit: false,
					joinHit: false,
					wFirstMain: br.firstMainWindow,
					wFirstBranch: br.firstBranchWindow,
					wSecondMain: br.secondMainWindow,
					wSecondBranch: br.secondBranchWindow,
					prevT: null,
					joinT: -1,
				};
			}
		ballTracks.push(bt);
	}
	surf.selectedPaths = []; // 默认全选（路径名/色表已在建材质前填好）
	// 音符 → 路径序号（点亮颜色按路径走；没被任何路径串到的音符 = -1，回落音轨色）
	// 路径色注册进 ColorBus：跟随下拉里要能看到「路径1..N」（以前首屏一个都没有）
	publishPathColors();
	targetPath = new Array<number>(playTargets.length).fill(-1);
	targetPaths = Array.from({ length: playTargets.length }, () => [] as number[]);
	linkTracks.forEach((lt, pi) => {
		for (const [a, b] of lt.edges) {
			targetPath[a] = pi;
			targetPath[b] = pi;
			if (!targetPaths[a]!.includes(pi)) targetPaths[a]!.push(pi);
			if (!targetPaths[b]!.includes(pi)) targetPaths[b]!.push(pi);
		}
	});
	// 同音连音线的延续音不发音，link2d 把它从节点里剔了 → 它永远不在任何 edges 上，
	// targetPath=-1，点亮色只能走 channel 兜底，于是"颜色挂到了别的路径"。
	// 按 XML 的 tie 语义把它挂回链首所在路径（点亮仍会多次，只是颜色跟对轨道）。
	{
		const idIdx = new Map<string, number>();
		playTargets.forEach((t, i) => {
			if (t.id) idIdx.set(t.id, i);
		});
		const xml = sessionStorage.getItem("lumiscore.xml") ?? "";
		if (xml && idIdx.size) {
			for (const [contId, headId] of tieSourceById(xml)) {
				const ci = idIdx.get(contId);
				if (ci === undefined || (targetPath[ci] ?? -1) >= 0) continue;
				const hi = idIdx.get(headId);
				if (hi !== undefined && (targetPath[hi] ?? -1) >= 0) {
					targetPath[ci] = targetPath[hi]!;
					const hp = targetPaths[hi] ?? [];
					targetPaths[ci] = [...hp];
				}
			}
		}
	}
	// targetPath / targetPaths 此刻才填好（含同音连音线延续音挂回路径），连音线 / 符尾等
	// 覆盖层点亮色必须在此之后取；放早了会拿到 Dark 主题兜底色（红蓝），与音符实际颜色不符。
	refreshElemColors();
	updateLitBloomLayers();

	// 起点线 / 终点线：loadLinkTracks 已把所有 head/tail 段归一到 MIDI 最早/最晚
	// 发音符头位置（用户规则：不管前面空多少休止，只画一条起点/终点线），这里
	// 的集合因此只会各含一个 x。
	let minY = Infinity,
		maxY = -Infinity;
	for (const tg of playTargets) {
		minY = Math.min(minY, tg.y);
		maxY = Math.max(maxY, tg.y);
	}
	// 起点/终点锚点（第三页可拖拽）可能落在符头范围之外：竖线必须覆盖到锚点，
	// 否则球会飞向一根"够不着"的线。
	for (const lt of linkTracks) {
		for (const s of lt.segs) {
			if (s.kind === "head") {
				minY = Math.min(minY, s.ay);
				maxY = Math.max(maxY, s.ay);
			} else if (s.kind === "tail") {
				minY = Math.min(minY, s.by);
				maxY = Math.max(maxY, s.by);
			}
		}
	}
	const startXs = new Set<number>();
	const endXs = new Set<number>();
	for (const lt of linkTracks) {
		for (const s of lt.segs) {
			if (s.kind === "head") startXs.add(s.ax);
			else if (s.kind === "tail") endXs.add(s.bx);
		}
	}
	if (Number.isFinite(minY)) {
		// 上下留白按谱线间距取相对值：原来固定下限 1.2（≈25 个谱线间距）在小谱子上
		// 会把竖线撑到符头簇的数倍高，不同宽高/多谱表的谱各自失真。改用 staffSpace 基准统一。
		const termPad = Math.max(staffSpace * 3, (maxY - minY) * 0.25);
		const makeTermLine = (kind: "startLine" | "endLine", x: number): void => {
			const g = kind === "startLine" ? surf.startLine : surf.endLine;
			const line = new THREE.Line(
				new THREE.BufferGeometry().setFromPoints([
					new THREE.Vector3(x, minY - termPad, BALL_Z),
					new THREE.Vector3(x, maxY + termPad, BALL_Z),
				]),
				new THREE.LineBasicMaterial({
					color: g.color,
					transparent: true,
					opacity: g.opacity,
				}),
			);
			line.userData.kind = kind;
			line.userData.worldX0 = x; // 竖线：区间=自身位置
			line.userData.worldX1 = x;
			ballGroup.add(line);
		};
		for (const x of startXs) makeTermLine("startLine", x);
		for (const x of endXs) makeTermLine("endLine", x);
	}

	applyGuideStyles();
	if (surf.renderMode === "toon") {
		toonMaterials.restore(scene);
		applyToonPresentation();
		toonOutlines.rebuild(stage, ballGroup, trailGroup);
	}
}

function captureDerivedScore(spec: ProjectSpec): DerivedScore {
	return {
		scoreId: spec.scoreId,
		duration: timelineDuration(),
		visualStart: visualStart(),
		visualEnd: visualEnd(),
		total: dispTotal(),
		trackLength,
		staffSpace,
		ballRadius,
		ballZ: BALL_Z,
		avOffset,
		bloomPeak: bloom.peakLuma(),
		targets: playTargets.map((target, i) => ({
			id: target.id ?? `target-${i}`,
			time: target.time,
			x: target.x,
			y: target.y,
			pathIdx: targetPath[i] ?? -1,
			color: litColorFor(i),
			brightness: litBrightFor(i),
		})),
		tracks: ballTracks.map((track, trackIndex) => ({
			id: `track-${trackIndex}`,
			pathIdx: track.pathIdx,
			color: track.color,
			prevSeg: [...track.prevSeg],
			segs: track.segs.map((seg, segIndex) => ({
				id: `track-${trackIndex}:seg-${segIndex}`,
				kind: seg.kind,
				ta: seg.ta,
				tb: seg.tb,
				ax: seg.ax,
				ay: seg.ay,
				bx: seg.bx,
				by: seg.by,
				aNode: seg.aNode,
				bNode: seg.bNode,
				dist: seg.dist ?? Math.hypot(seg.bx - seg.ax, seg.by - seg.ay),
			})),
			...(track.split
				? {
					split: {
						mainSeg: track.split.mainSeg,
						mainSeg2: track.split.mainSeg2,
						branchSeg: track.split.branchSeg,
						branchJoinSeg: track.split.branchJoinSeg,
						centerNode: track.split.centerNode,
						joinNode: track.split.joinNode,
						p3: [track.split.p3.x, track.split.p3.y, track.split.p3.z] as const,
						center: [track.split.centerPos.x, track.split.centerPos.y, track.split.centerPos.z] as const,
						p5: [track.split.p5.x, track.split.p5.y, track.split.p5.z] as const,
						firstMain: track.split.wFirstMain,
						firstBranch: track.split.wFirstBranch,
						secondMain: track.split.wSecondMain,
						secondBranch: track.split.wSecondBranch,
					},
				}
				: {}),
		})),
		mainWindow: mainWin ? { lo: mainWin.lo, hi: mainWin.hi } : null,
	};
}

function ensureDerivedScore(spec: ProjectSpec): DerivedScore {
	if (!derivedScore || derivedDirty || derivedScore.scoreId !== spec.scoreId) {
		derivedScore = captureDerivedScore(spec);
		derivedDirty = false;
	}
	return derivedScore;
}

let lastLitRevision = -1;
let lastLitBoundary = -1;
let lastLitEnabled = false;
const previousFlashTargets = new Set<number>();
const sceneCameraEuler = new THREE.Euler();

function applyTargetBase(
	i: number,
	on: boolean,
	derived: DerivedScore,
): void {
	// 调用方仍按 litBoundary 推进时间轴；unlit 只覆盖这里的视觉开关。
	on = on && !isUnlitTarget(i);
	const target = derived.targets[i];
	for (const mesh of targetMeshes.get(i) ?? []) {
		const mat = mesh.material as THREE.MeshStandardMaterial;
		if (on && target) {
			mat.color.setHex(target.color);
			mat.emissive.setHex(target.color);
			mat.emissiveIntensity = target.brightness;
		} else {
			mat.color.copy(inkMat.color);
			mat.emissive.copy(inkMat.emissive);
			mat.emissiveIntensity = inkMat.emissiveIntensity;
		}
		// Bloom 层位由 updateLitBloomLayers() 统一管理；这里只恢复材质颜色。
	}
}

function applySceneState(
	state: SceneState,
	spec: ProjectSpec,
	derived: DerivedScore,
	cameraMotion?: { dt: number; snap: boolean; force?: boolean },
): void {
	// 点亮/撞击/透明度等状态写回原 PBR 材质；Toon 只在实际渲染前临时替换。
	if (surf.renderMode === "toon") toonMaterials.restore(scene);
	toonOutlines.group.visible = surf.renderMode === "toon";
	for (const ball of state.balls) {
		const trackIndex = Number(ball.trackId.slice("track-".length));
		const track = ballTracks[trackIndex];
		if (!track) continue;
		const mesh = ball.split ? track.split?.splitBall : track.pool[ball.segIndex];
		if (!mesh) continue;
		mesh.position.set(ball.position[0], ball.position[1], ball.position[2]);
		mesh.visible = ball.visible;
		mesh.userData.active = ball.active;
		mesh.userData.prevT = state.visualTime;
		mesh.scale.setScalar(ball.radius / BALL_GEO_R);
		if (ball.split) mesh.userData.segKind = "edge";
	}
	syncAllBallHaloScales();
	toonOutlines.updateDynamic();
	for (let trackIndex = 0; trackIndex < ballTracks.length; trackIndex++) {
		const track = ballTracks[trackIndex]!;
		let last: THREE.Mesh | null = null;
		for (const ball of track.pool) if (ball.userData.active) last = ball;
		const gain = effNum("ballLightIntensity", track.pathIdx);
		track.light.visible = !!last && gain > 0;
		if (last) {
			track.light.intensity = gain * 40;
			track.light.position.copy(last.position);
		}
		const split = track.split?.splitBall;
		track.splitLight.visible = !!split?.visible && !!split.userData.active && gain > 0;
		if (split && track.splitLight.visible) {
			track.splitLight.intensity = gain * 40;
			track.splitLight.position.copy(split.position);
		}
	}

	for (const trailState of state.trails) {
		const target = kernelTrailTargets.get(trailState.ballId);
		if (!target) continue;
		if (trailState.count < 2 || trailState.headScale < 0.01) {
			target.trail.mesh.visible = false;
			continue;
		}
		recycleHist(target.hist);
		for (let i = 0; i < trailState.count; i++) {
			const point = takeHist();
			point.t = trailState.times[i]!;
			point.p.set(
				trailState.positions[i * 3]!,
				trailState.positions[i * 3 + 1]!,
				trailState.positions[i * 3 + 2]!,
			);
			target.hist.push(point);
		}
		renderTrailPipe(target.trail, target.hist, trailState.radius, trailState.headScale);
	}

	camMode = state.camera.mode;
	// 内核 camera.focusX 是「当前最近球」的原始目标；实际预览焦点由
	// 容忍度/平滑度推进，绝不能在这里每帧覆盖回原始值。
	const rawFollowX = state.camera.focusX;
	let followX = rawFollowX;
	if (cameraMotion && !cameraMotion.force && camFollowing) {
		if (cameraMotion.snap) {
			cameraFollowBallId = null;
			cameraFollowVelocityX = 0;
			lastCameraFollowTime = null;
		}
		const previousBallId = cameraFollowBallId;
		const activeBall = cameraFollowBallId
			? state.balls.find((ball) => ball.id === cameraFollowBallId && ball.visible && ball.active && !ball.split)
			: null;
		if (activeBall) followX = activeBall.position[0];
		else {
			// 内核已按轨道/时间选出最近活动球；从同帧状态里取回它的稳定 id。
			const candidates = state.balls.filter((ball) => ball.visible && ball.active && !ball.split
				&& ball.segIndex !== ballTracks[Number(ball.trackId.slice(6))]?.split?.branchSeg
				&& ball.segIndex !== ballTracks[Number(ball.trackId.slice(6))]?.split?.branchJoinSeg);
			let nearest: BallState | null = null;
			let best = Infinity;
			for (const ball of candidates) {
				const d = Math.abs(ball.position[0] - rawFollowX);
				if (d < best) { best = d; nearest = ball; }
			}
			cameraFollowBallId = nearest?.id ?? null;
			if (nearest) followX = nearest.position[0];
		}
		const nowT = state.visualTime;
		if (previousBallId !== cameraFollowBallId || lastCameraFollowTime === null) {
			cameraFollowVelocityX = 0;
		} else {
			const dT = nowT - lastCameraFollowTime;
			if (dT > 1e-4 && dT < 0.25) {
				const instant = (followX - lastCameraFollowX) / dT;
				cameraFollowVelocityX = cameraFollowVelocityX * 0.55 + instant * 0.45;
			} else if (dT <= 0 || dT >= 0.25) cameraFollowVelocityX = 0;
		}
		lastCameraFollowTime = nowT;
		lastCameraFollowX = followX;
	} else {
		cameraFollowVelocityX = 0;
		lastCameraFollowTime = null;
	}
	lastCameraTargetX = followX;
	if (camMode === "timeline" && cameraMotion) {
		if (camFollowing || cameraMotion.force) {
			const visualT = state.visualTime;
			const phase: CameraFollowPhase = mainWin && visualT < mainWin.lo
				? "lead"
				: ballTailEnd > 0 && visualT > (mainWin?.edgeHi ?? visualT) + 1e-6
					? "tail"
					: "main";
			camAnchorX = smoothCameraFollowX({
				currentX: camAnchorX,
				targetX: followX,
				dt: cameraMotion.dt,
				tolerance: camCenterTol,
				smooth: camFollowSmooth,
				viewHalfWidth: camViewHalfWidthInternal(),
				targetVelocityX: cameraFollowVelocityX,
				phase,
				snap: cameraMotion.snap,
				minX: 0,
				maxX: trackLength,
			});
			focusX = camAnchorX;
		}
		// camFollowing=false 是暂停后用户手动接管：保留当前焦点，不能用
		// 内核原始球目标把用户刚摆好的镜头拽回去。
	} else {
		focusX = rawFollowX;
		camAnchorX = focusX;
	}
	focusY = state.camera.focusY;
	radius = state.camera.radius;
	rotX = state.camera.rot[0];
	rotY = state.camera.rot[1];
	rotZ = state.camera.rot[2];
	camCenterOffset = clamp(finite(spec.camera.off, camCenterOffset), -3, 3);
	camCenterOffsetY = clamp(finite(spec.camera.offY, camCenterOffsetY), -3, 3);
	if (spec.camera.tolView === true) {
		camCenterTol = clamp(finite(spec.camera.tol, camCenterTol), 0, 0.5);
		syncCamTol(camCenterTol);
	}
	if (spec.camera.smooth !== undefined) {
		camFollowSmooth = clamp(finite(spec.camera.smooth, camFollowSmooth), 0, 1);
		syncCamSmooth(camFollowSmooth);
	}
	syncCamOff(camCenterOffset);
	syncCamOffY(camCenterOffsetY);
	if (camMode === "free") {
		const pose = state.camera.freePose;
		camera.position.set(pose[0] ?? 0, pose[1] ?? 300, pose[2] ?? 300);
		sceneCameraEuler.set(
			-deg2rad(pose[4] ?? 0),
			deg2rad(pose[3] ?? 0),
			deg2rad(pose[5] ?? 0),
			"YXZ",
		);
		camera.quaternion.setFromEuler(sceneCameraEuler);
	} else {
		freeTouched = false;
		applyCam(false);
	}
	water?.setCenterX(focusX);
	water?.setPhase(state.water.phase);
	bgGround.position.x = focusX;
	if (surf.rt) keyLight.target.position.x = focusX * SCORE_SCALE;
	applyViewCrop();

	const litBoundary = state.lights.litBoundary;
	const boundaryChanged = litBoundary !== lastLitBoundary;
	const fullLit = lastLitRevision !== spec.revision || lastLitEnabled !== spec.surf.litEnabled;
	const from = fullLit ? 0 : Math.min(lastLitBoundary, litBoundary);
	const to = fullLit ? playTargets.length : Math.max(lastLitBoundary, litBoundary);
	for (let i = from; i < to; i++)
		applyTargetBase(i, spec.surf.litEnabled && i < litBoundary, derived);
	// litCount 仍只记录时间轴边界；unlit 过滤发生在 applyTargetBase / bloom 中。
	litCount = litBoundary;
	lastLitRevision = spec.revision;
	lastLitBoundary = litBoundary;
	lastLitEnabled = spec.surf.litEnabled;
	if (fullLit || boundaryChanged) bloomLayersDirty = true;
	updateLitBloomLayers();
	updateElemLights(state.scoreTime);

	const ringEffectsAllowed = surf.renderMode !== "toon"
		&& spec.surf.fx.ringEnabled && spec.surf.fx.ring > 0;
	const activeRings = ringEffectsAllowed ? state.impacts.rings : [];
	const dur = Math.max(1e-4, spec.surf.fx.ringDur);
	for (let i = 0; i < activeRings.length; i++) {
		const ring = activeRings[i]!;
		const slot = ringPool[i] ?? createRingSlot();
		const k = clamp(ring.age / dur, 0, 1);
		const ease = 1 - (1 - k) * (1 - k);
		const alpha = spec.surf.fx.ring * Math.pow(1 - k, 1.5);
		if (alpha <= RING_DISCARD_ALPHA) {
			slot.mesh.visible = false;
			slot.u.uAlpha.value = 0;
			continue;
		}
		// 几何与片元 shader 共用同一套参数（含最小归一化带宽与软边钳位），
		// 极端参数下平面仍完整包住可见高斯尾部，不再被边缘裁切。
		const m = ringMetrics({
			r0: slot.r0,
			spread: spec.surf.fx.ringSpread,
			width: spec.surf.fx.ringWidth,
			wave: spec.surf.fx.ringWave,
			ease,
			soft: spec.surf.fx.ringSoft,
			alpha,
			staffSpace,
		});
		slot.mesh.visible = true;
		slot.mesh.position.set(ring.position[0], ring.position[1], ring.position[2] || 0.002);
		slot.mesh.scale.setScalar(m.half);
		slot.targetIdx = ring.targetIdx;
		slot.t = ring.age;
		slot.color.setHex(ring.color);
		slot.u.uR.value = m.uR;
		slot.u.uW.value = m.uW;
		slot.u.uP.value = m.soft;
		slot.u.uAlpha.value = alpha;
	}
	// 只隐藏本帧序号之后的槽；活跃事件不会被另一个事件的定时关闭波及。
	for (let i = activeRings.length; i < ringPool.length; i++) {
		const slot = ringPool[i]!;
		if (!slot.mesh.visible && slot.u.uAlpha.value === 0) continue;
		slot.mesh.visible = false;
		slot.u.uAlpha.value = 0;
		slot.targetIdx = -1;
	}

	const sparksAllowed = surf.renderMode !== "toon" && spec.surf.fx.sparkEnabled;
	if (sparksAllowed) {
		sparkLife.fill(0);
		sparkCol.fill(0);
		for (const spark of state.impacts.sparks) {
			const i3 = spark.slot * 3;
			sparkPos[i3] = spark.position[0];
			sparkPos[i3 + 1] = spark.position[1];
			sparkPos[i3 + 2] = spark.position[2];
			sparkCol[i3] = spark.color[0];
			sparkCol[i3 + 1] = spark.color[1];
			sparkCol[i3 + 2] = spark.color[2];
			sparkLife[spark.slot] = spark.life;
		}
	}
	sparkPoints.visible = sparksAllowed && state.impacts.sparks.length > 0;
	sparkMat.size = spec.surf.fx.sparkSize;
	if (sparksAllowed) {
		sparkGeo.attributes.position!.needsUpdate = true;
		sparkGeo.attributes.color!.needsUpdate = true;
	}

	const currentFlashTargets = new Set<number>();
	for (const flash of state.impacts.flashes) {
		currentFlashTargets.add(flash.targetIdx);
		if (flash.age >= IMPACT_FLASH_DUR || !spec.surf.fx.flashEnabled || spec.surf.fx.flash <= 0) continue;
		if (isUnlitTarget(flash.targetIdx)) {
			// 即使内核仍按时间轴产生撞击事件，也不给 unlit 符头叠加点亮短闪。
			applyTargetBase(flash.targetIdx, false, derived);
			continue;
		}
		const weight = spec.surf.fx.flash * (1 - flash.age / IMPACT_FLASH_DUR);
		for (const mesh of targetMeshes.get(flash.targetIdx) ?? []) {
			const mat = mesh.material as THREE.MeshStandardMaterial;
			flashBase.setHex(flash.color);
			mat.color.copy(flashBase).lerp(flashWhite, weight);
			mat.emissive.setHex(flash.color).lerp(flashWhite, weight);
			mat.emissiveIntensity = flash.brightness;
		}
	}
	for (const targetIndex of previousFlashTargets)
		if (!currentFlashTargets.has(targetIndex))
			applyTargetBase(targetIndex, spec.surf.litEnabled && targetIndex < litBoundary, derived);
	previousFlashTargets.clear();
	for (const targetIndex of currentFlashTargets) previousFlashTargets.add(targetIndex);

	bloom.glow.sky = spec.surf.glowSky;
	bloom.selective = spec.surf.selectiveBloom;
	bloom.setParams({
		strength: spec.surf.bloomStrength,
		radius: spec.surf.bloomRadius,
		threshold: state.fx.bloomThreshold,
	});
	if (state.fx.shadowDirty) renderer.shadowMap.needsUpdate = true;
	toonOutlines.updateVisibility();
	bar?.setProgress(
		Math.max(0, Math.min(derived.total, state.visualTime - derived.visualStart)),
		derived.total,
	);
}

function renderOnce(
	state: SceneState,
	spec: ProjectSpec,
	derived: DerivedScore,
	present = true,
	cameraMotion?: { dt: number; snap: boolean; force?: boolean },
): void {
	applySceneState(state, spec, derived, cameraMotion);
	if (present) {
		if (surf.renderMode === "toon") {
			try {
				toonMaterials.begin(scene, surf.toonLevels ?? 3);
				camera.layers.set(0);
				renderer.render(scene, camera);
			} finally {
				toonMaterials.restore(scene);
			}
		} else bloom.renderFrame();
	}
}

/** t 与所有段的 ta/tb 都使用视觉秒；每条连线一个球，水平方向按时间匀速。 */
function updateBalls(t: number): void {
	for (const bt of ballTracks) {
		for (let i = 0; i < bt.segs.length; i++) {
			const s = bt.segs[i]!;
			const b = bt.pool[i];
			if (!b) continue;
			if (bt.split && (i === bt.split.branchSeg || i === bt.split.branchJoinSeg)) {
				b.visible = false;
				b.userData.active = false;
				b.userData.prevT = null;
				continue;
			}
			const active = t >= s.ta - 1e-6 && t <= s.tb + 1e-6;
			// 撞击/点亮统一由确定性内核的 impacts 状态驱动；手动摆放球只更新位置，
			// 不再在刷新/重建时额外触发一次圆晕、火花或闪白。
			b.userData.active = active;
			if (!active) {
				// 保留上一帧时间，低帧率从 ta 前直接跨到 tb 后仍能判定落地。
				b.userData.prevT = t;
				// 入场球在「画面秒还没走到入场点」时不能凭空消失：整体音画对齐往回挪
				// 之后，起播若干秒内 t < ta 而播放头仍在音乐开始之前，这段静默期就该
				// 看见球停在起点线上（否则到 ta 那一帧球会从空气里冒出来）。
				// 只看播放头是否还没进音乐，中途 seek 进来不会在起点线上留一颗残球。
				if (s.kind === "head" && (player?.currentTime ?? 0) <= 0) {
					const dist = s.dist ??= Math.hypot(s.bx - s.ax, s.by - s.ay);
					b.visible = true;
					b.position.set(s.ax, s.ay, BALL_Z + arcHeightAt(s.kind, 0, dist));
					continue;
				}
				b.visible = false;
				continue;
			}
			const dist = s.dist ??= Math.hypot(s.bx - s.ax, s.by - s.ay);
			const span = s.span ??= Math.max(1e-6, s.tb - s.ta);
			// 水平匀速：曲线参数 u 直接 = 时间比例 par（球 x 随时间线性推进）。
			// 原来用 arcParamAt 做「弧长匀速」：抛物线两端陡峭处水平慢、弧顶水平快，
			// 球视觉上提前贴近终点符头，而点亮按 MIDI 时间累计 → 「发光和小球位置不符」。
			// 改水平匀速后球 x ∝ 时间，与按时间累计的点亮前沿对齐；竖直仍是抛物线
			// （arcHeightAt，弧顶自然减速＝抛体感），到达终点时刻仍 = 锚定的 MIDI 时间。
			const par = Math.min(1, Math.max(0, (t - s.ta) / span));
			const u = par;
			b.visible = true;
			b.position.set(
				s.ax + (s.bx - s.ax) * u,
				s.ay + (s.by - s.ay) * u,
				BALL_Z + arcHeightAt(s.kind, u, dist),
			);
			b.userData.prevT = t;
		}
	}
	// ── 分裂分支：主球与副球各走一条链，中心落点也触发撞击 ──
	for (const bt of ballTracks) {
		const sp = bt.split;
		if (!sp) continue;
		const s3 = bt.segs[sp.mainSeg];
		const s4 = bt.segs[sp.mainSeg2];
		if (!s3 || !s4) continue;
		if (sp.phase === "normal" && t >= Math.min(sp.wFirstMain.ta, sp.wFirstBranch.ta) - 1e-6 && !sp.triggered) {
			sp.triggered = true;
			if (t >= Math.max(sp.wSecondMain.tb, sp.wSecondBranch.tb)) {
				sp.splitBall.visible = false;
				sp.splitBall.userData.active = false;
				continue;
			}
			sp.phase = "split1";
			sp.centerHit = false;
			sp.joinHit = false;
			sp.prevT = null;
			sp.splitBall.userData.hit = false;
			sp.splitBall.position.copy(sp.p3);
			sp.splitBall.position.z = BALL_Z;
			sp.splitBall.visible = true;
			sp.splitBall.userData.active = true;
			recycleHist(sp.histB);
			sp.joinT = -1;
			sp.trailB.mesh.visible = false;
		}
		if (sp.phase === "split1") {
			// 副球第一腿使用 SPLIT→CENTER 的真实时间；主球由普通球池
			// 按自己的段独立推进，琶音/多声部不互相等待。
			const w = sp.wFirstBranch;
			const par = Math.min(1, Math.max(0, (t - w.ta) / Math.max(1e-6, w.tb - w.ta)));
			const dC = sp.centerPos.distanceTo(sp.p3);
			sp.splitBall.position.set(
				sp.p3.x + (sp.centerPos.x - sp.p3.x) * par,
				sp.p3.y + (sp.centerPos.y - sp.p3.y) * par,
				BALL_Z + arcHeightAt("edge", par, dC),
			);
			sp.splitBall.visible = true;
			sp.splitBall.userData.active = true;
			sp.prevT = t;
			if (par >= 1 - 1e-6 && !sp.centerHit) {
				sp.centerHit = true;
				sp.splitBall.userData.hit = true;
				sp.phase = "split2";
				sp.splitFrom.copy(sp.centerPos);
				sp.splitTo.copy(sp.p5);
				// 中心落点撞击同样由内核 impacts 输出，这里不重复触发。
			}
		} else if (sp.phase === "split2") {
			const w = sp.wSecondBranch;
			const par = Math.min(1, Math.max(0, (t - w.ta) / Math.max(1e-6, w.tb - w.ta)));
			const dC = sp.splitTo.distanceTo(sp.splitFrom);
			sp.splitBall.position.set(
				sp.splitFrom.x + (sp.splitTo.x - sp.splitFrom.x) * par,
				sp.splitFrom.y + (sp.splitTo.y - sp.splitFrom.y) * par,
				BALL_Z + arcHeightAt("edge", par, dC),
			);
			sp.splitBall.visible = true;
			sp.splitBall.userData.active = true;
			sp.prevT = t;
			if (par >= 1 - 1e-6 && !sp.joinHit) {
				sp.joinHit = true;
				// 会合撞由主球 s4 落地触发，副球只负责合并，避免同点重复圆晕。
				sp.joinT = t;
				sp.splitBall.visible = false;
				sp.splitBall.userData.active = false;
				sp.phase = "normal";
			}
		}
	}
	// 球只按时间窗显隐，交给相机视锥剔除；手动视野裁剪不再连带关闭光晕和拖尾。
	const r = Math.max(0.5, surf.viewRadius);
	const lo = focusX - r;
	const hi = focusX + r;
	for (const ch of ballGroup.children) {
		const kind = ch.userData.kind as string;
		if (kind !== "trackArc" && kind !== "startLine" && kind !== "endLine")
			continue;
		if (ch.userData.hiddenByStyle) {
			ch.visible = false;
			continue;
		}
		const x0 =
			(ch.userData.worldX0 as number | undefined) ??
			(ch.userData.worldX as number | undefined) ??
			ch.position.x;
		const x1 = (ch.userData.worldX1 as number | undefined) ?? x0;
		ch.visible = x1 >= lo && x0 <= hi;
	}
	// 主球与分裂副球各用一盏固定灯，避免光源在两者之间跳选。
	for (const bt of ballTracks) {
		let last: THREE.Mesh | null = null;
		for (const b of bt.pool) if (b.userData.active) last = b;
		const gain = effNum("ballLightIntensity", bt.pathIdx);
		const distance = staffSpace * SCORE_SCALE * 12;
		const lamp = bt.light;
		lamp.visible = !!last && gain > 0;
		if (last) {
			lamp.distance = distance;
			lamp.intensity = gain * 40;
			lamp.position.copy(last.position);
		}
		const splitState = bt.split;
		const split = splitState?.splitBall;
		const splitLamp = bt.splitLight;
		splitLamp.visible = !!split?.visible && !!split.userData.active && gain > 0;
		if (split && splitState && splitLamp.visible) {
			const s3 = bt.segs[splitState.mainSeg];
			const s4 = bt.segs[splitState.mainSeg2];
			const fade = s3 && s4
				? Math.max(0, Math.min(1, (t - s3.ta) / 0.12, (s4.tb - t) / 0.12))
				: 1;
			splitLamp.distance = distance;
			splitLamp.intensity = gain * 40 * fade;
			splitLamp.position.copy(split.position);
		}
	}
}

function timelineDuration(): number {
	const loaded = player?.duration ?? 0;
	return loaded > 0 ? loaded : musicDuration;
}
function visualStart(): number {
	return toVisTime(audioFloor());
}
function visualMusicEnd(): number {
	return toVisTime(timelineDuration());
}
function visualEnd(): number {
	return visualMusicEnd() + axisTail;
}
function dispTotal(): number {
	return Math.max(0, visualEnd() - visualStart());
}
function toDisp(t: number): number {
	return Math.max(0, Math.min(dispTotal(), t - visualStart()));
}
function visualToAudio(t: number): number {
	const dur = timelineDuration();
	if (dur <= 0) return 0;
	if (t <= visualStart()) return audioFloor();
	// 原始 MIDI 有小节矫正时，visualMusicEnd 是网格时长；实际音频时长可能略不同，
	// 边界应由反解结果判断，不能把网格末尾误当音频末尾而提前钳到 duration。
	const endAudio = visualToAudioClock(visualMusicEnd());
	if (t >= visualMusicEnd() && endAudio >= dur - 1e-6) return dur;
	// 此处的 visualToAudioClock 只反解时间映射，不做边界钳制。
	return Math.max(audioFloor(), Math.min(dur, visualToAudioClock(t)));
}
/** 黏住的跟随球：只在它退出时间窗时才换球，避免多轨同时活动时逐帧在两颗粒子间来回跳 */
let followBallRef: THREE.Mesh | null = null;
function followBall(): THREE.Mesh | null {
	// 连线球优先，尾球只在没有连线球时兜底；按未加偏移的跟随锚点选球。
	if (followBallRef?.userData.active && followBallRef.userData.segKind === "edge")
		return followBallRef;
	let edge: THREE.Mesh | null = null;
	let tail: THREE.Mesh | null = null;
	const want = camAnchorX;
	for (const bt of ballTracks)
		for (const b of bt.pool) {
			if (!b.userData.active) continue;
			if (b.userData.segKind === "edge") {
				if (!edge || Math.abs(b.position.x - want) < Math.abs(edge.position.x - want)) edge = b;
			} else if (b.userData.segKind === "tail") {
				if (!tail || Math.abs(b.position.x - want) < Math.abs(tail.position.x - want)) tail = b;
			}
		}
	followBallRef = edge ?? tail;
	return followBallRef;
}
function followBallX(): number | null {
	const b = followBall();
	return b ? b.position.x : null;
}
/** 无球轨时按显示进度线性移动；有球轨时由内核给出原始跟随目标。 */
function focusXAtTime(t: number, dur: number): number {
	if ((dur > 0 ? dur : timelineDuration()) <= 0) return 0;
	const total = dispTotal();
	if (total <= 0) return 0;
	return (toDisp(t) / total) * trackLength;
}
/** 镜头焦点 x → 音频时间（沿同一条视觉时间轴反查） */
function xToTime(x: number): number | null {
	const total = dispTotal();
	if (trackLength <= 0 || total <= 0 || timelineDuration() <= 0) return null;
	const linearX = Math.max(0, Math.min(x, trackLength));
	const disp = (linearX / trackLength) * total;
	return visualToAudio(visualStart() + disp);
}

// ── 3D 构建（ribbon / 轮廓挤出 / 文字薄片） ──────────────────
// 谱面线/面材质：跟随 surf.mat.score 的 PBR 质感（makeInkMaterial）；
// 点亮音符单独建材质（见 buildAll 里 notehead 分支）。
let inkMat: THREE.MeshStandardMaterial = makeInkMaterial(surf.mat.score.preset);
// 默认无光源：谱线/符号靠白色自发光呈现（scoreGlow=0 时等效关闭）；
// 未点亮符头的材质在 resetLit/setLitProgress 里拷贝 inkMat 的自发光，同样生效
inkMat.emissive.setHex(0xffffff);
inkMat.emissiveIntensity = surf.scoreGlow;
const fillFlip = -1; // 谱号 fill 方向：Three y 向上，字形 d 为设计坐标（y 向上）→ 渲染时需翻转对齐 bbox（SVG y 向下）

function mergeSafe(geos: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
	// 简易 merge：全部转非索引（index 兼容问题兜底）
	const converted = geos.map((g) => {
		if (g.index) {
			const non = g.toNonIndexed();
			g.dispose();
			return non;
		}
		return g;
	});
	const merged = new THREE.BufferGeometry();
	const pos: number[] = [];
	for (const g of converted) {
		const p = g.getAttribute("position");
		for (let i = 0; i < p.count; i++) pos.push(p.getX(i), p.getY(i), p.getZ(i));
	}
	merged.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
	merged.computeVertexNormals();
	return merged;
}

// 单段实心条：扁管（上下/左右四壁）+ 首尾端面封口
function ribbonSegment(
	pts: { x: number; y: number }[],
	strokeW: number,
	r: number,
): THREE.BufferGeometry {
	const n = pts.length;
	const half = Math.max(0.0002, strokeW / 2);
	const depth = Math.max(0.001, r);
	const norms: { x: number; y: number }[] = [];
	for (let i = 0; i < n; i++) {
		const a = pts[Math.max(0, i - 1)]!;
		const b = pts[Math.min(n - 1, i + 1)]!;
		const dx = b.x - a.x;
		const dy = b.y - a.y;
		const len = Math.hypot(dx, dy) || 1e-9;
		norms.push({ x: -dy / len, y: dx / len });
	}
	const pos: number[] = [];
	for (let i = 0; i < n; i++) {
		const p = pts[i]!;
		const nm = norms[i]!;
		pos.push(
			p.x + nm.x * half,
			p.y + nm.y * half,
			depth,
			p.x - nm.x * half,
			p.y - nm.y * half,
			depth,
			p.x + nm.x * half,
			p.y + nm.y * half,
			0,
			p.x - nm.x * half,
			p.y - nm.y * half,
			0,
		);
	}
	const idx: number[] = [];
	for (let i = 0; i < n - 1; i++) {
		const a = i * 4,
			b = (i + 1) * 4;
		idx.push(a, a + 1, b + 1, a, b + 1, b);
		idx.push(a + 2, b + 2, b + 3, a + 2, b + 3, a + 3);
		idx.push(a, a + 2, b + 2, a, b + 2, b);
		idx.push(a + 1, b + 1, b + 3, a + 1, b + 3, a + 3);
	}
	// 端面封口（首尾两端），挤出成有厚度的实心条
	const last = (n - 1) * 4;
	idx.push(0, 1, 3, 0, 3, 2); // 首端
	idx.push(last, last + 2, last + 3, last, last + 3, last + 1); // 尾端
	const g = new THREE.BufferGeometry();
	g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
	g.setIndex(idx);
	g.computeVertexNormals();
	return g;
}

function makeRibbon(
	pts: { x: number; y: number }[],
	strokeW: number,
	r: number,
): THREE.BufferGeometry {
	// 按方向突变（折返 >120°）断开：往返曲线（如大括号去程+回程）在折返点 ribbon 自交成乱线网格
	const segs: { x: number; y: number }[][] = [];
	let cur: { x: number; y: number }[] = [pts[0]!];
	for (let i = 1; i < pts.length - 1; i++) {
		const a = pts[i - 1]!,
			b = pts[i]!,
			c = pts[i + 1]!;
		const v1x = b.x - a.x,
			v1y = b.y - a.y;
		const v2x = c.x - b.x,
			v2y = c.y - b.y;
		const l1 = Math.hypot(v1x, v1y) || 1e-9;
		const l2 = Math.hypot(v2x, v2y) || 1e-9;
		const cos = (v1x * v2x + v1y * v2y) / (l1 * l2);
		cur.push(b);
		if (cos < -0.5) {
			segs.push(cur);
			cur = [b];
		}
	}
	cur.push(pts[pts.length - 1]!);
	segs.push(cur);
	const geos = segs
		.filter((s) => s.length >= 2)
		.map((s) => ribbonSegment(s, strokeW, r));
	if (!geos.length) return new THREE.BufferGeometry();
	const g = geos.length === 1 ? geos[0]! : mergeSafe(geos)!;
	g.computeBoundingBox();
	const bb = g.boundingBox!;
	g.translate(-(bb.min.x + bb.max.x) / 2, -(bb.min.y + bb.max.y) / 2, 0);
	return g;
}

const fillCache = new Map<string, THREE.BufferGeometry>();
function makeFill(el: MappedEl, r: number): THREE.BufferGeometry {
	// 同形符头/记号共享本地几何；位置由 mesh.position 承担，不再把绝对坐标写进缓存键。
	const shapeKey = el.el.getAttribute("d") ?? el.el.getAttribute("href") ??
		el.el.getAttribute("xlink:href") ?? el.el.outerHTML;
	const key = `${el.tag}:${el.textPath ? "t" : "f"}:${shapeKey}:${el.w.toFixed(4)}:${el.h.toFixed(4)}:${r.toFixed(4)}`;
	const cached = fillCache.get(key);
	if (cached) return cached;
	const shapes = el.shapes ?? [];
	if (!shapes.length) return new THREE.PlaneGeometry(el.w, el.h);
	const depth = Math.max(0.001, r);
	// 整体 bbox（所有子路径本地坐标，保留相对布局）
	let minX = Infinity,
		maxX = -Infinity,
		minY = Infinity,
		maxY = -Infinity;
	for (const shape of shapes) {
		for (const p of shape.getPoints()) {
			minX = Math.min(minX, p.x);
			maxX = Math.max(maxX, p.x);
			minY = Math.min(minY, p.y);
			maxY = Math.max(maxY, p.y);
		}
	}
	const sw2 = Math.max(1e-6, maxX - minX);
	const sh2 = Math.max(1e-6, maxY - minY);
	const geos: THREE.BufferGeometry[] = [];
	if (el.textPath) {
		// 文字 path：parseD 已按 nonzero 绕向 + 点在多边形内把真孔挂到 shape.holes，
		// 每个 Shape 即一个外环，直接逐 Shape 挤出。独立笔画（多个外环）几何重叠即视觉
		// 并集，同深度同材质无 z-fighting。不能用 bbox 判孔——那会把中文"田"里被外框
		// bbox 包住的横/竖笔画误当孔，填死镂空格子。
		for (const sh0 of shapes) {
			try {
				geos.push(
					new THREE.ExtrudeGeometry(sh0.clone(), { depth, bevelEnabled: false }),
				);
			} catch {
				// 坏 Shape 跳过
			}
		}
	} else {
		// Verovio 原始 path（谱号/升降号/拍号等 SMuFL）：原 bbox 判孔管线——
		// 不被任何段 bbox 包含的 = 外轮廓；被包含的 = 孔（反转挂到外轮廓）。
		const bboxOf = (
			shape: THREE.Shape,
		): { x: number; y: number; w: number; h: number } => {
			let mnx = Infinity,
				mxx = -Infinity,
				mny = Infinity,
				mxy = -Infinity;
			for (const p of shape.getPoints()) {
				mnx = Math.min(mnx, p.x);
				mxx = Math.max(mxx, p.x);
				mny = Math.min(mny, p.y);
				mxy = Math.max(mxy, p.y);
			}
			return { x: mnx, y: mny, w: mxx - mnx, h: mxy - mny };
		};
		const contains = (
			a: { x: number; y: number; w: number; h: number },
			b: { x: number; y: number; w: number; h: number },
		): boolean =>
			a.x <= b.x &&
			a.y <= b.y &&
			a.x + a.w >= b.x + b.w &&
			a.y + a.h >= b.y + b.h;
		const boxes = shapes.map(bboxOf);
		const groups: { outer: THREE.Shape; holes: THREE.Shape[] }[] = [];
		for (let i = 0; i < shapes.length; i++) {
			let isHole = false;
			for (let j = 0; j < shapes.length; j++) {
				if (i !== j && contains(boxes[j]!, boxes[i]!)) {
					isHole = true;
					break;
				}
			}
			if (isHole) continue;
			const holes = shapes.filter(
				(_, k) => k !== i && contains(boxes[i]!, boxes[k]!),
			);
			groups.push({ outer: shapes[i]!, holes });
		}
		for (const g0 of groups) {
			try {
				const s = g0.outer.clone();
				for (const h of g0.holes) {
					const pts = h.getPoints();
					if (pts.length < 3) continue;
					const path = new THREE.Path();
					path.moveTo(pts[0]!.x, pts[0]!.y);
					for (let k = pts.length - 1; k > 0; k--)
						path.lineTo(pts[k]!.x, pts[k]!.y);
					path.closePath();
					s.holes.push(path);
				}
				geos.push(new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false }));
			} catch {
				// 坏组跳过
			}
		}
	}
	if (!geos.length) return new THREE.PlaneGeometry(el.w, el.h);
	const geo = (geos.length === 1 ? geos[0] : mergeSafe(geos))!;
	// 整体居中 → 缩放（shape 已应用 path 自身 transform，与 SVG bbox 同坐标系 → 正 scaleY 用 fillFlip 翻转）
	geo.computeBoundingBox();
	const bb0 = geo.boundingBox!;
	geo.translate(-(bb0.min.x + bb0.max.x) / 2, -(bb0.min.y + bb0.max.y) / 2, 0);
	geo.scale(el.w / sw2, (el.h / sh2) * fillFlip, 1);
	// 缩放后再居中（负 scaleY 后中心仍可能偏移）
	geo.computeBoundingBox();
	const bb = geo.boundingBox!;
	geo.translate(-(bb.min.x + bb.max.x) / 2, -(bb.min.y + bb.max.y) / 2, 0);
	fillCache.set(key, geo);
	return geo;
}

// ── 文字矢量挤出：opentype.js 解析 Liberation 字体轮廓 ──────────
// 指法/和弦名在 Verovio SVG 里是 <text>（浏览器字体渲染，非矢量）——之前只能
// 贴图字块；现在把字体轮廓转成 THREE.Shape 挤出，与音符同材质同厚度。
// （拍号/三连音数字本就是 SMuFL 矢量字形 <use>，无需此处理。）
// CJK 等 Liberation 没有的字形 → 轮廓为空 → 回退贴图字块。
// 字体取 public/fonts/Liberation.ttf（构建期已随包发布，无需运行时解压 woff2）。
// 字体三件套（用户字体方案）：Liberation = 拉丁文本；Leland Text（VexFlow 团队打包的
// MuseScore 字体，43KB）= SMuFL 音乐字形（Bravura tspan 的私有区字符）；
// Noto Sans SC 7000 子集（pyftsubset 本地裁剪，ttf 2.3MB）= 中文兜底。
let textFont: import("opentype.js").Font | null = null;
let musicFont: import("opentype.js").Font | null = null;
let cjkFont: import("opentype.js").Font | null = null;
let fontsTried = false;
let fontLoadPromise: Promise<boolean> | null = null;
async function loadOtf(url: string): Promise<import("opentype.js").Font | null> {
	try {
		const resp = await fetch(new URL(url, PUB_ROOT).href)
		if (!resp.ok) return null
		const ot = await import("opentype.js")
		return ot.parse(await resp.arrayBuffer())
	} catch {
		return null
	}
}
async function ensureTextFont(): Promise<boolean> {
	if (textFont) return true
	if (fontWarmTimer) { clearTimeout(fontWarmTimer); fontWarmTimer = 0 }
	if (fontLoadPromise) return fontLoadPromise
	fontsTried = true
	fontLoadPromise = (async () => {
		// 三套字体按需并行加载，但调用方决定是否值得等待：已有冻结 path 的
		// 谱面无需在首屏前等待 2MB+ 字体；只有遇到遗留 <text> 才 await。
		const [latin, music, cjk] = await Promise.all([
			loadOtf("fonts/Liberation.ttf"),
			loadOtf("fonts/leland.otf"),
			loadOtf("fonts/noto-7000.ttf"),
		])
		textFont = latin
		musicFont = music
		cjkFont = cjk
		if (!latin) console.warn("[3D] Liberation 加载失败，文字转 path 退回贴图字块")
		return !!latin
	})()
	return fontLoadPromise
}
/** 冻结 path 谱面的后台预热：首屏完成后再延迟加载，避免 2MB+ 字体解析
 *  与几何构建争抢主线程；失败也不影响主流程。 */
let fontWarmTimer = 0;
function warmTextFonts(): void {
	if (textFont || fontLoadPromise || fontWarmTimer) return;
	fontWarmTimer = window.setTimeout(() => {
		fontWarmTimer = 0;
		void ensureTextFont().catch(() => false);
	}, 800);
}

/** 字符 → 字体选择：SMuFL → Leland；文本类（歌词/标题/标注/和弦名）统一无衬线
 * 优先 NotoSC 拉丁（Noto Sans 设计），Liberation（衬线）仅作 Noto 缺字形时的兜底 */
function fontForChar(ch: string): import("opentype.js").Font | null {
	if (/[\uE000-\uF8FF]/.test(ch)) return musicFont
	if (ch.trim() === "") return null
	if (cjkFont) {
		const g2 = cjkFont.charToGlyph(ch)
		if (g2 && g2.index !== 0) return cjkFont
	}
	if (textFont) {
		const g = textFont.charToGlyph(ch)
		if (g && g.index !== 0) return textFont
	}
	return null
}
function textToShapeGroups(
	txt: string,
): { outer: THREE.Vector2[]; holes: THREE.Vector2[][] }[] | null {
	if (!textFont || !txt) return null;
	// 剔除换行与缺字形字符：MuseScore 导出的 harm/reh 文本含换行+尾部空白，
	// 换行符经 charToGlyph 落到 .notdef 方框字形，与字母一起挤出 = 又大又长的
	// 方框（单字母和弦名"玄学"的根因）。.notdef 的 glyph.index === 0。
	const clean = [...txt]
		.filter((ch) => {
			if (ch === "\n" || ch === "\r") return false;
			const g = textFont!.charToGlyph(ch);
			return !!g && g.index !== 0;
		})
		.join("")
		.trim();
	if (!clean) return null;
	const path = textFont.getPath(clean, 0, 0, 100); // 100upm 采样精度
	if (!path.commands.length) return null;
	const contours: THREE.Vector2[][] = [];
	let cur: THREE.Vector2[] | null = null;
	const pushPt = (x: number, y: number): void => {
		if (!cur) cur = [];
		const last = cur[cur.length - 1];
		if (!last || last.distanceTo(new THREE.Vector2(x, y)) > 1e-4)
			cur.push(new THREE.Vector2(x, y));
	};
	for (const c of path.commands) {
		switch (c.type) {
			case "M":
				if (cur && cur.length > 1) contours.push(cur);
				cur = [];
				pushPt(c.x!, c.y!);
				break;
			case "L":
				pushPt(c.x!, c.y!);
				break;
			case "C": {
				const p0 = cur![cur!.length - 1]!;
				for (let i = 1; i <= 14; i++) {
					const t = i / 14,
						mt = 1 - t;
					pushPt(
						mt * mt * mt * p0.x +
							3 * mt * mt * t * c.x1! +
							3 * mt * t * t * c.x2! +
							t * t * t * c.x!,
						mt * mt * mt * p0.y +
							3 * mt * mt * t * c.y1! +
							3 * mt * t * t * c.y2! +
							t * t * t * c.y!,
					);
				}
				break;
			}
			case "Q": {
				const p0 = cur![cur!.length - 1]!;
				for (let i = 1; i <= 12; i++) {
					const t = i / 12,
						mt = 1 - t;
					pushPt(
						mt * mt * p0.x + 2 * mt * t * c.x1! + t * t * c.x!,
						mt * mt * p0.y + 2 * mt * t * c.y1! + t * t * c.y!,
					);
				}
				break;
			}
			case "Z":
				break;
		}
	}
	if (cur && cur.length > 1) contours.push(cur);
	const valid = contours.filter((c) => c.length >= 3);
	if (!valid.length) return null;
	// 分类：bbox 被其他轮廓包含 = 洞；否则 = 外轮廓（挂到最小的包含者）
	const boxes = valid.map((pts) => {
		let x0 = Infinity,
			y0 = Infinity,
			x1 = -Infinity,
			y1 = -Infinity;
		for (const p of pts) {
			x0 = Math.min(x0, p.x);
			y0 = Math.min(y0, p.y);
			x1 = Math.max(x1, p.x);
			y1 = Math.max(y1, p.y);
		}
		return { x0, y0, x1, y1 };
	});
	const contains = (
		a: ReturnType<() => { x0: number; y0: number; x1: number; y1: number }>,
		b: { x0: number; y0: number; x1: number; y1: number },
	): boolean =>
		a.x0 <= b.x0 &&
		a.y0 <= b.y0 &&
		a.x1 >= b.x1 &&
		a.y1 >= b.y1 &&
		(a.x1 - a.x0) * (a.y1 - a.y0) >= (b.x1 - b.x0) * (b.y1 - b.y0);
	const groups: { outer: THREE.Vector2[]; holes: THREE.Vector2[][] }[] = [];
	for (let i = 0; i < valid.length; i++) {
		let holder = -1;
		let holderArea = Infinity;
		for (let j = 0; j < valid.length; j++) {
			if (i === j) continue;
			if (contains(boxes[j]!, boxes[i]!)) {
				const area =
					(boxes[j]!.x1 - boxes[j]!.x0) * (boxes[j]!.y1 - boxes[j]!.y0);
				if (area < holderArea) {
					holderArea = area;
					holder = j;
				}
			}
		}
		if (holder === -1) groups.push({ outer: valid[i]!, holes: [] });
	}
	for (let i = 0; i < valid.length; i++) {
		let holder = -1;
		let holderArea = Infinity;
		for (let j = 0; j < valid.length; j++) {
			if (i === j) continue;
			if (contains(boxes[j]!, boxes[i]!)) {
				const area =
					(boxes[j]!.x1 - boxes[j]!.x0) * (boxes[j]!.y1 - boxes[j]!.y0);
				if (area < holderArea) {
					holderArea = area;
					holder = j;
				}
			}
		}
		if (holder >= 0) {
			const g = groups.find((x) => x.outer === valid[holder]!);
			if (g) g.holes.push(valid[i]!);
		}
	}
	return groups.length ? groups : null;
}

/** 文字矢量挤出（与音符同 inkMat 材质；Liberation 无字形时返回 null 走贴图字块） */
// 文字块（CJK 等 Liberation 无字形文本的回退）：正面纸色底+墨字、侧面墨色，与乐谱同 PBR。
// 登记进 textPlanes，乐谱颜色/粗糙度变化时由 refreshTextPlanes 重绘 canvas + 同步参数，
// 不再用 MeshBasicMaterial（那样完全不吃粗糙度/金属度/预设，纸色也烘焙死）。
interface TextPlane {
	el: MappedEl;
	front: THREE.MeshStandardMaterial;
	side: THREE.MeshStandardMaterial;
	canvas: HTMLCanvasElement;
	tex: THREE.CanvasTexture;
	cw: number;
	ch: number;
	lastPaper: number;
	lastInk: number;
}
const textPlanes: TextPlane[] = [];
function scorePaperColor(): number {
	// 文字块正面纸色 = 底板色（底板归环境「地面」），让字块底板与垫板一致
	const c = surf.mat.ground;
	const bm = backplate.material as THREE.MeshStandardMaterial;
	return c.color ?? (bm.map ? 0xffffff : baseColorOf(c.preset));
}
function scoreInkColor(): number {
	const c = surf.mat.score;
	return c.inkColor ?? (inkMat.map ? 0xffffff : inkColorOf(c.preset));
}
function paintTextCanvas(
	tp: { canvas: HTMLCanvasElement; cw: number; ch: number; el: MappedEl },
	paper: number,
	ink: number,
): void {
	const ctx = tp.canvas.getContext("2d")!;
	const s = 3;
	ctx.clearRect(0, 0, tp.cw, tp.ch);
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	let fs = Math.max(8, Math.round(tp.el.h * PX_PER_UNIT * s * 0.92));
	ctx.font = `${fs}px 'Liberation', serif`;
	const tw = ctx.measureText(tp.el.txt ?? "").width;
	if (tw > tp.cw * 0.92) {
		fs = Math.max(8, Math.floor((fs * tp.cw * 0.92) / tw));
		ctx.font = `${fs}px 'Liberation', serif`;
	}
	ctx.fillStyle = `#${paper.toString(16).padStart(6, "0")}`;
	ctx.fillRect(0, 0, tp.cw, tp.ch);
	ctx.fillStyle = `#${ink.toString(16).padStart(6, "0")}`;
	ctx.fillText(tp.el.txt ?? "", tp.cw / 2, tp.ch / 2);
}
/** 乐谱设置变了：文字块同步 PBR 参数；纸色/墨色变了才重绘 canvas（粗糙度高频拖动不重绘） */
function refreshTextPlanes(): void {
	if (!textPlanes.length) return;
	const tune = surf.matTune.score;
	const paper = scorePaperColor();
	const ink = scoreInkColor();
	for (const tp of textPlanes) {
		tp.front.roughness = tune.rough;
		tp.front.metalness = tune.metal;
		tp.side.roughness = tune.rough;
		tp.side.metalness = tune.metal;
		tp.side.color.setHex(ink);
		tp.front.needsUpdate = true;
		tp.side.needsUpdate = true;
		if (tp.lastPaper !== paper || tp.lastInk !== ink) {
			paintTextCanvas(tp, paper, ink);
			tp.tex.needsUpdate = true;
			tp.lastPaper = paper;
			tp.lastInk = ink;
		}
	}
}
function makeTextPlane(el: MappedEl, r: number): THREE.Mesh {
	const s = 3;
	const cw = Math.max(8, Math.ceil(el.w * PX_PER_UNIT * s));
	const ch = Math.max(8, Math.ceil(el.h * PX_PER_UNIT * s));
	const canvas = document.createElement("canvas");
	canvas.width = cw;
	canvas.height = ch;
	const paper = scorePaperColor();
	const ink = scoreInkColor();
	paintTextCanvas({ canvas, cw, ch, el }, paper, ink);
	const tex = new THREE.CanvasTexture(canvas);
	tex.colorSpace = THREE.SRGBColorSpace;
	// 立体字块：正面 = 纸色底板 + 墨字，四周/背面 = 墨色侧面（与音符一样有凸起厚度）。
	// 用 MeshStandardMaterial 吃乐谱粗糙度/金属度/预设光照，与谱面其余部分同质感。
	const tune = surf.matTune.score;
	const front = new THREE.MeshStandardMaterial({
		map: tex,
		roughness: tune.rough,
		metalness: tune.metal,
	});
	const side = new THREE.MeshStandardMaterial({
		color: ink,
		roughness: tune.rough,
		metalness: tune.metal,
	});
	const depth = Math.max(0.001, r);
	const mesh = new THREE.Mesh(
		new THREE.BoxGeometry(el.w, el.h, depth),
		[side, side, side, side, front, side], // +z 面为文字正面
	);
	mesh.position.set(el.worldX, el.worldY, depth / 2);
	textPlanes.push({ el, front, side, canvas, tex, cw, ch, lastPaper: paper, lastInk: ink });
	return mesh;
}

// ── 全量构建（无 LOD、无底纹理） ─────────────────────────────
// ── 连音线（tie/slur）流式点亮 ──────────────────────────────────
// 连音线在 Verovio SVG 里是 <g class="tie/slur"> 下的曲线（闭合填充透镜形或开放 stroke），
// 与谱线/符干共用 inkMat，没有 noteId。给每条连音线叠一层「点亮 overlay」（克隆几何 +
// 着色器前沿材质）：片元世界 x ≤ 前沿处发光，前沿按播放时间从曲线左端推到右端＝小球流式点亮。
/** 可点亮元素类别：连音线 / 圆滑线 / 指法 / 和弦标记 / 歌词 */
type ElemCategory = "tie" | "slur" | "fingering" | "chordMark" | "lyric";
interface ElemLight {
	category: ElemCategory;
	overlay: THREE.Mesh;
	geo: THREE.BufferGeometry;
	mat: THREE.MeshStandardMaterial;
	x0: number; // 内部 x 区间（取 path 真实端点）
	x1: number;
	ai: number; // 最近的演奏目标（取路径色/亮度）
	wx0: number; // 世界 x 区间：逐帧视野裁剪用（与 applyViewCrop 同一判据）
	wx1: number;
	/** timeAtInternalX 的缓存；时间轴重绑时统一失效（-1 = 待计算） */
	ta: number;
	tb: number;
}
let elemLights: ElemLight[] = [];
let elemTimeRevision = -1;
let timelineTimeRevision = 0;
function invalidateElemTimeRanges(): void {
	timelineTimeRevision++;
	for (const el of elemLights) { el.ta = -1; el.tb = -1; }
}
/** 元素类别 → 对应的 surf 三档设置字段 */
function litModeKeyOf(c: ElemCategory): "litTie" | "litSlur" | "litFingering" | "litChordMark" | "litLyric" {
	return c === "tie"
		? "litTie"
		: c === "slur"
			? "litSlur"
			: c === "fingering"
				? "litFingering"
				: c === "chordMark"
					? "litChordMark"
					: "litLyric";
}
/** playTargets 下标按内部 x 升序（x 只在 buildAll 变，time 随时可能被重新绑定） */
let targetsByX: number[] = [];
/** 内部 x → 演奏时间：按 x 排序的音符表插值，两端就近取常数。
 *  连音线端点落在休止/找不到对应音符时用它兜底，避免 ta==tb 让线一开播就整条全亮。 */
function timeAtInternalX(x: number): number {
	const n = targetsByX.length;
	if (!n) return 0;
	const first = playTargets[targetsByX[0]!]!;
	const last = playTargets[targetsByX[n - 1]!]!;
	if (x <= first.x) return first.time;
	if (x >= last.x) return last.time;
	let lo = 0;
	let hi = n - 1;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (playTargets[targetsByX[mid]!]!.x < x) lo = mid + 1;
		else hi = mid;
	}
	const pi = playTargets[targetsByX[lo - 1]!]!;
	const pj = playTargets[targetsByX[lo]!]!;
	const f = Math.min(1, Math.max(0, (x - pi.x) / Math.max(1e-6, pj.x - pi.x)));
	return pi.time + (pj.time - pi.time) * f;
}
/** timeAtInternalX 的逆：给定播放时间 t，返回播放头在谱面的内部 x。
 *  与小球一致——按 time 排序的相邻音符之间线性插值。跨多个音符的连音线若用
 *  两端点 (t-ta)/(tb-ta) 局部线性推前沿 x，密度不均处会偏离真实播放位置
 *  （光效跑到音符前面），改用播放头真实 x clamp 到 [x0,x1] 即可对齐。 */
function internalXAtTime(t: number): number {
	const n = playTargets.length;
	if (!n) return 0;
	if (t <= playTargets[0]!.time) return playTargets[0]!.x;
	if (t >= playTargets[n - 1]!.time) return playTargets[n - 1]!.x;
	let lo = 0;
	let hi = n - 1;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (playTargets[mid]!.time < t) lo = mid + 1;
		else hi = mid;
	}
	const pi = playTargets[lo - 1]!;
	const pj = playTargets[lo]!;
	const f = Math.min(1, Math.max(0, (t - pi.time) / Math.max(1e-6, pj.time - pi.time)));
	return pi.x + (pj.x - pi.x) * f;
}
/** 连音线几何最左/最右顶点（内部坐标）。月牙形的 bbox 中心常落在两弧之间的空档，
 *  拿它去匹配音符会挑到别的轨 → 取色不对；曲线的真实端点才贴着头音/尾音。 */
function tieEndInternalPts(
	geo: THREE.BufferGeometry,
	mesh: THREE.Mesh,
): { start: { x: number; y: number }; end: { x: number; y: number } } {
	const pos = geo.getAttribute("position");
	let li = 0,
		ri = 0,
		lx = Infinity,
		rx = -Infinity;
	for (let i = 0; i < pos.count; i++) {
		const x = pos.getX(i);
		if (x < lx) {
			lx = x;
			li = i;
		}
		if (x > rx) {
			rx = x;
			ri = i;
		}
	}
	return {
		start: { x: mesh.position.x + pos.getX(li), y: mesh.position.y + pos.getY(li) },
		end: { x: mesh.position.x + pos.getX(ri), y: mesh.position.y + pos.getY(ri) },
	};
}
/** 按平面距离（x 与 y 一起）反查最近演奏目标：同 x 的和弦/别轨音不会误命中。
 *  利用 targetsByX 从 x 插入点向两侧扩展；左右剩余点的水平距离都大于当前
 *  最佳二维距离时即可停止，结果与全量扫描一致。 */
function nearestTargetBy2D(x: number, y: number): number {
	const n = targetsByX.length;
	if (!n) return -1;
	let lo = 0;
	let hi = n;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (playTargets[targetsByX[mid]!]!.x < x) lo = mid + 1;
		else hi = mid;
	}
	let left = lo - 1;
	let right = lo;
	let best = -1;
	let bd = Infinity;
	while (left >= 0 || right < n) {
		const xl = left >= 0 ? playTargets[targetsByX[left]!]!.x : -Infinity;
		const xr = right < n ? playTargets[targetsByX[right]!]!.x : Infinity;
		const dl = left >= 0 ? Math.max(0, x - xl) : Infinity;
		const dr = right < n ? Math.max(0, xr - x) : Infinity;
		if (Math.min(dl, dr) > bd) break;
		if (dl <= dr) {
			const i = targetsByX[left]!;
			const p = playTargets[i]!;
			const d = Math.hypot(p.x - x, p.y - y);
			if (d < bd || (d === bd && (best < 0 || i < best))) { bd = d; best = i; }
			left--;
		} else {
			const i = targetsByX[right]!;
			const p = playTargets[i]!;
			const d = Math.hypot(p.x - x, p.y - y);
			if (d < bd || (d === bd && (best < 0 || i < best))) { bd = d; best = i; }
			right++;
		}
	}
	return best;
}
/** 连音线点亮色/亮度跟随路径（与符头点亮同源）；路径色/点亮设置变化时刷新 */
/** 判断元素属于哪一类可点亮元素，不属于返回 null。
 *  Verovio SVG class（实测）：tie 连音线 / slur 圆滑线（曲线组），fing 指法、
 *  harm 和弦标记（文本组），syl 歌词音节（在 verse 内，逐音节对应音符）。 */
function elemCategoryOf(el: MappedEl): ElemCategory | null {
	const g = el.el;
	if (g.closest(".tie, .ties")) return "tie";
	if (g.closest(".slur, .slurs")) return "slur";
	if (g.closest(".fing, .fingering")) return "fingering";
	if (g.closest(".harm, .harms")) return "chordMark";
	if (g.closest(".syl, .lyric, .lyrics")) return "lyric";
	return null;
}
function refreshElemColors(): void {
	renderDirty = true;
	for (const tl of elemLights) {
		const c = litColorFor(tl.ai);
		tl.mat.color.setHex(c);
		tl.mat.emissive.setHex(c);
		tl.mat.emissiveIntensity = litBrightFor(tl.ai);
	}
}
/** 连音线点亮材质：片元世界 x ≤ 前沿 uLitX 处发光，前沿随播放时间从左端推到右端。
 *  Verovio 连音线是闭合填充透镜形（非开放 stroke），drawRange 无法干净地按 x 揭示，
 *  故用着色器前沿：未点亮区 alpha=0 透出底 mesh（inkMat 常态），点亮区显轨色+自发光。 */
function makeTieMaterial(
	color: number,
	glow: number,
): THREE.MeshStandardMaterial {
	const mat = makeLitMaterial(
		surf.mat.score.preset,
		color,
		glow,
		overridesFor("score"),
	);
	mat.transparent = true;
	mat.depthWrite = false;
	mat.polygonOffset = true;
	mat.polygonOffsetFactor = -1;
	mat.polygonOffsetUnits = -1;
	// 前沿先存材质上：着色器首帧编译时直接取它，避免编译那帧 uLitX 还是默认 -1e9
	// 导致连音线闪一帧黑（用户看到「没跟着头音点亮」）
	mat.userData.pendingLitX = -1e9;
	mat.onBeforeCompile = (shader) => {
		shader.uniforms.uLitX = { value: (mat.userData.pendingLitX as number) ?? -1e9 };
		shader.uniforms.uFeather = { value: 0.06 * SCORE_SCALE };
		shader.vertexShader = shader.vertexShader
			.replace("#include <common>", "#include <common>\nvarying float vWorldX;")
			.replace(
				"#include <begin_vertex>",
				"#include <begin_vertex>\nvWorldX = (modelMatrix * vec4(transformed, 1.0)).x;",
			);
		shader.fragmentShader = shader.fragmentShader
			.replace(
				"#include <common>",
				"#include <common>\nvarying float vWorldX;\nuniform float uLitX;\nuniform float uFeather;",
			)
			.replace(
				"#include <emissivemap_fragment>",
				"#include <emissivemap_fragment>\nfloat tieLit = 1.0 - smoothstep(uLitX - uFeather, uLitX + uFeather, vWorldX);\ntotalEmissiveRadiance *= tieLit;",
			)
			.replace(
				"#include <opaque_fragment>",
				"gl_FragColor = vec4(outgoingLight, diffuseColor.a * tieLit);",
			);
		mat.userData.shader = shader;
	};
	return mat;
}
/** 每帧按播放时间推进连音线点亮前沿（与符头点亮同一时钟；水平匀速后球 x∝时间）
 *  起止时刻一律现取现算，不缓存：反复展开、音画对齐、首尾留白都会重绑
 *  playTargets[].time，缓存过的 ta/tb 会留在旧时刻上（连音线点亮错位的根因）。 */
function updateElemLights(t: number): void {
	const r = Math.max(0.5, surf.viewRadius);
	const lo = focusX - r;
	const hi = focusX + r;
	for (const el of elemLights) {
		const mode: LitMode = surf.litEnabled ? surf[litModeKeyOf(el.category)] : "off";
		if (mode === "off" || el.wx1 < lo || el.wx0 > hi) {
			el.overlay.visible = false;
			continue;
		}
		if (elemTimeRevision !== timelineTimeRevision) {
			for (const item of elemLights) { item.ta = -1; item.tb = -1; }
			elemTimeRevision = timelineTimeRevision;
		}
		if (el.ta < 0) {
			el.ta = timeAtInternalX(el.x0);
			el.tb = Math.max(timeAtInternalX(el.x1), el.ta + 1e-3);
		}
		const ta = el.ta;
		const tb = el.tb;
		let p: number;
		if (mode === "block") {
			// 逐块：播放头经过元素左端时刻后，整块点亮（无渐变前沿），经过后保持亮
			p = t >= ta ? 1 : 0;
		} else {
			// 流式：前沿 x 跟随播放头真实位置（与小球同一条 time→x 映射），clamp 到元素区间。
			// 跨多音元素若用两端点 (t-ta)/span 线性推 x，密度不均处光效会跑到音符前面。
			if (t <= ta) p = 0;
			else if (t >= tb) p = 1;
			else {
				const headX = Math.min(el.x1, Math.max(el.x0, internalXAtTime(t)));
				p = (headX - el.x0) / Math.max(1e-9, el.x1 - el.x0);
			}
		}
		const litX = p <= 0 ? -1e9 : (el.x0 + (el.x1 - el.x0) * p) * SCORE_SCALE;
		// 两个地方都写：已编译的走 uniform，首帧编译中的走 userData（见 makeTieMaterial）
		el.mat.userData.pendingLitX = litX;
		const sh = el.mat.userData.shader as
			| { uniforms: { uLitX: { value: number } } }
			| undefined;
		if (sh) sh.uniforms.uLitX.value = litX;
		// visible 同时受「点亮进度」和「视野窗口」约束：只看前者的话，已点亮的元素
		// 会跑到裁剪线以外还赖在画面里，边缘就出现「别的都没了它还在」的分界
		el.overlay.visible = p > 0 && el.wx1 >= lo && el.wx0 <= hi;
	}

}
/** 把共享墨材的静态谱面元素按空间块合并，保留手动视野裁剪，显著减少 draw call。 */
function mergeStaticScoreMeshes(): void {
	const groups = new Map<string, THREE.Mesh[]>();
	for (const child of [...stage.children]) {
		if (!(child instanceof THREE.Mesh) || child.material !== inkMat) continue;
		const x = Number(child.userData.worldX ?? child.position.x);
		const attrs = Object.keys(child.geometry.attributes).sort().join(",");
		const key = `${Math.floor(x / 6)}|${child.geometry.index ? "i" : "n"}|${attrs}`;
		const list = groups.get(key) ?? [];
		list.push(child);
		groups.set(key, list);
	}
	for (const list of groups.values()) {
		if (list.length < 2) continue;
		const geos: THREE.BufferGeometry[] = [];
		let x0 = Infinity;
		let x1 = -Infinity;
		for (const mesh of list) {
			mesh.updateMatrix();
			const geo = mesh.geometry.clone().applyMatrix4(mesh.matrix);
			geos.push(geo);
			x0 = Math.min(x0, Number(mesh.userData.worldX0 ?? mesh.position.x));
			x1 = Math.max(x1, Number(mesh.userData.worldX1 ?? mesh.position.x));
		}
		const merged = mergeGeometries(geos, false);
		for (const geo of geos) geo.dispose();
		if (!merged) continue;
		merged.computeBoundingSphere();
		const mesh = new THREE.Mesh(merged, inkMat);
		mesh.frustumCulled = false;
		mesh.castShadow = surf.rt;
		mesh.userData.worldX0 = x0;
		mesh.userData.worldX1 = x1;
		for (const old of list) {
			stage.remove(old);
			deferGeometry(old.geometry, "merged-source-geometry");
		}
		stage.add(mesh);
	}
}

let buildAllGeneration = 0;
async function buildAll(chunked = false): Promise<void> {
	// 分片构建会让出主线程；期间若有滑块/材质重建同步发起，旧构建必须在
	// 下一个让出点退出，否则会把已被新构建清空的 stage 再次塞满并产生重复 mesh。
	const buildGen = ++buildAllGeneration;
	recalcBallBaseZ(); // 凸起高度影响弧线落点/起终点线基准
	clearImpacts();
	toonMaterials.disposeAll();
	toonMaterials.invalidate();
	toonOutlines.clear();
	for (const child of [...stage.children]) {
		if (child === backplate) continue;
		stage.remove(child);
		const m = child as THREE.Mesh;
		deferGeometry(m.geometry, "score-geometry");
		deferMaterial(m.material, "score-material", true);
	}
	fillCache.clear();
	targetMeshes.clear();
	resetLitBloomLayers();
	litCount = 0;
	elemLights = []; // overlay 已随上面的 stage 清空循环 dispose，这里只重置引用
	// 连音线兜底用的 x→时间表：x 只在这里变（时刻由 bindTargetTimes 随时改，现取现算）
	targetsByX = playTargets
		.map((_, i) => i)
		.sort((p, q) => playTargets[p]!.x - playTargets[q]!.x);
	textPlanes.length = 0; // 文字块 mesh/材质/贴图 likewise 已随 stage 清空 dispose
	// 演奏目标索引：noteId → targetIdx（点亮改色用）
	const noteIdx = new Map<string, number>();
	playTargets.forEach((t, i) => {
		if (t.id) noteIdx.set(t.id, i);
	});
	for (let elIndex = 0; elIndex < allElems.length; elIndex++) {
		const el = allElems[elIndex]!;
		try {
			let mesh: THREE.Mesh | null = null;
			// 凸起厚度按元素类型缩放：合并五线谱线 ×0.7、小节线 ×0.85、符头 ×1.1
			// （符头比符杆高出 1/10，避免同高 z-fighting 导致贴图跳动）、其余 ×1
			const noteheadEl =
				el.kind === "fill" && el.noteId ? el.el.closest(".notehead") : null;
			const rDepth = Math.max(
				0.001,
				surf.rise *
					(el.staffLine
						? 0.7
						: el.barLine
							? 0.85
							: noteheadEl
								? 1.1
								: 1),
			);
			if (el.kind === "open" && el.pts && el.pts.length >= 2) {
				// 线宽加粗补偿：SVG stroke 归一化到世界后过细；保持相对粗细（谱线/符干/连谱号比例不变），整体 ×2；
				// 连谱号（粗 stroke 长曲线）保留 ×1.5 后再 ×2。
				const base =
					el.strokeW > 0.09 && el.pts.length > 100
						? el.strokeW * 1.5
						: el.strokeW;
				const sw = base * 2;
				mesh = new THREE.Mesh(makeRibbon(el.pts, sw, rDepth), inkMat);
			} else if (el.kind === "fill" && el.shapes) {
				mesh = new THREE.Mesh(makeFill(el, rDepth), inkMat);
			} else if (el.kind === "text" && el.txt) {
				// 常规文字已在 parseScore 入口被 svgTextsToPaths 转成 path（走 fill 管线）；
				// 走到这里的只剩 CJK 等 Liberation 无字形的文本 → 贴图字块回退
				mesh = makeTextPlane(el, rDepth);
			}
			if (mesh) {
				// 几何在生成时做了 translate 居中，boundingSphere 指向原始绝对坐标导致 culling 全剔除
				mesh.geometry.computeBoundingSphere();
				mesh.frustumCulled = false;
				mesh.castShadow = surf.rt; // 光追模式：谱面元素投阴影
				mesh.position.set(el.worldX, el.worldY, 0);
				// 视野裁剪：按元素 x 区间 [worldX0, worldX1] 与视野窗口的重叠判断
				// （合并谱线横贯全谱、中心点在谱中间，按中心裁剪会整条误杀）
				mesh.userData.src = `${el.kind}@${el.worldX.toFixed(2)},${el.worldY.toFixed(2)}`;
				mesh.userData.worldX = el.worldX;
				mesh.userData.worldX0 = el.worldX - el.w / 2;
				mesh.userData.worldX1 = el.worldX + el.w / 2;
				// 演奏目标：只对符头（notehead）mesh 做独立材质（点亮只变符头，符杆/符尾/变音记号不变）
				if (el.noteId && noteIdx.has(el.noteId) && el.el.closest(".notehead")) {
					const ti = noteIdx.get(el.noteId)!;
					// 符头：同乐谱 PBR 质感；未点亮跟随 inkMat（墨色+自发光，
					// 默认无光源时与谱线一起靠自发光可见），点亮=轨色+自发光
					const lm = makeLitMaterial(
						surf.mat.score.preset,
						0x000000,
						0,
						overridesFor("score"),
					);
					lm.color.copy(inkMat.color);
					lm.emissive.copy(inkMat.emissive);
					lm.emissiveIntensity = inkMat.emissiveIntensity;
					mesh.material = lm;
					const arr = targetMeshes.get(ti) ?? [];
					arr.push(mesh);
					targetMeshes.set(ti, arr);
					mesh.layers.disable(BLOOM_LAYER); // 仅点亮且光效 >0 时进发光缓冲
				}
				stage.add(mesh);
				// 可点亮元素（连音线/圆滑线/指法/和弦标记/歌词）：叠一层点亮 overlay。
				// 底 mesh 仍是 inkMat 常态外观（只控制点亮发光，不控制显示）；overlay 克隆几何 +
				// 前沿材质，按 surf 三档（关闭/流式/逐块）在 updateElemLights 里推进。
				const category = elemCategoryOf(el);
				// 只给矢量 path（open/fill）叠点亮 overlay：第二页 <text> 进第三页前已被
				// svgTextsToPaths 转成 path；剩 CJK 等无字形文本走贴图字块，无 path 可点亮，跳过。
				if (category && (el.kind === "open" || el.kind === "fill")) {
					const geo = mesh.geometry.clone();
					// x 区间与取色：取真实左右顶点（bbox 中心可能落在弧间空档导致取错轨）。
					const ends = tieEndInternalPts(geo, mesh);
					const x0 = Math.min(ends.start.x, ends.end.x);
					const x1 = Math.max(ends.start.x, ends.end.x);
					const ai = nearestTargetBy2D(ends.start.x, ends.start.y);
					const mat = makeTieMaterial(0xffffff, 0.5);
					const overlay = new THREE.Mesh(geo, mat);
					overlay.position.copy(mesh.position);
					overlay.frustumCulled = false;
					overlay.userData.worldX = el.worldX;
					overlay.userData.worldX0 = el.worldX - el.w / 2;
					overlay.userData.worldX1 = el.worldX + el.w / 2;
					overlay.layers.enable(BLOOM_LAYER);
					overlay.visible = false;
					stage.add(overlay);
					elemLights.push({
						category,
						overlay,
						geo,
						mat,
						x0,
						x1,
						// 取色端点钳到 0：playTargets 为空时 nearestTargetBy2D 返回 -1，
						// refreshElemColors 的 litColorFor(-1) 会越界
						ai: Math.max(0, ai),
						// 裁剪区间直接取 overlay 自己那份 userData，别留第二处真值
						wx0: overlay.userData.worldX0 as number,
						wx1: overlay.userData.worldX1 as number,
						ta: -1,
						tb: -1,
					});
				}
			}
		} catch (e) {
			console.error("elem fail", el.tag, e);
		}
		// 大谱面的 Shape 三角化/挤出是长任务。每 96 个元素让出一帧，
		// 让进度文字、取消/切页事件能插入；不改变生成顺序与最终几何。
		if (chunked && (elIndex & 95) === 95) {
			await yieldUI();
			if (buildGen !== buildAllGeneration) return;
		}
	}
	// 网络贴图模式：buildAll 重建了全部谱面材质（底板/ink/符头都是新实例），
	// 若该组已选贴图且有缓存，立即重新打上（改 rise / 玻璃切换后贴图不丢）
	const scfg = surf.mat.score;
	if (scfg.source === "network" && scfg.tex) {
		const requestEpoch = epoch.value;
		void getTexSet("score", scfg.tex, scfg.texScale).then((set) => {
			const cur = surf.mat.score;
			if (
				epoch.value !== requestEpoch ||
				cur.source !== "network" ||
				cur.tex !== set.id ||
				cur.texScale !== scfg.texScale
			) return;
			applyTextureSet("score", set);
		});
	}
	// 自检基线：这一轮之后 stage 应该正好有这么多子节点
	mergeStaticScoreMeshes();
	refreshLitBloomLayers();
	if (surf.renderMode === "toon") toonOutlines.rebuild(stage, ballGroup, trailGroup);
	stageBuiltCount = stage.children.length;
}

// ── 数据加载 ──────────────────────────────────────────────────
const yieldUI = (): Promise<void> => new Promise((r) => setTimeout(r, 16));
async function renderScore(name: string, xml: string): Promise<void> {
	epoch.bump("score-load", "content");
	const loadEpoch = epoch.value;
	resetPlayer(); // 新谱 → 重置播放
	themeResolved = false; // 新谱 → 重新解析主题（auto 跟随站点 + 自定义判定）
	bootXmlLen = xml.length; // 自检用它判断上游（第 2/3 页）是否改过谱
	if (!vtk) throw new Error(t("p4.err.noVerovio"));
	setInfo(() => t("p4.info.rendering"));
	renderProg.show(t("p4.prog.build"));
	renderProg.set(0.05, t("p4.prog.font"));
	await yieldUI(); // 让"渲染中…"先刷出来
	if (epoch.value !== loadEpoch) return;
	renderProg.set(0.15, t("p4.prog.parse"));
	// 优先消费第三页存的纯 path 谱面（lumiscore.pathSvg：第二页编辑已原样应用、
	// 全部 <text> 已冻结为矢量轮廓）——进入本页前只处理 path 元素，文字相关
	// 问题从源头消除。无缓存（未经第三页 / 序列化超限）则自渲染回退，并走
	// 同一份编辑应用 + text→path 转换，保证与第三页谱面完全一致。
	let svgStr: string | null = null;
	try {
		svgStr = sessionStorage.getItem("lumiscore.pathSvg");
	} catch {
		svgStr = null;
	}
	// 先轻量判断是否真的存在 <text>。第三页冻结谱面通常已全部转 path，
	// 不必为它等待拉丁/音乐/CJK 三套字体；后台预热供后续设置与回退使用。
	let needsLegacyText = /<text(?:\s|>)/i.test(svgStr ?? "");
	if (needsLegacyText) await ensureTextFont();
	// 纯 path 谱面不在此预热：等首屏几何完成后再后台加载（见 renderScore 末尾），
	// 避免 2MB+ 字体解析与 Shape 三角化/挤出争抢主线程。
	if (epoch.value !== loadEpoch) return;
	vtk.loadData(ensureNoteTypes(xml)); // 补 <type>：Verovio 无 type 不画符杆/符尾；pathSvg 命中时也加载（renderToTimemap 等下游仍依赖）
	if (!svgStr) {
		renderProg.set(0.25, t("p4.prog.layout"));
		let fallback = vtk.renderToSVG(1);
		await yieldUI();
		if (epoch.value !== loadEpoch) return;
		try {
			const doc = new DOMParser().parseFromString(fallback, "image/svg+xml");
			const srcSvg = doc.documentElement as unknown as SVGSVGElement;
			const edits = loadSymbolEdits();
			if (edits) applySymbolEdits(srcSvg, edits);
			const fonts = await ensurePathFonts();
			if (epoch.value !== loadEpoch) return;
			// 第二页给文字指定的网络字体（MiSans）：先拉齐 woff2 分片再同步转 path
			await preloadTextFonts(srcSvg);
			if (epoch.value !== loadEpoch) return;
			if (fonts) convertSvgTextsToPaths(srcSvg, fonts);
			fallback = new XMLSerializer().serializeToString(srcSvg);
		} catch {
			/* 应用/转换失败：保留原始 SVG，旧 svgTextsToPaths 管线兜底 */
		}
		svgStr = fallback;
	}
	needsLegacyText = /<text(?:\s|>)/i.test(svgStr);
	if (needsLegacyText && !textFont) await ensureTextFont();
	await yieldUI();
	if (epoch.value !== loadEpoch) return;
	renderProg.set(0.45, t("p4.prog.map"));
	const parsed = parseScore(svgStr, needsLegacyText);
	allElems = mergeStaffLines(parsed.elems); // 谱线段间有 Verovio 留缝（2D 整页不可见，3D 局部放大断开）→ 同 y 段首尾相连
	staffCount = Math.max(1, new Set(allElems.map((e) => e.staffIdx).filter((i) => i >= 0)).size);
	if (surf.groundWidthAuto) {
		surf.groundWidth = Math.max(2, staffCount * 2);
		rebuildGroundPlane();
		saveSurf();
	}
	scoreH = parsed.natH / PX_PER_UNIT;
	measureStaffSpace(); // 先量谱线间距，再建球轨（球与特效尺寸要用它）
	trackLength = parsed.natW / PX_PER_UNIT;
	readOffsets(); // 第三页「播放 → 首尾留白」为权威：读入 axisLead/axisTail（并回显到面板下落时间）
	syncAxisInputs(); // 顶栏「工具 ▾」的首尾偏移量跟着第三页的值显示（默认从第三页映射）
	syncTermHeights(); // 谱线间距刚量好：把跟随中的首尾高度换算成面板显示的倍数
	// 乐谱底板缩放到谱面实际大小并居中（内部坐标 x∈[0,trackLength], y 居中）
	backplate.scale.set(trackLength, scoreH, 1);
	backplate.position.set(trackLength / 2, 0, -0.02);
	// 演奏打标：识别需要演奏的音符/和弦 + 演奏事件 + 反复记号
	playTargets = extractPlayTargets(allElems);
	playEvents = loadPlayEvents();
	repeatInfo = extractRepeats(xml);
	bindTargetTimes(); // target ↔ MIDI 时间绑定（数量一致按序；否则 x 线性兜底）
	invalidateElemTimeRanges();
	paintRepeatInfo();
	// 相机参数绑定谱宽
	rMin = R_FACTOR_MIN * scoreH * SCORE_SCALE; // scoreH 是内部单位，相机在世界坐标里 → 同乘
	rMax = R_FACTOR_MAX * scoreH * SCORE_SCALE;
	// 有相机存档时保留用户上次的视角高度（钳进本谱合法区间）；没存档才落预设。
	// 无条件重置会把恢复值踩回默认，lumiscore.cam3d 就永远「存得上、读不回」。
	radius = camSaved ? clamp(radius, rMin, rMax) : clamp(CAM_DEFAULT.r, rMin, rMax);
	shell.setTitle(name);
	setInfo(
		() =>
			`${escapeHtml(name)}<br>` +
			escapeHtml(
				t("p4.info.stats", {
					h: scoreH.toFixed(2),
					n: allElems.length,
					len: trackLength.toFixed(1),
				}),
			),
		true,
	);
	document.getElementById("empty")!.hidden = true;
	focusX = CAM_DEFAULT.focus;
	renderProg.set(0.7, t("p4.prog.geom"));
	await yieldUI();
	if (epoch.value !== loadEpoch) return;
	await buildAll(true);
	if (epoch.value !== loadEpoch) return;
	renderProg.set(0.9, t("p4.prog.balls"));
	initBalls(); // 小球轨迹（按轨分组 + 弧线链 + 球池），球初始停第一个音符
	updateBalls(toVisTime(0));
	// 进入本页相机落在谱面开头（x=0）。起点线 startX=首音x−留白，首音前有大段休止时
	// 它会落在谱面中间，不能拿它当初始焦点（用户反馈「进来聚焦中间而不是开头」）。
	focusX = 0;
	applyCam();
	ensureWater(); // 水面（反射，默认关；由悬浮窗开启）
	water?.setCenterX(focusX);
	applyViewCrop();
	renderProg.done(t("p4.prog.ready"));
	queueSpecCommit("score");
	derivedDirty = true;
	// 首屏可交互后再预热字体：用户若马上进入导出/回退渲染，ensureTextFont
	// 会复用同一个 Promise，不会重复下载或解析。
	if (!needsLegacyText) warmTextFonts();
}

function escapeHtml(s: string): string {
	return s.replace(/[&<>"']/g, (c) => {
		switch (c) {
			case "&":
				return "&amp;";
			case "<":
				return "&lt;";
			case ">":
				return "&gt;";
			case '"':
				return "&quot;";
			default:
				return "&#39;";
		}
	});
}

// ── UI ────────────────────────────────────────────────────────
document.getElementById("goImport")!.addEventListener("click", () => {
	goStep(1);
});

// ── 外壳接线：顶栏（含音轨下拉）+ 工具下拉 + 悬浮播放条 ────────
// 相机面板、渲染信息收纳在「工具 ▾」；播放条为共享的一行 13 项组件；
// 音轨面板挂在顶栏「音轨」下拉里（2D / 3D 共享组件，3D 额外显示点亮颜色）。
const camPanelEl = document.getElementById("camPanel")!;
const infoEl = document.getElementById("info")!;

// #info 由本页独占：外壳切语言时会对打开的工具下拉重跑 applyI18n，留着
// data-i18n 会把渲染结果刷回「等待导入乐谱」。首屏词条仍写在 HTML 里（两种
// 语言都能正确首绘），挂载后立刻摘掉绑定，改由这个重画闭包跟随语言。
let repaintInfo: () => void = () => {
	infoEl.textContent = t("p4.info.waiting");
};
infoEl.removeAttribute("data-i18n");
repaintInfo();
/** 写 #info 并记住怎么重画；html=true 时文案里的 {msg} 必须已转义 */
function setInfo(
	paint: () => string,
	asHtml = false,
): void {
	repaintInfo = () => {
		const text = paint();
		if (asHtml) infoEl.innerHTML = text;
		else infoEl.textContent = text;
	};
	repaintInfo();
}

/** 反复区间：数据在 renderScore 里解析，文案随语言重画 */
function paintRepeatInfo(): void {
	const el = document.getElementById("repeatInfo");
	if (!el) return;
	el.textContent = repeatInfo.length
		? t("cam.repeat.list", {
				list: repeatInfo
					.map((r) => `M${r.measure}${r.type === "forward" ? "‖:" : ":‖"}`)
					.join(" "),
			})
		: t("cam.repeat.none");
}

/** 从第三页 lumiscore.links 读用户给路径起的自定义名，按 trackKey 't<N>' 映射到音轨索引 */
function linkPathName(trackIndex: number): string | undefined {
	let raw: string | null = null;
	try {
		raw = sessionStorage.getItem("lumiscore.links");
	} catch {
		return undefined;
	}
	if (!raw) return undefined;
	try {
		const store = JSON.parse(raw) as {
			paths?: { trackKey?: string; name?: string }[];
		};
		const key = `t${trackIndex}`;
		for (const p of store.paths ?? []) {
			if (p.trackKey === key) {
				const n = p.name?.trim();
				return n || undefined;
			}
		}
	} catch {
		/* noop */
	}
	return undefined;
}

/** 从第三页 lumiscore.links 读路径自定义颜色，按 trackKey 't<N>' 映射到音轨索引。
 *  测试台模式不创建（场景冻结：音轨改色/换音色入口全部隐藏）。 */
let trackPanel: TrackPanelHandle | null = null;
if (!BENCH) {
	trackPanel = createTrackPanel({
		getPlayer: () => player,
		showColor: true,
		getColor: (i) => pathColorFor(i, i),
		onColor: (i, hex) => {
			// 音轨面板改色 = 改这条路径的颜色（小球与点亮同时跟着变）
			const next = [...surf.pathColors];
			next[i] = parseInt(hex.slice(1), 16);
			applySurf({ pathColors: next });
		},
		getTrackName: (i) => linkPathName(i),
		onOpenCache: () => shell.openCache(),
	});
	tracksSlot.append(trackPanel.el);
}

// 播放条：测试台模式不建（暂无播放控件，也不加载音色）
let bar: PlayerBarHandle | null = null;
if (!BENCH) {
	bar = createPlayerBar({
		shell,
		storageKey: "lumiscore.float.player",
		getPlayer: () => player,
		togglePlay: () => void togglePlay(),
		// 竖屏底栏 / 超宽侧栏的「场景设置」：面板是贴边抽屉，按钮只管开合
		// （抽屉已经卡在两条栏之间，不需要再抬 z-index 压过它们）
		action: {
			label: () => t("p4.sceneSettings"),
			run: () => {
				const host = document.querySelector<HTMLElement>(".sp-host");
				const win = host?.closest<HTMLElement>(".sh-float");
				if (win) win.hidden = !win.hidden;
			},
		},
		// 进度条使用视觉显示轴，拖动时沿 toVisTime 的反函数回到音频时间。
		seekFrac: (frac) => {
			ballEnded = false;
			camFollowing = camMode === "timeline";
			cameraSeekPending = true;
			clearAllTrailHist();
			const vt = visualStart() + Math.max(0, Math.min(1, frac)) * dispTotal();
			player?.seek(visualToAudio(vt));
		},
		nudge: (delta) => {
			const p0 = player;
			if (!p0) return;
			ballEnded = false;
			camFollowing = camMode === "timeline";
			cameraSeekPending = true;
			clearAllTrailHist();
			p0.seek(clamp(p0.currentTime + delta, audioFloor(), p0.duration));
		},
	});
}

// ── 3D 场景设置悬浮窗（材质/水面/拖尾/轨迹线/视野，按作用对象折叠） ──
function applySurfDiff(next: Partial<SurfSettings>): void {
	const patch: Partial<SurfSettings> = {};
	for (const key of Object.keys(next) as (keyof SurfSettings)[]) {
		if (JSON.stringify(surf[key]) !== JSON.stringify(next[key])) {
			(patch as Record<string, unknown>)[key] = next[key];
		}
	}
	if (!Object.keys(patch).length) return;
	surfaceDirty = true;
	// 预设与面板走同一条拖尾持久化路径；否则启动时旧 TRAIL_KEY 会覆盖
	// 预设里的 surf.trailPct，工程 ZIP 也会保存互相冲突的两份值。
	if (patch.trailPct !== undefined) {
		try { localStorage.setItem(TRAIL_KEY, String(patch.trailPct)); } catch { /* noop */ }
	}
	applySurf(patch);
}
function resetAllSurf(): void {
	const runtime = {
		pathNames: surf.pathNames,
		pathColors: surf.pathColors,
		pathDefaultColors: surf.pathDefaultColors,
		selectedPaths: surf.selectedPaths,
		pathNums: surf.pathNums,
		pathStrs: surf.pathStrs,
	};
	const next = { ...structuredClone(surfDefaults), ...sceneDefaultPatch(), ...runtime };
	window.setTimeout(() => {
		applySurfDiff(next);
		settingsPanel.refresh();
	}, 0);
}
function resetSurfPage(page: string, envTab: string): void {
	const d = structuredClone(surfDefaults);
	const scene = sceneDefaultPatch();
	const patch: Partial<SurfSettings> = {};
	if (page === "score") {
		Object.assign(patch, {
			mat: { ...surf.mat, score: d.mat.score },
			matTune: { ...surf.matTune, score: d.matTune.score },
			selectedObject: "score", scoreGlow: d.scoreGlow, rise: d.rise,
		});
	} else if (page === "fx") {
		Object.assign(patch, {
			fx: d.fx, selectiveBloom: d.selectiveBloom,
			bloomStrength: d.bloomStrength, bloomRadius: d.bloomRadius,
			bloomThreshold: d.bloomThreshold, bloomAutoThreshold: d.bloomAutoThreshold,
		});
	} else if (page === "env") {
		if (envTab === "sky") Object.assign(patch, { brightSky: scene.brightSky, glowSky: scene.glowSky });
		else if (envTab === "ground") Object.assign(patch, {
			mat: { ...surf.mat, ground: scene.mat!.ground },
			matTune: { ...surf.matTune, ground: scene.matTune!.ground },
			brightGround: scene.brightGround, glowGround: scene.glowGround,
			groundWidth: scene.groundWidth, groundWidthAuto: true, groundFade: scene.groundFade,
		});
		else Object.assign(patch, { lighting: scene.lighting });
	} else if (page === "path") {
		Object.assign(patch, {
			trajShape: d.trajShape, jumpHeight: d.jumpHeight,
			termLeadGap: d.termLeadGap, termTailGap: d.termTailGap,
			termLeadHFollow: d.termLeadHFollow, termTailHFollow: d.termTailHFollow,
			termLeadH: d.termLeadH, termTailH: d.termTailH,
			trackLine: d.trackLine, startLine: d.startLine, endLine: d.endLine,
		});
	} else if (page === "trail") {
		Object.assign(patch, { trailPct: d.trailPct });
	} else if (page === "ball") {
		Object.assign(patch, {
			mat: { ...surf.mat, ball: d.mat.ball },
			matTune: { ...surf.matTune, ball: d.matTune.ball },
			ballSize: d.ballSize, brightBall: d.brightBall, glowBall: d.glowBall,
			ballLightIntensity: d.ballLightIntensity,
		});
	} else if (page === "lit") {
		Object.assign(patch, {
			litEnabled: d.litEnabled, litFollowBall: d.litFollowBall, litColor: d.litColor,
			litTie: d.litTie, litSlur: d.litSlur, litFingering: d.litFingering,
			litChordMark: d.litChordMark, litLyric: d.litLyric,
			brightLit: d.brightLit, glowLit: d.glowLit,
		});
	}
	window.setTimeout(() => {
		applySurfDiff(patch);
		settingsPanel.refresh();
	}, 0);
}

// ── 场景预设（数据文件驱动：src/shared/scene-presets/*.json，文件夹有多少展示多少） ──
const PRESET_ACTIVE_KEY = "lumiscore.preset.active.v1";
const PRESET_VALUES_KEY = "lumiscore.preset.values.v1";
const PRESET_USER_KEY = "lumiscore.presets.user.v1";
function runtimeSurfOf(s: SurfSettings): Partial<SurfSettings> {
	return {
		pathNames: s.pathNames,
		pathColors: s.pathColors,
		pathDefaultColors: s.pathDefaultColors,
		selectedPaths: s.selectedPaths,
		pathNums: s.pathNums,
		pathStrs: s.pathStrs,
	};
}
function loadUserPresets(): ScenePreset[] {
	const out: ScenePreset[] = [];
	try {
		const raw = JSON.parse(localStorage.getItem(PRESET_USER_KEY) ?? "[]") as unknown;
		if (Array.isArray(raw)) {
			for (const item of raw) {
				const checked = validatePreset(item, surfDefaults);
				if (checked.preset) out.push(checked.preset);
			}
		}
	} catch {
		/* noop */
	}
	return out;
}
const builtinPresets: ScenePreset[] = loadBuiltinPresets(surfDefaults);
let userPresets: ScenePreset[] = loadUserPresets();
/** 冻结的预设（内置 JSON 标了 frozen:true）：数据与加载逻辑保留，但第五页隐藏且不可选中/应用 */
function allScenePresets(): ScenePreset[] {
	return [...builtinPresets, ...userPresets].filter((p) => !p.frozen);
}
function findScenePreset(id: string | null): ScenePreset | null {
	if (!id) return null;
	return allScenePresets().find((p) => p.id === id) ?? null;
}
function loadPresetMap(key: string): Record<string, Record<string, unknown>> {
	try {
		const raw = JSON.parse(localStorage.getItem(key) ?? "{}") as unknown;
		if (raw && typeof raw === "object" && !Array.isArray(raw))
			return raw as Record<string, Record<string, unknown>>;
	} catch {
		/* noop */
	}
	return {};
}
let activePresetId: string | null = (() => {
	try {
		const id = localStorage.getItem(PRESET_ACTIVE_KEY);
		return id && findScenePreset(id) ? id : null;
	} catch {
		return null;
	}
})();
const presetValues: Record<string, Record<string, unknown>> = loadPresetMap(PRESET_VALUES_KEY);
function savePresetState(): void {
	try {
		if (activePresetId) localStorage.setItem(PRESET_ACTIVE_KEY, activePresetId);
		else localStorage.removeItem(PRESET_ACTIVE_KEY);
		localStorage.setItem(PRESET_VALUES_KEY, JSON.stringify(presetValues));
	} catch {
		/* noop */
	}
}
function sceneThemeAccent(): number {
	return accentHexFor(getAccent(), isDarkTheme());
}
function presetControlValues(preset: ScenePreset): Record<string, unknown> {
	const saved = presetValues[preset.id] ?? {};
	const out: Record<string, unknown> = { ...defaultControlValues(preset) };
	for (const c of preset.controls) {
		const v = saved[c.id];
		if (v === undefined) continue;
		if (c.type === "slider") {
			if (typeof v === "number" && Number.isFinite(v))
				out[c.id] = Math.max(c.min, Math.min(c.max, v));
		} else if (c.type === "toggle") {
			if (typeof v === "boolean") out[c.id] = v;
		} else if (v && typeof v === "object") {
			out[c.id] = v;
		}
	}
	return out;
}
function buildPresetSurf(preset: ScenePreset, values: Record<string, unknown>): SurfSettings {
	return resolvePresetSurf(preset, {
		template: surfDefaults,
		runtime: runtimeSurfOf(surf),
		controlValues: values,
		themeAccent: sceneThemeAccent(),
	});
}
function applyPresetSurfFull(next: SurfSettings): void {
	// 两段应用：先 sceneTheme/theme 让主题派生跑完，再应用其余（预设里显式的 mat/lighting 颜色胜出）
	const { sceneTheme, theme, mat, matTune, lighting, ...rest } = next;
	applySurfDiff({ sceneTheme, theme } as Partial<SurfSettings>);
	applySurfDiff({ ...rest, mat, matTune, lighting } as Partial<SurfSettings>);
}
function applyScenePreset(id: string | null): void {
	const preset = findScenePreset(id);
	if (!preset) {
		activePresetId = null;
		savePresetState();
		settingsPanel.refresh();
		return;
	}
	activePresetId = preset.id;
	const values = presetControlValues(preset);
	presetValues[preset.id] = values;
	savePresetState();
	applyPresetSurfFull(buildPresetSurf(preset, values));
	settingsPanel.refresh();
}
function updateScenePresetControl(controlId: string, value: unknown): void {
	const preset = findScenePreset(activePresetId);
	if (!preset) return;
	const values = presetControlValues(preset);
	values[controlId] = value;
	presetValues[preset.id] = values;
	savePresetState();
	const next = buildPresetSurf(preset, values);
	applySurfDiff(diffSurfPatch(surf, next));
}
function importScenePresetText(text: string): { ok: boolean; errors: string[]; name?: string } {
	let raw: unknown;
	try {
		raw = JSON.parse(text) as unknown;
	} catch (err) {
		return {
			ok: false,
			errors: [`JSON 解析失败：${err instanceof Error ? err.message : String(err)}`],
		};
	}
	const checked = validatePreset(raw, surfDefaults);
	if (!checked.preset) {
		return {
			ok: false,
			errors: checked.errors.length ? checked.errors : [t("sp.presetBar.importFail")],
		};
	}
	// 用户导入的预设永远是自定义：去掉数据里的 frozen 标记，避免误带入冻结状态
	const { frozen: _ignoredFrozen, ...imported } = checked.preset;
	let preset: ScenePreset = imported;
	if (findScenePreset(preset.id)) {
		let n = 2;
		const base = preset.id;
		while (findScenePreset(`${base}-${n}`)) n++;
		preset = { ...preset, id: `${base}-${n}` };
	}
	userPresets = [...userPresets, preset];
	let storageWarning = false;
	try {
		localStorage.setItem(PRESET_USER_KEY, JSON.stringify(userPresets));
	} catch {
		storageWarning = true;
	}
	applyScenePreset(preset.id);
	return {
		ok: true,
		errors: storageWarning ? [t("sp.presetBar.saveFailed")] : [],
		name: preset.name,
	};
}
function exportScenePreset(): void {
	const active = findScenePreset(activePresetId);
	let meta: {
		id: string;
		name: string;
		nameEn?: string;
		note?: string;
		noteEn?: string;
		swatch?: string[];
	};
	let controls: PresetControl[] = [];
	if (active) {
		const values = presetControlValues(active);
		meta = { id: active.id, name: active.name };
		if (active.nameEn) meta.nameEn = active.nameEn;
		if (active.note) meta.note = active.note;
		if (active.noteEn) meta.noteEn = active.noteEn;
		if (active.swatch) meta.swatch = active.swatch;
		controls = active.controls.map((c) => {
			const v = values[c.id];
			if (c.type === "slider" && typeof v === "number") return { ...c, default: v };
			if (c.type === "toggle" && typeof v === "boolean") return { ...c, default: v };
			if (c.type === "color" && v && typeof v === "object")
				return { ...c, default: v as PresetColorValue };
			return c;
		});
	} else {
		const now = new Date();
		const pad = (n: number): string => String(n).padStart(2, "0");
		meta = {
			id: `custom-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`,
			name: getLocale().startsWith("zh") ? "我的场景" : "My scene",
		};
	}
	const preset = presetFromSurf(surf, meta, controls);
	const blob = new Blob([serializePreset(preset)], { type: "application/json" });
	const url = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = url;
	a.download = `${preset.id}.json`;
	document.body.append(a);
	a.click();
	a.remove();
	window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}
const scenePresetPanelApi: ScenePresetPanelApi = {
	list: () => allScenePresets(),
	activeId: () => activePresetId,
	values: () => {
		const preset = findScenePreset(activePresetId);
		return preset ? presetControlValues(preset) : {};
	},
	themeAccent: () => sceneThemeAccent(),
	onSelect: (id) => applyScenePreset(id),
	onControl: (controlId, value) => updateScenePresetControl(controlId, value),
	onCommit: () => settingsPanel.refresh(),
	onImport: (text) => importScenePresetText(text),
	onExport: () => exportScenePreset(),
};

// 测试台模式：不建面板，用同形状桩占位（panelHandle?.syncDerived() 等调用点照常通过）
const settingsPanel: SettingsPanelHandle = BENCH
	? { el: document.createElement("div"), refresh: () => {}, syncDerived: () => {}, syncPerf: () => {}, setPerfVisible: () => {} }
	: createSettingsPanel(surf, (patch) => {
			surfaceDirty = true;
			if (patch.trailPct !== undefined) {
				try {
					localStorage.setItem(TRAIL_KEY, String(patch.trailPct));
				} catch {
					/* noop */
				}
			}
			applySurf(patch); // 落盘在 applySurf 里统一做（saveSurf）
		}, () => shell.openCache("texture"), () => player?.playing === true, shell, resetAllSurf, resetSurfPage, scenePresetPanelApi);
panelHandle = settingsPanel;
// 竖屏（底栏）与超宽（侧栏）两种收纳态：设置面板当贴边抽屉用，默认收起，
// 由「场景设置」按钮就地展开。回到横屏/中窄那两档时把它放回来——
// 那两档底栏按钮是隐藏的，不收回来就没有任何入口了（用户自己 × 关掉的不管）。
const spWin = document
	.querySelector<HTMLElement>(".sp-host")
	?.closest<HTMLElement>(".sh-float");
const isDrawerLayout = (): boolean => getEffectiveLayout() !== "topbar";
let stowedByBand = false;
/** 图钉钉住 = 常驻：既不随档位收摊，也不因回到画面操作而折叠 */
const panelPinned = (): boolean => spWin?.dataset.pinned === "true";
function syncPanelStow(): void {
	if (!spWin || panelPinned()) return;
	if (isDrawerLayout()) {
		if (!spWin.hidden) {
			spWin.hidden = true;
			stowedByBand = true;
		}
	} else if (stowedByBand) {
		spWin.hidden = false;
		stowedByBand = false;
	}
}
syncPanelStow();
window.addEventListener("resize", syncPanelStow);
window.addEventListener("lumi:layout-mode", syncPanelStow);
// 抽屉态下没钉住：手一回到画布上就把抽屉折起来（悬浮窗那两档不掺和）
container.addEventListener("pointerdown", () => {
	if (!spWin || spWin.hidden || panelPinned()) return;
	if (!isDrawerLayout()) return;
	spWin.hidden = true;
});

// 超宽屏那一段没有顶栏底栏，标题行与控件条是无背板直接压在画面上，
// 按画面实际亮度换前景色（星空黑→浅字，白底谱面→深字）
const contrast = createContrastProbe(() => renderer.domElement);

const buildTools = (): ShellTool[] => [
	{ id: "cam", label: t("p4.camera"), node: camPanelEl },
	{ id: "resetCam", label: t("p4.resetCam"), run: resetCam },
	{ id: "info", label: t("p4.info"), node: infoEl },
];

// 外壳已在文件开头挂载（先于 WebGL 初始化），这里补上页面专属工具
shell.setTools(buildTools());

applyI18n(document.body);
const syncShellTheme = (): void => {
	if (!themeResolved) return;
	const dark = isDarkTheme();
	if (surf.sceneTheme === "auto") {
		const accent = sceneAccentHex();
		if (dark !== lastShellDark) {
			const oldDefaults = lastShellDark
				? { ground: 0.2, sky: 0, skyGlow: 0 }
				: { ground: 0.7, sky: 0.5, skyGlow: 0.05 };
			if (
				Math.abs(surf.brightGround - oldDefaults.ground) < 1e-6 &&
				Math.abs(surf.brightSky - oldDefaults.sky) < 1e-6 &&
				Math.abs(surf.glowSky - oldDefaults.skyGlow) < 1e-6
			) {
				surf.brightGround = dark ? 0.2 : 0.7;
				surf.brightSky = dark ? 0 : 0.5;
				surf.glowSky = dark ? 0 : 0.05;
				const gm = bgGroundMat as THREE.MeshStandardMaterial;
				gm.emissiveIntensity = surf.brightGround;
				const bm = backplate.material as THREE.MeshStandardMaterial;
				bm.emissiveIntensity = surf.brightGround;
			}
		}
		lastShellDark = dark;
		surf.mat.ground = { ...surf.mat.ground, color: accent };
		surf.lighting = { ...surf.lighting, ambientColor: accent };
		updateObjectMaterialParams("ground");
		applyLighting();
		applyBloomSurf();
		saveSurf();
	}
	applyLitTheme(surf.theme);
	queueSpecCommit("theme");
};
new MutationObserver(syncShellTheme).observe(document.documentElement, {
	attributes: true,
	attributeFilter: ["data-theme", "data-accent"],
});
onLocaleChange(() => {
	applyI18n(document.body);
	shell.setTools(buildTools());
	// 自绘下拉的选项与 aria-label 是建控件时写死的，applyI18n 扫不到
	camModePick.setOptions(camModeOptions());
	camModePick.el.setAttribute("aria-label", t("cam.mode"));
	repaintInfo();
	paintRepeatInfo();
	// 路径名是按序号生成的，切语言得重译。只更新 ColorBus 的登记名、不 publish：
	// 广播会把「跟随」订阅者的回调再跑一遍，等于白重设一次材质。
	surf.pathNames = surf.pathNames.map((_, i) => t("sp.pathN", { n: i + 1 }));
	surf.pathNames.forEach((name, i) => {
		ColorBus.register(`path.${i}`, name, pathColorFor(i, i));
	});
	// 面板自己的语言监听先跑，那会儿路径名还是旧语言，这里补一次重画
	settingsPanel.refresh();
});

function resize(): void {
	renderDirty = true;
	const w = container.clientWidth;
	const h = container.clientHeight;
	if (w <= 0 || h <= 0) return;
	if (exportHold || previewHold || frameGraph.isLocked) {
		pendingSize = { w, h };
		return;
	}
	pendingSize = null;
	camera.aspect = w / h;
	updateSceneProjection(camera, effectiveProjection(), radius);
	frameGraph.setSize(w, h);
	bloom.setSize(w, h);
	trailResolution.set(w, h); // meshline 材质分辨率（线宽像素换算依赖它）
}
window.addEventListener("resize", resize);
// 从后台切回前台：节流期间的贴图/时钟/上下文都可能已经不一致，补扫一次
document.addEventListener("visibilitychange", () => {
	if (document.visibilityState === "visible") {
		lastRenderAt = 0;
		renderFps = 0;
		patrol("visible");
		relightToCurrent(); // 后台 rAF 节流期间可能累积残余点亮，切回时按当前位置重点亮
	}
});
// 顶栏/侧栏内缩（--sh-canvas-top / --sh-side-inset）变化时容器尺寸跟着变，
// 不一定伴随 window resize，用 ResizeObserver 保证渲染器始终贴合可视区
new ResizeObserver(() => resize()).observe(container);

// 视觉播放位置（秒）。播放中直接锁相 AudioContext 时钟（p.currentTime，与
// Tone.Transport 发声调度同源），墙钟只在结束飞行/暂停回显时兜底——不做墙钟
// 累加 + 漂移硬校正：双时钟斜率差会周期性触发「画面抖一下矫正」。
let visTime = 0; // 视觉播放位置（秒）
	let lastDriveT = -1; // 上一帧驱动给焦点/点亮的时间（非播放时仅在进度变化时驱动，避免抢手动相机）
	let lastCameraFrameAt = 0;
	/** 用户显式拖进度/进退：下一帧吸附；普通暂停的最后一帧不算 seek。 */
	let cameraSeekPending = false;

let lastAudioT = 0; // 上一帧的音频时钟读数（全站唯一时钟：平滑/水面/结束飞行增量全用它）
/** 上一次 animate 真正跑起来的墙钟时刻（ms）：修复页签用它判断画面是不是冻住了 */
let lastFrameAt = 0;
let lastThrSyncAt = 0; // 上一次量发光缓冲峰值的时刻（peakLuma 不逐帧跑，见 animate）
let lastShadowAt = 0;
let lastShadowFocus = -Infinity;
let rafId = 0;
let lastRenderAt = 0;
let renderFps = 0;
let lastPerfUiAt = 0;

// ── 自适应 DPR：低帧率下逐档降像素比换流畅度 ──────────────────
// 第五页播放中实测 5-10 FPS（1657×1065 @1.5），主凶是填充率与每帧 GPU 同步读回。
// 这里用独立帧时长采样环（不碰 DIAG-TEMP 的 __perfRing，那个定位后会清理），每 2s
// 评估一次平均帧时长：>40ms 下调一档、<20ms 且未到上限上调一档；档位 [1.5, 1.25, 1.0]，
// 上限 = min(devicePixelRatio, 1.5)。cpu 软渲染固定 1 不参与（createRenderer 里已定 1）。
const DPR_STEPS = [1.5, 1.25, 1.0];
const dprFrameRing: number[] = [];
let lastDprEvalAt = 0;

/** 当前允许的 DPR 上限（cpu 固定 1） */
function dprCeil(): number {
	return surf.device === "cpu" ? 1 : Math.min(window.devicePixelRatio, getDevicePolicy().maxDpr);
}
/** 取渲染器当前像素比在档位表里最近的下标（浮点容差，重建渲染器后自愈） */
function dprStepOf(v: number): number {
	let best = 0;
	for (let i = 0; i < DPR_STEPS.length; i++) {
		if (Math.abs(DPR_STEPS[i]! - v) < Math.abs(DPR_STEPS[best]! - v)) best = i;
	}
	return best;
}
/** 按平均帧时长把像素比往上/下一档；改完调 resize() 复用已有的 setSize + bloom.setSize */
function evalAdaptiveDpr(avgFrameMs: number): void {
	const cur = renderer.getPixelRatio();
	let idx = dprStepOf(cur);
	if (avgFrameMs > 40) {
		idx = Math.min(idx + 1, DPR_STEPS.length - 1); // 下调（值变小、下标变大），不低于 1.0
	} else if (avgFrameMs < 20 && cur < dprCeil() - 1e-6) {
		idx = Math.max(idx - 1, 0); // 上调（值变大、下标变小）
	} else {
		return;
	}
	const target = DPR_STEPS[idx]!;
	// 上限夹回：系统缩放变化 / 重建渲染器后，目标不允许超过 min(dpr, 1.5)
	const capped = Math.min(target, dprCeil());
	if (Math.abs(capped - cur) < 1e-6) return;
	renderer.setPixelRatio(capped);
	resize();
}
/** rAF 链断掉时的手动重挂：先取消还在排的那一帧，保证永远只有一条循环 */
function ensureLoop(): void {
	cancelAnimationFrame(rafId);
	rafId = requestAnimationFrame(animate);
}
function animate(): void {
	rafId = requestAnimationFrame(animate);
	lastFrameAt = performance.now();
	if (exportHold || previewHold || renderer.getContext().isContextLost()) return;
	frameScope.begin("preview");
	try {
		updateAndRenderFrame();
	} catch (error) {
		frameScope.abort(error instanceof Error ? error.message : String(error));
		console.error("[渲染] 预览帧失败", error);
	} finally {
		frameScope.end();
	}
}

function updateAndRenderFrame(): void {
	flushLegacySpec();
	const frameNow = performance.now();
	const frameDt = lastCameraFrameAt > 0 ? Math.max(0, Math.min(0.25, (frameNow - lastCameraFrameAt) / 1000)) : 1 / 60;
	lastCameraFrameAt = frameNow;
	const nowA = audioClockNow();
	lastAudioT = nowA;

	const p = player;
	const dur = p?.duration ?? 0;
	const playing = p?.playing === true;

	// 结束态下用户拖进度条 / 点 ±10s 回看（currentTime 离开结尾）→ 退出结束态，
	// 否则 visTime 每帧被强行拉回终点，无法回看（只有重新播放才会清 ballEnded）。
	if (ballEnded && p && dur > 0 && p.currentTime < dur - 0.05) {
		ballEnded = false;
		clearAllTrailHist();
	}

	if (ballEnded) {
		const tailElapsed = Math.max(0, nowA - ballEndAudioClock) * playbackEngine.speed;
		visTime = Math.min(visualEnd(), Math.max(visualMusicEnd(), toVisTime(player?.duration ?? 0)) + tailElapsed);
	} else if (playing) {
		// 视觉时间直接锁相播放器音频时钟（p.currentTime 与 Tone.Transport 调度同源）：
		// 球/镜头/点亮永远与发声进度一致（含变速 speed）。此前用墙钟 dt 累加 + err 阈值
		// 硬校正的双时钟方案，会因 AudioContext 与墙钟的斜率漂移而周期性触发
		// 「画面抖一下矫正」且球速阶段性偏离音频——正是用户反馈的抖动根因。
		// 真 seek（拖进度条/±10s）的大位移由下方 jumpTh 平滑切换兜底，无需 err 硬对齐。
		// toVisTime 只叠加用户显式音画偏移，MIDI 事件时间戳不再被二次改写。
		visTime = toVisTime(p.currentTime);
	} else {
		// 暂停 / 未播放：跟随播放器位置（拖进度条、进退 10s 均经 player.seek 改 currentTime）
		visTime = toVisTime(p ? p.currentTime : 0);
	}

	const changed = Math.abs(visTime - lastDriveT) > 1e-6;
	const timeJump = Math.abs(visTime - lastDriveT) > 0.35;
	const tailActive = ballEnded && visTime < visualEnd() - 1e-4;
	// 暂停但相机仍在死区外缓动时继续刷新；接近目标后由平滑函数自然停住。
	const cameraSettling = camFollowing && camMode === "timeline" && Math.abs(lastCameraTargetX - camAnchorX) > camToleranceInternal() + 0.0002;
	// 暂停且画面没有变化时不再跑球段、点亮、拖尾、水面与 Bloom；设置/相机/尺寸
	// 变更会把 renderDirty 置真，因此只省掉真正静止的帧，不牺牲交互响应。
	if (p && !playing && !tailActive && !changed && !renderDirty && !cameraSettling && !cameraSeekPending) {
		lastRenderAt = 0;
		return;
	}
	renderDirty = false;

	const spec = editor!.spec;
	const derived = ensureDerivedScore(spec);
	const logicalFrame = Math.round((visTime - derived.visualStart) * 60);
	const state = deterministicKernel.deriveAt(spec, derived, logicalFrame, spec.seed);
	lastSceneState = state;
	renderOnce(state, spec, derived, false, {
		dt: frameDt,
		snap: timeJump || lastDriveT < 0 || cameraSeekPending,
	});
	cameraSeekPending = false;
	lastDriveT = visTime;
	// 帧率限制只跳过 GPU 渲染：音频时钟、动画状态、相机和特效仍每个 rAF 更新。
	const minFrameMs = effectiveSurf().fpsLimit > 0 ? 1000 / effectiveSurf().fpsLimit : 0;
	const shouldRender = minFrameMs <= 0 || lastRenderAt === 0 || lastFrameAt - lastRenderAt >= minFrameMs - 1;
	if (!shouldRender) return;
	if (lastRenderAt > 0) {
		const instant = 1000 / Math.max(1, lastFrameAt - lastRenderAt);
		renderFps = renderFps > 0 ? renderFps * 0.85 + instant * 0.15 : instant;
	}
	lastRenderAt = lastFrameAt;
	if (surf.renderMode === "toon") {
		try {
			toonMaterials.begin(scene, surf.toonLevels ?? 3);
			camera.layers.set(0);
			renderer.render(scene, camera);
		} finally {
			toonMaterials.restore(scene);
		}
	} else {
		bloom.renderFrame();
	}
	contrast.sample(); // 与 render 同帧读亮度，隔帧读到的会是空缓冲
	renderDirty = false;
	// 自适应 DPR：每帧记录墙钟时间戳，每 2s 用平均帧时长评估一次（见 evalAdaptiveDpr）
	dprFrameRing.push(lastFrameAt);
	if (dprFrameRing.length > 180) dprFrameRing.shift();
	if (lastFrameAt - lastDprEvalAt >= 2000) {
		lastDprEvalAt = lastFrameAt;
		if (dprFrameRing.length >= 3) {
			let sum = 0;
			for (let i = 1; i < dprFrameRing.length; i++)
				sum += dprFrameRing[i]! - dprFrameRing[i - 1]!;
			evalAdaptiveDpr(sum / (dprFrameRing.length - 1));
		}
	}
	// DIAG-TEMP 性能/相机采样（定位后删除）
	__perfRing.t.push(lastFrameAt);
	__perfRing.fx.push(focusX);
	if (__perfRing.t.length > 240) {
		__perfRing.t.shift();
		__perfRing.fx.shift();
	}
	if (lastFrameAt - lastPerfUiAt >= 250) {
		lastPerfUiAt = lastFrameAt;
		if (surf.showFps) settingsPanel.syncPerf(renderFps);
		window.dispatchEvent(new CustomEvent<number>('lumi:fps', { detail: renderFps }));
	}
}
// DIAG-TEMP 性能/相机采样环（animate 首帧同步调用会先于本行之后声明，必须提前，定位后删除）
const __perfRing = { t: [] as number[], fx: [] as number[] };
animate();
// DIAG-TEMP 性能/相机诊断钩子（浏览器实测用，定位后删除）
;(globalThis as unknown as { __perfDebug?: () => string }).__perfDebug = () => {
	const info = renderer.info.render;
	let fps = 0;
	let maxFxJump = 0;
	const ring = __perfRing;
	if (ring.t.length > 2) {
		fps = (ring.t.length - 1) / ((ring.t[ring.t.length - 1]! - ring.t[0]!) / 1000);
		for (let i = 1; i < ring.fx.length; i++)
			maxFxJump = Math.max(maxFxJump, Math.abs(ring.fx[i]! - ring.fx[i - 1]!));
	}
	const ballScreen = followBallRef
		? new THREE.Vector3(followBallRef.position.x * SCORE_SCALE, followBallRef.position.z * SCORE_SCALE, -followBallRef.position.y * SCORE_SCALE).project(camera)
		: null;
	return JSON.stringify({
		fps: +fps.toFixed(1),
		calls: info.calls,
		tris: info.triangles,
		focusX: +focusX.toFixed(3),
		focusY: +focusY.toFixed(3),
		camOffset: +camCenterOffset.toFixed(3),
		camOffsetY: +camCenterOffsetY.toFixed(3),
		camGroundOffset: [+(camOffsetXInternal() * SCORE_SCALE).toFixed(3), +(camOffsetYInternal() * SCORE_SCALE).toFixed(3)],
		camRadius: +radius.toFixed(3),
		ballScreen: ballScreen ? [+ballScreen.x.toFixed(4), +ballScreen.y.toFixed(4)] : null,
		camAnchorX: +camAnchorX.toFixed(3),
		kernelFocusX: lastSceneState ? +lastSceneState.camera.focusX.toFixed(3) : null,
		camSmooth: +camFollowSmooth.toFixed(2),
		camTol: +camCenterTol.toFixed(2),
		followX: followBallRef ? +followBallRef.position.x.toFixed(3) : null,
		followKind: followBallRef?.userData.segKind ?? null,
		camTarget: followBallRef ? +followBallRef.position.x.toFixed(3) : null,
		edgeBalls: ballTracks.flatMap((bt) => bt.pool.filter((b) => b.userData.active && b.userData.segKind === "edge").map((b) => +b.position.x.toFixed(3))),
		maxFxJump: +maxFxJump.toFixed(4),
		dpr: renderer.getPixelRatio(),
		px: [renderer.domElement.width, renderer.domElement.height],
		tracks: ballTracks.length,
		noteMeshes: targetMeshes.size,
		litCount,
		following: camFollowing,
		activeBalls: ballTracks.reduce((n, bt) => n + bt.pool.filter((b) => b.userData.active).length, 0),
		splitBalls: ballTracks.filter((bt) => bt.split?.splitBall.visible).length,
		splitLights: ballTracks.filter((bt) => bt.splitLight.visible).length,
		ballHalos: ballTracks.reduce((n, bt) => n + bt.pool.filter((b) => b.visible && (b.userData.halo as THREE.Sprite | undefined)?.visible).length + (bt.split?.splitBall.visible && (bt.split.splitBall.userData.halo as THREE.Sprite | undefined)?.visible ? 1 : 0), 0),
		bloomBallSources: glowMatsOf("ball").length,
		impactRings: ringPool.filter((r) => r.mesh.visible).length,
		ringPositions: ringPool.filter((r) => r.mesh.visible).map((r) => ({ x: +r.mesh.position.x.toFixed(3), y: +r.mesh.position.y.toFixed(3), target: r.targetIdx })),
		sparksActive: sparkPoints.visible,
		visTime: +visTime.toFixed(3),
		playerPlaying: player?.playing ?? false,
		engineState: playbackEngine.state,
		audioTime: +visualToAudio(visTime).toFixed(3),
		scoreTime: +visualToScoreTime(visTime).toFixed(3),
		visualStart: +visualStart().toFixed(3),
		visualEnd: +visualEnd().toFixed(3),
		ballTailEnd: +ballTailEnd.toFixed(3),
		progress: +(dispTotal() > 0 ? toDisp(visTime) / dispTotal() : 0).toFixed(4),
		duration: +(player?.duration ?? 0).toFixed(3),
		lead: +axisLead.toFixed(3),
		tail: +axisTail.toFixed(3),
	});
};
const deterministicDebug = globalThis as unknown as Record<string, unknown>;
deterministicDebug.__kernelSeek = (frame: number) => {
	flushLegacySpec();
	const spec = editor!.spec;
	const derived = ensureDerivedScore(spec);
	frameScope.begin("kernel-seek", frame);
	try {
		const state = deterministicKernel.deriveAt(spec, derived, frame, spec.seed);
		const hash = hashSceneState(state);
		renderOnce(state, spec, derived);
		lastFrameHash = hash;
		return {
			frame, hash, balls: state.balls.length, trails: state.trails.length,
			trailCounts: state.trails.map(t => t.count).filter(n => n > 0),
			visibleTrailMeshes: trailGroup.children.filter(o => o.visible).length,
			trailDrawRanges: trailGroup.children.filter(o => o.visible).map(o => (o as THREE.Mesh).geometry?.drawRange.count),
			opacities: {
				balls: ballGroup.children.filter(o => o.visible && o.userData.kind === "ball").map(o => ((o as THREE.Mesh).material as THREE.MeshStandardMaterial).opacity),
				trails: trailGroup.children.filter(o => o.visible).map(o => ((o as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity),
			},
		};
	} catch (error) {
		frameScope.abort(error instanceof Error ? error.message : String(error));
		throw error;
	} finally {
		frameScope.end();
	}
};
deterministicDebug.__diagFrameHash = (frame?: number) => {
	if (frame === undefined) {
		if (!lastSceneState) return lastFrameHash;
		lastFrameHash = hashSceneState(lastSceneState);
		return lastFrameHash;
	}
	const spec = editor!.spec;
	const derived = ensureDerivedScore(spec);
	return hashSceneState(deterministicKernel.deriveAt(spec, derived, frame, spec.seed));
};
deterministicDebug.__debugExportFrame = (frame: number, fps = 30) => {
	flushLegacySpec();
	const spec = editor!.frozenSnapshot();
	const derived = ensureDerivedScore(spec);
	renderExportFrame(frame, fps, spec, derived);
	return { frame, fps, hash: lastSceneState ? hashSceneState(lastSceneState) : lastFrameHash, image: renderer.domElement.toDataURL("image/png") };
};
deterministicDebug.__abRun = (count = 120, fps = 30) => {
	const spec = editor!.spec;
	const derived = ensureDerivedScore(spec);
	const sequential = new DeterministicKernel();
	const seeking = new DeterministicKernel();
	const baseline: SceneState[] = [];
	for (let i = 0; i < count; i++)
		baseline.push(sequential.deriveAt(spec, derived, exportFrameToLogical(i, fps), spec.seed));
	for (let i = count - 1; i >= 0; i--) {
		const direct = seeking.deriveAt(spec, derived, exportFrameToLogical(i, fps), spec.seed);
		const diff = compareSceneStates(baseline[i], direct);
		if (!diff.equal) return { ok: false, frame: i, ...diff };
	}
	return { ok: true, frames: count, fps };
};
deterministicDebug.__diagInvariants = () => ({
	glError: renderer.getContext().getError(),
	contextLost: renderer.getContext().isContextLost(),
	frameActive: frameScope.inFrame,
	passActive: frameGraph.hasActivePass(),
	graphLocked: frameGraph.isLocked,
	editorLocked: editor!.locked,
	renderDirty,
	exportHold,
	previewHold,
	ballEnded,
	rafId,
	lastDriveT,
	visTime,
	pendingSpecLabel,
	specCommitRaf,
	renderCalls: renderer.info.render.calls,
	deferredDisposals: deferredDisposer.pending,
	resources: resourceTable.size,
	bloomHandleLive: resourceTable.resolve(bloomHandle) === bloom,
	waterHandleLive: waterHandle ? resourceTable.resolve(waterHandle) === water?.mesh : true,
	epoch: epoch.value,
	world: epoch.world,
	frameHash: lastSceneState ? hashSceneState(lastSceneState) : lastFrameHash,
	background: scene.background instanceof THREE.Color ? scene.background.getHexString() : null,
	camera: {
		position: camera.position.toArray(),
		quaternion: camera.quaternion.toArray(),
		aspect: camera.aspect,
		layers: camera.layers.mask,
		projection: camera.projectionMatrix.elements,
		view: camera.view ? { ...camera.view } : null,
	},
	ink: {
		color: inkMat.color.getHexString(),
		emissive: inkMat.emissive.getHexString(),
		intensity: inkMat.emissiveIntensity,
	},
	visibleStage: stage.children.filter((child) => child.visible).length,
	bloom: bloom.params(),
	drawingBuffer: [renderer.domElement.width, renderer.domElement.height],
	targets: frameGraph.allTargets().map((target) => ({
		name: target.texture.name,
		width: target.width,
		height: target.height,
		type: target.texture.type,
		colorSpace: target.texture.colorSpace,
		depth: target.depthBuffer,
		samples: target.samples,
	})),
	memory: { ...renderer.info.memory },
});
deterministicDebug.__diagRecordingCycle = (frame = 60) => {
	flushLegacySpec();
	const spec = editor!.frozenSnapshot();
	const derived = ensureDerivedScore(spec);
	const before = [renderer.domElement.width, renderer.domElement.height];
	const snapshot = PreviewSnapshot.capture(renderer, camera, bloom, water);
	const recording = new RecordingController(editor!, frameGraph);
	const oldStyle = container.style.cssText;
	renderer.setPixelRatio(1);
	recording.prewarm(320, 180);
	exportHold = true;
	let lockedSize: number[] = [];
	try {
		bloom.setSize(320, 180);
		camera.aspect = 320 / 180;
		updateSceneProjection(camera, effectiveProjection(), radius);
		container.style.width = "123px";
		window.dispatchEvent(new Event("resize"));
		lockedSize = [renderer.domElement.width, renderer.domElement.height];
		recording.startCapture();
		renderExportFrame(frame, 30, spec, derived);
		recording.startFlush();
	} finally {
		exportHold = false;
		container.style.cssText = oldStyle;
		recording.finish();
		snapshot.restore();
		resize();
	}
	return {
		before,
		lockedSize,
		after: [renderer.domElement.width, renderer.domElement.height],
		invariants: (deterministicDebug.__diagInvariants as () => unknown)(),
	};
};

// DIAG-TEMP 画面亮度采样（renderFrame 后同帧 readPixels 有效）
const __diagG = globalThis as unknown as {
	__diagReadFrame?: () => void;
	__diagFrameLum?: Record<string, unknown>;
	__diagNoteLum?: { inLum: number[]; outLum: number[] };
};
__diagG.__diagFrameLum = {};
__diagG.__diagReadFrame = () => {
	try {
		const gl = renderer.getContext() as WebGL2RenderingContext;
		const cw = renderer.domElement.width;
		const ch = renderer.domElement.height;
		const rw = 80,
			rh = 80;
		const readAvg = (x: number, y: number, w = rw, h = rh): number => {
			x = Math.max(0, Math.min(cw - w, Math.floor(x)));
			y = Math.max(0, Math.min(ch - h, Math.floor(y)));
			const buf = new Uint8Array(w * h * 4);
			gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
			let s = 0;
			for (let i = 0; i < buf.length; i += 4)
				s += ((buf[i] ?? 0) + (buf[i + 1] ?? 0) + (buf[i + 2] ?? 0)) / 3;
			return s / (w * h);
		};
		const cx = cw / 2,
			cy = ch / 2;
		const r = Math.max(0.5, surf.viewRadius);
		const projPx = (ix: number): number => {
			const v = new THREE.Vector3(ix * SCORE_SCALE, 0, 0).project(camera);
			return (v.x * 0.5 + 0.5) * cw;
		};
		const scanN = 24;
		const scan: number[] = [];
		for (let k = 0; k < scanN; k++) {
			const x = ((k + 0.5) / scanN) * cw;
			scan.push(+readAvg(x - rw / 2, cy - rh / 2).toFixed(1));
		}
		__diagG.__diagFrameLum = {
			center: readAvg(cx - rw / 2, cy - rh / 2),
			left: readAvg(10, cy - rh / 2),
			right: readAvg(cw - rw - 10, cy - rh / 2),
			top: readAvg(cx - rw / 2, ch - rh - 10),
			bottom: readAvg(cx - rw / 2, 10),
			scan,
			focusPx: +projPx(focusX).toFixed(0),
			loPx: +projPx(focusX - r).toFixed(0),
			hiPx: +projPx(focusX + r).toFixed(0),
			cw,
			ch,
		};
		// DIAG-TEMP 符头屏幕亮度采样（同帧 readPixels 有效），定位后删除
		const inLum: number[] = [], outLum: number[] = [];
		const lo2 = focusX - r, hi2 = focusX + r;
		const vp = new THREE.Vector3();
		for (let i = 0; i < litCount; i++) {
			const list = targetMeshes.get(i);
			if (!list || !list.length) continue;
			const m = list[0]!;
			const wx = m.userData.worldX0 ?? m.userData.worldX ?? m.position.x;
			m.getWorldPosition(vp);
			vp.project(camera);
			if (vp.z >= 1) continue;
			const sx = (vp.x * 0.5 + 0.5) * cw;
			const sy = (vp.y * 0.5 + 0.5) * ch;
			const lum = readAvg(sx - 12, sy - 12, 24, 24);
			if (wx >= lo2 && wx <= hi2) inLum.push(lum);
			else outLum.push(lum);
		}
		__diagG.__diagNoteLum = { inLum, outLum };
	} catch {
		/* ignore */
	}
};

// DIAG-TEMP 视野内/外符头光效诊断：定位"视野内被压暗"根因，定位后删除
(globalThis as { __diagLit?: () => unknown }).__diagLit = () => {
	const r = Math.max(0.5, surf.viewRadius);
	const lo = focusX - r;
	const hi = focusX + r;
	const buckets: { d: number; n: number; ei: number; vis: number; glow: number }[] = [];
	for (let b = 0; b < 8; b++) buckets.push({ d: b, n: 0, ei: 0, vis: 0, glow: 0 });
	let inViewLit = 0, outViewLit = 0, inViewEi = 0, outViewEi = 0;
	for (let i = 0; i < litCount; i++) {
		const meshes = targetMeshes.get(i);
		if (!meshes || !meshes.length) continue;
		const m = meshes[0]!;
		const wx =
			(m.userData.worldX0 as number | undefined) ??
			(m.userData.worldX as number | undefined) ??
			m.position.x;
		const mm = m.material as THREE.MeshStandardMaterial;
		const ei = mm.emissiveIntensity ?? 0;
		const dist = Math.abs(wx - focusX) / Math.max(0.5, r);
		const bi = Math.min(7, Math.floor(dist));
		buckets[bi]!.n++;
		buckets[bi]!.ei += ei;
		buckets[bi]!.vis += m.visible ? 1 : 0;
		buckets[bi]!.glow += litGlowFor(i);
		if (wx >= lo && wx <= hi) { inViewLit++; inViewEi += ei; }
		else { outViewLit++; outViewEi += ei; }
	}
	return {
		focusX, viewRadius: r, lo, hi, litCount, targetCount: targetMeshes.size,
		bloomThreshold: surf.bloomThreshold, peakLuma: bloom.peakLuma(),
		bloomAuto: surf.bloomAutoThreshold, bloomStrength: surf.bloomStrength,
		glowLit0: effNum("glowLit", 0), brightLit0: effNum("brightLit", 0),
		litFollowBall: surf.litFollowBall,
		inViewLit, inViewEiAvg: inViewLit ? inViewEi / inViewLit : 0,
		outViewLit, outViewEiAvg: outViewLit ? outViewEi / outViewLit : 0,
		buckets: buckets.map(b => ({
			d: b.d, n: b.n, eiAvg: b.n ? +(b.ei / b.n).toFixed(3) : 0,
			glowAvg: b.n ? +(b.glow / b.n).toFixed(3) : 0, vis: b.n ? +(b.vis / b.n).toFixed(2) : 0,
		})),
		frameLum: (globalThis as unknown as { __diagFrameLum?: Record<string, unknown> }).__diagFrameLum,
		noteLum: (() => {
			const c = (globalThis as unknown as { __diagNoteLum?: { inLum: number[]; outLum: number[] } }).__diagNoteLum;
			const inL = c?.inLum ?? [], outL = c?.outLum ?? [];
			const avg = (a: number[]) => (a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : 0);
			return {
				inView: avg(inL), outView: avg(outL),
				inN: inL.length, outN: outL.length,
				inSample: inL.slice(0, 10).map((x) => +x.toFixed(0)),
				outSample: outL.slice(0, 10).map((x) => +x.toFixed(0)),
			};
		})(),
		// DIAG-TEMP 按路径（左右手）分组：颜色 luma 差异是光晕不一致根因。
		// bloomPre = 修复前口径 luma(color)·f·(1+ei)，展示颜色导致的亮度差；
		// bloomPost = 修复后口径 f·(1+ei)，与色相无关，各组应接近一致。
		paths: (() => {
			const map = new Map<number, { hex: number; luma: number; n: number; ei: number; glow: number; pre: number; post: number }>();
			for (let i = 0; i < litCount; i++) {
				const meshes = targetMeshes.get(i);
				if (!meshes || !meshes.length) continue;
				const mm = meshes[0]!.material as THREE.MeshStandardMaterial;
				const c = mm.emissive;
				const luma = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
				const ei = mm.emissiveIntensity ?? 0;
				const glow = litGlowFor(i);
				const f = 1 + glow * 3;
				const pi = targetPath[i] ?? -1;
				let e = map.get(pi);
				if (!e) { e = { hex: litColorFor(i), luma: 0, n: 0, ei: 0, glow: 0, pre: 0, post: 0 }; map.set(pi, e); }
				e.n++; e.luma += luma; e.ei += ei; e.glow += glow;
				e.pre += luma * f * (1 + ei);
				e.post += f * (1 + ei);
			}
			return [...map.entries()].map(([pi, e]) => ({
				path: pi, hex: "#" + e.hex.toString(16).padStart(6, "0"), n: e.n,
				lumaAvg: +(e.luma / e.n).toFixed(3),
				eiAvg: +(e.ei / e.n).toFixed(3), glowAvg: +(e.glow / e.n).toFixed(3),
				bloomPre: +(e.pre / e.n).toFixed(3), bloomPost: +(e.post / e.n).toFixed(3),
			})).sort((a, b) => a.path - b.path);
		})(),
	};
};
// DIAG-TEMP 悬浮窗拖动边界诊断（控制台开关后下方隐形墙），定位后删除
(globalThis as { __diagDock?: () => unknown }).__diagDock = () => {
	const cs = getComputedStyle(document.documentElement);
	const cssPx = (n: string): number => {
		const v = Number.parseFloat(cs.getPropertyValue(n));
		return Number.isFinite(v) ? v : 0;
	};
	const top = cssPx("--sh-canvas-top");
	const bottom = window.innerHeight - cssPx("--sh-dock-bottom");
	const left = cssPx("--sh-dock-left");
	const right = window.innerWidth - cssPx("--sh-side-inset") - cssPx("--sh-dock-right");
	const floats = [...document.querySelectorAll<HTMLElement>(".sh-float")].map((el) => {
		const r = el.getBoundingClientRect();
		const isPb = !!el.querySelector(":scope > .sh-pb");
		const isSp = !!el.querySelector(".sp-host");
		const h = el.offsetHeight;
		const maxY = Math.max(top + 8, bottom - 8 - h);
		return {
			cls: el.className, isPb, isSp, pinned: el.dataset.pinned, hidden: el.hidden,
			top: +r.top.toFixed(0), left: +r.left.toFixed(0), w: +r.width.toFixed(0), h,
			atBottomWall: Math.abs(r.top - maxY) < 2, maxY: +maxY.toFixed(0),
		};
	});
	return {
		innerH: window.innerHeight, innerW: window.innerWidth,
		cssVars: {
			canvasTop: cssPx("--sh-canvas-top"), dockTop: cssPx("--sh-dock-top"),
			dockBottom: cssPx("--sh-dock-bottom"), dockLeft: cssPx("--sh-dock-left"),
			dockRight: cssPx("--sh-dock-right"), sideInset: cssPx("--sh-side-inset"),
		},
		canvasRect: { top: +top.toFixed(0), bottom: +bottom.toFixed(0), left: +left.toFixed(0), right: +right.toFixed(0), h: +(bottom - top).toFixed(0) },
		floats,
	};
};
// DIAG-TEMP 模拟"播放条被推到上方"：验证 --sh-dock-bottom 依赖播放条 top → 设置窗 maxY 变小（隐形墙）
(globalThis as { __diagDockSim?: (up?: boolean) => unknown }).__diagDockSim = (up = true) => {
	const pb = document.querySelector<HTMLElement>(".sh-float:has(> .sh-pb)");
	const diag = (globalThis as { __diagDock?: () => unknown }).__diagDock;
	if (!pb) return { err: "no player bar" };
	const before = diag?.();
	if (up) pb.style.top = "120px";
	else pb.style.top = "";
	window.dispatchEvent(new Event("resize"));
	return { before, after: diag?.() };
};
// DIAG-TEMP 手动模拟播放进度（无播放器时点亮+移焦点），定位后删除
// opts.focus: 焦点占 trackLength 的比例（默认跟到点亮末音）；opts.vr: 视野半径
(globalThis as { __diagSeek?: (f: number, opts?: { focus?: number; vr?: number; lit?: number }) => void }).__diagSeek = (
	f: number,
	opts?: { focus?: number; vr?: number; lit?: number },
) => {
	const n = playTargets.length;
	if (!n) return;
	(globalThis as unknown as { __diagNoFollow?: boolean }).__diagNoFollow = true;
	const t = playTargets[n - 1]!.time * Math.max(0, Math.min(1, f));
	setLitProgress(t);
	// opts.lit 直接指定点亮数量（绕过 time 映射不确定），定位后删除
	if (opts?.lit !== undefined) {
		(globalThis as unknown as { __diagLitLock?: boolean }).__diagLitLock = true;
		const want = Math.min(n, Math.max(0, Math.floor(opts.lit)));
		litCount = want;
		for (let i = 0; i < n; i++) {
			const b = isNoteLit(i) ? litBrightFor(i) : inkMat.emissiveIntensity ?? 0;
			for (const m of targetMeshes.get(i) ?? [])
				(m.material as THREE.MeshStandardMaterial).emissiveIntensity = b;
		}
		refreshElemColors();
	}
	const idx = Math.min(n - 1, Math.max(0, Math.floor(n * f)));
	const fx =
		opts?.focus !== undefined
			? opts.focus * trackLength
			: playTargets[idx]!.x;
	setFocusX(fx, true);
	if (opts?.vr !== undefined) surf.viewRadius = opts.vr;
	applyViewCrop();
};
// DIAG-TEMP A/B 实验：改 surf 设置后立即同步 bloom/裁剪，定位后删除
(globalThis as { __diagSetSurf?: (k: string, v: unknown) => void }).__diagSetSurf = (
	k: string,
	v: unknown,
) => {
	(surf as unknown as Record<string, unknown>)[k] = v;
	applyBloomSurf();
	applyViewCrop();
};

// 初始 bloom 参数与四源光效权重：放在全部模块状态就位之后、首帧之前调用一次
// （它要读 ballTracks / targetMeshes，早于这里会踩 TDZ）。
applyBloomSurf();
if (surf.renderMode === "toon") {
	applyCam();
	applyToonPresentation();
	toonOutlines.rebuild(stage, ballGroup, trailGroup);
	updateRenderPanel();
}
function applyPolicyRuntime(policy: ReturnType<typeof getDevicePolicy>): void {
	applyBloomSurf();
	applyRT();
	const water = ensureWater();
	water.setVisible(effectiveSurf().waterOn);
	renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, policy.maxDpr));
	resize();
	queueSpecCommit("device-policy");
	panelHandle?.refresh();
}
subscribeDevicePolicy((policy) => {
	if (exportHold || previewHold) {
		pendingDevicePolicy = policy;
		return;
	}
	applyPolicyRuntime(policy);
});
window.addEventListener('lumi:scene-perf', (event) => {
	applySurf((event as CustomEvent<Partial<SurfSettings>>).detail);
});
window.addEventListener('lumi:fps-move', () => { renderDirty = true; });

// ── 启动 ───────────────────────────────────────────────────────
async function boot(): Promise<void> {
	let xml = sessionStorage.getItem("lumiscore.xml");
	let name = sessionStorage.getItem("lumiscore.name");
	const ok = await initVerovio();
	if (!ok) {
		setInfo(() => t("p4.info.engineFail"));
		return;
	}
	if (xml) {
		try {
			await renderScore(name ?? t("common.untitled"), xml);
		} catch (err) {
			// 解析/构建异常不能让页面永远停在“渲染中…”：给出可见错误并在控制台留痕
			renderProg.done(t("p4.prog.renderFail"));
			console.error("乐谱渲染失败", err);
			const msg = (err as Error)?.message || String(err);
			setInfo(() => t("p4.err.render", { msg: escapeHtml(msg) }), true);
		}
	} else {
		// 没有乐谱数据就是没有：保留空状态卡片（顶栏照常可用），不塞示例谱
		setInfo(() => t("p4.info.waiting"));
	}
	if (!BENCH) await initPlayer(); // MIDI 播放器（采样钢琴；无 MIDI 时静默跳过）。测试台暂无播放控件，跳过（不加载音色）
	// 载入完这张谱扫一次。延后一拍：首帧还在补贴图/补几何，立刻扫到的全是中间态。
	setTimeout(() => patrol("boot"), 600);
}
void boot().catch((err) => {
	renderProg.done(t("p4.prog.initFail"));
	console.error("启动失败", err);
	const msg = (err as Error)?.message || String(err);
	setInfo(() => t("p4.err.init", { msg }));
});

// ═══════════ 播放系统（Tone 采样钢琴 + Part 调度 + 时钟；UI 走共享播放条） ═══════════
// 链路：sessionStorage.lumiscore.midi(base64) → @tonejs/midi 解析 → Tone.Sampler 采样
// → Tone.Part 单入口调度（播放/seek 复用一次构建）→ AudioContext 时钟 → 焦点 x 绑定
// 播放/暂停、进退 10s、进度、音量、速度等控件全部由 shell/playerbar.ts 统一构建，
// 这里只负责把播放器回调转发给播放条与 3D 场景（焦点跟随 / 点亮 / 小球）。

function playerProgress(pt: number): void {
	// 播放中视觉一律由 animate() 逐帧读播放时钟驱动（避免与这里的回调抢焦点）；
	// 仅在非播放（暂停态拖进度条 / 进退）时，用播放器回传的准确位置即时刷一次。
	if (player && player.playing) return;
	followBallRef = null;
	const dur = player?.duration ?? 0;
	// 播放器回传的是音频秒，画面侧一律先换算成画面秒再驱动（与 animate 同一口径）
	const vt = toVisTime(pt);
	const scoreT = visualToScoreTime(vt);
	bar?.setProgress(toDisp(vt), dispTotal());
	if (dur > 0 && pt >= dur - 1e-3) {
		setLitProgress(scoreT);
		return;
	}
	setLitProgress(scoreT);
}

function playerEnd(): void {
	// 音乐结束后进度条继续走尾留白，直到尾球抵达终点线才到 100%。
	bar?.setPlaying(false);
	bar?.setProgress(toDisp(toVisTime(player?.duration ?? 0)), dispTotal());
	ballEnded = true;
	ballEndAudioClock = audioClockNow();
}

function resetPlayer(): void {
	playerEpoch++;
	playerInit = null;
	player?.stop();
	player?.dispose();
	player = null;
	(window as unknown as { __lumiPlayer: ScorePlayer | null }).__lumiPlayer = null;
	camAnchorX = 0;
	bar?.setPlaying(false);
	bar?.setProgress(0, dispTotal());
	resetLit(); // 新谱 → 全部音符恢复黑色
	clearAllTrailHist();
}

/** 从 sessionStorage 加载 MIDI 并初始化播放器；播放源遵循设置。
 *  注释里写的「幂等」原来并不成立：player 在 await load 之前就已经赋值，
 *  第二个调用者（boot 还在采样加载时用户点了播放）走的是 `if (player) player.dispose()`
 *  分支 —— 把第一个人正在加载的实例 dispose 掉再建第二个，两边一起抢音频上下文。
 *  这里用在途 promise 合并成一次加载。 */
let playerInit: Promise<void> | null = null
async function initPlayer(): Promise<void> {
	if (playerInit) return playerInit
	const epoch = playerEpoch
	const pending = (async () => {
		const b64 = playbackMidiB64();
		if (!b64) return;
		const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
		player?.dispose();
		const nextPlayer = new ScorePlayer({
			onProgress: playerProgress,
			onEnd: playerEnd,
			onState: () => bar?.setPlaying(player?.playing === true),
		});
		player = nextPlayer;
		(window as unknown as { __lumiPlayer: ScorePlayer | null }).__lumiPlayer =
			nextPlayer;
		try {
			await nextPlayer.load(bytes, sessionStorage.getItem("lumiscore.name") ?? undefined);
			if (epoch !== playerEpoch) {
				if (player === nextPlayer) {
					nextPlayer.dispose();
					player = null;
				}
				return;
			}
			bar?.attachPlayer(); // 灌入持久化的音量 / 速度
			bar?.setProgress(toDisp(toVisTime(nextPlayer.currentTime)), dispTotal());
			if (playTargets.length) {
				visTime = toVisTime(nextPlayer.currentTime);
				relightToCurrent();
			}
			trackPanel?.refresh();
		} catch (e) {
			console.error("player load failed:", e);
			if (player === nextPlayer) {
				nextPlayer.dispose();
				player = null;
			}
		}
	})()
	playerInit = pending
	try {
		await pending
	} finally {
		if (playerInit === pending) playerInit = null
	}
}

window.addEventListener("lumi:playback-source", () => {
	if (playerInit || !player) return;
	const wasPlaying = player?.playing === true;
	const savedVisual = visTime;
	player?.dispose();
	player = null;
	playbackCorr = { key: "", anchors: [] };
	playbackSourceKey = "";
	playbackSourceRaw = null;
	playbackXmlRevision = -1;
	clearAllTrailHist();
	void initPlayer().then(() => {
		if (!player) return;
		player.seek(visualToAudioClock(savedVisual));
		visTime = toVisTime(player.currentTime);
		relightToCurrent();
		if (wasPlaying) void player.play();
	});
});

async function togglePlay(): Promise<void> {
	if (!player) {
		await initPlayer();
	}
	if (!player) return;
	if (player.playing) player.pause();
	else {
		ballEnded = false; // 重新播放 → 球回到播放进度（起点线飞入）
		camFollowing = camMode === "timeline";
		clearAllTrailHist();
		// 未开始（0）/已播到结尾 → 从留白起点起播：播放头先在静默段推进
		// （球正好从起点线落到首个符头），0 时刻音乐才开始响——与第三页时间线同构。
		// 静默段要随音画对齐加长：画面秒 = 播放头 + avOffset，avOffset>0 时若还只留
		// axisLead，起播第一帧画面秒就已经越过入场段的 ta → 整段起点动画被跳过、
		// 球直接出现在符头上（用户反馈的「起点动画不偏移导致音画不同步」）。
		if (
			player.duration > 0 &&
			(player.currentTime <= audioFloor() + 1e-6 ||
				player.currentTime === 0 ||
				player.currentTime >= player.duration - 0.05)
		)
			player.seek(audioFloor());
		await player.play();
	}
	bar?.setPlaying(player.playing);
}

// ═══════════════════════════════════════════════════════════════════════
// 导出：视频（WebCodecs MP4，逐帧离线渲染 + 音轨离线合成）/ 模型（GLB/OBJ/STL）
//   视频：临时切渲染分辨率 → VideoExporter 逐帧回调里定位场景并 render → 恢复；
//         音频用 Tone.OfflineContext 离线渲染（与画面分开计算），前垫 axisLead 静音对齐。
//   模型：组装一个只含「白膜 / 路径 / 小球」的临时导出根（套用 world 的 -90°X 旋转），
//         几何/material 均为新建或共享（不污染场景），导出后 dispose 新建资源。
// ═══════════════════════════════════════════════════════════════════════

function openExportDialog(): void {
	openExportModal(exportApi);
}

function exportBaseName(): string {
	const raw = sessionStorage.getItem("lumiscore.name") ?? "lumiscore";
	const clean = raw.replace(/[\\/:*?"<>|]+/g, "_").trim();
	return clean || "lumiscore";
}

function downloadBlob(blob: Blob, filename: string): void {
	const url = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = url;
	a.download = filename;
	document.body.appendChild(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 5000);
}

const exportApi: ExportApi = {
	hasScore: () => allElems.length > 0,
	captureThumbnail: () => {
		try {
			// 与实时画面一致：走选择性 bloom 后处理再抓帧（同一同步任务内，
			// preserveDrawingBuffer=false 也有效）。此前直接 renderer.render
			// 会丢掉辉光/对比度，预览图与实际画面不符。
			bloom.renderFrame();
			return renderer.domElement.toDataURL("image/png");
		} catch {
			return null;
		}
	},
	probeRasterFormats: () => probeRasterFormats(),
	capturePreview: (image) => capturePreviewImage(image),
	setPreviewActive: (active) => {
		previewHold = active;
		if (active) {
			exportUiFreeze.enter();
			player?.pause(); // 打开预览弹窗：暂停播放并冻结场景动画
		} else {
			exportUiFreeze.leave();
		}
		// 关闭时仅恢复动画循环，不自动续播（交由用户控制）
	},
	exportModel: (opts, on) => exportModelFile(opts, on),
	exportVideo: (opts, on, cancelled, onDegrade) =>
		exportVideoFile(opts, on, cancelled, onDegrade),
	exportImage: (opts, on) => exportImageFile(opts, on),
	exportProject: async (opts, on) => {
		on("preparing", 0.2, undefined);
		await downloadProjectZip(5, {
			includeOrigMidi: opts.includeOrigMidi,
			includeMidi: opts.includeMidi,
			includeXml: opts.includeXml,
			includeConfig: opts.includeConfig,
			includePrefs: opts.includePrefs,
			includeCam: opts.includeCam,
			includeTime: opts.includeTime,
			soundfont: opts.soundfont,
			trackPrefs: opts.trackPrefs,
			scoreMode: opts.scoreMode,
			textFallback: opts.textFallback,
		});
		on("finalizing", 1, undefined);
	},
};

// ── 模型导出 ──────────────────────────────────────────────────────
interface BuiltModel {
	root: THREE.Group;
	clips: THREE.AnimationClip[];
	disposables: Array<{
		geometry?: THREE.BufferGeometry;
		material?: THREE.Material | THREE.Material[];
	}>;
	/** 点亮动画数据（GLB 后处理注入 KHR_animation_pointer 用）：每颗点亮符头一条 */
	litAnim: { ti: number; on: number; off: number; color: number }[];
}

/** 一段运动在 MIDI 时间 t 时的局部位置（复刻 updateBalls 的核心，绕过视野裁剪） */
function kernelSegmentOf(s: BallSeg): KernelSegment {
	return {
		id: "",
		kind: s.kind,
		ta: s.ta,
		tb: s.tb,
		ax: s.ax,
		ay: s.ay,
		bx: s.bx,
		by: s.by,
		aNode: s.aNode,
		bNode: s.bNode,
		dist: Math.hypot(s.bx - s.ax, s.by - s.ay),
	};
}

function segPosition(s: BallSeg, t: number): THREE.Vector3 {
	const span = Math.max(1e-6, s.tb - s.ta);
	const u = Math.min(1, Math.max(0, (t - s.ta) / span));
	const p = ballPositionAt(editor!.spec, { staffSpace, ballZ: BALL_Z }, kernelSegmentOf(s), u);
	return new THREE.Vector3(p[0], p[1], p[2]);
}

/** 一串轨迹点 → 锥形"彗尾"管（头粗尾细，沿点序从尾到头按幂放大半径）：
 *  静态模型里代表拖尾的水滴锥。平行输运定截面方向，细点数也不会翻。 */
function cometFromPoints(
	points: THREE.Vector3[],
	rHead: number,
	power: number,
	rTail = 0.002,
): THREE.BufferGeometry | null {
	const n = points.length;
	if (n < 2) return null;
	const RAD = 8;
	const pos: number[] = [];
	const idx: number[] = [];
	const tan = new THREE.Vector3();
	const right = new THREE.Vector3();
	const up2 = new THREE.Vector3();
	for (let i = 0; i < n; i++) {
		const u = i / (n - 1);
		const r = Math.max(rTail, rHead * Math.pow(u, power));
		tan.subVectors(
			points[Math.min(n - 1, i + 1)]!,
			points[Math.max(0, i - 1)]!,
		);
		if (tan.lengthSq() < 1e-12) tan.set(1, 0, 0);
		tan.normalize();
		if (i === 0) {
			right.crossVectors(tan, _tUp);
			if (right.lengthSq() < 1e-8) right.set(1, 0, 0);
			else right.normalize();
		} else {
			right.addScaledVector(tan, -right.dot(tan));
			if (right.lengthSq() < 1e-8) right.crossVectors(tan, _tUp);
			right.normalize();
		}
		up2.crossVectors(right, tan).normalize();
		for (let k = 0; k < RAD; k++) {
			const a = (k / RAD) * Math.PI * 2;
			const ox = Math.cos(a) * r;
			const oy = Math.sin(a) * r;
			pos.push(
				points[i]!.x + right.x * ox + up2.x * oy,
				points[i]!.y + right.y * ox + up2.y * oy,
				points[i]!.z + right.z * ox + up2.z * oy,
			);
		}
	}
	for (let i = 0; i < n - 1; i++)
		for (let k = 0; k < RAD; k++) {
			const a = i * RAD + k;
			const b = i * RAD + ((k + 1) % RAD);
			const c = (i + 1) * RAD + k;
			const d = (i + 1) * RAD + ((k + 1) % RAD);
			idx.push(a, c, b, b, c, d);
		}
	const g = new THREE.BufferGeometry();
	g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
	g.setIndex(idx);
	g.computeVertexNormals();
	return g;
}

/** 分裂副球在 MIDI 时间 t 的位置（复刻 updateBalls 的 split1/split2 两段抛物线） */
function splitBallPosAt(
	sp: SplitState,
	s3: BallSeg,
	s4: BallSeg,
	t: number,
	out: THREE.Vector3,
): void {
	const first = t <= sp.wFirstBranch.tb;
	const w = first ? sp.wFirstBranch : sp.wSecondBranch;
	const from = first ? sp.p3 : sp.centerPos;
	const to = first ? sp.centerPos : sp.p5;
	const u = Math.min(1, Math.max(0, (t - w.ta) / Math.max(1e-6, w.tb - w.ta)));
	const p = ballPositionAt(editor!.spec, { staffSpace, ballZ: BALL_Z }, {
		id: "split",
		kind: "edge",
		ta: w.ta,
		tb: w.tb,
		ax: from.x,
		ay: from.y,
		bx: to.x,
		by: to.y,
		aNode: -1,
		bNode: -1,
		dist: from.distanceTo(to),
	}, u);
	out.set(p[0], p[1], p[2]);
}

/** 一串轨迹点 → 细管（≥3 点走 CatmullRom；2 点退化为圆柱，用于起终点直线） */
function tubeFromPoints(points: THREE.Vector3[], radius: number): THREE.BufferGeometry {
	if (points.length >= 3) {
		const curve = new THREE.CatmullRomCurve3(points, false, "centripetal", 0.4);
		return new THREE.TubeGeometry(
			curve,
			Math.min(800, points.length * 2),
			radius,
			6,
			false,
		);
	}
	const [a, b] = points as [THREE.Vector3, THREE.Vector3];
	const dir = new THREE.Vector3().subVectors(b, a);
	const len = dir.length() || 1;
	const geo = new THREE.CylinderGeometry(radius, radius, len, 6, 1, true);
	geo.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
	const quat = new THREE.Quaternion().setFromUnitVectors(
		new THREE.Vector3(0, 1, 0),
		dir.clone().normalize(),
	);
	geo.applyQuaternion(quat);
	return geo;
}

function buildModelScene(opts: ModelExportOpts): BuiltModel {
	const disposables: BuiltModel["disposables"] = [];
	const litAnim: BuiltModel["litAnim"] = [];
	const root = new THREE.Group();
	root.name = "LumiScore";
	root.rotation.x = -Math.PI / 2; // 烘焙 world 的立式→平躺旋转

	// ① 白膜：stage 的挤出谱面。材质颜色带真实值（墨色/点亮路径色/自发光都照抄场景），
	// 导出的就是用户调好的配色，而不是一律灰白
	const meshToTarget = new Map<THREE.Object3D, number>();
	for (const [ti, list] of targetMeshes) for (const m of list) meshToTarget.set(m, ti);
	const litMatCache = new Map<number, THREE.MeshStandardMaterial>();
	if (opts.includeModel) {
		const group = new THREE.Group();
		group.name = "Score";
		for (const child of stage.children) {
			if (child === backplate) continue;
			const mesh = child as THREE.Mesh;
			if (!mesh.geometry) continue;
			const isPlate = child === backplate || mesh.userData.keepVisible === true;
			const src = !Array.isArray(mesh.material)
				? (mesh.material as THREE.MeshStandardMaterial)
				: null;
			// 点亮符头：底色=墨色、自发光=0（动画的"灭"态），材质按 ti 缓存命名
			// `lit${ti}`，GLB 后处理按这个名字挂 emissiveFactor 通道
			const ti = meshToTarget.get(mesh);
			let mat: THREE.MeshStandardMaterial;
			if (ti !== undefined && litMatCache.has(ti)) {
				mat = litMatCache.get(ti)!;
			} else if (ti !== undefined) {
				mat = new THREE.MeshStandardMaterial({
					color: inkMat.color.clone(),
					roughness: 0.78,
					metalness: 0,
					side: THREE.DoubleSide,
				});
				mat.emissive = new THREE.Color(0, 0, 0);
				mat.emissiveIntensity = 0;
				mat.name = `lit${ti}`;
				litMatCache.set(ti, mat);
				disposables.push({ material: mat });
			} else {
				mat = new THREE.MeshStandardMaterial({
					color:
						src && src.color
							? src.color.clone()
							: new THREE.Color(isPlate ? 0xdfe3ea : 0xf4f4f7),
					roughness: 0.78,
					metalness: 0,
					side: THREE.DoubleSide,
				});
				if (src && src.emissive) {
					mat.emissive.copy(src.emissive);
					mat.emissiveIntensity = src.emissiveIntensity;
				}
				disposables.push({ material: mat }); // 几何与场景共享，不 dispose
			}
			const m = new THREE.Mesh(mesh.geometry, mat);
			m.position.copy(mesh.position);
			m.rotation.copy(mesh.rotation);
			m.scale.copy(mesh.scale);
			group.add(m);
		}
		root.add(group);
		// 点亮动画时刻表：与页面同一口径（单调前缀——到达时刻亮、保持到结尾）。
		// 双关键帧（on + 结尾同值）让动画时长覆盖整条时间轴，结尾不回落到灭态。
		{
			const endT = dispTotal();
			for (const ti of litMatCache.keys()) {
				// 模型里保留全部音符与材质槽，但 unlit 目标不生成点亮动画。
				if (isUnlitTarget(ti)) continue;
				const t0 = toDisp(scoreTimeToVis(playTargets[ti]!.time));
				if (t0 >= endT) continue;
				litAnim.push({ ti, on: t0, off: endT, color: litColorFor(ti) });
			}
		}
	}

	// ② 路径：把 THREE.Line（GLTF 不支持 line-strip、OBJ 不支持线）转成细管网格
	if (opts.includePaths) {
		const group = new THREE.Group();
		group.name = "Paths";
		// 管子粗细跟着所属路径的球大小走（球大小已逐路径一份）；
		// 起点/终点线不属于任何路径，吃全局默认半径
		const lineRadius = new Map<THREE.Object3D, number>();
		for (const bt of ballTracks)
			for (const s of bt.segs) if (s.line) lineRadius.set(s.line, ballRadiusOf(bt.pathIdx));
		for (const ch of ballGroup.children) {
			const kind = ch.userData.kind as string;
			if (kind !== "trackArc" && kind !== "startLine" && kind !== "endLine")
				continue;
			const line = ch as THREE.Line;
			const posAttr = line.geometry.getAttribute("position") as
				| THREE.BufferAttribute
				| undefined;
			if (!posAttr) continue;
			const pts: THREE.Vector3[] = [];
			for (let i = 0; i < posAttr.count; i++)
				pts.push(
					new THREE.Vector3(
						posAttr.getX(i),
						posAttr.getY(i),
						posAttr.getZ(i),
					),
				);
			if (pts.length < 2) continue;
			const lineColor = (line.material as THREE.LineBasicMaterial).color;
			const colorHex = lineColor ? lineColor.getHex() : 0x9aa3b2;
			const r = lineRadius.get(line) ?? ballRadius;
			const radius = kind === "trackArc" ? Math.max(0.008, r * 0.22) : r * 0.16;
			const geometry = tubeFromPoints(pts, radius);
			const material = new THREE.MeshStandardMaterial({
				color: colorHex,
				roughness: 0.45,
				emissive: colorHex,
				emissiveIntensity: 0.18,
			});
			group.add(new THREE.Mesh(geometry, material));
			disposables.push({ geometry, material });
		}
		root.add(group);
	}

	// ②b 拖尾：沿每段轨迹烘一根锥形"彗尾"管（头粗尾细）。
	// 静态导出也不保留独立拖尾外观：颜色/亮度与同路径小球使用相同导出参数。
	const exportBallMaterials = new Map<number, THREE.MeshStandardMaterial>();
	const exportBallMaterialFor = (bt: BallTrack): THREE.MeshStandardMaterial => {
		const existing = exportBallMaterials.get(bt.pathIdx);
		if (existing) return existing;
		const color = cfgBallColor(bt.color, bt.pathIdx);
		const material = new THREE.MeshStandardMaterial({
			color,
			roughness: 0.32,
			emissive: color,
			emissiveIntensity: effNum("brightBall", bt.pathIdx) * 0.22,
		});
		exportBallMaterials.set(bt.pathIdx, material);
		disposables.push({ material });
		return material;
	};
	if (opts.includeTrails) {
		const group = new THREE.Group();
		group.name = "Trails";
		const buf = new Float32Array(ARC_MAX_PTS * 3);
		for (const bt of ballTracks) {
			const rHead = ballRadiusOf(bt.pathIdx) * 0.85;
			for (const s of bt.segs) {
				const n = writeSegPoints(s, buf);
				if (n < 2) continue;
				const pts: THREE.Vector3[] = [];
				for (let i = 0; i < n; i++)
					pts.push(
						new THREE.Vector3(
							buf[i * 3]!,
							buf[i * 3 + 1]!,
							buf[i * 3 + 2]!,
						),
					);
				const geo = cometFromPoints(pts, rHead, TRAIL_TAPER_POWER);
				if (!geo) continue;
				const tm = new THREE.Mesh(geo, exportBallMaterialFor(bt));
				tm.name = "trail";
				group.add(tm);
				disposables.push({ geometry: geo });
			}
		}
		root.add(group);
	}

	// ③ 小球运动关键帧：每段一个球 + 位置动画 + 时段内显示/隐藏（仅 GLB）
	const clips: THREE.AnimationClip[] = [];
	if (opts.includeBalls && opts.format === "glb") {
		const group = new THREE.Group();
		group.name = "Balls";
		// 大小/颜色/亮度都已逐路径一份 → 球几何按半径缓存，同半径的路径共用
		const geoByRadius = new Map<number, THREE.SphereGeometry>();
		const end = dispTotal();
		const tracks: THREE.KeyframeTrack[] = [];

		for (const bt of ballTracks) {
			const r = ballRadiusOf(bt.pathIdx);
			let ballGeo = geoByRadius.get(r);
			if (!ballGeo) {
				ballGeo = new THREE.SphereGeometry(r, 20, 14);
				geoByRadius.set(r, ballGeo);
				disposables.push({ geometry: ballGeo });
			}
			const material = exportBallMaterialFor(bt);
			for (let si = 0; si < bt.segs.length; si++) {
				if (bt.split && (si === bt.split.branchSeg || si === bt.split.branchJoinSeg)) continue;
				const s = bt.segs[si]!;
				const ball = new THREE.Mesh(ballGeo, material);
				ball.name = "ball";
				group.add(ball);

				const tA = toDisp(s.ta);
				const tB = Math.max(tA + 0.001, toDisp(s.tb));
				const steps = Math.max(2, Math.ceil((tB - tA) * 30));
				const pTimes: number[] = [];
				const pVals: number[] = [];
				for (let k = 0; k <= steps; k++) {
					const t = s.ta + (s.tb - s.ta) * (k / steps);
					const p = segPosition(s, t);
					pTimes.push(toDisp(t));
					pVals.push(p.x, p.y, p.z);
				}
				ball.position.copy(segPosition(s, s.ta));
				tracks.push(
					new THREE.VectorKeyframeTrack(
						"." + ball.uuid + ".position",
						pTimes,
						pVals,
					),
				);

				// 显示/隐藏：时段外 scale≈0（关键帧严格递增，用 2ms 做硬切）
				const sTimes: number[] = [];
				const sVals: number[] = [];
				const H = 0.0001;
				if (tA > 0.002) {
					sTimes.push(0, tA - 0.002);
					sVals.push(H, H, H, H, H, H);
				}
				sTimes.push(tA, tB);
				sVals.push(1, 1, 1, 1, 1, 1);
				if (tB < end - 0.002) {
					sTimes.push(tB + 0.002, end);
					sVals.push(H, H, H, H, H, H);
				}
				tracks.push(
					new THREE.VectorKeyframeTrack(
						"." + ball.uuid + ".scale",
						sTimes,
						sVals,
					),
				);
			}

			// ③b 副球（分裂分支）：p3→中心→p5 两段抛物线，与主球同刻会合。
			// 以前模型导出漏了它，画面里一拆二在 GLB 里就没了。
			const sp = bt.split;
			if (sp) {
				const s3 = bt.segs[sp.mainSeg];
				const s4 = bt.segs[sp.mainSeg2];
				if (s3 && s4) {
					const sb = new THREE.Mesh(ballGeo, material);
					sb.name = "ball";
					group.add(sb);
					const winA = sp.wFirstMain.ta;
					const winB = Math.max(winA + 0.001, sp.wSecondMain.tb);
					const span = winB - winA;
					const steps = Math.max(2, Math.ceil(span * 30));
					const pTimes: number[] = [];
					const pVals: number[] = [];
					const pos = new THREE.Vector3();
					for (let k = 0; k <= steps; k++) {
						const t = winA + span * (k / steps);
						splitBallPosAt(sp, s3, s4, t, pos);
						pTimes.push(toDisp(t));
						pVals.push(pos.x, pos.y, pos.z);
					}
					splitBallPosAt(sp, s3, s4, winA, pos);
					sb.position.copy(pos);
					tracks.push(
						new THREE.VectorKeyframeTrack(
							"." + sb.uuid + ".position",
							pTimes,
							pVals,
						),
					);
					// 显隐：分裂开始才出现，会合后收起（其余时段 scale≈0 硬切）
					const H0 = 0.0001;
					const sTimes2: number[] = [];
					const sVals2: number[] = [];
					const a = toDisp(winA);
					const b = toDisp(winB);
					if (a > 0.002) {
						sTimes2.push(0, a - 0.002);
						sVals2.push(H0, H0, H0, H0, H0, H0);
					}
					sTimes2.push(a, b);
					sVals2.push(1, 1, 1, 1, 1, 1);
					if (b < end - 0.002) {
						sTimes2.push(b + 0.002, end);
						sVals2.push(H0, H0, H0, H0, H0, H0);
					}
					tracks.push(
						new THREE.VectorKeyframeTrack(
							"." + sb.uuid + ".scale",
							sTimes2,
							sVals2,
						),
					);
				}
			}
		}
		root.add(group);
		if (tracks.length)
			clips.push(new THREE.AnimationClip("BallMotion", end, tracks));
	}

	return { root, clips, disposables, litAnim };
}

function runGLTF(
	root: THREE.Object3D,
	clips: THREE.AnimationClip[],
): Promise<ArrayBuffer> {
	return new Promise((resolve, reject) => {
		new GLTFExporter().parse(
			root,
			(g) => resolve(g as ArrayBuffer),
			(err) => reject(new Error((err as ErrorEvent)?.message ?? t("ex.err.gltf"))),
			{ binary: true, animations: clips, onlyVisible: true },
		);
	});
}

async function exportModelFile(
	opts: ModelExportOpts,
	onProgress: ExportProgress,
): Promise<void> {
	if (
		!opts.includeModel &&
		!opts.includePaths &&
		!opts.includeBalls &&
		!opts.includeTrails
	)
		throw new Error(t("ex.err.pickOne"));
	onProgress("preparing", 0.1, t("ex.note.gather"));
	await yieldUI();
	const built = buildModelScene(opts);
	built.root.updateMatrixWorld(true);
	try {
		const base = exportBaseName();
		if (opts.format === "glb") {
			onProgress("finalizing", 0.35, t("ex.note.packGlb"));
			let buf = await runGLTF(built.root, built.clips);
			// 点亮动画：GLTFExporter 原生不支持 KHR_animation_pointer，后处理注入
			if (built.litAnim.length) {
				buf = injectLitAnimation(buf, built.litAnim);
				onProgress("finalizing", 0.5, t("ex.note.anim"));
			}
			downloadBlob(new Blob([buf], { type: "model/gltf-binary" }), base + ".glb");
		} else if (opts.format === "obj") {
			onProgress("finalizing", 0.6, t("ex.note.obj"));
			const txt = new OBJExporter().parse(built.root);
			downloadBlob(
				new Blob([txt], { type: "text/plain;charset=utf-8" }),
				base + ".obj",
			);
		} else {
			onProgress("finalizing", 0.6, t("ex.note.stl"));
			const txt = new STLExporter().parse(built.root);
			downloadBlob(
				new Blob([txt], { type: "text/plain;charset=utf-8" }),
				base + ".stl",
			);
		}
		onProgress("done", 1);
	} finally {
		for (const d of built.disposables) {
			d.geometry?.dispose();
			if (Array.isArray(d.material)) d.material.forEach((m) => { m.dispose(); });
			else d.material?.dispose();
		}
	}
}

// ── 视频导出 ──────────────────────────────────────────────────────
const encodeProbeCache = new Map<string, boolean>();
/** 按真实分辨率/帧率探测浏览器 H.264 编码能力：与 VideoExporter 共用同一套候选档位，
 *  按 H.264 level 宏块上限筛选（旧实现固定探测 Baseline 3.1，会把 1080p+/60fps 误判为不支持）。 */
async function probeEncodeSupport(cfg: {
	width: number;
	height: number;
	fps: number;
	bitrate: number;
}): Promise<boolean> {
	if (
		typeof VideoEncoder === "undefined" ||
		typeof VideoEncoder.isConfigSupported !== "function"
	)
		return false;
	const key = `${cfg.width}x${cfg.height}@${cfg.fps}:${cfg.bitrate}`;
	const cached = encodeProbeCache.get(key);
	if (cached !== undefined) return cached;
	let supported = false;
	const candidates = codecCandidatesFor(cfg.width, cfg.height, cfg.fps, "h264");
	for (const accel of ["prefer-hardware", "no-preference"] as const) {
		for (const c of candidates) {
			try {
				const res = await VideoEncoder.isConfigSupported({
					codec: c.codecString,
					width: cfg.width,
					height: cfg.height,
					bitrate: cfg.bitrate,
					framerate: cfg.fps,
					hardwareAcceleration: accel,
				});
				if (res?.supported) {
					supported = true;
					break;
				}
			} catch {
				/* 该候选不被此浏览器识别，继续试下一档 */
			}
		}
		if (supported) break;
	}
	encodeProbeCache.set(key, supported);
	return supported;
}

/** 把 ParsedMidi 离线渲染到与视频相同的显示时间轴。
 *  混音与实时播放同口径：主音量（lumiscore.volume）、每轨音量/静音、
 *  面板手选音色全部跟随；静音轨直接跳过（不建音色、不下载）。 */
async function renderExportAudio(
	tracks: import("./player").MidiTrack[],
	total: number,
	toDisplay: (audio: number) => number,
	onProgress: ExportProgress,
): Promise<AudioBuffer> {
	const sampleRate = 44_100;
	const raw = new OfflineAudioContext(
		2,
		Math.ceil(total * sampleRate),
		sampleRate,
	);
	const offline = new OfflineContext(raw);
	const prev = getContext();
	setContext(offline);
	try {
		let masterVol = 1;
		try {
			const n = Number(localStorage.getItem("lumiscore.volume"));
			if (Number.isFinite(n)) masterVol = Math.max(0, Math.min(1.5, n / 100));
		} catch {
			/* 默认 100% */
		}
		// 与实时主链同构：各轨 Gain → master → Limiter(-1dB) → 输出
		const limiter = new Limiter(-1);
		limiter.connect(getDestination());
		const master = new Gain(masterVol).connect(limiter);
		for (const tr of tracks) {
			if (player?.getTrackMute(tr.id)) continue;
			const tg = player?.getTrackSoundState(tr.id)?.target;
			const opts: CreateInstrumentOptions = {};
			let sf = tr.sfName;
			if (tg?.kind === "pianoSample") opts.force = "pianoSample";
			else if (tg?.kind === "synth") opts.force = "synth";
			else if (tg?.kind === "online") {
				opts.force = "online";
				sf = tg.sfName;
			}
			const inst = await createInstrument(tr.instrumentId, sf, opts);
			const trackGain = new Gain(player?.getTrackVolume(tr.id) ?? 1);
			try {
				trackGain.connect(
					master as unknown as Parameters<typeof trackGain.connect>[0],
				);
				inst.output.connect(
					trackGain as unknown as Parameters<typeof inst.output.connect>[0],
				);
			} catch {
				/* 接线失败最坏该轨无声，不拖垮渲染 */
			}
			for (const n of tr.notes) {
				const t = toDisplay(n.time);
				if (t >= total) continue;
				try {
					inst.triggerAttackRelease(
						midiToNoteName(n.pitch),
						n.duration,
						t,
						n.velocity,
					);
				} catch {
					/* 单音符失败跳过 */
				}
			}
		}
		// 离线渲染进度点
		if (typeof raw.suspend === "function") {
			for (let i = 1; i <= 10; i++) {
				const st = Math.min((i / 10) * total, total - 0.001);
				try {
					void raw.suspend(st).then(() => {
						onProgress("audio", i / 20 + 0.05);
						void raw.resume();
					});
				} catch {
					break;
				}
			}
		}
		const toneBuf = await offline.render();
		const native = toneBuf.get();
		if (!native) throw new Error(t("ex.err.audioEmpty"));
		return native;
	} finally {
		setContext(prev);
	}
}

/** 逐帧定位到视频时间 videoT（含首尾留白）并渲染一帧；与 animate 的更新顺序一致 */
function renderExportFrame(
	frameIndex: number,
	fps: number,
	spec: ProjectSpec,
	derived: DerivedScore,
	cameraMotion?: { dt: number; snap: boolean; force?: boolean },
): void {
	const logicalFrame = exportFrameToLogical(frameIndex, fps);
	frameScope.begin("export", logicalFrame);
	try {
		const state = deterministicKernel.deriveAt(spec, derived, logicalFrame, spec.seed);
		lastSceneState = state;
		renderOnce(state, spec, derived, true, cameraMotion);
	} catch (error) {
		frameScope.abort(error instanceof Error ? error.message : String(error));
		throw error;
	} finally {
		frameScope.end();
	}
}

async function exportVideoFile(
	opts: VideoExportOpts,
	onProgress: ExportProgress,
	isCancelled: () => boolean,
	onDegrade?: (info: VideoDegradeInfo) => Promise<VideoDegradeChoice>,
): Promise<void> {
	let total = dispTotal();
	if (!allElems.length) throw new Error(t("ex.noScore"));
	if (total <= 0.05) throw new Error(t("ex.err.emptyTimeline"));
	if (typeof VideoEncoder === "undefined") {
		const ios =
			/iPhone|iPad|iPod/i.test(navigator.userAgent) ||
			(/Safari/i.test(navigator.userAgent) && !/Chrom|Edg/i.test(navigator.userAgent));
		throw new Error(t(ios ? "ex.err.webcodecsIos" : "ex.err.webcodecs"));
	}

	const cancel = () => {
		if (isCancelled()) {
			const e = new Error(t("ex.cancelled"));
			e.name = "AbortError";
			throw e;
		}
	};

	// 挂起交互播放与动画循环，独占 renderer
	player?.pause();
	const savedTime = player?.currentTime ?? 0;
	const savedCamera = { focusX, camAnchorX, camFollowing, cameraFollowBallId };
	clearAllTrailHist();
	ballEnded = false;
	for (const bt of ballTracks)
		for (const b of bt.pool) b.userData.hit = false;

	const view = visibleViewRect();
	// 画面比例框（与顶栏辅助虚线同一 contain 口径，画在「顶栏以下可视区」里）：
	// source = 整个可视区；其余 = 按比例居中裁掉两边
	const rc = (() => {
		const ratio = opts.ratio === "source" ? null : ratioById(opts.ratio);
		if (ratio === null || !Number.isFinite(ratio) || ratio <= 0) return { x: view.x, y: view.y, w: view.w, h: view.h };
		const c = cropRectFor(view.w, view.h, ratio);
		return { x: view.x + c.x, y: view.y + c.y, w: c.w, h: c.h };
	})();
	// 设备上限取顶栏「设备与性能」的 DevicePolicy（含手动档位 / 性能模式 / 自定义上限）；
	// 浏览器编码能力按真实分辨率与帧率探测。自动降级前必须经过 onDegrade 明确告知用户。
	const policy = getDevicePolicy();
	const planReq = {
		wantHeight: QUALITY_HEIGHT[opts.quality],
		wantFps: opts.fps,
		aspect: rc.w / rc.h,
		bitrateMul: BITRATE_TIER_MUL[opts.bitrateTier],
		policy,
		probe: probeEncodeSupport,
	};
	let chosen = await planVideoConfig(planReq);
	if (!chosen) throw new Error(t("ex.err.h264"));
	let forced = false;
	if (chosen.degraded) {
		const reasons: string[] = [];
		if (chosen.policyCapped)
			reasons.push(
				t("ex.degrade.policy", {
					tier: chosen.policyLimit.tier,
					h: chosen.policyLimit.maxHeight,
					fps: chosen.policyLimit.maxFps,
				}),
			);
		if (chosen.browserCapped)
			reasons.push(
				t("ex.degrade.browser", {
					wantH: chosen.requestedH,
					wantFps: chosen.requestedFps,
					h: chosen.h,
					fps: chosen.fps,
				}),
			);
		if (onDegrade) {
			const choice = await onDegrade({
				requested: {
					width: chosen.requestedW,
					height: chosen.requestedH,
					fps: chosen.requestedFps,
				},
				actual: { width: chosen.w, height: chosen.h, fps: chosen.fps },
				reasons,
				policyCapped: chosen.policyCapped,
				browserCapped: chosen.browserCapped,
				policyLimit: chosen.policyLimit,
			});
			if (choice === "cancel") {
				const e = new Error(t("ex.cancelled"));
				e.name = "AbortError";
				throw e;
			}
			if (choice === "force") {
				const forcedPlan = await planVideoConfig({ ...planReq, forceOriginal: true });
				if (!forcedPlan) throw new Error(t("ex.err.h264"));
				chosen = forcedPlan;
				forced = true;
				console.info(
					"[导出] 用户选择无视风险，按原清晰度导出：",
					`${chosen.w}×${chosen.h} · ${chosen.fps}fps`,
				);
			} else {
				console.info("[导出] 用户接受视频参数降级：", reasons.join("；"));
			}
		} else {
			console.info("[导出] 视频参数降级：", reasons.join("；"));
		}
	}
	const cfg = chosen;

	flushLegacySpec();
	const frozenSpec = editor!.frozenSnapshot();
	const frozenDerived = ensureDerivedScore(frozenSpec);
	const exportEpoch = epoch.value;
	const exportRevision = frozenSpec.revision;
	total = frozenDerived.total;
	const exporter = new VideoExporter(renderer.domElement);
	const previewSnapshot = PreviewSnapshot.capture(renderer, camera, bloom, water);
	const recording = new RecordingController(editor!, frameGraph);
	renderer.setPixelRatio(1);
	recording.prewarm(cfg.w, cfg.h);
	exportHold = true;
	try {
		bloom.setSize(cfg.w, cfg.h);
		trailResolution.set(cfg.w, cfg.h);
		// 离线音频渲染期间也挂起实时循环，避免与导出争抢主线程/GPU。
		let audio: AudioBuffer | undefined;
		if (opts.includeAudio && player && player.tracks.length) {
			try {
				onProgress("audio", 0.02, t("ex.note.audio"));
				audio = await renderExportAudio(
					player.tracks,
					total,
					(audioTime) => toDisp(toVisTime(audioTime)),
					onProgress,
				);
			} catch (e) {
				console.warn("[导出] 音频离线渲染失败，将导出无声视频：", e);
				audio = undefined;
			}
		}
		cancel();
		// GPU 只渲染裁剪区域：全画面按 cfg.h/rc.h 等比放大后，用 viewOffset 取中间那块
		{
			const scale = cfg.h / rc.h;
			const fullW = Math.max(2, Math.round(view.w * scale));
			const fullH = Math.max(2, Math.round(view.h * scale));
			camera.aspect = fullW / fullH;
			camera.setViewOffset(
				fullW,
				fullH,
				rc.x * scale,
				rc.y * scale,
				rc.w * scale,
				rc.h * scale,
			);
		}
		updateSceneProjection(camera, effectiveProjection(), radius);
		clearAllTrailHist();
		await renderer.compileAsync(scene, camera);
		recording.startCapture();

		onProgress(
			"video",
			0,
			`${cfg.w}×${cfg.h} · ${cfg.fps}fps${audio ? "" : t("ex.note.muted")}`,
		);
		let exportFrameIndex = 0;
		await exporter.export({
			fps: cfg.fps,
			duration: total,
			bitrate: cfg.bitrate,
			mode: audio ? "av" : "video-only",
			...(audio ? { audio } : {}),
			filename: exportBaseName() + ".mp4",
			codec: "h264",
			forceCodec: forced,
			onProgress: (stage: string, pct: number) => {
				if (stage.includes("audio")) onProgress("audio", 0.95, t("ex.note.encAudio"));
				else if (stage === "Encoding") onProgress("video", pct);
				else if (stage === "Done") onProgress("done", 1);
				else onProgress("finalizing", pct, t("ex.note.packMp4"));
			},
			beforeFrame: (frame: number) => {
				if (renderer.getContext().isContextLost())
					throw new DOMException("Export context lost", "AbortError");
				if (epoch.value !== exportEpoch || editor!.spec.revision !== exportRevision)
					throw new Error("Export state changed while encoding");
				exportFrameIndex = frame;
			},
			onSeek: () => {
				cancel();
				renderExportFrame(exportFrameIndex, cfg.fps, frozenSpec, frozenDerived, {
					dt: 1 / cfg.fps,
					snap: exportFrameIndex === 0,
					force: true,
				});
			},
			onRenderFrame: (_time: number) => {
				cancel();
			},
		});
		recording.startFlush();
		onProgress("done", 1);
	} catch (e) {
		if (isCancelled()) {
			try {
				exporter.cancel(); // 主动关闭编码器，避免 abort 后仍在排队
			} catch {
				/* noop */
			}
		}
		throw e;
	} finally {
		exportHold = false;
		recording.finish();
		previewSnapshot.restore();
		resize();
		clearAllTrailHist();
		for (const bt of ballTracks)
			for (const b of bt.pool) b.userData.hit = false;
		ballEnded = false;
		player?.seek(savedTime);
		player?.pause();
		visTime = toVisTime(savedTime);
		focusX = savedCamera.focusX;
		camAnchorX = savedCamera.camAnchorX;
		camFollowing = savedCamera.camFollowing;
		cameraFollowBallId = savedCamera.cameraFollowBallId;
		applyCam(false);
		relightToCurrent();
		flushLegacySpec();
		replayQueuedInputs();
	}
}

/**
 * 当前画面图片导出：把可视区（或按比例居中裁剪后的区域）以 DPI 倍率
 * 直接渲染成 PNG。做法与视频导出同源——临时放大 drawing buffer、
 * 用 viewOffset 只渲染裁剪区，再同步 toDataURL 抓帧（保证与实时画面
 * 完全一致，含 bloom 后处理）。
 */
async function exportImageFile(
	opts: ImageExportOpts,
	onProgress: ExportProgress,
): Promise<void> {
	if (!allElems.length) throw new Error(t("ex.noScore"));
	if (opts.mode === "vector") return exportVectorFile(opts, onProgress);

	const savedTime = player?.currentTime ?? 0;
	const savedCamera = { focusX, camAnchorX, camFollowing, cameraFollowBallId };
	player?.pause();
	flushLegacySpec();
	const frozenSpec = editor!.frozenSnapshot();
	const frozenDerived = ensureDerivedScore(frozenSpec);
	const imageEpoch = epoch.value;
	const savedVisualTime = savedTime + frozenSpec.time.avOffsetSec;
	const imageLogicalFrame = Math.round((savedVisualTime - frozenDerived.visualStart) * 60);

	const view = visibleViewRect();
	// 画面比例：source = 整个可视区；其余 = 按比例居中裁掉两边（与视频同一口径）
	const rc = (() => {
		const ratio = opts.ratio === "source" ? null : ratioById(opts.ratio);
		if (ratio === null || !Number.isFinite(ratio) || ratio <= 0) return { x: view.x, y: view.y, w: view.w, h: view.h };
		const c = cropRectFor(view.w, view.h, ratio);
		return { x: view.x + c.x, y: view.y + c.y, w: c.w, h: c.h };
	})();

	// DPI 以 96 为 1×；输出像素 = 可视区 CSS 像素 × 倍率
	const mul = Math.max(1, opts.dpi / 96);
	const maxDim = Math.min(8192, renderer.capabilities.maxTextureSize || 8192);
	let outW = Math.max(2, Math.round(rc.w * mul));
	let outH = Math.max(2, Math.round(rc.h * mul));
	if (outW > maxDim || outH > maxDim) {
		// 超显卡上限时等比缩到上限（避免 toDataURL 出空白图）
		const k = Math.min(maxDim / outW, maxDim / outH);
		outW = Math.max(2, Math.floor(outW * k));
		outH = Math.max(2, Math.floor(outH * k));
	}

	const previewSnapshot = PreviewSnapshot.capture(renderer, camera, bloom, water);
	const recording = new RecordingController(editor!, frameGraph);
	renderer.setPixelRatio(1);
	recording.prewarm(outW, outH);
	exportHold = true; // 独占 renderer，暂停实时动画循环
	try {
		onProgress("preparing", 0.25, `${outW}×${outH}`);
		bloom.setSize(outW, outH);
		trailResolution.set(outW, outH);
		{
			const scale = outH / rc.h;
			const fullW = Math.max(2, Math.round(view.w * scale));
			const fullH = Math.max(2, Math.round(view.h * scale));
			camera.aspect = fullW / fullH;
			camera.setViewOffset(
				fullW,
				fullH,
				rc.x * scale,
				rc.y * scale,
				rc.w * scale,
				rc.h * scale,
			);
		}
		updateSceneProjection(camera, effectiveProjection(), radius);
		await renderer.compileAsync(scene, camera);
		if (renderer.getContext().isContextLost())
			throw new DOMException("Export context lost", "AbortError");
		if (epoch.value !== imageEpoch || editor!.spec.revision !== frozenSpec.revision)
			throw new Error("Export state changed while preparing image");
		recording.startCapture();

		// 与实时画面一致：走选择性 bloom 后处理再同步抓帧
		const mime = opts.rasterFormat || "image/png";
		const ext = mime === "image/jpeg" ? "jpg" : mime.split("/")[1] || "png";
		const quality = mime === "image/jpeg" ? 0.92 : undefined;
		let capture: Promise<Blob>;
		frameScope.begin("image", imageLogicalFrame);
		try {
			const state = deterministicKernel.deriveAt(frozenSpec, frozenDerived, imageLogicalFrame, frozenSpec.seed);
			lastSceneState = state;
			renderOnce(state, frozenSpec, frozenDerived, true, { dt: 1 / 60, snap: true, force: true });
			capture = new Promise<Blob>((resolve, reject) => {
				renderer.domElement.toBlob(
					(b) => (b ? resolve(b) : reject(new Error("canvas toBlob failed"))),
					mime,
					quality,
				);
			});
		} catch (error) {
			frameScope.abort(error instanceof Error ? error.message : String(error));
			throw error;
		} finally {
			frameScope.end();
		}
		recording.startFlush();
		onProgress("finalizing", 0.9, t("ex.note.packImage"));
		const blob = await capture;
		downloadBlob(blob, exportBaseName() + "." + ext);
		onProgress("done", 1);
	} finally {
		exportHold = false;
		recording.finish();
		previewSnapshot.restore();
		resize();
		clearAllTrailHist();
		player?.seek(savedTime);
		player?.pause();
		visTime = toVisTime(savedTime);
		focusX = savedCamera.focusX;
		camAnchorX = savedCamera.camAnchorX;
		camFollowing = savedCamera.camFollowing;
		cameraFollowBallId = savedCamera.cameraFollowBallId;
		applyCam(false);
		relightToCurrent();
		flushLegacySpec();
		replayQueuedInputs();
	}
}

// ── 矢量 SVG 导出（SVGRenderer 真矢量） + 预览 ───────────────────────
/** 探测浏览器原生支持的位图编码格式（返回 MIME 列表） */
function probeRasterFormats(): string[] {
	const candidates = [
		"image/png",
		"image/jpeg",
		"image/webp",
		"image/avif",
		"image/bmp",
	];
	const c = document.createElement("canvas");
	c.width = 2;
	c.height = 2;
	const out: string[] = [];
	for (const t of candidates) {
		try {
			const url = c.toDataURL(t);
			if (url.startsWith("data:" + t)) out.push(t);
		} catch {
			/* 不支持则跳过 */
		}
	}
	return out.length ? out : ["image/png"];
}

/** 与位图导出同相机、同裁剪口径，渲染一帧矢量 SVG 字符串 */
function renderVectorSvgString(opts: ImageExportOpts, outW: number, outH: number): string {
	const view = visibleViewRect();
	const ratio = opts.ratio === "source" ? view.w / Math.max(1, view.h) : ratioById(opts.ratio);
	const rc = ratio === null || !Number.isFinite(ratio) || ratio <= 0
		? { x: view.x, y: view.y, w: view.w, h: view.h }
		: (() => {
				const c = cropRectFor(view.w, view.h, ratio);
				return { x: view.x + c.x, y: view.y + c.y, w: c.w, h: c.h };
		  })();

	const prevAspect = camera.aspect;
	const scale = outH / rc.h;
	const fullW = Math.max(2, Math.round(container.clientWidth * scale));
	const fullH = Math.max(2, Math.round(container.clientHeight * scale));
	let str = "";
	try {
		camera.aspect = fullW / fullH;
		camera.setViewOffset(fullW, fullH, rc.x * scale, rc.y * scale, rc.w * scale, rc.h * scale);
		camera.updateMatrixWorld(true);
		updateSceneProjection(camera, effectiveProjection(), radius);
		const built = buildOutlineSvg(scene, camera, {
			width: outW,
			height: outH,
			strokeColor: opts.svg.strokeColor,
			strokeWidth: opts.svg.strokeWidth,
			fillSource: opts.svg.fillSource,
			fillColor: opts.svg.fillColor,
			background: opts.svg.background,
			backgroundColor: opts.svg.bgColor,
			includeModel: opts.svg.includeModel,
			includePaths: opts.svg.includePaths,
			includeBalls: opts.svg.includeBalls,
			includeHelpers: opts.svg.includeHelpers,
			includeBackground: opts.svg.includeBackground,
		}, { stage, ballGroup, trailGroup, bgGroup, backplate });
		if (built.warnings.length) console.info("[SVG]", built.warnings.map(w => w.message).join("；"));
		str = built.svg;
	} finally {
		camera.aspect = prevAspect;
		camera.clearViewOffset();
		updateSceneProjection(camera, effectiveProjection(), radius);
		camera.updateMatrixWorld(true);
	}
	return str;
}

/** 矢量模式：导出 SVG 文件 */
async function exportVectorFile(
	opts: ImageExportOpts,
	onProgress: ExportProgress,
): Promise<void> {
	if (!allElems.length) throw new Error(t("ex.noScore"));
	const savedTime = player?.currentTime ?? 0;
	const savedCamera = { focusX, camAnchorX, camFollowing, cameraFollowBallId };
	player?.pause();

	// 输出以 width 为基准，按实际裁剪比例归一化高度，避免画面变形
	const view = visibleViewRect();
	const ratio = opts.ratio === "source" ? view.w / Math.max(1, view.h) : ratioById(opts.ratio);
	const rc = ratio !== null && Number.isFinite(ratio) && ratio > 0
		? cropRectFor(view.w, view.h, ratio)
		: { w: view.w, h: view.h };
	void rc; // 高度由用户输入决定；比例只负责切换时的联动与预览裁剪。
	const outW = Math.max(100, Math.min(8000, Math.round(Number.isFinite(opts.svg.width) ? opts.svg.width : 1920)));
	// 比例切换时 UI 会按比例算高度；用户随后可独立调整输出高度，不能在导出时强行覆盖。
	const outH = Math.max(100, Math.min(8000, Math.round(Number.isFinite(opts.svg.height) ? opts.svg.height : (outW * rc.h) / Math.max(1, rc.w))));
	onProgress("preparing", 0.25, `${outW}×${outH}`);

	exportHold = true;
	try {
		onProgress("finalizing", 0.85, t("ex.note.packImage"));
		const svg = renderVectorSvgString(opts, outW, outH);
		const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
		downloadBlob(blob, exportBaseName() + ".svg");
		onProgress("done", 1);
	} finally {
		exportHold = false;
		resize();
		clearAllTrailHist();
		player?.seek(savedTime);
		player?.pause();
		visTime = toVisTime(savedTime);
		focusX = savedCamera.focusX;
		camAnchorX = savedCamera.camAnchorX;
		camFollowing = savedCamera.camFollowing;
		cameraFollowBallId = savedCamera.cameraFollowBallId;
		applyCam(false);
		relightToCurrent();
	}
}

/** 生成贴近实际导出的预览图（dataURL）；失败返回 null */
function capturePreviewImage(opts: ImageExportOpts): string | null {
	try {
		const view = visibleViewRect();
		const ratio = opts.ratio === "source" ? null : ratioById(opts.ratio);
		const rc = ratio !== null && Number.isFinite(ratio) && ratio > 0
			? (() => {
					const c = cropRectFor(view.w, view.h, ratio);
					return { x: view.x + c.x, y: view.y + c.y, w: c.w, h: c.h };
			  })()
			: { x: view.x, y: view.y, w: view.w, h: view.h };
		// 预览降采样：矢量预览生成较重，缩小尺寸减少渲染开销（导出时仍是完整尺寸）
		const maxW = 320;
		const dstW = maxW;
		const dstH = Math.max(80, Math.round((maxW * rc.h) / rc.w));

		if (opts.mode === "vector") {
			const svg = renderVectorSvgString(opts, dstW, dstH);
			return "data:image/svg+xml;base64," + btoa(unescape(encodeURIComponent(svg)));
		}

		frameScope.begin("preview-capture");
		try {
			bloom.renderFrame();
			const dpr = renderer.getPixelRatio();
			const c = document.createElement("canvas");
			c.width = dstW;
			c.height = dstH;
			const ctx = c.getContext("2d");
			if (!ctx) return null;
			ctx.drawImage(
				renderer.domElement,
				rc.x * dpr,
				rc.y * dpr,
				rc.w * dpr,
				rc.h * dpr,
				0,
				0,
				dstW,
				dstH,
			);
			return c.toDataURL("image/png");
		} finally {
			frameScope.end();
		}
	} catch {
		return null;
	}
}


// 装配完成上报：模块顶层求值到此全部走完。中途抛错时这两行不会执行，
// index.html 里的内联看门狗据此把「本页控件没装上」显式报出来（横幅 + 修复页签自检项），
// 而不是留下「页面看着正常、下拉全没了」的静默半初始化状态。
const reportAssembled = (window as unknown as { __lumiReady?: () => void })
	.__lumiReady;
reportAssembled?.();
