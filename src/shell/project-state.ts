// 工程 zip 的状态中枢：导出时收集「会话工程数据 + 本机偏好 + 3D 场景设置 + 已下载资源清单」，
// 导入时据此还原。sessionStorage 存随谱面走的工程数据；localStorage 存本机偏好（主题/语言/
// 音频/播放/悬浮窗位置等）。3D 场景整份 surf 由 3dpreview 持久化到 SURF_KEY，这里只搬运。
import { wholeUrl } from "../shared/soundfont-urls";
import {
	clearTrackPrefs,
	readTrackPrefs,
	writeTrackPrefs,
	type TrackPrefs,
} from "../shared/track-prefs";

export const PROJECT_VERSION = 2;
export const PROJECT_FILE = "project.json";
export const SURF_KEY = "lumiscore.surf3d";
/** 第五页「工具 ▾ → 相机」的状态（模式/焦点/球坐标/居中参数/自由位姿），main.ts 持久化 */
export const CAM_KEY = "lumiscore.cam3d";
/** 第五页「工具 ▾ → 时间」里的音画对齐（毫秒，localStorage）；首尾留白在 lumiscore.links 里 */
export const AV_KEY = "lumiscore.avOffset";

/** 随谱面传递的工程数据（sessionStorage） */
const SESSION_KEYS = [
	"lumiscore.name",
	"lumiscore.xml",
	"lumiscore.midi",
	"lumiscore.midiOrig",
	"lumiscore.layout",
	"lumiscore.scoreMeta",
	"lumiscore.symbolEdits",
	"lumiscore.links",
	"lumiscore.pathSvg",
	"lumiscore.trajShape",
	"lumiscore.dark2d",
	"lumiscore.scoreSource",
] as const;

/** 本机偏好（localStorage，全局非谱面专属）；悬浮窗位置/固定与逐谱自动连线策略另行收集 */
export const PREF_KEYS = [
	"lumiscore.theme",
	"lumiscore.motion",
	"lumiscore.accent",
	"lumiscore.locale",
	"lumiscore.playOriginal",
	"lumiscore.autoSoundfont",
	"lumiscore.autoPoll",
	"lumiscore.downloadMirror",
	"lumiscore.volume",
	"lumiscore.speed",
	"lumiscore.trailPct",
	"lumiscore.avOffset",
	"lumiscore.fontCacheLimit",
	"lumiscore.tracks.groupsExpanded",
	"lumiscore.nudgeSec",
	"lumiscore.deviceTier",
	"lumiscore.perfMode",
	"lumiscore.rendererMode",
	"lumiscore.customFpsLimit",
	"lumiscore.customDprLimit",
	"lumiscore.uiPreference",
	"lumiscore.uiMode",
	"lumiscore.uiOverride.select",
	"lumiscore.uiOverride.slider",
	"lumiscore.uiOverride.color",
	"lumiscore.uiOverride.dialog",
	"lumiscore.landscapeChrome",
	"lumiscore.recentColors",
	"lumiscore.svgTextToPath",
	"lumiscore.preset.active.v1",
	"lumiscore.preset.values.v1",
	"lumiscore.presets.user.v1",
] as const;

export interface ResourceEntry {
	id: string;
	category: string;
	name: string;
	bytes: number;
	downloadedAt: number;
	/** 重下直链/页面（font/piano 由程序自动管理，无手动链接） */
	url: string;
}

export interface ProjectState {
	version: number;
	app: string;
	exportedAt: string;
	/** 导出时所在步骤（1..5），导入后跳回该步 */
	step: number;
	name: string;
	session: Record<string, string>;
	prefs: Record<string, string>;
	surf: Record<string, unknown> | null;
	/** 第五页「工具 ▾ → 相机」状态（lumiscore.cam3d 整份搬运） */
	cam: Record<string, unknown> | null;
	/** 第五页「工具 ▾ → 时间」：首尾留白（=links 的 offStart/offEnd）+ 音画对齐（秒，与 lumiscore.avOffset 同口径） */
	time: { offStart?: number; offEnd?: number; avOffsetSec?: number } | null;
	resources: ResourceEntry[];
	/** 音轨偏好（音色/音量/静音/自定义轨名，随谱面走；用户勾选后打包） */
	trackPrefs?: TrackPrefs | null;
	/** 打包了音色文件本体时随附的署名（CC-BY 3.0，与 trackPrefs 同文件确保不丢） */
	soundfontAttribution?: string;
}

function readSS(k: string): string | null {
	try {
		return sessionStorage.getItem(k);
	} catch {
		return null;
	}
}
function readLS(k: string): string | null {
	try {
		return localStorage.getItem(k);
	} catch {
		return null;
	}
}

