// 在线 GM 音色（midi-js-soundfonts · FluidR3_GM）的镜像与直链：单一来源。
// 音源协议：FluidR3_GM by Frank Wen，CC-BY 3.0（署名 3.0）；
// 本工程只保存重下链接、不分发音色本体。
export const SOUND_BASES = [
  'https://gleitz.github.io/midi-js-soundfonts/FluidR3_GM/', // 官方
  'https://goldst.dev/midi-js-soundfonts/FluidR3_GM/', // 作者镜像
  'https://fastly.jsdelivr.net/gh/gleitz/midi-js-soundfonts@master/FluidR3_GM/', // fastly（国内友好）
  'https://cdn.jsdelivr.net/gh/gleitz/midi-js-soundfonts@master/FluidR3_GM/', // jsDelivr
]

/** 整包 .js 直链（资源管理器下载 / 缓存 key / 工程包重下链接都以乐器名为 id） */
export function wholeUrl(sfName: string): string {
  return `${SOUND_BASES[0]}${sfName}-mp3.js`
}

/** 打包音色文件本体时必须随附的署名（CC-BY 3.0 要求） */
export const SOUNDFONT_ATTRIBUTION =
  'FluidR3_GM soundfont by Frank Wen — Creative Commons Attribution 3.0 (CC-BY 3.0). ' +
  'License: https://creativecommons.org/licenses/by/3.0/ · ' +
  'Source: https://github.com/gleitz/midi-js-soundfonts'