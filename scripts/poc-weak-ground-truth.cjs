/**
 * F01 POC 辅助：用现有素材库分类 / 一二级目录 / 文件名关键词自动构造
 * 「100 查询 × 20 组」弱标注正例集（含框选局部组）。
 *
 * ## 诚实声明（硬约束）
 * 本脚本产出的正例集是**弱标注（weak labels）**：仅依据目录与文件名关键词推断同组，
 * 不等于人工逐一核对的视觉正例；据此得到的 Top-20 召回 / Top-5 命中 / 框选 Top-10
 * 只作**性能与召回量级参考**，**绝不**可用于宣称 T01 第 ③ / ④ 条硬闸门通过。
 * 人工正例集门槛（Top-20 ≥70%、Top-5 ≥80%、框选 Top-10 ≥60%）须人工复核。
 *
 * 用法：node scripts/poc-weak-ground-truth.cjs <输出JSON路径> [--covers <分号分隔目录>]
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp'])
const LIBRARY = 'E:/ModVault/Library'
const DISCLAIMER = '弱标注，仅用于性能与召回量级参考，不等于人工正例集，Top-20/Top-5/Top-10 准确率门槛须人工复核'

function discoverCoverSamples(dirs) {
  const found = new Set()
  const walk = (dir, depth) => {
    if (depth > 5) return
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const abs = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (!e.name.startsWith('.') && e.name !== 'node_modules') walk(abs, depth + 1)
        continue
      }
      if (!e.isFile() || e.name.endsWith('.tmp')) continue
      if (IMAGE_EXTS.has(path.extname(e.name).toLowerCase())) found.add(abs)
    }
  }
  for (const d of dirs) walk(d, 0)
  return [...found].sort()
}

/** 关键词兜底分桶（仅当目录层级命中不了时，用于同类文件名聚类） */
const KEYWORD_RULES = [
  ['混凝土', /混凝土|水泥|现浇/],
  ['艺术漆', /艺术漆|艺术涂料|墙面|真石漆/],
  ['椅子', /餐椅|椅子|凳子|单椅/],
  ['沙发', /沙发|卡座/],
  ['吊灯', /吊灯/],
  ['壁灯', /壁灯/],
  ['落地灯', /落地灯|落日灯/],
  ['窗帘', /窗帘|纱帘|纱幔/],
  ['绿植', /绿植|盆栽|花艺|苔藓|花瓶/],
  ['水磨石', /水磨石|石子/],
  ['瓷砖', /地砖|瓷砖|哑光砖|仿古砖/],
  ['铝金属', /铝|金属|穿孔板/],
  ['木纹', /木纹|防腐木|原木|木地板/]
]

function groupKeyFor(absPath) {
  const norm = absPath.replace(/\\/g, '/')
  if (!norm.startsWith(LIBRARY + '/')) return null
  const parts = norm.slice(LIBRARY.length + 1).split('/')
  // 大类 / 一级 / 二级 三级目录（例如 模型/灯具/壁灯、材质/涂料/艺术漆）
  if (parts.length >= 4) {
    const cat = `${parts[0]}/${parts[1]}/${parts[2]}`
    return { key: cat, rule: '大类/一级/二级目录' }
  }
  const filename = parts[parts.length - 1] || ''
  for (const [label, re] of KEYWORD_RULES) {
    if (re.test(filename)) return { key: `关键词:${label}`, rule: '文件名关键词' }
  }
  return null
}

function main() {
  const outPath = process.argv[2]
  if (!outPath) {
    console.error('用法：node scripts/poc-weak-ground-truth.cjs <输出JSON路径>')
    process.exit(1)
  }
  const coversArgIdx = process.argv.indexOf('--covers')
  const coverDirs = coversArgIdx >= 0 && process.argv[coversArgIdx + 1]
    ? process.argv[coversArgIdx + 1].split(';').map((s) => s.trim()).filter(Boolean)
    : [
        path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'idbox', 'thumbs'),
        path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'idbox', 'pinned-thumbs'),
        LIBRARY
      ]
  const covers = discoverCoverSamples(coverDirs)
  const coverSet = new Set(covers)

  const buckets = new Map()
  for (const p of covers) {
    const hit = groupKeyFor(p)
    if (!hit) continue
    if (!buckets.has(hit.key)) buckets.set(hit.key, { key: hit.key, rule: hit.rule, members: [] })
    buckets.get(hit.key).members.push(p)
  }

  const chosen = [...buckets.values()]
    .filter((b) => b.members.length >= 4)
    .sort((a, b) => b.members.length - a.members.length || a.key.localeCompare(b.key))
    .slice(0, 20)
  if (chosen.length < 20) {
    console.error(`仅找到 ${chosen.length} 个 ≥4 张的弱标注组，不足 20 组`)
    process.exit(1)
  }

  const groups = []
  const queries = []
  const boxes = [
    { x: 0.15, y: 0.15, w: 0.70, h: 0.70 },
    { x: 0.20, y: 0.10, w: 0.60, h: 0.75 },
    { x: 0.10, y: 0.22, w: 0.72, h: 0.60 },
    { x: 0.25, y: 0.20, w: 0.55, h: 0.60 },
    { x: 0.12, y: 0.12, w: 0.65, h: 0.65 }
  ]
  for (let gi = 0; gi < chosen.length; gi++) {
    const b = chosen[gi]
    const gid = `weak-g${String(gi + 1).padStart(2, '0')}`
    const members = b.members.sort()
    // 每组正例上限 10 张（与「同组不同视图/同风格」人工正例集量级接近，避免大类组 60+ 正例使 Top-20 召回上限被机械压低）
    const positives = members.slice(0, 10)
    groups.push({ id: gid, positives, rule: b.rule, category: b.key, weakLabel: true, groupSize: members.length })
    // 每组取 5 个查询；每个查询的正例 = 组正例集（排除自身）
    const pool = members.slice(0, Math.min(15, members.length))
    for (let qi = 0; qi < 5; qi++) {
      const idx = Math.floor((qi + 0.5) * pool.length / 5) % pool.length
      const qPath = pool[idx]
      const qPositives = positives.filter((p) => p !== qPath && coverSet.has(p))
      const q = { queryPath: qPath, groupId: gid, positivesOverride: qPositives }
      // 每组第 1 个查询为框选局部查询（共 20 条），用于框选局部参考指标
      if (qi === 0) q.box = boxes[gi % boxes.length]
      queries.push(q)
    }
  }

  const data = {
    apiVersion: 1,
    weakLabel: true,
    disclaimer: DISCLAIMER,
    generatedBy: 'scripts/poc-weak-ground-truth.cjs',
    groupRule: '现有素材库 大类/一级/二级目录 + 文件名关键词（自动构造，未人工复核）',
    coverCount: covers.length,
    groupCount: groups.length,
    queryCount: queries.length,
    boxQueryCount: queries.filter((q) => q.box).length,
    groups,
    queries
  }
  fs.writeFileSync(outPath, JSON.stringify(data, null, 2), 'utf8')
  console.log(`弱标注集已生成：${outPath}`)
  console.log(`  真实封面 ${covers.length} 张 / 弱标注组 ${groups.length} / 查询 ${queries.length} / 框选局部查询 ${data.boxQueryCount}`)
  console.log(`  ${DISCLAIMER}`)
  for (const g of groups) console.log(`  ${g.id} [${g.rule}] ${g.category} = ${g.positives.length} 张`)
}

main()
