import { describe, expect, it } from "vitest";
import * as THREE from "three";
import {
	activeDrawRange,
	extractFeatureEdges,
	multiPolygonToPath,
	screenPolygonFromPoints,
	signedArea,
	unionScreenPolygons,
} from "./svg-outline-geometry";

function box(w = 2, h = 2, d = 0.2): THREE.BoxGeometry {
	return new THREE.BoxGeometry(w, h, d);
}

describe("SVG outline geometry", () => {
	it("removes coplanar triangulation edges from a box face", () => {
		const edges = extractFeatureEdges(box(), { normalAngleDeg: 28 });
		// BoxGeometry has 12 hard structural edges, not 24 triangle edges.
		expect(edges.length).toBe(12);
	});

	it("keeps only boundary edges for an open plane", () => {
		const geo = new THREE.PlaneGeometry(4, 2, 4, 2);
		const edges = extractFeatureEdges(geo, { normalAngleDeg: 28 });
		// 只剩外框细分段，内部共面剖分边全部消失。
		expect(edges.length).toBe(12);
		expect(edges.every(([a, b]) => Math.abs(a.x) === 2 || Math.abs(b.x) === 2 || Math.abs(a.y) === 1 || Math.abs(b.y) === 1)).toBe(true);
	});

	it("uses index count for indexed drawRange and ignores unwritten vertices", () => {
		const geo = new THREE.BoxGeometry(2, 2, 0.2);
		const fullIndexCount = geo.getIndex()!.count;
		geo.setDrawRange(0, 6);
		expect(activeDrawRange(geo)).toEqual({ start: 0, end: 6, indexed: true });
		// 只绘制一个面的两个三角形：四条边界/结构边，不能扫描完整几何。
		expect(extractFeatureEdges(geo, { normalAngleDeg: 28 }).length).toBe(4);
		geo.setDrawRange(0, fullIndexCount);
	});

	it("unions overlapping ball and trail polygons without an internal seam", () => {
		const ball = screenPolygonFromPoints([
			{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }, { x: 0, y: 2 },
		])!;
		const trail = screenPolygonFromPoints([
			{ x: 1, y: 0.4 }, { x: 4, y: 0.4 }, { x: 4, y: 1.6 }, { x: 1, y: 1.6 },
		])!;
		const merged = unionScreenPolygons([ball, trail]);
		expect(merged.length).toBe(1);
		const path = multiPolygonToPath(merged);
		expect(path).toContain("M");
		expect(path).not.toContain("NaN");
		const area = merged.flat().reduce((sum, ring) => sum + Math.abs(signedArea(ring.map(([x, y]) => ({ x, y })))), 0);
		expect(area).toBeGreaterThan(6);
		expect(area).toBeLessThanOrEqual(8.01);
	});
});
