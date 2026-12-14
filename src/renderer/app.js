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
    const o = el('button', '', ICON.open); o.title = 'Open'; o.onclick = () => window.hub.openFile(f)
    const r = el('button', '', ICON.folder); r.title = 'Show in folder'; r.onclick = () => window.hub.revealFile(f)
    c.append(o, r); chips.appendChild(c)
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
  if (runningChats.has(c.id)) item.appendChild(el('span', 'spin'))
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
function openProject(p, moveChatId = null) {
  editingProject = p ? { ...p } : { name: '', cwd: null, permission: null, modelId: null, instructions: '' }
  moveAfterSave = moveChatId
  $('#projectTitle').textContent = p ? 'Project settings' : 'New project'
  $('#pjName').value = editingProject.name
  $('#pjCwd').value = editingProject.cwd || ''
  fillModelSelect($('#pjModel'), `Default (${modelById(state.settings.defaultModel).label})`); $('#pjModel').value = editingProject.modelId || ''
  fillPermSelect($('#pjPermission'), `Default (${permLabel(state.settings.permission)})`); $('#pjPermission').value = editingProject.permission || ''
  $('#pjInstructions').value = editingProject.instructions || ''
  $('#pjDelete').classList.toggle('hidden', !p)
  $('#projectBack').classList.add('on')
  setTimeout(() => $('#pjName').focus(), 50)
}
async function saveProject() {
  const name = $('#pjName').value.trim()
  if (!name) { toast('Give the project a name'); return }
  const saved = await window.hub.saveProject({ ...editingProject, name, cwd: $('#pjCwd').value || null, modelId: $('#pjModel').value || null,
    permission: $('#pjPermission').value || null, instructions: $('#pjInstructions').value })
  $('#projectBack').classList.remove('on')
  if (moveAfterSave) await window.hub.updateChat(moveAfterSave, { projectId: saved.id })
  await refreshChats()
  if (state.chat) state.chat = await window.hub.getChat(state.chat.id)
  renderHeader()
}

