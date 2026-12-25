// 视频导出参数规划（纯逻辑，不依赖 DOM / three，可在 Node 下直接单测）。
//
// 两个口径：
//   1. 设备上限以顶栏「设备与性能」（shared/device-capabilities 的 DevicePolicy）为准：
//      exportMaxHeight / exportMaxFps 就是设备与性能面板里显示的导出上限，
//      手动档位、性能模式、自定义上限都会通过 getDevicePolicy() 反映到这里。
//   2. 浏览器编码能力用与 VideoExporter 相同的候选 codec 表按真实分辨率/帧率探测。
//      旧实现对任何分辨率都只探测 Baseline 3.1（avc1.42001f），1080p+ / 60fps 会被
//      误判为不支持而自动降级；现在按 H.264 level 的宏块数/吞吐上限挑选足够高的档位。

export type VideoQuality = "720p" | "1080p" | "1440p" | "2160p";
export type VideoBitrateTier = "low" | "mid" | "high";
export type VideoCodecPreference = "h264" | "h265";

export const QUALITY_HEIGHT: Record<VideoQuality, number> = {
	"720p": 720,
	"1080p": 1080,
	"1440p": 1440,
	"2160p": 2160,
};
export const HEIGHT_TIERS = [720, 1080, 1440, 2160] as const;
/** 码率档（面板 低/中/高）：中 = 原自动值 */
export const BITRATE_TIER_MUL: Record<VideoBitrateTier, number> = {
	low: 0.6,
	mid: 1,
	high: 1.6,
};

export interface CodecCandidate {
	codecString: string;
	muxerCodec: "avc" | "hevc";
	label: string;
	/** H.264 level 的最大宏块数（ITU-T H.264 Table A-1）；HEVC 不参与筛选 */
	maxMacroblocks: number;
	/** H.264 level 的最大每秒宏块数 */
	maxMacroblocksPerSec: number;
}

export const HEVC_CANDIDATES: CodecCandidate[] = [
	{ codecString: "hev1.1.6.L93.B0", muxerCodec: "hevc", label: "H.265 Main 10 (4K)", maxMacroblocks: Number.POSITIVE_INFINITY, maxMacroblocksPerSec: Number.POSITIVE_INFINITY },
	{ codecString: "hev1.1.6.L63.B0", muxerCodec: "hevc", label: "H.265 Main 10 (1080p)", maxMacroblocks: Number.POSITIVE_INFINITY, maxMacroblocksPerSec: Number.POSITIVE_INFINITY },
	{ codecString: "hvc1.1.6.L93.B0", muxerCodec: "hevc", label: "H.265 Main 10 (4K) alt", maxMacroblocks: Number.POSITIVE_INFINITY, maxMacroblocksPerSec: Number.POSITIVE_INFINITY },
];

// H.264/AVC 候选，按 level 从低到高排列（同一 level 先 Baseline 再 Main）。
// 按需选最低可用 level，比一律用最高档更利于播放端兼容。
export const H264_CANDIDATES: CodecCandidate[] = [
	{ codecString: "avc1.42E01F", muxerCodec: "avc", label: "H.264 Baseline 3.1", maxMacroblocks: 3600, maxMacroblocksPerSec: 108_000 },
	{ codecString: "avc1.4D001F", muxerCodec: "avc", label: "H.264 Main 3.1", maxMacroblocks: 3600, maxMacroblocksPerSec: 108_000 },
	{ codecString: "avc1.640028", muxerCodec: "avc", label: "H.264 High 4.0", maxMacroblocks: 8192, maxMacroblocksPerSec: 245_760 },
	{ codecString: "avc1.640032", muxerCodec: "avc", label: "H.264 High 5.0 (2K)", maxMacroblocks: 22080, maxMacroblocksPerSec: 589_824 },
	{ codecString: "avc1.640033", muxerCodec: "avc", label: "H.264 High 5.1 (4K@30)", maxMacroblocks: 36864, maxMacroblocksPerSec: 983_040 },
	{ codecString: "avc1.640034", muxerCodec: "avc", label: "H.264 High 5.2 (4K@60)", maxMacroblocks: 36864, maxMacroblocksPerSec: 2_073_600 },
];

export function macroblocksFor(width: number, height: number, fps: number): { count: number; perSec: number } {
	const mbW = Math.ceil(Math.max(1, width) / 16);
	const mbH = Math.ceil(Math.max(1, height) / 16);
	const count = mbW * mbH;
	return { count, perSec: count * Math.max(1, fps) };
}

/** 给定分辨率/帧率下满足 H.264 level 约束的候选（从低 level 到高 level；都不满足时只留最高档） */
export function h264CandidatesFor(width: number, height: number, fps: number): CodecCandidate[] {
	const need = macroblocksFor(width, height, fps);
	const fits = H264_CANDIDATES.filter(
		(c) => need.count <= c.maxMacroblocks && need.perSec <= c.maxMacroblocksPerSec,
	);
	return fits.length ? fits : [H264_CANDIDATES[H264_CANDIDATES.length - 1]!];
}

/** 候选顺序：h264 按 level 从低到高；h265 先 HEVC 再 H.264 */
export function codecCandidatesFor(
	width: number,
	height: number,
	fps: number,
	preference: VideoCodecPreference = "h264",
): CodecCandidate[] {
	const h264 = h264CandidatesFor(width, height, fps);
	if (preference !== "h265") return h264;
	return [...HEVC_CANDIDATES, ...h264];
}

