import * as THREE from "three";
import {
	activeDrawRange,
	dedupeRing,
	extractFeatureEdges,
	multiPolygonToPath,
	normalFacesCamera,
	pathData,
	screenPolygonFromPoints,
	signedArea,
	unionScreenPolygons,
	type Point2,
} from "./svg-outline-geometry";

export type SvgFillSource = "material" | "solid" | "none";
export type SvgBackground = "transparent" | "solid" | "scene";

export interface SvgOutlineOptions {
	width: number;
	height: number;
	strokeColor: string;
	strokeWidth: number;
	fillSource: SvgFillSource;
	fillColor: string;
	background: SvgBackground;
	backgroundColor: string;
	includeModel: boolean;
	includePaths: boolean;
	includeBalls: boolean;
	includeHelpers: boolean;
	includeBackground: boolean;
}

export interface SvgExportWarning {
	kind: "textured" | "unsupported" | "degenerate";
	count: number;
	message: string;
}

interface ExportItem {
	object: THREE.Object3D;
	category: "score" | "path" | "ball" | "helper" | "background";
	pathIdx: number;
	matrix: THREE.Matrix4;
}

interface Ring3 {
	points: THREE.Vector3[];
	normal: THREE.Vector3;
	depth: number;
}

const _camSpace = new THREE.Vector3();
const _world = new THREE.Vector3();
const _normalMatrix = new THREE.Matrix3();

function hexColor(color: THREE.Color): string {
	return "#" + color.getHexString(THREE.SRGBColorSpace);
}

function materialColor(object: THREE.Object3D, fallback = 0xcccccc): THREE.Color {
	const mesh = object as THREE.Mesh;
	const raw = mesh.material;
	const mats = Array.isArray(raw) ? raw : raw ? [raw] : [];
	// 文字盒/多材质几何体不能拿第一个侧面色代表所有面；取出现最多的有效颜色。
	const counts = new Map<string, { color: THREE.Color; n: number }>();
	for (const mat of mats) {
		const color = (mat as THREE.MeshStandardMaterial | undefined)?.color;
		if (!color) continue;
		const hex = color.getHexString();
		const rec = counts.get(hex);
		if (rec) rec.n++;
		else counts.set(hex, { color: color.clone(), n: 1 });
	}
	return [...counts.values()].sort((a, b) => b.n - a.n)[0]?.color ?? new THREE.Color(fallback);
}

function materialOpacity(object: THREE.Object3D): number {
	const mesh = object as THREE.Mesh;
	const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
	return THREE.MathUtils.clamp(mat?.opacity ?? 1, 0, 1);
}

function categoryOf(object: THREE.Object3D, roots: Required<Pick<SvgSceneRoots, "stage" | "ballGroup" | "trailGroup" | "bgGroup">>): ExportItem["category"] | null {
	let p: THREE.Object3D | null = object;
	let underBall = false;
	while (p) {
		if (p === roots.bgGroup) return "background";
		if (p === roots.trailGroup) return "ball";
		if (p === roots.stage) return "score";
		if (p === roots.ballGroup) {
			underBall = true;
			break;
		}
		p = p.parent;
	}
	if (!underBall) return null;
	// 从实际对象向上找到 ballGroup 前最近的语义节点。
	p = object;
	while (p && p !== roots.ballGroup) {
		const kind = p.userData.kind as string | undefined;
		if (kind === "trackArc") return "path";
		if (kind === "startLine" || kind === "endLine") return "helper";
		if (kind === "ball" || kind === "splitBall") return "ball";
		if (kind === "ballHalo") return null;
		p = p.parent;
	}
	return null;
}

export interface SvgSceneRoots {
	stage: THREE.Group;
	ballGroup: THREE.Group;
	trailGroup: THREE.Group;
	bgGroup: THREE.Group;
	backplate?: THREE.Object3D;
}

