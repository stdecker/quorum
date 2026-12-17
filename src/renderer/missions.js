// Guided tasks and Teaching: two start screens that share one window, plus the pages for starting, following and finishing a task.
'use strict'
const missionState = { screen: 'work', defs: [], runs: [], selectedRunId: null, liveStream: {}, starting: false }
const RUN_STATUS = { queued: 'Waiting', running: 'Working', 'needs-feedback': 'Needs your answer', 'needs-approval': 'Needs your OK', paused: 'Paused', failed: 'Stopped on an error', completed: 'Done' }
const LIT_SOURCES = { pubmed: 'PubMed', openalex: 'OpenAlex', biorxiv: 'bioRxiv', medrxiv: 'medRxiv', clinicaltrials: 'ClinicalTrials.gov' }
const SCREENS = {
  work: { title: 'Guided tasks', intro: 'Pick what you want done. Quorum works through the steps and stops to ask you when it needs a decision.', groups: ['Research', 'Writing', 'Clinical studies'] },
  teaching: { title: 'Teaching', intro: 'Pick what you want done. Grading never leaves this computer.', groups: ['Grading', 'Make material', 'Sessions and slides'] },
}
// Cards that open a tool instead of a step-by-step task.
const TOOL_CARDS = {
  work: [{ group: 'Research', name: 'Check my references', description: 'Looks up every DOI, PMID and trial number in a text and flags the ones that do not exist or do not match.', open: () => showReferenceCheck() }],
  teaching: [
    { group: 'Grading', name: 'Grade exams and assignments', description: 'Scores Canvas essay answers or a folder of papers against your Word rubric, and audits fill-in-the-blank answers. You review everything.', open: () => showRubricGrader() },
    { group: 'Make material', name: 'Update a syllabus', description: 'Finds the term, dates and policies in a Word syllabus and replaces them without touching the formatting.', open: () => showSyllabusReviser() },
    { group: 'Make material', name: 'Make an exam or question bank', description: 'Writes questions from your slides or notes and exports them for Canvas.', open: () => showExamGenerator() },
    { group: 'Make material', name: 'Make a study guide from slides', description: 'Turns a lecture deck into a Word study guide.', open: () => showStudyGuideBuilder() },
  ],
}

window.hub.onMissionProgress(async p => {
  if (missionState.starting) { missionState.starting = false; missionState.selectedRunId = p.runId }
  if (!$('#missionsBack').classList.contains('on')) return
  await refreshMissions()
  if (missionState.selectedRunId === p.runId) showMissionRun(p.runId)
})
window.hub.onMissionStream(({ runId, text }) => {
  missionState.liveStream[runId] = text
  const pre = document.querySelector(`[data-mission-stream="${runId}"]`)
  if (pre) { pre.textContent = text; pre.scrollTop = pre.scrollHeight }
})

const missionScreen = m => m.guide?.screen || (m.domain === 'education' ? 'teaching' : 'work')
const runScreen = r => { const d = missionState.defs.find(x => x.id === r.missionId); return d ? missionScreen(d) : (r.domain === 'education' ? 'teaching' : 'work') }

async function openTaskScreen(screen, targetDefId = null, prefillInput = '') {
  missionState.screen = screen
  missionState.selectedRunId = null
  $('#missionsBack').classList.add('on')
  await refreshMissions()
  const target = targetDefId && missionState.defs.find(d => d.id === targetDefId)
  if (!target) { showTaskHome(); return }
  missionState.screen = missionScreen(target)
  await refreshMissions()
  await showMissionDef(target.id)
  if (prefillInput && $('#msInput')) $('#msInput').value = prefillInput
}
async function refreshMissions() {
  ;[missionState.defs, missionState.runs] = await Promise.all([window.hub.missions(), window.hub.missionRuns()])
  $('#missionsTitle').textContent = SCREENS[missionState.screen].title
  const runs = missionState.runs.filter(r => runScreen(r) === missionState.screen).slice(0, 20)
  const box = $('#missionRunList'); box.innerHTML = ''
  if (!runs.length) box.appendChild(el('div', 'muted small-print', 'Nothing started yet.'))
  for (const r of runs) {
    const what = String(r.input || '').split('\n')[0].trim()
    const b = el('button', missionState.selectedRunId === r.id ? 'on' : '', `<span><b>${esc(r.missionName || r.missionId)}</b><small>${what ? `${esc(what.slice(0, 60))}<br>` : ''}<em class="run-status ${esc(r.status)}">${esc(RUN_STATUS[r.status] || r.status)}</em></small></span>`)
    b.onclick = () => { missionState.selectedRunId = r.id; refreshMissions(); showMissionRun(r.id) }
    box.appendChild(b)
  }
}

