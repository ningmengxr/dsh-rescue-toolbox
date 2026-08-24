/**
 * dsh 插件应急工具箱 - 零依赖 Node 服务
 *
 * 用途：DSH 因插件 fail-loud 启动崩溃时，在 DSH 不启动的情况下：
 *   1. 读取本机全部 DSH 插件（cordis.patch.yml）
 *   2. 诊断问题来源（路径格式 / file:/// 缺失 / 包不存在 / 双产物缺失）
 *   3. 让用户分选项禁用 / 一键全禁，或从备份恢复
 *
 * 与 DSH 完全隔离：只读写 ~/.dsh/profiles/<profile>/cordis.patch.yml，不依赖 DSH。
 * 零依赖：只用 node 内置模块（http / fs / path / os）。
 */
import { createServer } from 'node:http'
import { readFileSync, writeFileSync, copyFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'

const PORT = Number(process.env.PORT) || 8765
const DSH_HOME = join(homedir(), '.dsh')
const PROFILES_DIR = join(DSH_HOME, 'profiles')

/** 读取一个 profile 的 patch 文件路径列表（web / desktop 等）。 */
function listProfiles() {
  if (!existsSync(PROFILES_DIR)) return []
  return readdirSync(PROFILES_DIR)
    .filter((name) => {
      const dir = join(PROFILES_DIR, name)
      return statSync(dir).isDirectory()
    })
    .filter((name) => existsSync(join(PROFILES_DIR, name, 'cordis.patch.yml')))
}

/**
 * 解析 cordis.patch.yml：提取插件条目，并分类：
 *   - active   正常 insert 条目（参与加载）
 *   - disabled 被本工具注释禁用的条目（# [已禁用]）
 *   - inactive 其他未生效条目（DSH `- disable:` 指令 / 其他注释），不崩溃、仅查看
 */
function parsePatch(content) {
  const entries = []
  const lines = content.split(/\r?\n/)
  let inInsert = false
  let current = null
  let lineNo = 0
  for (const raw of lines) {
    lineNo++
    const line = raw.replace(/\s+$/, '')
    const trimmed = line.trim()
    if (trimmed === '') continue

    // `- disable: xxx` —— DSH 配置层禁用指令（未生效、不崩溃、仅查看）
    const disableMatch = trimmed.match(/^-\s*disable:\s*(.+)$/)
    if (disableMatch) {
      if (current) { entries.push(current); current = null }
      inInsert = false
      entries.push({
        id: null,
        name: disableMatch[1].trim().replace(/^['"]|['"]$/g, ''),
        kind: 'inactive',
        note: '被 DSH disable 指令禁用（配置层未生效，不会崩溃）',
        lineNo,
      })
      continue
    }

    if (trimmed.startsWith('- insert:')) {
      if (current) { entries.push(current); current = null }
      inInsert = true
      continue
    }
    if (!inInsert) continue

    // 条目 id 行（可能被本工具注释：# [已禁用] - id:）
    const idMatch = trimmed.match(/^(?:#\s*\[已禁用\]\s*)?-\s*id:\s*(.+)$/)
    const nameMatch = trimmed.match(/^(?:#\s*)?name:\s*(.+)$/)
    if (idMatch) {
      if (current) { entries.push(current); current = null }
      const disabledByTool = /#\s*\[已禁用\]/.test(trimmed)
      current = {
        id: idMatch[1].trim().replace(/^['"]|['"]$/g, ''),
        name: null,
        kind: disabledByTool ? 'disabled' : 'active',
        disabledByTool,
        lineNo,
      }
    } else if (nameMatch && current) {
      current.name = nameMatch[1].trim().replace(/^['"]|['"]$/g, '')
    }
  }
  if (current) { entries.push(current); current = null }
  return entries
}

/**
 * 诊断单个插件：只判断"这个插件能否让 DSH 正常加载"。
 * 有问题 → 标记 error + 简短报错信息；不需要过细分析。
 */
function diagnose(entry) {
  const issues = []
  const name = entry.name ?? ''
  const nodeModules = join(PROFILES_DIR, 'node_modules')

  if (name === '') {
    issues.push({ level: 'error', text: '缺少 name 字段，无法加载' })
    return { ...entry, status: 'error', issues }
  }

  // 盘符路径（非 file:///）→ 已知崩溃根源（ERR_UNSUPPORTED_ESM_URL_SCHEME）
  if (/^[a-zA-Z]:[\\/]/.test(name)) {
    issues.push({ level: 'error', text: '路径格式错误：name 是盘符路径（E:/...），应改为 file:///E:/... 形式，否则 DSH 会报 ERR_UNSUPPORTED_ESM_URL_SCHEME 无法启动' })
    return { ...entry, status: 'error', issues }
  }

  // file:// 路径 → 检查文件/宿主入口是否存在
  if (name.startsWith('file://')) {
    const filePath = name.replace(/^file:\/\/\/?/, '').replace(/\//g, '\\')
    if (!existsSync(filePath)) {
      issues.push({ level: 'error', text: `文件不存在：${filePath}` })
      return { ...entry, status: 'error', issues }
    }
    // name 指向入口文件（.js）→ 文件在即可；指向包目录 → 检查宿主入口 lib/index.js
    if (!/\.(js|mjs|cjs)$/i.test(filePath)) {
      const pkgJson = join(filePath, 'package.json')
      let main = 'lib/index.js'
      if (existsSync(pkgJson)) {
        try {
          const pkg = JSON.parse(readFileSync(pkgJson, 'utf8'))
          if (typeof pkg.main === 'string') main = pkg.main
        } catch { /* ignore */ }
      }
      if (!existsSync(join(filePath, main))) {
        issues.push({ level: 'error', text: `宿主入口缺失：${main}（DSH 加载时 Cannot find module）` })
      }
    }
    return { ...entry, status: issues.length ? 'error' : 'ok', issues }
  }

  // 包名 → 检查 node_modules 是否存在该包
  const pkgPath = join(nodeModules, ...name.split('/'))
  if (!existsSync(pkgPath)) {
    issues.push({ level: 'error', text: `包不存在：${name}（profiles/node_modules 下找不到）` })
    return { ...entry, status: 'error', issues }
  }
  const pkgJson = join(pkgPath, 'package.json')
  let main = 'lib/index.js'
  if (existsSync(pkgJson)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgJson, 'utf8'))
      if (typeof pkg.main === 'string') main = pkg.main
    } catch { /* ignore */ }
  }
  if (!existsSync(join(pkgPath, main))) {
    issues.push({ level: 'error', text: `宿主入口缺失：${name}/${main}（DSH 加载时 Cannot find module）` })
  }
  return { ...entry, status: issues.length ? 'error' : 'ok', issues }
}

/** 备份 patch 文件（带时间戳）。 */
function backupPatch(patchPath) {
  const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  const backupPath = `${patchPath}.bak-${ts}`
  copyFileSync(patchPath, backupPath)
  return backupPath
}

/** 禁用指定条目：把对应行注释掉（保留原始内容在注释里，便于恢复）。 */
function disableEntries(content, ids) {
  const lines = content.split(/\r?\n/)
  let inInsert = false
  let currentId = null
  const idSet = new Set(ids)
  let disabled = 0
  const out = lines.map((raw, idx) => {
    const trimmed = raw.trim()
    if (trimmed.startsWith('- insert:')) {
      inInsert = true
      currentId = null
      return raw
    }
    if (!inInsert) return raw
    const idMatch = trimmed.match(/^-\s*id:\s*(.+)$/)
    if (idMatch) {
      const id = idMatch[1].trim().replace(/^['"]|['"]$/g, '')
      currentId = id
      if (idSet.has(id)) {
        disabled++
        // 保留缩进，在 `-` 前插入注释标记
        return raw.replace(/^(\s*)-\s*/, '$1# [已禁用] - ')
      }
      return raw
    }
    // 当前条目被禁用时，连带注释其子行（name: 等）
    if (currentId !== null && idSet.has(currentId) && (trimmed.startsWith('name:') || trimmed.startsWith('- '))) {
      return raw.startsWith('#') ? raw : `# ${raw}`
    }
    return raw
  })
  return { content: out.join('\n'), disabled }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
}

const server = createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`)
  const path = url.pathname

  const sendJson = (data, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(data))
  }

  // 静态：界面
  if (path === '/' || path === '/index.html') {
    const html = readFileSync(new URL('./web/index.html', import.meta.url), 'utf8')
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(html)
    return
  }
  if (path === '/app.js') {
    const js = readFileSync(new URL('./web/app.js', import.meta.url), 'utf8')
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
    res.end(js)
    return
  }

  // API：插件列表 + 诊断（分三组：active / disabled / inactive）
  if (path === '/api/plugins' && req.method === 'GET') {
    const profiles = listProfiles()
    const result = profiles.map((profile) => {
      const patchPath = join(PROFILES_DIR, profile, 'cordis.patch.yml')
      const content = readFileSync(patchPath, 'utf8')
      const entries = parsePatch(content)
      const active = entries.filter((e) => e.kind === 'active').map((e) => diagnose(e, profile))
      const disabled = entries.filter((e) => e.kind === 'disabled')
      const inactive = entries.filter((e) => e.kind === 'inactive')
      return { profile, patchPath, active, disabled, inactive }
    })
    sendJson({ ok: true, profiles: result })
    return
  }

  // API：禁用指定插件（body: { profile, ids: [] }）
  if (path === '/api/disable' && req.method === 'POST') {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      try {
        const { profile, ids, all } = JSON.parse(body)
        const patchPath = join(PROFILES_DIR, profile, 'cordis.patch.yml')
        const content = readFileSync(patchPath, 'utf8')
        const backup = backupPatch(patchPath)
        const targetIds = all === true ? parsePatch(content).map((e) => e.id) : ids
        const result = disableEntries(content, targetIds)
        writeFileSync(patchPath, result.content, 'utf8')
        sendJson({ ok: true, backup, disabled: result.disabled })
      } catch (e) {
        sendJson({ ok: false, error: String(e) }, 400)
      }
    })
    return
  }

  // API：恢复被本工具禁用的插件（body: { profile, ids: [] }）
  if (path === '/api/enable' && req.method === 'POST') {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      try {
        const { profile, ids } = JSON.parse(body)
        const patchPath = join(PROFILES_DIR, profile, 'cordis.patch.yml')
        const content = readFileSync(patchPath, 'utf8')
        const backup = backupPatch(patchPath)
        const idSet = new Set(ids)
        let enabled = 0
        // 逐行去掉 `# [已禁用] - id:` 与对应的 name 注释
        const lines = content.split(/\r?\n/)
        let removing = false
        const out = lines.map((raw) => {
          const trimmed = raw.trim()
          const m = trimmed.match(/^#\s*\[已禁用\]\s*-\s*id:\s*(.+)$/)
          if (m) {
            removing = false
            const id = m[1].trim().replace(/^['"]|['"]$/g, '')
            if (idSet.has(id)) {
              removing = true
              enabled++
              // 去掉注释标记，还原为 `- id: xxx`（保留原始缩进）
              const indent = raw.match(/^(\s*)/)[1]
              return `${indent}- id: ${m[1].trim()}`
            }
            return raw
          }
          if (removing && /^\s*#\s*name:/.test(raw)) {
            removing = false
            // 还原被注释的 name 行：去掉 `# ` 前缀，保留原始缩进（否则 YAML 层级会错）
            return raw.replace(/^# /, '')
          }
          return raw
        })
        writeFileSync(patchPath, out.join('\n'), 'utf8')
        sendJson({ ok: true, backup, enabled })
      } catch (e) {
        sendJson({ ok: false, error: String(e) }, 400)
      }
    })
    return
  }

  // API：列出备份
  if (path === '/api/backups' && req.method === 'GET') {
    const profile = url.searchParams.get('profile') ?? 'web'
    const patchPath = join(PROFILES_DIR, profile, 'cordis.patch.yml')
    const dir = dirname(patchPath)
    const backups = existsSync(dir)
      ? readdirSync(dir).filter((f) => f.startsWith('cordis.patch.yml.bak-')).sort().reverse()
      : []
    sendJson({ ok: true, backups })
    return
  }

  // API：恢复备份（body: { profile, backup }）
  if (path === '/api/restore' && req.method === 'POST') {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      try {
        const { profile, backup } = JSON.parse(body)
        const patchPath = join(PROFILES_DIR, profile, 'cordis.patch.yml')
        const backupPath = join(dirname(patchPath), backup)
        if (!existsSync(backupPath)) return sendJson({ ok: false, error: '备份不存在' }, 400)
        copyFileSync(backupPath, patchPath)
        sendJson({ ok: true })
      } catch (e) {
        sendJson({ ok: false, error: String(e) }, 400)
      }
    })
    return
  }

  res.writeHead(404)
  res.end('not found')
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`DSH 插件应急工具箱已启动：http://127.0.0.1:${PORT}`)
})
