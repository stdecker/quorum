// Grading a folder of papers against a rubric, and the Canvas gradebook.
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { addDocxComments } = require('../docx_edit')
const { parseDelimited, serializeDelimited, parseDocxBlocks } = require('../workbench')
const { SUBMISSION_EXT, MAX_SUBMISSION_FILES, MAX_SUBMISSION_BYTES, csvCell, hashFile } = require('./common')

// ---------- Local-Only Rubric-Assisted Grading ----------

function parseRubric(source) {
  if (!source || (typeof source !== 'string' && typeof source !== 'object')) {
    throw new Error('Provide rubric text or JSON criteria')
  }
  if (typeof source === 'object' && Array.isArray(source.criteria)) {
    return normalizeCriteria(source.criteria)
  }
  const text = String(source).trim()
  if (!text) throw new Error('Rubric is empty')
  // Try JSON first.
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text)
      const list = Array.isArray(parsed) ? parsed : parsed.criteria
      if (Array.isArray(list) && list.length) return normalizeCriteria(list)
    } catch {}
  }
  const criteria = []
  // Parse Markdown table rows: | Criterion | 10 | Description |
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || /^\|?\s*[-:]+\s*\|/.test(trimmed)) continue
    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      const cols = trimmed.slice(1, -1).split('|').map(c => c.trim())
      if (cols.length >= 2 && !/^(criterion|criteria|category|item)$/i.test(cols[0])) {
        const ptsMatch = (cols[1] + ' ' + (cols[2] || '')).match(/(\d+(?:\.\d+)?)\s*(?:pts?|points?)?/i)
        const maxPoints = ptsMatch ? Number(ptsMatch[1]) : 10
        criteria.push({
          id: slug(cols[0], criteria.length + 1),
          name: cols[0],
          maxPoints,
          description: cols.slice(2).join(' — ') || cols[1],
        })
      }
      continue
    }
    // Parse bullet or numbered lines: "- Physiology accuracy (20 pts): Explains Starling law..."
    const bullet = trimmed.match(/^(?:[-*]|\d+[.)])\s+(.+?)\s*\((\d+(?:\.\d+)?)\s*(?:pts?|points?|%)\)\s*:?\s*(.*)$/i)
    if (bullet) {
      criteria.push({
        id: slug(bullet[1], criteria.length + 1),
        name: bullet[1].trim(),
        maxPoints: Number(bullet[2]),
        description: bullet[3].trim(),
      })
    }
  }
  if (!criteria.length) {
    throw new Error('Could not parse rubric criteria. Use JSON, a Markdown table (| Criterion | Points | Description |), or bullets like "- Accuracy (10 pts): ..."')
  }
  return normalizeCriteria(criteria)
}

function slug(name, idx) {
  const s = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 32)
  return s || `criterion_${idx}`
}

function normalizeCriteria(list) {
  const clean = list.map((c, idx) => {
    const name = String(c.name || c.title || c.id || `Criterion ${idx + 1}`).trim()
    const maxPoints = Number(c.maxPoints ?? c.points ?? c.max ?? 0)
    if (!Number.isFinite(maxPoints) || maxPoints <= 0) throw new Error(`Rubric criterion "${name}" needs a positive maxPoints value`)
    return {
      id: String(c.id || slug(name, idx + 1)),
      name,
      maxPoints,
      description: String(c.description || '').trim(),
    }
  })
  const totalMaxPoints = clean.reduce((sum, c) => sum + c.maxPoints, 0)
  return { criteria: clean, totalMaxPoints }
}

function discoverSubmissions(folderPath) {
  const abs = path.resolve(folderPath)
  const st = fs.lstatSync(abs)
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('Submissions path must be a real folder, not a symbolic link')
  const root = fs.realpathSync(abs)
  const entries = fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
  const submissions = []
  for (const e of entries) {
    if (e.isSymbolicLink() || !e.isFile()) continue
    if (!SUBMISSION_EXT.test(e.name)) continue
    if (/^(rubric|grading-review|grading-feedback)/i.test(e.name)) continue
    const file = path.join(root, e.name)
    const size = fs.statSync(file).size
    if (size === 0 || size > MAX_SUBMISSION_BYTES) continue
    const studentId = path.basename(e.name, path.extname(e.name))
    submissions.push({ studentId, fileName: e.name, path: file, bytes: size, sha256: hashFile(file) })
    if (submissions.length >= MAX_SUBMISSION_FILES) break
  }
  return submissions
}