// A blank page in the window with a way back; returns the part to fill.
function taskPage(title, description = '') {
  missionState.selectedRunId = null
  document.querySelectorAll('#missionRunList .on').forEach(b => b.classList.remove('on'))
  const body = $('#missionsBody')
  body.innerHTML = `<button class="task-back">‹ All tasks</button><h3>${esc(title)}</h3>${description ? `<p class="muted">${esc(description)}</p>` : ''}<div class="task-page"></div>`
  body.querySelector('.task-back').onclick = showTaskHome
  body.scrollTop = 0
  return body.querySelector('.task-page')
}

function showTaskHome() {
  missionState.selectedRunId = null
  document.querySelectorAll('#missionRunList .on').forEach(b => b.classList.remove('on'))
  const screen = SCREENS[missionState.screen]
  const body = $('#missionsBody')
  body.innerHTML = `<p class="muted task-intro">${esc(screen.intro)}</p>`
  body.scrollTop = 0
  const defs = missionState.defs.filter(d => missionScreen(d) === missionState.screen)
  const cards = (title, items, into = body) => {
    if (!items.length) return
    if (title) into.appendChild(el('h4', 'task-group', esc(title)))
    const grid = el('div', 'task-grid')
    for (const it of items) {
      const b = el('button', 'task-card', `<b>${esc(it.name)}</b><small>${esc(it.description || '')}</small>`)
      b.onclick = it.open || (() => showMissionDef(it.id))
      grid.appendChild(b)
    }
    into.appendChild(grid)
  }
  for (const g of screen.groups) {
    const tasks = defs.filter(d => d.guide?.group === g)
    const tools = TOOL_CARDS[missionState.screen].filter(t => t.group === g)
    cards(g, missionState.screen === 'teaching' ? [...tools, ...tasks] : [...tasks, ...tools])
  }
  cards('Your own', defs.filter(d => !d.guide))
  const older = defs.filter(d => d.guide?.older)
  if (older.length) {
    const d = el('details', 'task-options', '<summary>Older tasks that overlap with the ones above</summary>')
    cards('', older, d)
    body.appendChild(d)
  }
}

// A few words on what is special about a step.
function stepNote(s) {
  if (s.pauseForFeedbackAfter) return 'then stops for your answer'
  if (s.requireApproval) return 'asks for your OK first'
  if (s.type === 'horizon_fetch') return 'a database search, no AI'
  if (s.type === 'citation_verify') return 'looked up in the databases, no AI'
  if (s.type === 'template_inspect' || s.type === 'template_populate') return 'only if you pick a template'
  return ''
}

