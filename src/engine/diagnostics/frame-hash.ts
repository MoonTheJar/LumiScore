export interface SceneStateComparison {
  equal: boolean
  firstDiffPath?: string
}

type ContainerKind = 'array' | 'float32' | 'uint8' | 'object'

const textEncoder = new TextEncoder()
const identifierKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/

function containerKind(value: unknown): ContainerKind | undefined {
  if (Array.isArray(value)) return 'array'
  if (value instanceof Float32Array) return 'float32'
  if (value instanceof Uint8Array) return 'uint8'
  if (value !== null && typeof value === 'object') return 'object'
  return undefined
}

function numberText(value: number): string {
  if (Number.isNaN(value)) return 'NaN'
  if (value === Infinity) return 'Infinity'
  if (value === -Infinity) return '-Infinity'
  return String(value)
}

function serialize(value: unknown, ancestors: Set<object>): string {
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  if (typeof value === 'number') return `number:${numberText(value)}`
  if (typeof value === 'boolean') return `boolean:${value ? 'true' : 'false'}`
  if (typeof value === 'string') return `string:${JSON.stringify(value)}`
  if (typeof value === 'bigint') return `bigint:${value.toString()}`
  if (typeof value !== 'object') throw new TypeError(`不支持的状态值类型: ${typeof value}`)

  const kind = containerKind(value)
  if (ancestors.has(value)) throw new TypeError('不支持循环引用的状态对象')
  ancestors.add(value)
  try {
    if (kind === 'array') {
      const array = value as unknown[]
      const items: string[] = []
      for (let index = 0; index < array.length; index++) items.push(serialize(array[index], ancestors))
      return `array:[${items.join(',')}]`
    }
    if (kind === 'float32') {
      return `float32array:[${Array.from(value as Float32Array, numberText).join(',')}]`
    }
    if (kind === 'uint8') {
      return `uint8array:[${Array.from(value as Uint8Array, numberText).join(',')}]`
    }
    if (kind === 'object') {
      const record = value as Record<string, unknown>
      const entries = Object.keys(record)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${serialize(record[key], ancestors)}`)
      return `object:{${entries.join(',')}}`
    }
    throw new TypeError('不支持的状态值类型')
  } finally {
    ancestors.delete(value)
  }
}

function fnv1a32(text: string): string {
  let hash = 0x811c9dc5
  for (const byte of textEncoder.encode(text)) {
    hash ^= byte
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** 将 SceneState 按值与类型稳定序列化，再返回 8 位小写 FNV-1a 哈希。 */
export function hashSceneState(state: unknown): string {
  return fnv1a32(serialize(state, new Set()))
}

function sameNumber(a: number, b: number): boolean {
  return a === b || (Number.isNaN(a) && Number.isNaN(b))
}

function propertyPath(path: string, key: string): string {
  return identifierKey.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`
}

function firstDifference(a: unknown, b: unknown, path: string): string | undefined {
  if (typeof a === 'number' && typeof b === 'number') return sameNumber(a, b) ? undefined : path
  if (a === b) return undefined

  const kindA = containerKind(a)
  const kindB = containerKind(b)
  if (kindA === undefined || kindA !== kindB) return path

  if (kindA === 'array' && kindB === 'array') {
    const arrayA = a as unknown[]
    const arrayB = b as unknown[]
    const commonLength = Math.min(arrayA.length, arrayB.length)
    for (let index = 0; index < commonLength; index++) {
      const diff = firstDifference(arrayA[index], arrayB[index], `${path}[${index}]`)
      if (diff !== undefined) return diff
    }
    return arrayA.length === arrayB.length ? undefined : `${path}[${commonLength}]`
  }

  if (kindA === 'float32' && kindB === 'float32') {
    const arrayA = a as Float32Array
    const arrayB = b as Float32Array
    const length = Math.max(arrayA.length, arrayB.length)
    for (let index = 0; index < length; index++) {
      const valueA = arrayA[index]
      const valueB = arrayB[index]
      if (valueA === undefined || valueB === undefined || !sameNumber(valueA, valueB)) {
        return `${path}[${index}]`
      }
    }
    return undefined
  }

  if (kindA === 'uint8' && kindB === 'uint8') {
    const arrayA = a as Uint8Array
    const arrayB = b as Uint8Array
    const length = Math.max(arrayA.length, arrayB.length)
    for (let index = 0; index < length; index++) {
      if (arrayA[index] !== arrayB[index]) return `${path}[${index}]`
    }
    return undefined
  }

  if (kindA === 'object' && kindB === 'object') {
    const recordA = a as Record<string, unknown>
    const recordB = b as Record<string, unknown>
    const keys = [...new Set([...Object.keys(recordA), ...Object.keys(recordB)])].sort()
    for (const key of keys) {
      const child = propertyPath(path, key)
      const hasA = Object.hasOwn(recordA, key)
      const hasB = Object.hasOwn(recordB, key)
      if (hasA !== hasB) return child
      if (hasA) {
        const diff = firstDifference(recordA[key], recordB[key], child)
        if (diff !== undefined) return diff
      }
    }
    return undefined
  }

  return path
}

/** 按对象 key 字典序、数组下标升序返回首个差异路径；根路径为 `$`。 */
export function compareSceneStates(a: unknown, b: unknown): SceneStateComparison {
  const firstDiffPath = firstDifference(a, b, '$')
  return firstDiffPath === undefined ? { equal: true } : { equal: false, firstDiffPath }
}