function collectItems(scene: THREE.Object3D, roots: SvgSceneRoots): ExportItem[] {
	const required = roots as Required<Pick<SvgSceneRoots, "stage" | "ballGroup" | "trailGroup" | "bgGroup">>;
	const items: ExportItem[] = [];
	scene.updateMatrixWorld(true);
	scene.traverse((object) => {
		if (!(object as THREE.Mesh).isMesh && !(object as THREE.Line).isLine) return;
		if (!object.visible || object.userData.hiddenByStyle === true) return;
		const category = categoryOf(object, required);
		if (!category) return;
		if (category === "score" && object === roots.backplate) return;
		if ((object as THREE.Sprite).isSprite) return;
		const rawMaterial = (object as THREE.Mesh).material as THREE.Material | THREE.Material[];
		const mat = Array.isArray(rawMaterial) ? rawMaterial[0] : rawMaterial;
		if (!mat || mat.visible === false || mat.opacity <= 0.001) return;
		if ((mat as THREE.ShaderMaterial).isShaderMaterial) return;
		items.push({
			object,
			category,
			pathIdx: Number(object.userData.pathIdx ?? object.parent?.userData.pathIdx ?? 0) || 0,
			matrix: object.matrixWorld.clone(),
		});
	});
	return items;
}

/** 在相机空间将近平面外侧的线段裁掉，避免透视除法产生超长反相线段。 */
function clipNear(a: THREE.Vector3, b: THREE.Vector3, camera: THREE.PerspectiveCamera, near = camera.near): [THREE.Vector3, THREE.Vector3] | null {
	const ca = a.clone().applyMatrix4(camera.matrixWorldInverse);
	const cb = b.clone().applyMatrix4(camera.matrixWorldInverse);
	const za = ca.z, zb = cb.z; // 可见区 z <= -near
	if (za > -near && zb > -near) return null;
	if (za <= -near && zb <= -near) return [a, b];
	const t = (-near - za) / (zb - za);
	const cut = ca.clone().lerp(cb, THREE.MathUtils.clamp(t, 0, 1));
	const worldCut = cut.applyMatrix4(camera.matrixWorld);
	return za > -near ? [worldCut, b] : [a, worldCut];
}

/** Sutherland–Hodgman 近平面裁剪：返回相机空间多边形，不能只删除近平面后的顶点。 */
function clipPolygonNearCamera(points: THREE.Vector3[], camera: THREE.PerspectiveCamera): THREE.Vector3[] {
	const near = -Math.max(0.05, camera.near);
	const input = points.map(p => p.clone().applyMatrix4(camera.matrixWorldInverse));
	const output: THREE.Vector3[] = [];
	for (let i = 0; i < input.length; i++) {
		const a = input[i]!, b = input[(i + 1) % input.length]!;
		const ain = a.z <= near, bin = b.z <= near;
		if (ain) output.push(a);
		if (ain !== bin) {
			const t = (near - a.z) / (b.z - a.z);
			output.push(a.clone().lerp(b, THREE.MathUtils.clamp(t, 0, 1)));
		}
	}
	return output;
}

function makeProjector(camera: THREE.PerspectiveCamera, width: number, height: number) {
	return (world: THREE.Vector3): Point2 | null => {
		_camSpace.copy(world).applyMatrix4(camera.matrixWorldInverse);
		if (_camSpace.z > -camera.near - 0.01) return null;
		_world.copy(world).project(camera);
		if (!Number.isFinite(_world.x) || !Number.isFinite(_world.y) || !Number.isFinite(_world.z)) return null;
		return { x: (_world.x + 1) * width / 2, y: (1 - _world.y) * height / 2 };
	};
}

function pointInRing(p: Point2, ring: Point2[]): boolean {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const a = ring[i]!, b = ring[j]!;
		if (((a.y > p.y) !== (b.y > p.y)) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
			inside = !inside;
	}
	return inside;
}

/** 根据包含关系设置外环/孔的绕向，nonzero 填充时不会把孔填死。 */
function orientRings(rings: Point2[][]): Point2[][] {
	return rings.map((ring, i) => {
		if (ring.length < 3) return ring;
		const p = ring[0]!;
		let depth = 0;
		for (let j = 0; j < rings.length; j++) {
			if (i === j || rings[j]!.length < 3) continue;
			if (pointInRing(p, rings[j]!)) depth++;
		}
		const area = signedArea(ring);
		const wantPositive = depth % 2 === 0;
		return (area > 0) === wantPositive ? ring : [...ring].reverse();
	});
}