async function showMissionDef(id) {
  const [def, templates] = await Promise.all([window.hub.getMission(id), window.hub.listTemplates()])
  if (!def) { toast('That task no longer exists'); showTaskHome(); return }
  const guide = missionState.defs.find(d => d.id === id)?.guide || {}
  const page = taskPage(def.name || id, def.description || '')
  const projOpts = '<option value="">No project</option>' + state.projects.map(p => `<option value="${esc(p.id)}">${esc(p.name)}${p.privacyPolicy === 'local-only' ? ' (stays on this computer)' : ''}</option>`).join('')
  const tplOpts = '<option value="">No template</option>' + templates.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')
  const timeframes = guide.timeframes || [['7d', 'Last week'], ['30d', 'Last month'], ['90d', 'Last 3 months'], ['1y', 'Last year']]
  const sources = guide.sources || Object.keys(LIT_SOURCES)
  const noModel = s => !!s.type && s.type !== 'model'
  page.innerHTML = `
    <label class="field"><span>${esc(guide.ask || (def.supportsHorizon ? 'Which topic?' : 'What should this task work on?'))}</span><textarea id="msInput" rows="5" placeholder="${esc(guide.placeholder || '')}"></textarea></label>
    ${guide.files ? '<div class="task-files"><button class="btn" id="msAttach">Attach files</button><div id="msFiles" class="attachments"></div></div>' : ''}
    ${def.supportsHorizon ? `<label class="field task-narrow"><span>Published</span><select id="msHorizonTimeframe">${timeframes.map(([v, l]) => `<option value="${v}" ${v === (guide.timeframe || '30d') ? 'selected' : ''}>${l}</option>`).join('')}<option value="custom">Between two dates</option></select></label>
    <div id="msHorizonCustomDates" class="grid2 hidden">
      <label class="field"><span>From</span><input id="msHorizonFrom" type="date"></label>
      <label class="field"><span>To</span><input id="msHorizonTo" type="date"></label>
    </div>` : ''}
    <details class="task-options"><summary>Options</summary>
      <label class="field"><span>Project (uses its folder, privacy setting and budget)</span><select id="msProject">${projOpts}</select></label>
      ${def.supportsTemplate ? `<label class="field"><span>Word template to fill in</span><select id="msTemplate">${tplOpts}</select></label>` : ''}
      ${def.supportsHorizon ? `<div class="field"><span>Where to look</span><div class="task-checks">${sources.map(k => `<label class="check-row"><input type="checkbox" data-horizon-src="${k}" checked> ${LIT_SOURCES[k]}</label>`).join('')}</div></div>
      <label class="field task-narrow"><span>Most results from each search</span><input id="msHorizonMax" type="number" min="3" max="20" value="${guide.perSource || 8}"></label>` : ''}
    </details>
    <div class="row"><button class="btn primary" id="msRunBtn">Start</button>${def.privacyLock === 'local-only' ? '<span class="muted small-print">Runs only on this computer.</span>' : ''}</div>
    <h4>What happens</h4>
    <ol class="task-steps">${def.steps.map((s, i) => `<li>${esc(s.name || `Step ${i + 1}`)}${stepNote(s) ? ` <span class="muted">(${esc(stepNote(s))})</span>` : ''}</li>`).join('')}</ol>
    <details class="task-options"><summary>Change how this task works</summary>
      <p class="muted small-print">Each step has an instruction, an agent and a model. Auto picks the cheapest model that can do the step.</p>
      <table class="task-table"><thead><tr><th>Step</th><th>Agent</th><th>Model</th></tr></thead><tbody>${def.steps.map((s, i) => `<tr><td>${i + 1}. ${esc(s.name || '')}</td><td>${noModel(s) ? '–' : esc(agentName(s.agent))}</td><td>${noModel(s) ? 'none' : esc(s.model || s.modelId || 'auto')}</td></tr>`).join('')}</tbody></table>
      <button class="btn" id="msEditBtn">Edit as JSON</button>
    </details>`
  if (state.chat?.projectId) $('#msProject').value = state.chat.projectId
  $('#msHorizonTimeframe')?.addEventListener('change', e => $('#msHorizonCustomDates').classList.toggle('hidden', e.target.value !== 'custom'))
  $('#msEditBtn').onclick = () => showNewMissionEditor(id, def)

  const material = []
  const renderMaterial = () => {
    const box = $('#msFiles'); box.innerHTML = ''
    material.forEach((f, i) => {
      const chip = el('span', 'file-chip', `${ICON.file}<span>${esc(f.name)}${f.cut ? ' (first part only: long file)' : ''}</span>`)
      const x = el('button', '', ICON.x); x.title = 'Remove'; x.onclick = () => { material.splice(i, 1); renderMaterial() }
      chip.appendChild(x); box.appendChild(chip)
    })
  }
  if (guide.files) $('#msAttach').onclick = async () => {
    try { material.push(...await window.hub.pickMissionMaterial()); renderMaterial() } catch (e) { toast(errText(e), 7000) }
  }

  $('#msRunBtn').onclick = async () => {
    const typed = $('#msInput').value.trim()
    if (!typed && !material.length) { toast('Say what this task should work on first'); $('#msInput').focus(); return }
    const input = [typed, ...material.map(f => `--- Attached file: ${f.name} ---\n${f.text}`)].filter(Boolean).join('\n\n')
    const fields = {}
    if (def.supportsHorizon) {
      const tf = $('#msHorizonTimeframe').value
      if (tf === 'custom') {
        if ($('#msHorizonFrom').value) fields.fromDate = $('#msHorizonFrom').value
        if ($('#msHorizonTo').value) fields.toDate = $('#msHorizonTo').value
      } else if (tf === 'any') fields.fromDate = '1900-01-01'
      else fields.timeframe = tf
      const max = Number($('#msHorizonMax').value)
      if (max > 0) fields.maxPerSource = max
      fields.sources = [...page.querySelectorAll('input[data-horizon-src]:checked')].map(cb => cb.dataset.horizonSrc)
      if (!fields.sources.length) { toast('Choose at least one place to look'); return }
    }
    const btn = $('#msRunBtn'); btn.disabled = true; btn.textContent = 'Starting...'
    missionState.starting = true // the first progress message switches to the run's own page
    try {
      const res = await window.hub.runMission(id, input, $('#msProject').value || null, $('#msTemplate')?.value || null, fields)
      if (missionState.starting) missionState.selectedRunId = res.runId
      await afterRunChange(res.runId)
    } catch (e) {
      toast(errText(e), 7000)
      if (missionState.selectedRunId) await afterRunChange(missionState.selectedRunId)
    } finally { missionState.starting = false; btn.disabled = false; btn.textContent = 'Start' }
  }
}
// Redraw a run only if the user is still looking at it.
async function afterRunChange(runId) {
  await refreshMissions()
  if (missionState.selectedRunId === runId) await showMissionRun(runId)
}
async function runAction(runId, action) {
  try { await action() } catch (e) { toast(errText(e), 7000) }
  await afterRunChange(runId)
}

