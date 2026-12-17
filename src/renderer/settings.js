// The Settings window.
'use strict'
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
    const status = s.source === 'built-in' ? 'Built-in skill' : !s.managed ? 'Claude Code skill' : s.enabled ? 'Enabled' : s.reviewed ? 'Reviewed, disabled' : 'Review required'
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
