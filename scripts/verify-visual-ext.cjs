/**
 * V1.5 F01 可选视觉扩展包校验脚本（零新增依赖，纯 Node CJS）。
 *
 * 契约源：`docs/76 §2:91-92`、`§5.2:335-346`、`§7 T01:556`；`docs/73 §1:15-28`。
 *
 * ## 两种用法
 *
 * 1. `node scripts/verify-visual-ext.cjs`（无参）—— **静态契约自检**：
 *    校验主包依赖白名单（零 ORT / 零模型 / `extraResources` 未增）、许可红线常量、
 *    既有 88.6 MB 安装包基线。本机尚无扩展包时仍给出可核验的绿灯，并明确打印
 *    「未提供扩展包，未校验模型 SHA256」，绝不假装已测过模型包。
 * 2. `node scripts/verify-visual-ext.cjs <扩展包目录|zip> [--sha256 <hex>]`
 *    —— **完整扩展包校验**：manifest 许可 Apache-2.0 硬断言、`mobileclip` 关键字硬拒、
 *    必需文件清单、LICENSE / THIRD_PARTY_NOTICES 内容、preprocessor.json 形状、
 *    `model.onnx` 字节数与 SHA256 逐字节流式复算。
 *
 * `--fixture` 仅供 `tests/visualPoc.test.ts` 用合成小文件验证脚本判废逻辑，
 * 会在输出里显式标注 FIXTURE MODE，绝不用于真实扩展包验收。
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

// ── 契约常量（与 src/shared/visual.ts 保持逐字一致，单测会比对两份）────────
const MODEL_ID = 'siglip2-base-patch16-256-vision-int8'
const ALLOWED_LICENSE = 'apache-2.0'
const MODEL_BYTES = 94737653
const DIM = 768
const INPUT_SIZE = 256
const REQUIRED_FILES = [
  'model.onnx',
  'preprocessor.json',
  'LICENSE',
  'THIRD_PARTY_NOTICES',
  'manifest.json'
]
const FORBIDDEN_KEYWORDS = ['mobileclip', 'mobileclip2', 'apple-amlr']
const MAIN_FORBIDDEN_DEPS = [
  'onnxruntime-node',
  'onnxruntime-common',
  '@huggingface/transformers',
  'sharp',
  'better-sqlite3',
  'sqlite-vec',
  'hnswlib-node'
]
const BASELINE_SETUP_BYTES = 88586693 // release/IDBOX-Setup-1.4.0.exe

const ROOT = path.resolve(__dirname, '..')
const errors = []
const notes = []

function fail(msg) {
  errors.push(msg)
}

function hasForbiddenKeyword(text) {
  if (typeof text !== 'string') return false
  const lower = text.toLowerCase()
  return FORBIDDEN_KEYWORDS.find((kw) => lower.includes(kw)) || null
}

function isHex64(s) {
  return typeof s === 'string' && /^[0-9a-fA-F]{64}$/.test(s)
}

/** 主包零增重检查：依赖白名单 + extraResources + 既有安装包基线 */
function verifyMainPackage() {
  const pkgPath = path.join(ROOT, 'package.json')
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
  const deps = Object.keys(pkg.dependencies || {})
  const devDeps = Object.keys(pkg.devDependencies || {})
  for (const bad of MAIN_FORBIDDEN_DEPS) {
    if (deps.includes(bad)) fail(`主包 dependencies 混入视觉/原生依赖：${bad}（体积红线）`)
    if (devDeps.includes(bad)) fail(`主包 devDependencies 混入视觉/原生依赖：${bad}（应只在可选扩展包构建链）`)
  }
  const extra = JSON.stringify(pkg.build && pkg.build.extraResources ? pkg.build.extraResources : [])
  if (/visual|onnx|model\.onnx|siglip/i.test(extra)) {
    fail('build.extraResources 出现视觉模型/ORT 产物，主包会增重')
  }
  if (!fs.existsSync(path.join(ROOT, 'scripts', 'verify-deps.cjs'))) {
    fail('缺少 scripts/verify-deps.cjs（verify:pack 依赖它）')
  }
  const setup = path.join(ROOT, 'release', 'IDBOX-Setup-1.4.0.exe')
  if (fs.existsSync(setup)) {
    const size = fs.statSync(setup).size
    notes.push(`88.6 MB 基线安装包：release/IDBOX-Setup-1.4.0.exe = ${size} B（未重新出包）`)
    if (size !== BASELINE_SETUP_BYTES) {
      notes.push(`注意：基线安装包字节数与 T01 记录值 ${BASELINE_SETUP_BYTES} B 不同，请核对是否重新构建`)
    }
  } else {
    notes.push('未找到 1.4.0 基线安装包，跳过安装包体积比对')
  }
  notes.push(`主包 dependencies 共 ${deps.length} 项，零视觉/ORT 依赖；extraResources 未增`)
}