/**
 * 提取每个朝向相机的平面/挤出面的边界环。
 * 同一平面内的三角剖分边被消去，只留下外轮廓和孔洞。
 */
export function extractPlanarRings(geometry: THREE.BufferGeometry, matrix: THREE.Matrix4, camera: THREE.Camera): Ring3[] {
	const pos = geometry.getAttribute("position");
	const index = geometry.getIndex();
	if (!pos) return [];
	const range = activeDrawRange(geometry);
	const groups = new Map<string, {
		normal: THREE.Vector3; d: number; edges: Map<string, { a: THREE.Vector3; b: THREE.Vector3; count: number }>;
	}>();
	const triCount = Math.floor((range.end - range.start) / 3);
	const va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3();
	const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), n = new THREE.Vector3();
	for (let t = 0; t < triCount; t++) {
		const at = range.start + t * 3;
		const ia = index ? index.getX(at) : at;
		const ib = index ? index.getX(at + 1) : at + 1;
		const ic = index ? index.getX(at + 2) : at + 2;
		va.fromBufferAttribute(pos, ia); vb.fromBufferAttribute(pos, ib); vc.fromBufferAttribute(pos, ic);
		e1.subVectors(vb, va); e2.subVectors(vc, va); n.crossVectors(e1, e2);
		if (n.lengthSq() < 1e-14) continue;
		n.normalize();
		const d = n.dot(va);
		const key = `${Math.round(n.x * 500)},${Math.round(n.y * 500)},${Math.round(n.z * 500)}|${Math.round(d * 1e4)}`;
		let group = groups.get(key);
		if (!group) { group = { normal: n.clone(), d, edges: new Map() }; groups.set(key, group); }
		for (const [a, b] of [[va, vb], [vb, vc], [vc, va]] as const) {
			const ka = `${Math.round(a.x * 1e4)},${Math.round(a.y * 1e4)},${Math.round(a.z * 1e4)}`;
			const kb = `${Math.round(b.x * 1e4)},${Math.round(b.y * 1e4)},${Math.round(b.z * 1e4)}`;
			const ek = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
			let rec = group.edges.get(ek);
			if (!rec) { rec = { a: a.clone(), b: b.clone(), count: 0 }; group.edges.set(ek, rec); }
			rec.count++;
		}
	}
	_normalMatrix.getNormalMatrix(matrix);
	const out: Ring3[] = [];
	for (const group of groups.values()) {
		const worldNormal = group.normal.clone().applyMatrix3(_normalMatrix).normalize();
		const center = new THREE.Vector3();
		let count = 0;
		for (const e of group.edges.values()) { center.add(e.a).add(e.b); count += 2; }
		if (!count) continue;
		center.multiplyScalar(1 / count).applyMatrix4(matrix);
		if (!normalFacesCamera(worldNormal, center, camera)) continue;
		const adj = new Map<string, Array<{ edge: string; from: string; to: string; a: THREE.Vector3 }>>();
		for (const [edgeId, e] of group.edges) {
			if (e.count !== 1) continue;
			const ka = `${Math.round(e.a.x * 1e4)},${Math.round(e.a.y * 1e4)},${Math.round(e.a.z * 1e4)}`;
			const kb = `${Math.round(e.b.x * 1e4)},${Math.round(e.b.y * 1e4)},${Math.round(e.b.z * 1e4)}`;
			for (const [from, to, a] of [[ka, kb, e.a], [kb, ka, e.b]] as const) {
				const list = adj.get(from) ?? [];
				list.push({ edge: edgeId, from, to, a });
				adj.set(from, list);
			}
		}
		const usedEdges = new Set<string>();
		for (const start of adj.keys()) {
			const first = adj.get(start)?.find(c => !usedEdges.has(c.edge));
			if (!first) continue;
			const ring: THREE.Vector3[] = [];
			let current = first;
			let guard = 0;
			while (current && guard++ < 20000) {
				if (usedEdges.has(current.edge)) break;
				usedEdges.add(current.edge);
				ring.push(current.a.clone().applyMatrix4(matrix));
				if (current.to === start) break;
				const next = adj.get(current.to)?.find(c => !usedEdges.has(c.edge));
				if (!next) break;
				current = next;
			}
			const clean = dedupeRing(ring);
			if (clean.length >= 3) out.push({ points: clean, normal: worldNormal, depth: center.distanceTo(camera.position) });
		}
	}
	return out;
}