function assertLocalGradingModel(modelInfo) {
  if (!modelInfo || modelInfo.kind !== 'ollama') {
    throw new Error('Student grading is strictly local-only to protect student records. Select a local Ollama model.')
  }
}

const GRADING_SCHEMA = {
  type: 'object',
  required: ['scores', 'overallFeedback', 'flagsForInstructor'],
  properties: {
    scores: {
      type: 'array',
      items: {
        type: 'object',
        required: ['criterionId', 'suggestedPoints', 'rationale'],
        properties: {
          criterionId: { type: 'string' },
          suggestedPoints: { type: 'number' },
          rationale: { type: 'string' },
          evidenceQuote: { type: 'string' },
        },
      },
    },
    isReasonableAttempt: { type: 'boolean' },
    overallFeedback: { type: 'string' },
    flagsForInstructor: { type: 'array', items: { type: 'string' } },
  },
}

function buildGradingPrompt({ assignmentName, rubric, submissionText, studentId }) {
  const criteriaText = rubric.criteria.map(c => `- id="${c.id}" | ${c.name} (0 to ${c.maxPoints} pts): ${c.description}`).join('\n')
  return [
    `You are assisting a university instructor by drafting rubric-aligned feedback for "${assignmentName || 'Assignment'}".`,
    'This output is a DRAFT recommendation only; the instructor will verify and assign the final grade.',
    'Grade strictly against the rubric criteria below. Quote exact short phrases from the student submission as evidence. Never invent content not present in the submission. Flag uncertainty, ambiguity, or borderline cases in flagsForInstructor.',
    '',
    'RUBRIC CRITERIA:',
    criteriaText,
    '',
    `STUDENT IDENTIFIER: ${studentId}`,
    'STUDENT SUBMISSION:',
    submissionText.slice(0, 32_000),
    '',
    'Return valid JSON matching the schema with one score entry per rubric criterionId.',
  ].join('\n')
}

// Deterministically validates and sums scores rather than trusting model arithmetic.
function validateGradingRecord(rubric, rawModelResult, student) {
  const scoresById = new Map()
  for (const s of rawModelResult?.scores || []) {
    if (s && typeof s.criterionId === 'string') scoresById.set(s.criterionId.toLowerCase(), s)
  }
  const flags = [...(Array.isArray(rawModelResult?.flagsForInstructor) ? rawModelResult.flagsForInstructor.map(String) : [])]
  const verifiedScores = []
  let suggestedTotal = 0
  for (const c of rubric.criteria) {
    const match = scoresById.get(c.id.toLowerCase()) || (rawModelResult?.scores || []).find(s => String(s?.criterionId || '').toLowerCase() === c.name.toLowerCase())
    let pts = Number(match?.suggestedPoints)
    if (!Number.isFinite(pts)) {
      pts = 0
      flags.push(`Missing numeric score for "${c.name}"; defaulted to 0 for instructor review.`)
    } else if (pts < 0 || pts > c.maxPoints) {
      flags.push(`Out-of-range score (${pts}) for "${c.name}" clamped to [0, ${c.maxPoints}].`)
      pts = Math.max(0, Math.min(c.maxPoints, pts))
    }
    pts = Math.round(pts * 100) / 100
    suggestedTotal += pts
    verifiedScores.push({
      criterionId: c.id,
      criterionName: c.name,
      maxPoints: c.maxPoints,
      suggestedPoints: pts,
      rationale: String(match?.rationale || 'Needs instructor review').trim(),
      evidenceQuote: String(match?.evidenceQuote || '').trim(),
    })
  }
  suggestedTotal = Math.round(suggestedTotal * 100) / 100
  const percent = rubric.totalMaxPoints > 0 ? Math.round((suggestedTotal / rubric.totalMaxPoints) * 1000) / 10 : 0
  return {
    studentId: student.studentId,
    fileName: student.fileName,
    sourceSha256: student.sha256,
    scores: verifiedScores,
    suggestedTotal,
    totalMaxPoints: rubric.totalMaxPoints,
    suggestedPercent: percent,
    overallFeedback: String(rawModelResult?.overallFeedback || '').trim(),
    flagsForInstructor: [...new Set(flags.filter(Boolean))],
    instructorApprovalRequired: true,
  }
}

