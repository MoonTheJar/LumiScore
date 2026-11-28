// ── 乐谱资源（下载资源页「乐谱」分类） ─────────────────────────
// 公版 MusicXML 谱子来自 github.com/musetrainer/library（scores/*.mxl）。
// 下载后存 IndexedDB；「使用」时转 base64 写 sessionStorage 交给导入页。
// 自定义谱子也落同一分类，导入后立即出现在「已下载列表」。

import { getLocale, t } from '../shell/i18n'
import { confirmDialog, goStepDirect, showToast } from '../shell/shell'
import {
  type CategoryDriver,
  getState,
  getStored,
  type ResDef,
  registerCategory,
  setCatalog,
  storeCustomResource,
} from './resource-manager'

const SCORE_API = 'https://api.github.com/repos/musetrainer/library/contents/scores?ref=master'
const SCORE_RAW_BASE = 'https://raw.githubusercontent.com/musetrainer/library/master/'
const SCORE_CDN_BASE = 'https://cdn.jsdelivr.net/gh/musetrainer/library@master/'
const CATALOG_KEY = 'midee.scoreCatalog'
const CATALOG_TTL = 24 * 60 * 60 * 1000 // 24h
const GROUP = '公版乐谱'
const CUSTOM_PREFIX = 'custom-'

function mimeForFile(fileName: string): string {
  return /\.mxl$/i.test(fileName)
    ? 'application/vnd.recordare.musicxml'
    : 'application/vnd.recordare.musicxml+xml'
}