/** 简化的球体/管道视轮廓：投影全部顶点，再取凸包仅适用于球体；管道由结构边中的开放边兜底。 */
function screenConvexHull(points: Point2[]): Point2[] {
	const pts = points.filter(p => Number.isFinite(p.x) && Number.isFinite(p.y)).sort((a, b) => a.x - b.x || a.y - b.y);
	if (pts.length < 3) return pts;
	const cross = (o: Point2, a: Point2, b: Point2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
	const lower: Point2[] = [];
	for (const p of pts) { while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop(); lower.push(p); }
	const upper: Point2[] = [];
	for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]!; while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop(); upper.push(p); }
	lower.pop(); upper.pop();
	return lower.concat(upper);
}

function geometryWorldVertices(mesh: THREE.Mesh, matrix: THREE.Matrix4, project: (p: THREE.Vector3) => Point2 | null, limit = 2400): Point2[] {
	const pos = mesh.geometry.getAttribute("position");
	if (!pos) return [];
	const range = activeDrawRange(mesh.geometry);
	const stride = Math.max(1, Math.floor((range.end - range.start) / limit));
	const out: Point2[] = [];
	const v = new THREE.Vector3();
	for (let i = range.start; i < range.end; i += stride) {
		const vertex = range.indexed ? mesh.geometry.getIndex()!.getX(i) : i;
		v.fromBufferAttribute(pos, vertex).applyMatrix4(matrix);
		const p = project(v);
		if (p) out.push(p);
	}
	return out;
}

/** 拖尾是“容量 × 24”的环状网格；只取当前 drawRange 覆盖的环，绝不读取未写入的零坐标。 */
function trailRingPolygons(mesh: THREE.Mesh, matrix: THREE.Matrix4, project: (p: THREE.Vector3) => Point2 | null): import("polygon-clipping").Polygon[] {
	const geometry = mesh.geometry;
	const pos = geometry.getAttribute("position");
	const index = geometry.getIndex();
	if (!pos || !index) return [];
	const range = activeDrawRange(geometry);
	const radial = 24;
	const ringCount = Math.floor((range.end - range.start) / (radial * 6)) + 1;
	const polygons: import("polygon-clipping").Polygon[] = [];
	const v = new THREE.Vector3();
	let previous: Point2[] | null = null;
	for (let ring = 0; ring < ringCount; ring++) {
		const points: Point2[] = [];
		const base = ring * radial;
		for (let k = 0; k < radial; k++) {
			v.fromBufferAttribute(pos, base + k).applyMatrix4(matrix);
			const p = project(v);
			if (p) points.push(p);
		}
		if (points.length >= 3) {
			const hull = screenConvexHull(points);
			const current = hull.length >= 3 ? hull : null;
			if (current && previous) {
				const bridge = screenConvexHull([...previous, ...current]);
				const poly = screenPolygonFromPoints(bridge);
				if (poly) polygons.push(poly);
			}
			previous = current;
		}
	}
	return polygons;
}