const cloudCheck = id => `<label class="check-row"><input type="checkbox" id="${id}"> Use a cloud model for the next step only (its material leaves this computer)</label>`
async function showMissionRun(runId) {
  const run = await window.hub.missionRun(runId)
  if (!run) { toast('That run was not found'); showTaskHome(); return }
  const proj = projectById(run.projectId)
  const guide = missionState.defs.find(d => d.id === run.missionId)?.guide || {}
  const localOnly = run.privacyLock === 'local-only' || proj?.privacyPolicy === 'local-only'
  const fb = run.status === 'needs-feedback' ? run.pendingFeedback : null
  const ap = run.status === 'needs-approval' ? run.pendingApproval : null
  const history = run.history || []
  const result = run.status === 'completed' ? missionResult(run, guide) : null
  const missed = history.flatMap(h => Object.entries(h.validation?.sourceStatus || {})).filter(([, v]) => v?.ok === false).map(([k]) => LIT_SOURCES[k] || k)
  const body = $('#missionsBody')
  body.innerHTML = `<button class="task-back">‹ All tasks</button>
    <h3>${esc(run.missionName || run.missionId)}</h3>
    <p class="muted small-print"><em class="run-status ${esc(run.status)}">${esc(RUN_STATUS[run.status] || run.status)}</em>${proj ? ` · ${esc(proj.name)}` : ''}${localOnly ? ' · stays on this computer' : ''} · ${new Date(run.updatedAt).toLocaleString()}</p>
    ${run.input ? `<details class="task-options"><summary>What you asked for</summary><div class="mission-stream">${esc(run.input.slice(0, 6000))}</div></details>` : ''}
    ${run.error ? `<div class="error-card">${esc(run.error)}</div>` : ''}
    <div id="msRunActions" class="row"></div>
    ${fb ? `<div class="feedback-box">
      <h4>${esc(fb.stepName)}</h4>
      <p>${esc(fb.prompt || '')}</p>
      ${fb.draftPreview ? '<div id="msDraft" class="task-result"></div>' : ''}
      ${fb.editable ? `<label class="field"><textarea data-ms-field="${esc(fb.editable.key)}" rows="5">${esc(fb.editable.value)}</textarea></label>` : ''}
      ${(fb.fields || []).map(f => `<label class="field"><span>${esc(f.key.replace(/_/g, ' '))}${f.required ? ' (required)' : ''}</span><input data-ms-field="${esc(f.key)}" value="${esc(f.value || '')}"></label>`).join('')}
      ${fb.editable ? '' : '<label class="field"><span>Your answer</span><textarea id="msFbText" rows="4" placeholder="Leave empty to go on as proposed"></textarea></label>'}
      ${fb.canEscalate && !localOnly && !fb.editable ? cloudCheck('msFbEscalate') : ''}
      <div class="row"><button class="btn primary" id="msSubmitFbBtn">Continue</button></div>
    </div>` : ''}
    ${ap ? `<div class="approval-box"><h4>Next: ${esc(ap.stepName)}</h4><p>${esc(ap.reason)}</p>${ap.canEscalate && !localOnly ? cloudCheck('msApproveEscalate') : ''}<div class="row"><button class="btn primary" id="msApproveBtn">OK, go on</button></div></div>` : ''}
    ${run.status === 'running' ? `<p>Working on step ${(run.nextStep || 0) + 1}...</p><pre class="mission-stream" data-mission-stream="${esc(run.id)}">${esc(missionState.liveStream[run.id] || 'Waiting for the model...')}</pre>` : ''}
    ${missed.length ? `<p class="error-card">Not searched: ${esc(missed.join(', '))} could not be reached. Run the search again later for a complete picture.</p>` : ''}
    ${result ? '<div id="msResult" class="task-result"></div>' : ''}
    ${history.length ? `<details class="task-options" ${result || fb || ap ? '' : 'open'}><summary>Steps done (${history.length})</summary><div id="msRunSteps"></div></details>` : ''}`
  body.querySelector('.task-back').onclick = showTaskHome
  if (fb?.draftPreview) $('#msDraft').appendChild(md(fb.draftPreview))
  if (result) $('#msResult').appendChild(md(result.text))

  const act = $('#msRunActions')
  const button = (label, fn, cls = 'btn') => {
    const b = el('button', cls, label)
    b.onclick = async () => { b.disabled = true; try { await fn() } catch (e) { toast(errText(e), 7000) } finally { b.disabled = false } }
    act.appendChild(b)
  }
  if (run.status === 'running') button('Pause', async () => { await window.hub.cancelMission(run.id); toast('Pausing') })
  if (['paused', 'failed'].includes(run.status)) button(run.status === 'failed' ? 'Try this step again' : 'Resume', () => runAction(run.id, () => window.hub.resumeMission(run.id)), 'btn primary')
  if (result) {
    button('Copy', async () => { await navigator.clipboard.writeText(result.text); toast('Copied') })
    if (result.key) button('Save as Word', async () => { const r = await window.hub.saveMissionWord({ runId: run.id, key: result.key }); toast(`Saved ${baseName(r.path)}`); window.hub.openFile(r.path) })
    button('Save to Obsidian', async () => {
      const audit = run.outputs?.citation_audit ? `\n\n---\n\n## Citation Verification Audit\n\n${run.outputs.citation_audit}` : ''
      const saved = await window.hub.saveObsidianNote({
        title: `${run.missionName || run.missionId} — ${String(run.input || '').split('\n')[0].slice(0, 60)}`.trim(),
        body: `${result.text}${audit}`,
        tags: ['quorum', run.missionId, run.domain || 'research'],
        project: proj?.name || '',
        source: `mission:${run.missionId}`,
      })
      toast(`Saved to Obsidian: ${baseName(saved.path)}`)
    })
  }
  if (!act.children.length) act.remove()

  $('#msSubmitFbBtn')?.addEventListener('click', async () => {
    const btn = $('#msSubmitFbBtn'); btn.disabled = true; btn.textContent = 'Continuing...'
    const fields = {}
    body.querySelectorAll('[data-ms-field]').forEach(i => { if (i.value.trim() !== '') fields[i.dataset.msField] = i.value })
    await runAction(run.id, () => window.hub.submitMissionFeedback(run.id, { feedback: $('#msFbText')?.value || '', fields, escalateNextStep: !!$('#msFbEscalate')?.checked }))
  })
  $('#msApproveBtn')?.addEventListener('click', async () => {
    $('#msApproveBtn').disabled = true
    await runAction(run.id, () => window.hub.approveMission(run.id, !!$('#msApproveEscalate')?.checked))
  })
  for (const h of history) $('#msRunSteps').appendChild(stepCard(h))
}
// The text the user came for. The user's own tasks don't say which output that is, so the last model answer stands in.
function missionResult(run, guide) {
  if (guide.resultKey && run.outputs?.[guide.resultKey]) return { key: guide.resultKey, text: run.outputs[guide.resultKey] }
  const last = [...(run.history || [])].reverse().find(h => h.model !== 'deterministic') || run.history?.at(-1)
  if (!last?.output) return null
  return { key: Object.keys(run.outputs || {}).find(k => k !== 'input' && run.outputs[k] === last.output) || null, text: last.output }
}
function stepCard(h) {
  const card = el('div', 'mission-card')
  const issues = h.validation?.contract?.issues || []
  const facts = [h.model === 'deterministic' ? 'No AI used' : `${agentName(h.agent)} · ${modelById(h.model).label}`, h.validation?.usedCloud ? 'sent to the cloud' : '',
    h.usage?.providerReported ? `${((h.usage.promptTokens || 0) + (h.usage.completionTokens || 0)).toLocaleString()} tokens` : ''].filter(Boolean)
  card.innerHTML = `<h4>${esc(h.step)}</h4><p class="muted small-print" title="${esc(h.modelReason || '')}">${esc(facts.join(' · '))}</p>
    ${issues.length ? `<p class="small-print" style="color:var(--danger)">${esc(issues.join(' '))}</p>` : ''}
    <details><summary>Show the output</summary><pre class="mission-stream">${esc(h.output || '')}</pre></details>`
  const files = h.verifiedArtifacts || (h.artifacts || []).map(p => ({ path: p }))
  if (files.length) {
    const chips = el('div', 'out-files')
    for (const a of files) {
      const chip = el('span', 'file-chip out', `${ICON.file}<span title="${esc(a.path)}">${esc(baseName(a.path))}</span>`)
      const o = el('button', '', ICON.open); o.title = 'Open'; o.onclick = () => window.hub.openFile(a.path)
      const f = el('button', '', ICON.folder); f.title = 'Show in folder'; f.onclick = () => window.hub.revealFile(a.path)
      chip.append(o, f); chips.appendChild(chip)
    }
    card.appendChild(chips)
  }
  return card
}

