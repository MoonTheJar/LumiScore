import * as THREE from "three";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { extractFeatureEdges } from "./svg-outline-geometry";

interface BallOutline {
	source: THREE.Mesh;
	mesh: THREE.Mesh;
}

interface StaticChunk {
	positions: number[];
	sources: Set<THREE.Mesh>;
}

const _edge = new THREE.Vector3();

/** 三渲二：静态乐谱按空间块合并轮廓；球体使用背面扩张壳并随运动同步。 */
export class ToonOutlineLayer {
	readonly group = new THREE.Group();
	private lineMaterial: LineMaterial;
	private ballMaterial: THREE.MeshBasicMaterial;
	private color = new THREE.Color(0x171a1e);
	private width = 1.2;
	private w = 1;
	private h = 1;
	private balls: BallOutline[] = [];

	constructor() {
		this.group.name = "toon-outlines";
		this.group.visible = false;
		this.lineMaterial = new LineMaterial({
			color: this.color.getHex(),
			linewidth: this.width,
			worldUnits: false,
			transparent: true,
			depthTest: true,
			depthWrite: false,
		});
		this.ballMaterial = new THREE.MeshBasicMaterial({
			color: this.color.getHex(),
			side: THREE.BackSide,
			depthTest: true,
			depthWrite: false,
		});
	}

	setSize(w: number, h: number): void {
		this.w = Math.max(1, w);
		this.h = Math.max(1, h);
		this.lineMaterial.resolution.set(this.w, this.h);
	}

	setStyle(color: number, width: number): void {
		this.color.setHex(color);
		this.lineMaterial.color.copy(this.color);
		this.ballMaterial.color.copy(this.color);
		this.width = width;
		this.lineMaterial.linewidth = width;
		this.lineMaterial.resolution.set(this.w, this.h);
		for (const item of this.balls) this.syncBall(item);
	}

	private clearStaticLines(): void {
		for (const child of [...this.group.children]) {
			if (child.userData.toonBallOutline) continue;
			this.group.remove(child);
			(child as LineSegments2).geometry?.dispose();
		}
	}

	private clearBallOutlines(): void {
		for (const item of this.balls) this.group.remove(item.mesh);
		// 几何归原球所有；不能 dispose 共享球几何。
		this.balls = [];
	}

	clear(): void {
		this.clearStaticLines();
		this.clearBallOutlines();
	}

	rebuild(stage: THREE.Group, balls: THREE.Group, _trails: THREE.Group): void {
		this.clear();
		stage.updateMatrix();
		const chunks = new Map<number, StaticChunk>();
		for (const source of stage.children) {
			const mesh = source as THREE.Mesh;
			if (!mesh.isMesh || !mesh.geometry || mesh.userData.keepHidden) continue;
			const raw = mesh.material;
			const mats = Array.isArray(raw) ? raw : [raw];
			// 点亮 overlay 与底模共享几何，重复描边只会增加线段数。
			if (mats.some(m => (m as THREE.ShaderMaterial).isShaderMaterial)) continue;
			const edges = extractFeatureEdges(mesh.geometry, { normalAngleDeg: 34, includeBoundary: true });
			if (!edges.length) continue;
			const centerX = Number(mesh.userData.worldX ?? mesh.position.x) || 0;
			const key = Math.floor(centerX / 6);
			let chunk = chunks.get(key);
			if (!chunk) { chunk = { positions: [], sources: new Set() }; chunks.set(key, chunk); }
			chunk.sources.add(mesh);
			for (const [a, b] of edges) {
				_edge.copy(a).applyMatrix4(mesh.matrix);
				chunk.positions.push(_edge.x, _edge.y, _edge.z);
				_edge.copy(b).applyMatrix4(mesh.matrix);
				chunk.positions.push(_edge.x, _edge.y, _edge.z);
			}
		}
		for (const chunk of chunks.values()) {
			if (!chunk.positions.length) continue;
			const geo = new LineSegmentsGeometry();
			geo.setPositions(chunk.positions);
			const line = new LineSegments2(geo, this.lineMaterial);
			line.renderOrder = 4;
			line.frustumCulled = false;
			line.visible = true;
			line.userData.sources = [...chunk.sources];
			this.group.add(line);
		}
		for (const source of balls.children) {
			const mesh = source as THREE.Mesh;
			const kind = source.userData.kind as string | undefined;
			if (!mesh.isMesh || (kind !== "ball" && kind !== "splitBall")) continue;
			const outline = new THREE.Mesh(mesh.geometry, this.ballMaterial);
			outline.userData.toonBallOutline = true;
			outline.userData.noToon = true;
			outline.renderOrder = 5;
			outline.frustumCulled = false;
			this.group.add(outline);
			this.balls.push({ source: mesh, mesh: outline });
			this.syncBall({ source: mesh, mesh: outline });
		}
	}

	/** 视野裁剪会直接改 stage 子项 visible；块内任一源可见时显示合并线。 */
	updateVisibility(): void {
		if (!this.group.visible) return;
		for (const child of this.group.children) {
			const sources = child.userData.sources as THREE.Mesh[] | undefined;
			if (sources) child.visible = sources.some(source => source.visible);
		}
	}

	private syncBall(item: BallOutline): void {
		const { source, mesh } = item;
		const raw = source.material;
		const material = Array.isArray(raw) ? raw[0] : raw;
		mesh.visible = source.visible && (material?.opacity ?? 1) > 0.001;
		mesh.position.copy(source.position);
		mesh.quaternion.copy(source.quaternion);
		// 球体几何重建后引用会变化；只更换引用，不释放仍可能被新球使用的几何。
		if (mesh.geometry !== source.geometry) mesh.geometry = source.geometry;
		const expansion = 1 + Math.max(0.02, this.width * 0.055);
		mesh.scale.copy(source.scale).multiplyScalar(expansion);
	}

	/** 在 applySceneState 更新球位置之后、渲染之前调用。 */
	updateDynamic(): void {
		if (!this.group.visible) return;
		for (const item of this.balls) this.syncBall(item);
	}

	dispose(): void {
		this.clear();
		this.lineMaterial.dispose();
		this.ballMaterial.dispose();
	}
}
