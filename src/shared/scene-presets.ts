// 场景预设数据标准（主项目与测试台共用，纯逻辑、不依赖 DOM / three）。
// 一个 JSON 文件 = 一套预设：
//   base     与工程包 project.json 的 surf 完全同构（Partial<SurfSettings>，缺省字段用主项目默认值补全）
//   controls 预设模式下暴露给用户的少量滑轨 / 开关 / 颜色控件，声明式描述绑定哪些参数、
//            输出范围、比例、钳位等；网站直接加载 JSON 就能用，新增预设只需往文件夹里放文件。

export const PRESET_SCHEMA = "lumiscore.scene-presets";
export const PRESET_VERSION = 1;

/** 逐谱运行时字段：属于当前乐谱，预设快照不携带、应用时始终保留当前谱的值 */
export const RUNTIME_SURF_KEYS = [
  "pathNames",
  "pathColors",
  "pathDefaultColors",
  "selectedPaths",
  "pathNums",
  "pathStrs",
] as const;

export type PresetBindingTo = [number, number] | [boolean, boolean] | string[];

export interface PresetBinding {
  /** SurfSettings 点路径，如 brightBall / matTune.score.rough / trackLine.opacity */
  path: string;
  /** range=线性重映射到 to；ratio=基准值 × 系数；offset=基准值 + 增量 */
  mode?: "range" | "ratio" | "offset";
  to?: PresetBindingTo;
  /** 可选：截取滑轨值的子区间再归一（缺省用整个 min..max） */
  from?: [number, number];
  /** 归一后的指数曲线（缺省 1） */
  curve?: number;
  /** 输出钳位 */
  clamp?: [number, number];
  /** 输出小数位 */
  round?: number;
}

export interface PresetSlider {
  type: "slider";
  id: string;
  name: string;
  nameEn?: string;
  unit?: string;
  min: number;
  max: number;
  step?: number;
  default: number;
  bindings: PresetBinding[];
}

export interface PresetToggle {
  type: "toggle";
  id: string;
  name: string;
  nameEn?: string;
  default: boolean;
  bindings: PresetBinding[];
}

export interface PresetColorValue {
  mode: "preset" | "custom" | "theme";
  /** mode=preset 时可为调色板条目 id 或十六进制值；mode=custom 时为十六进制值 */
  value?: string;
}

export interface PresetColorPaletteEntry {
  id?: string;
  name: string;
  nameEn?: string;
  value: string;
}

export interface PresetColor {
  type: "color";
  id: string;
  name: string;
  nameEn?: string;
  default: PresetColorValue;
  palette?: PresetColorPaletteEntry[];
  allowCustom?: boolean;
  allowTheme?: boolean;
  bindings: PresetBinding[];
}

export type PresetControl = PresetSlider | PresetToggle | PresetColor;

export interface ScenePreset {
  schema: typeof PRESET_SCHEMA;
  version: number;
  id: string;
  name: string;
  nameEn?: string;
  note?: string;
  noteEn?: string;
  swatch?: string[];
  /** 冻结：数据与加载代码保留，但第五页预设栏隐藏且不可选中/应用（不删除） */
  frozen?: boolean;
  base: Record<string, unknown>;
  controls: PresetControl[];
}

export interface PresetCheckResult {
  preset: ScenePreset | null;
  errors: string[];
  warnings: string[];
}

export interface PresetMeta {
  id: string;
  name: string;
  nameEn?: string;
  note?: string;
  noteEn?: string;
  swatch?: string[];
}

export interface ResolvePresetOptions<T extends object> {
  /** 主项目默认 surf（深合并 base 的底） */
  template: T;
  /** 当前谱的运行时字段（pathNames/pathColors/...），应用时保留 */
  runtime?: Partial<T>;
  controlValues?: Record<string, unknown>;
  /** 当前站点主题强调色（颜色控件 mode=theme 时用） */
  themeAccent?: number;
}

export interface ScenePresetImportResult {
  ok: boolean;
  errors: string[];
  name?: string;
}

