/** dsh 插件应急工具箱 - 前端逻辑 */
let currentProfile = ''

const $ = (id) => document.getElementById(id)

function toast(msg) {
  const t = $('toast')
  t.textContent = msg
  t.style.display = 'block'
  clearTimeout(t._timer)
  t._timer = setTimeout(() => { t.style.display = 'none' }, 3500)
}

/** 把"加载失败"提示写到三个分区。 */
function failAll(msg) {
  $('activeList').innerHTML = msg
  $('disabledList').innerHTML = msg
  $('inactiveList').innerHTML = msg
}

/** 加载 profile 下拉框。 */
async function loadProfiles() {
  try {
    const data = await (await fetch('/api/plugins')).json()
    const sel = $('profileSelect')
    sel.innerHTML = ''
    if (!data.ok || data.profiles.length === 0) {
      sel.innerHTML = '<option value="">未找到配置文件</option>'
      failAll('<div class="empty">没有找到任何 DSH profile 的 cordis.patch.yml（~/.dsh/profiles/ 下）</div>')
      return
    }
    data.profiles.forEach((p) => {
      const opt = document.createElement('option')
      opt.value = p.profile
      opt.textContent = `${p.profile}（${p.active.length + p.disabled.length} 个插件）`
      sel.appendChild(opt)
    })
    currentProfile = data.profiles[0].profile
    sel.value = currentProfile
    renderProfile(data.profiles[0])
    loadBackups()
  } catch (e) {
    failAll(`<div class="empty">加载失败：${e.message}。请确认工具箱服务已启动。</div>`)
  }
}

/** 加载指定 profile 的插件。 */
async function loadPlugins() {
  const sel = $('profileSelect')
  currentProfile = sel.value
  if (!currentProfile) return
  failAll('<div class="loading">正在读取插件…</div>')
  try {
    const data = await (await fetch('/api/plugins')).json()
    const profile = data.profiles.find((p) => p.profile === currentProfile)
    if (profile) renderProfile(profile)
    loadBackups()
  } catch (e) {
    failAll(`<div class="empty">加载失败：${e.message}</div>`)
  }
}

/** 渲染一个 profile 的三个分区。 */
function renderProfile(p) {
  renderActive(p.active)
  renderDisabled(p.disabled)
  renderInactive(p.inactive)
}

function badgeHtml(status) {
  if (status === 'ok') return '<span class="badge ok">正常</span>'
  if (status === 'error') return '<span class="badge error">有问题</span>'
  return '<span class="badge warn">提醒</span>'
}

function issuesHtml(issues) {
  if (!issues || !issues.length) return ''
  return '<div class="issues">' + issues.map((i) =>
    `<span class="issue ${i.level}">${i.level === 'error' ? '❌ ' : '⚠️ '}${escapeHtml(i.text)}</span>`).join('') + '</div>'
}

/** ① 检测到的插件：可勾选、可禁用。 */
function renderActive(list) {
  const el = $('activeList')
  if (!list.length) {
    el.innerHTML = '<div class="empty">该配置文件没有生效中的插件（可能已被清空或全部禁用）。</div>'
    return
  }
  el.innerHTML = ''
  list.forEach((e) => {
    const div = document.createElement('div')
    div.className = 'plugin'
    div.innerHTML = `
      <input type="checkbox" data-id="${escapeHtml(e.id)}">
      <div class="info">
        <div><span class="id">${escapeHtml(e.id)}</span>${badgeHtml(e.status)}</div>
        <div class="name">${escapeHtml(e.name ?? '（无 name）')}</div>
        ${issuesHtml(e.issues)}
      </div>
    `
    el.appendChild(div)
  })
}

/** ② 已禁用插件：每个插件一个"恢复"按钮。 */
function renderDisabled(list) {
  const el = $('disabledList')
  if (!list.length) {
    el.innerHTML = '<div class="empty">暂无被本工具禁用的插件。</div>'
    return
  }
  el.innerHTML = ''
  list.forEach((e) => {
    const div = document.createElement('div')
    div.className = 'plugin disabled'
    div.innerHTML = `
      <div class="info">
        <div><span class="id">${escapeHtml(e.id)}</span><span class="badge disabled-badge">已禁用</span></div>
        <div class="name">${escapeHtml(e.name ?? '（无 name）')}</div>
      </div>
    `
    const btn = document.createElement('button')
    btn.className = 'btn-secondary'
    btn.textContent = '恢复'
    btn.onclick = () => enablePlugin(currentProfile, e.id)
    div.appendChild(btn)
    el.appendChild(div)
  })
}

