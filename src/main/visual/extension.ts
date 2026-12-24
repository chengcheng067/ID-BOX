/**
 * F01 可选扩展包最小加载骨架：目录布局、许可白名单、SHA256 复算、zip 安装与失败清理。
 *
 * 契约源：`docs/76 §2:91-92`、`§5.2:346`、`§6.2:420-430`、`§7 T01:556`。
 *
 * ## 安全与降级纪律
 *
 * - 许可白名单硬断言：`license === 'apache-2.0'` + `modelId === VISUAL_MODEL_ID` +
 *   **硬拒 `mobileclip` / `mobileclip2` / `apple-amlr` 关键字**（文件名、manifest、LICENSE 全文）；
 * - 下载/安装唯一联网动作是**取扩展包 zip**，绝不上传任何素材字节/封面/向量；
 * - zip 解压到 `.staging-*` 临时目录，校验全部通过才 `rename` 到 `<userData>/visual-ext/<revision>/`；
 *   任一失败删半成品并回退 L0，绝不污染主程序；
 * - 零新增主包依赖：`yauzl` 已是主包既有依赖，通过 `createRequire` + 变量模块名懒加载。
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { pipeline } from 'node:stream/promises'
import {
  VISUAL_ALLOWED_LICENSE,
  VISUAL_DIM,
  VISUAL_EXT_DIR_NAME,
  VISUAL_EXT_REQUIRED_FILES,
  VISUAL_EXTENSION_REVISION,
  VISUAL_INPUT_SIZE,
  VISUAL_MODEL_BYTES,
  VISUAL_MODEL_ID,
  isForbiddenModelName,
  type VisualExtensionInstallResult,
  type VisualExtensionManifest,
  type VisualLevel
} from '../../shared/visual'

export interface ExtensionVerifyResult {
  ok: boolean
  manifest?: VisualExtensionManifest
  modelSha256?: string
  error?: string
}

export interface VerifyExtensionOptions {
  /** 调用方指定的预期 SHA256（来自 `resources/visual-extension.json`） */
  expectedSha256?: string
  /** 仅测试夹具可覆盖模型字节数；生产严禁传 */
  expectedModelBytes?: number
}

export interface InstallExtensionOptions extends VerifyExtensionOptions {
  revision?: string
}

/** 最小 yauzl 接口（避免把类型依赖扩散到主包） */
interface ZipEntry {
  fileName: string
}
interface ZipFile {
  on(event: 'entry', cb: (entry: ZipEntry) => void): ZipFile
  on(event: 'error', cb: (err: Error) => void): ZipFile
  on(event: 'end', cb: () => void): ZipFile
  openReadStream(entry: ZipEntry, cb: (err: Error | null, stream: NodeJS.ReadableStream) => void): void
  readEntry(): void
  close(): void
}
interface YauzlLike {
  open(path: string, options: { lazyEntries: boolean }, cb: (err: Error | null, zip: ZipFile) => void): void
}

/** `<userData>/visual-ext/<revision>/` */
export function resolveVisualExtensionDir(userDataDir: string, revision: string = VISUAL_EXTENSION_REVISION): string {
  return path.join(userDataDir, VISUAL_EXT_DIR_NAME, revision)
}

/** 校验 manifest.json 内容（许可 / 模型身份 / 维度 / 尺寸 / SHA256 形态） */
export function validateExtensionManifest(raw: unknown): { ok: true; manifest: VisualExtensionManifest } | { ok: false; reason: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'manifest.json 不是 JSON 对象' }
  }
  const m = raw as Record<string, unknown>
  for (const key of ['url', 'sha256', 'size', 'modelId', 'revision', 'dim', 'license'] as const) {
    if (m[key] === undefined) return { ok: false, reason: `manifest.json 缺字段 ${key}` }
  }
  const whole = JSON.stringify(m)
  if (isForbiddenModelName(whole)) {
    return { ok: false, reason: '许可红线：manifest 含 MobileCLIP / apple-amlr 禁止关键字' }
  }
  if (typeof m['license'] !== 'string' || m['license'].trim().toLowerCase() !== VISUAL_ALLOWED_LICENSE) {
    return { ok: false, reason: `许可白名单不通过：license=${String(m['license'])}，只允许 ${VISUAL_ALLOWED_LICENSE}` }
  }
  if (m['modelId'] !== VISUAL_MODEL_ID) {
    return { ok: false, reason: `模型白名单不通过：modelId=${String(m['modelId'])}，只允许 ${VISUAL_MODEL_ID}` }
  }
  if (m['dim'] !== VISUAL_DIM) {
    return { ok: false, reason: `向量维度不通过：dim=${String(m['dim'])}，应为 ${VISUAL_DIM}` }
  }
  if (typeof m['sha256'] !== 'string' || !/^[0-9a-fA-F]{64}$/.test(m['sha256'])) {
    return { ok: false, reason: 'manifest.sha256 不是 64 位十六进制摘要' }
  }
  if (typeof m['size'] !== 'number' || !Number.isInteger(m['size']) || m['size'] !== VISUAL_MODEL_BYTES) {
    return { ok: false, reason: `manifest.size=${String(m['size'])}，与上游 ${VISUAL_MODEL_BYTES} B 不符` }
  }
  if (typeof m['url'] !== 'string' || m['url'].trim().length === 0) {
    return { ok: false, reason: 'manifest.url 为空' }
  }
  if (typeof m['revision'] !== 'string' || m['revision'].trim().length === 0) {
    return { ok: false, reason: 'manifest.revision 为空' }
  }
  return {
    ok: true,
    manifest: {
      url: m['url'],
      sha256: m['sha256'],
      size: m['size'],
      modelId: m['modelId'] as typeof VISUAL_MODEL_ID,
      revision: m['revision'],
      dim: VISUAL_DIM,
      license: VISUAL_ALLOWED_LICENSE
    }
  }
}