/** 设置面板 ↔ 主项目之间的预设接口（面板只做展示与事件转发，状态与落盘在 main.ts） */
export interface ScenePresetPanelApi {
  list(): ScenePreset[];
  activeId(): string | null;
  values(): Record<string, unknown>;
  themeAccent(): number;
  onSelect(id: string | null): void;
  onControl(controlId: string, value: unknown): void;
  onCommit(): void;
  onImport(text: string): ScenePresetImportResult;
  onExport(): void;
}

/** 有明确口径的数值区间（与主项目 normalizeSurf / 面板滑轨一致），绑定输出超出时钳回 */
const RANGES: Record<string, [number, number]> = {
  viewRadius: [2, 40],
  viewFeather: [0, 3],
  bloomThreshold: [0, 1],
  bloomRadius: [0, 1],
  groundFade: [0, 1],
  trailPct: [0, 500],
  outlineWidth: [0.2, 8],
  toonLevels: [1, 5],
  brightBall: [0, 1],
  glowBall: [0, 1],
  brightLit: [0, 1],
  glowLit: [0, 1],
  brightGround: [0, 1],
  glowGround: [0, 1],
  brightSky: [0, 1],
  glowSky: [0, 1],
  scoreGlow: [0, 1],
  bloomStrength: [0, 4],
  "matTune.score.rough": [0, 1],
  "matTune.score.metal": [0, 1],
  "matTune.score.trans": [0, 1],
  "matTune.ground.rough": [0, 1],
  "matTune.ground.metal": [0, 1],
  "matTune.ground.trans": [0, 1],
  "matTune.ball.rough": [0, 1],
  "matTune.ball.metal": [0, 1],
  "matTune.ball.trans": [0, 1],
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function parseHexColor(hex: string): number | null {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(hex.trim());
  if (!m) return null;
  let s = m[1]!;
  if (s.length === 3) s = s.split("").map((ch) => ch + ch).join("");
  return parseInt(s, 16);
}

function isHexColor(v: unknown): v is string {
  return typeof v === "string" && parseHexColor(v) !== null;
}

function readPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const key of path.split(".")) {
    if (!isPlainObject(cur) || !(key in cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

function writePath(obj: Record<string, unknown>, path: string, value: unknown): boolean {
  const keys = path.split(".");
  let cur: Record<string, unknown> = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i]!;
    const next = cur[k];
    if (!isPlainObject(next)) return false;
    cur = next;
  }
  const last = keys[keys.length - 1];
  if (last === undefined) return false;
  cur[last] = value;
  return true;
}

function pathExists(template: unknown, path: string): boolean {
  let cur: unknown = template;
  for (const key of path.split(".")) {
    if (!isPlainObject(cur) || !(key in cur)) return false;
    cur = cur[key];
  }
  return true;
}

const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);

function assertSafeObjectTree(value: unknown, path: string, errors: string[]): void {
  if (!isPlainObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      errors.push(`${path}.${key} 包含禁止的键`);
      continue;
    }
    assertSafeObjectTree(child, `${path}.${key}`, errors);
  }
}

function validateBaseTypes(patch: Record<string, unknown>, template: unknown, path: string, errors: string[]): void {
  if (!isPlainObject(template)) return;
  for (const [key, value] of Object.entries(patch)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const childPath = `${path}.${key}`;
    if (!(key in template)) continue; // 顶层未知键由既有逻辑警告并删除。
    const expected = template[key];
    if (expected === null) {
      // 默认快照中的 null 无法提供联合类型信息；保留旧版对可空标量的兼容，
      // 但对象/数组形状仍由非空默认字段和绑定校验约束。
      if (isPlainObject(value) || Array.isArray(value)) {
        errors.push(`${childPath} 必须是标量或 null`);
      } else if (typeof value === "number" && !isFiniteNumber(value)) {
        errors.push(`${childPath} 必须是有限数字`);
      }
      continue;
    }
    if (isPlainObject(expected)) {
      if (!isPlainObject(value)) {
        errors.push(`${childPath} 必须是对象`);
        continue;
      }
      validateBaseTypes(value, expected, childPath, errors);
    } else if (value === null) {
      // 材质颜色等 number|null 标量在默认快照里可能恰好非空，null 是合法的“跟随材质/主题”；
      // 但字符串枚举（如 mat.*.preset、source、renderMode）绝不允许 null，否则会击穿材质构造。
      if (typeof expected === "string" || isPlainObject(expected) || Array.isArray(expected)) {
        errors.push(`${childPath} 不能为 null`);
      }
    } else if (Array.isArray(value) || typeof value !== typeof expected) {
      errors.push(`${childPath} 的类型必须与场景默认值一致（${typeof expected}）`);
    } else if (typeof expected === "number" && !isFiniteNumber(value)) {
      errors.push(`${childPath} 必须是有限数字`);
    }
  }
}

