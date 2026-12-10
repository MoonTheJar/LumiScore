import * as THREE from "three";
import polygonClipping, { type MultiPolygon, type Polygon } from "polygon-clipping";

export interface Point2 { x: number; y: number }
export interface PathRing { points: Point2[]; closed: boolean }

const vA = new THREE.Vector3();
const vB = new THREE.Vector3();
const vC = new THREE.Vector3();
const e1 = new THREE.Vector3();
const e2 = new THREE.Vector3();
const normal = new THREE.Vector3();
const worldPoint = new THREE.Vector3();
const worldNormal = new THREE.Vector3();
const cameraBackward = new THREE.Vector3();
const normalMatrix = new THREE.Matrix3();

/** 透视用“指向相机位置”，正交必须统一用相机视线反方向，否则大幅面谱面的背面判断会错。 */
export function normalFacesCamera(n: THREE.Vector3, point: THREE.Vector3, camera: THREE.Camera): boolean {
	if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
		cameraBackward.setFromMatrixColumn(camera.matrixWorld, 2).normalize();
		return n.dot(cameraBackward) > 0;
	}
	return n.dot(camera.position.clone().sub(point).normalize()) > 0;
}

const POSITION_QUANTUM = 1e4;

/** BufferGeometry.drawRange 的 start/count 对 indexed 几何作用于索引，否则作用于顶点。 */
export function activeDrawRange(geometry: THREE.BufferGeometry): { start: number; end: number; indexed: boolean } {
	const pos = geometry.getAttribute("position");
	const index = geometry.getIndex();
	const total = index?.count ?? pos?.count ?? 0;
	const start = Math.max(0, Math.round(geometry.drawRange.start || 0));
	const rawCount = geometry.drawRange.count;
	const count = Number.isFinite(rawCount) ? Math.max(0, Math.round(rawCount)) : Math.max(0, total - start);
	return { start, end: Math.min(total, start + count), indexed: !!index };
}

function keyPoint(p: THREE.Vector3): string {
	// 32 位 BufferAttribute 与原始双精度 Shape 混合时会产生 ~1e-7 误差；
	// 1e-4 世界单位量化足以合并共享顶点，又不会吞掉谱面的细小孔洞。
	return `${Math.round(p.x * POSITION_QUANTUM)},${Math.round(p.y * POSITION_QUANTUM)},${Math.round(p.z * POSITION_QUANTUM)}`;
}

function samePoint(a: THREE.Vector3, b: THREE.Vector3): boolean {
	return Math.abs(a.x - b.x) < 1e-4 && Math.abs(a.y - b.y) < 1e-4 && Math.abs(a.z - b.z) < 1e-4;
}

/** 合并重复点，保留顺序；不修改输入向量。 */
export function dedupeRing(points: THREE.Vector3[]): THREE.Vector3[] {
	const out: THREE.Vector3[] = [];
	for (const p of points) {
		if (!out.length || !samePoint(out[out.length - 1]!, p)) out.push(p.clone());
	}
	if (out.length > 2 && samePoint(out[0]!, out[out.length - 1]!)) out.pop();
	return out;
}

/**
 * 从 indexed/non-indexed 三角网格中提取“平面区域边界 + 硬边”。
 * - 同一平面上的共享边会被消去，因此不会输出三角剖分内部线。
 * - 非共面但相邻的边保留为结构边。
 * - 返回的是三维线段；投影后可直接描边，平面填充则由 collectPlanarPolygons 处理。
 */
