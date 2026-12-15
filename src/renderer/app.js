'use strict'
/* global marked, DOMPurify */
window.__errors = []
window.addEventListener('error', e => window.__errors.push(String(e.message)))
window.addEventListener('unhandledrejection', e => window.__errors.push(String(e.reason?.message || e.reason)))
const $ = sel => document.querySelector(sel)
const el = (tag, cls, html) => { const n = document.createElement(tag); if (cls) n.className = cls; if (html !== undefined) n.innerHTML = html; return n }
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const errText = e => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const fileUrl = p => 'file:///' + p.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:')
const baseName = p => p.split(/[\\/]/).pop()
const IMG = /\.(png|jpe?g|gif|webp|bmp|svg)$/i
const ICON = {
  copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2.5"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/><path d="m9 12 2 2 4-4"/></svg>',
  retry: '<svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/></svg>',
  swap: '<svg viewBox="0 0 24 24"><path d="M7 7h13l-4-4M17 17H4l4 4"/></svg>',
  file: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
  image: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/></svg>',
  more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/></svg>',
  send: '<svg viewBox="0 0 24 24"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  stop: '<svg viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/></svg>',
  tick: '<svg viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  caret: '<svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  save: '<svg viewBox="0 0 24 24"><path d="M12 3v12M7 10l5 5 5-5"/><path d="M5 21h14"/></svg>',
  open: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  compare: '<svg viewBox="0 0 24 24"><circle cx="9" cy="10" r="5"/><circle cx="15" cy="10" r="5"/><circle cx="12" cy="15" r="5"/></svg>',
  skill: '<svg viewBox="0 0 24 24"><path d="m12 3 2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z"/></svg>',
  prompt: '<svg viewBox="0 0 24 24"><path d="M4 5h16v11H8l-4 4z"/></svg>',
}
const KIND_COLOR = { auto: 'linear-gradient(135deg, var(--c-local), var(--c-claude))', claude: 'var(--c-claude)', ollama: 'var(--c-local)', gemini: 'var(--c-gemini)', codex: 'var(--c-chatgpt)', missing: 'var(--faint)' }
const KIND_NOTE = { auto: 'Auto: starts on this PC and moves up only when needed. You approve before anything leaves this PC (Settings > Auto model).',
  claude: 'Uses your Claude plan. Your skills, plugins, CLAUDE.md and allowed connectors are on.',
  ollama: 'Free. Runs on this computer and nothing leaves it.',
  gemini: 'Sent to Google through your Gemini account. No Claude credits.',
  codex: 'Sent to OpenAI through your ChatGPT account. No Claude credits.',
}
// Permission levels come from Settings > Permissions as [id, label, description].
const perms = () => (state.settings.permissionLevels || []).map(l => [l.id, l.label, l.description || ''])
const ACCENTS = { teal: '#4fb3a6', blue: '#7da6f0', violet: '#b48ef0', copper: '#d59a6a', rose: '#e08a9b', green: '#8cc56a' }

const state = { models: [], allModels: [], settings: {}, projects: [], chats: [], chat: null, modelId: null, files: [], filter: '',
  status: {}, skills: [], quorumOn: false, quorumSel: [], skill: null, newProjectId: null, slash: null, slidesOn: false, deck: { templates: [], arcs: [] } }
const runningChats = new Set()
const modelById = id => state.allModels.find(m => m.id === id) || { id, label: id || 'Model', kind: 'missing', hint: 'Not available' }
const projectById = id => state.projects.find(p => p.id === id) || null
const permLabel = v => perms().find(p => p[0] === v)?.[1] || perms()[0]?.[1] || 'Safe'
const judgeId = () => state.settings.judgeModel || 'claude-sonnet'
const judgeLabel = () => modelById(judgeId()).label

// ---------- markdown, images, files ----------
marked.setOptions({ gfm: true, breaks: false })
// Models often write symbols as LaTeX ($\rightarrow$, $\pm$, $p < 0.05$). Turn the common ones into plain characters;
// code blocks and inline code are left alone, and $ amounts without LaTeX stay as they are.
const TEX = { rightarrow: '→', Rightarrow: '⇒', leftarrow: '←', Leftarrow: '⇐', leftrightarrow: '↔', to: '→', uparrow: '↑', downarrow: '↓', mapsto: '↦',
  longrightarrow: '⟶', implies: '⇒', iff: '⇔', pm: '±', mp: '∓', times: '×', div: '÷', cdot: '·', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠',
  approx: '≈', sim: '∼', equiv: '≡', propto: '∝', infty: '∞', degree: '°', circ: '°', sqrt: '√', sum: '∑', prod: '∏', int: '∫', partial: '∂', nabla: '∇',
  in: '∈', notin: '∉', subset: '⊂', cup: '∪', cap: '∩', forall: '∀', exists: '∃', neg: '¬', land: '∧', lor: '∨', ldots: '…', dots: '…', cdots: '⋯',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν',
  xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ',
  Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω', checkmark: '✓', star: '★', bullet: '•', prime: '′', '%': '%', '&': '&', '$': '$', ',': ' ', ';': ' ', quad: '  ', ' ': ' ' }
const SUP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '−': '⁻', n: 'ⁿ', i: 'ⁱ', '(': '⁽', ')': '⁾', '=': '⁼' }
const SUB = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', '+': '₊', '-': '₋', '(': '₍', ')': '₎', '=': '₌' }
function texToText(t) {
  let s = t
  for (let i = 0; i < 3; i++) s = s.replace(/\\(?:text|mathrm|mathbf|textbf|mathit|textit|operatorname|mathsf|mbox)\{([^{}]*)\}/g, '$1')
  s = s.replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, (_, a, b) => `${/^\w+$/.test(a) ? a : `(${a})`}/${/^\w+$/.test(b) ? b : `(${b})`}`)
  s = s.replace(/\\sqrt\{([^{}]*)\}/g, '√($1)')
  s = s.replace(/\\([A-Za-z]+|[%&$,; ])/g, (m, c) => TEX[c] ?? m)
  const conv = (body, map, mark) => [...body].every(ch => map[ch]) ? [...body].map(ch => map[ch]).join('') : `${mark}(${body})`
  s = s.replace(/\^\{([^{}]*)\}|\^(\w)/g, (_, a, b) => conv(a ?? b, SUP, '^'))
  s = s.replace(/_\{([^{}]*)\}|_(\d)/g, (_, a, b) => conv(a ?? b, SUB, '_'))
  return s.replace(/[{}]/g, '').replace(/\\left|\\right/g, '')
}
function fixMath(text) {
  return String(text || '').split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/).map((part, i) => {
    if (i % 2) return part
    return part
      .replace(/\$\$([\s\S]+?)\$\$/g, (m, body) => (/[\\^_{}]/.test(body) ? texToText(body.trim()) : m))
      .replace(/\\\(([\s\S]+?)\\\)/g, (_, body) => texToText(body))
      .replace(/\$([^$\n]{1,200}?)\$/g, (m, body) => (/\\[A-Za-z]|[\^_]\{?|^[A-Za-z]$|[<>=]/.test(body) && !/^\s|\s$/.test(body) ? texToText(body) : m))
      .replace(/\\(rightarrow|leftarrow|Rightarrow|leftrightarrow|to|pm|times|leq|geq|le|ge|approx|neq|mu|alpha|beta|degree)\b/g, (m, c) => TEX[c] ?? m)
  }).join('')
}
function md(text) {
  const html = DOMPurify.sanitize(marked.parse(fixMath(text)), { USE_PROFILES: { html: true }, ALLOWED_URI_REGEXP: /^(?:https?|file|data|mailto):|^[A-Za-z]:[\\/]/i })
  const box = el('div', 'body', html)
  box.querySelectorAll('pre').forEach(pre => {
    const b = el('button', 'copy-code', 'Copy')
    b.onclick = () => { navigator.clipboard.writeText(pre.querySelector('code')?.innerText ?? pre.innerText); b.textContent = 'Copied'; setTimeout(() => (b.textContent = 'Copy'), 1200) }
    pre.appendChild(b)
  })
  box.querySelectorAll('img').forEach(img => {
    const src = img.getAttribute('src') || ''
    if (/^[A-Za-z]:[\\/]/.test(src)) img.src = fileUrl(src)
    img.onerror = () => img.remove()
    img.onclick = () => lightbox(img.src)
  })
  box.querySelectorAll('a[href]').forEach(a => a.addEventListener('click', e => {
    e.preventDefault()
    const h = a.getAttribute('href')
    if (/^[A-Za-z]:[\\/]/.test(h)) window.hub.openFile(h)
    else if (/^file:/.test(h)) window.hub.openFile(decodeURIComponent(h.replace(/^file:\/\/\/?/, '')).replace(/\//g, '\\'))
    else window.hub.openExternal(a.href)
  }))
  return box
}
// Files an answer produced: ones Claude wrote, plus image paths it mentions. Images get a preview.
function outputsBlock(slot) {
  const mentioned = [...(slot.text || '').matchAll(/[A-Za-z]:\\[^\s"'`<>|*?]+?\.(?:png|jpe?g|gif|webp|svg)/gi)].map(m => m[0])
  const files = [...new Set([...(slot.outputs || []), ...mentioned])]
  if (!files.length) return null
  const wrap = el('div', 'outputs')
  const imgs = files.filter(f => IMG.test(f))
  if (imgs.length) {
    const g = el('div', 'gallery')
    for (const f of imgs) {
      const fig = el('figure', '')
      const img = el('img'); img.src = fileUrl(f); img.alt = baseName(f); img.loading = 'lazy'
      img.onerror = () => fig.remove(); img.onclick = () => lightbox(img.src)
      fig.append(img, el('figcaption', '', esc(baseName(f))))
      g.appendChild(fig)
    }
    wrap.appendChild(g)
  }
  const chips = el('div', 'out-files')
  for (const f of files.filter(f => !IMG.test(f) || (slot.outputs || []).includes(f))) {
    const c = el('span', 'file-chip out', `${IMG.test(f) ? ICON.image : ICON.file}<span title="${esc(f)}">${esc(baseName(f))}</span>`)
    const wb = el('button', '', ICON.edit); wb.title = 'Open in Split-Pane Workbench'; wb.onclick = () => openInWorkbench(f)
    const o = el('button', '', ICON.open); o.title = 'Open'; o.onclick = () => window.hub.openFile(f)
    const r = el('button', '', ICON.folder); r.title = 'Show in folder'; r.onclick = () => window.hub.revealFile(f)
    c.append(wb, o, r); chips.appendChild(c)
  }
  if (chips.children.length) wrap.appendChild(chips)
  return wrap
}
function lightbox(src) { $('#lightboxImg').src = src; $('#lightbox').classList.add('on') }
function toast(text, ms = 2600) { const t = $('#toast'); t.textContent = text; t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), ms) }
function when(ts) {
  const d = new Date(ts), now = new Date()
  const days = Math.floor((new Date(now.toDateString()) - new Date(d.toDateString())) / 864e5)
  return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? 'Previous 7 days' : days < 30 ? 'Previous 30 days' : 'Older'
}
const money = v => (v >= 1 ? `$${v.toFixed(2)}` : `$${v.toFixed(3)}`)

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
  fillChecks('#pjAgents', agents.map(a => ({ id: a.id, label: a.name })), editingProject.agents)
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

// ---------- chat view ----------
async function openChat(id) {
  await window.hub.acknowledgeChat(id)
  const chat = await window.hub.getChat(id)
  if (!chat) { toast('That chat could not be found'); refreshChats(); return }
  state.chat = chat
  state.modelId = chat.modelId
  state.newProjectId = null
  if (chat.isRunning) runningChats.add(id); else runningChats.delete(id)
  renderAll()
  if (wbState.open) refreshWorkbenchList()
  $('#input').focus()
}
function newChat(projectId = null) {
  state.chat = null
  state.newProjectId = projectId
  state.modelId = projectById(projectId)?.modelId || state.settings.defaultModel
  if (!state.models.some(m => m.id === state.modelId)) state.modelId = state.models[0]?.id
  state.files = []; state.skill = null
  renderAll()
  $('#input').focus()
}
function renderAll() { renderHeader(); renderThread(); renderComposer(); renderSidebar() }

function effectiveNow() {
  if (state.chat?.effective) return state.chat.effective
  const p = projectById(state.newProjectId)
  const privacyPolicy = p?.privacyPolicy || (state.settings.autoCloud === 'never' ? 'local-only' : state.settings.autoCloud === 'always' ? 'allow-cloud' : 'ask-before-cloud')
  return { cwd: p?.cwd || state.settings.defaultCwd, permission: p?.permission || state.settings.permission, privacyPolicy, project: p }
}
function renderHeader() {
  $('#chatTitle').textContent = state.chat?.title || 'New chat'
  const eff = effectiveNow()
  const p = state.chat ? projectById(state.chat.projectId) : projectById(state.newProjectId)
  const badge = $('#projectBadge'); badge.classList.toggle('hidden', !p); badge.textContent = p?.name || ''
  badge.onclick = () => p && openProject(p)
  $('#privacyChip').classList.toggle('hidden', eff.privacyPolicy !== 'local-only')
  const curM = modelById(state.modelId)
  $('#returnAutoChip').classList.toggle('hidden', state.quorumOn || state.slidesOn || curM.kind === 'auto' || curM.kind === 'ollama')
  const claude = state.quorumOn ? state.quorumSel.some(id => usesFolder(modelById(id))) : usesFolder(modelById(state.modelId))
  $('#folderChip').classList.toggle('hidden', !claude)
  $('#permChip').classList.toggle('hidden', !claude)
  const cwd = eff.cwd || ''
  $('#folderName').textContent = baseName(cwd) || cwd
  $('#folderChip').title = `Models work in: ${cwd}\nClick to change for this chat`
  $('#permName').textContent = permLabel(eff.permission)
  $('#permChip').classList.toggle('warn', eff.permission === 'full')
  $('#permChip').title = `${perms().find(x => x[0] === eff.permission)?.[2] || ''}\nClick to change for this chat`
  const cost = state.chat?.cost || 0
  $('#costChip').classList.toggle('hidden', !cost)
  $('#costChip').textContent = cost ? `${money(cost)} est.` : ''
  $('#exportBtn').disabled = !state.chat?.messages?.length
  $('#chatSettingsBtn').disabled = !state.chat
}

function renderThread() {
  const box = $('#messages'); box.innerHTML = ''
  const msgs = state.chat?.messages || []
  if (!msgs.length) { box.appendChild(emptyState()); return }
  const thread = el('div', 'thread')
  msgs.forEach((m, i) => thread.appendChild(renderMsg(m, i === msgs.length - 1)))
  if (state.chat?.status === 'paused' && !runningChats.has(state.chat.id)) {
    const banner = el('div', 'paused-banner', '<div><b>Task paused</b><span>Resume from the last user prompt when you are ready.</span></div>')
    const resumeBtn = el('button', 'btn primary', 'Resume task')
    resumeBtn.onclick = async () => {
      try {
        runningChats.add(state.chat.id)
        await window.hub.resume(state.chat.id)
        state.chat = await window.hub.getChat(state.chat.id)
        renderAll()
      } catch (e) { runningChats.delete(state.chat.id); toast(errText(e), 6000) }
    }
    banner.appendChild(resumeBtn)
    thread.appendChild(banner)
  }
  box.appendChild(thread)
  box.scrollTop = box.scrollHeight
}
function starterTag(s) {
  if (s.quorum) return 'Several models, compared'
  if (!s.modelId) return 'Current model'
  const m = modelById(s.modelId)
  return m.kind === 'auto' ? 'Auto, local first' : m.kind === 'ollama' ? `${m.label}, local and free` : m.kind === 'claude' ? `${m.label} with your skills` : m.label
}
function emptyState() {
  const e = el('div', 'empty')
  const hour = new Date().getHours()
  const hi = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  const name = state.settings.displayName?.trim()
  const p = projectById(state.newProjectId)
  e.innerHTML = `<div class="empty-mark"></div><h1>${hi}${name ? `, ${esc(name)}` : ''}. What are we working on?</h1>
    <p class="empty-sub">${p ? `New chat in <b>${esc(p.name)}</b>. ` : ''}Pick a model below, or turn on the quorum to ask several at once. Type / for your skills and saved prompts.</p>`
  const grid = el('div', 'suggestions')
  for (const s of state.settings.starters || []) {
    if (!s.title && !s.text) continue
    const b = el('button', 'suggestion', `<b>${esc(s.title)}</b><span>${esc(s.text.slice(0, 92))}${s.text.length > 92 ? '...' : ''}</span><span class="tag">${esc(starterTag(s))}</span>`)
    b.onclick = () => {
      if (s.quorum) setQuorum(true); else { setQuorum(false); if (state.models.some(m => m.id === s.modelId)) setModel(s.modelId) }
      $('#input').value = s.text; autosize(); $('#input').focus()
    }
    grid.appendChild(b)
  }
  e.appendChild(grid)
  return e
}

function whoLine(slot, label) {
  const model = modelById(slot.modelId)
  const meta = []
  if (slot.seconds !== undefined && !slot.pending) meta.push(`${slot.seconds}s`)
  if (slot.cost) meta.push(`~${money(slot.cost)}`)
  return el('div', 'who', `<span class="avatar" style="background:${KIND_COLOR[model.kind]}">${esc((label || model.label)[0])}</span>${esc(label || model.label)}<span class="meta">${meta.join(' · ')}</span>`)
}
function slotBody(slot, cardClass = '') {
  const frag = el('div', 'slot')
  const act = el('div', 'activity'); fillActivity(act, slot.activity); frag.appendChild(act)
  if (slot.failed) { frag.appendChild(el('div', 'error-card', `<b>That didn't work.</b>\n${esc(slot.error)}`)); return frag }
  const body = el('div', `content ${cardClass}`)
  if (slot.pending && !slot.text) body.appendChild(el('span', 'thinking', '<i></i><i></i><i></i>'))
  else { const b = md(slot.text); if (slot.pending) b.classList.add('cursor'); body.appendChild(b) }
  frag.appendChild(body)
  const out = !slot.pending && outputsBlock(slot); if (out) frag.appendChild(out)
  if (slot.stopped) frag.appendChild(el('div', 'stopped', 'Stopped'))
  return frag
}
function actionBar() {
  const a = el('div', 'actions')
  a.add = (icon, text, fn, title) => { const b = el('button', 'act', `${icon}${text}`); if (title) b.title = title; b.onclick = fn; a.appendChild(b); return b }
  return a
}
function copyBtn(a, text) { a.add(ICON.copy, 'Copy', e => { navigator.clipboard.writeText(text); const b = e.currentTarget; b.innerHTML = `${ICON.tick}Copied`; setTimeout(() => (b.innerHTML = `${ICON.copy}Copy`), 1200) }) }
function saveMenu(anchor, msgId) {
  const menu = $('#chatMenu'); menu.innerHTML = ''
  menu.appendChild(el('div', 'menu-group', msgId ? 'Save this answer as' : 'Export this chat as'))
  for (const [fmt, label, hint] of [['docx', 'Word document', state.status.pandoc ? '' : 'Needs pandoc'], ['md', 'Markdown', '']]) {
    const b = el('button', 'menu-item', `<span><b>${label}</b>${hint ? `<small>${hint}</small>` : ''}</span>`)
    b.onclick = async () => {
      closeMenus()
      try { const p = await window.hub.exportChat({ chatId: state.chat.id, format: fmt, msgId }); if (p) { toast(`Saved ${baseName(p)}`); window.hub.revealFile(p) } } catch (e) { toast(errText(e), 5000) }
    }
    menu.appendChild(b)
  }
  placeMenu(menu, anchor, 'below')
}

function renderMsg(m, isLast) {
  if (m.role === 'user') {
    const n = el('div', 'msg user'); n.dataset.id = m.id
    const imgs = (m.files || []).filter(f => f.image)
    if (imgs.length) {
      const g = el('div', 'thumbs')
      for (const f of imgs) { const i = el('img'); i.src = fileUrl(f.path); i.title = f.name; i.onclick = () => lightbox(i.src); i.onerror = () => i.replaceWith(el('span', 'file-chip', `${ICON.image}<span>${esc(f.name)}</span>`)); g.appendChild(i) }
      n.appendChild(g)
    }
    const docs = (m.files || []).filter(f => !f.image)
    if (docs.length) {
      const f = el('div', 'files')
      docs.forEach(x => {
        const c = el('span', 'file-chip link', `${ICON.file}<span title="${esc(x.path)} (click to open in Workbench)">${esc(x.name)}</span>`)
        c.onclick = () => openInWorkbench(x.path)
        const ext = el('button', '', ICON.open); ext.title = 'Open in default app'; ext.onclick = e => { e.stopPropagation(); window.hub.openFile(x.path) }
        c.appendChild(ext); f.appendChild(c)
      })
      n.appendChild(f)
    }
    if (m.skill) n.appendChild(el('div', 'skill-used', `${ICON.skill}${esc(m.skill)}`))
    const bubble = el('div', 'bubble', esc(m.text)); n.appendChild(bubble)
    const a = actionBar()
    a.add(ICON.edit, 'Edit', () => editMessage(m, n), 'Change this message and answer it again. Everything after it is replaced.')
    copyBtn(a, m.text)
    n.appendChild(a)
    return n
  }
  if (m.role === 'quorum') return renderQuorum(m, isLast)
  if (m.role === 'deck') return renderDeck(m, isLast)
  const n = el('div', 'msg assistant' + (isLast ? ' last' : '')); n.dataset.id = m.id
  n.appendChild(whoLine(m, m.role === 'check' ? `Check by ${modelById(m.modelId).label}` : m.auto && m.modelId !== 'auto' ? `${modelById(m.modelId).label} · Auto` : m.modelId === 'auto' ? 'Auto' : null))
  if (m.auto) n.appendChild(autoTrail(m))
  if (m.awaiting) n.appendChild(approvalCard(m))
  n.appendChild(slotBody(m, m.role === 'check' ? 'check-card' : ''))
  if (!m.pending) {
    const a = actionBar()
    if (!m.failed) copyBtn(a, m.text)
    if (m.role === 'assistant' && !m.failed && m.modelId !== judgeId()) a.add(ICON.check, `Check with ${judgeLabel()}`, () => window.hub.check(state.chat.id, m.id), `${judgeLabel()} checks this answer against your question and files`)
    if (m.role === 'assistant' && isLast && m.stronger) a.add(ICON.up || ICON.retry, `Try ${modelById(m.stronger).label}`, () => window.hub.stronger(state.chat.id, m.id), 'Answer this again with the next stronger model. This answer stays below as an earlier attempt.')
    if (m.role === 'assistant') {
      a.add(ICON.retry, 'Retry', () => resend(m), 'Ask the same question again')
      a.add(ICON.swap, 'Ask another model', e => openModelMenu(e.currentTarget, id => resend(m, id)), 'Send the same question to a different model')
      a.add(ICON.compare, 'Ask the quorum', () => resend(m, null, true), 'Send the same question to your quorum models')
    }
    if (!m.failed) a.add(ICON.check, 'Verify citations', () => verifyMessageCitations(m.text, state.chat?.title || 'Citation Audit'), 'Check DOIs, PMIDs, and NCT trial IDs against PubMed, Crossref, and ClinicalTrials.gov')
    if (!m.failed) a.add(ICON.file, 'Obsidian', () => saveAnswerToObsidian(m.text, state.chat?.title || 'Quorum Note'), 'Save this answer as an Obsidian Markdown note')
    if (!m.failed) a.add(ICON.save, 'Save', e => saveMenu(e.currentTarget, m.id), 'Save this answer as Word or Markdown')
    n.appendChild(a)
  }
  return n
}

// Why Auto picked this model, and what it tried first.
function autoTrail(m) {
  const box = el('div', 'auto-trail')
  const lines = []
  if (m.auto.why) lines.push(`Picked for: ${esc(m.auto.why)}`)
  for (const s of m.auto.steps || []) {
    const who = esc(modelById(s.modelId).label)
    lines.push(s.outcome === 'failed' ? `${who} couldn't answer: ${esc(s.note)}` : s.outcome === 'budget-blocked' ? `${who} was not called: ${esc(s.note)}` : s.outcome === 'replaced' ? `${who} answered first; you asked for a stronger model` : `${who}'s answer fell short${s.note ? `: ${esc(s.note)}` : ''}`)
  }
  if (m.auto.note) lines.push(esc(m.auto.note))
  if (!m.pending && m.auto.checked) lines.push('A local check passed this answer')
  if (m.auto.review) lines.push(`Independent review: ${esc(m.auto.review.agentId)} · ${esc(modelById(m.auto.review.modelId).label)} (${esc(m.auto.review.reason)})`)
  if (m.auto.reviewSkipped) lines.push(`Review not run: ${esc(m.auto.reviewSkipped)}${m.auto.humanReviewRequired ? ' · Human review required' : ''}`)
  if (m.auto.reviewRequired && !m.auto.review && !m.auto.reviewSkipped) lines.push('Independent review required for this high-risk task')
  if (m.skillRuns?.length) lines.push(`Skills: ${m.skillRuns.map(s => `${esc(s.name)} · ${esc(s.agentName || s.agentId)}${s.version ? ` · ${esc(s.version.slice(0, 12))}` : ''}`).join('; ')}`)
  if (m.auto.resourceConsumption) {
    const r = m.auto.resourceConsumption, usage = r.providerReportedTokens ? `${r.providerReportedTokens.toLocaleString()} provider-reported tokens` : 'provider token usage unavailable'
    const cost = r.actualCostUsd != null ? `$${r.actualCostUsd.toFixed(4)} actual cost` : `${r.costUnknownCalls ? 'cost unknown for cloud calls' : `$${r.estimatedCostUsd.toFixed(4)} estimated cost`}`
    lines.push(`Resources: ${r.calls} calls · ${usage} · ${r.estimatedTokens.toLocaleString()} estimated tokens · ${cost}`)
  }
  box.innerHTML = lines.map(l => `<div>${l}</div>`).join('')
  const earlier = (m.auto.steps || []).filter(s => s.text)
  for (const s of earlier) {
    const d = el('details', 'earlier', `<summary>Earlier answer from ${esc(modelById(s.modelId).label)}</summary>`)
    d.appendChild(md(s.text)); box.appendChild(d)
  }
  return box
}
function approvalCard(m) {
  const w = m.awaiting, to = modelById(w.modelId)
  const c = el('div', 'approve-card', `<b>Send this to ${esc(to.label)}?</b><p>${esc(w.reason.charAt(0).toUpperCase() + w.reason.slice(1))}. Your question${w.files ? ' and attached files' : ''} and this chat's earlier messages would leave this PC.</p>`)
  const row = el('div', 'row')
  const btn = (t, choice, cls = 'btn') => { const b = el('button', cls, t); b.onclick = () => window.hub.approve(m.id, choice); row.appendChild(b) }
  btn('Allow once', 'once', 'btn primary')
  if (w.perChat) btn('Allow for this chat', 'chat')
  btn('Always allow', 'always')
  btn('Keep on this PC', 'local')
  c.appendChild(row)
  return c
}

function renderDeck(m, isLast) {
  const n = el('div', 'msg assistant deck' + (isLast ? ' last' : '')); n.dataset.id = m.id
  n.appendChild(whoLine(m, `Slides · ${modelById(m.modelId).label}`))
  n.appendChild(slotBody({ ...m, outputs: [] }))
  if (m.thumbs?.length && !m.pending) {
    const g = el('div', 'slide-grid')
    m.thumbs.forEach((t, i) => {
      const f = el('figure', '')
      const img = el('img'); img.src = fileUrl(t) + `?v=${m.at}-${m.seconds}`; img.loading = 'lazy'; img.onclick = () => lightbox(img.src)
      f.append(img, el('figcaption', '', `${i + 1}${m.spec?.slides?.[i] ? ` · ${esc(m.spec.slides[i].id)}` : ''}`))
      g.appendChild(f)
    })
    n.appendChild(g)
  }
  if (!m.pending && m.outputs?.length) n.appendChild(outputsBlock({ outputs: m.outputs, text: '' }))
  if (!m.pending && !m.failed) {
    const a = actionBar()
    const yaml = m.outputs?.find(f => /deck\.yaml$/.test(f))
    if (m.stage === 'storyboard' && m.spec) a.add(ICON.tick, 'Approve and build', () => window.hub.buildDeck(state.chat.id, m.id), 'Write speaker notes, then build the .pptx, PDF and review sheet')
    if (m.stage === 'built') {
      const pptx = m.outputs.find(f => /\.pptx$/.test(f))
      if (pptx) a.add(ICON.open, 'Open deck', () => window.hub.openFile(pptx))
      const rev = m.outputs.find(f => /review\.html$/.test(f))
      if (rev) a.add(ICON.file, 'Review sheet', () => window.hub.openFile(rev))
      a.add(ICON.check, `Look over slides`, () => window.hub.reviewDeck(state.chat.id, m.id), `${modelById(state.settings.deckReviewModel).label} checks the slide images for overflow, small text and clutter`)
      a.add(ICON.retry, 'Rebuild from deck.yaml', () => window.hub.buildDeck(state.chat.id, m.id), 'Rebuild after editing deck.yaml')
    }
    if (yaml) a.add(ICON.folder, 'Open folder', () => window.hub.revealFile(yaml))
    n.appendChild(a)
  } else if (m.failed && m.spec) {
    const a = actionBar(); a.add(ICON.retry, 'Try building again', () => window.hub.buildDeck(state.chat.id, m.id)); n.appendChild(a)
  }
  return n
}
function renderQuorum(q, isLast) {
  const n = el('div', 'msg quorum' + (isLast ? ' last' : '')); n.dataset.id = q.id
  const done = q.answers.filter(a => !a.pending).length
  n.appendChild(el('div', 'quorum-head', `<span class="venn small"><i></i><i></i><i></i></span>Quorum of ${q.answers.length}<span class="meta">${q.pending ? `${done} of ${q.answers.length} answered` : ''}</span>`))
  const grid = el('div', 'quorum-grid'); grid.style.setProperty('--cols', Math.min(q.answers.length, 3))
  for (const a of q.answers) {
    const card = el('div', 'q-card'); card.dataset.id = a.id
    card.style.setProperty('--kc', KIND_COLOR[modelById(a.modelId).kind])
    card.appendChild(whoLine(a))
    card.appendChild(slotBody(a))
    if (!a.pending) {
      const bar = actionBar()
      if (!a.failed) copyBtn(bar, a.text)
      if (!a.failed && a.modelId !== judgeId()) bar.add(ICON.check, 'Check', () => window.hub.check(state.chat.id, a.id), `${judgeLabel()} checks this answer`)
      if (!a.failed) bar.add(ICON.swap, 'Continue with this model', () => { setQuorum(false); setModel(a.modelId); $('#input').focus(); toast(`Next messages go to ${modelById(a.modelId).label}`) })
      card.appendChild(bar)
    }
    card.onclick = e => { if (!e.target.closest('button,a,img')) card.classList.toggle('expanded') }
    grid.appendChild(card)
  }
  n.appendChild(grid)
  if (q.compare) {
    const c = el('div', 'compare'); c.dataset.id = q.compare.id
    c.appendChild(whoLine(q.compare, `Comparison by ${modelById(q.compare.modelId).label}`))
    c.appendChild(slotBody(q.compare, 'compare-card'))
    n.appendChild(c)
  }
  if (!q.pending) {
    const a = actionBar()
    const okCount = q.answers.filter(x => !x.failed && x.text).length
    if (okCount >= 2 && (!q.compare || q.compare.failed)) a.add(ICON.compare, 'Compare answers', () => window.hub.compare(state.chat.id, q.id), `${judgeLabel()} lists agreement, disagreement and claims to verify`)
    if (q.compare && !q.compare.failed) copyBtn(a, q.compare.text)
    a.add(ICON.retry, 'Ask again', () => resend(q, null, true))
    a.add(ICON.save, 'Save', e => saveMenu(e.currentTarget, null), 'Export this chat')
    n.appendChild(a)
  }
  return n
}
function fillActivity(box, items) { box.innerHTML = ''; (items || []).slice(-8).forEach(t => box.appendChild(el('span', '', esc(t)))) }

function questionFor(msg) {
  const msgs = state.chat.messages
  const i = msgs.findIndex(x => x.id === msg.id)
  return [...msgs.slice(0, i)].reverse().find(x => x.role === 'user')
}
// Edit a sent message in place; saving drops it and what follows, then sends the new text with the current model.
function editMessage(m, node) {
  if (runningChats.has(state.chat?.id)) { toast('Stop the current answer first'); return }
  const box = el('div', 'edit-box')
  const ta = el('textarea'); ta.value = m.text; ta.rows = Math.min(14, Math.max(3, m.text.split('\n').length + 1))
  const later = state.chat.messages.length - state.chat.messages.indexOf(m) - 1
  const row = el('div', 'row edit-row', `<span class="muted small-print">${later ? `Sends with ${esc(state.quorumOn ? 'the quorum' : modelById(state.modelId).label)} and replaces the ${later} message${later > 1 ? 's' : ''} after it.` : ''}</span>`)
  const cancel = el('button', 'btn', 'Cancel'), save = el('button', 'btn primary', 'Save and send')
  row.append(cancel, save); box.append(ta, row)
  node.querySelector('.bubble').replaceWith(box); node.querySelector('.actions')?.remove()
  ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length)
  cancel.onclick = () => renderThread()
  const go = async () => {
    const text = ta.value.trim(); if (!text) { toast('The message is empty'); return }
    save.disabled = true
    try {
      const { files, skill } = await window.hub.editFrom(state.chat.id, m.id)
      state.chat = await window.hub.getChat(state.chat.id); renderThread()
      await doSend(text, files, skill)
    } catch (e) { save.disabled = false; toast(errText(e)) }
  }
  save.onclick = go
  ta.onkeydown = e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); go() } else if (e.key === 'Escape') renderThread() }
}
async function resend(msg, modelId, quorum = false) {
  const q = questionFor(msg); if (!q) return
  if (quorum) setQuorum(true)
  else { setQuorum(false); if (modelId) setModel(modelId) }
  await doSend(q.text, (q.files || []).map(f => f.path), q.skill)
}