// ---------- chat view ----------
async function openChat(id) {
  const chat = await window.hub.getChat(id)
  if (!chat) { toast('That chat could not be found'); refreshChats(); return }
  state.chat = chat
  state.modelId = chat.modelId
  state.newProjectId = null
  if (chat.isRunning) runningChats.add(id); else runningChats.delete(id)
  renderAll()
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
  return { cwd: p?.cwd || state.settings.defaultCwd, permission: p?.permission || state.settings.permission, project: p }
}
function renderHeader() {
  $('#chatTitle').textContent = state.chat?.title || 'New chat'
  const eff = effectiveNow()
  const p = state.chat ? projectById(state.chat.projectId) : projectById(state.newProjectId)
  const badge = $('#projectBadge'); badge.classList.toggle('hidden', !p); badge.textContent = p?.name || ''
  badge.onclick = () => p && openProject(p)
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
      docs.forEach(x => { const c = el('span', 'file-chip link', `${ICON.file}<span title="${esc(x.path)}">${esc(x.name)}</span>`); c.onclick = () => window.hub.openFile(x.path); f.appendChild(c) })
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
    lines.push(s.outcome === 'failed' ? `${who} couldn't answer: ${esc(s.note)}` : s.outcome === 'replaced' ? `${who} answered first; you asked for a stronger model` : `${who}'s answer fell short${s.note ? `: ${esc(s.note)}` : ''}`)
  }
  if (m.auto.note) lines.push(esc(m.auto.note))
  if (!m.pending && m.auto.checked) lines.push('A local check passed this answer')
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
window.hub.onStream(({ chatId, msgId, text, activity }) => {
  if (state.chat?.id !== chatId) return
  const m = findSlot(state.chat, msgId); if (!m) return
  m.text = text; m.activity = activity
  const node = document.querySelector(`[data-id="${msgId}"]`); if (!node) return
  const box = $('#messages')
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140
  const act = node.querySelector(':scope > .slot > .activity'); if (act) fillActivity(act, activity)
  const content = node.querySelector(':scope > .slot > .content')
  if (content && text) { content.innerHTML = ''; const b = md(text); b.classList.add('cursor'); content.appendChild(b) }
  if (atBottom) box.scrollTop = box.scrollHeight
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
  const send = $('#send')
  send.classList.toggle('stop', !!busy)
  send.innerHTML = busy ? ICON.stop : ICON.send
  send.title = busy ? 'Stop' : 'Send'
  send.disabled = !busy && !$('#input').value.trim()
  const tag = $('#skillTag')
  tag.classList.toggle('hidden', !state.skill)
  tag.innerHTML = state.skill ? `${ICON.skill}<span>Using skill: <b>${esc(state.skill)}</b></span>` : ''
  if (state.skill) { const x = el('button', '', ICON.x); x.title = 'Remove skill'; x.onclick = () => { state.skill = null; renderComposer() }; tag.appendChild(x) }
  const att = $('#attachments'); att.innerHTML = ''
  state.files.forEach((p, i) => {
    const isImg = IMG.test(p)
    const chip = el('span', 'file-chip' + (isImg ? ' img' : ''), isImg ? `<img src="${fileUrl(p)}" alt=""><span title="${esc(p)}">${esc(baseName(p))}</span>` : `${ICON.file}<span title="${esc(p)}">${esc(baseName(p))}</span>`)
    const x = el('button', '', ICON.x); x.title = 'Remove'; x.onclick = () => { state.files.splice(i, 1); renderComposer() }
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
    deck = { template, arc: $('#dkArc').value, minutes: +$('#dkMinutes').value || 12, fresh: $('#dkFresh').checked }
  }
  if (quorum && quorum.length < 2) { toast('Pick at least two models for the quorum'); return false }
  try {
    if (!state.chat) state.chat = await window.hub.createChat({ modelId: state.modelId, projectId: state.newProjectId })
    runningChats.add(state.chat.id)
    await window.hub.send({ chatId: state.chat.id, text, files, modelId: state.modelId, quorum, skill, deck })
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
  const skills = state.skills.filter(s => !f || s.name.toLowerCase().includes(f) || s.description.toLowerCase().includes(f)).map(s => ({ type: 'skill', ...s }))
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
    state.skill = it.name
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
}
async function openSettings(tab = 'general') {
  const s = state.settings
  fillModelSelect($('#setModel')); $('#setModel').value = s.defaultModel
  $('#setCwd').value = s.defaultCwd
  fillPermSelect($('#setPermission')); $('#setPermission').value = s.permission
  $('#setTheme').value = s.theme; $('#setSize').value = s.fontSize; $('#setSendKey').value = s.sendKey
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
  const skillOpts = state.skills.map(s => `<option value="${esc(s.name)}">${esc(s.name)}</option>`).join('')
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
    const drawSkills = skills => {
      list.innerHTML = skills.length ? '' : '<span class="muted">none</span>'
      for (const s of skills) { const c = el('span', 'tag-chip', `${esc(s)}`); const x = el('button', '', ICON.x); x.onclick = () => { const n = skills.filter(k => k !== s); save({ skills: n }); drawSkills(n) }; c.appendChild(x); list.appendChild(c) }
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
  $('#setAutoMinutes').value = s.autoMinutes ?? 3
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
  $('#newChat').onclick = () => newChat()
  $('#attach').onclick = async () => { const f = await window.hub.pickFiles(); state.files.push(...f.filter(p => !state.files.includes(p))); renderComposer() }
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
  $('#pjDelete').onclick = async () => {
    if (!editingProject?.id || !confirm(`Delete the project "${editingProject.name}"? Its chats are kept and move out of the project.`)) return
    await window.hub.deleteProject(editingProject.id)
    $('#projectBack').classList.remove('on')
    await refreshChats(); if (state.chat) state.chat = await window.hub.getChat(state.chat.id); renderHeader()
  }
  $('#openSettings').onclick = () => openSettings()
  $('#closeSettings').onclick = () => $('#settingsBack').classList.remove('on')
  document.querySelectorAll('#settingsTabs button').forEach(b => { b.onclick = () => { $('#settingsSearch').value = ''; searchSettings(''); showTab(b.dataset.tab) } })
  for (const id of ['settingsBack', 'chatSettingsBack', 'projectBack']) $('#' + id).addEventListener('mousedown', e => { if (e.target.id === id) $('#' + id).classList.remove('on') })
  $('#setModel').onchange = e => saveSetting({ defaultModel: e.target.value })
  $('#setPermission').onchange = e => saveSetting({ permission: e.target.value })
  $('#setTheme').onchange = e => saveSetting({ theme: e.target.value })
  $('#setSize').onchange = e => saveSetting({ fontSize: e.target.value })
  $('#setSendKey').onchange = e => saveSetting({ sendKey: e.target.value })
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
  $('#setAutoMinutes').onchange = e => saveSetting({ autoMinutes: Math.max(0, +e.target.value || 0) })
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
