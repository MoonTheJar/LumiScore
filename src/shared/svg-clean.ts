// ── 导出用 SVG 清理 ──────────────────────────────────────────────
// 第二页把当前排版导出成独立 SVG 交付时，谱面 DOM 里还带着页面内部的
// 编辑痕迹（内部类名 md-*、内部序号 data-idx/data-baseTf、画布尺寸
// data-vbW/vbH 等）。它们不影响显示，但：
//   · 交付给第三方时属于实现细节，暴露内部结构没有必要；
//   · data-idx 之类属性一旦被外部工具二次加工，很容易与页面里的
//     序号语义混淆（页面里 data-idx 是「按文档序重新编号」的临时值）。
// 所以导出前统一剥掉，只保留 Verovio 的语义类名（note/measure/…）。
//
// 只删已知的内部属性名，不做「凡是 data-* 都删」——Verovio 自己的输出
// 可能带 data-* 语义标记，全删会伤到谱面信息。

/** 内部类名前缀（页面自己加的编辑标记） */
const INTERNAL_CLASS_PREFIX = 'md-'

/**
 * 内部属性清单。
 * data-baseTf / data-base-tf 两种写法都可能出现：dataset.baseTf 走
 * 「驼峰→短横线」映射（data-base-tf），而 setAttribute('data-baseTf')
 * 在 XML 文档里保留原样大小写，两种都要清。
 */
const INTERNAL_DATA_ATTRS = [
  'data-idx',
  'data-baseTf',
  'data-base-tf',
  'data-vbW',
  'data-vbH',
  'data-freetext',
  'data-font',
  'data-bold',
  'data-text-path',
]

/**
 * 剥掉页面内部编辑痕迹：
 *   · 删除 .md-hidden 节点（用户已删除的符号）
 *   · 删除内部类名（md-*），保留 Verovio 语义类名
 *   · 删除内部 data-* 属性
 * 不动 Verovio 自身的 class / style / transform —— 那是谱面外观的一部分。
 */
export function stripEditArtifacts(root: Element): void {
  root.querySelectorAll('.md-hidden').forEach((n) => { n.remove() })

  const nodes: Element[] = [root, ...Array.from(root.querySelectorAll('*'))]
  for (const el of nodes) {
    for (const attr of INTERNAL_DATA_ATTRS) {
      if (el.hasAttribute(attr)) el.removeAttribute(attr)
    }
    const cls = el.getAttribute('class')
    if (!cls) continue
    const kept = cls
      .split(/\s+/)
      .filter((c) => c && !c.startsWith(INTERNAL_CLASS_PREFIX))
      .join(' ')
    if (kept) el.setAttribute('class', kept)
    else el.removeAttribute('class')
  }
}

/**
 * 导出前把 <text> 的加粗意图标成 data-bold（文字转轮廓时判定用）。
 * 页面里的加粗是内联 style.fontWeight，转轮廓时按属性判定，
 * 不补这个标记会把用户加粗的歌词/力度符号导成常规字重。
 */
export function markBoldTexts(root: Element): void {
  for (const t of Array.from(root.querySelectorAll('text'))) {
    const style = t.getAttribute('style') ?? ''
    if (/font-weight\s*:\s*(700|800|900|bold)/i.test(style)) t.setAttribute('data-bold', '1')
  }
}