const SCORE_TITLE_ZH: Record<string, string> = {
  '12_Variations_of_Twinkle_Twinkle_Little_Star.mxl': '《小星星变奏曲》12 首',
  'Arabesque_L._66_No._1_in_E_Major.mxl': '《阿拉贝斯克》L.66 No.1（E 大调）',
  'Ave_Maria_D839_-_Schubert_-_Solo_Piano_Arrg..mxl': '舒伯特《圣母颂》D839（钢琴独奏改编）',
  'Bach_Minuet_in_G_Major_BWV_Anh._114.mxl': '巴赫《G 大调小步舞曲》BWV Anh.114',
  'Bach_Toccata_and_Fugue_in_D_Minor_Piano_solo.mxl': '巴赫《d 小调托卡塔与赋格》（钢琴独奏）',
  'Beethoven_Symphony_No._5_1st_movement_Piano_solo.mxl': '贝多芬《第五交响曲》第一乐章（钢琴独奏）',
  'Bella_Ciao.mxl': '《啊，朋友再见》',
  'Bella_Ciao_-_La_Casa_de_Papel.mxl': '《啊，朋友再见》（《纸钞屋》版）',
  'Canon_in_D.mxl': '《D 大调卡农》',
  'Canon_in_D_3.mxl': '《D 大调卡农》第三版',
  'Canon_in_D_easy.mxl': '《D 大调卡农》（简易版）',
  'Carol_of_the_Bells.mxl': '《钟声颂》',
  'Carol_of_the_Bells_easy_piano.mxl': '《钟声颂》（简易钢琴版）',
  'Chopin_-_Ballade_no._1_in_G_minor_Op._23.mxl': '肖邦《g 小调第一叙事曲》Op.23',
  'Chopin_-_Nocturne_Op._9_No._1.mxl': '肖邦《降 b 小调夜曲》Op.9 No.1',
  'Chopin_-_Nocturne_Op_9_No_2_E_Flat_Major.mxl': '肖邦《降 E 大调夜曲》Op.9 No.2',
  'Chopin_-_Spring_Waltz.mxl': '肖邦《春之圆舞曲》',
  'Clair_de_Lune__Debussy.mxl': '德彪西《月光》',
  'Clair_de_lune_-_Claude_Debussy.mxl': '德彪西《月光》',
  'DANSE_VILLAGEOISE_Beethoven.mxl': '贝多芬《乡村舞曲》',
  'Dance_of_the_sugar_plum_fairy.mxl': '《糖梅仙子之舞》',
  'Erik_Satie_-_Gymnopedie_No.1.mxl': '萨蒂《吉姆诺佩迪》第一首',
  'Flight_of_the_Bumblebee.mxl': '《野蜂飞舞》',
  'Fur_Elise.mxl': '《致爱丽丝》',
  'Fur_Elise_-_Beethoven_-_for_beginner_piano.mxl': '贝多芬《致爱丽丝》（初学者钢琴版）',
  'Fur_Elise_Easy_Piano.mxl': '《致爱丽丝》（简易钢琴版）',
  'Fur_Elise_fingered.mxl': '《致爱丽丝》（指法版）',
  'G_Minor_Bach.mxl': '巴赫《g 小调》',
  'G_Minor_Bach_Original.mxl': '巴赫《g 小调》（原版）',
  'Gnossienne_No._1.mxl': '《玄秘曲》第一首',
  'Greensleeves_for_Piano_easy_and_beautiful.mxl': '《绿袖子》（简易钢琴版）',
  'Gymnopdie_No._1__Satie.mxl': '萨蒂《吉姆诺佩迪》第一首',
  'Happy_Birthday_To_You_C_Major.mxl': '《生日歌》（C 大调）',
  'Happy_Birthday_To_You_Piano.mxl': '《生日歌》（钢琴版）',
  'Hungarian_Dance_No_5_in_G_Minor.mxl': '勃拉姆斯《匈牙利舞曲》第五号（g 小调）',
  'Hungarian_Sonata.mxl': '《匈牙利奏鸣曲》',
  'J._S._Bach_-_Air_on_the_G_String_Piano_arrangement.mxl': '巴赫《G 弦上的咏叹调》（钢琴改编）',
  'La_Campanella_-_Grandes_Etudes_de_Paganini_No._3_-_Franz_Liszt.mxl': '李斯特《钟》S.141 No.3',
  'Lacrimosa_-_Requiem.mxl': '莫扎特《安魂曲·落泪之日》',
  'Liebestraum_No._3_in_A_Major.mxl': '李斯特《爱之梦》第三首（A 大调）',
  'Maple_Leaf_Rag_Scott_Joplin.mxl': '乔普林《枫叶拉格》',
  'Mariage_dAmour.mxl': '《梦中的婚礼》',
  'Minuet_in_G_Major_Bach.mxl': '巴赫《G 大调小步舞曲》',
  'Mozart_-_Piano_Sonata_No._16_-_Allegro.mxl': '莫扎特《C 大调钢琴奏鸣曲》K.545 第一乐章',
  'Nocturne_No._20_in_C_Minor.mxl': '肖邦《c 小调夜曲》',
  'Nocturne_in_C_sharp_Minor.mxl': '肖邦《升 c 小调夜曲》',
  'Nocturne_in_E-flat_Major_Op._9_No._2_Easy.mxl': '肖邦《降 E 大调夜曲》Op.9 No.2（简易版）',
  'Ode_to_Joy_Easy_variation.mxl': '《欢乐颂》（简易变奏）',
  'Passacaglia.mxl': '《帕萨卡利亚》',
  'Passacaglia2.mxl': '《帕萨卡利亚》第二版',
  'Piano_Sonata_No._11_K._331_3rd_Movement_Rondo_alla_Turca.mxl': '莫扎特《A 大调钢琴奏鸣曲》K.331 第三乐章（土耳其进行曲）',
  'Prelude_I_in_C_major_BWV_846_-_Well_Tempered_Clavier_First_Book.mxl': '巴赫《C 大调前奏曲》BWV846',
  'Prelude_No._2_BWV_847_in_C_Minor.mxl': '巴赫《c 小调前奏曲》BWV847',
  'Prlude_No._4_in_E_Minor_Op._28_-_Frdric_Chopin.mxl': '肖邦《e 小调前奏曲》Op.28 No.4',
  'Prlude_Opus_28_No._4_in_E_Minor__Chopin.mxl': '肖邦《e 小调前奏曲》Op.28 No.4',
  'Schubert_Serenade_-_Standchen_-_By_Lizst.mxl': '舒伯特《小夜曲》',
  'Sonata_No._16_1st_Movement_K._545.mxl': '莫扎特《C 大调钢琴奏鸣曲》K.545 第一乐章',
  'Sonate_No._14_Moonlight_1st_Movement.mxl': '贝多芬《月光奏鸣曲》第一乐章',
  'Sonate_No._14_Moonlight_3rd_Movement.mxl': '贝多芬《月光奏鸣曲》第三乐章',
  'Sonate_No._8_Pathetique_2nd_Movement.mxl': '贝多芬《悲怆奏鸣曲》第二乐章',
  'Spring_Waltz_Mariage_dAmour_-_Chopin.mxl': '《春之圆舞曲·梦中的婚礼》',
  'Swan_Lake.mxl': '《天鹅湖》',
  'The_Entertainer_-_Scott_Joplin.mxl': '乔普林《演艺者》',
  'The_Entertainer_-_Scott_Joplin_-_1902.mxl': '乔普林《演艺者》（1902）',
  'WA_Mozart_Marche_Turque_Turkish_March_fingered.mxl': '莫扎特《土耳其进行曲》（指法版）',
  'Waltz_Opus_64_No._2_in_C_Minor.mxl': '肖邦《c 小调圆舞曲》Op.64 No.2',
  'Waltz_in_A_MinorChopin.mxl': '肖邦《a 小调圆舞曲》',
  'Waltz_of_the_Flowers.mxl': '《花之圆舞曲》',
  'moonlight_sonata_3rd_movement.mxl': '贝多芬《月光奏鸣曲》第三乐章',
}