/** 「无视风险，继续原清晰度导出不降级」时按目标尺寸直接挑选足够高的档位（不做浏览器探测） */
export function forcedCodecFor(
	width: number,
	height: number,
	fps: number,
	preference: VideoCodecPreference = "h264",
): CodecCandidate {
	if (preference === "h265") return HEVC_CANDIDATES[0]!;
	// h264CandidatesFor 已按 level 从低到高排列；取第一档即「刚好够用」的最低 level
	// （没有任何一档满足宏块约束时该函数只返回最高档 5.2）。
	return h264CandidatesFor(width, height, fps)[0]!;
}

export function bitrateFor(height: number, fps: number): number {
	const base =
		height <= 720
			? 6_000_000
			: height <= 1080
				? 10_000_000
				: height <= 1440
					? 18_000_000
					: 32_000_000;
	return Math.round(base * (fps >= 60 ? 1.5 : 1));
}

/** 宽度按比例取偶数并限制在 4096 内（与导出取景一致） */
export function evenWidth(height: number, aspect: number): number {
	const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
	let w = Math.round(height * a);
	w -= w % 2;
	if (w > 4096) w = 4096;
	return Math.max(2, w);
}

export interface EncodeProbeConfig {
	width: number;
	height: number;
	fps: number;
	bitrate: number;
}
export type EncodeProbe = (cfg: EncodeProbeConfig) => Promise<boolean>;

export interface VideoPlanPolicy {
	tier: number;
	exportMaxHeight: number;
	exportMaxFps: number;
}

export interface VideoPlanRequest {
	wantHeight: number;
	wantFps: number;
	aspect: number;
	bitrateMul?: number;
	/** 顶栏「设备与性能」的 DevicePolicy（取 tier / exportMaxHeight / exportMaxFps） */
	policy: VideoPlanPolicy;
	/** true = 用户选择「无视风险，继续原清晰度导出不降级」 */
	forceOriginal?: boolean;
	probe: EncodeProbe;
}

export interface VideoPlan {
	w: number;
	h: number;
	fps: number;
	bitrate: number;
	requestedW: number;
	requestedH: number;
	requestedFps: number;
	/** 实际参数低于用户所选 */
	degraded: boolean;
	/** 被顶栏「设备与性能」导出上限压低 */
	policyCapped: boolean;
	/** 被浏览器/硬件编码能力探测压低 */
	browserCapped: boolean;
	/** 用户明确无视风险、按原清晰度导出 */
	forced: boolean;
	policyLimit: { maxHeight: number; maxFps: number; tier: number };
}

/**
 * 从用户期望档位出发计算实际导出参数：
 * - 正常模式先受设备与性能导出上限约束，再从高到低探测浏览器可编码档位；
 * - forceOriginal=true 跳过设备上限与编码探测，保留用户所选清晰度/帧率（风险由用户承担）；
 * - 浏览器在设备上限内连最低档都不支持时返回 null（由调用方报 ex.err.h264）。
 */
export async function planVideoConfig(req: VideoPlanRequest): Promise<VideoPlan | null> {
	const aspect = Number.isFinite(req.aspect) && req.aspect > 0 ? req.aspect : 16 / 9;
	const wantH = Math.max(2, Math.round(req.wantHeight));
	const wantFps = Math.max(1, Math.round(req.wantFps));
	const mulRaw = req.bitrateMul;
	const mul = typeof mulRaw === "number" && Number.isFinite(mulRaw) && mulRaw > 0 ? mulRaw : 1;
	const wantW = evenWidth(wantH, aspect);
	const policyLimit = {
		maxHeight: req.policy.exportMaxHeight,
		maxFps: req.policy.exportMaxFps,
		tier: req.policy.tier,
	};
	const base = { requestedW: wantW, requestedH: wantH, requestedFps: wantFps, policyLimit };

	if (req.forceOriginal) {
		return {
			...base,
			w: wantW,
			h: wantH,
			fps: wantFps,
			bitrate: Math.round(bitrateFor(wantH, wantFps) * mul),
			degraded: false,
			policyCapped: false,
			browserCapped: false,
			forced: true,
		};
	}

	const maxH = Math.min(wantH, req.policy.exportMaxHeight);
	const maxFps = Math.min(wantFps, req.policy.exportMaxFps);
	const policyCapped = wantH > maxH || wantFps > maxFps;
	const heights: number[] = HEIGHT_TIERS.filter((h) => h <= maxH).reverse();
	if (!heights.length) heights.push(Math.max(2, maxH));
	const fpsOrder = [maxFps, ...([60, 30, 24] as const).filter((f) => f < maxFps)];
	for (const h of heights) {
		const w = evenWidth(h, aspect);
		for (const fps of fpsOrder) {
			const bitrate = Math.round(bitrateFor(h, fps) * mul);
			if (await req.probe({ width: w, height: h, fps, bitrate })) {
				const browserCapped = h < maxH || fps < maxFps;
				return {
					...base,
					w,
					h,
					fps,
					bitrate,
					degraded: h < wantH || fps < wantFps,
					policyCapped,
					browserCapped,
					forced: false,
				};
			}
		}
	}
	return null;
}
