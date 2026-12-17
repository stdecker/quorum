// The chat list and the project window.
'use strict'
// ---------- sidebar ----------
async function refreshChats() {
  ;[state.chats, state.projects] = await Promise.all([window.hub.listChats(), window.hub.projects()])
  renderSidebar()
}
function chatItem(c) {
  const item = el('div', 'chat-item' + (state.chat?.id === c.id ? ' active' : ''))
  const m = modelById(c.modelId)
  item.innerHTML = `<span class="dot" style="background:${KIND_COLOR[m.kind]}"></span><span class="t">${esc(c.title)}</span>`
  const status = runningChats.has(c.id) ? (c.status === 'multiple-agents' ? c.status : 'working') : (c.status || 'idle')
  const marks = { 'completed-unread': ['●', 'Completed, unread'], 'needs-input': ['!', 'Requires your input'], 'multiple-agents': ['⋯', 'Multiple agents working'], failed: ['!', 'Failed or blocked'], paused: ['Ⅱ', 'Paused after interruption'], cancelled: ['×', 'Cancelled'] }
  if (status === 'working') { const indicator = el('span', 'spin'); indicator.title = 'Working'; item.appendChild(indicator) }
  else if (marks[status]) { const [mark, label] = marks[status]; const indicator = el('span', `chat-status ${status}`, mark); indicator.title = label; indicator.setAttribute('aria-label', label); item.appendChild(indicator) }
  const more = el('button', 'more', ICON.more); more.title = 'More'
  more.onclick = e => { e.stopPropagation(); openChatMenu(c, more) }
  item.appendChild(more)
  item.onclick = () => openChat(c.id)
  return item
}
function renderSidebar() {
  const list = $('#chatList'); list.innerHTML = ''
  const f = state.filter.toLowerCase()
  const match = c => !f || c.title.toLowerCase().includes(f)
  // Projects
  const head = el('div', 'group-label row-label', `<span>Projects</span>`)
  const addP = el('button', 'mini', ICON.plus); addP.title = 'New project'; addP.onclick = () => openProject(null)
  head.appendChild(addP); list.appendChild(head)
  if (!state.projects.length) list.appendChild(el('div', 'chat-empty small', 'Group chats by manuscript or study. Each project can have its own folder, model and instructions.'))
  for (const p of state.projects) {
    const chats = state.chats.filter(c => c.projectId === p.id && match(c))
    if (f && !chats.length && !p.name.toLowerCase().includes(f)) continue
    const open = !p.collapsed || !!f
    const row = el('div', 'project-row' + (open ? ' open' : ''), `<span class="caret">${ICON.caret}</span>${ICON.folder}<span class="t">${esc(p.name)}</span><span class="count">${chats.length || ''}</span>`)
    const add = el('button', 'more', ICON.plus); add.title = 'New chat in this project'; add.onclick = e => { e.stopPropagation(); newChat(p.id) }
    const more = el('button', 'more', ICON.more); more.title = 'Project settings'; more.onclick = e => { e.stopPropagation(); openProject(p) }
    row.append(add, more)
    row.onclick = async () => { p.collapsed = !p.collapsed; await window.hub.saveProject(p); renderSidebar() }
    list.appendChild(row)
    if (open) { const box = el('div', 'project-chats'); chats.forEach(c => box.appendChild(chatItem(c))); list.appendChild(box) }
  }
  // Loose chats by date
  const loose = state.chats.filter(c => (!c.projectId || !projectById(c.projectId)) && match(c))
  if (!loose.length && !state.chats.length) { list.appendChild(el('div', 'group-label', 'Chats')); list.appendChild(el('div', 'chat-empty', 'Your chats will appear here.')); return }
  if (f && !loose.length && !list.querySelector('.chat-item')) list.appendChild(el('div', 'chat-empty', 'No chats match.'))
  let group = null
  for (const c of loose) {
    const g = c.pinned ? 'Pinned' : when(c.updated)
    if (g !== group) { group = g; list.appendChild(el('div', 'group-label', g)) }
    list.appendChild(chatItem(c))
  }
}
function openChatMenu(c, anchor) {
  const menu = $('#chatMenu'); menu.innerHTML = ''
  const add = (label, fn, cls = '') => { const b = el('button', 'menu-item ' + cls, `<b>${label}</b>`); b.onclick = () => { closeMenus(); fn() }; menu.appendChild(b) }
  add('Rename', () => openChat(c.id).then(startRename))
  add(c.pinned ? 'Unpin' : 'Pin to top', async () => { await window.hub.updateChat(c.id, { pinned: !c.pinned }); refreshChats() })
  if (state.projects.length) {
    menu.appendChild(el('div', 'menu-group', 'Move to project'))
    for (const p of state.projects) if (p.id !== c.projectId) add(esc(p.name), () => moveChat(c.id, p.id))
    if (c.projectId) add('No project', () => moveChat(c.id, null))
  } else add('Move to a new project...', () => openProject(null, c.id))
  add('Delete', async () => {
    if (!confirm(`Delete "${c.title}"? This can't be undone.`)) return
    await window.hub.deleteChat(c.id)
    if (state.chat?.id === c.id) newChat()
    refreshChats()
  }, 'danger')
  placeMenu(menu, anchor, 'below')
}
async function moveChat(id, projectId) {
  const c = await window.hub.updateChat(id, { projectId })
  if (state.chat?.id === id) { state.chat = c; renderHeader() }
  toast(projectId ? `Moved to ${projectById(projectId)?.name}` : 'Removed from project')
  refreshChats()
}