/** 已下载资源的重下链接：音色=FluidR3_GM 整包直链，贴图=Poly Haven 资产页 */
export function resourceUrl(category: string, id: string): string {
	if (category === "soundfont") return wholeUrl(id);
	if (category === "texture") return `https://polyhaven.com/a/${id}`;
	return "";
}

/** 直接读持久化的资源元数据（不依赖运行时驱动注册，任意页面都可收集） */
export function collectResources(): ResourceEntry[] {
	let meta: Record<
		string,
		{ category: string; name: string; bytes: number; downloadedAt: number }
	> = {};
	try {
		meta = JSON.parse(readLS("lumiscore.resMeta") || "{}");
	} catch {
		meta = {};
	}
	return Object.entries(meta).map(([id, m]) => ({
		id,
		category: m.category,
		name: m.name,
		bytes: m.bytes,
		downloadedAt: m.downloadedAt,
		url: resourceUrl(m.category, id),
	}));
}

export interface CollectOpts {
	/** 含 MusicXML（默认 true） */
	xml?: boolean;
	/** 含标准 MIDI（默认 true） */
	midi?: boolean;
	/** 含原始 MIDI（默认 true） */
	origMidi?: boolean;
	/** 含本机偏好 + 3D 场景设置（默认 true） */
	prefs?: boolean;
	/** 含已下载资源清单（默认 true） */
	resources?: boolean;
	/** 含第五页相机状态（默认 true） */
	cam?: boolean;
	/** 含第五页时间设置（首尾留白/音画对齐，默认 true） */
	time?: boolean;
	/** 含音轨偏好（音色/音量/静音/自定义轨名，默认 true） */
	trackPrefs?: boolean;
}

export function collectProjectState(
	step: number,
	opts: CollectOpts = {},
): ProjectState {
	const wantPrefs = opts.prefs !== false;
	const wantRes = opts.resources !== false;
	const wantCam = opts.cam !== false;
	const wantTime = opts.time !== false;
	const session: Record<string, string> = {};
	for (const k of SESSION_KEYS) {
		const v = readSS(k);
		if (v !== null) session[k] = v;
	}
	if (opts.xml === false) delete session["lumiscore.xml"];
	if (opts.midi === false) delete session["lumiscore.midi"];
	if (opts.origMidi === false) delete session["lumiscore.midiOrig"];
	const name = session["lumiscore.name"] ?? "score";

	const prefs: Record<string, string> = {};
	if (wantPrefs) {
		for (const k of PREF_KEYS) {
			const v = readLS(k);
			if (v !== null) prefs[k] = v;
		}
		// 悬浮窗位置/固定（lumiscore.float.*）与逐谱自动连线策略（lumiscore.policy.<曲名>）
		try {
			for (let i = 0; i < localStorage.length; i++) {
				const k = localStorage.key(i);
				if (k?.startsWith("lumiscore.float.")) {
					const v = localStorage.getItem(k);
					if (v !== null) prefs[k] = v;
				}
			}
		} catch {
			/* noop */
		}
		const policyKey = `lumiscore.policy.${name}`;
		const pv = readLS(policyKey);
		if (pv !== null) prefs[policyKey] = pv;
	}

	let surf: Record<string, unknown> | null = null;
	if (wantPrefs) {
		try {
			surf = JSON.parse(readLS(SURF_KEY) ?? "null");
		} catch {
			surf = null;
		}
	}

	// 相机状态：lumiscore.cam3d 整份搬运（模式/焦点/球坐标/居中参数/自由位姿）
	let cam: Record<string, unknown> | null = null;
	if (wantCam) {
		try {
			cam = JSON.parse(readLS(CAM_KEY) ?? "null");
		} catch {
			cam = null;
		}
	}

	// 时间设置：首尾留白取 lumiscore.links 的 offStart/offEnd（与第三页同源），
	// 音画对齐取 localStorage（秒，main.ts setAvOffset 同口径）。
	let time: ProjectState["time"] = null;
	if (wantTime) {
		const value: NonNullable<ProjectState["time"]> = {};
		try {
			const links = JSON.parse(readSS("lumiscore.links") ?? "null") as {
				offStart?: unknown;
				offEnd?: unknown;
			} | null;
			if (links?.offStart !== undefined && Number.isFinite(Number(links.offStart)))
				value.offStart = Number(links.offStart);
			if (links?.offEnd !== undefined && Number.isFinite(Number(links.offEnd)))
				value.offEnd = Number(links.offEnd);
		} catch {
			/* 无 links 数据 */
		}
		const avRaw = readLS(AV_KEY);
		if (avRaw !== null && avRaw.trim() !== "" && Number.isFinite(Number(avRaw)))
			value.avOffsetSec = Number(avRaw);
		if (Object.keys(value).length) time = value;
	}

	// 音轨偏好：随谱面走（键含曲名），与本机偏好分开收集
	let trackPrefs: TrackPrefs | null = null;
	if (opts.trackPrefs !== false) {
		const tp = readTrackPrefs(name);
		if (Object.keys(tp).length) trackPrefs = tp;
	}

	return {
		version: PROJECT_VERSION,
		app: "星跃谱 LumiScore",
		exportedAt: new Date().toISOString(),
		step,
		name,
		session,
		prefs,
		surf,
		cam,
		time,
		resources: wantRes ? collectResources() : [],
		trackPrefs,
	};
}