export function buildOutlineSvg(
	scene: THREE.Scene,
	camera: THREE.PerspectiveCamera,
	options: SvgOutlineOptions,
	roots: SvgSceneRoots,
): { svg: string; warnings: SvgExportWarning[]; pathCount: number } {
	const W = Math.max(1, Math.round(options.width));
	const H = Math.max(1, Math.round(options.height));
	const project = makeProjector(camera, W, H);
	const items = collectItems(scene, roots);
	const warnings: SvgExportWarning[] = [];
	const solid = options.fillSource === "solid";
	const noFill = options.fillSource === "none";
	const stroke = options.strokeColor;
	const groups: string[] = [];
	let pathCount = 0;

	const include = (category: ExportItem["category"]): boolean => {
		if (category === "score") return options.includeModel;
		if (category === "path") return options.includePaths;
		if (category === "ball") return options.includeBalls;
		if (category === "helper") return options.includeHelpers;
		return options.includeBackground;
	};
	const visibleItems = items.filter(i => include(i.category));

	// 背景：显式矩形，保证独立查看时不依赖 SVG 根节点 CSS。
	let background = "";
	if (options.background === "solid")
		background = `<rect id="background" width="${W}" height="${H}" fill="${options.backgroundColor}"/>`;
	else if (options.background === "scene" && scene.background instanceof THREE.Color)
		background = `<rect id="background" width="${W}" height="${H}" fill="${hexColor(scene.background)}"/>`;

	const byCategory = new Map<string, ExportItem[]>();
	for (const item of visibleItems) {
		const key = item.category === "ball" ? `ball:${item.pathIdx}` : item.category;
		const list = byCategory.get(key) ?? [];
		list.push(item); byCategory.set(key, list);
	}
	const categoryOrder: Record<ExportItem["category"], number> = {
		background: 0, score: 1, path: 2, ball: 3, helper: 4,
	};
	const orderedGroups = [...byCategory.entries()].sort(([a], [b]) => {
		const ca = a.split(":")[0] as ExportItem["category"];
		const cb = b.split(":")[0] as ExportItem["category"];
		return categoryOrder[ca] - categoryOrder[cb] || a.localeCompare(b);
	});

	for (const [key, list] of orderedGroups) {
		const category = list[0]!.category;
		const fills: string[] = [];
		const strokes: string[] = [];
		const ballPolygons: import("polygon-clipping").Polygon[] = [];
		let ballColor = new THREE.Color(options.fillColor);
		const ballColors = new Set<string>();
		const ballOpacities = new Set<string>();

		for (const item of list) {
			const obj = item.object as THREE.Mesh;
			if (!(obj as THREE.Mesh).isMesh) {
				// 轨迹/辅助线：投影真实线段，不生成三角面。
				const line = obj as unknown as THREE.Line;
				const pos = line.geometry.getAttribute("position");
				if (!pos) continue;
				let d = "";
				const range = activeDrawRange(line.geometry);
				const index = line.geometry.getIndex();
				const a = new THREE.Vector3(), b = new THREE.Vector3();
				const step = (line as unknown as THREE.LineSegments).isLineSegments ? 2 : 1;
				for (let i = range.start; i + 1 < range.end; i += step) {
					const ia = index ? index.getX(i) : i;
					const ib = index ? index.getX(i + 1) : i + 1;
					a.fromBufferAttribute(pos, ia).applyMatrix4(item.matrix);
					b.fromBufferAttribute(pos, ib).applyMatrix4(item.matrix);
					const clipped = clipNear(a, b, camera);
					if (!clipped) continue;
					const pa = project(clipped[0]), pb = project(clipped[1]);
					if (!pa || !pb) continue;
					d += `M${pa.x.toFixed(2)},${pa.y.toFixed(2)}L${pb.x.toFixed(2)},${pb.y.toFixed(2)}`;
				}
				if (d) strokes.push(`<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${options.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`);
				continue;
			}
			const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
			if ((mat as THREE.MeshStandardMaterial)?.map) {
				warnings.push({ kind: "textured", count: 1, message: "贴图文字/材质已使用纯色矢量降级" });
				// Canvas 贴图文字的背面只是纸色底板，无法可靠还原字形；不输出这块空白板。
				if (obj.geometry.type === "BoxGeometry" && obj.userData.src === undefined) continue;
			}
			const color = solid ? new THREE.Color(options.fillColor) : materialColor(obj);
			const opacity = materialOpacity(obj);
			if (category === "ball") {
				ballColor.copy(color);
				ballColors.add(hexColor(color));
				ballOpacities.add(opacity.toFixed(3));
				const kind = obj.userData.kind as string | undefined;
				if (kind === "ball" || kind === "splitBall") {
					const hull = screenConvexHull(geometryWorldVertices(obj, item.matrix, project));
					const poly = screenPolygonFromPoints(hull);
					if (poly) ballPolygons.push(poly);
				} else {
					// 拖尾：逐相邻截面连接，不能对整条弯曲管道取凸包（会把弯曲处填满）。
					ballPolygons.push(...trailRingPolygons(obj, item.matrix, project));
				}
				continue;
			}
			const rings = extractPlanarRings(obj.geometry, item.matrix, camera);
			const projected = rings.map(r => {
				const clipped = clipPolygonNearCamera(r.points, camera);
				const world = clipped.map(p => p.applyMatrix4(camera.matrixWorld));
				return world.map(project).filter((p): p is Point2 => !!p);
			});
			const valid = projected.filter(r => r.length >= 3);
			if (valid.length && !noFill) {
				const oriented = orientRings(valid);
				const d = oriented.map(r => pathData(r, true)).join("");
				if (d) fills.push(`<path d="${d}" fill="${hexColor(color)}" fill-opacity="${opacity}" fill-rule="nonzero"/>`);
			}
			// 结构边：只提取硬边/边界，不包含共面三角剖分线。
			const edges = extractFeatureEdges(obj.geometry, {
				normalAngleDeg: 30,
				frontOnly: true,
				camera,
				matrix: item.matrix,
			});
			let d = "";
			for (const [a0, b0] of edges) {
				const a = a0.clone().applyMatrix4(item.matrix), b = b0.clone().applyMatrix4(item.matrix);
				const clipped = clipNear(a, b, camera);
				if (!clipped) continue;
				const pa = project(clipped[0]), pb = project(clipped[1]);
				if (!pa || !pb) continue;
				// 排除完全落在画布外的线段（保留少量余量）。
				if (Math.max(pa.x, pb.x) < -100 || Math.min(pa.x, pb.x) > W + 100 || Math.max(pa.y, pb.y) < -100 || Math.min(pa.y, pb.y) > H + 100) continue;
				d += `M${pa.x.toFixed(2)},${pa.y.toFixed(2)}L${pb.x.toFixed(2)},${pb.y.toFixed(2)}`;
			}
			if (d) strokes.push(`<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${options.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`);
		}

		if (category === "ball" && ballPolygons.length) {
			const merged = unionScreenPolygons(ballPolygons);
			const d = multiPolygonToPath(merged);
			if (d) {
				// 同路径的球/尾只输出一个联合填充与一次外描边，避免接缝；
				// 材质颜色不一致时取第一个非空颜色，并在 desc 中明确这是统一矢量降级。
				if (ballColors.size > 1 || ballOpacities.size > 1) {
					warnings.push({ kind: "unsupported", count: 1, message: "同一路径的小球与拖尾在 SVG 中使用统一颜色和不透明度" });
				}
				const opacity = Math.min(1, ...[...ballOpacities].map(Number));
				if (!noFill) fills.push(`<path d="${d}" fill="${[...ballColors][0] ?? hexColor(ballColor)}" fill-opacity="${opacity}"/>`);
				strokes.push(`<path d="${d}" fill="none" stroke="${stroke}" stroke-opacity="${opacity}" stroke-width="${options.strokeWidth}" stroke-linejoin="round"/>`);
			}
		}
		if (!fills.length && !strokes.length) continue;
		pathCount += fills.length + strokes.length;
		groups.push(`<g id="${key.replace(/[^a-zA-Z0-9:_-]/g, "_")}" data-category="${category}">${fills.join("")}${strokes.join("")}</g>`);
	}

	const warningText = warnings.length
		? `<desc>${warnings.reduce((n, w) => n + w.count, 0)} 个贴图/不支持对象以纯色或省略处理；材质纹理、光照、辉光和粒子不进入 SVG。</desc>`
		: "<desc>轮廓矢量导出：共面填充、结构边与平滑物体外轮廓；无三角剖分内部边。</desc>";
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${warningText}${background}${groups.join("")}</svg>`;
	return { svg, warnings, pathCount };
}
