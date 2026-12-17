// The message box, its menus, and the settings of the open chat.
'use strict'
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
  const activeSkillName = state.skill ? (state.skills.find(s => s.id === state.skill || s.name === state.skill)?.name || state.skill) : ''
  tag.innerHTML = state.skill ? `${ICON.skill}<span>Using skill: <b>${esc(activeSkillName)}</b></span>` : ''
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

async function doSend(text, files, skill, replaceFrom = null) {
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
    await window.hub.send({ chatId: state.chat.id, text, files, modelId: state.modelId, quorum, skill, deck, replaceFrom, activeFile: (wbState.open && wbState.active) ? wbState.active.path : null })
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

// ---------- slash menu: skills, guided workflows, and saved prompts ----------
function slashItems(q) {
  const f = q.toLowerCase()
  const prompts = (state.settings.prompts || []).filter(p => !f || p.title.toLowerCase().includes(f)).map(p => ({ type: 'prompt', ...p }))
  const workflows = (missionState.defs || [])
    .filter(w => !w.guide?.older).filter(w => !f || w.name.toLowerCase().includes(f) || w.id.toLowerCase().includes(f) || (w.description || '').toLowerCase().includes(f) || (w.domain || '').toLowerCase().includes(f))
    .map(w => ({ type: 'workflow', ...w }))
  const skills = state.skills.filter(s => s.enabled !== false && (!f || s.name.toLowerCase().includes(f) || s.description.toLowerCase().includes(f))).map(s => ({ type: 'skill', ...s }))
  return [...skills, ...workflows, ...prompts].slice(0, 45)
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
  if (!items.length) menu.appendChild(el('div', 'menu-empty', 'No skills, guided tasks or saved prompts match.'))
  let group = null
  items.forEach((it, i) => {
    const g = it.type === 'skill' ? 'Skills' : it.type === 'workflow' ? 'Guided tasks' : 'Saved prompts'
    if (g !== group) { group = g; menu.appendChild(el('div', 'menu-group', g)) }
    const title = it.type === 'skill' ? it.name : it.type === 'workflow' ? it.name : it.title
    const desc = it.type === 'skill' ? it.description : it.type === 'workflow' ? (it.description || `${it.steps} steps`) : it.text
    const icon = it.type === 'prompt' ? ICON.prompt : ICON.skill
    const b = el('button', 'menu-item' + (i === 0 ? ' sel' : ''), `${icon}<span><b>${esc(title)}</b><small>${esc((desc || '').slice(0, 140))}</small></span>`)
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
  const raw = input.value.trim()
  if (/^\/[\w:-]*$/.test(raw)) input.value = ''
  if (it.type === 'workflow') {
    const prefill = /^\/[\w:-]*$/.test(raw) ? '' : raw
    if (prefill) input.value = ''
    autosize()
    openTaskScreen('work', it.id, prefill)
    return
  }
  if (it.type === 'skill') {
    state.skill = it.id || it.name
    const kind = modelById(state.modelId).kind
    if (!state.quorumOn && kind === 'ollama') toast(`${it.name}'s instructions will be given to ${modelById(state.modelId).label} with this message`)
    renderComposer()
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