function exportGradingPacket(outputDir, { assignmentName = 'Assignment', modelId = 'local', rubric, results }) {
  const dir = path.resolve(outputDir)
  fs.mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const slugName = slug(assignmentName, 1)
  const csvPath = path.join(dir, `grading-review-${slugName}-${stamp}.csv`)
  const mdPath = path.join(dir, `grading-feedback-${slugName}-${stamp}.md`)

  const headers = [
    'Student_ID',
    'Source_File',
    ...rubric.criteria.map(c => `${c.name} (/${c.maxPoints})`),
    `Draft_Suggested_Total (/${rubric.totalMaxPoints})`,
    'Draft_Suggested_Percent',
    'Instructor_Flags',
    'Draft_Overall_Feedback',
    'Instructor_Final_Score',
    'Instructor_Approved',
  ]
  const rows = [headers.map(csvCell).join(',')]
  for (const r of results) {
    const scoreMap = new Map(r.scores.map(s => [s.criterionId, s.suggestedPoints]))
    rows.push([
      r.studentId,
      r.fileName,
      ...rubric.criteria.map(c => scoreMap.get(c.id) ?? ''),
      r.suggestedTotal,
      `${r.suggestedPercent}%`,
      r.flagsForInstructor.join('; '),
      r.overallFeedback,
      '', // Intentionally blank: consequential grading requires instructor final score
      'PENDING_REVIEW',
    ].map(csvCell).join(','))
  }

  const mdLines = [
    `# Draft Grading Review Packet: ${assignmentName}`,
    '',
    '> **Instructor review required:** Every suggested score and comment below was generated locally on this computer as a draft aid. Review student work and enter final grades in the CSV before posting.',
    '',
    `- **Model (local-only):** \`${modelId}\``,
    `- **Submissions evaluated:** ${results.length}`,
    `- **Rubric total points:** ${rubric.totalMaxPoints}`,
    '',
  ]
  for (const r of results) {
    mdLines.push(`## ${r.studentId} (\`${r.fileName}\`)`)
    mdLines.push(`**Draft suggested score:** ${r.suggestedTotal} / ${r.totalMaxPoints} (${r.suggestedPercent}%)`)
    if (r.flagsForInstructor.length) mdLines.push(`\n**Flags for instructor:** ${r.flagsForInstructor.join(' | ')}`)
    mdLines.push('', '| Criterion | Draft Points | Max | Rationale | Evidence |', '| --- | ---: | ---: | --- | --- |')
    for (const s of r.scores) {
      mdLines.push(`| ${s.criterionName.replace(/\|/g, '/')} | ${s.suggestedPoints} | ${s.maxPoints} | ${s.rationale.replace(/[\r\n|]+/g, ' ')} | ${s.evidenceQuote.replace(/[\r\n|]+/g, ' ')} |`)
    }
    if (r.overallFeedback) mdLines.push('', `**Draft feedback:** ${r.overallFeedback}`)
    mdLines.push('')
  }

  const writeAtomicExclusive = (file, content) => {
    const tmp = `${file}.${randomUUID()}.tmp`
    fs.writeFileSync(tmp, content, { encoding: 'utf8', flag: 'wx' })
    try { fs.renameSync(tmp, file) } finally { try { fs.unlinkSync(tmp) } catch {} }
  }
  writeAtomicExclusive(csvPath, rows.join('\r\n') + '\r\n')
  writeAtomicExclusive(mdPath, mdLines.join('\n'))
  return {
    csvPath,
    csvSha256: hashFile(csvPath),
    mdPath,
    mdSha256: hashFile(mdPath),
    submissionCount: results.length,
    verified: fs.existsSync(csvPath) && fs.existsSync(mdPath),
  }
}