function showReferenceCheck() {
  const page = taskPage('Check my references', 'Looks up every DOI, PMID and trial number in the text. References without one of those cannot be checked.')
  page.innerHTML = `<label class="field"><span>Text or reference list</span><textarea id="refText" rows="10" placeholder="Paste a reference list or a whole section"></textarea></label>
    <div class="row"><button class="btn" id="refFile">Use a file</button><button class="btn primary" id="refRun">Check</button></div>`
  $('#refFile').onclick = async () => {
    try {
      const files = await window.hub.pickMissionMaterial()
      if (files.length) $('#refText').value = files.map(f => f.text).join('\n\n')
      if (files.some(f => f.cut)) toast('Long file: only the first part was read. Paste the reference list instead.', 7000)
    } catch (e) { toast(errText(e), 7000) }
  }
  $('#refRun').onclick = () => {
    const text = $('#refText').value.trim()
    if (!text) { toast('Paste some text first'); return }
    verifyMessageCitations(text, 'Reference check')
  }
}

function showNewMissionEditor(editId = '', existingDef = null) {
  const sample = existingDef || {
    name: 'Draft and review',
    description: 'Writes a short draft from your facts, waits for your OK, then reviews it.',
    steps: [
      { name: 'Write the draft', agent: 'scientific-writer', model: 'auto', prompt: 'Draft a concise structured summary for: {{input}}', outputKey: 'draft' },
      { name: 'Review the draft', agent: 'scientific-reviewer', model: 'auto', requireApproval: true, approvalReason: 'Read the draft before it is reviewed.', prompt: 'Audit this draft for unsupported claims or missing details:\n{{draft}}', outputKey: 'review' },
    ],
  }
  const page = taskPage(editId ? `Edit: ${existingDef?.name || editId}` : 'Make your own task', 'A task is a list of steps, and each step sends its instruction to a model. {{input}} is what you type at the start; {{draft}} is the output of the step whose outputKey is "draft".')
  page.innerHTML = `
    <label class="field"><span>Short id (letters, digits, dashes)</span><input id="msEditId" value="${esc(editId || 'my-task')}" ${editId ? 'readonly' : ''}></label>
    <label class="field"><span>Steps (JSON)</span><textarea id="msEditJson" rows="18" spellcheck="false" style="font-family:var(--mono)">${esc(JSON.stringify(sample, null, 2))}</textarea></label>
    <div class="row"><button class="btn primary" id="msSaveDef">Save</button></div>`
  $('#msSaveDef').onclick = async () => {
    try {
      const id = $('#msEditId').value.trim()
      if (!editId && missionState.defs.some(d => d.id === id)) throw new Error(`There is already a task with the id "${id}"`)
      const def = JSON.parse($('#msEditJson').value)
      await window.hub.saveMission(id, def)
      toast(`Saved "${def.name || id}"`)
      await refreshMissions(); showMissionDef(id)
    } catch (e) { toast(errText(e), 7000) }
  }
}