function deepMerge(target: Record<string, unknown>, patch: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(patch)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    const cur = target[k];
    if (isPlainObject(v) && isPlainObject(cur)) deepMerge(cur, v);
    else target[k] = structuredClone(v);
  }
}

export function normalizeColorValue(raw: unknown, fallback: PresetColorValue): PresetColorValue {
  if (typeof raw === "string") {
    const s = raw.trim();
    if (s === "theme" || s === "auto") return { mode: "theme" };
    if (s) return { mode: "custom", value: s };
  }
  if (isPlainObject(raw)) {
    const mode = raw.mode;
    const value = raw.value;
    if (mode === "theme") return { mode: "theme" };
    if ((mode === "preset" || mode === "custom") && typeof value === "string" && value)
      return { mode, value };
  }
  return { ...fallback };
}

/** 颜色控件当前值 → 数字颜色（theme 模式取当前站点强调色；preset 模式可写调色板 id 或十六进制） */
export function colorValueToNumber(
  value: PresetColorValue,
  themeAccent?: number,
  palette?: PresetColorPaletteEntry[],
  fallback = 0xffffff,
): number {
  if (value.mode === "theme" && isFiniteNumber(themeAccent)) return themeAccent;
  let hex = value.value;
  if (value.mode === "preset" && hex && palette) {
    const hit = palette.find((p) => p.id === hex || p.value === hex);
    if (hit) hex = hit.value;
  }
  if (typeof hex === "string") {
    const n = parseHexColor(hex);
    if (n !== null) return n;
  }
  if (isFiniteNumber(themeAccent)) return themeAccent;
  return fallback;
}

export function defaultControlValues(preset: ScenePreset): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of preset.controls) {
    out[c.id] = c.type === "color" ? { ...c.default } : c.default;
  }
  return out;
}

function finishNumber(v: number, b: PresetBinding): number {
  let out = v;
  if (b.clamp) out = clamp(out, b.clamp[0], b.clamp[1]);
  const range = RANGES[b.path];
  if (range) out = clamp(out, range[0], range[1]);
  if (typeof b.round === "number" && Number.isFinite(b.round)) {
    const p = 10 ** Math.max(0, Math.round(b.round));
    out = Math.round(out * p) / p;
  }
  return out;
}

function applySliderBindings(
  out: Record<string, unknown>,
  control: PresetSlider,
  value: number,
): void {
  const span = control.max - control.min;
  for (const b of control.bindings) {
    let t = span === 0 ? 0 : (value - control.min) / span;
    if (b.from) {
      const fs = b.from[1] - b.from[0];
      t = fs === 0 ? 0 : (value - b.from[0]) / fs;
    }
    t = clamp(t, 0, 1);
    const curve = b.curve ?? 1;
    if (curve !== 1) t = t ** curve;
    const mode = b.mode ?? "range";
    const to = b.to;
    if (!to) continue;
    if (mode === "range") {
      if (typeof to[0] === "boolean" || typeof to[1] === "boolean") {
        writePath(out, b.path, t >= 0.5 ? to[1] : to[0]);
      } else if (typeof to[0] === "string" || typeof to[1] === "string") {
        const idx = Math.round(t * (to.length - 1));
        writePath(out, b.path, to[idx]);
      } else {
        const lo = Number(to[0]);
        const hi = Number(to[1]);
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) continue;
        writePath(out, b.path, finishNumber(lo + (hi - lo) * t, b));
      }
    } else {
      const lo = Number(to[0]);
      const hi = Number(to[1]);
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) continue;
      const factor = lo + (hi - lo) * t;
      const cur = readPath(out, b.path);
      const baseVal = isFiniteNumber(cur) ? cur : 0;
      const v = mode === "ratio" ? baseVal * factor : baseVal + factor;
      writePath(out, b.path, finishNumber(v, b));
    }
  }
}

