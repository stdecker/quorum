// The Workbench pane: open, edit, compare and run files beside the chat.
'use strict'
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