/** 流式算 SHA256 + 字节数 */
async function hashFile(absPath: string): Promise<{ sha256: string; size: number }> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    let size = 0
    const stream = fs.createReadStream(absPath)
    stream.on('data', (chunk: string | Buffer) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      size += buf.length
      hash.update(buf)
    })
    stream.on('error', reject)
    stream.on('end', () => resolve({ sha256: hash.digest('hex'), size }))
  })
}

/** 校验解压目录内的许可声明 / 预处理参数 */
function validateAuxiliaryTexts(dir: string): string | null {
  const licensePath = path.join(dir, 'LICENSE')
  const noticesPath = path.join(dir, 'THIRD_PARTY_NOTICES')
  const prePath = path.join(dir, 'preprocessor.json')
  if (!fs.existsSync(licensePath)) return '缺少 LICENSE'
  if (!fs.existsSync(noticesPath)) return '缺少 THIRD_PARTY_NOTICES'
  if (!fs.existsSync(prePath)) return '缺少 preprocessor.json'
  const license = fs.readFileSync(licensePath, 'utf8')
  if (!/apache\s+license/i.test(license) || !/version\s+2\.0/i.test(license)) {
    return 'LICENSE 不是 Apache-2.0 上游声明'
  }
  if (isForbiddenModelName(license)) return 'LICENSE 含禁止关键字'
  const notices = fs.readFileSync(noticesPath, 'utf8')
  if (!/onnxruntime/i.test(notices) || !/\bMIT\b/i.test(notices)) {
    return 'THIRD_PARTY_NOTICES 未包含 ONNX Runtime MIT 声明'
  }
  try {
    const pre = JSON.parse(fs.readFileSync(prePath, 'utf8')) as Record<string, unknown>
    if (pre['input_size'] !== undefined && pre['input_size'] !== VISUAL_INPUT_SIZE) {
      return `preprocessor.json input_size=${String(pre['input_size'])} 与模型 ${VISUAL_INPUT_SIZE} 不符`
    }
  } catch (err) {
    return `preprocessor.json 损坏：${err instanceof Error ? err.message : String(err)}`
  }
  return null
}