export function extractFeatureEdges(
	geometry: THREE.BufferGeometry,
	options: {
		normalAngleDeg?: number;
		includeBoundary?: boolean;
		smooth?: boolean;
		camera?: THREE.Camera;
		matrix?: THREE.Matrix4;
		frontOnly?: boolean;
	} = {},
): Array<[THREE.Vector3, THREE.Vector3]> {
	const pos = geometry.getAttribute("position");
	if (!pos) return [];
	const index = geometry.getIndex();
	const range = activeDrawRange(geometry);
	const normalAngle = Math.cos(THREE.MathUtils.degToRad(options.normalAngleDeg ?? 28));
	const edgeMap = new Map<string, {
		a: THREE.Vector3; b: THREE.Vector3; count: number; normals: THREE.Vector3[]; front: boolean;
	}>();
	const triCount = Math.floor((range.end - range.start) / 3);
	for (let t = 0; t < triCount; t++) {
		const at = range.start + t * 3;
		const ia = index ? index.getX(at) : at;
		const ib = index ? index.getX(at + 1) : at + 1;
		const ic = index ? index.getX(at + 2) : at + 2;
		vA.fromBufferAttribute(pos, ia); vB.fromBufferAttribute(pos, ib); vC.fromBufferAttribute(pos, ic);
		e1.subVectors(vB, vA); e2.subVectors(vC, vA);
		normal.crossVectors(e1, e2);
		if (normal.lengthSq() < 1e-14) continue;
		normal.normalize();
		let front = true;
		if (options.frontOnly && options.camera && options.matrix) {
			worldPoint.copy(vA).add(vB).add(vC).multiplyScalar(1 / 3).applyMatrix4(options.matrix);
			worldNormal.copy(normal).applyMatrix3(normalMatrix.getNormalMatrix(options.matrix)).normalize();
			front = normalFacesCamera(worldNormal, worldPoint, options.camera);
		}
		const verts = [vA, vB, vC];
		for (let k = 0; k < 3; k++) {
			const a = verts[k]!;
			const b = verts[(k + 1) % 3]!;
			const ka = keyPoint(a), kb = keyPoint(b);
			const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
			let rec = edgeMap.get(key);
			if (!rec) {
				rec = { a: a.clone(), b: b.clone(), count: 0, normals: [], front: false };
				edgeMap.set(key, rec);
			}
			rec.count++;
			rec.front ||= front;
			if (rec.normals.length < 8) rec.normals.push(normal.clone());
		}
	}
	const out: Array<[THREE.Vector3, THREE.Vector3]> = [];
	for (const e of edgeMap.values()) {
		if (options.frontOnly && !e.front) continue;
		if (e.count === 1) {
			if (options.includeBoundary !== false) out.push([e.a, e.b]);
			continue;
		}
		if (options.smooth) continue;
		let hard = false;
		for (let i = 1; i < e.normals.length; i++) {
			if (e.normals[0]!.dot(e.normals[i]!) < normalAngle) { hard = true; break; }
		}
		if (hard) out.push([e.a, e.b]);
	}
	return out;
}

export function signedArea(points: Point2[]): number {
	let a = 0;
	for (let i = 0; i < points.length; i++) {
		const p = points[i]!, q = points[(i + 1) % points.length]!;
		a += p.x * q.y - q.x * p.y;
	}
	return a / 2;
}

export function pathData(points: Point2[], close = true, precision = 2): string {
	if (points.length < 2) return "";
	const f = (n: number): string => {
		const v = Math.abs(n) < 0.5 * 10 ** -precision ? 0 : n;
		return v.toFixed(precision);
	};
	let d = `M${f(points[0]!.x)},${f(points[0]!.y)}`;
	for (let i = 1; i < points.length; i++) d += `L${f(points[i]!.x)},${f(points[i]!.y)}`;
	if (close) d += "Z";
	return d;
}

export function multiPolygonToPath(poly: MultiPolygon | Polygon, precision = 2): string {
	// Polygon: [ring][point][x/y]；MultiPolygon: [polygon][ring][point][x/y]。
	const isMulti = typeof (poly as MultiPolygon)[0]?.[0]?.[0]?.[0] === "number";
	const multi: MultiPolygon = isMulti ? poly as MultiPolygon : [poly as Polygon];
	let d = "";
	for (const polygon of multi) {
		for (const ring of polygon) {
			const pts = ring.map(([x, y]) => ({ x, y }));
			if (pts.length >= 3) d += pathData(pts, true, precision);
		}
	}
	return d;
}

export type UnionGeometry = Parameters<typeof polygonClipping.union>;

export function unionScreenPolygons(polygons: Polygon[]): MultiPolygon {
	if (!polygons.length) return [];
	const rounded = polygons.map(poly => poly.map(ring => ring.map(([x, y]) => [
		Math.round(x * 100) / 100,
		Math.round(y * 100) / 100,
	])) as Polygon);
	try {
		return polygonClipping.union(rounded[0]!, ...rounded.slice(1));
	} catch {
		// 数值退化时不阻断整本导出；调用方可回退为独立轮廓。
		return rounded as MultiPolygon;
	}
}

export function screenPolygonFromPoints(points: Point2[]): Polygon | null {
	if (points.length < 3 || Math.abs(signedArea(points)) < 0.01) return null;
	const ring = points.map(p => [p.x, p.y] as [number, number]);
	ring.push(ring[0]!);
	return [ring];
}