// ---------- Canvas Gradebook CSV Round-Trip ----------
const CANVAS_META_COLS = new Set(['student', 'id', 'sis user id', 'sis login id', 'section', 'root account'])

function parseCanvasGradebook(csvText) {
  const rows = parseDelimited(String(csvText || ''), ',')
  if (rows.length < 2) throw new Error('Canvas gradebook CSV needs a header row and at least one student row')
  const headers = rows[0].map(h => String(h || '').trim())
  const studentCol = headers.findIndex(h => h.toLowerCase() === 'student')
  const idCol = headers.findIndex(h => h.toLowerCase() === 'id')
  if (studentCol < 0 || idCol < 0) {
    throw new Error('CSV does not look like a Canvas Gradebook export (missing "Student" and "ID" columns)')
  }
  const sisCol = headers.findIndex(h => h.toLowerCase() === 'sis user id')
  const sectionCol = headers.findIndex(h => h.toLowerCase() === 'section')
  const metaRows = []
  const students = []
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i]
    const name = String(r[studentCol] || '').trim()
    const id = String(r[idCol] || '').trim()
    if (/points possible/i.test(name) || (!id && /manual|muted|read only/i.test(name))) {
      metaRows.push({ rowIndex: i, cells: r })
      continue
    }
    if (!name && !id) continue
    const normName = name.toLowerCase().replace(/[^a-z0-9]/g, '')
    const parts = name.split(',').map(s => s.trim().toLowerCase().replace(/[^a-z0-9]/g, ''))
    const flipped = parts.length === 2 ? `${parts[0]}${parts[1]}` : normName
    students.push({
      rowIndex: i,
      student: name,
      canvasId: id,
      sisUserId: sisCol >= 0 ? String(r[sisCol] || '').trim() : '',
      section: sectionCol >= 0 ? String(r[sectionCol] || '').trim() : '',
      normName,
      flipped,
      cells: r,
    })
  }
  const assignmentColumns = headers.filter(h => h && !CANVAS_META_COLS.has(h.toLowerCase()) && !/\b(current|final|unposted)\s+(score|grade|points)\b/i.test(h))
  return { headers, rawRows: rows, metaRows, students, assignmentColumns }
}

function matchSubmissionsToCanvas(gradebook, submissions) {
  const byId = new Map(gradebook.students.map(s => [s.canvasId, s]))
  const bySis = new Map(gradebook.students.filter(s => s.sisUserId).map(s => [s.sisUserId.toLowerCase(), s]))
  const byName = new Map()
  for (const s of gradebook.students) {
    if (s.normName) byName.set(s.normName, s)
    if (s.flipped) byName.set(s.flipped, s)
  }
  return (submissions || []).map(sub => {
    const base = path.basename(sub.fileName || sub.path || '', path.extname(sub.fileName || ''))
    // Canvas ZIP submission pattern: lastnamefirstname[_LATE]_<canvasId>_<submissionId>_filename
    const parts = base.split('_')
    let matched = null
    for (const part of parts) {
      if (/^\d{3,10}$/.test(part) && byId.has(part)) { matched = byId.get(part); break }
      if (bySis.has(part.toLowerCase())) { matched = bySis.get(part.toLowerCase()); break }
    }
    if (!matched) {
      const prefix = parts[0].toLowerCase().replace(/[^a-z0-9]/g, '')
      const fullNorm = base.toLowerCase().replace(/[^a-z0-9]/g, '')
      matched = byName.get(prefix) || byName.get(fullNorm) || gradebook.students.find(s => fullNorm.includes(s.flipped) && s.flipped.length >= 5) || null
    }
    return {
      ...sub,
      canvasStudent: matched ? { student: matched.student, canvasId: matched.canvasId, sisUserId: matched.sisUserId, section: matched.section } : null,
      matched: !!matched,
    }
  })
}

