// ── 选择性 Bloom（照测试台「环形轨迹小球基础场景.html」的四源结构移植）────────
// 全局 UnrealBloomPass 会把整幅画面（含白底）当光源，加色合成后把符头颜色糊掉。
// 这里改成：只有登记过的材质进发光缓冲，再与正常画面加色合成。
//
// 四条源：小球(含拖尾) / 点亮符头 / 底面 / 背景天空。
// 每条源两条滑轨：「亮度」改它在正式画面里的颜色，「光效」只改它在发光缓冲里的
// HDR 倍率（倍率 = 1 + 光效 × GLOW_GAIN），因此两者互不干扰。
// 光效为 0 的源会被置黑后才进发光缓冲 —— 不是跳过它：跳过的话它原本的亮度会直接
// 漏进缓冲，白底/亮底场景下等于把整幅糊成纯白（测试台实测：天空 100% + 光效 0.5
// → 全帧白；底面进缓冲时轨道线被提亮到白，等于擦掉谱面）。
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { FXAAShader } from "three/examples/jsm/shaders/FXAAShader.js";
import type { FrameGraph } from "../engine/frame/frame-graph";

/** 发光层：只有该层上的物体参与 bloom pass */
export const BLOOM_LAYER = 1;

/** 光效权重 → 发光缓冲里的 HDR 倍率增益 */
const GLOW_GAIN = 3;

/** 发光缓冲的明度口径（与 UnrealBloom 高通 / peakLuma 一致：Rec.601 luma）。
 *  红/暖色 luma≈0.3、纯蓝 luma≈0.11——同一光效下两者亮度差近 3 倍，高阈值时
 *  暖色过阈值出光晕、冷色被滤掉，这就是左右手光晕不一致的根因。 */
function bloomLuma(c: THREE.Color | undefined): number {
	return c ? 0.299 * c.r + 0.587 * c.g + 0.114 * c.b : 0;
}

export type GlowSource = "ball" | "lit" | "ground";

/** 一条要进发光缓冲的材质 + 它自己的光效权重。
 *  同一条源里不同材质可以不同（小球/点亮都能按路径各一份）。 */
export interface GlowMat {
	mat: THREE.Material;
	w: number;
}

/** 带自发光的那类材质（MeshStandardMaterial）；拖尾等 MeshBasicMaterial 没有 emissive */
type MaybeEmissive = THREE.Material & Partial<THREE.MeshStandardMaterial>;

export interface SelectiveBloom {
	/** 四条源的光效权重（0~1），由设置面板驱动 */
	glow: Record<GlowSource | "sky", number>;
	/** true=只让登记源发光；false=整幅画面走全局 Bloom */
	selective: boolean;
	/** 一帧：发光缓冲 → 还原材质 → 正常画面 + 加色合成 */
	renderFrame: () => void;
	setSize: (w: number, h: number) => void;
	setParams: (p: {
		strength?: number;
		radius?: number;
		threshold?: number;
	}) => void;
	params: () => { strength: number; radius: number; threshold: number };
	/** 发光缓冲里本帧最亮源的亮度（高通着色器同一口径）。
	 *  阈值高于它 = bloom 整层输出纯黑，strength/radius 全成空转——自动阈值靠这个数判定。 */
	peakLuma: () => number;
	/** 把 composer/pass 纳入统一 RenderTarget 与 pass 生命周期 */
	registerFrameGraph: (graph: FrameGraph) => void;
	/** 释放两个 composer 的渲染目标；renderer 被重建（切换设备）后必须调用 */
	dispose: () => void;
}

