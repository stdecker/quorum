// Reference checks, the note recorder and Obsidian.
'use strict'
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