export interface ApplyProjectOpts {
	/** keep = 保留当前偏好配置；replace = 旧版全量替换语义 */
	preferences?: "keep" | "replace";
}

/** 还原工程状态：先清掉旧会话工程数据再写入，避免残留上一页/上一谱的脏数据。返回应跳去的步骤。 */
export function applyProjectState(state: ProjectState, opts: ApplyProjectOpts = {}): number {
	const replacePrefs = opts.preferences === "replace";
	try {
		for (const k of SESSION_KEYS) sessionStorage.removeItem(k);
		for (const [k, v] of Object.entries(state.session ?? {})) {
			sessionStorage.setItem(k, v);
		}
	} catch {
		/* noop */
	}
	try {
		if (replacePrefs) {
			// 旧版全量替换语义：包内没有的偏好/场景/相机不得沿用本机旧曲状态。
			for (const k of PREF_KEYS) localStorage.removeItem(k);
			const dynamicKeys: string[] = [];
			for (let i = 0; i < localStorage.length; i++) {
				const k = localStorage.key(i);
				if (k?.startsWith("lumiscore.float.") || k?.startsWith("lumiscore.policy.")) dynamicKeys.push(k);
			}
			for (const k of dynamicKeys) localStorage.removeItem(k);
			localStorage.removeItem(SURF_KEY);
			localStorage.removeItem(CAM_KEY);
			localStorage.removeItem(AV_KEY);
			for (const [k, v] of Object.entries(state.prefs ?? {})) {
				localStorage.setItem(k, v);
			}
			if (state.surf) localStorage.setItem(SURF_KEY, JSON.stringify(state.surf));
			if (state.cam) localStorage.setItem(CAM_KEY, JSON.stringify(state.cam));
		}
		if (Array.isArray(state.resources) && state.resources.length)
			localStorage.setItem("lumiscore.resourceRestore", JSON.stringify(state.resources));
		else localStorage.removeItem("lumiscore.resourceRestore");
		// 音轨偏好属于谱面数据（不是本机偏好）：包里有就还原，不受 preferences 开关影响；
		// 包内未包含时必须清掉本机同名曲目的旧偏好，否则导入新工程会串上本机旧音色/音量。
		const scoreKey = state.session?.["lumiscore.name"] ?? state.name ?? "score";
		if (state.trackPrefs && typeof state.trackPrefs === "object" && Object.keys(state.trackPrefs).length) {
			writeTrackPrefs(scoreKey, state.trackPrefs);
		} else {
			clearTrackPrefs(scoreKey);
		}
	} catch {
		/* noop */
	}
	// 时间设置：仅写包内实际存在的字段；未包含时间时同时删掉 links 中的旧留白。
	try {
		const raw = sessionStorage.getItem("lumiscore.links");
		const links = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
		if (links) {
			delete links.offStart;
			delete links.offEnd;
			if (state.time?.offStart !== undefined) links.offStart = state.time.offStart;
			if (state.time?.offEnd !== undefined) links.offEnd = state.time.offEnd;
			sessionStorage.setItem("lumiscore.links", JSON.stringify(links));
		}
		if (replacePrefs && state.time?.avOffsetSec !== undefined)
			localStorage.setItem(AV_KEY, String(state.time.avOffsetSec));
		if (replacePrefs && state.surf && state.time?.offStart !== undefined) {
			const surf = { ...state.surf, flightMs: Math.round(state.time.offStart * 1000) };
			localStorage.setItem(SURF_KEY, JSON.stringify(surf));
		}
	} catch {
		/* noop */
	}
	const step = Number(state.step);
	return step >= 1 && step <= 5 ? step : 2;
}