// ---------- projects ----------
let editingProject = null, moveAfterSave = null
function fillPermSelect(sel, inheritLabel) {
  sel.innerHTML = (inheritLabel ? `<option value="">${esc(inheritLabel)}</option>` : '') + perms().map(([v, l, d]) => `<option value="${v}">${l}: ${esc(d)}</option>`).join('')
}
// Whether a model works in the chat's folder (matches the main process).
function usesFolder(m) {
  const fa = state.settings.fileAccess || {}
  return ['claude', 'auto'].includes(m.kind) || (m.kind === 'ollama' && m.tools && fa.local) || (['gemini', 'codex'].includes(m.kind) && fa.cloud)
}
const realModels = () => state.models.filter(m => m.kind !== 'auto')
function fillModelSelect(sel, inheritLabel, noAuto = false) {
  sel.innerHTML = (inheritLabel ? `<option value="">${esc(inheritLabel)}</option>` : '') + (noAuto ? realModels() : state.models).map(m => `<option value="${m.id}">${esc(m.label)}</option>`).join('')
}
async function openProject(p, moveChatId = null) {
  editingProject = p ? { ...p } : { name: '', cwd: null, permission: null, modelId: null, privacyPolicy: 'ask-before-cloud', pythonVenv: null, agents: [], skills: [], templates: [], instructions: '', resourceBudget: {} }
  moveAfterSave = moveChatId
  $('#projectTitle').textContent = p ? 'Project settings' : 'New project'
  $('#pjName').value = editingProject.name
  $('#pjCwd').value = editingProject.cwd || ''
  fillModelSelect($('#pjModel'), `Default (${modelById(state.settings.defaultModel).label})`); $('#pjModel').value = editingProject.modelId || ''
  fillPermSelect($('#pjPermission'), `Default (${permLabel(state.settings.permission)})`); $('#pjPermission').value = editingProject.permission || ''
  $('#pjPrivacy').value = editingProject.privacyPolicy || 'ask-before-cloud'
  $('#pjInstructions').value = editingProject.instructions || ''
  $('#pjPythonVenv').value = editingProject.pythonVenv || ''
  $('#pjSciStatus').textContent = ''
  const budget = editingProject.resourceBudget || {}
  $('#pjBudgetCalls').value = budget.maxCalls ?? ''; $('#pjBudgetTokens').value = budget.maxTokens ?? ''
  $('#pjBudgetCloudCalls').value = budget.maxCloudCalls ?? ''; $('#pjBudgetCost').value = budget.maxCostUsd ?? ''
  const u = editingProject.budgetUsage
  $('#pjBudgetUsage').textContent = u ? `Used: ${u.calls || 0} calls (${u.cloudCalls || 0} cloud) · ${(u.providerReportedTokens || 0).toLocaleString()} reported / ${(u.estimatedTokens || 0).toLocaleString()} est. tokens · ${money(u.estimatedCostUsd || 0)} est.` : 'No recorded project usage yet.'
  $('#pjResetBudget').classList.toggle('hidden', !p || !u)
  const [agents, templates] = await Promise.all([window.hub.listAgents(), window.hub.listTemplates()])
  const fillChecks = (sel, items, selected) => {
    const box = $(sel); box.innerHTML = ''
    if (!items.length) { box.appendChild(el('span', 'muted small-print', 'None available')); return }
    const set = new Set(selected || [])
    for (const item of items) {
      const lbl = el('label', 'check-row', `<input type="checkbox" value="${esc(item.id)}" ${set.has(item.id) ? 'checked' : ''}><span>${esc(item.label)}</span>`)
      box.appendChild(lbl)
    }
  }
  fillChecks('#pjAgents', agents.map(a => ({ id: a.id, label: agentName(a.id) })), editingProject.agents)
  fillChecks('#pjSkills', state.skills.filter(s => s.enabled !== false).map(s => ({ id: s.id || s.name, label: s.name })), editingProject.skills)
  fillChecks('#pjTemplates', templates.map(t => ({ id: t.id, label: `${t.name} (${t.format})` })), editingProject.templates)
  $('#pjDelete').classList.toggle('hidden', !p)
  $('#projectBack').classList.add('on')
  setTimeout(() => $('#pjName').focus(), 50)
}
async function saveProject() {
  const name = $('#pjName').value.trim()
  if (!name) { toast('Give the project a name'); return }
  const checked = sel => [...document.querySelectorAll(`${sel} input:checked`)].map(i => i.value)
  try {
    const saved = await window.hub.saveProject({
      ...editingProject,
      name,
      cwd: $('#pjCwd').value || null,
      modelId: $('#pjModel').value || null,
      permission: $('#pjPermission').value || null,
      privacyPolicy: $('#pjPrivacy').value || 'ask-before-cloud',
      pythonVenv: $('#pjPythonVenv').value.trim() || null,
      agents: checked('#pjAgents'),
      skills: checked('#pjSkills'),
      templates: checked('#pjTemplates'),
      instructions: $('#pjInstructions').value,
      resourceBudget: readBudgetFields('pjBudget'),
    })
    $('#projectBack').classList.remove('on')
    if (moveAfterSave) await window.hub.updateChat(moveAfterSave, { projectId: saved.id })
    await refreshChats()
    if (state.chat) state.chat = await window.hub.getChat(state.chat.id)
    renderHeader()
  } catch (e) { toast(errText(e), 6000) }
}
