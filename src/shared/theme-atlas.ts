// ── 星跃谱 · 九色主题色板（LumiScore Theme Atlas） ──
// 数据源：测试台《星跃谱主题色板.json》（OKLCH 设计 → sRGB 角色色 17 项 × 明暗 × 9 套）。
// 本模块由脚本程序化生成，勿手改颜色数值；改色请改源 JSON 后重新生成。

export type ThemeMode = "light" | "dark"
export const THEME_ROLE_KEYS = ["primary","hover","pressed","soft","onPrimary","onSoft","topbar","bottombar","card","rail","page","sunken","text","text2","text3","border","divider"] as const
export type ThemeRole = (typeof THEME_ROLE_KEYS)[number]

export interface AtlasTheme {
  /** 主题 id（= 站点强调色 data-accent 的取值） */
  id: string
  zh: string
  en: string
  /** OKLCH 色相（度） */
  hue: number
  intro: string
  light: Record<ThemeRole, string>
  dark: Record<ThemeRole, string>
  /** 球轨色阶（trackRamp6，测试台已调好） */
  rampLight: string[]
  rampDark: string[]
  /** 主色 OKLCH [L, C, h]，任意段数色阶由它按公式生成 */
  primaryOklch: [number, number, number]
}

export const THEME_ATLAS: AtlasTheme[] = [
  {
    id: "zhusha",
    zh: "朱砂",
    en: "Cinnabar",
    hue: 22,
    intro: "印泥入纸的沉稳暖红，热烈而不刺眼，适合强调与录音状态。",
    light: {
      primary: "#b34e4f",
      hover: "#a33f41",
      pressed: "#913537",
      soft: "#ffe2e0",
      onPrimary: "#fdf9f9",
      onSoft: "#863435",
      topbar: "#fef7f7",
      bottombar: "#fdf3f3",
      card: "#fffcfc",
      rail: "#faf0ef",
      page: "#f9eceb",
      sunken: "#f0e1e0",
      text: "#362726",
      text2: "#675655",
      text3: "#918281",
      border: "#e6d3d2",
      divider: "#efe2e1",
    },
    dark: {
      primary: "#f69895",
      hover: "#ffada9",
      pressed: "#e88986",
      soft: "#492827",
      onPrimary: "#291111",
      onSoft: "#f7b1ae",
      topbar: "#261d1d",
      bottombar: "#211918",
      card: "#2b2221",
      rail: "#1e1616",
      page: "#150e0d",
      sunken: "#0e0808",
      text: "#e8dddc",
      text2: "#aea1a0",
      text3: "#7c706f",
      border: "#433535",
      divider: "#352a2a",
    },
    rampLight: ["#77413f","#964a49","#b25756","#c86a69","#d58380","#dd9f9c"],
    rampDark: ["#9c6260","#bc6c6a","#d87977","#ed8b89","#f9a3a0","#ffbebb"],
    primaryOklch: [0.555, 0.132, 22],
  },
  {
    id: "hupo",
    zh: "琥珀",
    en: "Amber",
    hue: 58,
    intro: "松脂凝光的温润暖橙，明亮但不喧哗，长时段练习不燥。",
    light: {
      primary: "#bf773b",
      hover: "#af682a",
      pressed: "#9e5c21",
      soft: "#fde4d3",
      onPrimary: "#2a1c11",
      onSoft: "#7a4209",
      topbar: "#fdf8f5",
      bottombar: "#fbf4ef",
      card: "#fffcfa",
      rail: "#f8f1eb",
      page: "#f7ede6",
      sunken: "#eee3da",
      text: "#352820",
      text2: "#65584f",
      text3: "#8f847c",
      border: "#e4d5ca",
      divider: "#ede3dc",
    },
    dark: {
      primary: "#efad7b",
      hover: "#febe8e",
      pressed: "#e19f6c",
      soft: "#442c1b",
      onPrimary: "#261508",
      onSoft: "#ebbb97",
      topbar: "#251e19",
      bottombar: "#201a15",
      card: "#2a231d",
      rail: "#1d1713",
      page: "#140f0b",
      sunken: "#0d0806",
      text: "#e6ded8",
      text2: "#ada29b",
      text3: "#7a716b",
      border: "#41372f",
      divider: "#332c26",
    },
    rampLight: ["#6e492b","#8b562a","#a56530","#ba7844","#c88f63","#d2a787"],
    rampDark: ["#936b4c","#b0784c","#c98753","#dd9a65","#ebaf82","#f4c7a6"],
    primaryOklch: [0.635, 0.118, 58],
  },
  {
    id: "qiuxiang",
    zh: "秋香",
    en: "Citrine",
    hue: 96,
    intro: "古法秋香色的哑光黄绿，复古克制，纸感最强的暖调。",
    light: {
      primary: "#a18d37",
      hover: "#927e25",
      pressed: "#84711c",
      soft: "#f0ead2",
      onPrimary: "#231f10",
      onSoft: "#625200",
      topbar: "#faf9f4",
      bottombar: "#f8f6ee",
      card: "#fdfdfa",
      rail: "#f4f3ea",
      page: "#f2efe5",
      sunken: "#e8e5d9",
      text: "#2f2b1e",
      text2: "#5e5b4d",
      text3: "#89867a",
      border: "#dcd8c8",
      divider: "#e8e5da",
    },
    dark: {
      primary: "#d1c079",
      hover: "#e0d08c",
      pressed: "#c3b169",
      soft: "#383219",
      onPrimary: "#1e1907",
      onSoft: "#d2c695",
      topbar: "#222018",
      bottombar: "#1d1b14",
      card: "#27251c",
      rail: "#1a1912",
      page: "#11100a",
      sunken: "#0b0a05",
      text: "#e2e0d7",
      text2: "#a7a59a",
      text3: "#757369",
      border: "#3c392e",
      divider: "#2f2d25",
    },
    rampLight: ["#5d5228","#736425","#88762a","#9b893f","#ad9d5f","#bcb285"],
    rampDark: ["#7f754a","#958648","#aa984e","#bdab60","#cebe7f","#ddd2a4"],
    primaryOklch: [0.645, 0.108, 96],
  },
  {
    id: "zhuqing",
    zh: "竹青",
    en: "Bamboo",
    hue: 150,
    intro: "新竹表皮的清青绿，安静松弛，适合长时间读谱。",
    light: {
      primary: "#4e925e",
      hover: "#3f8250",
      pressed: "#357445",
      soft: "#dcf0df",
      onPrimary: "#162319",
      onSoft: "#296037",
      topbar: "#f6faf7",
      bottombar: "#f1f8f2",
      card: "#fbfefb",
      rail: "#eef5ef",
      page: "#e9f2ea",
      sunken: "#dee9df",
      text: "#232f25",
      text2: "#525e54",
      text3: "#7f8980",
      border: "#cedcd1",
      divider: "#dfe8e0",
    },
    dark: {
      primary: "#8ec899",
      hover: "#a0d7aa",
      pressed: "#7fba8b",
      soft: "#233828",
      onPrimary: "#0e1e12",
      onSoft: "#a9d2b0",
      topbar: "#1b221c",
      bottombar: "#171d18",
      card: "#1f2721",
      rail: "#151b16",
      page: "#0c110d",
      sunken: "#070b07",
      text: "#dae2db",
      text2: "#9ea89f",
      text3: "#6d766e",
      border: "#323c34",
      divider: "#283029",
    },
    rampLight: ["#3a5c41","#40714b","#4b8659","#5e9a6b","#79ac83","#97bc9d"],
    rampDark: ["#5b7f62","#62946c","#6da979","#7fbc8b","#99cda2","#b6ddbd"],
    primaryOklch: [0.6, 0.104, 150],
  },
  {
    id: "canglang",
    zh: "沧浪",
    en: "Lagoon",
    hue: 195,
    intro: "深水微澜的青蓝之间，冷静通透，专注而不压抑。",
    light: {
      primary: "#2e9696",
      hover: "#158687",
      pressed: "#077878",
      soft: "#d5f0ef",
      onPrimary: "#122323",
      onSoft: "#005f5f",
      topbar: "#f4fbfa",
      bottombar: "#eff8f8",
      card: "#fafefe",
      rail: "#ebf5f5",
      page: "#e5f2f2",
      sunken: "#d9e9e9",
      text: "#1d2f2f",
      text2: "#4d5f5f",
      text3: "#7a8a89",
      border: "#c8dddc",
      divider: "#dae9e8",
    },
    dark: {
      primary: "#7acbca",
      hover: "#8edada",
      pressed: "#6abdbc",
      soft: "#1b3838",
      onPrimary: "#081d1d",
      onSoft: "#9ad2d1",
      topbar: "#182222",
      bottombar: "#131d1d",
      card: "#1c2727",
      rail: "#121b1b",
      page: "#0a1211",
      sunken: "#050b0b",
      text: "#d7e2e2",
      text2: "#9aa8a8",
      text3: "#697676",
      border: "#2d3d3c",
      divider: "#253030",
    },
    rampLight: ["#2b5c5b","#277171","#2c8686","#429a99","#65abab","#8abcbb"],
    rampDark: ["#4e7e7e","#4d9493","#52a8a8","#66bbbb","#85cdcc","#a9dcdc"],
    primaryOklch: [0.615, 0.092, 195],
  },
  {
    id: "dailan",
    zh: "黛蓝",
    en: "Cobalt",
    hue: 258,
    intro: "远山含黛的深邃蓝，理性安定，默认的长工作色。",
    light: {
      primary: "#4073bd",
      hover: "#3264ac",
      pressed: "#28579a",
      soft: "#ddebff",
      onPrimary: "#f8fafd",
      onSoft: "#29528d",
      topbar: "#f6f9fe",
      bottombar: "#f2f6fd",
      card: "#fbfdff",
      rail: "#eef3fa",
      page: "#e9f0f9",
      sunken: "#dee6f1",
      text: "#242c37",
      text2: "#535b67",
      text3: "#808791",
      border: "#cfd9e7",
      divider: "#dfe6ef",
    },
    dark: {
      primary: "#89b8fc",
      hover: "#a2c8ff",
      pressed: "#7ba9ee",
      soft: "#22334b",
      onPrimary: "#0e1a2b",
      onSoft: "#a6c8fa",
      topbar: "#1c2026",
      bottombar: "#171b22",
      card: "#20252c",
      rail: "#15191f",
      page: "#0d1015",
      sunken: "#070a0e",
      text: "#dbe0e8",
      text2: "#9ea5af",
      text3: "#6e737c",
      border: "#333a44",
      divider: "#292e35",
    },
    rampLight: ["#39537b","#3f659c","#4a77ba","#5c8bcf","#769fdb","#95b3e0"],
    rampDark: ["#5a769f","#6087c2","#6a99df","#7cacf3","#96c0fe","#b5d3ff"],
    primaryOklch: [0.555, 0.128, 258],
  },
  {
    id: "jinzi",
    zh: "堇紫",
    en: "Violet",
    hue: 300,
    intro: "堇菜花瓣的雅紫，微带神秘，适合夜间创作氛围。",
    light: {
      primary: "#8262b5",
      hover: "#7354a5",
      pressed: "#664894",
      soft: "#ede5ff",
      onPrimary: "#faf9fc",
      onSoft: "#5c4285",
      topbar: "#faf8fd",
      bottombar: "#f7f4fc",
      card: "#fdfcff",
      rail: "#f3f1f9",
      page: "#f0edf7",
      sunken: "#e7e3ef",
      text: "#2d2936",
      text2: "#5c5866",
      text3: "#888490",
      border: "#dad5e5",
      divider: "#e6e3ee",
    },
    dark: {
      primary: "#c2a7f4",
      hover: "#d1b9ff",
      pressed: "#b499e6",
      soft: "#362c47",
      onPrimary: "#1c1528",
      onSoft: "#cdbbf2",
      topbar: "#211e26",
      bottombar: "#1c1a21",
      card: "#25232b",
      rail: "#1a171e",
      page: "#110f14",
      sunken: "#0a090d",
      text: "#e1dee7",
      text2: "#a6a2ad",
      text3: "#74717b",
      border: "#3b3742",
      divider: "#2e2c34",
    },
    rampLight: ["#594975","#6d5694","#8266b0","#9579c5","#a78fd2","#b8a7d9"],
    rampDark: ["#7b6b99","#8f78b9","#a387d5","#b69ae9","#c7aff5","#d8c7fb"],
    primaryOklch: [0.565, 0.128, 300],
  },
  {
    id: "yanzhi",
    zh: "胭脂",
    en: "Rouge",
    hue: 342,
    intro: "胭脂晕开的玫红，柔和浪漫，轻盈不腻。",
    light: {
      primary: "#af5c92",
      hover: "#9f4e83",
      pressed: "#8e4375",
      soft: "#fde0f1",
      onPrimary: "#2a1923",
      onSoft: "#793763",
      topbar: "#fdf7fa",
      bottombar: "#fbf3f8",
      card: "#fffcfd",
      rail: "#f8f0f4",
      page: "#f6ecf2",
      sunken: "#eee1e8",
      text: "#34272f",
      text2: "#64565e",
      text3: "#8e8289",
      border: "#e3d3dc",
      divider: "#ede1e8",
    },
    dark: {
      primary: "#e99dcc",
      hover: "#f8aedc",
      pressed: "#db8ebe",
      soft: "#432839",
      onPrimary: "#25121e",
      onSoft: "#eab2d4",
      topbar: "#251d22",
      bottombar: "#20191d",
      card: "#2a2227",
      rail: "#1d161a",
      page: "#140e11",
      sunken: "#0d080b",
      text: "#e6dde2",
      text2: "#aca1a7",
      text3: "#7a7075",
      border: "#41353c",
      divider: "#332a2f",
    },
    rampLight: ["#6e425e","#8a4c74","#a45a89","#b86d9d","#c785ae","#d29fbe"],
    rampDark: ["#926480","#af6e97","#c87bac","#dc8dbf","#eaa5cf","#f3bfde"],
    primaryOklch: [0.59, 0.126, 342],
  },
  {
    id: "xuanmo",
    zh: "玄墨",
    en: "Ink",
    hue: 260,
    intro: "纸墨本色的中性主题，近乎无彩，让乐谱自己说话。",
    light: {
      primary: "#313439",
      hover: "#25282d",
      pressed: "#1a1d21",
      soft: "#e8e9eb",
      onPrimary: "#f8fafd",
      onSoft: "#505357",
      topbar: "#f8f9fb",
      bottombar: "#f4f6f8",
      card: "#fcfdfe",
      rail: "#f1f2f5",
      page: "#edeff2",
      sunken: "#e3e5e9",
      text: "#292b30",
      text2: "#585b5f",
      text3: "#84868a",
      border: "#d5d8dd",
      divider: "#e3e5e9",
    },
    dark: {
      primary: "#d2d5db",
      hover: "#e2e5eb",
      pressed: "#c3c6cc",
      soft: "#313234",
      onPrimary: "#19191b",
      onSoft: "#c3c6ca",
      topbar: "#1e2022",
      bottombar: "#1a1b1d",
      card: "#232527",
      rail: "#18191b",
      page: "#0f1012",
      sunken: "#090a0b",
      text: "#dee0e2",
      text2: "#a2a5a8",
      text3: "#717376",
      border: "#37393d",
      divider: "#2c2d30",
    },
    rampLight: ["#515356","#626469","#74777c","#878a8f","#9a9da2","#afb1b5"],
    rampDark: ["#727578","#83868b","#95989e","#a7abb1","#bbbec3","#cfd1d5"],
    primaryOklch: [0.325, 0.01, 260],
  },
]