/** 把预设 + 控件当前值解析成完整 SurfSettings（深合并默认模板 → 应用控件 → 保留当前谱运行时字段） */
export function resolvePresetSurf<T extends object>(
  preset: ScenePreset,
  opts: ResolvePresetOptions<T>,
): T {
  const out = structuredClone(opts.template) as unknown as Record<string, unknown>;
  deepMerge(out, preset.base);
  const themeAccent = opts.themeAccent;
  if (out.sceneTheme === "auto" && isFiniteNumber(themeAccent)) {
    const mat = out.mat;
    if (isPlainObject(mat) && isPlainObject(mat.ground)) mat.ground.color = themeAccent;
    if (isPlainObject(out.lighting)) out.lighting.ambientColor = themeAccent;
  }
  const values = opts.controlValues ?? {};
  for (const control of preset.controls) {
    const raw = values[control.id];
    if (control.type === "slider") {
      const v = isFiniteNumber(raw) ? clamp(raw, control.min, control.max) : control.default;
      applySliderBindings(out, control, v);
    } else if (control.type === "toggle") {
      const on = typeof raw === "boolean" ? raw : control.default;
      for (const b of control.bindings) {
        let val: unknown = on;
        if (Array.isArray(b.to)) val = on ? b.to[1] : b.to[0];
        writePath(out, b.path, val);
      }
    } else {
      const cv = normalizeColorValue(raw, control.default);
      const num = colorValueToNumber(cv, themeAccent, control.palette);
      for (const b of control.bindings) writePath(out, b.path, num);
    }
  }
  if (opts.runtime) {
    const runtime = opts.runtime as Record<string, unknown>;
    for (const k of RUNTIME_SURF_KEYS) {
      if (k in runtime) out[k] = structuredClone(runtime[k]);
    }
  }
  return out as unknown as T;
}

/** 顶层差异补丁（只返回变化了的键；嵌套对象整块给出，适配 applySurf 的浅合并） */
export function diffSurfPatch<T extends object>(current: T, next: T): Partial<T> {
  const patch: Partial<T> = {};
  for (const key of Object.keys(next) as (keyof T)[]) {
    if (JSON.stringify(current[key]) !== JSON.stringify(next[key])) {
      (patch as Record<string, unknown>)[key as string] = next[key];
    }
  }
  return patch;
}

