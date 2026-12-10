import { expect, test } from '@playwright/test'

test('第二页导出框默认 SVG 格式并下载完整谱面', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.goto('/pages/import/index.html')
  const xml = `<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="n1"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note></measure></part></score-partwise>`
  await page.evaluate((scoreXml) => {
    sessionStorage.setItem('lumiscore.xml', scoreXml)
    sessionStorage.removeItem('lumiscore.midi')
    sessionStorage.setItem('lumiscore.name', 'SVG Export E2E')
  }, xml)
  await page.goto('/pages/2dpreview/index.html')
  await expect(page.locator('svg g.measure').first()).toBeVisible({ timeout: 45_000 })

  await page.locator('.sh-next__caret').click()
  await page.getByRole('button', { name: /导出（SVG \/ 工程包）|Export \(SVG \/ project\)/ }).first().click()
  await expect(page.locator('.ex-modal')).toBeVisible()
  await expect(page.locator('.ex-kind--on')).toContainText(/乐谱 SVG|Score SVG/)
  const downloadPromise = page.waitForEvent('download')
  await page.locator('.ex-foot .sh-btn--primary').click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toMatch(/\.svg$/)
  const path = await download.path()
  expect(path).toBeTruthy()
  expect(errors).toEqual([])
})
