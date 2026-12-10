export class Epoch {
  private n = 0
  private w = 0
  staleResults = 0

  get value(): number { return this.n }
  get world(): number { return this.w }

  bump(reason: string, kind: 'world' | 'content' = 'content'): void {
    this.n++
    if (kind === 'world') this.w++
    console.info('[epoch]', this.n, 'world', this.w, reason)
  }
}

export async function withEpoch<T>(
  epoch: Epoch,
  work: () => Promise<T>,
  apply: (value: T) => void,
  onStale?: (value: T) => void,
): Promise<boolean> {
  const at = epoch.value
  let value: T
  try {
    value = await work()
  } catch (error) {
    if (epoch.value !== at) return false
    throw error
  }
  if (epoch.value !== at) {
    epoch.staleResults++
    onStale?.(value)
    return false
  }
  apply(value)
  return true
}