// ---------- streaming ----------
function findSlot(chat, id) {
  for (const m of chat?.messages || []) {
    if (m.id === id) return m
    if (m.compare?.id === id) return m.compare
    const a = m.answers?.find(x => x.id === id); if (a) return a
  }
  return null
}
const streamPending = new Map()
const streamLastRender = new Map()
function flushStreamRender(msgId) {
  const job = streamPending.get(msgId)
  if (!job) return
  streamPending.delete(msgId)
  streamLastRender.set(msgId, performance.now())
  const { chatId, text, activity } = job
  if (state.chat?.id !== chatId) return
  const node = document.querySelector(`[data-id="${msgId}"]`); if (!node) return
  const box = $('#messages')
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140
  const act = node.querySelector(':scope > .slot > .activity')
  if (act && Number(act.dataset.count || 0) !== (activity?.length || 0)) {
    fillActivity(act, activity)
    act.dataset.count = String(activity?.length || 0)
  }
  const content = node.querySelector(':scope > .slot > .content')
  if (content && text) { content.innerHTML = ''; const b = md(text); b.classList.add('cursor'); content.appendChild(b) }
  if (atBottom) box.scrollTop = box.scrollHeight
}
window.hub.onStream(({ chatId, msgId, text, activity }) => {
  if (state.chat?.id !== chatId) return
  const m = findSlot(state.chat, msgId); if (!m) return
  m.text = text; m.activity = activity
  const hadPending = streamPending.has(msgId)
  streamPending.set(msgId, { chatId, text, activity })
  if (hadPending) return
  const len = (text || '').length
  const minInterval = len > 8000 ? 140 : len > 3000 ? 90 : 40
  const elapsed = performance.now() - (streamLastRender.get(msgId) || 0)
  if (elapsed >= minInterval) requestAnimationFrame(() => flushStreamRender(msgId))
  else setTimeout(() => requestAnimationFrame(() => flushStreamRender(msgId)), Math.max(16, minInterval - elapsed))
})
window.hub.onChanged(async ({ chatId }) => {
  const c = await window.hub.getChat(chatId)
  if (c?.isRunning) runningChats.add(chatId); else runningChats.delete(chatId)
  if (state.chat?.id === chatId && c) { state.chat = c; renderThread(); renderHeader() }
  renderComposer()
  refreshChats()
})
window.hub.onError(msg => toast(msg, 5000))
window.hub.onTheme(t => { document.documentElement.dataset.theme = t })

// ---------- composer ----------
function setModel(id) {
  state.modelId = id
  if (state.chat) window.hub.updateChat(state.chat.id, { modelId: id })
  renderComposer(); renderHeader()
}
function setSlides(on) {
  state.slidesOn = on
  if (on) state.quorumOn = false
  renderComposer(); renderHeader()
}
function fillDeckBar() {
  const s = state.settings, d = state.deck
  const tpl = $('#dkTemplate'), arc = $('#dkArc')
  const keepT = tpl.value || s.deckTemplate || d.templates[0]?.slug || '', keepA = arc.value || s.deckArc
  tpl.innerHTML = d.templates.map(t => `<option value="${esc(t.slug)}">${esc(t.name)}</option>`).join('') + '<option value="__add">Add a template...</option>'
  tpl.value = d.templates.some(t => t.slug === keepT) ? keepT : (d.templates[0]?.slug || '__add')
  arc.innerHTML = d.arcs.map(a => `<option value="${esc(a.id)}">${esc(a.id.replace(/-/g, ' '))}${a.minutes ? ` (${esc(a.minutes)} min)` : ''}</option>`).join('')
  arc.value = d.arcs.some(a => a.id === keepA) ? keepA : (d.arcs[0]?.id || '')
  if (!$('#dkMinutes').value) $('#dkMinutes').value = s.deckMinutes || 12
}
async function loadDeckInfo() { state.deck = await window.hub.deckInfo(); fillDeckBar() }
async function addTemplateFlow() {
  const file = await window.hub.pickTemplate(); if (!file) { fillDeckBar(); return null }
  const name = baseName(file).replace(/\.(pptx|potx|potm)$/i, '').replace(/[_-]+/g, ' ').trim()
  toast('Reading the template...')
  try { const r = await window.hub.addTemplate({ file, name }); await loadDeckInfo(); toast(`Added ${name}`); return r } catch (e) { toast(errText(e), 6000); fillDeckBar() }
  return null
}
function setQuorum(on) {
  state.quorumOn = on
  if (on) state.slidesOn = false
  if (on && state.quorumSel.length < 2) state.quorumSel = (state.settings.quorumModels || []).filter(id => state.models.some(m => m.id === id))
  renderComposer(); renderHeader()
}
function renderComposer() {
  const m = modelById(state.modelId)
  $('#modelPill').classList.toggle('hidden', state.quorumOn)
  $('#modelLabel').textContent = m.label
  $('#modelDot').style.background = KIND_COLOR[m.kind]
  const qt = $('#quorumToggle')
  qt.classList.toggle('on', state.quorumOn)
  $('#quorumLabel').textContent = state.quorumOn ? `Quorum: ${state.quorumSel.map(id => modelById(id).label.replace(/^Claude /, '')).join(', ') || 'pick models'}` : 'Quorum'
  const kinds = state.quorumOn ? [...new Set(state.quorumSel.map(id => modelById(id).kind))] : [m.kind]
  $('#footNote').textContent = state.quorumOn
    ? `Sent to ${state.quorumSel.length} models.${kinds.includes('gemini') || kinds.includes('codex') ? ' Includes Google or OpenAI.' : ''}${state.settings.autoCompare ? ` ${judgeLabel()} compares the answers.` : ''}`
    : KIND_NOTE[m.kind] || ''
  $('#slidesToggle').classList.toggle('on', state.slidesOn)
  $('#slidesBar').classList.toggle('hidden', !state.slidesOn)
  const hasDeck = !!state.chat?.messages?.some(x => x.role === 'deck' && x.spec)
  $('#dkFreshWrap').classList.toggle('hidden', !hasDeck)
  if (state.slidesOn) $('#footNote').textContent = `${modelById(state.settings.deckModel).label} writes the storyboard; your deck-prep skill builds it.${modelById(state.settings.deckModel).kind === 'ollama' ? ' Stays on this computer.' : ''}`
  $('#input').placeholder = state.slidesOn ? (hasDeck && !$('#dkFresh').checked ? 'Describe a change to the storyboard...' : 'Describe the talk and attach your material (manuscript, abstract, figures)...') : state.quorumOn ? 'Ask the quorum...' : `Message ${m.label}...`
  $('#composerHint').textContent = state.settings.sendKey === 'ctrl' ? 'Ctrl+Enter to send' : 'Enter to send, Shift+Enter for a new line'
  const busy = state.chat && runningChats.has(state.chat.id)
  $('#pauseBtn').classList.toggle('hidden', !busy)
  const send = $('#send')
  send.classList.toggle('stop', !!busy)
  send.innerHTML = busy ? ICON.stop : ICON.send
  send.title = busy ? 'Stop (cancel)' : 'Send'
  send.disabled = !busy && !$('#input').value.trim()
  const tag = $('#skillTag')
  tag.classList.toggle('hidden', !state.skill)
  tag.innerHTML = state.skill ? `${ICON.skill}<span>Using skill: <b>${esc(state.skill)}</b></span>` : ''
  if (state.skill) { const x = el('button', '', ICON.x); x.title = 'Remove skill'; x.onclick = () => { state.skill = null; renderComposer() }; tag.appendChild(x) }
  const att = $('#attachments'); att.innerHTML = ''
  state.files.forEach((p, i) => {
    const isImg = IMG.test(p)
    const chip = el('span', 'file-chip link' + (isImg ? ' img' : ''), isImg ? `<img src="${fileUrl(p)}" alt=""><span title="${esc(p)} (click to preview in Workbench)">${esc(baseName(p))}</span>` : `${ICON.file}<span title="${esc(p)} (click to preview in Workbench)">${esc(baseName(p))}</span>`)
    chip.onclick = () => openInWorkbench(p)
    const x = el('button', '', ICON.x); x.title = 'Remove'; x.onclick = e => { e.stopPropagation(); state.files.splice(i, 1); renderComposer() }
    chip.appendChild(x); att.appendChild(chip)
  })
}
function autosize() { const t = $('#input'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 260) + 'px'; renderComposer(); updateSlash() }

async function doSend(text, files, skill) {
  const quorum = state.quorumOn ? [...state.quorumSel] : null
  let deck = null
  if (state.slidesOn) {
    const template = $('#dkTemplate').value
    if (!template || template === '__add') { toast('Pick or add a slide template first'); return false }
    deck = { template, arc: $('#dkArc').value, minutes: +$('#dkMinutes').value || 12, fresh: $('#dkFresh').checked, webEnrichment: $('#dkWeb').checked }
  }
  if (quorum && quorum.length < 2) { toast('Pick at least two models for the quorum'); return false }
  try {
    if (!state.chat) state.chat = await window.hub.createChat({ modelId: state.modelId, projectId: state.newProjectId })
    runningChats.add(state.chat.id)
    await window.hub.send({ chatId: state.chat.id, text, files, modelId: state.modelId, quorum, skill, deck, activeFile: (wbState.open && wbState.active) ? wbState.active.path : null })
    $('#dkFresh').checked = false
    state.chat = await window.hub.getChat(state.chat.id)
    state.newProjectId = null
    renderAll()
  } catch (e) {
    runningChats.delete(state.chat?.id)
    toast(errText(e), 5000)
    renderComposer()
    return false
  }
  return true
}
async function submit() {
  if (state.chat && runningChats.has(state.chat.id)) { window.hub.stop(state.chat.id); return }
  const text = $('#input').value.trim()
  if (!text) return
  const files = [...state.files], skill = state.skill
  $('#input').value = ''; state.files = []; state.skill = null; autosize()
  const ok = await doSend(text, files, skill)
  if (!ok) { $('#input').value = text; state.files = files; state.skill = skill; autosize() }
}

// ---------- slash menu: skills and saved prompts ----------
function slashItems(q) {
  const f = q.toLowerCase()
  const prompts = (state.settings.prompts || []).filter(p => !f || p.title.toLowerCase().includes(f)).map(p => ({ type: 'prompt', ...p }))
  const skills = state.skills.filter(s => s.enabled !== false && (!f || s.name.toLowerCase().includes(f) || s.description.toLowerCase().includes(f))).map(s => ({ type: 'skill', ...s }))
  return [...prompts, ...skills].slice(0, 40)
}
function updateSlash() {
  const v = $('#input').value
  const m = v.match(/^\/([\w:-]*)$/)
  if (m) openSlash(m[1]); else if (state.slash?.fromInput) closeMenus()
}
function openSlash(q, fromButton = false) {
  const items = slashItems(q)
  state.slash = { items, index: 0, fromInput: !fromButton }
  const menu = $('#slashMenu'); menu.innerHTML = ''
  if (!items.length) menu.appendChild(el('div', 'menu-empty', 'No skills or saved prompts match.'))
  let group = null
  items.forEach((it, i) => {
    const g = it.type === 'skill' ? 'Skills' : 'Saved prompts'
    if (g !== group) { group = g; menu.appendChild(el('div', 'menu-group', g)) }
    const b = el('button', 'menu-item' + (i === 0 ? ' sel' : ''), `${it.type === 'skill' ? ICON.skill : ICON.prompt}<span><b>${esc(it.type === 'skill' ? it.name : it.title)}</b><small>${esc((it.type === 'skill' ? it.description : it.text).slice(0, 140))}</small></span>`)
    b.dataset.i = i
    b.onclick = () => pickSlash(i)
    menu.appendChild(b)
  })
  placeMenu(menu, $('#composer'), 'above')
}
function moveSlash(d) {
  const s = state.slash; if (!s?.items.length) return
  s.index = (s.index + d + s.items.length) % s.items.length
  document.querySelectorAll('#slashMenu .menu-item').forEach(b => b.classList.toggle('sel', +b.dataset.i === s.index))
  document.querySelector(`#slashMenu .menu-item[data-i="${s.index}"]`)?.scrollIntoView({ block: 'nearest' })
}
function pickSlash(i) {
  const it = state.slash?.items[i]; closeMenus(); state.slash = null
  if (!it) return
  const input = $('#input')
  if (/^\/[\w:-]*$/.test(input.value)) input.value = ''
  if (it.type === 'skill') {
    state.skill = it.id || it.name
    const kind = modelById(state.modelId).kind
    if (!state.quorumOn && kind === 'ollama') toast(`${it.name}'s instructions will be given to ${modelById(state.modelId).label} with this message`)
  } else {
    input.value = it.text
    if (it.modelId && state.models.some(m => m.id === it.modelId)) { setQuorum(false); setModel(it.modelId) }
  }
  autosize(); input.focus()
}

// ---------- menus ----------
function placeMenu(menu, anchor, where = 'above') {
  closeMenus(menu)
  menu.classList.add('on')
  const r = anchor.getBoundingClientRect(), mr = menu.getBoundingClientRect()
  let top = where === 'above' ? r.top - mr.height - 8 : r.bottom + 6
  if (top < 44) top = r.bottom + 6
  if (top + mr.height > window.innerHeight - 8) top = Math.max(44, window.innerHeight - mr.height - 8)
  const left = Math.min(r.left, window.innerWidth - mr.width - 10)
  menu.style.top = `${Math.max(44, top)}px`; menu.style.left = `${Math.max(10, left)}px`
}
function modelMenuItem(m, selected, onClick, check = false) {
  const avail = availability(m)
  const b = el('button', 'menu-item' + (selected ? ' sel' : '') + (avail ? ' unavailable' : ''),
    `${check ? `<span class="box">${selected ? ICON.tick : ''}</span>` : ''}<span class="dot" style="background:${KIND_COLOR[m.kind]}"></span><span><b>${esc(m.label)}</b><small>${esc(avail || m.hint)}</small></span>${!check && selected ? `<span class="check">${ICON.tick}</span>` : ''}`)
  b.onclick = onClick
  return b
}
function openModelMenu(anchor, onPick) {
  const menu = $('#modelMenu'); menu.innerHTML = ''
  let group = null
  for (const m of state.models) {
    if (m.group !== group) { group = m.group; menu.appendChild(el('div', 'menu-group', esc(group))) }
    menu.appendChild(modelMenuItem(m, m.id === state.modelId, () => { closeMenus(); (onPick || setModel)(m.id) }))
  }
  placeMenu(menu, anchor, 'above')
}
function openQuorumMenu(anchor) {
  const menu = $('#quorumMenu'); menu.innerHTML = ''
  const draw = () => {
    menu.innerHTML = ''
    menu.appendChild(el('div', 'menu-group', `Ask these models (${state.quorumSel.length} picked)`))
    let group = null
    for (const m of realModels()) {
      if (m.group !== group) { group = m.group; menu.appendChild(el('div', 'menu-sub', esc(group))) }
      const sel = state.quorumSel.includes(m.id)
      menu.appendChild(modelMenuItem(m, sel, e => {
        e.stopPropagation()
        state.quorumSel = sel ? state.quorumSel.filter(x => x !== m.id) : [...state.quorumSel, m.id]
        draw(); renderComposer(); renderHeader()
      }, true))
    }
    const foot = el('div', 'menu-foot')
    const off = el('button', 'btn', 'Turn off quorum'); off.onclick = () => { closeMenus(); setQuorum(false) }
    const def = el('button', 'btn', 'Make these the default'); def.onclick = async () => { await saveSetting({ quorumModels: state.quorumSel }); toast('Saved as your default quorum') }
    foot.append(off, def); menu.appendChild(foot)
  }
  draw()
  placeMenu(menu, anchor, 'above')
}
function availability(m) {
  const s = state.status
  if (m.kind === 'ollama' && s.ollama === false) return 'Ollama is not running. Start it from the Start menu.'
  if (m.kind === 'gemini' && s.gemini === false) return 'Gemini CLI is not installed.'
  if (m.kind === 'codex' && s.codex === false) return 'Codex CLI is not installed.'
  return ''
}
function closeMenus(except) { document.querySelectorAll('.popover').forEach(p => { if (p !== except) p.classList.remove('on') }); if (except !== $('#slashMenu')) state.slash = null }

// ---------- title, folder, chat settings ----------
function startRename() {
  if (!state.chat) return
  const t = $('#chatTitle'); t.contentEditable = 'true'; t.focus()
  document.getSelection().selectAllChildren(t)
}
async function finishRename(save) {
  const t = $('#chatTitle'); if (t.contentEditable !== 'true') return
  t.contentEditable = 'false'
  const title = t.textContent.trim()
  if (save && state.chat && title && title !== state.chat.title) {
    state.chat = await window.hub.updateChat(state.chat.id, { title })
    refreshChats()
  }
  renderHeader()
}
async function ensureChat() {
  if (!state.chat) { state.chat = await window.hub.createChat({ modelId: state.modelId, projectId: state.newProjectId }); state.newProjectId = null; await refreshChats() }
  return state.chat
}
function openPermMenu(anchor) {
  const menu = $('#chatMenu'); menu.innerHTML = ''
  const cur = state.chat?.permission || ''
  const inherited = state.chat ? (projectById(state.chat.projectId)?.permission || state.settings.permission) : effectiveNow().permission
  menu.appendChild(el('div', 'menu-group', 'What Claude may do in this chat'))
  const opts = [['', `Use ${projectById(state.chat?.projectId) ? 'project' : 'default'} (${permLabel(inherited)})`, ''], ...perms()]
  for (const [v, l, d] of opts) {
    const b = el('button', 'menu-item' + (v === cur ? ' sel' : ''), `<span><b>${esc(l)}</b>${d ? `<small>${esc(d)}</small>` : ''}</span>${v === cur ? `<span class="check">${ICON.tick}</span>` : ''}`)
    b.onclick = async () => { closeMenus(); const c = await ensureChat(); state.chat = await window.hub.updateChat(c.id, { permission: v || null }); renderHeader() }
    menu.appendChild(b)
  }
  menu.classList.add('wide-menu')
  placeMenu(menu, anchor, 'below')
}
async function openChatSettings() {
  if (!state.chat) return
  const c = state.chat
  $('#csTitle').value = c.title
  $('#csProject').innerHTML = `<option value="">No project</option>` + state.projects.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')
  $('#csProject').value = c.projectId || ''
  $('#csCwd').value = c.cwd || ''
  const p = projectById(c.projectId)
  fillPermSelect($('#csPermission'), `Use ${p ? 'project' : 'default'} (${permLabel(p?.permission || state.settings.permission)})`)
  $('#csPermission').value = c.permission || ''
  $('#csInstructions').value = c.instructions || ''
  $('#csEffective').textContent = `Claude works in ${c.effective.cwd}. Changing the folder or project starts a fresh Claude session; earlier messages are passed along as context.`
  $('#chatSettingsBack').classList.add('on')
}
async function saveChatSettings() {
  state.chat = await window.hub.updateChat(state.chat.id, { title: $('#csTitle').value.trim() || state.chat.title, projectId: $('#csProject').value || null,
    cwd: $('#csCwd').value || null, permission: $('#csPermission').value || null, instructions: $('#csInstructions').value })
  $('#chatSettingsBack').classList.remove('on')
  renderHeader(); refreshChats()
}