// ---------- agents (Settings > Agents) ----------
// Everyday names for the roles a step can use. Quorum picks them; nobody has to choose one to get work done.
const AGENT_PLAIN = {
  orchestrator: ['General helper', 'Planning, and anything without a specialist.'],
  'clinical-development': ['Clinical writer', 'Protocols, consent forms, IRB packets and study reports.'],
  biostatistician: ['Statistician', 'Analysis plans, power, simulations, and running Python or R.'],
  'software-engineer': ['Programmer', 'Writes, fixes and tests code.'],
  'regulatory-documentation': ['Regulatory reviewer', 'Checks clinical documents for gaps and readability.'],
  'literature-researcher': ['Literature researcher', 'Finds and summarizes papers and checks citations.'],
  'research-horizon': ['New-research scout', 'What was published or updated recently.'],
  'scientific-writer': ['Scientific writer', 'Manuscripts, grants and reviewer responses.'],
  'scientific-reviewer': ['Scientific reviewer', 'Checks drafts, numbers and claims.'],
  'presentation-specialist': ['Slide designer', 'Storyboards, figures and decks.'],
  'course-developer': ['Course developer', 'Syllabi, sessions, study guides and question banks.'],
  grader: ['Grader', 'Student work. Never uses the cloud.'],
}
const AGENT_OLD_IDS = { 'data-scientist': 'biostatistician', 'scientific-programmer': 'biostatistician', 'grant-compliance': 'scientific-reviewer', 'quality-reviewer': 'scientific-reviewer', 'document-specialist': 'scientific-writer', educator: 'course-developer', 'assessment-specialist': 'grader' }
const agentName = id => (AGENT_PLAIN[AGENT_OLD_IDS[id] || id || 'orchestrator'] || [id])[0]