function validateBinding(
  raw: unknown,
  where: string,
  errors: string[],
  template: unknown,
  kind: "number" | "toggle" | "color",
): PresetBinding | null {
  if (!isPlainObject(raw)) {
    errors.push(`${where} 必须是对象`);
    return null;
  }
  const path = raw.path;
  if (typeof path !== "string" || !path) {
    errors.push(`${where}.path 必须是非空字符串`);
    return null;
  }
  if (template !== undefined) {
    if (!pathExists(template, path)) {
      errors.push(`${where}.path 不存在于场景参数：${path}`);
      return null;
    }
    const leaf = readPath(template, path);
    if (FORBIDDEN_KEYS.has(path.split(".")[0] ?? "")) {
      errors.push(`${where}.path 包含禁止的键`);
      return null;
    }
    if (kind === "color") {
      if (leaf !== null && typeof leaf !== "number") {
        errors.push(`${where}.path 不是颜色数值参数：${path}`);
        return null;
      }
    } else if (kind === "number") {
      if (leaf !== null && typeof leaf !== "number") {
        errors.push(`${where}.path 不是数值参数：${path}`);
        return null;
      }
    } else if (leaf !== null && !["boolean", "string", "number"].includes(typeof leaf)) {
      errors.push(`${where}.path 类型不支持开关绑定：${path}`);
      return null;
    }
  }
  const mode = raw.mode;
  if (mode !== undefined && mode !== "range" && mode !== "ratio" && mode !== "offset") {
    errors.push(`${where}.mode 只能是 range / ratio / offset`);
    return null;
  }
  let to: PresetBindingTo | undefined;
  if (raw.to !== undefined) {
    if (!Array.isArray(raw.to) || raw.to.length < 2) {
      errors.push(`${where}.to 至少需要两个值`);
      return null;
    }
    const arr = raw.to as unknown[];
    if (kind === "color") {
      errors.push(`${where}.to 对颜色绑定无效；颜色由控件值直接写入`);
      return null;
    }
    if (kind === "toggle") {
      if (arr.length !== 2 || typeof arr[0] !== "boolean" || typeof arr[1] !== "boolean") {
        errors.push(`${where}.to 开关范围必须是 [false, true]`);
        return null;
      }
      to = [arr[0], arr[1]];
    } else if (typeof arr[0] === "string" || typeof arr[1] === "string") {
      if (!arr.every((v) => typeof v === "string")) {
        errors.push(`${where}.to 字符串枚举必须全为字符串`);
        return null;
      }
      if (template !== undefined && typeof readPath(template, path) !== "string") {
        errors.push(`${where}.to 字符串枚举只能映射到字符串场景参数`);
        return null;
      }
      to = arr as string[];
    } else {
      if (!isFiniteNumber(arr[0]) || !isFiniteNumber(arr[1])) {
        errors.push(`${where}.to 必须是有限数字范围或字符串枚举`);
        return null;
      }
      if (template !== undefined && typeof readPath(template, path) !== "number") {
        errors.push(`${where}.to 数字范围只能映射到数值场景参数`);
        return null;
      }
      let lo = arr[0];
      let hi = arr[1];
      // ratio / offset 的 to 是系数或增量，不按参数本身的值域钳；最终输出在 resolve 时再钳
      const range = (mode ?? "range") === "range" ? RANGES[path] : undefined;
      if (range) {
        lo = clamp(lo, range[0], range[1]);
        hi = clamp(hi, range[0], range[1]);
      }
      to = [lo, hi];
    }
  } else if (kind === "number") {
    errors.push(`${where}.to 不能为空`);
    return null;
  }
  const binding: PresetBinding = { path };
  if (mode !== undefined) binding.mode = mode;
  if (to !== undefined) binding.to = to;
  if (raw.from !== undefined) {
    if (
      !Array.isArray(raw.from) ||
      raw.from.length !== 2 ||
      !isFiniteNumber(raw.from[0]) ||
      !isFiniteNumber(raw.from[1])
    ) {
      errors.push(`${where}.from 必须是 [min, max] 数字对`);
      return null;
    }
    binding.from = [raw.from[0], raw.from[1]];
  }
  if (raw.curve !== undefined) {
    if (!isFiniteNumber(raw.curve) || raw.curve <= 0) {
      errors.push(`${where}.curve 必须是正数`);
      return null;
    }
    binding.curve = raw.curve;
  }
  if (raw.clamp !== undefined) {
    if (
      !Array.isArray(raw.clamp) ||
      raw.clamp.length !== 2 ||
      !isFiniteNumber(raw.clamp[0]) ||
      !isFiniteNumber(raw.clamp[1])
    ) {
      errors.push(`${where}.clamp 必须是 [min, max] 数字对`);
      return null;
    }
    binding.clamp = [raw.clamp[0], raw.clamp[1]];
  }
  if (raw.round !== undefined) {
    if (!isFiniteNumber(raw.round) || raw.round < 0 || raw.round > 8) {
      errors.push(`${where}.round 必须是 0..8 的数字`);
      return null;
    }
    binding.round = Math.round(raw.round);
  }
  return binding;
}