const BloomMixShader = {
	uniforms: { tBase: { value: null }, tBloom: { value: null } },
	vertexShader: /* glsl */ `
		varying vec2 vUv;
		void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
	fragmentShader: /* glsl */ `
		uniform sampler2D tBase;
		uniform sampler2D tBloom;
		varying vec2 vUv;
		void main() {
			vec4 b = texture2D(tBloom, vUv);
			vec4 s = texture2D(tBase, vUv);
			gl_FragColor = vec4(s.rgb + b.rgb, 1.0);
		}`,
};

/** 一帧内被改写的材质 + 还原所需信息 */
type GlowShot = {
	mat: MaybeEmissive;
	/** 被改写/还原的颜色对象（ShaderMaterial 无内置 color，改用 userData.glowColor） */
	colorRef: THREE.Color | undefined;
	color: THREE.Color; // 该颜色对象的原始值副本
	emissive: THREE.Color | undefined; // 自发光原始值副本
	emissiveIntensity: number;
};

export function createSelectiveBloom(opts: {
	renderer: THREE.WebGLRenderer;
	scene: THREE.Scene;
	camera: THREE.Camera;
	width: number;
	height: number;
	/** 发光缓冲（bloomComposer）渲染目标分辨率倍率：0.5 = 半分辨率（mix pass 采样时自然上采样） */
	renderScale?: number;
	/** 某条源本帧要发光的材质 + 各自光效权重（小球/点亮可按路径不同） */
	matsOf: (which: GlowSource) => Iterable<GlowMat>;
}): SelectiveBloom {
	const { renderer, scene, camera, matsOf } = opts;
	const renderScale = opts.renderScale ?? 0.5;
	const glow: Record<GlowSource | "sky", number> = {
		ball: 0,
		lit: 0,
		ground: 0,
		sky: 0,
	};
	let selective = true;
	let graph: FrameGraph | null = null;
	const renderComposer = (
		composer: EffectComposer,
		pass: { renderToScreen: boolean },
		reads: THREE.Texture[] = [],
	): void => {
		if (!graph) {
			composer.render();
			return;
		}
		graph.beginPass(pass);
		for (const texture of reads) graph.bindRead(texture);
		try {
			graph.assertNoFeedback(composer.writeBuffer);
			composer.render();
		} finally {
			for (const texture of reads) graph.unbindRead(texture);
			graph.endPass(pass);
		}
	};

	// 主相机只看普通层；Bloom 离屏渲染前会临时切到发光层。
	// 不能长期同时启用两层：球晕、圆晕等只用于发光缓冲，一旦进入主场景，
	// 就会在符头/地面上形成不应存在的白色贴片。
	camera.layers.set(0);

	// 发光缓冲按 renderScale 降分辨率渲染（合成时自然上采样），主 composer 保持全尺寸
	const bloomW = Math.max(1, Math.round(opts.width * renderScale));
	const bloomH = Math.max(1, Math.round(opts.height * renderScale));
	const bloomComposer = new EffectComposer(renderer);
	bloomComposer.renderToScreen = false;
	bloomComposer.setSize(bloomW, bloomH);
	const bloomRenderPass = new RenderPass(scene, camera);
	bloomRenderPass.clearAlpha = 1;
	bloomComposer.addPass(bloomRenderPass);
	const bloomPass = new UnrealBloomPass(
		new THREE.Vector2(bloomW, bloomH),
		1,
		0.5,
		0.25,
	);
	bloomComposer.addPass(bloomPass);

	const composer = new EffectComposer(renderer);
	composer.addPass(new RenderPass(scene, camera));
	const mixPass = new ShaderPass(BloomMixShader, "tBase");
	const tBloom = mixPass.uniforms.tBloom as THREE.IUniform;
	tBloom.value = bloomComposer.renderTarget2.texture;
	composer.addPass(mixPass);
	const fxaaPass = new ShaderPass(FXAAShader);
	composer.addPass(fxaaPass);
	const syncFxaa = (w: number, h: number): void => {
		const dpr = renderer.getPixelRatio();
		fxaaPass.uniforms.resolution!.value.set(1 / Math.max(1, w * dpr), 1 / Math.max(1, h * dpr));
	};
	composer.setSize(opts.width, opts.height);
	syncFxaa(opts.width, opts.height);

	// ── 池化对象：boostBloomColors 每帧只 copy / 复用，不 clone / 不 new ──
	// 同一材质跨帧复用同一个 shot 与 Color 副本；颜色副本 copy 代替 clone。
	const shotPool: GlowShot[] = [];
	const colorPool: THREE.Color[] = [];
	const emissivePool: THREE.Color[] = [];
	const seenMats = new Set<THREE.Material>();

	// 发光缓冲清屏色（复用，不每帧 new）：天空开着时往 bloomClearColor 里 copy 背景色
	// 再放大；天空关着时直接用常量黑（置黑 = 光效 0 的源不发光）。
	const blackColor = new THREE.Color(0x000000);
	const bloomClearColor = new THREE.Color();

	/** 取该材质要改写/还原的颜色对象：ShaderMaterial 无内置 color，用 userData.glowColor 顶替 */
	function colorRefOf(mat: MaybeEmissive): THREE.Color | undefined {
		const gcol = (mat.userData as { glowColor?: unknown } | undefined)?.glowColor;
		if (gcol instanceof THREE.Color) return gcol;
		return mat.color instanceof THREE.Color ? mat.color : undefined;
	}

	/** 把三类发光源的颜色按各自光效写进材质，返回还原所需的原始值 */
	function boostBloomColors(): { shots: GlowShot[]; active: number } {
		seenMats.clear();
		let n = 0;
		let active = 0;
		for (const which of ["ball", "lit", "ground"] as GlowSource[]) {
			for (const g of matsOf(which)) {
				const raw = g.mat;
				if (seenMats.has(raw)) continue;
				seenMats.add(raw);
				const w = g.w; // 逐材质的光效权重（同一条源里也能不同）
				const k = w * GLOW_GAIN;
				const mat = raw as MaybeEmissive;
				let shot = shotPool[n];
				if (!shot) {
					shot = shotPool[n] = {
						mat,
						colorRef: undefined,
						color: new THREE.Color(),
						emissive: undefined,
						emissiveIntensity: 1,
					};
				}
				shot.mat = mat;
				shot.colorRef = colorRefOf(mat);
				shot.emissiveIntensity = mat.emissiveIntensity ?? 1;
				// 复用颜色副本：copy 代替 clone
				let colorCopy = colorPool[n];
				if (!colorCopy) {
					colorCopy = new THREE.Color();
					colorPool[n] = colorCopy;
				}
				shot.color = colorCopy;
				if (shot.colorRef) colorCopy.copy(shot.colorRef);
				else colorCopy.setRGB(0, 0, 0);
				if (mat.emissive) {
					let emCopy = emissivePool[n];
					if (!emCopy) {
						emCopy = new THREE.Color();
						emissivePool[n] = emCopy;
					}
					emCopy.copy(mat.emissive);
					shot.emissive = emCopy;
				} else {
					shot.emissive = undefined;
				}
				n++;
				if (w <= 0) {
					// 光效 0：置黑，完全不进发光缓冲
					shot.colorRef?.setRGB(0, 0, 0);
					mat.emissive?.setRGB(0, 0, 0);
					if (mat.emissiveIntensity !== undefined) mat.emissiveIntensity = 0;
					continue;
				}
				// 光效只做 HDR 倍率，不抹平底色亮度；亮度仍由各自的「亮度」滑杆决定。
				active++;
				if (shot.colorRef) shot.colorRef.copy(shot.color).multiplyScalar(k);
				if (mat.emissive && shot.emissive) {
					mat.emissive.copy(shot.emissive).multiplyScalar(k);
					mat.emissiveIntensity = shot.emissiveIntensity;
				}
			}
		}
		shotPool.length = n; // 收缩到本帧数量，restore 只走这 n 个
		return { shots: shotPool, active };
	}

	/** 用提亮前抓下的原始值还原（必须拿 boostBloomColors 的返回值，不能二次采样） */
	function restoreBloomColors(shots: GlowShot[]): void {
		for (const s of shots) {
			if (s.colorRef) s.colorRef.copy(s.color);
			if (s.mat.emissive && s.emissive) s.mat.emissive.copy(s.emissive);
			if (s.mat.emissiveIntensity !== undefined)
				s.mat.emissiveIntensity = s.emissiveIntensity;
		}
	}

	function renderFrame(): void {
		const prevMask = camera.layers.mask;
		const prevBg = scene.background;
		const prevClearColor = bloomRenderPass.clearColor;
		let shots: GlowShot[] | null = null;
		try {
			if (bloomPass.strength <= 0) {
				camera.layers.mask = 1;
				renderer.render(scene, camera);
				return
			}
			if (!selective) {
				bloomRenderPass.clearColor = prevBg instanceof THREE.Color ? prevBg : blackColor;
				camera.layers.mask = prevMask;
				renderComposer(bloomComposer, bloomRenderPass)
				tBloom.value = bloomComposer.readBuffer.texture
				camera.layers.mask = 1
				renderComposer(composer, mixPass, [bloomComposer.readBuffer.texture, composer.readBuffer.texture])
				return
			}
			// 主场景 composer 必须先回到普通层，避免继承上一帧的 BLOOM_LAYER
			// 把仅用于发光缓冲的对象再次画进底色，造成白斑和重影。
			camera.layers.mask = 1;
			const boosted = boostBloomColors()
			shots = boosted.shots
			if (boosted.active === 0 && glow.sky <= 0) {
				camera.layers.mask = 1
				renderer.render(scene, camera)
				return
			}
			// 天空：开了光效才把背景色当发光缓冲的底色，否则一律黑底
			if (glow.sky > 0 && prevBg instanceof THREE.Color) {
				bloomClearColor.copy(prevBg).multiplyScalar(glow.sky * GLOW_GAIN)
				bloomRenderPass.clearColor = bloomClearColor
			} else {
				bloomRenderPass.clearColor = blackColor
			}
			scene.background = null
			camera.layers.mask = 1 << BLOOM_LAYER
			renderComposer(bloomComposer, bloomRenderPass)
			camera.layers.mask = 1
			tBloom.value = bloomComposer.readBuffer.texture
			renderComposer(composer, mixPass, [bloomComposer.readBuffer.texture, composer.readBuffer.texture])
		} finally {
			if (shots) restoreBloomColors(shots)
			scene.background = prevBg
			bloomRenderPass.clearColor = prevClearColor
			camera.layers.mask = prevMask
		}
	}

	return {
		glow,
		get selective() { return selective; },
		set selective(v: boolean) { selective = v; },
		registerFrameGraph(next: FrameGraph): void {
			graph = next
			graph.registerTarget('bloom.read', bloomComposer.renderTarget1, renderScale)
			graph.registerTarget('bloom.write', bloomComposer.renderTarget2, renderScale)
			graph.registerTarget('scene.read', composer.renderTarget1)
			graph.registerTarget('scene.write', composer.renderTarget2)
			graph.registerPass(bloomRenderPass)
			graph.registerPass(mixPass)
			graph.registerPass(fxaaPass)
		},
		renderFrame,
		setSize: (w, h) => {
			const dpr = renderer.getPixelRatio();
			bloomComposer.setPixelRatio(dpr);
			composer.setPixelRatio(dpr);
			bloomComposer.setSize(
				Math.max(1, Math.round(w * renderScale)),
				Math.max(1, Math.round(h * renderScale)),
			);
			composer.setSize(w, h);
			syncFxaa(w, h);
		},
		setParams: (p) => {
			if (p.strength !== undefined) bloomPass.strength = p.strength;
			if (p.radius !== undefined) bloomPass.radius = p.radius;
			if (p.threshold !== undefined) bloomPass.threshold = p.threshold;
		},
		params: () => ({
			strength: bloomPass.strength,
			radius: bloomPass.radius,
			threshold: bloomPass.threshold,
		}),
		peakLuma: () => {
			// 与 boostBloomColors 同一算法，但不写回材质：只算「进缓冲后会多亮」
			let peak = 0;
			for (const which of ["ball", "lit", "ground"] as GlowSource[]) {
				for (const g of matsOf(which)) {
					if (g.w <= 0) continue; // 光效 0 会被置黑，根本不进缓冲
					const k = g.w * GLOW_GAIN;
					const m = g.mat as MaybeEmissive;
					const base = colorRefOf(m);
					if (base) peak = Math.max(peak, bloomLuma(base) * k);
					if (m.emissive)
						peak = Math.max(peak, bloomLuma(m.emissive) * k * (m.emissiveIntensity ?? 1));
				}
			}
			// 天空：背景色被当光源加回时的亮度
			if (glow.sky > 0 && scene.background instanceof THREE.Color) {
				const c = scene.background;
				peak = Math.max(
					peak,
					(0.299 * c.r + 0.587 * c.g + 0.114 * c.b) * glow.sky * GLOW_GAIN,
				);
			}
			return peak;
		},
		dispose: () => {
			bloomPass.dispose();
			mixPass.dispose();
			fxaaPass.dispose();
			bloomComposer.dispose();
			composer.dispose();
		},
	};
}