// ---------- settings ----------
function applyLook() {
  const s = state.settings, d = document.documentElement
  d.dataset.theme = s.resolvedTheme || s.theme
  d.dataset.size = s.fontSize
  d.style.setProperty('--accent-pick', ACCENTS[s.accent] || ACCENTS.teal)
  d.dataset.accent = s.accent
}
async function saveSetting(patch) {
  state.settings = await window.hub.setSettings(patch)
  applyLook(); renderHeader(); renderComposer()
}
function showTab(name) {
  document.querySelectorAll('#settingsTabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name))
  document.querySelectorAll('.tab-body section').forEach(s => s.classList.toggle('on', s.dataset.pane === name))
  if (name === 'models') renderLocalModels()
  if (name === 'usage') renderUsage()
  if (name === 'prompts') renderPrompts()
  if (name === 'quorum') renderQuorumSettings()
  if (name === 'permissions') renderLevels()
  if (name === 'connectors') renderConnectors()
  if (name === 'slides') renderSlidesSettings()
  if (name === 'auto') renderAutoSettings()
  if (name === 'skills') renderSkillManager()
  if (name === 'library') renderLibrarySettings()
  if (name === 'agents') renderAgentManager()
}
async function openSettings(tab = 'general') {
  const s = state.settings
  fillModelSelect($('#setModel')); $('#setModel').value = s.defaultModel
  $('#setCwd').value = s.defaultCwd
  fillPermSelect($('#setPermission')); $('#setPermission').value = s.permission
  $('#setTheme').value = s.theme; $('#setSize').value = s.fontSize; $('#setSendKey').value = s.sendKey
  $('#setInputNotifications').checked = !!s.inputNotifications
  const sw = $('#setAccent'); sw.innerHTML = ''
  for (const [k, c] of Object.entries(ACCENTS)) {
    const b = el('button', 'swatch' + (s.accent === k ? ' on' : '')); b.style.background = c; b.title = k
    b.onclick = async () => { await saveSetting({ accent: k }); openSettings('general') }
    sw.appendChild(b)
  }
  $('#setName').value = s.displayName; $('#setAbout').value = s.aboutMe; $('#setStyle').value = s.responseStyle
  $('#settingsBack').classList.add('on')
  showTab(tab)
}
async function renderLocalModels() {
  const box = $('#localList'); box.innerHTML = '<div class="muted small-print">Reading models from Ollama...</div>'
  const all = (await window.hub.models({ includeHidden: true, fresh: true })).filter(m => m.kind === 'ollama')
  box.innerHTML = ''
  if (!all.length) { box.appendChild(el('div', 'muted small-print', state.status.ollama ? 'No local models yet. Download one above.' : 'Ollama is not running. Start it from the Start menu, then reopen Settings.')); return }
  const enabledSkills = state.skills.filter(s => s.enabled !== false)
  const skillOpts = enabledSkills.map(s => `<option value="${esc(s.id || s.name)}">${esc(s.name)}</option>`).join('')
  for (const m of all) {
    const row = el('div', 'lm' + (m.hidden ? ' is-hidden' : ''))
    const gb = m.size ? `${(m.size / 1e9).toFixed(1)} GB` : ''
    row.innerHTML = `<div class="lm-head"><span class="dot" style="background:var(--c-local)"></span><input class="lm-label" value="${esc(m.label)}" title="Name shown in Quorum"><span class="lm-name">${esc(m.model)}</span></div>
      <div class="lm-tags">${[m.embedding ? 'search model, not for chat' : '', m.params, gb, m.vision ? 'reads images' : '', m.thinking ? 'can think step by step' : ''].filter(Boolean).map(t => `<span>${esc(t)}</span>`).join('')}</div>
      <div class="lm-opts">
        <label>Context <select class="lm-ctx">${[8192, 16384, 32768, 65536, 131072].map(v => `<option value="${v}" ${v === m.ctx ? 'selected' : ''}>${v / 1024}k tokens</option>`).join('')}</select></label>
        ${m.thinking ? `<label class="check-row"><input type="checkbox" class="lm-think" ${m.think ? 'checked' : ''}> Think first (slower, sometimes better)</label>` : ''}
        <label class="check-row"><input type="checkbox" class="lm-hide" ${m.hidden ? 'checked' : ''}> Hide from the model list</label>
      </div>
      <div class="lm-skills"><span class="muted">Skills it always follows:</span><span class="lm-skill-list"></span><select class="lm-add-skill"><option value="">Add a skill...</option>${skillOpts}</select></div>
      <div class="lm-foot"><button class="btn danger lm-del">Remove from this computer</button></div>`
    const save = patch => window.hub.setSettings({ localModels: { [m.model]: { ...(state.settings.localModels?.[m.model] || {}), ...patch } } }).then(s => { state.settings = s; return reloadModels() })
    row.querySelector('.lm-label').onchange = e => save({ label: e.target.value.trim() || undefined })
    row.querySelector('.lm-ctx').onchange = e => save({ ctx: +e.target.value })
    row.querySelector('.lm-think')?.addEventListener('change', e => save({ think: e.target.checked }))
    row.querySelector('.lm-hide').onchange = e => { row.classList.toggle('is-hidden', e.target.checked); save({ hidden: e.target.checked }) }
    const list = row.querySelector('.lm-skill-list')
    const skillLabel = id => state.skills.find(s => s.id === id || s.name === id || s.dir === id)?.name || id
    const drawSkills = skills => {
      list.innerHTML = skills.length ? '' : '<span class="muted">none</span>'
      for (const s of skills) { const c = el('span', 'tag-chip', `${esc(skillLabel(s))}`); const x = el('button', '', ICON.x); x.onclick = () => { const n = skills.filter(k => k !== s); save({ skills: n }); drawSkills(n) }; c.appendChild(x); list.appendChild(c) }
    }
    drawSkills(m.skills || [])
    row.querySelector('.lm-add-skill').onchange = e => { const v = e.target.value; e.target.value = ''; if (!v || (m.skills || []).includes(v)) return; m.skills = [...(m.skills || []), v]; save({ skills: m.skills }); drawSkills(m.skills) }
    row.querySelector('.lm-del').onclick = async () => {
      if (!confirm(`Remove ${m.model} from this computer? This frees ${gb || 'its disk space'}. You can download it again later.`)) return
      try { await window.hub.deleteModel(m.model); toast(`Removed ${m.model}`); await reloadModels(); renderLocalModels() } catch (e) { toast(errText(e), 5000) }
    }
    box.appendChild(row)
  }
}
async function refreshSkills() {
  state.skills = await window.hub.skills()
  await reloadModels()
}
async function renderSkillManager() {
  const box = $('#skillList'); box.innerHTML = '<div class="muted small-print">Loading installed skills...</div>'
  try { state.skills = await window.hub.skills() } catch (e) { box.innerHTML = `<div class="error">${esc(errText(e))}</div>`; return }
  box.innerHTML = ''
  if (!state.skills.length) box.appendChild(el('div', 'muted small-print', 'No skills found. Import a skill folder, ZIP, or GitHub repository above.'))
  for (const s of state.skills) {
    const status = !s.managed ? 'Claude Code skill' : s.enabled ? 'Enabled' : s.reviewed ? 'Reviewed, disabled' : 'Review required'
    const row = el('div', 'skill-row')
    row.innerHTML = `<div class="lm-head"><b>${esc(s.name)}</b><span class="skill-state">${esc(status)}</span></div>
      <p>${esc(s.description || '')}</p><div class="lm-tags"><span>${esc(s.source || 'local')}</span>${s.version ? `<span>${esc(s.version.slice(0, 12))}</span>` : ''}${s.license ? `<span>${esc(s.license)}</span>` : ''}${s.compatibility?.hasScripts ? '<span>contains scripts</span>' : ''}</div>
      <div class="lm-foot"></div>`
    if (s.managed) {
      const foot = row.querySelector('.lm-foot'), inspect = el('button', 'btn', 'Inspect contents and risks')
      inspect.onclick = () => inspectSkill(s.id)
      foot.appendChild(inspect)
      if (s.reviewed) {
        const toggle = el('button', 'btn', s.enabled ? 'Disable' : 'Enable')
        toggle.onclick = async () => { try { await window.hub.enableSkill(s.id, !s.enabled); await refreshSkills(); renderSkillManager() } catch (e) { toast(errText(e), 5000) } }
        foot.appendChild(toggle)
      }
    }
    box.appendChild(row)
  }
  await renderTemplateLibrary()
}
async function renderTemplateLibrary() {
  const box = $('#templateLibrary'); box.innerHTML = '<div class="muted small-print">Loading templates...</div>'
  try {
    const templates = await window.hub.listTemplates(); box.innerHTML = ''
    if (!templates.length) { box.appendChild(el('div', 'muted small-print', 'No document templates imported yet.')); return }
    for (const item of templates) {
      const phs = item.metadata?.placeholders || []
      const reqs = item.metadata?.requiredFields || []
      const row = el('div', 'skill-row')
      row.innerHTML = `<div class="lm-head"><b>${esc(item.name)}</b><span class="skill-state">v${item.activeVersion || item.version} · ${esc(item.format.toUpperCase())}</span></div>
        <p>${esc(item.description || 'No description')}</p>
        <div class="lm-tags"><span>${esc(item.category)}</span><span>${item.versions.length} version${item.versions.length === 1 ? '' : 's'}</span><span>${esc(item.sha256.slice(0, 12))}</span>${phs.length ? `<span>${phs.length} placeholder${phs.length === 1 ? '' : 's'}</span>` : ''}${reqs.length ? `<span>${reqs.length} required</span>` : ''}</div>
        <div class="lm-foot"></div>`
      const foot = row.querySelector('.lm-foot')
      if (['.docx', '.md', '.markdown', '.txt', '.csv', '.json'].includes(item.format.toLowerCase())) {
        const pop = el('button', 'btn primary', 'Populate / fields')
        pop.onclick = () => inspectTemplate(item.id)
        foot.appendChild(pop)
      }
      if (item.versions.length > 1) {
        const select = document.createElement('select'); select.setAttribute('aria-label', `Restore ${item.name} version`)
        select.innerHTML = item.versions.map(v => `<option value="${v.version}" ${v.version === (item.activeVersion || item.version) ? 'selected' : ''}>Version ${v.version} · ${esc(new Date(v.importedAt).toLocaleDateString())}</option>`).join('')
        const restore = el('button', 'btn', 'Restore version')
        restore.onclick = async () => { try { const version = Number(select.value); if (version === (item.activeVersion || item.version)) return; await window.hub.restoreTemplate(item.id, version); toast(`Restored ${item.name} v${version}`); await renderTemplateLibrary() } catch (e) { toast(errText(e), 5000) } }
        foot.append(select, restore)
      }
      box.appendChild(row)
    }
  } catch (e) { box.innerHTML = `<div class="error">${esc(errText(e))}</div>` }
}

async function inspectTemplate(id) {
  const box = $('#templateDetail'); box.classList.remove('hidden')
  box.innerHTML = '<div class="muted small-print">Scanning template placeholders...</div>'
  try {
    const t = await window.hub.inspectTemplate(id)
    const keys = t.placeholderKeys || []
    const reqSet = new Set(t.metadata?.requiredFields || [])
    box.innerHTML = `<h3>${esc(t.name)} · v${t.version} (${esc(t.format.toUpperCase())})</h3>
      <p class="muted small-print">Immutable source hash: <code>${esc(t.sha256.slice(0, 16))}</code>. Populating always creates a new file and leaves the template untouched.</p>
      <label class="field"><span>Required fields (comma-separated)</span><div class="row"><input id="tplReqFields" value="${esc((t.metadata?.requiredFields || []).join(', '))}" placeholder="e.g. STUDY_TITLE, PI_NAME"><button class="btn" id="tplSaveMeta">Save metadata</button></div></label>
      <h4>${keys.length ? `Populate ${keys.length} discovered placeholder${keys.length === 1 ? '' : 's'}` : 'No {{PLACEHOLDER}} tokens found in this template'}</h4>
      <div id="tplFieldInputs">${keys.map(k => `<label class="field"><span><code>{{${esc(k)}}}</code>${reqSet.has(k) ? ' *' : ''}</span><input data-tpl-key="${esc(k)}" placeholder="Value for ${esc(k)}"></label>`).join('')}</div>
      <div id="tplPopResult"></div>
      <div class="row"><button class="btn" id="tplClose">Close</button><span class="spacer"></span><button class="btn primary" id="tplPopulateBtn">Populate &amp; save copy...</button></div>`
    $('#tplClose').onclick = () => box.classList.add('hidden')
    $('#tplSaveMeta').onclick = async () => {
      try {
        const requiredFields = $('#tplReqFields').value.split(',').map(s => s.trim()).filter(Boolean)
        await window.hub.updateTemplate(id, { requiredFields })
        toast('Template metadata saved')
        await renderTemplateLibrary(); await inspectTemplate(id)
      } catch (e) { toast(errText(e), 6000) }
    }
    $('#tplPopulateBtn').onclick = async () => {
      const values = {}
      box.querySelectorAll('input[data-tpl-key]').forEach(inp => { if (inp.value !== '') values[inp.dataset.tplKey] = inp.value })
      try {
        const res = await window.hub.populateTemplate({ id, version: t.version, values, defaultDir: effectiveNow().cwd })
        if (!res) return
        toast(`Created verified ${baseName(res.outputPath)}`)
        const out = $('#tplPopResult'); out.innerHTML = ''
        const card = el('div', 'mission-card', `<b>Verified output:</b> ${esc(res.outputPath)}<br><small class="muted">SHA-256 ${esc(res.outputSha256.slice(0, 16))} · ${res.bytes.toLocaleString()} bytes · 0 unresolved placeholders</small>`)
        const row = el('div', 'row')
        const o = el('button', 'btn', 'Open'); o.onclick = () => window.hub.openFile(res.outputPath)
        const f = el('button', 'btn', 'Show in folder'); f.onclick = () => window.hub.revealFile(res.outputPath)
        row.append(o, f); card.appendChild(row); out.appendChild(card)
      } catch (e) { toast(errText(e), 7000) }
    }
  } catch (e) { box.innerHTML = `<div class="error">${esc(errText(e))}</div>` }
}

async function renderAgentManager() {
  const box = $('#agentList'); box.innerHTML = '<div class="muted small-print">Loading agent contracts...</div>'
  try {
    const agents = await window.hub.listAgents()
    box.innerHTML = ''
    for (const a of agents) {
      const row = el('div', 'lm')
      row.innerHTML = `<div class="lm-head"><b>${esc(a.name)}</b><span class="lm-name">${esc(a.id)}</span><span class="skill-state">${esc(a.reviewPolicy?.riskLevel || 'low')} risk</span></div>
        <p class="muted small-print">${esc(a.role)}</p>
        <div class="lm-tags"><span>tools: ${a.allowedTools.length}</span>${a.skills.length ? `<span>skills: ${esc(a.skills.join(', '))}</span>` : ''}${a.permissions?.requiresCommandExecution ? '<span>requires command perm</span>' : ''}</div>
        <div class="grid2">
          <label class="field"><span>Preferred tier</span><select class="ag-tier"><option value="local-small">Local small</option><option value="local-strong">Local strong</option><option value="cloud">Cloud (when allowed)</option></select></label>
          <label class="field"><span>Max calls / Max cloud calls</span><div class="row"><input class="ag-calls" type="number" min="0" placeholder="∞" value="${a.defaultBudget?.maxCalls ?? ''}"><input class="ag-cloud" type="number" min="0" placeholder="∞" value="${a.defaultBudget?.maxCloudCalls ?? ''}"></div></label>
        </div>
        <div class="lm-opts">
          <label class="check-row"><input type="checkbox" class="ag-allow-cloud" ${a.escalationPolicy?.allowCloud !== false ? 'checked' : ''}> Allow cloud escalation (subject to project privacy)</label>
          <label class="check-row"><input type="checkbox" class="ag-human" ${a.reviewPolicy?.humanApprovalRequired ? 'checked' : ''}> Require human approval gate</label>
        </div>
        <div class="lm-foot"><button class="btn ag-save">Save contract</button><button class="btn quiet-btn ag-reset">Reset default</button></div>`
      row.querySelector('.ag-tier').value = a.preferredTier || 'local-strong'
      row.querySelector('.ag-save').onclick = async () => {
        try {
          const maxCalls = row.querySelector('.ag-calls').value.trim()
          const maxCloudCalls = row.querySelector('.ag-cloud').value.trim()
          await window.hub.saveAgent(a.id, {
            preferredTier: row.querySelector('.ag-tier').value,
            escalationPolicy: { allowCloud: row.querySelector('.ag-allow-cloud').checked },
            reviewPolicy: { humanApprovalRequired: row.querySelector('.ag-human').checked },
            defaultBudget: { ...(maxCalls !== '' ? { maxCalls: Number(maxCalls) } : {}), ...(maxCloudCalls !== '' ? { maxCloudCalls: Number(maxCloudCalls) } : {}) },
          })
          toast(`Saved ${a.name} contract`)
        } catch (e) { toast(errText(e), 6000) }
      }
      row.querySelector('.ag-reset').onclick = async () => {
        await window.hub.resetAgent(a.id); toast(`Reset ${a.name} to default`); renderAgentManager()
      }
      box.appendChild(row)
    }
  } catch (e) { box.innerHTML = `<div class="error">${esc(errText(e))}</div>` }
}

function formatScienceSummary(env) {
  const py = env.python || {}, r = env.R || {}
  const okPkgs = Object.entries(py.packages || {}).filter(([, ok]) => ok).map(([n]) => `${n}${py.packageVersions?.[n] ? ' ' + py.packageVersions[n] : ''}`)
  const badPkgs = Object.entries(py.packageErrors || {}).map(([n, err]) => `${n} (${err})`)
  const pyLine = py.available
    ? `Python (${py.source || 'configured'}): ${py.executable} · OK: ${okPkgs.join(', ') || 'none'}${badPkgs.length ? ` · Import errors: ${badPkgs.join('; ')}` : ''}`
    : `Python unavailable: ${py.guidance}`
  const rLine = r.available ? `R ${r.version} available` : `Rscript unavailable`
  return `${pyLine} | ${rLine}`
}

// ---------- missions modal ----------
const missionState = { defs: [], runs: [], selectedDef: null, selectedRunId: null, liveStream: {} }
window.hub.onMissionProgress(async p => {
  if ($('#missionsBack').classList.contains('on')) {
    await refreshMissions()
    if (missionState.selectedRunId === p.runId) showMissionRun(p.runId)
  }
})
window.hub.onMissionStream(({ runId, text }) => {
  missionState.liveStream[runId] = text
  const pre = document.querySelector(`[data-mission-stream="${runId}"]`)
  if (pre) { pre.textContent = text; pre.scrollTop = pre.scrollHeight }
})

async function openMissions() {
  $('#missionsBack').classList.add('on')
  await refreshMissions()
  if (missionState.selectedRunId) showMissionRun(missionState.selectedRunId)
  else if (missionState.defs[0]) showMissionDef(missionState.defs[0].id)
  else showNewMissionEditor()
}
async function refreshMissions() {
  ;[missionState.defs, missionState.runs] = await Promise.all([window.hub.missions(), window.hub.missionRuns()])
  const defBox = $('#missionDefList'); defBox.innerHTML = ''
  if (!missionState.defs.length) defBox.appendChild(el('div', 'muted small-print', 'No missions yet.'))
  for (const d of missionState.defs) {
    const b = el('button', missionState.selectedDef === d.id && !missionState.selectedRunId ? 'on' : '', `<span>${esc(d.name)}</span><span class="mission-badge">${d.steps}</span>`)
    b.onclick = () => { missionState.selectedDef = d.id; missionState.selectedRunId = null; refreshMissions(); showMissionDef(d.id) }
    defBox.appendChild(b)
  }
  const runBox = $('#missionRunList'); runBox.innerHTML = ''
  if (!missionState.runs.length) runBox.appendChild(el('div', 'muted small-print', 'No runs yet.'))
  for (const r of missionState.runs.slice(0, 20)) {
    const b = el('button', missionState.selectedRunId === r.id ? 'on' : '', `<span>${esc(r.missionName || r.missionId)}</span><span class="mission-badge ${esc(r.status)}">${esc(r.status)}</span>`)
    b.onclick = () => { missionState.selectedRunId = r.id; refreshMissions(); showMissionRun(r.id) }
    runBox.appendChild(b)
  }
}
async function showMissionDef(id) {
  const body = $('#missionsBody'); body.innerHTML = '<div class="muted small-print">Loading workflow...</div>'
  const [def, templates] = await Promise.all([window.hub.getMission(id), window.hub.listTemplates()])
  if (!def) { body.innerHTML = '<p class="muted">Mission not found.</p>'; return }
  const projOpts = '<option value="">No project (uses app defaults)</option>' + state.projects.map(p => `<option value="${esc(p.id)}">${esc(p.name)}${p.privacyPolicy === 'local-only' ? ' [Local only]' : ''}</option>`).join('')
  const tplOpts = '<option value="">None (draft standalone)</option>' + templates.map(t => `<option value="${esc(t.id)}">${esc(t.name)} (${esc(t.format)}${t.metadata?.placeholders?.length ? ` · ${t.metadata.placeholders.length} fields` : ''})</option>`).join('')
  body.innerHTML = `<div class="lm-head"><h3>${esc(def.name || id)}</h3><div>${def.domain ? `<span class="mission-badge">${esc(def.domain)}</span> ` : ''}${def.privacyLock === 'local-only' ? '<span class="mission-badge completed">local-only lock</span>' : ''}</div></div>
    <p class="muted small-print">${esc(def.description || 'Multi-step agent workflow.')}</p>
    <label class="field"><span>Project workspace (inherits folder, permissions, privacy policy, and budget)</span><select id="msProject">${projOpts}</select></label>
    ${def.supportsTemplate ? `<label class="field"><span>Document template (optional — Quorum inspects placeholders at 0 tokens)</span><select id="msTemplate">${tplOpts}</select></label>` : ''}
    <label class="field"><span>Describe what you want to build or analyze</span><textarea id="msInput" rows="4" placeholder="Enter study facts, protocol objectives, dataset goal, or semester syllabus updates..."></textarea></label>
    <div class="row"><button class="btn primary" id="msRunBtn">Start guided workflow</button><button class="btn" id="msEditBtn">Edit JSON</button></div>
    <h4>Steps (${def.steps.length})</h4>
    ${def.steps.map((s, idx) => `<div class="mission-card"><h4>${idx + 1}. ${esc(s.name || `Step ${idx + 1}`)}${s.type === 'template_inspect' || s.type === 'template_populate' ? ' <span class="mission-badge">deterministic · 0 tokens</span>' : ''}${s.pauseForFeedbackAfter ? ' <span class="mission-badge needs-feedback">Asks for feedback</span>' : ''}${s.requireApproval ? ' <span class="mission-badge needs-approval">Human approval gate</span>' : ''}</h4>
      <div class="lm-tags"><span>agent: ${esc(s.agent || 'orchestrator')}</span><span>model: ${esc(s.type && s.type !== 'model' ? 'deterministic' : (s.model || s.modelId || 'auto'))}</span>${s.outputKey ? `<span>output: {{${esc(s.outputKey)}}}</span>` : ''}</div>
      <p class="muted small-print">${esc((s.prompt || s.instruction || (s.type === 'template_inspect' ? 'Scans template placeholders deterministically.' : s.type === 'template_populate' ? 'Populates template while preserving formatting and verifies 0 unresolved fields.' : '')).slice(0, 260))}</p></div>`).join('')}`
  if (state.chat?.projectId) $('#msProject').value = state.chat.projectId
  $('#msEditBtn').onclick = () => showNewMissionEditor(id, def)
  $('#msRunBtn').onclick = async () => {
    const input = $('#msInput').value.trim(), projectId = $('#msProject').value || null, templateId = $('#msTemplate')?.value || null
    const btn = $('#msRunBtn'); btn.disabled = true; btn.textContent = 'Running...'
    try {
      const res = await window.hub.runMission(id, input, projectId, templateId)
      missionState.selectedRunId = res.runId
      await refreshMissions()
      showMissionRun(res.runId)
    } catch (e) {
      toast(errText(e), 7000)
      await refreshMissions()
      if (missionState.runs[0]) { missionState.selectedRunId = missionState.runs[0].id; showMissionRun(missionState.runs[0].id) }
    } finally { btn.disabled = false; btn.textContent = 'Start guided workflow' }
  }
}
async function showMissionRun(runId) {
  const body = $('#missionsBody')
  const run = await window.hub.missionRun(runId)
  if (!run) { body.innerHTML = '<p class="muted">Run not found.</p>'; return }
  const proj = projectById(run.projectId)
  const localLocked = run.privacyLock === 'local-only' || proj?.privacyPolicy === 'local-only'
  const fb = run.pendingFeedback
  body.innerHTML = `<div class="lm-head"><h3>${esc(run.missionName || run.missionId)}</h3><span class="mission-badge ${esc(run.status)}">${esc(run.status)}</span></div>
    <p class="muted small-print">Run ${esc(run.id.slice(0, 12))}${proj ? ` · Project: ${esc(proj.name)}` : ''}${localLocked ? ' · Local-only locked' : ''} · Updated ${new Date(run.updatedAt).toLocaleString()}</p>
    ${run.error ? `<div class="error">${esc(run.error)}</div>` : ''}
    <div id="msRunActions" class="row"></div>
    ${run.status === 'needs-feedback' && fb ? `<div class="feedback-box">
      <h4>Feedback requested · Step ${fb.stepNumber}: ${esc(fb.stepName)}</h4>
      <p class="small-print">${esc(fb.prompt || '')}</p>
      ${fb.draftPreview ? `<details open><summary>Proposed outline / clarifying questions</summary><div class="mission-stream">${esc(fb.draftPreview)}</div></details>` : ''}
      ${(fb.fields || []).length ? `<div id="msFbFields">${fb.fields.map(f => `<label class="field"><span><code>{{${esc(f.key)}}}</code>${f.required ? ' *' : ''}</span><input data-ms-field="${esc(f.key)}" value="${esc(f.value || '')}" placeholder="Value for ${esc(f.key)}"></label>`).join('')}</div>` : ''}
      <label class="field"><span>Your answers, edits, or instructions for the next step</span><textarea id="msFbText" rows="4" placeholder="Answer the questions above or tell Quorum what to adjust..."></textarea></label>
      ${fb.canEscalate && !localLocked ? '<label class="check-row"><input type="checkbox" id="msFbEscalate"> Escalate ONLY the next step to a cloud model (automatically returns to free local afterward)</label>' : ''}
      <div class="row"><button class="btn primary" id="msSubmitFbBtn">Submit feedback &amp; continue</button></div>
    </div>` : ''}
    ${run.status === 'needs-approval' && run.pendingApproval ? `<div class="approval-box"><b>Human approval required before Step ${run.pendingApproval.stepNumber}: ${esc(run.pendingApproval.stepName)}</b><p class="small-print">${esc(run.pendingApproval.reason)}</p>${run.pendingApproval.canEscalate && !localLocked ? '<label class="check-row"><input type="checkbox" id="msApproveEscalate"> Escalate ONLY this step to a cloud model (returns to local afterward)</label>' : ''}<button class="btn primary" id="msApproveBtn">Approve &amp; continue</button></div>` : ''}
    ${run.status === 'running' ? `<h4>Live output</h4><pre class="mission-stream" data-mission-stream="${esc(run.id)}">${esc(missionState.liveStream[run.id] || 'Waiting for model output...')}</pre>` : ''}
    <h4>Completed steps (${(run.history || []).length})</h4>
    <div id="msRunSteps"></div>`
  const act = $('#msRunActions')
  if (run.status === 'running') {
    const cancel = el('button', 'btn danger', 'Pause / stop run')
    cancel.onclick = async () => { await window.hub.cancelMission(run.id); toast('Pause requested') }
    act.appendChild(cancel)
  } else if (['paused', 'failed'].includes(run.status)) {
    const resume = el('button', 'btn primary', 'Resume run')
    resume.onclick = async () => {
      resume.disabled = true
      try { await window.hub.resumeMission(run.id); await refreshMissions(); showMissionRun(run.id) }
      catch (e) { toast(errText(e), 7000); await refreshMissions(); showMissionRun(run.id) }
    }
    act.appendChild(resume)
  }
  $('#msSubmitFbBtn')?.addEventListener('click', async () => {
    const btn = $('#msSubmitFbBtn'); btn.disabled = true; btn.textContent = 'Continuing...'
    const fields = {}
    body.querySelectorAll('input[data-ms-field]').forEach(inp => { if (inp.value.trim() !== '') fields[inp.dataset.msField] = inp.value })
    try {
      await window.hub.submitMissionFeedback(run.id, {
        feedback: $('#msFbText')?.value || '',
        fields,
        escalateNextStep: !!$('#msFbEscalate')?.checked,
      })
      await refreshMissions(); showMissionRun(run.id)
    } catch (e) { toast(errText(e), 7000); await refreshMissions(); showMissionRun(run.id) }
  })
  $('#msApproveBtn')?.addEventListener('click', async () => {
    try { await window.hub.approveMission(run.id, !!$('#msApproveEscalate')?.checked); await refreshMissions(); showMissionRun(run.id) }
    catch (e) { toast(errText(e), 7000); await refreshMissions(); showMissionRun(run.id) }
  })
  const stepsBox = $('#msRunSteps')
  if (!(run.history || []).length) stepsBox.appendChild(el('p', 'muted small-print', 'No completed steps yet.'))
  for (const h of run.history || []) {
    const card = el('div', 'mission-card')
    const usageTxt = h.model === 'deterministic' ? '0 tokens (deterministic)' : (h.usage?.providerReported ? `${(h.usage.promptTokens || 0) + (h.usage.completionTokens || 0)} reported tokens` : 'usage unmeasured')
    const contractIssues = h.validation?.contract?.issues || []
    card.innerHTML = `<div class="lm-head"><h4>${esc(h.step)}</h4><span class="muted small-print">${esc(h.agent || 'orchestrator')} · ${esc(h.model)}</span></div>
      ${h.modelReason ? `<p class="muted small-print">Routing: ${esc(h.modelReason)}</p>` : ''}
      <div class="lm-tags"><span>${esc(usageTxt)}</span>${h.validation?.usedCloud ? '<span>cloud step</span>' : ''}${h.validation?.deescalatedFromCloud ? '<span>returned to local</span>' : ''}${h.validation?.privacyPolicy ? `<span>privacy: ${esc(h.validation.privacyPolicy)}</span>` : ''}${h.validation?.contract?.humanApprovalRequired ? '<span>human review required</span>' : ''}${contractIssues.length ? `<span style="color:var(--danger)">contract warnings: ${contractIssues.length}</span>` : ''}</div>
      ${contractIssues.length ? `<p class="small-print" style="color:var(--danger)">${esc(contractIssues.join(' '))}</p>` : ''}
      <details><summary>Step output (${(h.output || '').length.toLocaleString()} chars)</summary><pre class="mission-stream">${esc(h.output || '')}</pre></details>`
    const arts = h.verifiedArtifacts || (h.artifacts || []).map(p => ({ path: p, exists: true }))
    if (arts.length) {
      const chips = el('div', 'out-files')
      for (const a of arts) {
        const chip = el('span', 'file-chip out', `${ICON.file}<span title="${esc(a.path)}">${esc(baseName(a.path))}${a.sha256 ? ` (${esc(a.sha256.slice(0, 8))})` : ''}</span>`)
        const o = el('button', '', ICON.open); o.title = 'Open'; o.onclick = () => window.hub.openFile(a.path)
        const f = el('button', '', ICON.folder); f.title = 'Show in folder'; f.onclick = () => window.hub.revealFile(a.path)
        chip.append(o, f); chips.appendChild(chip)
      }
      card.appendChild(chips)
    }
    stepsBox.appendChild(card)
  }
}

// ---------- Split-Pane Collaborative Workbench ----------
const wbState = { open: false, folder: null, cwd: '', chatCwd: '', files: [], attached: [], active: null, dirty: false, running: false, csvRaw: false, xlsxSheet: 0, xlsxEdits: new Map(), pdfTextMode: false, pdfTextCache: null, diffMode: false, statsMode: false, docxMode: 'replace' }
const wbCtx = () => ({ chatId: state.chat?.id || null, projectId: state.chat?.projectId || state.newProjectId || null, folder: wbState.folder || null })

async function toggleWorkbench(force = null) {
  wbState.open = force === null ? !wbState.open : !!force
  $('#workbenchPane').classList.toggle('hidden', !wbState.open)
  $('#splitDivider').classList.toggle('hidden', !wbState.open)
  $('#workbenchBtn').classList.toggle('on', wbState.open)
  if (wbState.open) await refreshWorkbenchList()
}

async function openInWorkbench(filePath) {
  await toggleWorkbench(true)
  try {
    const doc = await window.hub.workbenchOpenPath({ ...wbCtx(), file: filePath })
    wbState.active = doc
    wbState.dirty = false
    wbState.xlsxSheet = 0
    wbState.pdfTextMode = false
    wbState.pdfTextCache = null
    $('#wbBanner').classList.add('hidden')
    await refreshWorkbenchList(true)
    renderWorkbench()
  } catch (e) { toast(errText(e), 6000) }
}

async function refreshWorkbenchList(keepSelection = true) {
  try {
    const res = await window.hub.workbenchList(wbCtx())
    wbState.cwd = res.cwd || ''
    wbState.chatCwd = res.chatCwd || ''
    wbState.files = res.files || []
    // Merge chat attachments/outputs with currently staged composer files and the active external file.
    const extraSeen = new Map()
    for (const a of res.attached || []) extraSeen.set(a.path.toLowerCase(), a)
    for (const p of state.files || []) {
      if (!extraSeen.has(p.toLowerCase())) extraSeen.set(p.toLowerCase(), { path: p, rel: baseName(p), name: baseName(p), attached: true })
    }
    if (wbState.active && !wbState.files.some(f => f.path.toLowerCase() === wbState.active.path.toLowerCase()) && !extraSeen.has(wbState.active.path.toLowerCase())) {
      extraSeen.set(wbState.active.path.toLowerCase(), { path: wbState.active.path, rel: wbState.active.name, name: wbState.active.name, attached: true })
    }
    wbState.attached = [...extraSeen.values()]

    const differentFolder = !!(wbState.folder && wbState.chatCwd && wbState.cwd.toLowerCase() !== wbState.chatCwd.toLowerCase())
    $('#wbFolderPath').textContent = wbState.cwd || ''
    $('#wbFolderPath').title = wbState.cwd || ''
    $('#wbSyncChatCwd').classList.toggle('hidden', !differentFolder)
    $('#wbResetFolder').classList.toggle('hidden', !wbState.folder)

    const sel = $('#wbFileSelect')
    const prev = keepSelection ? (wbState.active?.path || sel.value) : ''
    const groups = [
      ['code', 'Code & Scripts'],
      ['csv', 'CSV / TSV Data'],
      ['xlsx', 'Excel Workbooks'],
      ['docx', 'Word Documents'],
      ['pptx', 'Slide Decks'],
      ['pdf', 'PDF Documents'],
      ['image', 'Figures & Images'],
    ]
    const totalCount = wbState.files.length + wbState.attached.length
    let html = `<option value="">${totalCount ? `Select a file (${totalCount})...` : 'Click Open... or Folder... to view any file'}</option>`
    if (wbState.attached.length) {
      html += `<optgroup label="Attached & Open Files">${wbState.attached.map(f => `<option value="${esc(f.path)}">${esc(f.name)} (${esc(baseName(f.path.replace(/[\\/][^\\/]+$/, '')))})</option>`).join('')}</optgroup>`
    }
    for (const [kind, label] of groups) {
      const subset = wbState.files.filter(f => f.kind === kind)
      if (!subset.length) continue
      html += `<optgroup label="${label}">${subset.map(f => `<option value="${esc(f.path)}">${esc(f.rel)}</option>`).join('')}</optgroup>`
    }
    sel.innerHTML = html
    const allPaths = [...wbState.attached.map(f => f.path), ...wbState.files.map(f => f.path)]
    if (prev && allPaths.includes(prev)) sel.value = prev
  } catch (e) { toast(errText(e), 5000) }
}

async function loadWorkbenchFile(filePath, { silent = false } = {}) {
  if (!filePath) return
  try {
    const doc = await window.hub.workbenchRead({ ...wbCtx(), file: filePath })
    wbState.active = doc
    wbState.dirty = false
    wbState.xlsxSheet = 0
    wbState.xlsxEdits = new Map()
    wbState.pdfTextMode = false
    wbState.pdfTextCache = null
    wbState.diffMode = false
    wbState.statsMode = false
    $('#wbBanner').classList.add('hidden')
    await refreshWorkbenchList(true)
    renderWorkbench()
    if (!silent) $('#wbOutput').classList.add('hidden')
  } catch (e) { toast(errText(e), 6000) }
}

function buildHistogramSvg(col) {
  const vals = col.values || []
  if (vals.length < 2 || col.min === col.max) return ''
  const bins = Math.min(12, Math.max(4, Math.round(Math.sqrt(vals.length))))
  const counts = new Array(bins).fill(0)
  const span = (col.max - col.min) || 1
  for (const v of vals) {
    const idx = Math.min(bins - 1, Math.floor(((v - col.min) / span) * bins))
    counts[idx]++
  }
  const maxC = Math.max(...counts, 1)
  const W = 440, H = 140, padL = 34, padB = 24, padT = 14, padR = 12
  const plotW = W - padL - padR, plotH = H - padT - padB
  const bw = plotW / bins
  const bars = counts.map((c, i) => {
    const bh = (c / maxC) * plotH
    const x = padL + i * bw + 1
    const y = padT + (plotH - bh)
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(2, bw - 2).toFixed(1)}" height="${bh.toFixed(1)}" fill="var(--accent)" opacity="0.82"><title>${c}</title></rect>`
  }).join('')
  return `<svg class="wb-plot-svg" viewBox="0 0 ${W} ${H}">
    ${bars}
    <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="var(--line)"/>
    <text x="${padL}" y="${H - 6}" fill="var(--muted)" font-size="10">${col.min}</text>
    <text x="${W - padR}" y="${H - 6}" fill="var(--muted)" font-size="10" text-anchor="end">${col.max}</text>
    <text x="${padL + plotW / 2}" y="${H - 6}" fill="var(--text)" font-size="10.5" text-anchor="middle">${esc(col.name)} (n=${col.n}, mean=${col.mean}, SD=${col.sd})</text>
  </svg>`
}