/** 校验并规范化一份预设数据（JSON 根对象）。template 缺省时跳过参数路径存在性检查 */
export function validatePreset(raw: unknown, template?: object): PresetCheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const fail: PresetCheckResult = { preset: null, errors, warnings };
  if (!isPlainObject(raw)) {
    errors.push("预设文件根必须是 JSON 对象");
    return fail;
  }
  if (raw.schema !== PRESET_SCHEMA) errors.push(`schema 必须是 ${PRESET_SCHEMA}`);
  if (raw.version !== PRESET_VERSION) errors.push(`version 必须是 ${PRESET_VERSION}`);
  const id = raw.id;
  if (typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id)) {
    errors.push("id 必须是非空字符串（仅字母数字、下划线、连字符）");
  }
  const name = raw.name;
  if (typeof name !== "string" || !name.trim()) errors.push("name 必须是非空字符串");
  if (raw.frozen !== undefined && typeof raw.frozen !== "boolean") errors.push("frozen 必须是布尔值");
  if (errors.length) return fail;

  let base: Record<string, unknown> = {};
  if (raw.base !== undefined) {
    if (!isPlainObject(raw.base)) {
      errors.push("base 必须是对象");
    } else {
      assertSafeObjectTree(raw.base, "base", errors);
      base = structuredClone(raw.base);
      if (template) {
        const tmpl = template as Record<string, unknown>;
        validateBaseTypes(base, tmpl, "base", errors);
        for (const k of Object.keys(base)) {
          if (!(k in tmpl)) {
            warnings.push(`base.${k} 不是已知场景参数，已忽略`);
            delete base[k];
          }
        }
      }
      if (errors.length) return fail;
    }
  }

  const controls: PresetControl[] = [];
  const seenIds = new Set<string>();
  const rawControls = raw.controls;
  if (rawControls !== undefined && !Array.isArray(rawControls)) {
    errors.push("controls 必须是数组");
  } else if (Array.isArray(rawControls)) {
    rawControls.forEach((rc, index) => {
      const where = `controls[${index}]`;
      if (!isPlainObject(rc)) {
        errors.push(`${where} 必须是对象`);
        return;
      }
      const cid = rc.id;
      if (typeof cid !== "string" || !cid.trim()) {
        errors.push(`${where}.id 必须是非空字符串`);
        return;
      }
      if (seenIds.has(cid)) {
        errors.push(`${where}.id 重复：${cid}`);
        return;
      }
      seenIds.add(cid);
      const cname = rc.name;
      if (typeof cname !== "string" || !cname.trim()) {
        errors.push(`${where}.name 必须是非空字符串`);
        return;
      }
      const type = rc.type;
      const rawBindings = rc.bindings;
      if (!Array.isArray(rawBindings) || rawBindings.length === 0) {
        errors.push(`${where}.bindings 至少需要一条绑定`);
        return;
      }
      const kind = type === "color" ? "color" : type === "toggle" ? "toggle" : "number";
      if (type !== "slider" && type !== "toggle" && type !== "color") {
        errors.push(`${where}.type 只能是 slider / toggle / color`);
        return;
      }
      const bindings: PresetBinding[] = [];
      rawBindings.forEach((rb, bi) => {
        const b = validateBinding(rb, `${where}.bindings[${bi}]`, errors, template, kind);
        if (b) bindings.push(b);
      });
      if (bindings.length !== rawBindings.length) return;

      const nameEn = typeof rc.nameEn === "string" ? rc.nameEn : undefined;
      if (type === "slider") {
        const min = rc.min;
        const max = rc.max;
        const def = rc.default;
        if (!isFiniteNumber(min) || !isFiniteNumber(max) || max <= min) {
          errors.push(`${where} 需要有限数字 min < max`);
          return;
        }
        if (!isFiniteNumber(def)) {
          errors.push(`${where}.default 必须是有限数字`);
          return;
        }
        const clampedDef = clamp(def, min, max);
        if (clampedDef !== def) warnings.push(`${where}.default 超出范围，已钳到 ${clampedDef}`);
        const step = rc.step;
        if (step !== undefined && (!isFiniteNumber(step) || step <= 0)) {
          errors.push(`${where}.step 必须是正数`);
          return;
        }
        const ctrl: PresetSlider = {
          type: "slider",
          id: cid,
          name: cname,
          min,
          max,
          default: clampedDef,
          bindings,
        };
        if (nameEn !== undefined) ctrl.nameEn = nameEn;
        if (typeof rc.unit === "string" && rc.unit) ctrl.unit = rc.unit;
        if (isFiniteNumber(step)) ctrl.step = step;
        controls.push(ctrl);
      } else if (type === "toggle") {
        if (typeof rc.default !== "boolean") {
          errors.push(`${where}.default 必须是布尔值`);
          return;
        }
        const ctrl: PresetToggle = {
          type: "toggle",
          id: cid,
          name: cname,
          default: rc.default,
          bindings,
        };
        if (nameEn !== undefined) ctrl.nameEn = nameEn;
        controls.push(ctrl);
      } else {
        const fallback: PresetColorValue = { mode: "custom", value: "#ffffff" };
        const def = normalizeColorValue(rc.default, fallback);
        const palette: PresetColorPaletteEntry[] = [];
        if (rc.palette !== undefined) {
          if (!Array.isArray(rc.palette)) {
            errors.push(`${where}.palette 必须是数组`);
            return;
          }
          rc.palette.forEach((rp, pi) => {
            if (!isPlainObject(rp) || typeof rp.name !== "string" || !isHexColor(rp.value)) {
              errors.push(`${where}.palette[${pi}] 需要 name 与十六进制 value`);
              return;
            }
            const entry: PresetColorPaletteEntry = { name: rp.name, value: rp.value };
            if (typeof rp.id === "string" && rp.id) entry.id = rp.id;
            if (typeof rp.nameEn === "string" && rp.nameEn) entry.nameEn = rp.nameEn;
            palette.push(entry);
          });
        }
        const paletteIds = new Set(palette.map((p) => p.id).filter((id): id is string => !!id));
        const paletteValues = new Set(palette.map((p) => p.value.toLowerCase()));
        if (def.mode === "preset" && (!def.value
          || (!paletteIds.has(def.value) && !paletteValues.has(def.value.toLowerCase())))) {
          errors.push(`${where}.default 引用了调色板中不存在的颜色：${def.value}`);
          return;
        }
        if (def.mode === "custom" && !isHexColor(def.value)) {
          errors.push(`${where}.default 需要十六进制颜色或 theme`);
          return;
        }
        const ctrl: PresetColor = {
          type: "color",
          id: cid,
          name: cname,
          default: def,
          bindings,
        };
        if (nameEn !== undefined) ctrl.nameEn = nameEn;
        if (palette.length) ctrl.palette = palette;
        if (typeof rc.allowCustom === "boolean") ctrl.allowCustom = rc.allowCustom;
        if (typeof rc.allowTheme === "boolean") ctrl.allowTheme = rc.allowTheme;
        controls.push(ctrl);
      }
    });
  }
  if (errors.length) return fail;

  const preset: ScenePreset = {
    schema: PRESET_SCHEMA,
    version: PRESET_VERSION,
    id: id as string,
    name: (name as string).trim(),
    base,
    controls,
  };
  if (typeof raw.nameEn === "string" && raw.nameEn) preset.nameEn = raw.nameEn;
  if (typeof raw.note === "string" && raw.note) preset.note = raw.note;
  if (typeof raw.noteEn === "string" && raw.noteEn) preset.noteEn = raw.noteEn;
  if (Array.isArray(raw.swatch) && raw.swatch.every((c) => isHexColor(c)))
    preset.swatch = raw.swatch as string[];
  if (raw.frozen === true) preset.frozen = true;
  return { preset, errors: [], warnings };
}