/** ③ 未生效插件：只读展示，不提供任何操作（防止误启用引发崩溃）。 */
function renderInactive(list) {
  const el = $('inactiveList')
  if (!list.length) {
    el.innerHTML = '<div class="empty">暂无未生效插件（如 DSH disable 指令）。</div>'
    return
  }
  el.innerHTML = ''
  list.forEach((e) => {
    const div = document.createElement('div')
    div.className = 'plugin'
    div.innerHTML = `
      <div class="info">
        <div><span class="id">${escapeHtml(e.name ?? '（无 id）')}</span><span class="badge disabled-badge">未生效</span></div>
        <div class="name">${escapeHtml(e.note ?? '')}</div>
      </div>
    `
    el.appendChild(div)
  })
  const note = document.createElement('div')
  note.className = 'sub'
  note.style.marginTop = '8px'
  note.textContent = '未生效插件不参与加载、不会导致崩溃，仅作查看。这里不提供任何操作，防止误启用引发问题。'
  el.appendChild(note)
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]))
}

function selectedIds() {
  return [...document.querySelectorAll('#activeList input[type=checkbox]:checked')]
    .map((el) => el.getAttribute('data-id'))
}

/** 禁用勾选的插件。 */
async function disableSelected() {
  const ids = selectedIds()
  if (ids.length === 0) {
    toast('请先在「检测到的插件」里勾选要禁用的插件')
    return
  }
  await doDisable({ profile: currentProfile, ids })
}

/** 一键禁用全部插件。 */
async function disableAll() {
  if (!confirm('确定禁用当前配置文件下的全部插件吗？\n\n禁用后 DSH 将以"无插件"状态启动（可用来排查崩溃原因）。\n\n原配置会自动备份，可随时恢复。')) return
  await doDisable({ profile: currentProfile, all: true })
}

async function doDisable(payload) {
  try {
    const r = await fetch('/api/disable', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    const data = await r.json()
    if (data.ok) {
      toast(`✅ 已禁用 ${data.disabled} 个插件。备份已存：${data.backup.split('\\').pop()}\n现在可以重启 DSH 了。`)
      loadPlugins()
    } else {
      toast('❌ ' + (data.error ?? '操作失败'))
    }
  } catch (e) {
    toast('❌ ' + e.message)
  }
}

/** 恢复一个被本工具禁用的插件。 */
async function enablePlugin(profile, id) {
  if (!confirm(`确定恢复插件「${id}」吗？\n\n将去掉注释，重新参与 DSH 加载。`)) return
  try {
    const r = await fetch('/api/enable', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profile, ids: [id] }),
    })
    const data = await r.json()
    if (data.ok) {
      toast(`✅ 已恢复插件「${id}」。可以重启 DSH 验证。`)
      loadPlugins()
    } else {
      toast('❌ ' + (data.error ?? '恢复失败'))
    }
  } catch (e) {
    toast('❌ ' + e.message)
  }
}

/** 加载备份列表。 */
async function loadBackups() {
  const sel = $('backupSelect')
  try {
    const data = await (await fetch(`/api/backups?profile=${encodeURIComponent(currentProfile)}`)).json()
    sel.innerHTML = ''
    if (!data.ok || data.backups.length === 0) {
      sel.innerHTML = '<option value="">暂无备份</option>'
      return
    }
    data.backups.forEach((b) => {
      const opt = document.createElement('option')
      opt.value = b
      opt.textContent = b.replace('cordis.patch.yml.bak-', '备份于 ')
      sel.appendChild(opt)
    })
  } catch { /* ignore */ }
}

/** 从备份恢复。 */
async function restoreBackup() {
  const backup = $('backupSelect').value
  if (!backup) {
    toast('没有可恢复的备份')
    return
  }
  if (!confirm(`确定从备份恢复吗？\n\n${backup}\n\n当前配置会被覆盖。`)) return
  try {
    const r = await fetch('/api/restore', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profile: currentProfile, backup }),
    })
    const data = await r.json()
    if (data.ok) {
      toast('✅ 已从备份恢复。可以重启 DSH 了。')
      loadPlugins()
      loadBackups()
    } else {
      toast('❌ ' + (data.error ?? '恢复失败'))
    }
  } catch (e) {
    toast('❌ ' + e.message)
  }
}

loadProfiles()
