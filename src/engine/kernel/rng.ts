export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function hash32(...values: Array<number | string>): number {
  let hash = 2166136261 >>> 0
  for (const value of values) {
    const text = String(value)
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i)
      hash = Math.imul(hash, 16777619)
    }
    hash ^= 0x9e3779b9
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

export function rngFor(seed: number, eventId: string, index: number): () => number {
  return mulberry32(hash32(seed, eventId, index))
}