/** 校验 manifest.json 内容（许可红线 + 模型身份 + 尺寸/哈希形态） */
function validateManifest(manifest, fixture) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    fail('manifest.json 不是 JSON 对象')
    return
  }
  for (const key of ['url', 'sha256', 'size', 'modelId', 'revision', 'dim', 'license']) {
    if (manifest[key] === undefined) fail(`manifest.json 缺字段 ${key}`)
  }
  const license = String(manifest.license || '').trim().toLowerCase()
  if (license !== ALLOWED_LICENSE) {
    fail(`许可白名单不通过：license=${String(manifest.license)}（只允许 ${ALLOWED_LICENSE}）`)
  }
  if (manifest.modelId !== MODEL_ID) {
    fail(`模型白名单不通过：modelId=${String(manifest.modelId)}（只允许 ${MODEL_ID}）`)
  }
  if (typeof manifest.dim !== 'number' || manifest.dim !== DIM) {
    fail(`向量维度不通过：dim=${String(manifest.dim)}（应为 ${DIM}）`)
  }
  if (!isHex64(manifest.sha256)) fail('manifest.sha256 不是 64 位十六进制摘要')
  const expectedSize = fixture ? null : MODEL_BYTES
  if (typeof manifest.size !== 'number' || !Number.isInteger(manifest.size) || manifest.size <= 0) {
    fail('manifest.size 不是正整数')
  } else if (expectedSize !== null && manifest.size !== expectedSize) {
    fail(`manifest.size=${manifest.size} 与上游 vision_quantized 字节数 ${expectedSize} 不符`)
  }
  const kw = hasForbiddenKeyword(JSON.stringify(manifest))
  if (kw) fail(`许可红线命中：manifest 含禁止关键字「${kw}」`)
}

/** 校验 LICENSE / THIRD_PARTY_NOTICES / preprocessor.json 文本 */
function validateNotices(files) {
  const license = files['LICENSE']
  if (!license) fail('缺少 LICENSE')
  else if (!/apache\s+license/i.test(license) || !/version\s+2\.0/i.test(license)) {
    fail('LICENSE 不是 Apache-2.0 上游声明')
  }
  const notices = files['THIRD_PARTY_NOTICES']
  if (!notices) fail('缺少 THIRD_PARTY_NOTICES')
  else if (!/onnxruntime/i.test(notices) || !/\bMIT\b/i.test(notices)) {
    fail('THIRD_PARTY_NOTICES 未包含 ONNX Runtime MIT 声明')
  }
  const pre = files['preprocessor.json']
  if (!pre) fail('缺少 preprocessor.json')
  else {
    try {
      const parsed = JSON.parse(pre)
      if (parsed && parsed.input_size && parsed.input_size !== INPUT_SIZE) {
        fail(`preprocessor.json input_size=${parsed.input_size} 与模型 ${INPUT_SIZE} 不符`)
      }
    } catch (err) {
      fail(`preprocessor.json 损坏：${err.message}`)
    }
  }
}

/** 流式算 SHA256（目录文件） */
function hashFile(absPath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    let size = 0
    const stream = fs.createReadStream(absPath)
    stream.on('data', (chunk) => {
      size += chunk.length
      hash.update(chunk)
    })
    stream.on('error', reject)
    stream.on('end', () => resolve({ sha256: hash.digest('hex'), size }))
  })
}

/** 校验目录形态扩展包 */
async function verifyDir(dir, opts) {
  const entries = fs.readdirSync(dir)
  for (const required of REQUIRED_FILES) {
    if (!entries.includes(required)) fail(`扩展包缺少必需文件：${required}`)
  }
  for (const name of entries) {
    const kw = hasForbiddenKeyword(name)
    if (kw) fail(`扩展包文件名命中许可红线「${kw}」：${name}`)
  }
  const files = {}
  for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES', 'preprocessor.json', 'manifest.json']) {
    if (fs.existsSync(path.join(dir, name))) files[name] = fs.readFileSync(path.join(dir, name), 'utf8')
  }
  let manifest = null
  if (files['manifest.json']) {
    try {
      manifest = JSON.parse(files['manifest.json'])
    } catch (err) {
      fail(`manifest.json 损坏：${err.message}`)
    }
  }
  validateManifest(manifest, opts.fixture)
  validateNotices(files)
  if (opts.sha256 && !isHex64(opts.sha256)) fail('--sha256 参数不是 64 位十六进制摘要')
  if (fs.existsSync(path.join(dir, 'model.onnx'))) {
    const { sha256, size } = await hashFile(path.join(dir, 'model.onnx'))
    if (manifest && manifest.sha256 && sha256 !== manifest.sha256.toLowerCase()) {
      fail(`model.onnx SHA256 不匹配：manifest=${manifest.sha256}，实测=${sha256}`)
    }
    if (opts.sha256 && sha256 !== opts.sha256.toLowerCase()) {
      fail(`model.onnx SHA256 不匹配：--sha256=${opts.sha256}，实测=${sha256}`)
    }
    if (!opts.fixture && size !== MODEL_BYTES) {
      fail(`model.onnx 字节数=${size}，与上游 ${MODEL_BYTES} 不符`)
    }
    notes.push(`model.onnx 实测：${size} B，sha256=${sha256}`)
  }
}

