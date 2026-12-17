// Connects buttons and shortcuts to the screens and starts the app. Loaded last.
'use strict'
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
  $('#openMissions').onclick = () => openTaskScreen('work')
  $('#openTeaching').onclick = () => openTaskScreen('teaching')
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
  await Promise.all([reloadModels(), refreshStatus(), window.hub.skills().then(s => { state.skills = s }), window.hub.missions().then(m => { missionState.defs = m || [] }), loadDeckInfo()])
  state.quorumSel = (state.settings.quorumModels || []).filter(id => state.models.some(m => m.id === id))
  await refreshChats()
  setInterval(refreshStatus, 30000)
  if (state.chats[0] && Date.now() - state.chats[0].updated < 6 * 3600e3) await openChat(state.chats[0].id)
  else newChat()
}
init()
