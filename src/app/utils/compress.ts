/**
 * 2026-12-11 用户需求：导出文件太大（42MB），要做「压缩」与「更直接的格式」。
 *
 * 这里提供 gzip 压缩/解压能力（浏览器原生 CompressionStream）。
 *
 * 为什么用原生 API 而不是 JS 库：
 * - 不引入依赖、不占包体积
 * - 流式处理，内存占用恒定（大文件不爆）
 * - Android WebView（Chrome 80+）已支持；不支持时上层会**自动降级为不压缩**，
 *   并保持导出行为可用（不会因为压缩不可用就导不出）。
 */

/** 当前环境是否支持压缩流（用于决定是否走 gzip） */
export function supportsGzip(): boolean {
  return typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined'
}

/** gzip 压缩一个 Blob（不支持时原样返回） */
export async function gzipBlob(blob: Blob): Promise<Blob> {
  if (!supportsGzip()) return blob
  try {
    const stream = blob.stream().pipeThrough(new CompressionStream('gzip'))
    return await new Response(stream).blob()
  } catch {
    // 压缩失败不能让导出失败：退回原始内容
    return blob
  }
}

/** 解压 gzip Blob 为文本（不支持时按纯文本读） */
export async function gunzipBlobToText(blob: Blob): Promise<string> {
  if (!supportsGzip()) return blob.text()
  const stream = blob.stream().pipeThrough(new DecompressionStream('gzip'))
  return await new Response(stream).text()
}

/**
 * 判断一个 Blob 是否是 gzip（看魔数 1F 8B）。
 * 这样导入端不依赖文件名后缀，用户改过名也能正确识别。
 */
export async function isGzipBlob(blob: Blob): Promise<boolean> {
  try {
    const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer())
    return head.length === 2 && head[0] === 0x1f && head[1] === 0x8b
  } catch {
    return false
  }
}

/**
 * 读取一个「可能是 gzip 也可能是明文」的 JSON 文件为文本。
 * 供导入端统一入口，兼容旧版未压缩的导出文件。
 */
export async function readJsonFileMaybeGzip(file: Blob): Promise<string> {
  if (await isGzipBlob(file)) return gunzipBlobToText(file)
  return file.text()
}
