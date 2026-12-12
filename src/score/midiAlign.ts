// ── 符头 ↔ 演奏事件对齐 + 每小节软矫正锚点（纯函数，零 DOM 依赖）────────
// 「单事件源」原则的落地：画面上每颗可发声符头都要绑到它自己的 MIDI 事件秒。
// 绑不上才允许调用方用第二时间源（Verovio timemap）兜底单个符头——一旦让第二
// 时间源接管整曲，两份网格的差异就表现为「球和音乐越听越不合」。

import type { XmlHead } from "../shared/auto-links";
import type { PlayEvent } from "./midiEvents";

/** 单处小节矫正的上限（秒）：再大就当作没对上，绝不允许把画面整段挪走 */
export const CORR_MAX = 1.5;
/** 矫正斜率上限：visTime = t + c(t) 对 t 的导数必须 ≥ 1−本值，否则小球会倒退 */
export const CORR_SLOPE = 0.5;
/** 锚点少于这个数量就不矫正（单点平移交给「音画对齐」滑轨） */
const CORR_MIN_ANCHORS = 2;

/**
 * 符头 ↔ 演奏事件单调对齐：同音高，且拍位经过全曲速度/前导偏移换算后落入同一时间窗。
 * 两侧允许多余项；MIDI 事件时间原样写入结果，不做二次时间矫正。
 */