/** 校验 zip 形态扩展包（流式读取，不解压落盘，零额外依赖） */
async function verifyZip(zipPath, opts) {
  let yauzl
  try {
    yauzl = require('yauzl')
  } catch (err) {
    fail(`读取 zip 需要仓库既有依赖 yauzl：${err.message}`)
    return
  }
  const zip = await new Promise((resolve, reject) => yauzl.open(zipPath, { lazyEntries: true }, (e, z) => (e ? reject(e) : resolve(z))))
  const names = new Set()
  const texts = {}
  let modelHash = ''
  let modelSize = 0
  let manifest = null
  await new Promise((resolve, reject) => {
    zip.on('error', reject)
    zip.on('entry', (entry) => {
      const name = entry.fileName
      const kw = hasForbiddenKeyword(name)
      if (kw) fail(`扩展包条目名命中许可红线「${kw}」：${name}`)
      names.add(name)
      zip.openReadStream(entry, (err, stream) => {
        if (err) return reject(err)
        const hash = crypto.createHash('sha256')
        const chunks = []
        let size = 0
        stream.on('data', (chunk) => {
          size += chunk.length
          hash.update(chunk)
          if (name === 'LICENSE' || name === 'THIRD_PARTY_NOTICES' || name === 'preprocessor.json' || name === 'manifest.json') {
            chunks.push(chunk)
          }
        })
        stream.on('error', reject)
        stream.on('end', () => {
          if (name === 'model.onnx') {
            modelHash = hash.digest('hex')
            modelSize = size
          } else if (chunks.length) {
            texts[name] = Buffer.concat(chunks).toString('utf8')
          }
          zip.readEntry()
        })
      })
    })
    zip.on('end', resolve)
    zip.readEntry()
  })
  for (const required of REQUIRED_FILES) {
    if (!names.has(required)) fail(`扩展包缺少必需文件：${required}`)
  }
  if (texts['manifest.json']) {
    try {
      manifest = JSON.parse(texts['manifest.json'])
    } catch (err) {
      fail(`manifest.json 损坏：${err.message}`)
    }
  }
  validateManifest(manifest, opts.fixture)
  validateNotices(texts)
  if (opts.sha256 && !isHex64(opts.sha256)) fail('--sha256 参数不是 64 位十六进制摘要')
  if (names.has('model.onnx')) {
    if (manifest && manifest.sha256 && modelHash !== manifest.sha256.toLowerCase()) {
      fail(`model.onnx SHA256 不匹配：manifest=${manifest.sha256}，实测=${modelHash}`)
    }
    if (opts.sha256 && modelHash !== opts.sha256.toLowerCase()) {
      fail(`model.onnx SHA256 不匹配：--sha256=${opts.sha256}，实测=${modelHash}`)
    }
    if (!opts.fixture && modelSize !== MODEL_BYTES) {
      fail(`model.onnx 字节数=${modelSize}，与上游 ${MODEL_BYTES} 不符`)
    }
    notes.push(`model.onnx 实测：${modelSize} B，sha256=${modelHash}`)
  }
}

async function main() {
  const argv = process.argv.slice(2)
  const fixture = argv.includes('--fixture')
  const shaIdx = argv.indexOf('--sha256')
  const sha256 = shaIdx >= 0 ? argv[shaIdx + 1] : ''
  const targetArg = argv.find((a) => !a.startsWith('--') && a !== sha256)
  if (fixture) notes.push('FIXTURE MODE：仅测试校验脚本逻辑，非真实模型包验收')

  verifyMainPackage()

  if (targetArg) {
    const target = path.resolve(targetArg)
    if (!fs.existsSync(target)) {
      fail(`找不到扩展包路径：${target}`)
    } else {
      const st = fs.statSync(target)
      notes.push(`校验扩展包：${target}`)
      if (st.isDirectory()) await verifyDir(target, { fixture, sha256 })
      else await verifyZip(target, { fixture, sha256 })
    }
  } else {
    notes.push('未提供扩展包路径：本次仅做静态契约校验，未校验 model.onnx SHA256 与运行时加载')
  }

  for (const n of notes) console.log('·', n)
  if (errors.length) {
    console.error(`\n${errors.length} 项校验失败：`)
    for (const e of errors) console.error('  [FAIL]', e)
    process.exit(1)
  }
  console.log(targetArg ? '\n扩展包校验通过' : '\n静态契约校验通过（模型包未实测）')
  process.exit(0)
}

main().catch((err) => {
  console.error('[FAIL] 校验脚本异常：', err)
  process.exit(1)
})
