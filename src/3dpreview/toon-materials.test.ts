import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { ToonMaterialOverride } from "./toon-materials";

describe("ToonMaterialOverride", () => {
	it("restores original materials and refreshes a replaced source", () => {
		const scene = new THREE.Scene();
		const first = new THREE.MeshStandardMaterial({ color: new THREE.Color().setHex(0xff0000, THREE.SRGBColorSpace) });
		const second = new THREE.MeshStandardMaterial({ color: new THREE.Color().setHex(0x00ff00, THREE.SRGBColorSpace) });
		const mesh = new THREE.Mesh<THREE.BoxGeometry, THREE.Material | THREE.Material[]>(new THREE.BoxGeometry(1, 1, 1), first);
		scene.add(mesh);
		const override = new ToonMaterialOverride();
		try {
			override.begin(scene, 3);
			const red = mesh.material as THREE.MeshToonMaterial;
			expect(red.color.getHex(THREE.LinearSRGBColorSpace)).toBe(first.color.getHex(THREE.LinearSRGBColorSpace));
			override.restore(scene);
			expect(mesh.material).toBe(first);

			mesh.material = second;
			override.begin(scene, 3);
			const green = mesh.material as THREE.MeshToonMaterial;
			expect(green.color.getHex(THREE.LinearSRGBColorSpace)).toBe(second.color.getHex(THREE.LinearSRGBColorSpace));
			expect(green).not.toBe(red);
			override.restore(scene);
			expect(mesh.material).toBe(second);
		} finally {
			override.dispose();
			mesh.geometry.dispose();
			first.dispose();
			second.dispose();
		}
	});

	it("preserves per-face material arrays and restores the same array reference", () => {
		const scene = new THREE.Scene();
		const mats = Array.from({ length: 6 }, (_, i) => new THREE.MeshStandardMaterial({ color: i }));
		const mesh = new THREE.Mesh<THREE.BoxGeometry, THREE.Material | THREE.Material[]>(new THREE.BoxGeometry(1, 1, 1), mats);
		scene.add(mesh);
		const override = new ToonMaterialOverride();
		try {
			override.begin(scene, 2);
			expect(Array.isArray(mesh.material)).toBe(true);
			expect((mesh.material as THREE.MeshToonMaterial[])).toHaveLength(6);
			override.restore(scene);
			expect(mesh.material).toBe(mats);
		} finally {
			override.dispose();
			mesh.geometry.dispose();
			for (const mat of mats) mat.dispose();
		}
	});

	it("does not convert shader materials replaced into a previously converted mesh", () => {
		const scene = new THREE.Scene();
		const standard = new THREE.MeshStandardMaterial({ color: 0xff0000 });
		const shader = new THREE.ShaderMaterial({ vertexShader: "void main() { gl_Position = vec4(0.0); }" });
		const mesh = new THREE.Mesh<THREE.BoxGeometry, THREE.Material | THREE.Material[]>(new THREE.BoxGeometry(1, 1, 1), standard);
		scene.add(mesh);
		const override = new ToonMaterialOverride();
		try {
			override.begin(scene, 3);
			expect(mesh.material).toBeInstanceOf(THREE.MeshToonMaterial);
			mesh.material = shader;
			override.begin(scene, 3);
			expect(mesh.material).toBe(shader);
		} finally {
			override.dispose();
			mesh.geometry.dispose();
			standard.dispose();
			shader.dispose();
		}
	});
});
