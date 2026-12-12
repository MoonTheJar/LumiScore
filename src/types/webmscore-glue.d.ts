// webmscore 的 Emscripten glue 没有附带类型声明。这里只声明本项目用到的
// 工厂返回结构；glue 每次调用都会创建一个独立的 Module 实例，因此可以在
// 某个来源初始化失败后，用下一个来源的字节重新调用工厂。
declare module 'webmscore/webmscore.lib.js' {
  export interface WebmscoreGlueModule {
    HEAPU8: Uint8Array
    _malloc(size: number): number
    _free(ptr: number): void
    stringToUTF8(str: string, ptr: number, maxBytes: number): void
    UTF8ToString(ptr: number): string
    ccall(
      name: string,
      returnType: string | null,
      argTypes: string[],
      args: unknown[],
    ): unknown
  }

  export type WebmscoreGlueFactory = (
    options: Record<string, unknown>,
  ) => Promise<WebmscoreGlueModule>

  const factory: WebmscoreGlueFactory
  export default factory
}