export const ATLAS_IDS = THEME_ATLAS.map((t) => t.id)
export const ATLAS_BY_ID: Record<string, AtlasTheme> = Object.fromEntries(
  THEME_ATLAS.map((t) => [t.id, t]),
)

/** 默认主题：黛蓝（与旧站点蓝最接近的色相 258°） */
export const ATLAS_DEFAULT = "dailan"

/** '#rrggbb' → 0xrrggbb（无效输入返回 fallback） */
export function hexToNum(hex: string, fallback = 0x4aa3ff): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  return m ? parseInt(m[1]!, 16) : fallback
}

// ── 任意段数色阶（OKLCH 感知亮度等距；公式与测试台 trackRampFormula 一致） ──
function oklchToRgb(L: number, C: number, hDeg: number): [number, number, number] {
  const h = (hDeg * Math.PI) / 180
  const a = C * Math.cos(h)
  const b = C * Math.sin(h)
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.291485548 * b
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3
  const lin = (x: number): number => {
    x = Math.min(1, Math.max(0, x))
    return x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055
  }
  return [
    Math.round(lin(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s) * 255),
    Math.round(lin(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s) * 255),
    Math.round(lin(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s) * 255),
  ]
}

/**
 * 某主题 N 条路径的球轨色阶（0x 数值数组）。
 * 6 段直接回吐测试台调好的 trackRamp6（与视觉验收一致）；
 * 其它段数按 trackRampFormula 生成：色相锁定、OKLCH 亮度等距、彩度正弦弧线收放。
 */
export function themeRamp(id: string, mode: ThemeMode, count: number): number[] {
  const t = ATLAS_BY_ID[id] ?? ATLAS_BY_ID[ATLAS_DEFAULT]!
  const c = Math.max(1, Math.round(count))
  const table = (mode === "light" ? t.rampLight : t.rampDark).map((h) => hexToNum(h))
  if (c === 6) return table.slice()
  const [L0, L1] = mode === "light" ? [0.44, 0.76] : [0.56, 0.86]
  const [, cp, hue] = t.primaryOklch
  const out: number[] = []
  for (let i = 0; i < c; i++) {
    const u = c === 1 ? 0 : i / (c - 1)
    const L = L0 + (L1 - L0) * u
    const C = cp * 0.92 * (0.62 + 0.38 * Math.sin(Math.PI * u))
    const [r, g, b] = oklchToRgb(L, C, hue)
    out.push((r << 16) | (g << 8) | b)
  }
  return out
}
