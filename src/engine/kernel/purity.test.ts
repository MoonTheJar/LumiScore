import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const kernelDir = resolve(process.cwd(), 'src/engine/kernel')
const files = readdirSync(kernelDir).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
const forbidden = [
  /from\s+['"]three(?:\/|['"])/,
  /Math\.random\s*\(/,
  /performance\.now\s*\(/,
  /Date\.now\s*\(/,
  /player\.currentTime/,
  /renderer\./,
]

describe('kernel purity', () => {
  it.each(files)('%s has no renderer, wall-clock, or unseeded randomness dependency', (name) => {
    const source = readFileSync(resolve(kernelDir, name), 'utf8')
    for (const pattern of forbidden) expect(source, pattern.toString()).not.toMatch(pattern)
  })
})