async function renderTableStatsPanel(container, headers, rows) {
  const box = el('div', 'wb-stats-box', '<span class="muted small-print">Computing summary statistics...</span>')
  container.appendChild(box)
  try {
    const st = await window.hub.workbenchTableStats({ headers, rows })
    const numCols = (st.columns || []).filter(c => c.type === 'numeric')
    box.innerHTML = `<div class="lm-head"><b>Deterministic Summary (${st.rowCount} preview rows)</b></div>
      <table class="usage"><thead><tr><th>Column</th><th>Type</th><th>n (missing)</th><th>Mean ± SD / Unique</th><th>Median (IQR) [Min–Max]</th></tr></thead>
      <tbody>${(st.columns || []).map(c => c.type === 'numeric'
        ? `<tr><td>${esc(c.name)}</td><td>numeric</td><td>${c.n} (${c.missing})</td><td>${c.mean} ± ${c.sd}</td><td>${c.median} (${c.iqr}) [${c.min}–${c.max}]</td></tr>`
        : `<tr><td>${esc(c.name)}</td><td>text</td><td>${c.n} (${c.missing})</td><td>${c.unique} unique</td><td>${esc((c.top || []).slice(0, 3).map(t => `${t.value} (${t.count})`).join(', '))}</td></tr>`).join('')}</tbody></table>`
    if (numCols.length) {
      const plotWrap = el('div', '')
      const sel = document.createElement('select')
      sel.style.marginBottom = '6px'
      sel.innerHTML = numCols.map((c, i) => `<option value="${i}">${esc(c.name)}</option>`).join('')
      const svgHolder = el('div', '', buildHistogramSvg(numCols[0]))
      sel.onchange = () => { svgHolder.innerHTML = buildHistogramSvg(numCols[Number(sel.value)] || numCols[0]) }
      plotWrap.append(sel, svgHolder)
      box.appendChild(plotWrap)
    }
  } catch (e) { box.innerHTML = `<span class="error">${esc(errText(e))}</span>` }
}

async function renderWorkbenchDiffPanel(body, doc) {
  body.innerHTML = '<div class="wb-empty muted small-print">Loading diff against latest backup...</div>'
  try {
    const d = await window.hub.workbenchDiff({ ...wbCtx(), file: doc.path })
    body.innerHTML = ''
    if (!d.hasBackup) {
      body.appendChild(el('div', 'wb-empty muted small-print', 'No backup snapshots exist yet for this file. Save an edit or let an agent modify it to inspect diffs.'))
      return
    }
    const bar = el('div', 'wb-docx-edit')
    bar.innerHTML = `<div class="row"><span class="small-print"><b>Diff vs backup</b> (+${d.added} / -${d.removed} lines)</span><span class="spacer"></span><button class="btn primary" id="wbDiffAccept">Accept current</button><button class="btn danger" id="wbDiffRevert">Revert to backup</button></div>`
    bar.querySelector('#wbDiffAccept').onclick = () => { wbState.diffMode = false; renderWorkbench(); toast('Kept current version') }
    bar.querySelector('#wbDiffRevert').onclick = async () => {
      try {
        const res = await window.hub.workbenchRevert({ ...wbCtx(), file: doc.path, backupPath: d.backup.path })
        wbState.active = res.doc; wbState.dirty = false; wbState.diffMode = false
        renderWorkbench()
        toast('Reverted file to backup (pre-revert snapshot saved)')
      } catch (e) { toast(errText(e), 6000) }
    }
    const pre = el('div', 'wb-diff')
    pre.innerHTML = (d.diff || []).map(op => {
      const cls = op.type === 'add' ? 'diff-add' : op.type === 'del' ? 'diff-del' : 'diff-same'
      const prefix = op.type === 'add' ? '+ ' : op.type === 'del' ? '- ' : '  '
      return `<span class="${cls}">${esc(prefix + (op.line ?? ''))}</span>`
    }).join('')
    body.append(bar, pre)
  } catch (e) { body.innerHTML = `<div class="wb-empty error">${esc(errText(e))}</div>` }
}

function sendWorkbenchPrompt(promptText) {
  const inp = $('#input')
  inp.value = promptText
  autosize()
  inp.focus()
}