function alignGroup(
	hs: readonly XmlHead[],
	evs: readonly PlayEvent[],
): Map<string, number> {
	if (!hs.length || !evs.length) return new Map();
	const headsByPitch = new Map<number, XmlHead[]>();
	const eventsByPitch = new Map<number, PlayEvent[]>();
	for (const h of hs) {
		if (h.midi === null) continue;
		const list = headsByPitch.get(h.midi) ?? [];
		list.push(h);
		headsByPitch.set(h.midi, list);
	}
	for (const e of evs) {
		const list = eventsByPitch.get(e.midi) ?? [];
		list.push(e);
		eventsByPitch.set(e.midi, list);
	}
	for (const list of headsByPitch.values()) list.sort((a, b) => a.onset - b.onset);
	for (const list of eventsByPitch.values()) list.sort((a, b) => a.time - b.time);
	const tolByPitch = new Map<number, number>();
	for (const [midi, events] of eventsByPitch) {
		let minGap = Infinity;
		for (let k = 1; k < events.length; k++) minGap = Math.min(minGap, events[k]!.time - events[k - 1]!.time);
		tolByPitch.set(midi, Number.isFinite(minGap) ? minGap : Infinity);
	}

	const orderedHeads = hs.slice().sort((a, b) => a.onset - b.onset || (a.midi ?? 0) - (b.midi ?? 0));
	const orderedEvents = evs.slice().sort((a, b) => a.time - b.time || a.midi - b.midi);
	const seedPairs: { onset: number; time: number; id?: string }[] = [];
	let i = 0,
		j = 0;
	while (i < orderedHeads.length && j < orderedEvents.length) {
		const h = orderedHeads[i]!;
		const e = orderedEvents[j]!;
		if (h.midi === e.midi) {
			seedPairs.push({ onset: h.onset, time: e.time, id: h.noteId ?? undefined });
			i++;
			j++;
			continue;
		}
		let nextHeadPitch = -1;
		let nextEventPitch = -1;
		for (let k = j + 1; k < Math.min(orderedEvents.length, j + 17); k++) {
			if (orderedEvents[k]!.midi === h.midi) { nextHeadPitch = k - j; break; }
		}
		for (let k = i + 1; k < Math.min(orderedHeads.length, i + 17); k++) {
			if (orderedHeads[k]!.midi === e.midi) { nextEventPitch = k - i; break; }
		}
		if (nextHeadPitch >= 0 && (nextEventPitch < 0 || nextHeadPitch <= nextEventPitch)) j++;
		else if (nextEventPitch >= 0) i++;
		else if (i / orderedHeads.length < j / orderedEvents.length) i++;
		else j++;
	}
	const addSeeds = (equalOnly: boolean): void => {
		for (const [midi, heads] of headsByPitch) {
			const events = eventsByPitch.get(midi);
			if (!events?.length || (equalOnly && heads.length !== events.length)) continue;
			const count = Math.min(heads.length, events.length);
			const samples = Math.min(64, count);
			for (let k = 0; k < samples; k++) {
				const f = samples > 1 ? k / (samples - 1) : 0;
				const hi = Math.round(f * (heads.length - 1));
				const ei = Math.round(f * (events.length - 1));
				seedPairs.push({ onset: heads[hi]!.onset, time: events[ei]!.time });
			}
		}
	};
	if (seedPairs.length < 8) addSeeds(true);
	if (seedPairs.length < 8) addSeeds(false);
	const estimateAffine = (pairs: { onset: number; time: number }[]): { scale: number; offset: number } => {
		const sorted = pairs.slice().sort((a, b) => a.onset - b.onset || a.time - b.time);
		const slopes: number[] = [];
		const step = Math.max(1, Math.floor(sorted.length / 64));
		for (let i = 0; i + step < sorted.length; i += step) {
			const a = sorted[i]!;
			const b = sorted[i + step]!;
			const span = b.onset - a.onset;
			if (span > 1e-6) slopes.push((b.time - a.time) / span);
		}
		const positive = slopes.filter((s) => Number.isFinite(s) && s > 1e-6).sort((a, b) => a - b);
		const scale = positive.length ? positive[Math.floor(positive.length / 2)]! : 1;
		return { scale, offset: median(sorted.map((p) => p.time - p.onset * scale)) };
	};
	const match = (scale: number, offset: number): Map<string, number> => {
		const out = new Map<string, number>();
		const used = new Set<PlayEvent>();
		for (const h of hs) {
			if (!h.noteId || h.midi === null) continue;
			const events = eventsByPitch.get(h.midi);
			if (!events?.length) continue;
			const predicted = h.onset * scale + offset;
			let lo = 0,
				hi = events.length;
			while (lo < hi) {
				const mid = (lo + hi) >>> 1;
				if (events[mid]!.time < predicted) lo = mid + 1;
				else hi = mid;
			}
			let best: PlayEvent | null = null;
			let bestDist = Infinity;
			for (let k = Math.max(0, lo - 3); k < Math.min(events.length, lo + 3); k++) {
				const e = events[k]!;
				if (used.has(e)) continue;
				const d = Math.abs(e.time - predicted);
				if (d < bestDist) {
					best = e;
					bestDist = d;
				}
			}
			if (!best) continue;
			const tol = Math.max(0.02, (tolByPitch.get(h.midi) ?? 0) * scale * 0.25);
			if (bestDist > tol) continue;
			out.set(h.noteId, best.time);
			used.add(best);
		}
		return out;
	};
	const initial = estimateAffine(seedPairs.slice(0, 256));
	let best = match(1, 0);
	let bestFit = { scale: 1, offset: 0 };
	const fitted = match(initial.scale, initial.offset);
	if (fitted.size > best.size) {
		best = fitted;
		bestFit = initial;
	}
	const orderedMap = new Map<string, number>();
	for (const p of seedPairs) if (p.id) orderedMap.set(p.id, p.time);
	if (orderedMap.size > best.size) {
		best = orderedMap;
		bestFit = initial;
	}
	if (best.size >= 2) {
		const onsetById = new Map(hs.map((h) => [h.noteId, h.onset]));
		const pairs = [...best].map(([id, time]) => ({ onset: onsetById.get(id) ?? 0, time }));
		const refined = estimateAffine(pairs);
		const next = match(refined.scale, refined.offset);
		if (next.size > best.size) {
			best = next;
			bestFit = refined;
		} else if (next.size === best.size) {
			const residuals = pairs.map((p) => p.time - (p.onset * bestFit.scale + bestFit.offset));
			const nextResiduals = [...next].map(([id, time]) => {
				const onset = onsetById.get(id) ?? 0;
				return time - (onset * refined.scale + refined.offset);
			});
			if (median(nextResiduals.map((v) => Math.abs(v))) <= median(residuals.map((v) => Math.abs(v)))) {
				best = next;
				bestFit = refined;
			}
		}
	}
	return best;
}

/** 多谱表/多 MIDI 轨先按谱表选匹配度最高的轨，再在轨内绑真实事件时间。 */
export function alignHeadsToEvents(
	hs: readonly XmlHead[],
	evs: readonly PlayEvent[],
): Map<string, number> {
	const headGroups = new Map<string, XmlHead[]>();
	const eventGroups = new Map<number, PlayEvent[]>();
	for (const h of hs) {
		const key = `${h.part}/${h.staff}`;
		const list = headGroups.get(key) ?? [];
		list.push(h);
		headGroups.set(key, list);
	}
	for (const e of evs) {
		const list = eventGroups.get(e.channel) ?? [];
		list.push(e);
		eventGroups.set(e.channel, list);
	}
	if (headGroups.size <= 1 && eventGroups.size <= 1) return alignGroup(hs, evs);
	const out = new Map<string, number>();
	for (const heads of headGroups.values()) {
		let best = new Map<string, number>();
		for (const events of eventGroups.values()) {
			const matched = alignGroup(heads, events);
			if (matched.size > best.size) best = matched;
		}
		for (const [id, time] of best) out.set(id, time);
	}
	return out;
}