// 文件夹即预设列表：src/shared/scene-presets/*.json 有多少文件就展示多少套（新增/替换文件即生效）
const presetModules = import.meta.glob("./scene-presets/*.json", {
  eager: true,
  import: "default",
}) as Record<string, unknown>;

export function loadBuiltinPresets(template?: object): ScenePreset[] {
  const entries = Object.entries(presetModules).sort(([a], [b]) => a.localeCompare(b));
  const out: ScenePreset[] = [];
  for (const [file, raw] of entries) {
    const checked = validatePreset(raw, template);
    if (checked.preset) out.push(checked.preset);
    else console.warn("[场景预设] 忽略无效预设文件", file, checked.errors);
  }
  return out;
}

export function presetFromSurf<T extends object>(
  surf: T,
  meta: PresetMeta,
  controls: PresetControl[] = [],
): ScenePreset {
  const base = structuredClone(surf) as unknown as Record<string, unknown>;
  for (const k of RUNTIME_SURF_KEYS) delete base[k];
  const preset: ScenePreset = {
    schema: PRESET_SCHEMA,
    version: PRESET_VERSION,
    id: meta.id,
    name: meta.name,
    base,
    controls: structuredClone(controls),
  };
  if (meta.nameEn !== undefined) preset.nameEn = meta.nameEn;
  if (meta.note !== undefined) preset.note = meta.note;
  if (meta.noteEn !== undefined) preset.noteEn = meta.noteEn;
  if (meta.swatch !== undefined) preset.swatch = [...meta.swatch];
  return preset;
}

export function serializePreset(preset: ScenePreset): string {
  return JSON.stringify(preset, null, 2);
}