interface GhEntry { name: string; path: string; type: string }
interface CatalogCache { fetchedAt: number; defs: ResDef[] }

function readCatalogCache(): CatalogCache | null {
  try {
    const raw = localStorage.getItem(CATALOG_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as CatalogCache
    if (!parsed || !Array.isArray(parsed.defs)) return null
    parsed.defs = parsed.defs.map((def) => {
      const file = def.id.split('/').pop() ?? def.name;
      const label = def.label ?? titleZhFor(file);
      return {
        ...def,
        name: humanize(def.name),
        ...(label ? { label } : {}),
        group: def.group ?? GROUP,
        groupEn: def.groupEn ?? 'Public-domain scores',
      };
    })
    return parsed
  } catch { return null }
}

function writeCatalogCache(cache: CatalogCache): void {
  try { localStorage.setItem(CATALOG_KEY, JSON.stringify(cache)) } catch { /* quota */ }
}

/** 文件名去扩展名 + 简单清洗：下划线转空格、去多余空白 */
function humanize(fileName: string): string {
  return fileName
    .replace(/\.[^.]+$/, '')
    .replace(/_/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function titleZhFor(fileName: string): string | undefined {
  return SCORE_TITLE_ZH[fileName];
}

function scoreDef(e: GhEntry): ResDef {
  const label = titleZhFor(e.name);
  return {
    id: e.path,
    name: humanize(e.name),
    ...(label ? { label } : {}),
    group: GROUP,
    groupEn: 'Public-domain scores',
  };
}

async function fetchCatalog(): Promise<ResDef[]> {
  const res = await fetch(SCORE_API)
  if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`)
  const entries = (await res.json()) as GhEntry[]
  return entries
    .filter((e) => e.type === 'file' && /\.(mxl|xml|musicxml)$/i.test(e.name))
    .map(scoreDef)
}

let catalogCache: ResDef[] | null = null
let catalogFetchedAt = 0
let loading: Promise<ResDef[]> | null = null
let refreshing: Promise<void> | null = null

/** 后台刷新目录（静默：失败回落缓存/空，不报错） */
async function refreshInBackground(): Promise<void> {
  if (refreshing) return refreshing
  refreshing = (async () => {
    try {
      const defs = await fetchCatalog()
      catalogCache = defs
      catalogFetchedAt = Date.now()
      writeCatalogCache({ fetchedAt: catalogFetchedAt, defs })
      setCatalog('score', defs)
    } catch {
      /* 静默降级 */
    } finally {
      refreshing = null
    }
  })()
  return refreshing
}

/** 拉取 GitHub 目录（懒加载）；24h 内用缓存，超时后台刷新；失败静默回落缓存/空。 */
export function ensureScoreCatalog(): Promise<ResDef[]> {
  if (catalogCache) {
    if (Date.now() - catalogFetchedAt >= CATALOG_TTL) void refreshInBackground()
    return Promise.resolve(catalogCache)
  }
  if (loading) return loading
  loading = (async () => {
    const cache = readCatalogCache()
    if (cache) {
      catalogCache = cache.defs
      catalogFetchedAt = cache.fetchedAt
      if (Date.now() - cache.fetchedAt >= CATALOG_TTL) void refreshInBackground()
      return catalogCache
    }
    try {
      const defs = await fetchCatalog()
      catalogCache = defs
      catalogFetchedAt = Date.now()
      writeCatalogCache({ fetchedAt: catalogFetchedAt, defs })
    } catch {
      catalogCache = []
    }
    return catalogCache
  })()
  return loading
}

const scoreDriver: CategoryDriver = {
  catalog: [],
  downloadable: true,
  download: async (id, onProgress) => {
    let lastErr: unknown = null
    for (const base of [SCORE_RAW_BASE, SCORE_CDN_BASE]) {
      try {
        onProgress(5)
        const res = await fetch(base + encodeURI(id))
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const total = Number(res.headers.get('Content-Length')) || 0
        if (!res.body || !total) {
          const buf = await res.arrayBuffer()
          onProgress(100)
          return { value: buf, bytes: buf.byteLength }
        }
        const reader = res.body.getReader()
        const chunks: Uint8Array[] = []
        let received = 0
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          chunks.push(value)
          received += value.length
          onProgress(5 + Math.round((received / total) * 95))
        }
        onProgress(100)
        const merged = new Uint8Array(received)
        let off = 0
        for (const c of chunks) { merged.set(c, off); off += c.length }
        return { value: merged.buffer, bytes: received }
      } catch (err) {
        lastErr = err
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
  },
  inUse: (id) => {
    try { return sessionStorage.getItem('midee.scoreSource') === id } catch { return false }
  },
}

/** 注册「乐谱」分类并触发目录拉取（shell 模块加载时调用） */
export function registerScoreLibrary(): void {
  registerCategory('score', scoreDriver)
  void ensureScoreCatalog().then((c) => setCatalog('score', c))
}

/** ArrayBuffer → base64（分块 btoa，避免大文件展开实参栈溢出） */
function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf)
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(bin)
}

/** 当前会话是否已加载乐谱（决定切换是否需要确认） */
function hasLoadedScore(): boolean {
  try { return sessionStorage.getItem('midee.xml') !== null } catch { return false }
}

/** 写待导入载荷并跳回导入页（切谱确认已在调用前完成，跳过离开守卫避免双重弹窗） */
function commitImport(name: string, fileName: string, b64: string, sourceId: string): void {
  try {
    sessionStorage.setItem('midee.pendingImport', JSON.stringify({
      name,
      fileName,
      mime: mimeForFile(fileName),
      b64,
    }))
    sessionStorage.setItem('midee.scoreSource', sourceId)
    goStepDirect(1)
  } catch (err) {
    showToast(t('cache.toast.importFailed', { err: String(err) }), 'err')
  }
}

/** 已加载谱时先弹「切换乐谱」确认；取消返回 false 中止 */
async function confirmSwitch(): Promise<boolean> {
  if (!hasLoadedScore()) return true
  try {
    return await confirmDialog({
      title: t('switch.title'),
      message: t('switch.body'),
      confirmText: t('switch.ok'),
      cancelText: t('switch.cancel'),
    })
  } catch {
    return true
  }
}

/** 使用某个已下载乐谱：取 bytes → base64 → 写 pendingImport → 回导入页 */
export async function useScore(id: string): Promise<void> {
  if (!(await confirmSwitch())) return
  const stored = await getStored(id)
  const bytes = stored instanceof ArrayBuffer ? stored : null
  if (!bytes) return
  const state = getState(id)
  const file = id.split('/').pop() ?? id
  const fallback = state?.name ?? humanize(file)
  const name = getLocale() === 'zh-CN'
    ? state?.label ?? titleZhFor(file) ?? fallback
    : fallback
  commitImport(name, file, arrayBufferToBase64(bytes), id)
}

/** 导入本地谱子：落库（进入资源显示）→ 写 pendingImport → 回导入页 */
export async function importCustomScore(file: File): Promise<void> {
  if (!(await confirmSwitch())) return
  const bytes = await file.arrayBuffer()
  const id = `${CUSTOM_PREFIX}${Date.now().toString(36)}-${file.name}`
  await storeCustomResource(id, 'score', file.name, bytes, bytes.byteLength)
  commitImport(file.name, file.name, arrayBufferToBase64(bytes), id)
}
