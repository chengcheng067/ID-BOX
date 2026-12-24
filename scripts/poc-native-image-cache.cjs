/**
 * F01 POC 辅助：由 Electron nativeImage 预解码缓存实现的同步 NativeImageFactory。
 *
 * 供 tests/visualPoc.test.ts 的 runVisualPoc({ nativeImageFactory }) 注入；
 * 解码像素与生产 preprocessFromPath 完全同源（electron.nativeImage），
 * 仅把「解码耗时」从单图编码计时中剥离，并单独统计在解码缓存 index.json 中。
 */
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

function createCachedNativeImageFactory(cacheDir) {
  const index = JSON.parse(fs.readFileSync(path.join(cacheDir, 'index.json'), 'utf8'))
  const byPath = new Map()
  for (const item of Object.values(index.items)) byPath.set(item.path, item)

  return {
    nativeImage: {
      createFromPath(filePath) {
        const item = byPath.get(filePath)
        if (!item) throw new Error(`解码缓存缺失：${filePath}`)
        const key = crypto.createHash('sha1').update(filePath).digest('hex')
        const r256 = fs.readFileSync(path.join(cacheDir, `${key}.r256`))
        const raw = fs.readFileSync(path.join(cacheDir, `${key}.raw`))
        return {
          getSize: () => ({ width: item.w, height: item.h }),
          resize: (opts) => {
            if (opts.width !== 256 || opts.height !== 256) throw new Error('缓存仅含 256×256 缩放图')
            return {
              getSize: () => ({ width: item.rw, height: item.rh }),
              toBitmap: () => new Uint8Array(r256.buffer, r256.byteOffset, r256.byteLength)
            }
          },
          toBitmap: () => new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
        }
      }
    },
    decodeStats: { count: index.count, totalMs: index.decodeMsSum, avgMs: index.decodeMsSum / Math.max(1, index.count) }
  }
}

module.exports = { createCachedNativeImageFactory }
