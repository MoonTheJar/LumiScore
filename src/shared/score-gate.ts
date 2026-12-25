// ScoreGate 适配层：把 src/shared/kernel/ 下的两个 UMD 内核
// （measure-core.js v2.1 + score-gate.js v1.1；移植后仅追加有回归覆盖的本地修复）
// 以稳定的 ESM 入口暴露给主项目。
//
// 内核是 UMD 普通脚本：dev 下作为原生 ESM 执行时没有 export 语句，
// 靠 `root.ScoreGate = api` 挂全局；build/vitest 下走 CJS interop，
// module.exports 变成默认导出。所以这里用「副作用导入保求值顺序
// + namespace 默认导出兜底 + globalThis 兜底」三重取法，三个运行态都稳。
//
// 求值顺序是硬约束：measure-core 必须先于 score-gate 求值，
// score-gate 的工厂在初始化时读取 root.MeasureCheck（measure-core
// 尾部会无条件挂 window.MeasureCheck）。

import './kernel/measure-core.js'
import * as scoreGateNs from './kernel/score-gate.js'

export type {
  GateAction,
  GateInput,
  GateLocation,
  GateLog,
  GateOptions,
  GateReport,
  GateStatus,
} from './kernel/score-gate.js'
export type {
  MeasureCheckResult,
  MeasureIssue,
  MeasureStatus,
  MeasureSummary,
} from './kernel/measure-core.js'

type ScoreGateApi = typeof import('./kernel/score-gate.js')['default']

// dev（原生 ESM）下内核没有 export 语句，namespace 的 default 为 undefined，
// API 在 globalThis.ScoreGate 上；build/vitest（CJS interop）下 default 即 API。
const api = (scoreGateNs.default
  ?? (globalThis as { ScoreGate?: ScoreGateApi }).ScoreGate) as ScoreGateApi

export default api
export const validateGate = api.validate
export const applyGateAction = api.applyAction
export const acceptGateReview = api.acceptReview
export const gateRules = api.rules