async function renderAgentManager() {
  const box = $('#agentList'); box.innerHTML = ''
  try {
    for (const a of await window.hub.listAgents()) {
      const [name, role] = AGENT_PLAIN[a.id] || [a.name, a.role]
      const row = el('details', 'lm agent-row')
      row.innerHTML = `<summary><b>${esc(name)}</b> <span class="muted small-print">${esc(role)}</span></summary>
        ${a.skills.length ? `<p class="muted small-print">Uses your skills: ${esc(a.skills.join(', '))}</p>` : ''}
        <div class="grid2">
          <label class="field"><span>Most calls per step</span><input class="ag-calls" type="number" min="0" placeholder="No limit" value="${a.defaultBudget?.maxCalls ?? ''}"></label>
          <label class="field"><span>Most cloud calls per step</span><input class="ag-cloud" type="number" min="0" placeholder="No limit" value="${a.defaultBudget?.maxCloudCalls ?? ''}"></label>
        </div>
        <div class="lm-opts">
          <label class="check-row"><input type="checkbox" class="ag-allow-cloud" ${a.escalationPolicy?.allowCloud !== false ? 'checked' : ''}> May use a cloud model when the project allows it</label>
          <label class="check-row"><input type="checkbox" class="ag-human" ${a.reviewPolicy?.humanApprovalRequired ? 'checked' : ''}> Tell it to flag what needs your sign-off</label>
        </div>
        <div class="lm-foot"><button class="btn ag-save">Save</button><button class="btn quiet-btn ag-reset">Back to default</button></div>`
      row.querySelector('.ag-save').onclick = async () => {
        try {
          const maxCalls = row.querySelector('.ag-calls').value.trim()
          const maxCloudCalls = row.querySelector('.ag-cloud').value.trim()
          await window.hub.saveAgent(a.id, {
            escalationPolicy: { allowCloud: row.querySelector('.ag-allow-cloud').checked },
            reviewPolicy: { humanApprovalRequired: row.querySelector('.ag-human').checked },
            defaultBudget: { ...(maxCalls !== '' ? { maxCalls: Number(maxCalls) } : {}), ...(maxCloudCalls !== '' ? { maxCloudCalls: Number(maxCloudCalls) } : {}) },
          })
          toast(`Saved ${name}`)
        } catch (e) { toast(errText(e), 6000) }
      }
      row.querySelector('.ag-reset').onclick = async () => { await window.hub.resetAgent(a.id); toast(`${name} is back to default`); renderAgentManager() }
      box.appendChild(row)
    }
  } catch (e) { box.innerHTML = `<div class="error-card">${esc(errText(e))}</div>` }
}
