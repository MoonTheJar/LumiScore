import * as THREE from "three";

interface MaterialEntry {
	original: THREE.Material | THREE.Material[];
	converted: THREE.MeshToonMaterial[];
	levelKey: string;
}

interface SourceState {
	color: number;
	emissive: number;
	intensity: number;
	opacity: number;
	map: THREE.Texture | null;
	side: THREE.Side;
}

/**
 * 三渲二临时材质：按对象颜色做有限色阶，不修改原 PBR 材质引用。
 * 缓存以 mesh 为条目：每帧只恢复/替换受影响对象，不再 scene.traverse 两次，
 * 也不把临时状态写进 userData。乐谱重建后脱离场景的条目会在 restore 时释放。
 */
export class ToonMaterialOverride {
	private materials = new Map<string, THREE.MeshToonMaterial>();
	private entries = new Map<THREE.Mesh, MaterialEntry>();
	private sourceStates = new WeakMap<THREE.MeshToonMaterial, SourceState>();
	private active = false;
	private needsScan = true;
	private levels = 3;

	setLevels(levels: number): void {
		this.levels = Math.max(1, Math.min(5, Math.round(levels)));
	}

	private keyOf(source: THREE.Material): string {
		return source.uuid + ":" + this.levels;
	}

	private materialFor(source: THREE.Material): THREE.MeshToonMaterial {
		const key = this.keyOf(source);
		let mat = this.materials.get(key);
		if (!mat) {
			mat = new THREE.MeshToonMaterial({ side: THREE.FrontSide });
			const colors = new Uint8Array(this.levels * 4);
			for (let i = 0; i < this.levels; i++) {
				const v = Math.round(90 + 165 * (i / Math.max(1, this.levels - 1)));
				colors[i * 4] = colors[i * 4 + 1] = colors[i * 4 + 2] = v;
				colors[i * 4 + 3] = 255;
			}
			const gradient = new THREE.DataTexture(colors, this.levels, 1, THREE.RGBAFormat);
			gradient.minFilter = THREE.NearestFilter;
			gradient.magFilter = THREE.NearestFilter;
			gradient.needsUpdate = true;
			mat.gradientMap = gradient;
			mat.userData.gradient = gradient;
			this.materials.set(key, mat);
		}
		return mat;
	}

	private convert(source: THREE.Material): THREE.MeshToonMaterial {
		const base = source as THREE.MeshStandardMaterial;
		const mat = this.materialFor(source);
		const color = base.color?.getHex() ?? 0xcccccc;
		const emissive = base.emissive?.getHex() ?? 0;
		const intensity = base.emissiveIntensity ?? 0;
		const opacity = base.opacity ?? 1;
		const map = base.map ?? null;
		const side = base.side;
		const state = this.sourceStates.get(mat);
		if (!state || state.color !== color || state.emissive !== emissive || state.intensity !== intensity || state.opacity !== opacity || state.map !== map || state.side !== side) {
			if (base.color) mat.color.setHex(color);
			const hasEmissive = !!base.emissive && (base.emissive.r + base.emissive.g + base.emissive.b) > 1e-6;
			if (hasEmissive && intensity > 0) mat.color.lerp(base.emissive, Math.min(0.45, intensity * 0.25));
			const transparent = opacity < 1;
			const layoutChanged = mat.transparent !== transparent || mat.map !== map || mat.side !== side;
			mat.opacity = opacity;
			mat.transparent = transparent;
			mat.depthWrite = !transparent;
			mat.side = side;
			// 每个面保留自己的贴图：文字盒只有 +z 正面有字形，侧面仍是纸色。
			mat.map = map;
			// 颜色/透明度只是 uniform 变化；只有 transparent/map 等布局变化才需要重编译。
			if (layoutChanged) mat.needsUpdate = true;
			this.sourceStates.set(mat, { color, emissive, intensity, opacity, map, side });
		}
		return mat;
	}

	invalidate(): void {
		this.needsScan = true;
	}