export interface CorrAnchor {
	/** 播放头秒（实际发声网格上的锚点位置） */
	a: number;
	/** 该处画面秒要额外加的量 */
	c: number;
}

/** 中位数（就地排序） */
function median(xs: number[]): number {
	xs.sort((a, b) => a - b);
	return xs[Math.floor(xs.length / 2)] ?? 0;
}

/**
 * 每小节软矫正锚点：画面时间（连线用的量化网格）− 实际发声时间（播放源，
 * 可能是「原始演奏 MIDI」）。两源同一份数据时全为 0 → 矫正层等价不存在。
 * 一个小节取该小节内所有对得上号的符头的中位数差，锚在小节的发声起点上：
 * 单音的演奏处理不影响整段相位，整小节齐走才代表两源真的错开了。
 */
export function measureCorrectionAnchors(
	hs: readonly XmlHead[],
	visById: ReadonlyMap<string, number>,
	playedEvs: readonly PlayEvent[],
): CorrAnchor[] {
	if (!hs.length || !visById.size || !playedEvs.length) return [];
	const audById = alignHeadsToEvents(hs, playedEvs);
	if (!audById.size) return [];
	const byMeas = new Map<number, { a: number; d: number[] }>();
	for (const h of hs) {
		if (!h.noteId) continue;
		const v = visById.get(h.noteId);
		const a = audById.get(h.noteId);
		if (v === undefined || a === undefined) continue;
		const g = byMeas.get(h.measure) ?? { a, d: [] };
		g.a = Math.min(g.a, a);
		g.d.push(v - a);
		byMeas.set(h.measure, g);
	}
	const list: CorrAnchor[] = [];
	for (const g of byMeas.values())
		list.push({
			a: g.a,
			c: Math.max(-CORR_MAX, Math.min(CORR_MAX, median(g.d))),
		});
	list.sort((x, y) => x.a - y.a);
	// 相邻锚点之间限速，保证画面秒单调不减（小球不会往回走）
	for (let k = 1; k < list.length; k++) {
		const maxD = CORR_SLOPE * Math.max(1e-3, list[k]!.a - list[k - 1]!.a);
		const d = list[k]!.c - list[k - 1]!.c;
		if (Math.abs(d) > maxD) list[k]!.c = list[k - 1]!.c + Math.sign(d) * maxD;
	}
	// 只有一处锚 = 整体平移，那是「音画对齐」滑轨的活；两处以上才谈得上「每小节」
	return list.length >= CORR_MIN_ANCHORS ? list : [];
}

/** 播放头秒 → 矫正量：锚点之间线性过渡（位置连续、只有斜率折角，永不跳变） */
export function corrAt(A: readonly CorrAnchor[], t: number): number {
	if (!A.length) return 0;
	if (t <= A[0]!.a) return A[0]!.c;
	const n = A.length;
	if (t >= A[n - 1]!.a) return A[n - 1]!.c;
	let lo = 0,
		hi = n - 1;
	while (lo + 1 < hi) {
		const mid = (lo + hi) >> 1;
		if (A[mid]!.a <= t) lo = mid;
		else hi = mid;
	}
	const p = A[lo]!,
		q = A[hi]!;
	const span = q.a - p.a;
	if (span <= 1e-6) return p.c;
	return p.c + ((t - p.a) / span) * (q.c - p.c);
}

/**
 * 矫正映射的反函数：画面秒 v = a + corrAt(A, a) → 播放头秒 a。
 *
 * 锚点间是线性段，且 measureCorrectionAnchors 已把 |Δc/Δa| 限制在
 * CORR_SLOPE（<1），所以 f(a)=a+c(a) 严格递增（斜率 ≥ 0.5），反解唯一。
 * 端点外 corrAt 取首/末锚点常量，因此是 a = v − c。
 * 空表时恒等（标准 MIDI 播放即走这里，零开销）。
 */
export function audioAtVis(A: readonly CorrAnchor[], v: number): number {
	if (!A.length) return v;
	const first = A[0]!;
	const f0 = first.a + first.c;
	if (v <= f0) return v - first.c;
	const last = A[A.length - 1]!;
	const fN = last.a + last.c;
	if (v >= fN) return v - last.c;
	// 二分定位 v 落在哪一段（f 单调，f_k = a_k + c_k）
	let lo = 0;
	let hi = A.length - 1;
	while (lo + 1 < hi) {
		const mid = (lo + hi) >> 1;
		if (A[mid]!.a + A[mid]!.c <= v) lo = mid;
		else hi = mid;
	}
	const p = A[lo]!;
	const q = A[lo + 1]!;
	const fp = p.a + p.c;
	const fq = q.a + q.c;
	const df = fq - fp;
	if (df <= 1e-9) return p.a;
	const span = q.a - p.a;
	return p.a + ((v - fp) / df) * span;
}
