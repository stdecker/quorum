// The teaching tools: syllabus, grading, exams and study guides.
'use strict'
// ---------- Teaching Suite UI (Local-only Syllabus Reviser & Rubric Grader) ----------
let syllabusFile = null
function showSyllabusReviser() {
  const body = taskPage('Update a syllabus', 'Choose the Word file. Quorum lists the term, dates and policy headings it finds, then makes the replacements you enter. The formatting stays the same and the old file is backed up.')
  body.innerHTML = `<div class="row"><input id="sylPath" readonly value="${esc(syllabusFile || '')}" placeholder="Choose a Word .docx syllabus..."><button class="btn" id="sylPickBtn">Choose .docx...</button><button class="btn primary" id="sylScanBtn">Scan syllabus</button></div>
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

window.hub.onTeachingProgress(({ phase, current, total, studentId }) => {
  const elStatus = $('#graderStatus')
  if (!elStatus) return
  const prefix = phase === 'calibration' ? 'Testing calibration locally' : 'Evaluating locally'
  elStatus.textContent = `${prefix} (${current}/${total}): ${studentId}...`
})

function showRubricGrader() {
  const locals = realModels().filter(m => m.kind === 'ollama')
  const body = taskPage('Grade exams and assignments', 'Runs only on this computer. Scores are suggestions until you approve them.')
  body.innerHTML = `<div class="row" style="margin-bottom:10px">
      <button class="btn primary" id="grModeExam">Canvas exam essays</button>
      <button class="btn" id="grModeFolder">Folder of papers</button>
    </div>
    <div id="grModePane"></div>`

  const setMode = mode => {
    $('#grModeExam').classList.toggle('primary', mode === 'exam')
    $('#grModeFolder').classList.toggle('primary', mode === 'folder')
    if (mode === 'exam') renderCanvasExamGrader($('#grModePane'), locals)
    else renderFolderAssignmentGrader($('#grModePane'), locals)
  }
  $('#grModeExam').onclick = () => setMode('exam')
  $('#grModeFolder').onclick = () => setMode('folder')
  setMode('exam')
}

async function renderCanvasExamGrader(container, locals) {
  let rubricState = null
  let quizState = null
  let historicalFiles = []
  let savedBanks = []
  try { savedBanks = await window.hub.listCalibrationBanks() } catch {}

  const fastModel = locals.find(m => /e4b|4b|8b|7b/i.test(m.id))?.id || locals[0]?.id || ''
  const strongModel = locals.find(m => /26b|27b|32b|14b/i.test(m.id) && m.id !== fastModel)?.id || ''
  const defaultBank = savedBanks.find(b => b.kind === 'course-wide')?.file || savedBanks[0]?.file || ''
  const bankOptionText = b => `${b.rubricTitle} (${b.kind === 'course-wide' ? 'Course-wide · ' : ''}${b.totalExamples} examples · ${b.questionCount || 0} prompts · ${(b.createdAt || '').slice(0, 10)})`
  container.innerHTML = `<p class="muted small-print">100% local Ollama grading for Canvas Quiz Student Analysis CSVs (New &amp; Classic Quizzes). Build ONE de-identified Course Calibration Bank once from your Grading folder, then reuse it across Exam 1, Exam 2, Final, and redesigned Spring 2027 exams—just swap the rubric .docx and target CSV.</p>
    <div class="mission-card" style="margin-bottom:10px">
      <div class="lm-head"><b>1. Course Calibration Bank (build once, reuse for all exams)</b><span class="muted small-print">de-identified · local</span></div>
      <div class="row" style="margin-top:6px">
        <select id="exGrSavedBank" style="flex:1"><option value="">None (rubric-only or manual CSVs below)</option>${savedBanks.map(b => `<option value="${esc(b.file)}" ${b.file === defaultBank ? 'selected' : ''}>${esc(bankOptionText(b))}</option>`).join('')}</select>
        <button class="btn primary" id="exGrBuildCourseBank" title="Pick your parent Grading folder once to index all graded exams across every semester">Build Course Bank from Folder...</button>
      </div>
      <div id="exGrBankSummary" style="margin-top:6px"></div>
      <details style="margin-top:6px"><summary class="muted small-print">Advanced: manually add specific prior CSVs instead</summary>
        <div class="row" style="margin-top:6px"><input id="exGrHistPaths" readonly placeholder="Add prior graded CSVs across folders..."><button class="btn" id="exGrPickHist">+ Add CSV(s)...</button><button class="btn" id="exGrScanHist">Scan Matching...</button><button class="btn quiet-btn hidden" id="exGrClearHist">Clear</button><button class="btn" id="exGrBuildBank">Save Exam Bank</button></div>
        <div id="exGrHistList"></div>
      </details>
    </div>

    <label class="field"><span>2. Word Rubric(s) (.docx) — select one exam rubric or add all 3 exams at once</span>
      <div class="row"><input id="exGrRubricPath" readonly placeholder="Choose one or more Exam FRQ Rubric .docx files..."><button class="btn" id="exGrPickRubric">+ Add Rubric(s) .docx...</button><button class="btn quiet-btn hidden" id="exGrClearRubric">Clear</button></div></label>
    <div id="exGrRubricSummary"></div>

    <label class="field"><span>3. Target Canvas Quiz Student Analysis CSV (exam to grade)</span>
      <div class="row"><input id="exGrTargetCsv" readonly placeholder="Choose target Canvas Student Analysis .csv..."><button class="btn" id="exGrPickTarget">Choose Target CSV...</button></div></label>
    <div id="exGrMappingBox"></div>
    <div id="exGrAuditBox"></div>
    <div id="exGrAuditOut"></div>

    <div class="grid2">
      <label class="field"><span>4. Primary Local Ollama Model (Pass 1)</span>
        <select id="exGrModel">${locals.map(m => `<option value="${esc(m.id)}" ${m.id === fastModel ? 'selected' : ''}>${esc(m.label)}</option>`).join('') || '<option value="">No local Ollama model installed</option>'}</select></label>
      <label class="field"><span>Optional Pass-2 Escalation Model (borderline/flagged only)</span>
        <select id="exGrEscModel"><option value="">Off (single-pass)</option>${locals.map(m => `<option value="${esc(m.id)}" ${m.id === strongModel ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}</select></label>
    </div>
    <div class="grid2">
      <label class="field"><span>Exam label (for output files)</span>
        <input id="exGrName" placeholder="e.g. Biol 2420 Fall 2026 Final Exam"></label>
      <label class="field"><span>Minimum effort floor (pts for reasonable wrong attempt; 0 = off)</span>
        <input id="exGrEffortFloor" type="number" min="0" max="1" step="0.05" value="0.2"></label>
    </div>
    <div class="grid2">
      <label class="field"><span>Few-shot prior examples per question</span><input id="exGrExemplars" type="number" min="0" max="12" value="4"></label>
      <label class="field"><span>Holdout test samples per question</span><input id="exGrHoldout" type="number" min="2" max="30" value="8"></label>
    </div>
    <label class="field"><span>Per-exam adjustment notes (optional — tweaks global style for this exam, e.g. lenient criteria or omitted topics)</span>
      <textarea id="exGrAdjNotes" rows="2" placeholder="e.g. On this exam, credit force-length relationship for molecular basis; be lenient on homeostatic role..."></textarea></label>
    <div class="row" style="flex-wrap:wrap;gap:12px;margin-bottom:8px">
      <label class="check-row"><input type="checkbox" id="exGrHalfSteps" checked> Snap criterion scores to Full / Half / Zero</label>
      <label class="check-row"><input type="checkbox" id="exGrOnlyUngraded" checked> Skip already-graded responses</label>
      <label class="check-row"><input type="checkbox" id="exGrResume" checked> Resume from checkpoint if interrupted</label>
    </div>
    <div class="row">
      <button class="btn" id="exGrCalTestBtn" ${locals.length ? '' : 'disabled'}>Test Calibration (Holdout)</button>
      <button class="btn primary" id="exGrRunBtn" ${locals.length ? '' : 'disabled'}>Grade Exam Horizontally</button>
      <button class="btn danger hidden" id="exGrCancelBtn">Cancel / Pause</button>
      <span class="muted small-print" id="graderStatus"></span>
    </div>
    <div id="exGrCalOut"></div>
    <div id="exGrResult"></div>`

  const refreshSavedBanks = async selectFile => {
    try {
      savedBanks = await window.hub.listCalibrationBanks()
      const sel = $('#exGrSavedBank')
      if (!sel) return
      sel.innerHTML = '<option value="">None (rubric-only or manual CSVs below)</option>' + savedBanks.map(b => `<option value="${esc(b.file)}">${esc(bankOptionText(b))}</option>`).join('')
      if (selectFile) sel.value = selectFile
    } catch {}
  }

  const currentRubricFiles = () => rubricState?.files?.length ? rubricState.files : (rubricState?.file ? [rubricState.file] : [])

  const renderRubricSummary = () => {
    const files = currentRubricFiles()
    $('#exGrRubricPath').value = files.length === 0 ? '' : (files.length === 1 ? files[0] : `${files.length} Word rubric files loaded`)
    $('#exGrClearRubric')?.classList.toggle('hidden', files.length === 0)
    const box = $('#exGrRubricSummary')
    if (!rubricState?.rubric) { box.innerHTML = ''; return }
    const covMap = new Map((rubricState.coverage || []).map(c => [c.rubricId, c]))
    const multi = files.length > 1
    const filePills = `<div class="lm-tags" style="margin-bottom:6px">${files.map((f, idx) => `<span title="${esc(f)}">${esc(baseName(f))} <button type="button" class="ex-rubric-rm" data-idx="${idx}" style="border:none;background:none;color:inherit;cursor:pointer;padding:0 2px" title="Remove rubric">×</button></span>`).join('')}</div>`
    box.innerHTML = `<div class="mission-card">${filePills}<b>${esc(rubricState.rubric.title)}</b> · ${rubricState.rubric.questions.length} question rubric(s) parsed
      <div class="lm-tags">${rubricState.rubric.questions.map(q => {
        const cov = covMap.get(q.id)
        const covTag = cov ? (cov.mode === 'nested-global+question' ? ` · Global + ${cov.poolSize} prior` : cov.mode === 'question-matched' ? ` · ${cov.poolSize} prior` : cov.mode === 'course-style-fallback' ? ' · Global style only' : '') : ''
        const srcPrefix = multi && q.sourceRubricTitle ? `[${esc(q.sourceRubricTitle)}] ` : ''
        return `<span>${srcPrefix}Q${q.number}: ${esc(q.title)} (${q.criteria.length} crit · /${q.totalMaxPoints}${covTag})</span>`
      }).join('')}</div>
      ${rubricState.rubric.globalInstructions ? `<details><summary class="muted small-print">Global instructor rules (${rubricState.rubric.globalInstructions.split('\n').length} lines)</summary><pre class="mission-stream">${esc(rubricState.rubric.globalInstructions)}</pre></details>` : ''}</div>`
    box.querySelectorAll('.ex-rubric-rm').forEach(b => {
      b.onclick = async () => {
        const nextFiles = files.filter((_, i) => i !== Number(b.dataset.idx))
        try {
          rubricState = await window.hub.pickRubricDocx({ files: nextFiles, calibrationBankFile: $('#exGrSavedBank')?.value || null })
          if (!rubricState?.rubric) rubricState = null
          renderRubricSummary()
          if (quizState?.file) {
            quizState = await window.hub.pickQuizCsv({ rubricFiles: currentRubricFiles(), file: quizState.file })
            renderMappingTable()
          }
        } catch (e) { toast(errText(e), 7000) }
      }
    })
  }

  const refreshCoverage = async () => {
    const rFiles = currentRubricFiles()
    if (!rFiles.length) return
    const bankFile = $('#exGrSavedBank')?.value || null
    rubricState.coverage = bankFile ? await window.hub.previewBankCoverage({ rubricFiles: rFiles, calibrationBankFile: bankFile }) : null
    renderRubricSummary()
  }

  $('#exGrSavedBank').onchange = () => { void refreshCoverage() }

  $('#exGrBuildCourseBank').onclick = async () => {
    const btn = $('#exGrBuildCourseBank')
    btn.disabled = true
    try {
      const res = await window.hub.buildCourseBank({
        bankName: 'BIOL 2420 Master Bank',
        rubricFiles: currentRubricFiles(),
        excludeFile: quizState?.file || null,
      })
      if (!res) return
      await refreshSavedBanks(res.file)
      const prof = res.instructorProfile
      const profTxt = prof ? ` Global profile: mean ${Math.round(prof.meanNormalized * 100)}%, median ${Math.round(prof.medianNormalized * 100)}% (${prof.pctFullCredit}% full, ${prof.pctHighPartial}% high-partial, ${prof.pctMidPartial}% mid-partial).` : ''
      const anom = res.skippedAnomalousQuestions || []
      const anomHtml = anom.length
        ? `<details style="margin-top:4px"><summary class="muted small-print">Auto-skipped ${anom.length} giveaway/override question column(s) (100% / ≥95% identical full credit)</summary><ul class="small-print muted" style="margin:4px 0 0 18px">${anom.map(a => `<li>${esc(a.source)} — ${esc(a.prompt)}… (${esc(a.reason)})</li>`).join('')}</ul></details>`
        : ''
      $('#exGrBankSummary').innerHTML = `<div class="small-print"><b>Saved ${esc(res.bankName)}:</b> ${res.totalExamples} de-identified examples across <b>${res.questionCount} prompts</b> from ${res.sourceFileCount} graded exam CSVs${res.skippedSuspiciousZeros ? ` (${res.skippedSuspiciousZeros} misconduct/all-zero rows filtered)` : ''}.${profTxt}</div>${anomHtml}`
      toast(`Built course-wide bank: ${res.totalExamples} examples across ${res.questionCount} prompts`)
      await refreshCoverage()
    } catch (e) { toast(errText(e), 7000) }
    finally { btn.disabled = false }
  }

  const renderMappingTable = () => {
    const box = $('#exGrMappingBox')
    if (!quizState) { box.innerHTML = ''; return }
    const multiRub = currentRubricFiles().length > 1
    const rubricOpts = (rubricState?.rubric?.questions || []).map(rq => `<option value="${esc(rq.id)}">${multiRub && rq.sourceRubricTitle ? `[${esc(rq.sourceRubricTitle)}] ` : ''}Q${rq.number}: ${esc(rq.title)} (/${rq.totalMaxPoints})</option>`).join('')
    box.innerHTML = `<div class="mission-card">
      <div class="lm-head"><b>Detected ${quizState.matches.length} essay prompt(s) · ${quizState.studentCount} students</b><span class="muted small-print">${esc(quizState.format)}</span></div>
      <p class="muted small-print">Assigned responses: ${quizState.totalAssignedResponses} (${quizState.ungradedResponseCount} ungraded · ${quizState.gradedResponseCount} graded)</p>
      <div class="gr-table-wrap"><table class="gr-table"><thead><tr><th>Use</th><th>Canvas Essay Prompt</th><th class="num">Responses</th><th>Matched Rubric Question</th></tr></thead>
      <tbody>${quizState.matches.map((m, idx) => `<tr>
        <td><input type="checkbox" class="ex-q-check" data-qkey="${esc(m.quizKey)}" ${m.matched ? 'checked' : ''}></td>
        <td title="${esc(m.quizPrompt)}">${esc(m.quizPrompt.slice(0, 110))}${m.quizPrompt.length > 110 ? '…' : ''}</td>
        <td class="num">${m.assignedCount} <small class="muted">(${m.ungradedCount} ungr.)</small></td>
        <td><select class="ex-q-map" data-qkey="${esc(m.quizKey)}" data-idx="${idx}"><option value="">— Skip / Unmatched —</option>${rubricOpts}</select>${m.matched ? ` <small class="muted">${Math.round(m.similarity * 100)}%</small>` : ''}</td>
      </tr>`).join('')}</tbody></table></div></div>`
    box.querySelectorAll('.ex-q-map').forEach(sel => {
      const m = quizState.matches[Number(sel.dataset.idx)]
      if (m?.rubricId) sel.value = m.rubricId
      sel.onchange = () => {
        const cb = box.querySelector(`.ex-q-check[data-qkey="${CSS.escape(sel.dataset.qkey)}"]`)
        if (cb) cb.checked = !!sel.value
      }
    })
    renderObjectiveAuditBox()
  }

  const renderObjectiveAuditBox = () => {
    const box = $('#exGrAuditBox')
    if (!box) return
    if (!quizState || (!quizState.fillBlankCount && !quizState.objectiveCount)) { box.innerHTML = ''; return }
    box.innerHTML = `<div class="mission-card">
      <div class="lm-head"><b>Fill-in-the-Blank Spelling, Sequence Order &amp; Answer-Key Audit</b><span class="muted small-print">${quizState.fillBlankCount || 0} fill-in-blank · ${quizState.objectiveCount || 0} MCQ/matching</span></div>
      <p class="muted small-print">Finds spelling typos, word-form/synonym misses, swapped blanks, order-preserving sequence credit (e.g. Path of Blood), and broken MCQ/matching keys — strictly local.${quizState.fillBlankMissedCount ? ` Detected ${quizState.fillBlankMissedCount} partial/zero fill-in-the-blank response(s) to audit.` : ''}</p>
      <div class="row" style="flex-wrap:wrap;gap:12px;margin-bottom:8px">
        <label class="check-row"><input type="checkbox" id="exGrAuditLcs" checked> Order-preserving partial credit on sequences (e.g. Path of Blood)</label>
        <label class="check-row"><input type="checkbox" id="exGrAuditLlm" ${locals.length ? 'checked' : 'disabled'}> Check synonyms &amp; phrasing with local model</label>
      </div>
      <div class="row"><button class="btn" id="exGrAuditBtn">Audit Fill-in-the-Blank &amp; Keys</button><span class="muted small-print" id="exGrAuditStatus"></span></div>
    </div>`
    $('#exGrAuditBtn').onclick = async () => {
      if (!quizState?.file) { toast('Choose a target Canvas CSV first'); return }
      const useLlm = !!$('#exGrAuditLlm')?.checked && locals.length > 0
      const allowOrderPreservingLcs = !!$('#exGrAuditLcs')?.checked
      const auditModel = $('#exGrEscModel')?.value || $('#exGrModel')?.value || null
      setRunning(true)
      $('#exGrAuditBtn').disabled = true
      $('#exGrAuditStatus').textContent = useLlm ? 'Auditing fill-in-the-blank misses & keys locally...' : 'Running instant fuzzy/LCS/key audit...'
      $('#exGrAuditOut').innerHTML = ''
      try {
        const res = await window.hub.auditCanvasObjective({
          targetCsvFile: quizState.file,
          modelId: auditModel,
          examName: $('#exGrName').value.trim(),
          useLlm,
          allowOrderPreservingLcs,
        })
        $('#exGrAuditStatus').textContent = `Found ${res.creditBackGroupCount} credit-back group(s) (${res.affectedStudentCount} students), ${res.keyAdditionCount} Canvas key addition(s), and ${res.anomalyCount} objective item anomaly(s).${res.unreviewedCount ? ` ${res.unreviewedCount} answer(s) got no verdict: check those by hand (review_by_hand in the CSV).` : ''}`
        const creditBacks = (res.fibAudit || []).flatMap(q => (q.findings || []).filter(f => f.recommendedAction === 'credit_back'))
        const keyAdds = (res.fibAudit || []).flatMap(q => (q.keyAdditions || []).map(v => ({ prompt: q.prompt, acceptedKey: q.acceptedKey, variant: v })))
        const out = $('#exGrAuditOut'); out.innerHTML = ''
        const card = el('div', 'mission-card', `<div class="lm-head"><h4>Fill-in-the-Blank &amp; Key Audit Ready</h4><span class="muted small-print">${res.creditBackResponseCount} credit-back(s) · ${res.anomalyCount} key flag(s)</span></div>
          <div class="lm-tags">
            <span>FIB questions: ${res.fillBlankQuestionCount}</span>
            <span>Credit-back groups: ${res.creditBackGroupCount} (${res.affectedStudentCount} students)</span>
            <span>Canvas key additions: ${res.keyAdditionCount}</span>
            <span>Objective anomalies: ${res.anomalyCount}</span>
          </div>`)
        const btnRow = el('div', 'row')
        const bCsv = el('button', 'btn primary', 'Open Regrade CSV'); bCsv.onclick = () => window.hub.openFile(res.csvPath)
        const bMd = el('button', 'btn', 'Open Audit MD'); bMd.onclick = () => window.hub.openFile(res.mdPath)
        const bRev = el('button', 'btn', 'Show in folder'); bRev.onclick = () => window.hub.revealFile(res.csvPath)
        btnRow.append(bCsv, bMd, bRev)
        card.appendChild(btnRow)
        if (creditBacks.length) {
          card.appendChild(el('div', '', `<details open style="margin-top:10px"><summary>Recommended Credit-Backs (${creditBacks.length} unique answers · ${res.creditBackResponseCount} responses)</summary>
            <div class="gr-table-wrap"><table class="gr-table"><thead><tr><th>Question</th><th>Student Answer</th><th>Accepted Key</th><th>Type</th><th class="num">Students</th><th class="num">Canvas → Sugg.</th><th>Reason</th></tr></thead>
            <tbody>${creditBacks.map(f => `<tr><td title="${esc(f.questionPrompt)}">${esc(f.questionPrompt.slice(0, 65))}${f.questionPrompt.length > 65 ? '…' : ''}</td><td>${esc(f.displayAnswer)}</td><td>${esc(f.acceptedKey)}</td><td><code>${esc(f.category)}</code></td><td class="num">${f.studentCount}</td><td class="num">${f.canvasScore} → <b>${f.suggestedScore}</b>/${f.maxPoints}</td><td><small>${esc(f.rationale)}</small></td></tr>`).join('')}</tbody></table></div></details>`))
        }
        if (keyAdds.length) {
          card.appendChild(el('div', '', `<details style="margin-top:8px"><summary>Canvas New Quizzes Key Additions (${keyAdds.length} clean variants to add for next semester)</summary>
            <ul class="small-print" style="margin:6px 0 0 18px">${keyAdds.map(k => `<li><b>${esc(k.prompt.slice(0, 80))}…</b> — Add <code>${esc(k.variant)}</code> <span class="muted">(key: ${esc(k.acceptedKey)})</span></li>`).join('')}</ul></details>`))
        }
        if ((res.itemAnomalies || []).length) {
          card.appendChild(el('div', '', `<details style="margin-top:8px"><summary>Objective Item Anomalies (${res.itemAnomalies.length} MCQ/multi-answer/matching flags)</summary>
            <div class="gr-table-wrap"><table class="gr-table"><thead><tr><th>Type</th><th>Question</th><th class="num">Full Credit</th><th>Flag</th></tr></thead>
            <tbody>${res.itemAnomalies.map(a => `<tr><td><code>${esc(a.itemType)}</code></td><td title="${esc(a.prompt)}">${esc(a.prompt.slice(0, 75))}${a.prompt.length > 75 ? '…' : ''}</td><td class="num">${a.fullCreditPct}% (${a.fullCreditCount}/${a.attemptedCount})</td><td><small>${esc(a.reasons.join('; '))}</small></td></tr>`).join('')}</tbody></table></div></details>`))
        }
        out.appendChild(card)
      } catch (e) { $('#exGrAuditStatus').textContent = errText(e); toast(errText(e), 7000) }
      finally { setRunning(false); if ($('#exGrAuditBtn')) $('#exGrAuditBtn').disabled = false }
    }
  }

  $('#exGrPickRubric').onclick = async () => {
    try {
      const res = await window.hub.pickRubricDocx({
        existingFiles: currentRubricFiles(),
        calibrationBankFile: $('#exGrSavedBank')?.value || null,
      })
      if (!res?.rubric) return
      rubricState = res
      $('#exGrHalfSteps').checked = !!res.rubric.halfCreditOnly
      if (!$('#exGrName').value.trim()) $('#exGrName').value = res.rubric.title
      renderRubricSummary()
      if (quizState?.file) {
        quizState = await window.hub.pickQuizCsv({ rubricFiles: currentRubricFiles(), file: quizState.file })
        renderMappingTable()
      }
    } catch (e) { toast(errText(e), 7000) }
  }

  $('#exGrClearRubric').onclick = async () => {
    rubricState = null
    renderRubricSummary()
    if (quizState?.file) {
      quizState = await window.hub.pickQuizCsv({ rubricFiles: [], file: quizState.file })
      renderMappingTable()
    }
  }

  const renderHistSelection = () => {
    $('#exGrHistPaths').value = historicalFiles.length === 0
      ? ''
      : historicalFiles.length === 1
        ? historicalFiles[0]
        : `${historicalFiles.length} historical CSV files selected`
    $('#exGrClearHist')?.classList.toggle('hidden', historicalFiles.length === 0)
    const listBox = $('#exGrHistList')
    if (!listBox) return
    if (!historicalFiles.length) { listBox.innerHTML = ''; return }
    listBox.innerHTML = `<div class="lm-tags" style="margin-bottom:8px">${historicalFiles.map((f, idx) => {
      const parts = f.replace(/\\/g, '/').split('/')
      const shortLabel = parts.length >= 2 ? `${parts[parts.length - 2]}/${parts[parts.length - 1]}` : parts[0]
      return `<span title="${esc(f)}">${esc(shortLabel)} <button type="button" class="ex-hist-rm" data-idx="${idx}" style="border:none;background:none;color:inherit;cursor:pointer;padding:0 2px" title="Remove">×</button></span>`
    }).join('')}</div>`
    listBox.querySelectorAll('.ex-hist-rm').forEach(b => {
      b.onclick = () => { historicalFiles.splice(Number(b.dataset.idx), 1); renderHistSelection() }
    })
  }

  $('#exGrPickHist').onclick = async () => {
    try {
      const files = await window.hub.pickHistoricalQuizCsvs()
      if (!files?.length) return
      const seen = new Set(historicalFiles.map(f => f.toLowerCase()))
      for (const f of files) if (!seen.has(f.toLowerCase())) { historicalFiles.push(f); seen.add(f.toLowerCase()) }
      $('#exGrSavedBank').value = ''
      renderHistSelection()
    } catch (e) { toast(errText(e), 7000) }
  }

  $('#exGrScanHist').onclick = async () => {
    const rFiles = currentRubricFiles()
    if (!rFiles.length) { toast('Choose at least one Word rubric (.docx) first so Quorum knows which exam CSVs match'); return }
    try {
      const res = await window.hub.scanHistoricalFolder({ rubricFiles: rFiles, excludeFile: quizState?.file || null })
      if (!res) return
      if (!res.matches?.length) { toast('No matching graded Student Analysis CSVs found in that folder'); return }
      const seen = new Set(historicalFiles.map(f => f.toLowerCase()))
      let added = 0
      for (const m of res.matches) {
        if (!seen.has(m.file.toLowerCase())) { historicalFiles.push(m.file); seen.add(m.file.toLowerCase()); added++ }
      }
      $('#exGrSavedBank').value = ''
      renderHistSelection()
      toast(`Found ${res.matches.length} matching graded CSV(s) (${added} added)`)
    } catch (e) { toast(errText(e), 7000) }
  }

  $('#exGrClearHist').onclick = () => { historicalFiles = []; renderHistSelection() }

  $('#exGrBuildBank').onclick = async () => {
    const rFiles = currentRubricFiles()
    if (!rFiles.length) { toast('Choose at least one Word rubric (.docx) first'); return }
    if (!historicalFiles.length) { toast('Choose at least one historical graded CSV first'); return }
    try {
      const res = await window.hub.buildCalibrationBank({ rubricFiles: rFiles, historicalCsvFiles: historicalFiles, bankName: rubricState.rubric.title })
      await refreshSavedBanks(res.file)
      $('#exGrBankSummary').innerHTML = `<div class="mission-card"><b>Saved de-identified calibration bank:</b> ${res.totalExamples} graded examples across ${res.perQuestion.filter(p => p.exampleCount > 0).length}/${res.perQuestion.length} questions (all student names/IDs stripped).
        <div class="lm-tags">${res.perQuestion.map(p => `<span>${esc(p.rubricTitle)}: ${p.exampleCount}</span>`).join('')}</div></div>`
      toast(`Saved ${res.totalExamples} de-identified calibration examples locally`)
    } catch (e) { toast(errText(e), 7000) }
  }

  $('#exGrPickTarget').onclick = async () => {
    try {
      const res = await window.hub.pickQuizCsv({ rubricFiles: currentRubricFiles() })
      if (!res) return
      quizState = res
      $('#exGrTargetCsv').value = res.file
      if (!$('#exGrName').value.trim()) $('#exGrName').value = baseName(res.file).replace(/\.csv$/i, '')
      renderMappingTable()
    } catch (e) { toast(errText(e), 7000) }
  }

  const setRunning = on => {
    $('#exGrCalTestBtn').disabled = on || !locals.length
    $('#exGrRunBtn').disabled = on || !locals.length
    $('#exGrCancelBtn').classList.toggle('hidden', !on)
  }
  $('#exGrCancelBtn').onclick = async () => {
    await window.hub.cancelGrading()
    $('#graderStatus').textContent = 'Pausing after current response (checkpoint saved)...'
  }

  $('#exGrCalTestBtn').onclick = async () => {
    const rFiles = currentRubricFiles()
    if (!rFiles.length) { toast('Choose at least one Word rubric (.docx) first'); return }
    const calibrationBankFile = $('#exGrSavedBank').value || null
    if (!calibrationBankFile && !historicalFiles.length) { toast('Select historical graded CSVs or a saved calibration bank first'); return }
    setRunning(true)
    $('#graderStatus').textContent = 'Starting local holdout calibration benchmark...'
    $('#exGrCalOut').innerHTML = ''
    try {
      const res = await window.hub.testCalibration({
        rubricFiles: rFiles,
        historicalCsvFiles: calibrationBankFile ? [] : historicalFiles,
        calibrationBankFile,
        modelId: $('#exGrModel').value,
        escalationModelId: $('#exGrEscModel').value || null,
        holdoutPerQuestion: Number($('#exGrHoldout').value) || 8,
        exemplarsPerQuestion: Number($('#exGrExemplars').value) || 4,
        halfCreditOnly: $('#exGrHalfSteps').checked,
        effortFloor: Number($('#exGrEffortFloor').value) || 0,
        examAdjustmentNotes: $('#exGrAdjNotes')?.value?.trim() || '',
      })
      const o = res.overall
      $('#graderStatus').textContent = res.cancelled ? `Calibration paused (${o.n} samples evaluated).` : `Calibration complete (${o.n} holdout responses · MAE ${o.mae}${res.escalatedCount ? ` · ${res.escalatedCount} escalated to Pass 2` : ''}).`
      $('#exGrCalOut').innerHTML = `<div class="mission-card">
        <div class="lm-head"><h4>Holdout Calibration Scorecard (${esc(res.modelId)})</h4><span class="muted small-print">n = ${o.n}</span></div>
        <div class="lm-tags">
          <span>MAE: ${o.mae}</span>
          <span>Bias: ${o.bias >= 0 ? '+' : ''}${o.bias} (${esc(o.biasDirection)})</span>
          <span>Within ±0.10: ${o.within010}%</span>
          <span>Within ±0.15: ${o.within015}%</span>
          <span>Within ±0.20: ${o.within020}%</span>
          ${o.pearsonR !== null ? `<span>r = ${o.pearsonR}</span>` : ''}
        </div>
        <div class="gr-table-wrap"><table class="gr-table"><thead><tr><th>Question</th><th class="num">n</th><th class="num">Anchors</th><th class="num">MAE</th><th class="num">Bias</th><th class="num">±0.15</th><th class="num">r</th></tr></thead>
        <tbody>${res.perQuestion.map(q => `<tr><td>Q${q.questionNumber}: ${esc(q.questionTitle)}</td><td class="num">${q.n}</td><td class="num">${q.anchorCount}</td><td class="num">${q.mae}</td><td class="num">${q.bias >= 0 ? '+' : ''}${q.bias}</td><td class="num">${q.within015}%</td><td class="num">${q.pearsonR ?? '—'}</td></tr>`).join('')}</tbody></table></div>
        ${o.topDisagreements.length ? `<details style="margin-top:8px"><summary>Largest disagreements (${o.topDisagreements.length}) — inspect to refine rubric or exam adjustment notes</summary>
          <div class="gr-table-wrap"><table class="gr-table"><thead><tr><th>Question</th><th class="num">You</th><th class="num">Model</th><th class="num">Δ</th><th>Excerpt &amp; Model Rationale</th></tr></thead>
          <tbody>${o.topDisagreements.map(d => `<tr><td>${esc(d.questionTitle || '')}</td><td class="num">${d.actual}</td><td class="num">${d.predicted}</td><td class="num">${d.diff >= 0 ? '+' : ''}${d.diff}</td><td><small>${esc(d.responsePreview)}…</small><br><small class="muted">${esc(d.rationale || '')}</small></td></tr>`).join('')}</tbody></table></div>
        </details>` : ''}</div>`
    } catch (e) { $('#graderStatus').textContent = errText(e); toast(errText(e), 7000) }
    finally { setRunning(false) }
  }

  $('#exGrRunBtn').onclick = async () => {
    const rFiles = currentRubricFiles()
    if (!rFiles.length) { toast('Choose at least one Word rubric (.docx) first'); return }
    if (!quizState?.file) { toast('Choose a target Canvas Quiz Student Analysis CSV first'); return }
    const mapping = {}
    const selectedKeys = []
    container.querySelectorAll('.ex-q-map').forEach(sel => {
      const k = sel.dataset.qkey
      const cb = container.querySelector(`.ex-q-check[data-qkey="${CSS.escape(k)}"]`)
      if (sel.value) mapping[k] = sel.value
      if (cb?.checked && sel.value) selectedKeys.push(k)
    })
    if (!selectedKeys.length) { toast('Check and map at least one essay question to a rubric'); return }
    const calibrationBankFile = $('#exGrSavedBank').value || null
    setRunning(true)
    $('#graderStatus').textContent = 'Starting horizontal local exam grading...'
    try {
      const res = await window.hub.gradeCanvasExam({
        rubricFiles: rFiles,
        targetCsvFile: quizState.file,
        questionMapping: mapping,
        selectedQuizKeys: selectedKeys,
        historicalCsvFiles: calibrationBankFile ? [] : historicalFiles,
        calibrationBankFile,
        modelId: $('#exGrModel').value,
        escalationModelId: $('#exGrEscModel').value || null,
        examName: $('#exGrName').value.trim(),
        exemplarsPerQuestion: Number($('#exGrExemplars').value) || 4,
        halfCreditOnly: $('#exGrHalfSteps').checked,
        effortFloor: Number($('#exGrEffortFloor').value) || 0,
        examAdjustmentNotes: $('#exGrAdjNotes')?.value?.trim() || '',
        onlyUngraded: $('#exGrOnlyUngraded').checked,
        resume: $('#exGrResume').checked,
      })
      const flaggedCount = (res.records || []).filter(r => r.flagsForInstructor?.length).length
      $('#graderStatus').textContent = res.cancelled
        ? `Paused at ${res.evaluatedCount}/${res.totalPlanned} (checkpoint saved — click Grade Exam Horizontally to resume).`
        : `Completed ${res.evaluatedCount} FRQ responses (${res.resumedCount} resumed · ${res.escalatedCount || 0} escalated · ${flaggedCount} flagged for TA review).`
      const out = $('#exGrResult'); out.innerHTML = ''
      const card = el('div', 'mission-card', `<h4>${res.cancelled ? 'Partial' : 'Draft'} Horizontal Exam Packet Ready (${res.evaluatedCount} FRQs · ${flaggedCount} flagged)</h4>
        <p class="muted small-print">TA Review CSV: ${esc(baseName(res.horizontalCsvPath))} · Student Totals CSV: ${esc(baseName(res.totalsCsvPath))} · Packet MD: ${esc(baseName(res.mdPath))}</p>
        <div class="lm-tags">${Object.entries(res.exemplarsUsed || {}).map(([t, n]) => `<span>${esc(t)}: ${n} prior examples</span>`).join('')}</div>`)
      const row = el('div', 'row')
      const b1 = el('button', 'btn primary', 'Open TA Horizontal CSV'); b1.onclick = () => window.hub.openFile(res.horizontalCsvPath)
      const b2 = el('button', 'btn', 'Open Student Totals CSV'); b2.onclick = () => window.hub.openFile(res.totalsCsvPath)
      const b3 = el('button', 'btn', 'Open Review MD'); b3.onclick = () => window.hub.openFile(res.mdPath)
      const b4 = el('button', 'btn', 'Show in folder'); b4.onclick = () => window.hub.revealFile(res.horizontalCsvPath)
      row.append(b1, b2, b3, b4)
      card.appendChild(row)
      if ((res.records || []).length) {
        const preview = res.records.slice(0, 40)
        const tbl = el('div', '', `<details open style="margin-top:10px"><summary>Draft preview (first ${preview.length} of ${res.records.length}; flagged items sorted first in CSV)</summary>
          <div class="gr-table-wrap"><table class="gr-table"><thead><tr><th>Q#</th><th>Student</th><th class="num">Draft</th><th>Flags</th><th>Feedback</th></tr></thead>
          <tbody>${preview.map(r => `<tr><td>Q${r.questionNumber}</td><td>${esc(r.studentName || r.canvasId)}</td><td class="num">${r.suggestedTotal}/${r.totalMaxPoints}</td><td>${esc((r.flagsForInstructor || []).join('; ') || '—')}</td><td><small>${esc((r.overallFeedback || '').slice(0, 140))}</small></td></tr>`).join('')}</tbody></table></div></details>`)
        card.appendChild(tbl)
      }
      out.appendChild(card)
    } catch (e) { $('#graderStatus').textContent = errText(e); toast(errText(e), 7000) }
    finally { setRunning(false) }
  }
}

function renderFolderAssignmentGrader(body, locals) {
  let canvasMeta = null
  body.innerHTML = `<p class="muted small-print">Student submissions never leave this computer. Quorum evaluates each file (.txt, .md, .docx, .pdf) against your rubric locally, optionally matches students to your exported Canvas Gradebook CSV, lets you review/adjust every score, and exports a Canvas-ready upload CSV + optional Word margin comments.</p>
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
  const avail = realModels().filter(m => m.kind !== 'missing')
  const ordered = [...avail.filter(m => m.kind === 'ollama'), ...avail.filter(m => m.kind !== 'ollama')]
  const body = taskPage('Make an exam or question bank', 'Writes questions from your library (textbooks and slides), and saves a Canvas import file, a student copy and an answer key.')
  body.innerHTML = `<div class="grid2">
      <label class="field"><span>Exam / Quiz title</span><input id="exTitle" placeholder="e.g. Biol 2420 - Renal Physiology Quiz"></label>
      <label class="field"><span>Topic focus</span><input id="exTopic" placeholder="e.g. Glomerular filtration, autoregulation, countercurrent multiplier"></label>
    </div>
    <label class="field"><span>Learning objectives (optional)</span><textarea id="exObj" rows="3" placeholder="LO1: Explain tubuloglomerular feedback..."></textarea></label>
    <div class="grid2">
      <label class="field"><span>MCQ / Multi-Answer / Vignette / FRQ counts</span>
        <div class="row"><input id="exMcq" type="number" min="0" max="30" value="4" title="Single-choice MCQs"><input id="exMulti" type="number" min="0" max="30" value="2" title="Multi-answer (Select all that apply)"><input id="exVig" type="number" min="0" max="20" value="2" title="Clinical vignettes"><input id="exShort" type="number" min="0" max="15" value="2" title="Short-answer FRQs"></div></label>
      <label class="field"><span>Randomize FRQ pool (pick N of FRQs; 0 = include all)</span><input id="exFrqPick" type="number" min="0" max="15" value="0" title="Creates a Canvas randomized Question Group picking N of your generated FRQs"></label>
    </div>
    <label class="field"><span>Model (local or cloud — non-PII course material)</span><select id="exModel">${ordered.map(m => `<option value="${esc(m.id)}">${esc(m.label)}${m.kind === 'ollama' ? ' (local)' : ' (cloud)'}</option>`).join('') || '<option value="">No model available</option>'}</select></label>
    <label class="field"><span>Output folder</span><div class="row"><input id="exDir" value="${esc(effectiveNow().cwd || '')}" readonly><button class="btn" id="exPickDir">Choose...</button></div></label>
    <div class="row"><button class="btn primary" id="exRunBtn" ${ordered.length ? '' : 'disabled'}>Generate Exam &amp; Canvas QTI</button><span class="muted small-print" id="exStatus"></span></div>
    <div id="exResult"></div>`
  $('#exPickDir').onclick = async () => { const d = await window.hub.pickFolder(); if (d) $('#exDir').value = d }
  $('#exRunBtn').onclick = async () => {
    const title = $('#exTitle').value.trim(), topic = $('#exTopic').value.trim()
    if (!topic && !title) { toast('Enter an exam title or physiology topic'); return }
    const btn = $('#exRunBtn'); btn.disabled = true; $('#exStatus').textContent = 'Generating questions & building Canvas QTI 1.2 package...'
    try {
      const res = await window.hub.generateExam({
        title: title || topic,
        topic: topic || title,
        objectives: $('#exObj').value.trim(),
        mcqCount: +$('#exMcq').value || 0,
        multiAnswerCount: +$('#exMulti').value || 0,
        vignetteCount: +$('#exVig').value || 0,
        shortCount: +$('#exShort').value || 0,
        frqPickCount: +$('#exFrqPick').value || 0,
        outputDir: $('#exDir').value.trim() || undefined,
        modelId: $('#exModel').value,
      })
      $('#exStatus').textContent = `Generated ${res.bank.totalQuestionCount} questions (${res.bank.totalPoints} pts${res.bank.questionGroups?.length ? ` · ${res.bank.questionGroups.length} randomized pool` : ''}).`
      const out = $('#exResult'); out.innerHTML = ''
      const card = el('div', 'mission-card', `<h4>${esc(res.bank.title)} (${res.bank.totalQuestionCount} questions · ${res.bank.totalPoints} pts)</h4>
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
  const avail = realModels().filter(m => m.kind !== 'missing')
  const ordered = [...avail.filter(m => m.kind === 'ollama'), ...avail.filter(m => m.kind !== 'ollama')]
  const body = taskPage('Make a study guide from slides', 'Reads the slides and speaker notes and writes a Word study guide with practice questions.')
  body.innerHTML = `<label class="field"><span>Lecture slide deck (.pptx or .pdf)</span><div class="row"><input id="sgFile" readonly placeholder="Choose lecture .pptx or .pdf..."><button class="btn" id="sgPickFile">Choose slides...</button></div></label>
    <label class="field"><span>Focus learning objectives (optional)</span><textarea id="sgObj" rows="3" placeholder="Optional emphasis areas or exam objectives..."></textarea></label>
    <label class="field"><span>Model (local or cloud — non-PII course material)</span><select id="sgModel">${ordered.map(m => `<option value="${esc(m.id)}">${esc(m.label)}${m.kind === 'ollama' ? ' (local)' : ' (cloud)'}</option>`).join('') || '<option value="">No model available</option>'}</select></label>
    <div class="row"><button class="btn primary" id="sgRunBtn" ${ordered.length ? '' : 'disabled'}>Build Study Guide</button><span class="muted small-print" id="sgStatus"></span></div>
    <div id="sgResult"></div>`
  $('#sgPickFile').onclick = async () => { const f = await window.hub.pickLectureSlides(); if (f) $('#sgFile').value = f }
  $('#sgRunBtn').onclick = async () => {
    const file = $('#sgFile').value.trim()
    if (!file) { toast('Choose a .pptx or .pdf lecture slide deck'); return }
    const btn = $('#sgRunBtn'); btn.disabled = true; $('#sgStatus').textContent = 'Extracting slides and drafting study guide...'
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
