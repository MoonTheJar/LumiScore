import * as THREE from 'three'
import type { WaterSurface } from '../../3dpreview/water3d'
import type { SelectiveBloom } from '../../3dpreview/selectiveBloom'

type CameraView = NonNullable<THREE.PerspectiveCamera['view']>

export class PreviewSnapshot {
  private constructor(
    private renderer: THREE.WebGLRenderer,
    private camera: THREE.PerspectiveCamera,
    private bloom: SelectiveBloom,
    private water: WaterSurface | null,
    private data: {
      pixelRatio: number
      width: number
      height: number
      aspect: number
      view: CameraView | null
      projection: THREE.Matrix4
      position: THREE.Vector3
      quaternion: THREE.Quaternion
      up: THREE.Vector3
      zoom: number
      shadowEnabled: boolean
      shadowAutoUpdate: boolean
      shadowNeedsUpdate: boolean
      bloom: { strength: number; radius: number; threshold: number }
      waterPhase: number | null
    },
  ) {}

  static capture(
    renderer: THREE.WebGLRenderer,
    camera: THREE.PerspectiveCamera,
    bloom: SelectiveBloom,
    water: WaterSurface | null,
  ): PreviewSnapshot {
    const size = renderer.getSize(new THREE.Vector2())
    return new PreviewSnapshot(renderer, camera, bloom, water, {
      pixelRatio: renderer.getPixelRatio(),
      width: size.x,
      height: size.y,
      aspect: camera.aspect,
      view: camera.view ? { ...camera.view } : null,
      projection: camera.projectionMatrix.clone(),
      position: camera.position.clone(),
      quaternion: camera.quaternion.clone(),
      up: camera.up.clone(),
      zoom: camera.zoom,
      shadowEnabled: renderer.shadowMap.enabled,
      shadowAutoUpdate: renderer.shadowMap.autoUpdate,
      shadowNeedsUpdate: renderer.shadowMap.needsUpdate,
      bloom: bloom.params(),
      waterPhase: water?.getPhase() ?? null,
    })
  }

  restore(): void {
    this.renderer.setPixelRatio(this.data.pixelRatio)
    this.renderer.setSize(this.data.width, this.data.height, false)
    this.camera.aspect = this.data.aspect
    if (this.data.view) this.camera.setViewOffset(
      this.data.view.fullWidth,
      this.data.view.fullHeight,
      this.data.view.offsetX,
      this.data.view.offsetY,
      this.data.view.width,
      this.data.view.height,
    )
    else this.camera.clearViewOffset()
    this.camera.position.copy(this.data.position)
    this.camera.quaternion.copy(this.data.quaternion)
    this.camera.up.copy(this.data.up)
    this.camera.zoom = this.data.zoom
    this.camera.updateMatrixWorld()
    this.camera.projectionMatrix.copy(this.data.projection)
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert()
    this.renderer.shadowMap.enabled = this.data.shadowEnabled
    this.renderer.shadowMap.autoUpdate = this.data.shadowAutoUpdate
    this.renderer.shadowMap.needsUpdate = this.data.shadowNeedsUpdate
    this.bloom.setParams(this.data.bloom)
    if (this.water && this.data.waterPhase !== null) this.water.setPhase(this.data.waterPhase)
  }
}