/** 校验已安装扩展包目录（必需文件 + 许可 + SHA256 + 字节数） */
export async function verifyExtensionDir(
  extensionDir: string,
  opts?: VerifyExtensionOptions
): Promise<ExtensionVerifyResult> {
  try {
    const entries = await fsp.readdir(extensionDir)
    for (const required of VISUAL_EXT_REQUIRED_FILES) {
      if (!entries.includes(required)) return { ok: false, error: `扩展包缺少必需文件：${required}` }
    }
    for (const name of entries) {
      if (isForbiddenModelName(name)) return { ok: false, error: `扩展包文件命中许可红线：${name}` }
    }
    const mPath = path.join(extensionDir, 'manifest.json')
    let manifestRaw: unknown
    try {
      manifestRaw = JSON.parse(await fsp.readFile(mPath, 'utf8'))
    } catch (err) {
      return { ok: false, error: `manifest.json 损坏：${err instanceof Error ? err.message : String(err)}` }
    }
    const checked = validateExtensionManifest(manifestRaw)
    if (!checked.ok) return checked

    const auxErr = validateAuxiliaryTexts(extensionDir)
    if (auxErr) return { ok: false, error: auxErr }

    const model = await hashFile(path.join(extensionDir, 'model.onnx'))
    if (model.sha256 !== checked.manifest.sha256.toLowerCase()) {
      return { ok: false, error: `model.onnx SHA256 不匹配：manifest=${checked.manifest.sha256}，实测=${model.sha256}` }
    }
    const expectedSha = opts?.expectedSha256?.toLowerCase()
    if (expectedSha && model.sha256 !== expectedSha) {
      return { ok: false, error: `model.onnx SHA256 与扩展源配置不符：期望=${expectedSha}，实测=${model.sha256}` }
    }
    const expectedBytes = opts?.expectedModelBytes ?? VISUAL_MODEL_BYTES
    if (model.size !== expectedBytes) {
      return { ok: false, error: `model.onnx 字节数=${model.size}，期望=${expectedBytes}` }
    }
    return { ok: true, manifest: checked.manifest, modelSha256: model.sha256 }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function loadYauzl(): YauzlLike {
  const base = typeof __filename === 'string' ? __filename : path.join(process.cwd(), 'index.cjs')
  const yauzlName = 'yauzl'
  return createRequire(base)(yauzlName) as YauzlLike
}

/** 解压 zip 到目标目录（含 zip-slip 与许可红线双重守卫） */
async function extractZip(zipPath: string, destDir: string): Promise<void> {
  const yauzl = loadYauzl()
  const zip = await new Promise<ZipFile>((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, z) => (err ? reject(err) : resolve(z)))
  })
  await new Promise<void>((resolve, reject) => {
    let settled = false
    const done = (err?: Error): void => {
      if (settled) return
      settled = true
      zip.close()
      if (err) reject(err)
      else resolve()
    }
    zip.on('error', done)
    zip.on('end', () => done())
    zip.on('entry', (entry) => {
      const name = entry.fileName
      if (isForbiddenModelName(name)) {
        done(new Error(`扩展包条目命中许可红线：${name}`))
        return
      }
      const abs = path.resolve(destDir, name)
      // zip-slip 守卫：绝不写出目标目录之外
      if (path.isAbsolute(name) || !abs.startsWith(path.resolve(destDir) + path.sep)) {
        done(new Error(`扩展包条目路径越界：${name}`))
        return
      }
      zip.openReadStream(entry, (err, stream) => {
        if (err) return done(err)
        fsp.mkdir(path.dirname(abs), { recursive: true })
          .then(() => pipeline(stream, fs.createWriteStream(abs)))
          .then(() => zip.readEntry())
          .catch(done)
      })
    })
    zip.readEntry()
  })
}

/**
 * 从本地 zip 安装扩展包（供离线手动选包；下载链路可先落临时 zip 再调本函数）。
 *
 * 失败一律删半成品、返回 `{ ok:false, error }`，**绝不抛异常污染主程序**。
 */
export async function installExtensionPack(
  zipPath: string,
  userDataDir: string,
  opts?: InstallExtensionOptions
): Promise<VisualExtensionInstallResult> {
  const revision = opts?.revision ?? VISUAL_EXTENSION_REVISION
  const root = path.join(userDataDir, VISUAL_EXT_DIR_NAME)
  const staging = path.join(root, `.staging-${process.pid}-${Date.now()}`)
  let created = false
  try {
    if (isForbiddenModelName(zipPath) || isForbiddenModelName(revision)) {
      return { ok: false, error: '许可红线：拒绝安装 MobileCLIP / apple-amlr 系扩展包' }
    }
    await fsp.mkdir(root, { recursive: true })
    await fsp.mkdir(staging, { recursive: true })
    created = true
    await extractZip(zipPath, staging)
    const verified = await verifyExtensionDir(staging, opts)
    if (!verified.ok) return { ok: false, error: verified.error }

    const target = resolveVisualExtensionDir(userDataDir, revision)
    await fsp.rm(target, { recursive: true, force: true })
    await fsp.rename(staging, target)
    created = false
    return { ok: true, revision }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    if (created) await fsp.rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

/** 按安装与索引状态推导 L0/L1/L2/L3（docs/76 §4.4:229） */
export function deriveVisualLevel(state: {
  installed: boolean
  verified: boolean
  indexedCount: number
  totalCount: number
}): VisualLevel {
  if (!state.installed || !state.verified) return state.installed ? 'L1' : 'L0'
  if (state.totalCount > 0 && state.indexedCount < state.totalCount) return 'L2'
  return 'L3'
}