// Exports a Canvas-importable Gradebook CSV updating ONLY the selected assignment column with instructor-approved scores.
function exportCanvasGradebookCsv(outputDir, { gradebook, assignmentColumn, approvedScores }) {
  if (!gradebook?.headers?.length || !Array.isArray(gradebook.rawRows)) throw new Error('Valid parsed Canvas gradebook is required')
  const colIdx = gradebook.headers.indexOf(assignmentColumn)
  if (colIdx < 0) throw new Error(`Assignment column "${assignmentColumn}" was not found in the Canvas gradebook CSV`)
  const scoreByCanvasId = new Map()
  for (const entry of approvedScores || []) {
    if (entry?.canvasId && entry.finalScore !== '' && entry.finalScore !== null && entry.finalScore !== undefined) {
      const n = Number(entry.finalScore)
      if (!Number.isFinite(n)) throw new Error(`Invalid numeric grade for Canvas ID ${entry.canvasId}: ${entry.finalScore}`)
      scoreByCanvasId.set(String(entry.canvasId), String(n))
    }
  }
  const idCol = gradebook.headers.findIndex(h => h.toLowerCase() === 'id')
  const nextRows = gradebook.rawRows.map((row, idx) => {
    const copy = [...row]
    while (copy.length < gradebook.headers.length) copy.push('')
    if (idx > 0 && idCol >= 0) {
      const cid = String(copy[idCol] || '').trim()
      if (scoreByCanvasId.has(cid)) copy[colIdx] = scoreByCanvasId.get(cid)
    }
    return copy
  })
  const dir = path.resolve(outputDir)
  fs.mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const outPath = path.join(dir, `canvas-upload-${slug(assignmentColumn, 1)}-${stamp}.csv`)
  const csv = serializeDelimited(nextRows, ',')
  const tmp = `${outPath}.${randomUUID()}.tmp`
  fs.writeFileSync(tmp, csv, { encoding: 'utf8', flag: 'wx' })
  try { fs.renameSync(tmp, outPath) } finally { try { fs.unlinkSync(tmp) } catch {} }
  return { csvPath: outPath, sha256: hashFile(outPath), updatedCount: scoreByCanvasId.size, assignmentColumn, verified: fs.existsSync(outPath) }
}

function annotateStudentDocxFeedback(filePath, record, { author = 'Instructor (Quorum draft)' } = {}) {
  if (path.extname(filePath).toLowerCase() !== '.docx') return { annotated: false, reason: 'Not a DOCX file' }
  const blocks = parseDocxBlocks(fs.readFileSync(filePath))
  const paras = blocks.filter(b => b.type !== 'table' && b.text).map(b => b.text)
  const text = paras.join('\n')
  const firstLine = paras.find(p => p.trim().length >= 8)
  if (!firstLine) return { annotated: false, reason: 'No paragraph anchor found' }
  const summaryLines = [
    `Draft Rubric Score: ${record.suggestedTotal} / ${record.totalMaxPoints} (${record.suggestedPercent}%)`,
    record.overallFeedback ? `Summary: ${record.overallFeedback}` : '',
    ...(record.scores || []).map(s => `- ${s.criterionName}: ${s.suggestedPoints}/${s.maxPoints} — ${s.rationale}`),
  ].filter(Boolean).join('\n')
  const comments = [{ anchor: firstLine.slice(0, 60), text: summaryLines }]
  for (const s of record.scores || []) {
    if (s.evidenceQuote && s.evidenceQuote.length >= 6 && text.includes(s.evidenceQuote)) {
      comments.push({ anchor: s.evidenceQuote, text: `${s.criterionName} (${s.suggestedPoints}/${s.maxPoints}): ${s.rationale}` })
    }
  }
  const res = addDocxComments(filePath, comments.slice(0, 8), { author, initials: 'IN' })
  return { annotated: true, commentCount: res.comments.length, backup: res.backup, path: res.path }
}

module.exports = {
  parseRubric,
  slug,
  discoverSubmissions,
  assertLocalGradingModel,
  GRADING_SCHEMA,
  buildGradingPrompt,
  validateGradingRecord,
  exportGradingPacket,
  parseCanvasGradebook,
  matchSubmissionsToCanvas,
  exportCanvasGradebookCsv,
  annotateStudentDocxFeedback,
}
