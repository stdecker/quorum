// The conversation: messages, answers, checks and live updates.
'use strict'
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
  btn(w.project ? `Always allow in ${w.project}` : 'Always allow', 'always')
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
      if (!await doSend(text, (m.files || []).map(f => f.path), m.skill, m.id)) save.disabled = false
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
