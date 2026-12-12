// 引擎离线包在资源管理器中的标识与序列化格式。
// 单独成文件是为了让 engine-loader 读取 IndexedDB 时不必反向依赖
// 注册分类的 engine-resource（后者依赖 loader，会形成循环引用）。

export const ENGINE_RESOURCE_ID = 'engine-webmscore'

/** IndexedDB 中保存的引擎包：三个 Blob 的顺序与 ENGINE_FILES 一致。 */
export interface StoredEngineValue {
  source: string
  blobs: Blob[]
  downloadedAt?: number
}

/** 校验 IndexedDB 取回的值是否为完整的三份引擎文件。 */
export function engineFilesFromStored(value: unknown): Blob[] | null {
  if (!value || typeof value !== 'object') return null
  const blobs = (value as { blobs?: unknown }).blobs
  if (!Array.isArray(blobs) || blobs.length !== 3) return null
  if (!blobs.every((b): b is Blob => b instanceof Blob && b.size > 0)) return null
  return blobs
}
