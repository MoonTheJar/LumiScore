import * as THREE from "three";

export type CameraProjection = "perspective" | "orthographic";

/**
 * 在同一个相机对象上更新透视/正交投影。
 * 位置、朝向、aspect、near/far、zoom 与 viewOffset 仍由原有代码维护；
 * 这里只负责 projectionMatrix，避免维护两份相机状态导致轨道/导出不同步。
 *
 * referenceDistance 是相机到轨道焦点的距离。正交视高取该距离处透视可见高度，
 * 因而切换投影时主体的屏幕尺寸基本不变。
 */
export function updateSceneProjection(
	camera: THREE.PerspectiveCamera,
	mode: CameraProjection,
	referenceDistance: number,
): void {
	if (mode === "perspective") {
		camera.updateProjectionMatrix();
		return;
	}
	const aspect = Number.isFinite(camera.aspect) && camera.aspect > 0 ? camera.aspect : 1;
	const near = Math.max(1e-4, camera.near);
	const far = Math.max(near + 1, camera.far);
	const zoom = Math.max(1e-4, camera.zoom || 1);
	const view = camera.view;
	const dist = Math.max(near + 0.001, Number.isFinite(referenceDistance) ? referenceDistance : 100);
	const fullHeight = 2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5) / zoom;
	let height = fullHeight;
	let width = aspect * height;
	let left = -width / 2;
	let top = height / 2;
	if (view?.enabled) {
		left += (view.offsetX * width) / view.fullWidth;
		top -= (view.offsetY * height) / view.fullHeight;
		width *= view.width / view.fullWidth;
		height *= view.height / view.fullHeight;
	}
	camera.projectionMatrix.makeOrthographic(
		left,
		left + width,
		top,
		top - height,
		near,
		far,
		camera.coordinateSystem,
	);
	camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}