function renderWorkbench() {
  const doc = wbState.active
  const tb = $('#wbToolbar'), body = $('#wbBody')
  if (!doc) {
    tb.classList.add('hidden')
    body.innerHTML = '<div class="wb-empty muted small-print">Select a script (.py, .R, .js), spreadsheet (.csv, .xlsx), Word doc (.docx), slide deck (.pptx), or figure from your workspace above — or click <b>+ New</b> to create one.<br><br>Both you and the chat agent can edit the open file collaboratively.</div>'
    return
  }
  tb.classList.remove('hidden'); tb.innerHTML = ''; body.innerHTML = ''
  const metaBadge = el('span', 'muted small-print', `${esc(doc.rel)} · ${(doc.bytes / 1024).toFixed(1)} KB`)
  const dirtyBadge = el('span', 'wb-dirty' + (wbState.dirty ? '' : ' hidden'), '● Unsaved')

  if (doc.kind === 'code') {
    const saveBtn = el('button', 'btn primary', 'Save (Ctrl+S)')
    saveBtn.onclick = () => saveActiveWorkbenchCode()
    tb.append(saveBtn)
    if (['.py', '.r'].includes(doc.ext)) {
      const runBtn = el('button', 'btn', wbState.running ? 'Cancel run' : 'Run in .venv')
      runBtn.onclick = () => (wbState.running ? window.hub.workbenchCancelScript(wbCtx()) : runActiveWorkbenchScript())
      tb.append(runBtn)
    }
    if (doc.backupsCount > 0 || wbState.diffMode) {
      const diffBtn = el('button', 'btn' + (wbState.diffMode ? ' primary' : ''), wbState.diffMode ? 'Editor' : `Diff (${doc.backupsCount || 1})`)
      diffBtn.onclick = () => { wbState.diffMode = !wbState.diffMode; renderWorkbench() }
      tb.append(diffBtn)
    }
    const askBtn = el('button', 'btn', 'Ask chat')
    askBtn.onclick = () => sendWorkbenchPrompt(`Review ${doc.rel} and suggest improvements or fix any issues: `)
    tb.append(askBtn, dirtyBadge, el('span', 'spacer'), metaBadge)
    if (wbState.diffMode) { void renderWorkbenchDiffPanel(body, doc); return }

    const ta = el('textarea', 'wb-editor')
    ta.id = 'wbCodeEditor'
    ta.spellcheck = false
    ta.value = doc.content || ''
    ta.oninput = () => { wbState.dirty = ta.value !== doc.content; dirtyBadge.classList.toggle('hidden', !wbState.dirty) }
    ta.onkeydown = e => {
      if (e.key === 'Tab') {
        e.preventDefault()
        const s = ta.selectionStart, end = ta.selectionEnd
        ta.value = ta.value.slice(0, s) + '  ' + ta.value.slice(end)
        ta.selectionStart = ta.selectionEnd = s + 2
        ta.dispatchEvent(new Event('input'))
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        saveActiveWorkbenchCode()
      }
    }
    body.appendChild(ta)
    return
  }

  if (doc.kind === 'csv') {
    const saveBtn = el('button', 'btn primary', 'Save CSV')
    const toggleBtn = el('button', 'btn', wbState.csvRaw ? 'Table view' : 'Raw CSV')
    toggleBtn.onclick = () => { wbState.csvRaw = !wbState.csvRaw; wbState.diffMode = false; renderWorkbench() }
    const statsBtn = el('button', 'btn' + (wbState.statsMode ? ' primary' : ''), 'Stats & Plot')
    statsBtn.onclick = () => { wbState.statsMode = !wbState.statsMode; renderWorkbench() }
    const askBtn = el('button', 'btn', 'Analyze in chat')
    askBtn.onclick = () => sendWorkbenchPrompt(`Inspect ${doc.rel} (${doc.totalRows} rows; columns: ${(doc.headers || []).join(', ')}) and write a Python analysis script for: `)
    tb.append(saveBtn, toggleBtn, statsBtn)
    if (doc.backupsCount > 0 || wbState.diffMode) {
      const diffBtn = el('button', 'btn' + (wbState.diffMode ? ' primary' : ''), wbState.diffMode ? 'Table' : `Diff (${doc.backupsCount || 1})`)
      diffBtn.onclick = () => { wbState.diffMode = !wbState.diffMode; renderWorkbench() }
      tb.append(diffBtn)
    }
    tb.append(askBtn, dirtyBadge, el('span', 'spacer'), el('span', 'muted small-print', `${doc.totalRows} rows × ${(doc.headers || []).length} cols${doc.truncated ? ' (preview capped)' : ''}`))
    if (wbState.diffMode) { void renderWorkbenchDiffPanel(body, doc); return }
    if (wbState.statsMode) void renderTableStatsPanel(body, doc.headers || [], doc.rows || [])
    if (wbState.csvRaw) {
      const ta = el('textarea', 'wb-editor'); ta.id = 'wbCodeEditor'; ta.spellcheck = false; ta.value = doc.content || ''
      ta.oninput = () => { wbState.dirty = ta.value !== doc.content; dirtyBadge.classList.toggle('hidden', !wbState.dirty) }
      saveBtn.onclick = () => saveActiveWorkbenchCode()
      body.appendChild(ta)
    } else {
      const wrap = el('div', 'wb-table-wrap')
      const tbl = el('table', 'wb-table')
      const thead = el('thead', '', `<tr>${(doc.headers || []).map(h => `<th>${esc(h)}</th>`).join('')}</tr>`)
      const tbody = el('tbody')
      ;(doc.rows || []).forEach(r => {
        const tr = document.createElement('tr')
        for (let c = 0; c < (doc.headers || []).length; c++) {
          const td = document.createElement('td')
          td.contentEditable = !doc.truncated ? 'true' : 'false'
          td.textContent = r[c] ?? ''
          td.oninput = () => { wbState.dirty = true; dirtyBadge.classList.remove('hidden') }
          tr.appendChild(td)
        }
        tbody.appendChild(tr)
      })
      tbl.append(thead, tbody); wrap.appendChild(tbl); body.appendChild(wrap)
      saveBtn.onclick = async () => {
        if (doc.truncated) { toast('Switch to Raw CSV view to edit files with > 250 rows'); return }
        const delim = doc.delimiter || ','
        const quote = v => (v.includes(delim) || /["\r\n]/.test(v)) ? `"${v.replace(/"/g, '""')}"` : v
        const outRows = [doc.headers || []]
        tbody.querySelectorAll('tr').forEach(tr => outRows.push([...tr.querySelectorAll('td')].map(td => td.textContent)))
        await saveWorkbenchRaw(outRows.map(r => r.map(quote).join(delim)).join('\r\n') + '\r\n')
      }
    }
    return
  }

  if (doc.kind === 'xlsx') {
    const sheets = doc.sheets || []
    const cur = sheets[wbState.xlsxSheet] || sheets[0]
    const saveBtn = el('button', 'btn primary', 'Save Excel')
    saveBtn.onclick = async () => {
      if (!wbState.xlsxEdits.size) { toast('No Excel cell changes to save'); return }
      const updates = [...wbState.xlsxEdits.entries()].map(([k, value]) => {
        const [row, col] = k.split(':').map(Number)
        return { row, col, value }
      })
      try {
        const res = await window.hub.workbenchSaveXlsx({ ...wbCtx(), file: doc.path, sheetIndex: wbState.xlsxSheet, cellUpdates: updates })
        wbState.active = res.doc; wbState.xlsxEdits = new Map(); wbState.dirty = false
        toast(`Saved ${res.updatedCells} cell(s) to ${doc.name} (backup created)`)
        renderWorkbench()
      } catch (e) { toast(errText(e), 6000) }
    }
    const statsBtn = el('button', 'btn' + (wbState.statsMode ? ' primary' : ''), 'Stats & Plot')
    statsBtn.onclick = () => { wbState.statsMode = !wbState.statsMode; renderWorkbench() }
    const askBtn = el('button', 'btn', 'Analyze sheet in chat')
    askBtn.onclick = () => sendWorkbenchPrompt(`Analyze sheet "${cur?.name || 'Sheet1'}" in ${doc.rel} (${cur?.totalRows || 0} rows; header row: ${(cur?.rows?.[0] || []).slice(0, 12).join(', ')}) using Python: `)
    const openBtn = el('button', 'btn', 'Open in Excel')
    openBtn.onclick = () => window.hub.openFile(doc.path)
    tb.append(saveBtn, statsBtn, askBtn, openBtn, dirtyBadge, el('span', 'spacer'), metaBadge)
    if (sheets.length > 1) {
      const tabs = el('div', 'wb-tabs')
      sheets.forEach((sh, idx) => {
        const b = el('button', idx === wbState.xlsxSheet ? 'on' : '', `${esc(sh.name)} (${sh.totalRows})`)
        b.onclick = () => { wbState.xlsxSheet = idx; wbState.xlsxEdits = new Map(); wbState.dirty = false; renderWorkbench() }
        tabs.appendChild(b)
      })
      body.appendChild(tabs)
    }
    if (!cur || !cur.rows.length) { body.appendChild(el('div', 'wb-empty muted small-print', 'This worksheet is empty.')); return }
    if (wbState.statsMode) void renderTableStatsPanel(body, cur.rows[0] || [], cur.rows.slice(1))
    const wrap = el('div', 'wb-table-wrap')
    const tbl = el('table', 'wb-table')
    const thead = document.createElement('thead')
    const htr = document.createElement('tr')
    cur.rows[0].forEach((h, ci) => {
      const th = document.createElement('th')
      th.contentEditable = 'true'
      th.textContent = h || `Col ${ci + 1}`
      th.oninput = () => { wbState.xlsxEdits.set(`0:${ci}`, th.textContent); wbState.dirty = true; dirtyBadge.classList.remove('hidden') }
      htr.appendChild(th)
    })
    thead.appendChild(htr)
    const tbody = document.createElement('tbody')
    cur.rows.slice(1).forEach((r, ri) => {
      const tr = document.createElement('tr')
      r.forEach((v, ci) => {
        const td = document.createElement('td')
        td.contentEditable = 'true'
        td.textContent = v ?? ''
        td.oninput = () => { wbState.xlsxEdits.set(`${ri + 1}:${ci}`, td.textContent); wbState.dirty = true; dirtyBadge.classList.remove('hidden') }
        tr.appendChild(td)
      })
      tbody.appendChild(tr)
    })
    tbl.append(thead, tbody); wrap.appendChild(tbl); body.appendChild(wrap)
    return
  }

  if (doc.kind === 'docx') {
    const askBtn = el('button', 'btn', 'Edit with chat')
    askBtn.onclick = () => sendWorkbenchPrompt(`Review ${doc.rel} and apply native Word Track Changes (redline_word_document) or margin comments (comment_word_document) for: `)
    const openBtn = el('button', 'btn', 'Open in Word')
    openBtn.onclick = () => window.hub.openFile(doc.path)
    tb.append(askBtn, openBtn)
    if (doc.backupsCount > 0 || wbState.diffMode) {
      const diffBtn = el('button', 'btn' + (wbState.diffMode ? ' primary' : ''), wbState.diffMode ? 'Document' : `Diff (${doc.backupsCount || 1})`)
      diffBtn.onclick = () => { wbState.diffMode = !wbState.diffMode; renderWorkbench() }
      tb.append(diffBtn)
    }
    tb.append(el('span', 'spacer'), metaBadge)
    if (wbState.diffMode) { void renderWorkbenchDiffPanel(body, doc); return }

    const editBox = el('div', 'wb-docx-edit')
    const modeTabs = el('div', 'wb-tabs')
    modeTabs.style.padding = '0'
    modeTabs.style.border = '0'
    for (const [mKey, mLabel] of [['replace', 'Replace'], ['redline', 'Track Changes'], ['comment', 'Margin Comment']]) {
      const b = el('button', wbState.docxMode === mKey ? 'on' : '', mLabel)
      b.onclick = () => { wbState.docxMode = mKey; renderWorkbench() }
      modeTabs.appendChild(b)
    }
    editBox.appendChild(modeTabs)
    if (wbState.docxMode === 'comment') {
      const row = el('div', 'row', '<input id="wbDocxFind" placeholder="Exact anchor text in document"><input id="wbDocxRep" placeholder="Review comment text"><button class="btn primary" id="wbDocxApply">Add comment</button>')
      editBox.appendChild(row)
    } else if (wbState.docxMode === 'redline') {
      const row = el('div', 'row', '<input id="wbDocxFind" placeholder="Text to strike (<w:del>)"><input id="wbDocxRep" placeholder="Tracked insertion (<w:ins>)"><button class="btn primary" id="wbDocxApply">Apply redline</button>')
      editBox.appendChild(row)
    } else {
      const row = el('div', 'row', '<input id="wbDocxFind" placeholder="Exact text to find in Word doc"><input id="wbDocxRep" placeholder="Replacement text"><button class="btn primary" id="wbDocxApply">Replace</button>')
      editBox.appendChild(row)
    }
    if (doc.placeholders?.length) {
      const phRow = el('div', 'small-print muted', `Placeholders found: ${doc.placeholders.map(p => `<code>{{${esc(p)}}}</code>`).join(' ')}`)
      editBox.appendChild(phRow)
    }
    body.appendChild(editBox)
    editBox.querySelector('#wbDocxApply').onclick = async () => {
      const find = editBox.querySelector('#wbDocxFind').value, replace = editBox.querySelector('#wbDocxRep').value
      if (!find) { toast('Enter exact target text from the Word document'); return }
      try {
        let res
        if (wbState.docxMode === 'redline') {
          res = await window.hub.workbenchRedlineDocx({ ...wbCtx(), file: doc.path, edits: [{ find, replace }] })
          toast('Applied Word Track Changes redline (backup saved)')
        } else if (wbState.docxMode === 'comment') {
          if (!replace.trim()) { toast('Enter comment text'); return }
          res = await window.hub.workbenchCommentDocx({ ...wbCtx(), file: doc.path, comments: [{ anchor: find, text: replace.trim() }] })
          toast('Added native Word margin comment (backup saved)')
        } else {
          res = await window.hub.workbenchEditDocx({ ...wbCtx(), file: doc.path, replacements: [{ find, replace }] })
          toast('Updated Word document (formatting preserved, backup saved)')
        }
        wbState.active = res.doc
        renderWorkbench()
      } catch (e) { toast(errText(e), 6000) }
    }

    const ann = doc.annotations
    if (ann && (ann.insertions?.length || ann.deletions?.length || ann.comments?.length)) {
      const annBox = el('div', 'wb-ann-box')
      const parts = []
      if (ann.deletions?.length || ann.insertions?.length) {
        parts.push(`<b>Track Changes:</b> ${ann.deletions.map(d => `<span class="wb-ann-del">${esc(d.text)}</span>`).join(' ')} ${ann.insertions.map(i => `<span class="wb-ann-ins">${esc(i.text)}</span>`).join(' ')}`)
      }
      if (ann.comments?.length) {
        parts.push(`<b>Comments (${ann.comments.length}):</b> ` + ann.comments.map(c => `<em>${esc(c.author || 'Reviewer')}:</em> ${esc(c.text)}`).join(' · '))
      }
      annBox.innerHTML = parts.join('<br>')
      body.appendChild(annBox)
    }

    const preview = el('div', 'wb-doc')
    const hlPh = s => esc(s).replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, m => `<span class="wb-ph">${m}</span>`)
    for (const blk of doc.blocks || []) {
      if (blk.type === 'heading') {
        const tag = 'h' + Math.min(4, Math.max(1, blk.level || 2))
        preview.appendChild(el(tag, '', hlPh(blk.text)))
      } else if (blk.type === 'table') {
        const t = el('table', 'wb-table')
        t.innerHTML = blk.rows.map((r, ri) => `<tr>${r.map(c => ri === 0 ? `<th>${hlPh(c)}</th>` : `<td>${hlPh(c)}</td>`).join('')}</tr>`).join('')
        preview.appendChild(t)
      } else {
        preview.appendChild(el('p', '', hlPh(blk.text)))
      }
    }
    if (!(doc.blocks || []).length) preview.appendChild(el('p', 'muted small-print', 'Empty Word document.'))
    body.appendChild(preview)
    return
  }

  if (doc.kind === 'pptx') {
    const askBtn = el('button', 'btn', 'Revise deck in chat')
    askBtn.onclick = () => sendWorkbenchPrompt(`Review slide deck ${doc.rel} (${(doc.slides || []).length} slides) and suggest revisions: `)
    const openBtn = el('button', 'btn', 'Open in PowerPoint')
    openBtn.onclick = () => window.hub.openFile(doc.path)
    tb.append(askBtn, openBtn, el('span', 'spacer'), el('span', 'muted small-print', `${(doc.slides || []).length} slides`))
    for (const sl of doc.slides || []) {
      const card = el('div', 'wb-slide-card', `<div class="lm-head"><b>Slide ${sl.number}: ${esc(sl.title)}</b></div>
        ${sl.thumbPath ? `<img src="${fileUrl(sl.thumbPath)}" alt="Slide ${sl.number}" loading="lazy">` : ''}
        ${sl.body.length ? `<ul>${sl.body.map(line => `<li>${esc(line)}</li>`).join('')}</ul>` : ''}
        ${sl.notes ? `<details><summary class="muted small-print">Speaker notes</summary><p class="small-print">${esc(sl.notes)}</p></details>` : ''}`)
      card.querySelector('img')?.addEventListener('click', e => lightbox(e.target.src))
      body.appendChild(card)
    }
    return
  }

  if (doc.kind === 'pdf') {
    const modeBtn = el('button', 'btn', wbState.pdfTextMode ? 'PDF view' : 'Extracted text')
    modeBtn.onclick = async () => {
      wbState.pdfTextMode = !wbState.pdfTextMode
      if (wbState.pdfTextMode && wbState.pdfTextCache === null) {
        body.innerHTML = '<div class="wb-empty muted small-print">Extracting PDF text...</div>'
        try { wbState.pdfTextCache = (await window.hub.workbenchPdfText({ ...wbCtx(), file: doc.path })).text || '(no text extracted)' }
        catch (e) { wbState.pdfTextCache = `Could not extract text: ${errText(e)}` }
      }
      renderWorkbench()
    }
    const attBtn = el('button', 'btn primary', 'Attach to chat')
    attBtn.onclick = () => { if (!state.files.includes(doc.path)) { state.files.push(doc.path); renderComposer(); toast(`Attached ${doc.name}`) } }
    const askBtn = el('button', 'btn', 'Ask chat')
    askBtn.onclick = () => { if (!state.files.includes(doc.path)) { state.files.push(doc.path); renderComposer() }; sendWorkbenchPrompt(`Summarize key findings, numbers, and limitations from ${doc.name}: `) }
    const openBtn = el('button', 'btn', 'Open externally')
    openBtn.onclick = () => window.hub.openFile(doc.path)
    tb.append(modeBtn, attBtn, askBtn, openBtn, el('span', 'spacer'), metaBadge)
    if (wbState.pdfTextMode) {
      const pre = el('textarea', 'wb-editor'); pre.readOnly = true; pre.value = wbState.pdfTextCache || ''
      body.appendChild(pre)
    } else {
      const frame = document.createElement('iframe')
      frame.className = 'wb-pdf'
      frame.src = fileUrl(doc.path)
      frame.title = doc.name
      body.appendChild(frame)
    }
    return
  }

  if (doc.kind === 'image') {
    const attBtn = el('button', 'btn primary', 'Attach to chat')
    attBtn.onclick = () => { if (!state.files.includes(doc.path)) { state.files.push(doc.path); renderComposer(); toast(`Attached ${doc.name}`) } }
    tb.append(attBtn, el('span', 'spacer'), metaBadge)
    const view = el('div', 'wb-img-view', `<img src="${fileUrl(doc.path)}?t=${Math.floor(doc.mtimeMs)}" alt="${esc(doc.name)}"><span class="muted small-print">${esc(doc.rel)}</span>`)
    view.querySelector('img').onclick = e => lightbox(e.target.src)
    body.appendChild(view)
  }
}

async function saveWorkbenchRaw(content, force = false) {
  const doc = wbState.active
  if (!doc) return
  try {
    const res = await window.hub.workbenchSave({ ...wbCtx(), file: doc.path, content, expectedSha256: doc.sha256, force })
    if (res.conflict) {
      const banner = $('#wbBanner')
      banner.classList.remove('hidden')
      banner.innerHTML = '<span>This file was updated on disk (likely by the agent).</span><div class="row"><button class="btn" id="wbReloadDisk">Reload disk</button><button class="btn danger" id="wbForceSave">Overwrite with mine</button></div>'
      banner.querySelector('#wbReloadDisk').onclick = () => loadWorkbenchFile(doc.path)
      banner.querySelector('#wbForceSave').onclick = () => saveWorkbenchRaw(content, true)
      return
    }
    wbState.dirty = false
    await loadWorkbenchFile(doc.path, { silent: true })
    toast(`Saved ${doc.name} (backup created)`)
  } catch (e) { toast(errText(e), 6000) }
}

async function saveActiveWorkbenchCode() {
  const ta = $('#wbCodeEditor')
  if (!ta) return
  await saveWorkbenchRaw(ta.value)
}

async function runActiveWorkbenchScript() {
  const doc = wbState.active
  if (!doc || !['.py', '.r'].includes(doc.ext)) return
  if (wbState.dirty) await saveActiveWorkbenchCode()
  wbState.running = true
  renderWorkbench()
  const out = $('#wbOutput')
  out.classList.remove('hidden')
  out.innerHTML = `<div class="muted small-print">Running ${esc(doc.rel)} inside project environment...</div>`
  try {
    const res = await window.hub.workbenchRunScript({ ...wbCtx(), file: doc.path })
    const imgs = (res.artifacts || []).filter(a => IMG.test(a.path))
    out.innerHTML = `<div class="lm-head"><b>Completed (exit ${res.exitCode}) · ${esc(res.pythonSource || res.runtime)}</b><button class="btn" id="wbSendOut">Send output to chat</button></div>
      ${res.stdout ? `<pre>${esc(res.stdout.slice(-6000))}</pre>` : '<p class="muted small-print">(no stdout)</p>'}
      ${res.stderr ? `<pre style="color:var(--danger)">${esc(res.stderr.slice(-3000))}</pre>` : ''}`
    if (imgs.length) {
      const gal = el('div', 'gallery')
      for (const a of imgs) {
        const fig = el('figure', '', `<img src="${fileUrl(a.path)}?t=${Date.now()}" alt="${esc(baseName(a.path))}"><figcaption>${esc(baseName(a.path))}</figcaption>`)
        fig.querySelector('img').onclick = () => openInWorkbench(a.path)
        gal.appendChild(fig)
      }
      out.appendChild(gal)
    }
    out.querySelector('#wbSendOut').onclick = () => sendWorkbenchPrompt(`Here is the verified output from running ${doc.rel}:\n\`\`\`\n${(res.stdout || res.stderr || '').slice(-4000)}\n\`\`\`\nPlease interpret these results or suggest next steps.`)
    await refreshWorkbenchList()
  } catch (e) {
    const msg = errText(e)
    out.innerHTML = `<div class="lm-head"><b style="color:var(--danger)">Run failed</b><button class="btn primary" id="wbSendErr">Debug in chat</button></div><pre style="color:var(--danger)">${esc(msg)}</pre>`
    out.querySelector('#wbSendErr').onclick = () => sendWorkbenchPrompt(`Running ${doc.rel} failed with this error. Please fix the script directly:\n\`\`\`\n${msg.slice(-3000)}\n\`\`\``)
  } finally {
    wbState.running = false
    renderWorkbench()
  }
}

window.hub.onWorkbenchFileChanged(async ({ path: changedPath }) => {
  if (!wbState.open) return
  await refreshWorkbenchList()
  if (wbState.active && wbState.active.path.toLowerCase() === String(changedPath || '').toLowerCase()) {
    if (!wbState.dirty) {
      await loadWorkbenchFile(wbState.active.path, { silent: true })
      toast(`Workbench updated from agent edit: ${wbState.active.name}`)
    } else {
      const banner = $('#wbBanner')
      banner.classList.remove('hidden')
      banner.innerHTML = '<span>The agent updated this file on disk while you have unsaved edits.</span><div class="row"><button class="btn primary" id="wbReloadAgent">Reload agent version</button><button class="btn" id="wbKeepMine">Keep mine</button></div>'
      banner.querySelector('#wbReloadAgent').onclick = () => loadWorkbenchFile(wbState.active.path)
      banner.querySelector('#wbKeepMine').onclick = () => banner.classList.add('hidden')
    }
  }
})

// ---------- Teaching Suite UI (Local-only Syllabus Reviser & Rubric Grader) ----------
let syllabusFile = null
function showSyllabusReviser() {
  missionState.selectedDef = null; missionState.selectedRunId = null
  const body = $('#missionsBody')
  body.innerHTML = `<div class="lm-head"><h3>Syllabus Reviser (.docx)</h3><span class="mission-badge completed">local-only · formatting preserved</span></div>
    <p class="muted small-print">Scan an existing Word syllabus to detect term names, dates, and policy headings (0 tokens), then apply exact formatting-preserving replacements with a verified backup.</p>
    <div class="row"><input id="sylPath" readonly value="${esc(syllabusFile || '')}" placeholder="Choose a Word .docx syllabus..."><button class="btn" id="sylPickBtn">Choose .docx...</button><button class="btn primary" id="sylScanBtn">Scan syllabus</button></div>
    <div id="sylScanOut"></div>`
  $('#sylPickBtn').onclick = async () => { const f = await window.hub.pickDocx(); if (f) { syllabusFile = f; $('#sylPath').value = f } }
  $('#sylScanBtn').onclick = async () => {
    const file = $('#sylPath').value.trim()
    if (!file) { toast('Choose a .docx syllabus first'); return }
    try {
      const info = await window.hub.scanSyllabus(file)
      const out = $('#sylScanOut')
      out.innerHTML = `<div class="mission-card"><h4>Detected in ${esc(baseName(info.path))} (${info.paragraphCount} paragraphs)</h4>
        <div class="lm-tags">${info.detectedTerms.map(t => `<span>term: ${esc(t)}</span>`).join('') || '<span>no term detected</span>'}${info.detectedDates.length ? `<span>${info.detectedDates.length} dates found</span>` : ''}</div>
        <details><summary>Detected policy headings &amp; preview</summary><pre class="mission-stream">${esc(info.detectedPolicyHeadings.concat(['---'], info.preview.slice(0, 15)).join('\n'))}</pre></details>
      </div>
      <h4>Targeted formatting-preserving replacements</h4>
      <div id="sylPairs"></div>
      <div class="row"><button class="btn" id="sylAddPair">+ Add replacement</button><span class="spacer"></span><button class="btn primary" id="sylApplyBtn">Apply revisions (creates backup)</button></div>
      <div id="sylApplyOut"></div>`
      const pairs = $('#sylPairs')
      const addPair = (find = '', rep = '') => {
        const row = el('div', 'syllabus-pair', `<input class="syl-find" value="${esc(find)}" placeholder="Exact text to replace (e.g. Fall 2025)"><input class="syl-rep" value="${esc(rep)}" placeholder="Replacement text (e.g. Spring 2026)"><button class="icon-btn" title="Remove">${ICON.x}</button>`)
        row.querySelector('button').onclick = () => row.remove()
        pairs.appendChild(row)
      }
      if (info.detectedTerms.length) info.detectedTerms.forEach(t => addPair(t, ''))
      else addPair('', '')
      $('#sylAddPair').onclick = () => addPair('', '')
      $('#sylApplyBtn').onclick = async () => {
        const replacements = [...pairs.querySelectorAll('.syllabus-pair')].map(r => ({ find: r.querySelector('.syl-find').value, replace: r.querySelector('.syl-rep').value })).filter(r => r.find && r.replace)
        if (!replacements.length) { toast('Enter at least one find/replace pair'); return }
        try {
          const res = await window.hub.applySyllabus(file, replacements, [])
          toast('Syllabus updated with verified backup')
          const card = el('div', 'mission-card', `<b>Verified syllabus update</b><br><small class="muted">Backup saved: ${esc(res.backups[0] || '')}</small>`)
          const btns = el('div', 'row')
          const o = el('button', 'btn', 'Open updated DOCX'); o.onclick = () => window.hub.openFile(res.path)
          const f = el('button', 'btn', 'Show in folder'); f.onclick = () => window.hub.revealFile(res.path)
          btns.append(o, f); card.appendChild(btns)
          $('#sylApplyOut').innerHTML = ''; $('#sylApplyOut').appendChild(card)
        } catch (e) { toast(errText(e), 7000) }
      }
    } catch (e) { toast(errText(e), 7000) }
  }
}

window.hub.onTeachingProgress(({ current, total, studentId }) => {
  const elStatus = $('#graderStatus')
  if (elStatus) elStatus.textContent = `Evaluating locally (${current}/${total}): ${studentId}...`
})

function showRubricGrader() {
  missionState.selectedDef = null; missionState.selectedRunId = null
  const locals = realModels().filter(m => m.kind === 'ollama')
  let canvasMeta = null
  const body = $('#missionsBody')
  body.innerHTML = `<div class="lm-head"><h3>Rubric &amp; Canvas Grader</h3><span class="mission-badge completed">strictly local-only · instructor sign-off required</span></div>
    <p class="muted small-print">Student submissions never leave this computer. Quorum evaluates each file (.txt, .md, .docx, .pdf) against your rubric locally, optionally matches students to your exported Canvas Gradebook CSV, lets you review/adjust every score, and exports a Canvas-ready upload CSV + optional Word margin comments.</p>
    <label class="field"><span>Assignment name</span><input id="grName" placeholder="e.g. Lab 3 - Cardiovascular Physiology Report"></label>
    <label class="field"><span>Local student submissions folder</span><div class="row"><input id="grFolder" readonly placeholder="Choose folder containing student files..."><button class="btn" id="grPickFolder">Choose folder...</button></div></label>
    <label class="field"><span>Optional Canvas Gradebook CSV export (for automatic student ID matching &amp; Canvas upload CSV)</span>
      <div class="row"><input id="grCanvasCsv" readonly placeholder="Optional: choose Canvas Gradebook .csv export..."><button class="btn" id="grPickCanvas">Choose Canvas CSV...</button></div></label>
    <label class="field hidden" id="grCanvasColField"><span>Target Canvas assignment column</span><select id="grCanvasCol"></select></label>
    <label class="field"><span>Local Ollama model (cloud models are blocked for student grading)</span><select id="grModel">${locals.map(m => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('') || '<option value="">No local Ollama model installed</option>'}</select></label>
    <label class="field"><span>Rubric (Markdown table, bullets like "- Accuracy (10 pts): ...", or JSON)</span><textarea id="grRubric" rows="6" placeholder="- Physiological accuracy (20 pts): Correctly explains Frank-Starling mechanism and preload.\n- Data interpretation (15 pts): Accurately interprets HR and stroke volume trends.\n- Clarity and citations (5 pts): Clear scientific writing."></textarea></label>
    <div class="row"><button class="btn primary" id="grRunBtn" ${locals.length ? '' : 'disabled'}>Draft local grading packet</button><span class="muted small-print" id="graderStatus"></span></div>
    <div id="grResult"></div>`
  $('#grPickFolder').onclick = async () => { const d = await window.hub.pickFolder(); if (d) $('#grFolder').value = d }
  $('#grPickCanvas').onclick = async () => {
    try {
      const c = await window.hub.pickCanvasCsv()
      if (!c) return
      canvasMeta = c
      $('#grCanvasCsv').value = c.file
      const sel = $('#grCanvasCol')
      sel.innerHTML = c.assignmentColumns.map(col => `<option value="${esc(col)}">${esc(col)}</option>`).join('')
      $('#grCanvasColField').classList.toggle('hidden', !c.assignmentColumns.length)
      toast(`Loaded Canvas gradebook (${c.studentCount} students, ${c.assignmentColumns.length} assignments)`)
    } catch (e) { toast(errText(e), 6000) }
  }
  $('#grRunBtn').onclick = async () => {
    const folder = $('#grFolder').value.trim(), rubricText = $('#grRubric').value.trim(), assignmentName = $('#grName').value.trim() || 'Assignment', modelId = $('#grModel').value
    const canvasCsvFile = $('#grCanvasCsv').value.trim() || null
    if (!folder || !rubricText) { toast('Choose a submissions folder and paste your rubric'); return }
    const btn = $('#grRunBtn'); btn.disabled = true; $('#graderStatus').textContent = 'Starting local rubric evaluation...'
    try {
      const res = await window.hub.gradeFolder({ folder, rubricText, assignmentName, modelId, canvasCsvFile })
      $('#graderStatus').textContent = `Finished ${res.submissionCount} submissions locally.${canvasCsvFile ? ` Matched ${res.canvasMatchedCount} to Canvas.` : ''}`
      const out = $('#grResult'); out.innerHTML = ''
      const card = el('div', 'mission-card', `<h4>Draft review packet ready (${res.submissionCount} students · Review &amp; approve scores below)</h4>
        <p class="muted small-print">CSV: ${esc(baseName(res.csvPath))} · Markdown: ${esc(baseName(res.mdPath))}</p>
        <table class="usage"><thead><tr><th>Student</th>${canvasCsvFile ? '<th>Canvas Match</th>' : ''}<th>Draft</th><th>Approved Final</th><th>Flags</th><th>Word Comments</th></tr></thead>
        <tbody>${res.results.map((r, idx) => `<tr>
          <td>${esc(r.studentId)}</td>
          ${canvasCsvFile ? `<td>${r.canvasStudent ? esc(`${r.canvasStudent.student} (${r.canvasStudent.canvasId})`) : '<span class="muted">Unmatched</span>'}</td>` : ''}
          <td>${r.suggestedTotal} / ${r.totalMaxPoints} (${r.suggestedPercent}%)</td>
          <td><input class="gr-final-score" data-idx="${idx}" data-canvas-id="${esc(r.canvasStudent?.canvasId || '')}" type="number" step="0.5" value="${r.suggestedTotal}" style="width:78px"></td>
          <td>${esc(r.flagsForInstructor.join('; ') || 'None')}</td>
          <td>${/\.docx$/i.test(r.filePath || '') ? `<button class="btn gr-comment-btn" data-idx="${idx}">Add comments</button>` : '<span class="muted small-print">—</span>'}</td>
        </tr>`).join('')}</tbody></table>`)
      card.querySelectorAll('.gr-comment-btn').forEach(b => {
        b.onclick = async () => {
          const rec = res.results[Number(b.dataset.idx)]
          b.disabled = true
          try {
            const ann = await window.hub.annotateStudentDocx({ file: rec.filePath, record: rec })
            toast(ann.annotated ? `Added ${ann.commentCount} Word comment(s) (backup saved)` : ann.reason)
          } catch (e) { toast(errText(e), 6000) } finally { b.disabled = false }
        }
      })
      const row = el('div', 'row')
      const oCsv = el('button', 'btn', 'Open Review CSV'); oCsv.onclick = () => window.hub.openFile(res.csvPath)
      const oMd = el('button', 'btn', 'Open Feedback MD'); oMd.onclick = () => window.hub.openFile(res.mdPath)
      const f = el('button', 'btn', 'Show in folder'); f.onclick = () => window.hub.revealFile(res.csvPath)
      row.append(oCsv, oMd, f)
      if (canvasCsvFile && canvasMeta?.assignmentColumns?.length) {
        const expCanvas = el('button', 'btn primary', 'Export Canvas Upload CSV')
        expCanvas.onclick = async () => {
          const assignmentColumn = $('#grCanvasCol').value
          const approvedScores = [...card.querySelectorAll('.gr-final-score')]
            .filter(inp => inp.dataset.canvasId)
            .map(inp => ({ canvasId: inp.dataset.canvasId, finalScore: inp.value }))
          try {
            const cRes = await window.hub.exportCanvasCsv({ canvasCsvFile, outputDir: folder, assignmentColumn, approvedScores })
            toast(`Exported Canvas upload CSV (${cRes.updatedCount} student grades)`)
            window.hub.revealFile(cRes.csvPath)
          } catch (e) { toast(errText(e), 7000) }
        }
        row.appendChild(expCanvas)
      }
      card.appendChild(row); out.appendChild(card)
    } catch (e) { $('#graderStatus').textContent = errText(e); toast(errText(e), 7000) }
    finally { btn.disabled = false }
  }
}

function showExamGenerator() {
  missionState.selectedDef = null; missionState.selectedRunId = null
  const locals = realModels().filter(m => m.kind === 'ollama')
  const body = $('#missionsBody')
  body.innerHTML = `<div class="lm-head"><h3>Physiology Exam &amp; QTI Question Bank</h3><span class="mission-badge completed">local · Canvas QTI 1.2 + Word</span></div>
    <p class="muted small-print">Generate MCQs, clinical physiology vignettes, and short-answer questions grounded in your indexed local library (textbooks &amp; slides). Exports a Canvas-importable QTI 1.2 .zip plus Student Exam and Instructor Answer Key Word documents.</p>
    <div class="grid2">
      <label class="field"><span>Exam / Quiz title</span><input id="exTitle" placeholder="e.g. Biol 2420 - Renal Physiology Quiz"></label>
      <label class="field"><span>Topic focus</span><input id="exTopic" placeholder="e.g. Glomerular filtration, autoregulation, countercurrent multiplier"></label>
    </div>
    <label class="field"><span>Learning objectives (optional)</span><textarea id="exObj" rows="3" placeholder="LO1: Explain tubuloglomerular feedback..."></textarea></label>
    <div class="grid2">
      <label class="field"><span>MCQ / Vignette / Short-answer counts</span>
        <div class="row"><input id="exMcq" type="number" min="0" max="30" value="6" title="MCQs"><input id="exVig" type="number" min="0" max="20" value="2" title="Clinical vignettes"><input id="exShort" type="number" min="0" max="15" value="2" title="Short answers"></div></label>
      <label class="field"><span>Local Ollama model</span><select id="exModel">${locals.map(m => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('')}</select></label>
    </div>
    <label class="field"><span>Output folder</span><div class="row"><input id="exDir" value="${esc(effectiveNow().cwd || '')}" readonly><button class="btn" id="exPickDir">Choose...</button></div></label>
    <div class="row"><button class="btn primary" id="exRunBtn" ${locals.length ? '' : 'disabled'}>Generate Exam &amp; Canvas QTI</button><span class="muted small-print" id="exStatus"></span></div>
    <div id="exResult"></div>`
  $('#exPickDir').onclick = async () => { const d = await window.hub.pickFolder(); if (d) $('#exDir').value = d }
  $('#exRunBtn').onclick = async () => {
    const title = $('#exTitle').value.trim(), topic = $('#exTopic').value.trim()
    if (!topic && !title) { toast('Enter an exam title or physiology topic'); return }
    const btn = $('#exRunBtn'); btn.disabled = true; $('#exStatus').textContent = 'Generating questions locally & building Canvas QTI 1.2 package...'
    try {
      const res = await window.hub.generateExam({
        title: title || topic,
        topic: topic || title,
        objectives: $('#exObj').value.trim(),
        mcqCount: +$('#exMcq').value || 0,
        vignetteCount: +$('#exVig').value || 0,
        shortCount: +$('#exShort').value || 0,
        outputDir: $('#exDir').value.trim() || undefined,
        modelId: $('#exModel').value,
      })
      $('#exStatus').textContent = `Generated ${res.bank.questions.length} questions (${res.bank.totalPoints} pts).`
      const out = $('#exResult'); out.innerHTML = ''
      const card = el('div', 'mission-card', `<h4>${esc(res.bank.title)} (${res.bank.questions.length} questions · ${res.bank.totalPoints} pts)</h4>
        <p class="muted small-print">Canvas QTI: ${esc(baseName(res.qti.qtiPath))} · Student DOCX: ${esc(baseName(res.docx.studentPath))} · Answer Key: ${esc(baseName(res.docx.keyPath))}</p>`)
      const row = el('div', 'row')
      const b1 = el('button', 'btn primary', 'Show Canvas QTI .zip'); b1.onclick = () => window.hub.revealFile(res.qti.qtiPath)
      const b2 = el('button', 'btn', 'Open Student Exam'); b2.onclick = () => window.hub.openFile(res.docx.studentPath)
      const b3 = el('button', 'btn', 'Open Answer Key'); b3.onclick = () => window.hub.openFile(res.docx.keyPath)
      row.append(b1, b2, b3); card.appendChild(row); out.appendChild(card)
    } catch (e) { $('#exStatus').textContent = errText(e); toast(errText(e), 7000) } finally { btn.disabled = false }
  }
}

function showStudyGuideBuilder() {
  missionState.selectedDef = null; missionState.selectedRunId = null
  const locals = realModels().filter(m => m.kind === 'ollama')
  const body = $('#missionsBody')
  body.innerHTML = `<div class="lm-head"><h3>Slide → Study Guide Builder</h3><span class="mission-badge completed">local · PPTX / PDF → DOCX</span></div>
    <p class="muted small-print">Extract slides and speaker notes from a lecture PowerPoint (.pptx) or PDF locally and generate a structured exam-ready study guide with clinical correlations and practice check questions.</p>
    <label class="field"><span>Lecture slide deck (.pptx or .pdf)</span><div class="row"><input id="sgFile" readonly placeholder="Choose lecture .pptx or .pdf..."><button class="btn" id="sgPickFile">Choose slides...</button></div></label>
    <label class="field"><span>Focus learning objectives (optional)</span><textarea id="sgObj" rows="3" placeholder="Optional emphasis areas or exam objectives..."></textarea></label>
    <label class="field"><span>Local Ollama model</span><select id="sgModel">${locals.map(m => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('')}</select></label>
    <div class="row"><button class="btn primary" id="sgRunBtn" ${locals.length ? '' : 'disabled'}>Build Study Guide locally</button><span class="muted small-print" id="sgStatus"></span></div>
    <div id="sgResult"></div>`
  $('#sgPickFile').onclick = async () => { const f = await window.hub.pickLectureSlides(); if (f) $('#sgFile').value = f }
  $('#sgRunBtn').onclick = async () => {
    const file = $('#sgFile').value.trim()
    if (!file) { toast('Choose a .pptx or .pdf lecture slide deck'); return }
    const btn = $('#sgRunBtn'); btn.disabled = true; $('#sgStatus').textContent = 'Extracting slides and drafting study guide locally...'
    try {
      const res = await window.hub.buildStudyGuide({ file, objectives: $('#sgObj').value.trim(), modelId: $('#sgModel').value })
      $('#sgStatus').textContent = `Created study guide from ${res.slideCount} slides.`
      const out = $('#sgResult'); out.innerHTML = ''
      const card = el('div', 'mission-card', `<h4>Study Guide Ready (${res.slideCount} slides)</h4><p class="muted small-print">${esc(baseName(res.docxPath))}</p>`)
      const row = el('div', 'row')
      const o1 = el('button', 'btn primary', 'Open Word Study Guide'); o1.onclick = () => window.hub.openFile(res.docxPath)
      const o2 = el('button', 'btn', 'Save to Obsidian'); o2.onclick = () => saveAnswerToObsidian(res.markdown, `${res.title} Study Guide`, ['teaching', 'study-guide'])
      const o3 = el('button', 'btn', 'Show in folder'); o3.onclick = () => window.hub.revealFile(res.docxPath)
      row.append(o1, o2, o3); card.appendChild(row); out.appendChild(card)
    } catch (e) { $('#sgStatus').textContent = errText(e); toast(errText(e), 7000) } finally { btn.disabled = false }
  }
}

// ---------- Phase 1 & 4: Local Semantic Library, Citation Verifier, Audio Recorder & Obsidian ----------
window.hub.onRagProgress(p => {
  const elP = $('#ragProgressText')
  if (elP) elP.textContent = p.stage === 'embed' ? p.file : `Indexing (${p.current}/${p.total}): ${p.file}`
})

async function renderLibrarySettings() {
  $('#setObsidianVault').value = state.settings.obsidianVault || ''
  $('#setObsidianSubfolder').value = state.settings.obsidianSubfolder || 'Quorum Notes'
  const box = $('#ragCollectionList')
  box.innerHTML = '<div class="muted small-print">Loading local library...</div>'
  try {
    const cols = await window.hub.ragList()
    box.innerHTML = ''
    if (!cols.length) {
      box.appendChild(el('div', 'muted small-print', 'No folders indexed yet. Click "+ Add folder to library" (e.g., Box\\Books, SOPs, protocols) or "Index Obsidian vault".'))
      return
    }
    for (const c of cols) {
      const row = el('div', 'skill-row')
      const modeTxt = c.mode === 'hybrid' ? 'embeddinggemma + BM25' : c.mode === 'lexical' ? 'keyword index' : 'not indexed yet'
      row.innerHTML = `<div class="lm-head"><b>${esc(c.name)}</b><span class="skill-state">${c.fileCount || 0} files · ${c.chunkCount || 0} chunks · ${esc(modeTxt)}</span></div>
        <p class="small-print muted">${esc(c.folder)}</p><div class="lm-foot"></div>`
      const foot = row.querySelector('.lm-foot')
      const idxBtn = el('button', 'btn primary', c.lastIndexedAt ? 'Re-index' : 'Index now')
      idxBtn.onclick = async () => {
        idxBtn.disabled = true; idxBtn.textContent = 'Indexing...'
        try {
          const res = await window.hub.ragIndex(c.id)
          $('#ragProgressText').textContent = `Done: ${res.indexedFiles} indexed, ${res.skippedFiles} unchanged (${res.totalChunks} chunks, ${res.mode}).${res.warning ? ` ${res.warning}` : ''}`
          await renderLibrarySettings()
        } catch (e) { toast(errText(e), 7000) } finally { idxBtn.disabled = false }
      }
      const rmBtn = el('button', 'btn danger', 'Remove')
      rmBtn.onclick = async () => { await window.hub.ragRemove(c.id); await renderLibrarySettings() }
      foot.append(idxBtn, rmBtn); box.appendChild(row)
    }
  } catch (e) { box.innerHTML = `<div class="error">${esc(errText(e))}</div>` }
}

let lastCitationAudit = null
async function verifyMessageCitations(text, title = 'Citation Audit') {
  $('#citeSummary').textContent = 'Verifying DOIs, PMIDs, and ClinicalTrials.gov NCT IDs...'
  $('#citeBody').innerHTML = ''
  $('#citeBack').classList.add('on')
  lastCitationAudit = null
  try {
    const audit = await window.hub.verifyCitations({ text, chatId: state.chat?.id || null, projectId: state.chat?.projectId || state.newProjectId || null })
    lastCitationAudit = { ...audit, title }
    const s = audit.summary
    $('#citeSummary').textContent = s.total
      ? `Checked ${s.total} identifier(s): ${s.verified} verified · ${s.mismatch} warning/mismatch · ${s.notFound} not found${s.errors ? ` · ${s.errors} lookup errors` : ''}.`
      : 'No explicit DOIs, PMIDs, or NCT trial IDs were detected in this message.'
    const body = $('#citeBody'); body.innerHTML = ''
    for (const r of audit.results || []) {
      const card = el('div', 'cite-card')
      const rec = r.record
      const meta = rec
        ? (rec.kind === 'nct'
          ? `<b>${esc(rec.title)}</b><br><span class="small-print muted">${esc(rec.status || '')}${rec.phases?.length ? ` · ${esc(rec.phases.join('/'))}` : ''} · Sponsor: ${esc(rec.sponsor || 'N/A')}${rec.enrollment != null ? ` · n=${rec.enrollment}` : ''}</span>`
          : `<b>${esc(rec.title)}</b><br><span class="small-print muted">${esc((rec.authors || []).slice(0, 4).join(', '))}${rec.year ? ` (${rec.year})` : ''}${rec.journal ? ` · ${esc(rec.journal)}` : ''}</span>`)
        : '<span class="small-print muted">No matching authoritative record found.</span>'
      card.innerHTML = `<div class="lm-head"><code>${esc(r.kind.toUpperCase() + ': ' + r.id)}</code><span class="cite-badge ${esc(r.status)}">${esc(r.status.replace('_', ' '))}</span></div>
        <div style="margin-top:4px">${meta}</div>
        ${r.issues?.length ? `<div class="small-print" style="color:var(--danger);margin-top:4px">${esc(r.issues.join(' '))}</div>` : ''}`
      body.appendChild(card)
    }
  } catch (e) {
    $('#citeSummary').textContent = errText(e)
  }
}

async function saveAnswerToObsidian(body, title = 'Quorum Note', tags = []) {
  try {
    const project = projectById(state.chat?.projectId || state.newProjectId)?.name || ''
    const res = await window.hub.saveObsidianNote({ title, body, tags, project, source: 'quorum-chat' })
    toast(`Saved to Obsidian: ${res.rel}`)
  } catch (e) { toast(errText(e), 7000) }
}

const recState = { recorder: null, chunks: [], stream: null, timer: null, startedAt: 0 }
function openNoteRecorder() {
  $('#noteRecBack').classList.add('on')
  $('#recResult').innerHTML = ''
  $('#recWhisperHint').textContent = 'Checking local Whisper transcription availability...'
  window.hub.detectWhisper({ projectId: state.chat?.projectId || state.newProjectId || null }).then(info => {
    $('#recWhisperHint').textContent = info.available
      ? `On-device transcription ready (${info.engine} via ${info.python}). Audio stays 100% local.`
      : `Local Whisper not installed yet (${info.installHint}). You can still paste rough notes below to summarize & save to Obsidian.`
  }).catch(() => { $('#recWhisperHint').textContent = '' })
}
function stopRecTimer() { if (recState.timer) { clearInterval(recState.timer); recState.timer = null } }
async function startAudioRecording() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    recState.stream = stream
    recState.chunks = []
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm'
    const recorder = new MediaRecorder(stream, { mimeType: mime })
    recState.recorder = recorder
    recorder.ondataavailable = e => { if (e.data && e.data.size > 0) recState.chunks.push(e.data) }
    recorder.onstop = async () => {
      stopRecTimer()
      try { stream.getTracks().forEach(t => t.stop()) } catch {}
      $('#recStartBtn').classList.remove('hidden')
      $('#recPauseBtn').classList.add('hidden')
      $('#recStopBtn').classList.add('hidden')
      if (!recState.chunks.length) { $('#recStatus').textContent = 'No audio captured.'; return }
      $('#recStatus').textContent = 'Transcribing locally on-device...'
      const blob = new Blob(recState.chunks, { type: mime })
      const reader = new FileReader()
      reader.onloadend = async () => {
        try {
          const res = await window.hub.transcribeAudio({
            base64: reader.result,
            mimeType: mime,
            title: $('#recNoteTitle').value.trim() || 'voice-note',
            projectId: state.chat?.projectId || state.newProjectId || null,
          })
          const ta = $('#recTranscript')
          ta.value = ta.value.trim() ? `${ta.value.trim()}\n\n${res.text}` : res.text
          $('#recStatus').textContent = `Transcribed ${res.durationSec || 0}s locally via ${res.engine}.`
        } catch (e) {
          $('#recStatus').textContent = errText(e)
          toast(errText(e), 7000)
        }
      }
      reader.readAsDataURL(blob)
    }
    recorder.start(500)
    recState.startedAt = Date.now()
    $('#recStartBtn').classList.add('hidden')
    $('#recPauseBtn').classList.remove('hidden')
    $('#recStopBtn').classList.remove('hidden')
    $('#recPauseBtn').textContent = 'Pause'
    recState.timer = setInterval(() => {
      const sec = Math.floor((Date.now() - recState.startedAt) / 1000)
      const mm = String(Math.floor(sec / 60)).padStart(2, '0'), ss = String(sec % 60).padStart(2, '0')
      $('#recStatus').innerHTML = `<span class="rec-dot"></span>Recording ${mm}:${ss} (local)`
    }, 500)
  } catch (e) {
    toast(`Microphone access unavailable: ${errText(e)}`, 6000)
  }
}

// ---------- GitHub skill browser & update sync ----------
async function browseGitHubSkills() {
  const box = $('#skillGitHubBrowser'); box.classList.remove('hidden')
  box.innerHTML = '<div class="muted small-print">Scanning GitHub repositories for SKILL.md files (read-only, nothing executed)...</div>'
  try {
    const owner = $('#skillBrowseOwner').value.trim()
    const items = await window.hub.discoverGitHubSkills(owner)
    box.innerHTML = ''
    if (!items.length) { box.appendChild(el('div', 'muted small-print', 'No repositories containing SKILL.md were found.')); return }
    for (const s of items) {
      const row = el('div', 'skill-row')
      row.innerHTML = `<div class="lm-head"><b>${esc(s.displayName)}</b><span class="skill-state">${s.installed ? 'Installed' : 'Not imported'}${s.private ? ' · private' : ''}</span></div>
        <p>${esc(s.description || s.repository)}</p>
        <div class="lm-tags"><span>${esc(s.repository)}</span>${s.skillPath ? `<span>${esc(s.skillPath)}</span>` : ''}<span>branch: ${esc(s.defaultBranch)}</span></div>
        <div class="lm-foot"></div>`
      const foot = row.querySelector('.lm-foot')
      const btn = el('button', 'btn primary', s.installed ? 'Reimport latest commit' : 'Import (review required)')
      btn.onclick = async () => {
        btn.disabled = true; btn.textContent = 'Importing...'
        try {
          const imported = await window.hub.importSkillFromGitHub(s.repository, s.defaultBranch, s.skillPath)
          toast(`Imported ${imported.name}. Review before enabling.`)
          await refreshSkills(); await renderSkillManager(); await inspectSkill(imported.id)
        } catch (e) { toast(errText(e), 7000) } finally { btn.disabled = false; btn.textContent = s.installed ? 'Reimport latest commit' : 'Import (review required)' }
      }
      foot.appendChild(btn); box.appendChild(row)
    }
  } catch (e) { box.innerHTML = `<div class="error">${esc(errText(e))}</div>` }
}

async function checkSkillUpdates() {
  const box = $('#skillGitHubBrowser'); box.classList.remove('hidden')
  box.innerHTML = '<div class="muted small-print">Checking remote GitHub commits for installed skills...</div>'
  try {
    const items = await window.hub.checkSkillUpdates()
    box.innerHTML = ''
    if (!items.length) { box.appendChild(el('div', 'muted small-print', 'No GitHub-imported skills installed yet.')); return }
    for (const u of items) {
      const row = el('div', 'skill-row')
      const stateText = u.error ? `Error: ${u.error}` : u.updateAvailable ? 'Update available' : 'Up to date'
      row.innerHTML = `<div class="lm-head"><b>${esc(u.name)}</b><span class="skill-state">${esc(stateText)}</span></div>
        <p>${esc(u.repository)}${u.latestMessage ? ` · Latest: ${esc(u.latestMessage)}` : ''}</p>
        <div class="lm-tags"><span>installed: ${esc((u.installedCommit || 'unknown').slice(0, 10))}</span>${u.latestCommit ? `<span>remote: ${esc(u.latestCommit.slice(0, 10))}</span>` : ''}</div>
        <div class="lm-foot"></div>`
      if (u.updateAvailable) {
        const btn = el('button', 'btn primary', 'Install update (review required)')
        btn.onclick = async () => {
          btn.disabled = true; btn.textContent = 'Updating...'
          try {
            const imported = await window.hub.importSkillFromGitHub(u.repository, u.ref, u.skillPath)
            toast(`Installed ${imported.name} at ${imported.version.slice(0, 10)}. Review before enabling.`)
            await refreshSkills(); await renderSkillManager(); await inspectSkill(imported.id)
          } catch (e) { toast(errText(e), 7000) } finally { btn.disabled = false }
        }
        row.querySelector('.lm-foot').appendChild(btn)
      }
      box.appendChild(row)
    }
  } catch (e) { box.innerHTML = `<div class="error">${esc(errText(e))}</div>` }
}
function showNewMissionEditor(editId = '', existingDef = null) {
  const sample = existingDef || {
    name: 'Local-First Draft & Review',
    description: 'Draft from supplied facts locally, pause for human approval, then independently review.',
    steps: [
      { name: 'Draft', agent: 'scientific-writer', model: 'auto', prompt: 'Draft a concise structured summary for: {{input}}', outputKey: 'draft' },
      { name: 'Independent Review', agent: 'quality-reviewer', model: 'auto', requireApproval: true, approvalReason: 'Review draft before final QA step.', prompt: 'Audit this draft for unsupported claims or missing details:\n{{draft}}', outputKey: 'review' },
    ],
  }
  const body = $('#missionsBody')
  body.innerHTML = `<h3>${editId ? `Edit mission: ${esc(editId)}` : 'New mission'}</h3>
    <label class="field"><span>Mission ID (letters, digits, dashes, underscores)</span><input id="msEditId" value="${esc(editId || 'local-draft-review')}" ${editId ? 'readonly' : ''}></label>
    <label class="field"><span>Mission JSON definition</span><textarea id="msEditJson" rows="16" spellcheck="false" style="font-family:var(--mono)">${esc(JSON.stringify(sample, null, 2))}</textarea></label>
    <div class="row"><button class="btn primary" id="msSaveDef">Save mission</button></div>`
  $('#msSaveDef').onclick = async () => {
    try {
      const id = $('#msEditId').value.trim()
      const def = JSON.parse($('#msEditJson').value)
      await window.hub.saveMission(id, def)
      toast(`Saved mission "${def.name || id}"`)
      missionState.selectedDef = id; missionState.selectedRunId = null
      await refreshMissions(); showMissionDef(id)
    } catch (e) { toast(errText(e), 7000) }
  }
}
async function inspectSkill(id) {
  const box = $('#skillDetail'); box.classList.remove('hidden'); box.innerHTML = '<div class="muted small-print">Inspecting files and script warnings...</div>'
  try {
    const s = await window.hub.inspectSkill(id)
    const textFiles = s.files.filter(f => /\.(md|txt|py|r|js|mjs|cjs|sh|ps1|json|ya?ml|toml|ini|csv)$/i.test(f))
    box.innerHTML = `<h3>${esc(s.name)} · ${esc(s.version.slice(0, 12))}</h3>
      <p>${esc(s.source)}${s.sourceCommit ? ` · commit ${esc(s.sourceCommit)}` : ''}${s.license ? ` · ${esc(s.license)}` : ''}</p>
      <p>${esc(s.totalBytes.toLocaleString())} bytes · ${s.files.length} files. Import does not run scripts or install dependencies.</p>
      <h4>Compatibility</h4><ul>${Object.entries(s.compatibility || {}).filter(([k,v]) => typeof v === 'string').map(([k,v]) => `<li><b>${esc(k)}:</b> ${esc(v)}</li>`).join('')}</ul>
      <h4>Dependencies</h4><p>${s.dependencies.length ? s.dependencies.map(esc).join(', ') : 'No recognized dependency manifest.'}</p>
      <h4>Static review warnings</h4>${s.warnings.length ? `<ul>${s.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : '<p>No flagged patterns found. This is not a security guarantee.</p>'}
      <h4>Files</h4><details><summary>Show ${s.files.length} paths</summary><pre>${esc(s.files.join('\n'))}</pre></details>
      <div class="row"><select id="skillPreviewFile">${textFiles.map(f => `<option value="${esc(f)}">${esc(f)}</option>`).join('')}</select><button class="btn" id="skillPreviewButton" ${textFiles.length ? '' : 'disabled'}>Preview selected file</button></div>
      <pre id="skillFilePreview" class="skill-preview hidden"></pre>
      <div class="row"><button class="btn" id="skillCloseDetails">Close</button>${s.reviewed ? '' : '<button class="btn primary" id="skillMarkReviewed">I reviewed this version</button>'}${s.versions.findIndex(v => v.version === s.version) > 0 ? '<button class="btn" id="skillRollback">Roll back one version</button>' : ''}</div>`
    $('#skillCloseDetails').onclick = () => box.classList.add('hidden')
    $('#skillPreviewButton').onclick = async () => {
      try { const text = await window.hub.previewSkillFile(id, $('#skillPreviewFile').value); const pre = $('#skillFilePreview'); pre.textContent = text; pre.classList.remove('hidden') }
      catch (e) { toast(errText(e), 5000) }
    }
    $('#skillMarkReviewed')?.addEventListener('click', async () => {
      try { await window.hub.reviewSkill(id, s.version, true); toast('Skill version marked reviewed'); await refreshSkills(); await inspectSkill(id) }
      catch (e) { toast(errText(e), 5000) }
    })
    $('#skillRollback')?.addEventListener('click', async () => {
      try { await window.hub.rollbackSkill(id); toast('Restored the previous skill version'); await refreshSkills(); await inspectSkill(id) }
      catch (e) { toast(errText(e), 5000) }
    })
  } catch (e) { box.innerHTML = `<div class="error">${esc(errText(e))}</div>` }
}
async function importGitHubSkill() {
  const repository = $('#skillRepo').value.trim()
  if (!repository) { toast('Enter a GitHub repository as owner/name'); return }
  const button = $('#skillImportGithub'); button.disabled = true; button.textContent = 'Importing...'
  try {
    const result = await window.hub.importSkillFromGitHub(repository, $('#skillRef').value.trim(), $('#skillPath').value.trim())
    if (!result) return
    toast(`Imported ${result.name} at ${result.version.slice(0, 12)}. Review it before enabling.`)
    await refreshSkills(); await renderSkillManager(); await inspectSkill(result.id)
  } catch (e) { toast(errText(e), 7000) }
  finally { button.disabled = false; button.textContent = 'Import from GitHub' }
}
const pullState = {}
window.hub.onPull(p => {
  pullState[p.name] = p
  const box = $('#pullStatus'); box.innerHTML = ''
  for (const [name, s] of Object.entries(pullState)) {
    const pct = s.total ? Math.round((s.completed || 0) / s.total * 100) : null
    const row = el('div', 'pull-row', `<b>${esc(name)}</b><span>${esc(s.error ? `Failed: ${s.error}` : s.done ? 'Installed' : `${s.status || 'Starting'}${pct !== null ? ` ${pct}%` : ''}`)}</span><div class="bar"><i style="width:${s.done ? 100 : pct || 0}%"></i></div>`)
    if (!s.done && !s.error) { const c = el('button', 'btn', 'Cancel'); c.onclick = () => window.hub.cancelPull(name); row.appendChild(c) }
    box.appendChild(row)
  }
  if (p.done) { toast(`${p.name} is ready`); reloadModels().then(() => $('#settingsBack').classList.contains('on') && renderLocalModels()); setTimeout(() => { delete pullState[p.name] }, 8000) }
  if (p.error) setTimeout(() => { delete pullState[p.name] }, 15000)
})
async function startPull() {
  const name = $('#pullName').value.trim()
  if (!/^[\w.\-/]+(:[\w.\-]+)?$/.test(name)) { toast('Type a model name like mistral-small3.2 or llama3.3:70b'); return }
  if (!state.status.ollama) { toast('Ollama is not running'); return }
  $('#pullName').value = ''
  await window.hub.pullModel(name)
}
function renderQuorumSettings() {
  const box = $('#setQuorumModels'); box.innerHTML = ''
  const sel = new Set(state.settings.quorumModels || [])
  for (const m of realModels()) {
    const l = el('label', 'check-row', `<input type="checkbox" ${sel.has(m.id) ? 'checked' : ''}><span class="dot" style="background:${KIND_COLOR[m.kind]}"></span>${esc(m.label)}`)
    l.querySelector('input').onchange = e => { e.target.checked ? sel.add(m.id) : sel.delete(m.id); saveSetting({ quorumModels: [...sel] }); state.quorumSel = [...sel] }
    box.appendChild(l)
  }
  $('#setAutoCompare').checked = !!state.settings.autoCompare
  fillModelSelect($('#setJudge'), null, true); $('#setJudge').value = judgeId()
  $('#setCompareRules').value = state.settings.compareRules || ''
  $('#setCheckRules').value = state.settings.checkRules || ''
}

// ---------- auto settings ----------
function renderAutoSettings() {
  const s = state.settings, ladder = [...(s.autoLadder || [])]
  const save = () => saveSetting({ autoLadder: ladder }).then(renderAutoSettings)
  const box = $('#autoLadder'); box.innerHTML = ''
  ladder.forEach((id, i) => {
    const m = modelById(id)
    const row = el('div', 'prompt-row', `<span class="dot" style="background:${KIND_COLOR[m.kind]}"></span><div><b>${i + 1}. ${esc(m.label)}</b><small>${m.kind === 'ollama' ? 'On this PC, free' : m.kind === 'claude' ? 'Claude, uses your plan' : m.kind === 'missing' ? 'Not installed' : 'Your account, leaves this PC'}</small></div>`)
    const act = el('div', 'row')
    const b = (t, fn, title) => { const x = el('button', 'icon-btn', t); x.title = title; x.onclick = fn; act.appendChild(x) }
    if (i > 0) b('↑', () => { ladder.splice(i - 1, 0, ladder.splice(i, 1)[0]); save() }, 'Try earlier')
    if (i < ladder.length - 1) b('↓', () => { ladder.splice(i + 1, 0, ladder.splice(i, 1)[0]); save() }, 'Try later')
    b(ICON.x, () => { if (ladder.length < 2) return toast('Keep at least one model'); ladder.splice(i, 1); save() }, 'Remove')
    row.appendChild(act); box.appendChild(row)
  })
  $('#autoAdd').innerHTML = realModels().filter(m => !ladder.includes(m.id)).map(m => `<option value="${m.id}">${esc(m.label)}</option>`).join('')
  const locals = realModels().filter(m => m.kind === 'ollama')
  const opts = locals.map(m => `<option value="${m.id}">${esc(m.label)}</option>`).join('')
  $('#setAutoRouter').innerHTML = opts; $('#setAutoRouter').value = s.autoRouter
  $('#setAutoCode').innerHTML = '<option value="">None</option>' + opts; $('#setAutoCode').value = s.autoCodeModel || ''
  $('#setAutoCloud').value = s.autoCloud || 'chat'
  $('#setAutoCheck').checked = s.autoCheck !== false
  $('#setAutoTitle').checked = s.autoTitle !== false
  $('#setAutoMinutes').value = s.autoMinutes ?? 3
  const budget = s.resourceBudget || {}
  $('#setBudgetCalls').value = budget.maxCalls ?? ''; $('#setBudgetTokens').value = budget.maxTokens ?? ''
  $('#setBudgetCloudCalls').value = budget.maxCloudCalls ?? ''; $('#setBudgetCost').value = budget.maxCostUsd ?? ''
  $('#setModelRates').value = JSON.stringify(budget.modelRates || {}, null, 2)
}

function readBudgetFields(prefix) {
  const budget = {}
  for (const [key, suffix] of [['maxCalls', 'Calls'], ['maxTokens', 'Tokens'], ['maxCloudCalls', 'CloudCalls'], ['maxCostUsd', 'Cost']]) {
    const raw = $(`#${prefix}${suffix}`).value.trim()
    if (raw !== '') {
      const value = Number(raw)
      if (!Number.isFinite(value) || value < 0) throw new Error(`${key} must be a nonnegative number`)
      budget[key] = value
    }
  }
  return budget
}

function readTaskResourceBudget() {
  const budget = readBudgetFields('setBudget')
  let rates
  try { rates = JSON.parse($('#setModelRates').value || '{}') } catch { throw new Error('Model price estimates must be valid JSON') }
  if (!rates || typeof rates !== 'object' || Array.isArray(rates)) throw new Error('Model price estimates must be a JSON object keyed by model id')
  for (const [id, rate] of Object.entries(rates)) {
    if (!id || !rate || !Number.isFinite(Number(rate.inputPer1k)) || !Number.isFinite(Number(rate.outputPer1k)) || Number(rate.inputPer1k) < 0 || Number(rate.outputPer1k) < 0) throw new Error(`Invalid input/output rates for ${id}`)
    rates[id] = { inputPer1k: Number(rate.inputPer1k), outputPer1k: Number(rate.outputPer1k) }
  }
  if (Object.keys(rates).length) budget.modelRates = rates
  return budget
}

// ---------- slides settings ----------
async function renderSlidesSettings() {
  await loadDeckInfo()
  const s = state.settings, d = state.deck
  fillModelSelect($('#setDeckModel'), null, true); $('#setDeckModel').value = s.deckModel
  const vis = state.models.filter(m => m.vision)
  $('#setDeckReview').innerHTML = vis.map(m => `<option value="${m.id}">${esc(m.label)}</option>`).join(''); $('#setDeckReview').value = s.deckReviewModel
  $('#setDeckTemplate').innerHTML = '<option value="">First one</option>' + d.templates.map(t => `<option value="${esc(t.slug)}">${esc(t.name)}</option>`).join(''); $('#setDeckTemplate').value = s.deckTemplate || ''
  $('#setDeckArc').innerHTML = d.arcs.map(a => `<option value="${esc(a.id)}">${esc(a.id.replace(/-/g, ' '))}</option>`).join(''); $('#setDeckArc').value = s.deckArc
  $('#setDeckMinutes').value = s.deckMinutes
  $('#setDeckDir').value = s.deckPrepDir || ''; $('#setPython').value = s.pythonPath || ''
  const box = $('#deckTemplates'); box.innerHTML = ''
  if (!d.templates.length) box.appendChild(el('div', 'muted small-print', 'No templates yet. Add one below.'))
  for (const t of d.templates) {
    const row = el('div', 'prompt-row', `${ICON.file}<div><b>${esc(t.name)}</b><small>${t.mode === 'library' ? 'Built from example slides' : 'Layout template'}${t.aspect ? ` · aspect ${esc(t.aspect)}` : ''}</small></div>`)
    const o = el('button', 'icon-btn', ICON.folder); o.title = 'Show folder'; o.onclick = () => window.hub.revealFile(t.dir + '\\profile.json')
    row.appendChild(o); box.appendChild(row)
  }
  $('#deckStatus').textContent = d.skill ? `deck-prep found at ${d.dir}. Templates are kept in ${d.templates.length ? d.templates[0].dir.replace(/[\\/][^\\/]+$/, '') : 'your deck-templates folder'}.` : `deck-prep not found at ${d.dir}. Set the folder above.`
}

// ---------- permission levels ----------
function renderLevels() {
  $('#faLocal').checked = state.settings.fileAccess?.local !== false
  $('#faCloud').checked = !!state.settings.fileAccess?.cloud
  $('#faWeb').checked = state.settings.fileAccess?.web !== false
  const box = $('#levelList'); box.innerHTML = ''
  const levels = state.settings.permissionLevels || []
  const save = () => saveSetting({ permissionLevels: levels })
  levels.forEach((l, i) => {
    const row = el('div', 'lm level')
    row.innerHTML = `<div class="lm-head"><input class="lm-label" value="${esc(l.label)}" placeholder="Name"><span class="lm-name">${state.settings.permission === l.id ? 'default' : ''}</span></div>
      <label class="field"><span>Description</span><input class="lv-desc" value="${esc(l.description || '')}" placeholder="What this level is for"></label>
      <label class="check-row"><input type="checkbox" class="lv-full" ${l.full ? 'checked' : ''}> Allow everything, including any command (no limits)</label>
      <label class="field lv-cmds-wrap ${l.full ? 'hidden' : ''}"><span>Commands it may run, separated by commas</span><input class="lv-cmds" value="${esc((l.commands || []).join(', '))}" placeholder="For example: node, python, Rscript, git"></label>
      <div class="lm-foot"><button class="btn danger lv-del">Delete level</button></div>`
    row.querySelector('.lm-label').onchange = e => { l.label = e.target.value.trim() || 'Untitled'; save() }
    row.querySelector('.lv-desc').onchange = e => { l.description = e.target.value.trim(); save() }
    row.querySelector('.lv-full').onchange = e => {
      if (e.target.checked && !confirm(`With "${l.label}", Claude can run any command on this computer without asking. Only use it in folders you trust. Turn it on?`)) { e.target.checked = false; return }
      l.full = e.target.checked; row.querySelector('.lv-cmds-wrap').classList.toggle('hidden', l.full); save()
    }
    row.querySelector('.lv-cmds').onchange = e => {
      const cmds = e.target.value.split(/[,\s]+/).map(c => c.trim()).filter(Boolean)
      const bad = cmds.filter(c => !/^[A-Za-z0-9_.+-]+$/.test(c))
      if (bad.length) toast(`Skipped ${bad.join(', ')}: give just the program name, like python`, 5000)
      l.commands = [...new Set(cmds.filter(c => !bad.includes(c)))]; e.target.value = l.commands.join(', '); save()
    }
    row.querySelector('.lv-del').onclick = () => {
      if (levels.length < 2) { toast('Keep at least one level'); return }
      if (!confirm(`Delete the "${l.label}" level? Chats and projects that use it fall back to the default.`)) return
      levels.splice(i, 1)
      const patch = { permissionLevels: levels }
      if (state.settings.permission === l.id) patch.permission = levels[0].id
      saveSetting(patch).then(renderLevels)
    }
    box.appendChild(row)
  })
}
async function addLevel() {
  const levels = [...(state.settings.permissionLevels || []), { id: 'lvl' + Date.now().toString(36), label: 'New level', description: '', commands: [] }]
  await saveSetting({ permissionLevels: levels }); renderLevels()
  $('#levelList').lastElementChild?.querySelector('.lm-label')?.select()
}

// ---------- connectors ----------
let connCache = null
async function renderSources() {
  const s = await window.hub.sources()
  $('#ghStatus').textContent = s.gh === 'missing' ? 'The GitHub CLI isn\'t installed. Public repositories still work; install it from cli.github.com for private ones.'
    : s.gh === 'in' ? `Signed in as ${s.login}. Your private repositories are readable.` : 'Not signed in. Public repositories work; sign in for private ones.'
  $('#ghSignIn').hidden = s.gh !== 'out'
  $('#gitStatus').textContent = s.git ? `git ${s.git} installed: clone and pull from GitHub, GitLab, Bitbucket, Codeberg or any git address.` : 'git isn\'t installed, so repositories can\'t be cloned (GitHub files can still be read).'
}
async function renderConnectors(fresh = false) {
  renderSources()
  const box = $('#connList')
  const custom = Array.isArray(state.settings.connectors)
  $('#connMode').value = custom ? 'custom' : 'auto'
  if (!connCache || fresh) { box.innerHTML = '<div class="muted small-print">Asking Claude Code which connectors you have (takes a few seconds)...</div>'; connCache = await window.hub.connectors(fresh) }
  const q = $('#connSearch').value.trim().toLowerCase()
  const allowed = new Set(custom ? state.settings.connectors : connCache.filter(c => c.research).map(c => c.name))
  box.innerHTML = ''
  if (!connCache.length) { box.appendChild(el('div', 'muted small-print', 'No connectors found. Is Claude Code installed and signed in?')); return }
  const shown = connCache.filter(c => !q || c.name.toLowerCase().includes(q)).sort((a, b) => (allowed.has(b.name) - allowed.has(a.name)) || a.name.localeCompare(b.name))
  for (const c of shown) {
    const name = c.name.replace(/^claude\.ai /, '').replace(/^plugin:/, '')
    const l = el('label', 'check-row', `<input type="checkbox" ${allowed.has(c.name) ? 'checked' : ''} ${custom ? '' : 'disabled'}><span title="${esc(c.name)}">${esc(name)}</span>${c.research ? '<small class="muted">research</small>' : ''}`)
    l.querySelector('input').onchange = e => { e.target.checked ? allowed.add(c.name) : allowed.delete(c.name); saveSetting({ connectors: [...allowed] }) }
    box.appendChild(l)
  }
}

// ---------- start screen cards ----------
function renderStarters() {
  const box = $('#starterList'); box.innerHTML = ''
  const list = state.settings.starters || []
  const save = () => saveSetting({ starters: list }).then(() => !state.chat && renderThread())
  if (!list.length) box.appendChild(el('div', 'muted small-print', 'No cards. A new chat shows only the greeting.'))
  list.forEach((s, i) => {
    const row = el('div', 'starter-row')
    row.innerHTML = `<input class="st-title" value="${esc(s.title)}" placeholder="Card title"><textarea class="st-text" rows="2" placeholder="Message it fills in">${esc(s.text)}</textarea><div class="row"><select class="st-model"></select><button class="icon-btn st-del" title="Delete card">${ICON.x}</button></div>`
    const sel = row.querySelector('.st-model')
    sel.innerHTML = '<option value="">Keep the current model</option><option value="__quorum">Ask the quorum</option>' + state.models.map(m => `<option value="${m.id}">${esc(m.label)}</option>`).join('')
    sel.value = s.quorum ? '__quorum' : (s.modelId || '')
    row.querySelector('.st-title').onchange = e => { s.title = e.target.value.trim(); save() }
    row.querySelector('.st-text').onchange = e => { s.text = e.target.value.trim(); save() }
    sel.onchange = e => { s.quorum = e.target.value === '__quorum'; s.modelId = s.quorum ? null : e.target.value || null; save() }
    row.querySelector('.st-del').onclick = () => { list.splice(i, 1); save().then(renderStarters) }
    box.appendChild(row)
  })
}

// ---------- settings search ----------
async function searchSettings(q) {
  q = q.trim().toLowerCase()
  const body = document.querySelector('.tab-body')
  body.classList.toggle('searching', !!q)
  document.querySelector('#settingsTabs').classList.toggle('searching', !!q)
  if (!q) { document.querySelectorAll('.tab-body .no-hit').forEach(n => n.classList.remove('no-hit')); showTab(document.querySelector('#settingsTabs button.on')?.dataset.tab || 'general'); return }
  if (!searchSettings.ready) { searchSettings.ready = true; renderQuorumSettings(); renderLevels(); renderPrompts(); await renderLocalModels() }
  let hits = 0
  document.querySelectorAll('.tab-body section').forEach(sec => {
    const title = document.querySelector(`#settingsTabs button[data-tab="${sec.dataset.pane}"]`).textContent
    sec.dataset.title = title
    let any = false
    for (const child of sec.children) {
      const hit = title.toLowerCase().includes(q) || child.textContent.toLowerCase().includes(q) || [...child.querySelectorAll('input,textarea')].some(i => (i.value || i.placeholder || '').toLowerCase().includes(q)) || [...child.querySelectorAll('option')].some(o => o.textContent.toLowerCase().includes(q))
      child.classList.toggle('no-hit', !hit); if (hit) any = true
    }
    sec.classList.toggle('on', any); if (any) hits++
  })
  $('#settingsNoHits').classList.toggle('hidden', hits > 0)
}
function renderPrompts() {
  const box = $('#promptList'); box.innerHTML = ''
  const list = state.settings.prompts || []
  if (!list.length) box.appendChild(el('div', 'muted small-print', 'No saved prompts yet.'))
  list.forEach((p, i) => {
    const row = el('div', 'prompt-row', `${ICON.prompt}<div><b>${esc(p.title)}</b><small>${esc(p.text.slice(0, 160))}</small>${p.modelId ? `<small class="muted">Uses ${esc(modelById(p.modelId).label)}</small>` : ''}</div>`)
    const ed = el('button', 'icon-btn', ICON.edit); ed.title = 'Edit'; ed.onclick = () => editPrompt(i)
    const x = el('button', 'icon-btn', ICON.x); x.title = 'Delete'; x.onclick = () => { if (confirm(`Delete the saved prompt "${p.title}"?`)) { if (editingPrompt === i) stopEditingPrompt(); saveSetting({ prompts: list.filter((_, k) => k !== i) }).then(renderPrompts) } }
    if (editingPrompt === i) row.classList.add('editing')
    row.append(ed, x); box.appendChild(row)
  })
  fillModelSelect($('#prModel'), 'Keep the current model')
  renderStarters()
}
let editingPrompt = null
function editPrompt(i) {
  const p = state.settings.prompts[i]; if (!p) return
  editingPrompt = i
  $('#prTitle').value = p.title; $('#prText').value = p.text; $('#prModel').value = p.modelId || ''
  $('#prStarter').checked = (state.settings.starters || []).some(s => s.title === p.title && s.text === p.text)
  $('#prAdd').textContent = 'Save changes'; $('#prCancel').hidden = false
  renderPrompts(); $('#prText').focus(); $('#prTitle').scrollIntoView({ block: 'center' })
}
function stopEditingPrompt() {
  editingPrompt = null
  $('#prTitle').value = ''; $('#prText').value = ''; $('#prStarter').checked = false
  $('#prAdd').textContent = 'Save prompt'; $('#prCancel').hidden = true
}
async function addPrompt() {
  const title = $('#prTitle').value.trim(), text = $('#prText').value.trim()
  if (!title || !text) { toast('A saved prompt needs a name and text'); return }
  const p = { title, text, modelId: $('#prModel').value || null }
  const list = [...(state.settings.prompts || [])]
  let starters = [...(state.settings.starters || [])]
  if (editingPrompt !== null && list[editingPrompt]) {
    // Update in place; a matching start-screen card follows the edit, or goes if the box was unticked.
    const old = list[editingPrompt]; list[editingPrompt] = p
    const k = starters.findIndex(s => s.title === old.title && s.text === old.text)
    if (k >= 0) { if ($('#prStarter').checked) starters[k] = { ...starters[k], ...p }; else starters.splice(k, 1) }
    else if ($('#prStarter').checked) starters.push({ ...p })
  } else {
    list.push(p)
    if ($('#prStarter').checked) starters.push({ ...p })
  }
  await saveSetting({ prompts: list, starters })
  stopEditingPrompt()
  if (!state.chat) renderThread()
  renderPrompts()
}
async function renderUsage() {
  const box = $('#usageBox'); box.innerHTML = '<div class="muted small-print">Adding up...</div>'
  const u = await window.hub.usage()
  const month = new Date().toISOString().slice(0, 7)
  const rows = (obj, sortByKey) => Object.entries(obj).sort((a, b) => sortByKey ? b[0].localeCompare(a[0]) : b[1] - a[1]).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${money(v)}</td></tr>`).join('')
  box.innerHTML = `<div class="stats"><div><span>This month</span><b>${money(u.byMonth[month] || 0)}</b></div><div><span>All time</span><b>${money(u.total)}</b></div></div>
    ${u.total ? `<h4>By model</h4><table class="usage">${rows(u.byModel)}</table><h4>By month</h4><table class="usage">${rows(u.byMonth, true)}</table>` : '<p class="muted small-print">No Claude use recorded yet.</p>'}`
}
async function refreshStatus() {
  state.status = await window.hub.toolStatus()
  const s = state.status
  const item = (name, on) => `<span><i class="${on ? 'on' : 'off'}"></i>${name}</span>`
  $('#status').innerHTML = item('Local', s.ollama) + item('Claude', s.claude) + item('Gemini', s.gemini) + item('ChatGPT', s.codex)
}
async function reloadModels() {
  ;[state.models, state.allModels] = await Promise.all([window.hub.models(), window.hub.models({ includeHidden: true })])
  state.quorumSel = state.quorumSel.filter(id => state.models.some(m => m.id === id))
  renderComposer()
}

// ---------- wiring ----------
function wire() {
  const input = $('#input')
  input.addEventListener('input', autosize)
  input.addEventListener('keydown', e => {
    if ($('#slashMenu').classList.contains('on') && state.slash) {
      if (e.key === 'ArrowDown') { e.preventDefault(); return moveSlash(1) }
      if (e.key === 'ArrowUp') { e.preventDefault(); return moveSlash(-1) }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); return pickSlash(state.slash.index) }
      if (e.key === 'Escape') { e.preventDefault(); return closeMenus() }
    }
    if (e.key !== 'Enter' || e.isComposing) return
    const ctrlMode = state.settings.sendKey === 'ctrl'
    if ((ctrlMode && e.ctrlKey) || (!ctrlMode && !e.shiftKey && !e.ctrlKey)) { e.preventDefault(); submit() }
  })
  input.addEventListener('paste', e => {
    const files = [...(e.clipboardData?.files || [])].map(f => window.hub.pathOf(f)).filter(Boolean)
    if (files.length) { e.preventDefault(); state.files.push(...files.filter(p => !state.files.includes(p))); renderComposer() }
  })
  $('#send').onclick = submit
  $('#pauseBtn').onclick = () => { if (state.chat && runningChats.has(state.chat.id)) window.hub.pause(state.chat.id) }
  $('#openMissions').onclick = openMissions
  $('#closeMissions').onclick = () => $('#missionsBack').classList.remove('on')
  $('#workbenchBtn').onclick = () => toggleWorkbench()
  $('#wbCloseBtn').onclick = () => toggleWorkbench(false)
  $('#wbRefreshBtn').onclick = () => refreshWorkbenchList()
  $('#wbPickFileBtn').onclick = async () => {
    try {
      const doc = await window.hub.workbenchPickFile(wbCtx())
      if (!doc) return
      wbState.active = doc; wbState.dirty = false; wbState.xlsxSheet = 0; wbState.pdfTextMode = false; wbState.pdfTextCache = null
      $('#wbBanner').classList.add('hidden')
      await refreshWorkbenchList(true)
      renderWorkbench()
    } catch (e) { toast(errText(e), 6000) }
  }
  $('#wbPickFolderBtn').onclick = async () => {
    try {
      const res = await window.hub.workbenchPickFolder()
      if (!res) return
      wbState.folder = res.folder
      await refreshWorkbenchList(true)
      toast(`Workbench browsing ${res.folder}`)
    } catch (e) { toast(errText(e), 6000) }
  }
  $('#wbSyncChatCwd').onclick = async () => {
    if (!wbState.folder) return
    const c = await ensureChat()
    state.chat = await window.hub.updateChat(c.id, { cwd: wbState.folder })
    renderHeader(); await refreshWorkbenchList(true)
    toast(`Chat working folder set to ${wbState.folder}`)
  }
  $('#wbResetFolder').onclick = async () => {
    wbState.folder = null
    await refreshWorkbenchList(true)
    toast('Workbench synced back to chat folder')
  }
  $('#wbFileSelect').onchange = e => { if (e.target.value) loadWorkbenchFile(e.target.value) }
  $('#wbOpenExtBtn').onclick = () => { if (wbState.active) window.hub.openFile(wbState.active.path) }
  // Drag and drop any file directly onto the Workbench pane to open it immediately.
  const wbPane = $('#workbenchPane')
  wbPane.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); wbPane.classList.add('drag-over') })
  wbPane.addEventListener('dragleave', () => wbPane.classList.remove('drag-over'))
  wbPane.addEventListener('drop', async e => {
    e.preventDefault(); e.stopPropagation(); wbPane.classList.remove('drag-over')
    const first = [...(e.dataTransfer?.files || [])].map(f => window.hub.pathOf(f)).find(Boolean)
    if (first) await openInWorkbench(first)
  })
  const openNewWorkbenchModal = () => {
    const folder = wbState.folder || wbState.cwd || effectiveNow().cwd || ''
    $('#wbNewName').value = 'analysis.py'
    $('#wbNewFolder').value = folder
    $('#wbNewError').textContent = ''
    $('#wbNewError').classList.add('hidden')
    $('#wbNewBack').classList.add('on')
    const inp = $('#wbNewName')
    inp.focus()
    const dot = inp.value.lastIndexOf('.')
    inp.setSelectionRange(0, dot > 0 ? dot : inp.value.length)
  }
  const createNewWorkbenchFile = async () => {
    const rel = $('#wbNewName').value.trim()
    const folder = $('#wbNewFolder').value.trim() || wbState.folder || wbState.cwd || undefined
    const errEl = $('#wbNewError')
    if (!rel) {
      errEl.textContent = 'Enter a file name (for example analysis.py or notes.md).'
      errEl.classList.remove('hidden')
      $('#wbNewName').focus()
      return
    }
    const btn = $('#wbNewCreate')
    btn.disabled = true
    errEl.classList.add('hidden')
    try {
      const ctx = { ...wbCtx(), ...(folder ? { folder } : {}) }
      const doc = await window.hub.workbenchCreate({ ...ctx, relPath: rel })
      if (folder && folder !== wbState.chatCwd) wbState.folder = folder
      wbState.active = doc; wbState.dirty = false
      $('#wbNewBack').classList.remove('on')
      await refreshWorkbenchList(true)
      $('#wbFileSelect').value = doc.path
      renderWorkbench()
      toast(`Created ${doc.rel}`)
    } catch (e) {
      errEl.textContent = errText(e)
      errEl.classList.remove('hidden')
    } finally {
      btn.disabled = false
    }
  }
  $('#wbNewBtn').onclick = openNewWorkbenchModal
  $('#wbNewCancel').onclick = () => $('#wbNewBack').classList.remove('on')
  $('#wbNewCreate').onclick = createNewWorkbenchFile
  $('#wbNewName').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); createNewWorkbenchFile() }
    if (e.key === 'Escape') { e.preventDefault(); $('#wbNewBack').classList.remove('on') }
  })
  $('#wbNewPickFolder').onclick = async () => {
    try {
      const res = await window.hub.workbenchPickFolder()
      if (res?.folder) $('#wbNewFolder').value = res.folder
    } catch (e) { toast(errText(e), 6000) }
  }
  document.querySelectorAll('#wbNewTypes button').forEach(btn => {
    btn.onclick = () => {
      const ext = btn.dataset.ext || '.py'
      const inp = $('#wbNewName')
      const cur = inp.value.trim() || 'untitled'
      const next = /\.[^\\/.\s]+$/.test(cur) ? cur.replace(/\.[^\\/.\s]+$/, ext) : `${cur}${ext}`
      inp.value = next
      inp.focus()
      const dot = inp.value.lastIndexOf('.')
      inp.setSelectionRange(0, dot > 0 ? dot : inp.value.length)
    }
  })
  const divider = $('#splitDivider')
  divider.addEventListener('mousedown', e => {
    e.preventDefault(); divider.classList.add('dragging')
    const onMove = ev => {
      const total = document.querySelector('.app').getBoundingClientRect()
      const pct = Math.min(70, Math.max(26, ((total.right - ev.clientX) / total.width) * 100))
      wbPane.style.width = `${pct}%`
    }
    const onUp = () => { divider.classList.remove('dragging'); window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp) }
    window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp)
  })
  $('#missionNewBtn').onclick = () => showNewMissionEditor()
  $('#toolSyllabusBtn').onclick = showSyllabusReviser
  $('#toolGraderBtn').onclick = showRubricGrader
  $('#toolExamBtn').onclick = showExamGenerator
  $('#toolStudyGuideBtn').onclick = showStudyGuideBuilder
  $('#noteRecorderBtn').onclick = openNoteRecorder
  $('#recCancel').onclick = () => { if (recState.recorder?.state === 'recording') recState.recorder.stop(); $('#noteRecBack').classList.remove('on') }
  $('#recStartBtn').onclick = startAudioRecording
  $('#recPauseBtn').onclick = () => {
    if (!recState.recorder) return
    if (recState.recorder.state === 'recording') { recState.recorder.pause(); $('#recPauseBtn').textContent = 'Resume' }
    else if (recState.recorder.state === 'paused') { recState.recorder.resume(); $('#recPauseBtn').textContent = 'Pause' }
  }
  $('#recStopBtn').onclick = () => { if (recState.recorder && recState.recorder.state !== 'inactive') recState.recorder.stop() }
  $('#recSaveBtn').onclick = async () => {
    const transcript = $('#recTranscript').value.trim()
    if (!transcript) { toast('Record audio or enter a transcript first'); return }
    const btn = $('#recSaveBtn'); btn.disabled = true; btn.textContent = 'Summarizing locally...'
    try {
      const tags = $('#recNoteTags').value.split(',').map(s => s.trim()).filter(Boolean)
      const links = $('#recNoteLinks').value.split(',').map(s => s.trim()).filter(Boolean)
      const project = projectById(state.chat?.projectId || state.newProjectId)?.name || ''
      const res = await window.hub.summarizeAudioNote({
        title: $('#recNoteTitle').value.trim() || 'Voice Note',
        transcript,
        mode: $('#recNoteMode').value,
        tags,
        links,
        project,
        saveToObsidian: true,
      })
      $('#recResult').innerHTML = `<div class="mission-card"><b>Saved to Obsidian:</b> ${esc(res.obsidian?.rel || '')}</div>`
      toast(`Saved note to Obsidian: ${res.obsidian?.rel || ''}`)
    } catch (e) { toast(errText(e), 7000) } finally { btn.disabled = false; btn.textContent = 'Summarize locally & save to Obsidian' }
  }
  $('#citeClose').onclick = () => $('#citeBack').classList.remove('on')
  $('#citeCopyBib').onclick = () => { if (lastCitationAudit?.bibtex) { navigator.clipboard.writeText(lastCitationAudit.bibtex); toast('Copied BibTeX') } else toast('No verified entries to export') }
  $('#citeCopyRis').onclick = () => { if (lastCitationAudit?.ris) { navigator.clipboard.writeText(lastCitationAudit.ris); toast('Copied RIS (Zotero-ready)') } else toast('No verified entries to export') }
  $('#citeSaveObsidian').onclick = async () => {
    if (!lastCitationAudit) return
    const lines = (lastCitationAudit.results || []).map(r => `- **${r.kind.toUpperCase()}: ${r.id}** [${r.status}] — ${r.record?.title || 'Not found'}${r.issues?.length ? ` (${r.issues.join('; ')})` : ''}`)
    const body = `## Citation Verification Audit\n\n${$('#citeSummary').textContent}\n\n${lines.join('\n')}${lastCitationAudit.bibtex ? `\n\n### BibTeX\n\`\`\`bibtex\n${lastCitationAudit.bibtex}\n\`\`\`` : ''}`
    await saveAnswerToObsidian(body, `${lastCitationAudit.title || 'Citation'} Audit`, ['citations', 'literature'])
  }
  $('#ragAddBtn').onclick = async () => {
    try {
      const col = await window.hub.ragAdd({})
      if (!col) return
      toast(`Added "${col.name}" — click Index now to build local embeddings`)
      await renderLibrarySettings()
    } catch (e) { toast(errText(e), 6000) }
  }
  $('#ragAddObsidianBtn').onclick = async () => {
    const vault = $('#setObsidianVault').value.trim() || state.settings.obsidianVault
    if (!vault) { toast('Choose your Obsidian vault folder below first'); return }
    try {
      const col = await window.hub.ragAdd({ name: 'Obsidian Vault', folder: vault })
      if (!col) return
      await renderLibrarySettings()
      toast('Added Obsidian Vault — indexing now...')
      const res = await window.hub.ragIndex(col.id)
      $('#ragProgressText').textContent = `Indexed Obsidian Vault: ${res.totalFiles} files, ${res.totalChunks} chunks (${res.mode}).`
      await renderLibrarySettings()
    } catch (e) { toast(errText(e), 7000) }
  }
  $('#ragSearchBtn').onclick = async () => {
    const q = $('#ragSearchInput').value.trim()
    if (!q) return
    const out = $('#ragSearchResults'); out.innerHTML = '<div class="muted small-print">Searching locally...</div>'
    try {
      const res = await window.hub.ragSearch({ query: q, topK: 6 })
      out.innerHTML = ''
      if (!res.results?.length) { out.appendChild(el('div', 'muted small-print', 'No matching passages found.')); return }
      for (const r of res.results) {
        const card = el('div', 'mission-card', `<div class="lm-head"><b>${esc(r.fileName)}</b><span class="muted small-print">${esc(r.locator)} · score ${r.score} (${esc(res.mode)})</span></div><p class="small-print">${esc(r.text.slice(0, 320))}${r.text.length > 320 ? '…' : ''}</p>`)
        out.appendChild(card)
      }
    } catch (e) { out.innerHTML = `<div class="error">${esc(errText(e))}</div>` }
  }
  $('#pickObsidianVault').onclick = async () => { const d = await window.hub.pickFolder(); if (d) { await saveSetting({ obsidianVault: d }); $('#setObsidianVault').value = d; toast(`Obsidian vault set to ${d}`) } }
  $('#setObsidianSubfolder').onchange = e => saveSetting({ obsidianSubfolder: e.target.value.trim() || 'Quorum Notes' })
  $('#returnAutoChip').onclick = () => { setModel('auto'); toast('Returned to Auto (local-first)') }
  $('#newChat').onclick = () => newChat()
  $('#attach').onclick = async () => { const f = await window.hub.pickFiles(); state.files.push(...f.filter(p => !state.files.includes(p))); renderComposer() }
  $('#bookSources').onclick = async () => { const f = await window.hub.pickTeachingFiles('books'); state.files.push(...f.filter(p => !state.files.includes(p))); renderComposer() }
  $('#courseSources').onclick = async () => { const f = await window.hub.pickTeachingFiles('course'); state.files.push(...f.filter(p => !state.files.includes(p))); renderComposer() }
  $('#slashBtn').onclick = e => { e.stopPropagation(); openSlash('', true) }
  $('#modelPill').onclick = e => { e.stopPropagation(); openModelMenu($('#modelPill')) }
  $('#quorumToggle').onclick = e => { e.stopPropagation(); if (!state.quorumOn) setQuorum(true); openQuorumMenu($('#quorumToggle')) }
  $('#search').addEventListener('input', e => { state.filter = e.target.value; renderSidebar() })
  $('#toggleSidebar').onclick = () => document.body.classList.toggle('collapsed')
  $('#chatTitle').addEventListener('dblclick', startRename)
  $('#chatTitle').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); finishRename(true) } if (e.key === 'Escape') finishRename(false) })
  $('#chatTitle').addEventListener('blur', () => finishRename(true))
  $('#folderChip').onclick = async () => {
    const dir = await window.hub.pickFolder(); if (!dir) return
    const c = await ensureChat()
    state.chat = await window.hub.updateChat(c.id, { cwd: dir })
    renderHeader(); toast('Claude will work in ' + dir)
  }
  $('#permChip').onclick = e => { e.stopPropagation(); openPermMenu($('#permChip')) }
  $('#exportBtn').onclick = e => { e.stopPropagation(); if (state.chat) saveMenu($('#exportBtn'), null) }
  $('#chatSettingsBtn').onclick = openChatSettings
  $('#csCancel').onclick = () => $('#chatSettingsBack').classList.remove('on')
  $('#csSave').onclick = saveChatSettings
  $('#csPickCwd').onclick = async () => { const d = await window.hub.pickFolder(); if (d) $('#csCwd').value = d }
  $('#csClearCwd').onclick = () => { $('#csCwd').value = '' }
  $('#pjCancel').onclick = () => $('#projectBack').classList.remove('on')
  $('#pjSave').onclick = saveProject
  $('#pjPickCwd').onclick = async () => { const d = await window.hub.pickFolder(); if (d) $('#pjCwd').value = d }
  $('#pjPickVenv').onclick = async () => { const d = await window.hub.pickFolder(); if (d) $('#pjPythonVenv').value = d }
  $('#pjCheckSci').onclick = async () => {
    $('#pjSciStatus').textContent = 'Checking Python and R packages...'
    try {
      const env = await window.hub.discoverScience({ workspaceRoot: $('#pjCwd').value || state.settings.defaultCwd, projectVenv: $('#pjPythonVenv').value.trim() || null })
      $('#pjSciStatus').textContent = formatScienceSummary(env)
    } catch (e) { $('#pjSciStatus').textContent = errText(e) }
  }
  $('#pjCreateVenv').onclick = async () => {
    const cwd = $('#pjCwd').value.trim()
    if (!cwd) { toast('Choose a project folder first'); return }
    $('#pjSciStatus').textContent = 'Creating .venv in project folder...'
    try {
      const res = await window.hub.createProjectVenv({ workspaceRoot: cwd })
      $('#pjPythonVenv').value = res.venvDir
      $('#pjSciStatus').textContent = `${res.created ? 'Created' : 'Found existing'} ${res.venvDir}. ${formatScienceSummary(res.environment)}`
      toast(res.created ? 'Created project .venv' : 'Using existing project .venv')
    } catch (e) { $('#pjSciStatus').textContent = errText(e); toast(errText(e), 6000) }
  }
  $('#pjResetBudget').onclick = async () => {
    if (!editingProject?.id || !confirm('Reset recorded cumulative budget usage for this project?')) return
    editingProject = await window.hub.resetProjectBudget(editingProject.id)
    $('#pjBudgetUsage').textContent = 'Usage reset to 0.'
    $('#pjResetBudget').classList.add('hidden')
    await refreshChats()
  }
  $('#pjDelete').onclick = async () => {
    if (!editingProject?.id || !confirm(`Delete the project "${editingProject.name}"? Its chats are kept and move out of the project.`)) return
    await window.hub.deleteProject(editingProject.id)
    $('#projectBack').classList.remove('on')
    await refreshChats(); if (state.chat) state.chat = await window.hub.getChat(state.chat.id); renderHeader()
  }
  $('#openSettings').onclick = () => openSettings()
  $('#closeSettings').onclick = () => $('#settingsBack').classList.remove('on')
  document.querySelectorAll('#settingsTabs button').forEach(b => { b.onclick = () => { $('#settingsSearch').value = ''; searchSettings(''); showTab(b.dataset.tab) } })
  $('#skillImportGithub').onclick = importGitHubSkill
  $('#skillBrowseGitHub').onclick = browseGitHubSkills
  $('#skillCheckUpdates').onclick = checkSkillUpdates
  $('#templateImport').onclick = async () => {
    const button = $('#templateImport'); button.disabled = true
    try {
      const item = await window.hub.importTemplate({ name: $('#templateName').value.trim(), category: $('#templateCategory').value.trim() })
      if (!item) return
      $('#templateName').value = ''; toast(`Imported ${item.name} as version ${item.version}. Original left unchanged.`); await renderTemplateLibrary()
    } catch (e) { toast(errText(e), 7000) } finally { button.disabled = false }
  }
  $('#skillImportFolder').onclick = async () => {
    const button = $('#skillImportFolder'); button.disabled = true
    try {
      const result = await window.hub.importSkillFromFolder()
      if (!result) return
      toast(`Imported ${result.name}. Review it before enabling.`)
      await refreshSkills(); await renderSkillManager(); await inspectSkill(result.id)
    } catch (e) { toast(errText(e), 7000) } finally { button.disabled = false }
  }
  $('#skillImportZip').onclick = async () => {
    const button = $('#skillImportZip'); button.disabled = true
    try {
      const result = await window.hub.importSkillFromZip()
      if (!result) return
      toast(`Imported ${result.name}. Review it before enabling.`)
      await refreshSkills(); await renderSkillManager(); await inspectSkill(result.id)
    } catch (e) { toast(errText(e), 7000) } finally { button.disabled = false }
  }
  for (const id of ['settingsBack', 'chatSettingsBack', 'projectBack', 'missionsBack', 'wbNewBack', 'citeBack', 'noteRecBack']) $('#' + id).addEventListener('mousedown', e => { if (e.target.id === id) $('#' + id).classList.remove('on') })
  $('#setModel').onchange = e => saveSetting({ defaultModel: e.target.value })
  $('#setPermission').onchange = e => saveSetting({ permission: e.target.value })
  $('#setTheme').onchange = e => saveSetting({ theme: e.target.value })
  $('#setSize').onchange = e => saveSetting({ fontSize: e.target.value })
  $('#setSendKey').onchange = e => saveSetting({ sendKey: e.target.value })
  $('#setInputNotifications').onchange = e => saveSetting({ inputNotifications: e.target.checked })
  $('#pickCwd').onclick = async () => { const d = await window.hub.pickFolder(); if (d) { await saveSetting({ defaultCwd: d }); $('#setCwd').value = d } }
  $('#setName').onchange = e => saveSetting({ displayName: e.target.value.trim() }).then(() => !state.chat && renderThread())
  $('#setAbout').onchange = e => saveSetting({ aboutMe: e.target.value })
  $('#setStyle').onchange = e => saveSetting({ responseStyle: e.target.value })
  $('#setAutoCompare').onchange = e => saveSetting({ autoCompare: e.target.checked })
  $('#slidesToggle').onclick = e => { e.stopPropagation(); setSlides(!state.slidesOn); if (state.slidesOn) loadDeckInfo() }
  $('#dkTemplate').onchange = e => { if (e.target.value === '__add') addTemplateFlow() }
  $('#dkFresh').onchange = () => renderComposer()
  $('#setDeckModel').onchange = e => saveSetting({ deckModel: e.target.value })
  $('#setDeckReview').onchange = e => saveSetting({ deckReviewModel: e.target.value })
  $('#setDeckTemplate').onchange = e => saveSetting({ deckTemplate: e.target.value })
  $('#setDeckArc').onchange = e => saveSetting({ deckArc: e.target.value })
  $('#setDeckMinutes').onchange = e => saveSetting({ deckMinutes: +e.target.value || 12 })
  $('#setDeckDir').onchange = e => saveSetting({ deckPrepDir: e.target.value.trim() }).then(renderSlidesSettings)
  $('#setPython').onchange = e => saveSetting({ pythonPath: e.target.value.trim() || 'python' })
  $('#checkScienceEnv').onclick = async () => {
    $('#scienceEnvStatus').textContent = 'Checking Python and R packages...'
    try { $('#scienceEnvStatus').textContent = formatScienceSummary(await window.hub.discoverScience({ workspaceRoot: effectiveNow().cwd })) }
    catch (e) { $('#scienceEnvStatus').textContent = errText(e) }
  }
  $('#addTemplate').onclick = () => addTemplateFlow().then(renderSlidesSettings)
  $('#setJudge').onchange = e => saveSetting({ judgeModel: e.target.value })
  $('#autoAddBtn').onclick = () => { const id = $('#autoAdd').value; if (id) saveSetting({ autoLadder: [...state.settings.autoLadder, id] }).then(renderAutoSettings) }
  $('#autoReset').onclick = async () => { const d = await window.hub.settingsDefaults(); await saveSetting({ autoLadder: d.autoLadder }); renderAutoSettings() }
  $('#setAutoRouter').onchange = e => saveSetting({ autoRouter: e.target.value })
  $('#setAutoCode').onchange = e => saveSetting({ autoCodeModel: e.target.value })
  $('#setAutoCloud').onchange = e => saveSetting({ autoCloud: e.target.value })
  $('#faLocal').onchange = e => saveSetting({ fileAccess: { ...state.settings.fileAccess, local: e.target.checked } }).then(renderHeader)
  $('#faWeb').onchange = e => saveSetting({ fileAccess: { ...state.settings.fileAccess, web: e.target.checked } })
  $('#faCloud').onchange = e => saveSetting({ fileAccess: { ...state.settings.fileAccess, cloud: e.target.checked } }).then(renderHeader)
  $('#setAutoCheck').onchange = e => saveSetting({ autoCheck: e.target.checked })
  $('#setAutoTitle').onchange = e => saveSetting({ autoTitle: e.target.checked })
  $('#setAutoMinutes').onchange = e => saveSetting({ autoMinutes: Math.max(0, +e.target.value || 0) })
  $('#saveResourceBudget').onclick = async () => {
    try { await saveSetting({ resourceBudget: readTaskResourceBudget() }); toast('Task budget saved') }
    catch (e) { toast(errText(e), 6000) }
  }
  $('#setCompareRules').onchange = e => saveSetting({ compareRules: e.target.value })
  $('#setCheckRules').onchange = e => saveSetting({ checkRules: e.target.value })
  const defaults = () => window.hub.settingsDefaults()
  $('#resetCompare').onclick = async () => { const d = await defaults(); await saveSetting({ compareRules: d.compareRules }); renderQuorumSettings() }
  $('#resetCheck').onclick = async () => { const d = await defaults(); await saveSetting({ checkRules: d.checkRules }); renderQuorumSettings() }
  $('#addLevel').onclick = addLevel
  $('#resetLevels').onclick = async () => { if (!confirm('Put the permission levels back to Safe, Figures and Full? Levels you added are removed.')) return; const d = await defaults(); await saveSetting({ permissionLevels: d.permissionLevels, permission: 'safe' }); renderLevels() }
  $('#connMode').onchange = e => saveSetting({ connectors: e.target.value === 'custom' ? (connCache || []).filter(c => c.research).map(c => c.name) : null }).then(() => renderConnectors())
  $('#connSearch').addEventListener('input', () => renderConnectors())
  $('#connRefresh').onclick = () => renderConnectors(true)
  $('#ghRecheck').onclick = () => renderSources()
  $('#ghSignIn').onclick = () => window.hub.githubSignIn()
  $('#addStarter').onclick = async () => { await saveSetting({ starters: [...(state.settings.starters || []), { title: '', text: '', modelId: null }] }); renderStarters(); $('#starterList').lastElementChild?.querySelector('.st-title')?.focus() }
  $('#resetStarters').onclick = async () => { if (!confirm('Put the start screen cards back to the defaults?')) return; const d = await defaults(); await saveSetting({ starters: d.starters }); renderStarters(); if (!state.chat) renderThread() }
  $('#settingsSearch').addEventListener('input', e => searchSettings(e.target.value))
  $('#pullBtn').onclick = startPull
  $('#pullName').addEventListener('keydown', e => { if (e.key === 'Enter') startPull() })
  $('#prAdd').onclick = addPrompt
  $('#prCancel').onclick = () => { stopEditingPrompt(); renderPrompts() }
  $('#lightbox').onclick = () => $('#lightbox').classList.remove('on')
  document.addEventListener('click', e => { if (!e.target.closest('.popover')) closeMenus() })
  document.addEventListener('keydown', e => {
    const k = e.key.toLowerCase()
    if (e.ctrlKey && k === 'n') { e.preventDefault(); newChat() }
    if (e.ctrlKey && k === 'b') { e.preventDefault(); document.body.classList.toggle('collapsed') }
    if (e.ctrlKey && k === 'k') { e.preventDefault(); $('#search').focus() }
    if (e.ctrlKey && k === 'q') { e.preventDefault(); setQuorum(!state.quorumOn) }
    if (e.ctrlKey && e.shiftKey && k === 's') { e.preventDefault(); setSlides(!state.slidesOn); if (state.slidesOn) loadDeckInfo() }
    if (e.ctrlKey && e.key === ',') { e.preventDefault(); openSettings() }
    if (e.ctrlKey && e.key === '\\') { e.preventDefault(); toggleWorkbench() }
    if (e.key === 'Escape') { closeMenus(); document.querySelectorAll('.modal-back.on, .lightbox.on').forEach(m => m.classList.remove('on')) }
  })
  // Drag and drop files anywhere on the chat.
  const main = $('#main'); let depth = 0
  main.addEventListener('dragenter', e => { e.preventDefault(); depth++; $('#dropOverlay').classList.add('on') })
  main.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; $('#dropOverlay').classList.remove('on') } })
  main.addEventListener('dragover', e => e.preventDefault())
  main.addEventListener('drop', e => {
    e.preventDefault(); depth = 0; $('#dropOverlay').classList.remove('on')
    for (const f of e.dataTransfer.files) { const p = window.hub.pathOf(f); if (p && !state.files.includes(p)) state.files.push(p) }
    renderComposer(); $('#input').focus()
  })
}

async function init() {
  wire()
  state.settings = await window.hub.settings()
  applyLook()
  await Promise.all([reloadModels(), refreshStatus(), window.hub.skills().then(s => { state.skills = s }), loadDeckInfo()])
  state.quorumSel = (state.settings.quorumModels || []).filter(id => state.models.some(m => m.id === id))
  await refreshChats()
  setInterval(refreshStatus, 30000)
  if (state.chats[0] && Date.now() - state.chats[0].updated < 6 * 3600e3) await openChat(state.chats[0].id)
  else newChat()
}
init()
