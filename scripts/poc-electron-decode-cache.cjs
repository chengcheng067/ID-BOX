/**
 * F01 POC 辅助：在 Electron 主进程中用真实 `nativeImage` 预解码全部真实封面。
 *
 * 用途：vitest 跑在纯 Node 环境，拿不到 electron.nativeImage；本脚本一次性
 * 用与生产 `src/main/visual/preprocess.ts` 完全一致的路径解码并缓存：
 *   - 普通查询：`createFromPath().resize({width:256,height:256,quality:'good'}).toBitmap()`
 *   - 框选查询：`createFromPath().toBitmap()`（原图 RGBA，供纯 JS cropRgba + resizeRgba）
 *
 * 用法（需 unset ELECTRON_RUN_AS_NODE）：
 *   IDBOX_POC_DECODE_LIST=<JSON 路径数组> IDBOX_POC_DECODE_CACHE=<缓存目录> \
 *     electron.exe scripts/poc-electron-decode-cache.cjs
 *
 * 输出：缓存目录 `index.json` + `<sha1>.r256`（256×256 RGBA）+ `<sha1>.raw`（原图 RGBA）
 */
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { app, nativeImage } = require('electron')

const listPath = process.env['IDBOX_POC_DECODE_LIST']
const cacheDir = process.env['IDBOX_POC_DECODE_CACHE']
if (!listPath || !cacheDir) {
  console.error('需要 IDBOX_POC_DECODE_LIST 与 IDBOX_POC_DECODE_CACHE')
  process.exit(1)
}
const paths = JSON.parse(fs.readFileSync(listPath, 'utf8'))
fs.mkdirSync(cacheDir, { recursive: true })

/** Electron 33 nativeImage.toBitmap() 返回 Uint8Array/Buffer；旧版返回 {width,height,data}，二者兼容 */
function toRgbaBuffer(bitmap, width, height) {
  if (bitmap && typeof bitmap === 'object' && !ArrayBuffer.isView(bitmap) && bitmap.data) {
    return Buffer.from(bitmap.data.buffer, bitmap.data.byteOffset, bitmap.data.byteLength)
  }
  const view = bitmap instanceof Uint8Array ? bitmap : new Uint8Array(bitmap)
  if (view.length !== width * height * 4) throw new Error(`RGBA 长度 ${view.length} 与 ${width}×${height}×4 不符`)
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength)
}

app.whenReady().then(() => {
  const index = { decodeMsSum: 0, count: 0, items: {} }
  let failed = 0
  for (let i = 0; i < paths.length; i++) {
    const p = paths[i]
    const key = crypto.createHash('sha1').update(p).digest('hex')
    const t0 = performance.now()
    try {
      const img = nativeImage.createFromPath(p)
      const sz = img.getSize()
      if (!sz.width || !sz.height) throw new Error('空图像或解码失败')
      const resized = img.resize({ width: 256, height: 256, quality: 'good' }).toBitmap()
      const raw = img.toBitmap()
      fs.writeFileSync(path.join(cacheDir, `${key}.r256`), toRgbaBuffer(resized, 256, 256))
      fs.writeFileSync(path.join(cacheDir, `${key}.raw`), toRgbaBuffer(raw, sz.width, sz.height))
      index.items[key] = { path: p, w: sz.width, h: sz.height, rw: 256, rh: 256 }
      index.decodeMsSum += performance.now() - t0
      index.count++
    } catch (err) {
      failed++
      console.error(`[decode fail] ${p}: ${err instanceof Error ? err.message : String(err)}`)
    }
    if ((i + 1) % 200 === 0) console.log(`[decode] ${i + 1}/${paths.length}`)
  }
  fs.writeFileSync(path.join(cacheDir, 'index.json'), JSON.stringify(index, null, 2), 'utf8')
  console.log(`[decode done] ok=${index.count} failed=${failed} totalMs=${index.decodeMsSum.toFixed(1)} avgMs=${(index.decodeMsSum / Math.max(1, index.count)).toFixed(2)}`)
  app.exit(0)
})
