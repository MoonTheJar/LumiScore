export const CORE_PROJECT_FILES = ['lumiscore.xml', 'lumiscore.midi', 'id-map.json'] as const

export interface ProjectManifest {
  v: 2
  algorithm: 'SHA-256'
  core: string[]
  files: Array<{ path: string; size: number; sha256: string }>
}

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
}

export async function sha256Bytes(bytes: Uint8Array): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('当前浏览器不支持 SHA-256')
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  return hex(await globalThis.crypto.subtle.digest('SHA-256', copy))
}

export async function buildProjectManifest(files: Record<string, Uint8Array>): Promise<ProjectManifest> {
  const entries: ProjectManifest['files'] = []
  for (const path of CORE_PROJECT_FILES) {
    const bytes = files[path]
    if (!bytes) throw new Error(`工程包缺少核心文件：${path}`)
    entries.push({ path, size: bytes.byteLength, sha256: await sha256Bytes(bytes) })
  }
  return { v: 2, algorithm: 'SHA-256', core: [...CORE_PROJECT_FILES], files: entries }
}

export function encodeManifest(manifest: ProjectManifest): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(manifest, null, 2))
}

export async function verifyProjectManifest(
  files: Record<string, Uint8Array>,
  raw: string | Uint8Array,
): Promise<{ errors: string[]; warnings: string[]; manifest: ProjectManifest | null }> {
  const errors: string[] = []
  const warnings: string[] = []
  let manifest: ProjectManifest | null = null
  try {
    manifest = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw)) as ProjectManifest
    if (!manifest || manifest.v !== 2 || manifest.algorithm !== 'SHA-256' || !Array.isArray(manifest.files))
      throw new Error('哈希清单格式或版本不正确')
    const listed = new Set(manifest.files.map((entry) => entry.path))
    for (const path of CORE_PROJECT_FILES) {
      if (!listed.has(path)) errors.push(`哈希清单未包含核心文件：${path}`)
    }
    for (const entry of manifest.files) {
      const bytes = files[entry.path]
      if (!bytes) {
        errors.push(`哈希清单中的文件不存在：${entry.path}`)
        continue
      }
      if (bytes.byteLength !== entry.size) errors.push(`文件大小不一致：${entry.path}`)
      const actual = await sha256Bytes(bytes)
      if (actual !== entry.sha256) errors.push(`SHA-256 校验失败：${entry.path}`)
    }
  } catch (err) {
    errors.push(`哈希清单无法校验：${(err as Error)?.message || String(err)}`)
  }
  if (manifest?.files.length !== CORE_PROJECT_FILES.length)
    warnings.push('哈希清单包含额外文件；只有三份核心文件参与防篡改校验')
  return { errors, warnings, manifest }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk)
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  return btoa(binary)
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}
