import { expect, test } from '@playwright/test'
import ToneMidi from '@tonejs/midi'
import { readFile } from 'node:fs/promises'
const { Midi } = ToneMidi

/**
 * 不依赖在线 MuseScore 转换：直接注入内置示例 MusicXML 与测试 MIDI。
 * 第二页完整渲染；第三页生成路径/边并导出 AI 数据；第四页不自动跳走。
 */
test('第二页渲染 → 第三页连线与 AI 导出 → 第四页停留', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.goto('/pages/import/index.html')
  // 单声部四音符 + 精确对应的 MIDI，避免复杂示例的对齐覆盖率影响冒烟。
  const xml = `<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>${['C4','D4','E4','F4'].map((n, i) => { const step=n[0]; return `<note id="n${i+1}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>` }).join('')}</measure></part></score-partwise>`
  const midi = new Midi()
  const track = midi.addTrack()
  ;[60, 62, 64, 65].forEach((note, i) => track.addNote({ midi: note, time: i, duration: 0.9 }))
  const midiB64 = Buffer.from(midi.toArray()).toString('base64')
  await page.evaluate(({ scoreXml, midiB64 }) => {
    sessionStorage.setItem('lumiscore.xml', scoreXml)
    sessionStorage.setItem('lumiscore.midi', midiB64)
    sessionStorage.removeItem('lumiscore.midiOrig')
    sessionStorage.setItem('lumiscore.name', 'E2E Score')
  }, { scoreXml: xml, midiB64 })

  await page.goto('/pages/2dpreview/index.html')
  await expect.poll(() => page.locator('svg g.measure').count(), { timeout: 45_000 }).toBeGreaterThan(0)
  await expect.poll(() => page.evaluate(() => {
    const status = document.querySelector('#statusText')?.textContent ?? ''
    return document.querySelectorAll('svg g.measure').length > 0
      && /rendered|已渲染/i.test(status)
  }), { timeout: 45_000 }).toBe(true)
  await page.locator('.sh-next__main').click()

  await expect(page).toHaveURL(/link2d/)
  await expect.poll(() => page.locator('path.lk-edge-hit').count(), { timeout: 45_000 }).toBeGreaterThan(0)
  const stored = await page.evaluate(() => JSON.parse(sessionStorage.getItem('lumiscore.links') ?? '{}'))
  expect(Array.isArray(stored.paths)).toBe(true)

  const downloadPromise = page.waitForEvent('download')
  await page.locator('.sh-next__caret').click()
  await page.getByRole('button', { name: /导出 AI 连线数据|Export AI linking data/ }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/-links-ai\.md$/)
  const md = await download.path().then((p) => p ? readFile(p, 'utf8') : '')
  expect(md).toContain('LumiScore AI')
  expect(md).toContain('```xml')

  // 合法返回：拖入 → 确认弹窗 → 应用。
  const current = await page.evaluate(() => JSON.parse(sessionStorage.getItem('lumiscore.links') ?? '{}'))
  const firstPath = current.paths[0]
  const valid = {
    format: 'lumiscore-link-ai', version: 1,
    score: { fingerprint: md.match(/"fingerprint":\s*"([^"]+)"/)?.[1] },
    mode: 'replace',
    paths: [{ id: firstPath.id, trackKey: firstPath.trackKey, auto: [], manual: firstPath.auto.slice(0, 1) }],
  }
  const transfer = await page.evaluateHandle((data) => {
    const dt = new DataTransfer()
    dt.items.add(new File([JSON.stringify(data)], 'ai-return.md', { type: 'text/markdown' }))
    return dt
  }, valid)
  await page.dispatchEvent('body', 'drop', { dataTransfer: transfer })
  await page.getByRole('dialog').filter({ hasText: /数据正确|valid/i }).waitFor({ timeout: 10_000 })
  await page.getByRole('button', { name: /确认应用|Apply/ }).click()
  await expect.poll(() => page.evaluate(() => {
    const p = JSON.parse(sessionStorage.getItem('lumiscore.links') ?? '{}').paths?.[0]
    return (p?.auto?.length ?? -1) + (p?.manual?.length ?? -1)
  })).toBe(1)

  // 错误返回：未知音符 ID，必须报错且不再弹“确认覆盖”。
  const beforeBad = await page.evaluate(() => sessionStorage.getItem('lumiscore.links'))
  const invalid = { ...valid, paths: [{ id: 'p1', trackKey: 't0', auto: [['n1', 'not-an-id']], manual: [] }] }
  const badTransfer = await page.evaluateHandle((data) => {
    const dt = new DataTransfer()
    dt.items.add(new File([JSON.stringify(data)], 'bad.json', { type: 'application/json' }))
    return dt
  }, invalid)
  await page.dispatchEvent('body', 'drop', { dataTransfer: badTransfer })
  await page.getByRole('dialog').filter({ hasText: /连线数据错误|Invalid link data/ }).waitFor({ timeout: 10_000 })
  await page.getByRole('dialog').filter({ hasText: /连线数据错误|Invalid link data/ })
    .getByRole('button', { name: /关闭|Close/ }).click()
  expect(await page.evaluate(() => sessionStorage.getItem('lumiscore.links'))).toBe(beforeBad)

  await page.locator('.sh-next__main').click()
  await expect(page).toHaveURL(/3dconfig/)
  await page.waitForTimeout(3500) // 旧实现会在 2.5s 自动跳走
  await expect(page).toHaveURL(/3dconfig/)
  await expect(page.locator('.p3-soon__bar')).toHaveCount(0)
  await expect(page.locator('[data-i18n="p3.soon.d"]')).not.toContainText(/自动进入|Entering automatically/)
  expect(errors).toEqual([])
})