	begin(scene: THREE.Object3D, levels: number): void {
		this.active = true;
		this.setLevels(levels);
		const levelKey = String(this.levels);
		if (this.needsScan) {
			scene.traverse(object => {
				const mesh = object as THREE.Mesh;
				if (!mesh.isMesh || mesh.userData.noToon) return;
				const original = mesh.material;
				// 材质预设重建后 original 引用会变；不能因为 mesh 有条目就跳过。
				if (this.entries.get(mesh)?.original === original) return;
				const sources = Array.isArray(original) ? original : [original];
				if (!sources.length || sources.some(m => (m as THREE.ShaderMaterial).isShaderMaterial)) return;
				const converted = sources.map(source => this.convert(source));
				this.entries.set(mesh, { original, converted, levelKey });
				mesh.material = Array.isArray(original) ? converted : converted[0]!;
			});
			this.needsScan = false;
		}
		for (const [mesh, entry] of this.entries) {
			if (!mesh.parent) continue;
			const converted = Array.isArray(entry.original) ? entry.converted : entry.converted[0];
			if (mesh.userData.noToon) {
				if (mesh.material === converted) mesh.material = entry.original;
				this.entries.delete(mesh);
				this.pruneUnusedMaterials();
				continue;
			}
			// updateBallMaterials 可能直接替换原材质而不经过全量 invalidate；
			// 每帧用一次引用比较兜底，避免继续使用旧材质颜色。
			const original = mesh.material === converted ? entry.original : mesh.material;
			const sources = Array.isArray(original) ? original : [original];
			if (sources.some(m => (m as THREE.ShaderMaterial).isShaderMaterial)) {
				// 调用方已换成 Shader 时保留它；若当前仍是 Toon 副本，则恢复原 Shader。
				if (mesh.material === converted) mesh.material = entry.original;
				this.entries.delete(mesh);
				this.pruneUnusedMaterials();
				continue;
			}
			if (original !== entry.original || entry.levelKey !== levelKey) {
				entry.original = original;
				entry.converted = sources.map(source => this.convert(source));
				entry.levelKey = levelKey;
				this.pruneUnusedMaterials();
			} else {
				for (const source of sources) this.convert(source);
			}
			mesh.material = Array.isArray(original) ? entry.converted : entry.converted[0]!;
		}
	}

	restore(_scene?: THREE.Object3D): void {
		let removed = 0;
		for (const [mesh, entry] of this.entries) {
			if (mesh.material === (Array.isArray(entry.original) ? entry.converted : entry.converted[0])) {
				mesh.material = entry.original;
			}
			// 已从场景移除的对象不再保留引用；下次 prune 会释放其孤立色阶材质。
			if (!mesh.parent) {
				this.entries.delete(mesh);
				removed++;
			}
		}
		if (removed) this.pruneUnusedMaterials();
		this.active = false;
	}

	private pruneUnusedMaterials(): void {
		const retained = new Set<THREE.MeshToonMaterial>();
		for (const entry of this.entries.values()) for (const mat of entry.converted) retained.add(mat);
		for (const [key, mat] of this.materials) {
			if (retained.has(mat)) continue;
			(mat.userData.gradient as THREE.DataTexture | undefined)?.dispose();
			mat.dispose();
			this.materials.delete(key);
			this.sourceStates.delete(mat);
		}
	}

	/** 乐谱/球轨整体重建前调用：恢复仍在使用的原材质并释放全部色阶材质。 */
	disposeAll(): void {
		for (const [mesh, entry] of this.entries) {
			if (mesh.material === (Array.isArray(entry.original) ? entry.converted : entry.converted[0])) {
				mesh.material = entry.original;
			}
		}
		this.entries.clear();
		for (const mat of this.materials.values()) {
			(mat.userData.gradient as THREE.DataTexture | undefined)?.dispose();
			mat.dispose();
		}
		this.materials.clear();
		this.active = false;
		this.needsScan = true;
	}

	dispose(): void {
		this.disposeAll();
	}
}
