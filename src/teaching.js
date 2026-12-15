const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { randomUUID } = require('node:crypto')
const { unzipSync, zipSync } = require('fflate')
const { editDocx, editDocxStructure, addDocxComments } = require('./docx_edit')
const { createWord } = require('./word')
const { parseDelimited, serializeDelimited, parsePptxSlides, parseDocxBlocks } = require('./workbench')

const encodeXml = text => String(text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

const SUBMISSION_EXT = /\.(txt|md|markdown|docx|pdf)$/i
const MAX_SUBMISSION_FILES = 150
const MAX_SUBMISSION_BYTES = 10 * 1024 * 1024

const decodeXml = text => text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
  return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e.toLowerCase()]
})

function csvCell(value) {
  const s = String(value ?? '')
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function hashFile(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

// ---------- Syllabus Reviser ----------

function scanSyllabusDocx(file) {
  const abs = path.resolve(file)
  if (path.extname(abs).toLowerCase() !== '.docx') throw new Error('Syllabus must be a .docx Word document')
  const st = fs.lstatSync(abs)
  if (!st.isFile() || st.isSymbolicLink()) throw new Error('Syllabus must be a regular file, not a symbolic link')
  const zip = unzipSync(fs.readFileSync(abs))
  if (!zip['[Content_Types].xml'] || !zip['word/document.xml']) throw new Error('The file is not a valid Word DOCX package')
  const targets = Object.keys(zip).filter(name => /^word\/(document|header\d*|footer\d*)\.xml$/i.test(name))
  const paragraphs = []
  const detectedTerms = new Set()
  const detectedDates = new Set()
  const detectedPolicies = []

  const termRe = /\b(?:Spring|Summer|Fall|Autumn|Winter)\s+20\d{2}\b/gi
  const dateRe = /\b(?:(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:,\s*20\d{2})?|\d{1,2}\/\d{1,2}\/\d{2,4})\b/gi
  const policyRe = /\b(grading|attendance|late\s+work|academic\s+integrity|accommodation|disability|office\s+hours|exam|final\s+exam|ai\s+policy|generative\s+ai)\b/i

  for (const part of targets) {
    const xml = Buffer.from(zip[part]).toString('utf8')
    for (const m of xml.matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)) {
      const text = [...m[0].matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map(t => decodeXml(t[1])).join('').trim()
      if (!text) continue
      paragraphs.push({ part, text })
      for (const tm of text.matchAll(termRe)) detectedTerms.add(tm[0])
      for (const dm of text.matchAll(dateRe)) detectedDates.add(dm[0])
      if (policyRe.test(text) && text.length < 300) detectedPolicies.push(text)
    }
  }
  return {
    path: abs,
    sha256: hashFile(abs),
    paragraphCount: paragraphs.length,
    detectedTerms: [...detectedTerms],
    detectedDates: [...detectedDates].slice(0, 60),
    detectedPolicyHeadings: detectedPolicies.slice(0, 30),
    preview: paragraphs.slice(0, 40).map(p => p.text),
  }
}

function applySyllabusRevisions(file, { replacements = [], structuralOperations = [] } = {}) {
  const abs = path.resolve(file)
  if (!replacements.length && !structuralOperations.length) {
    throw new Error('Provide at least one targeted replacement or structural operation to revise the syllabus')
  }
  const results = { path: abs, backups: [], replacements: null, structuralOperations: 0, verified: false }
  if (replacements.length) {
    const r = editDocx(abs, replacements, { requireEveryReplacement: true })
    results.replacements = r.replacements
    results.backups.push(r.backup)
  }
  if (structuralOperations.length) {
    const s = editDocxStructure(abs, structuralOperations)
    results.structuralOperations = s.operations
    results.backups.push(s.backup)
  }
  results.verified = true
  results.outputSha256 = hashFile(abs)
  return results
}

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

// ---------- Physiology Exam & Question Bank Generator (Canvas QTI 1.2 + DOCX) ----------
const EXAM_SCHEMA = {
  type: 'object',
  required: ['title', 'questions'],
  properties: {
    title: { type: 'string' },
    questions: {
      type: 'array',
      items: {
        type: 'object',
        required: ['type', 'stem', 'points'],
        properties: {
          type: { type: 'string', enum: ['mcq', 'short_answer', 'clinical_vignette'] },
          stem: { type: 'string' },
          options: { type: 'array', items: { type: 'string' } },
          correctIndex: { type: 'integer' },
          sampleAnswer: { type: 'string' },
          rationale: { type: 'string' },
          learningObjective: { type: 'string' },
          points: { type: 'number' },
          citation: { type: 'string' },
        },
      },
    },
  },
}

function buildExamPrompt({ title, topic, objectives = '', mcqCount = 6, shortCount = 2, vignetteCount = 2, sourceExcerpts = '' }) {
  return [
    `Create a university human physiology exam question bank titled "${title || topic || 'Physiology Quiz'}".`,
    `Topic: ${topic || 'Human Physiology'}`,
    objectives ? `Learning objectives:\n${objectives}` : '',
    `Question mix: ${mcqCount} multiple-choice ("mcq", 4 options A-D, 0-based correctIndex), ${vignetteCount} clinical physiology vignette MCQs ("clinical_vignette", 4 options, 0-based correctIndex), and ${shortCount} short-answer ("short_answer", with detailed sampleAnswer).`,
    'Every question must include a concise rationale explaining why the correct answer is right and why key distractors are wrong, plus a learningObjective tag.',
    sourceExcerpts ? `\nGROUNDING EXCERPTS FROM COURSE TEXTBOOKS/SLIDES (cite exact file/page when used):\n${sourceExcerpts.slice(0, 24_000)}` : '',
    '\nReturn valid JSON matching the schema.',
  ].filter(Boolean).join('\n\n')
}

function validateQuestionBank(raw, fallbackTitle = 'Physiology Exam') {
  const title = String(raw?.title || fallbackTitle).trim() || fallbackTitle
  const items = Array.isArray(raw?.questions) ? raw.questions : []
  const questions = []
  for (let i = 0; i < items.length; i++) {
    const q = items[i]
    if (!q || !String(q.stem || '').trim()) continue
    const type = ['mcq', 'short_answer', 'clinical_vignette'].includes(q.type) ? q.type : (Array.isArray(q.options) && q.options.length >= 2 ? 'mcq' : 'short_answer')
    const points = Number.isFinite(Number(q.points)) && Number(q.points) > 0 ? Number(q.points) : (type === 'short_answer' ? 5 : 2)
    if (type === 'short_answer') {
      questions.push({
        id: `q${i + 1}`,
        type,
        stem: String(q.stem).trim(),
        sampleAnswer: String(q.sampleAnswer || q.rationale || '').trim(),
        rationale: String(q.rationale || '').trim(),
        learningObjective: String(q.learningObjective || '').trim(),
        citation: String(q.citation || '').trim(),
        points,
      })
    } else {
      const options = (Array.isArray(q.options) ? q.options : []).map(o => String(o || '').trim()).filter(Boolean)
      if (options.length < 2) continue
      const correctIndex = Number.isInteger(q.correctIndex) && q.correctIndex >= 0 && q.correctIndex < options.length ? q.correctIndex : 0
      questions.push({
        id: `q${i + 1}`,
        type,
        stem: String(q.stem).trim(),
        options,
        correctIndex,
        rationale: String(q.rationale || '').trim(),
        learningObjective: String(q.learningObjective || '').trim(),
        citation: String(q.citation || '').trim(),
        points,
      })
    }
  }
  const totalPoints = Math.round(questions.reduce((s, q) => s + q.points, 0) * 100) / 100
  return { title, questions, totalPoints }
}

// Generates a valid Canvas-importable QTI 1.2 ZIP package (imsmanifest.xml + assessment XML).
function exportQtiZip(outPath, quiz) {
  const bank = validateQuestionBank(quiz)
  if (!bank.questions.length) throw new Error('Question bank has no valid questions to export')
  const assessId = `quorum_qti_${randomUUID().slice(0, 8)}`
  const itemsXml = bank.questions.map((q, idx) => {
    const itemId = `${assessId}_item_${idx + 1}`
    const title = `Question ${idx + 1}${q.learningObjective ? ` (${q.learningObjective.slice(0, 40)})` : ''}`
    if (q.type === 'short_answer') {
      return `<item ident="${itemId}" title="${encodeXml(title)}">
  <itemmetadata><qtimetadata>
    <qtimetadatafield><fieldlabel>question_type</fieldlabel><fieldentry>essay_question</fieldentry></qtimetadatafield>
    <qtimetadatafield><fieldlabel>points_possible</fieldlabel><fieldentry>${q.points}</fieldentry></qtimetadatafield>
  </qtimetadata></itemmetadata>
  <presentation>
    <material><mattext texttype="text/html">${encodeXml(`<p>${q.stem}</p>`)}</mattext></material>
    <response_str ident="response1" rcardinality="Single"><render_fib><response_label ident="answer1" rshuffle="No"/></render_fib></response_str>
  </presentation>
  <itemfeedback ident="general_fb"><flow_mat><material><mattext texttype="text/html">${encodeXml(`<p>${q.sampleAnswer || q.rationale}</p>`)}</mattext></material></flow_mat></itemfeedback>
</item>`
    }
    const labels = q.options.map((opt, oi) => `      <response_label ident="opt_${oi}"><material><mattext texttype="text/plain">${encodeXml(opt)}</mattext></material></response_label>`).join('\n')
    return `<item ident="${itemId}" title="${encodeXml(title)}">
  <itemmetadata><qtimetadata>
    <qtimetadatafield><fieldlabel>question_type</fieldlabel><fieldentry>multiple_choice_question</fieldentry></qtimetadatafield>
    <qtimetadatafield><fieldlabel>points_possible</fieldlabel><fieldentry>${q.points}</fieldentry></qtimetadatafield>
  </qtimetadata></itemmetadata>
  <presentation>
    <material><mattext texttype="text/html">${encodeXml(`<p>${q.stem}</p>`)}</mattext></material>
    <response_lid ident="response1" rcardinality="Single"><render_choice>
${labels}
    </render_choice></response_lid>
  </presentation>
  <resprocessing>
    <outcomes><decvar maxvalue="100" minvalue="0" varname="SCORE" vartype="Decimal"/></outcomes>
    <respcondition continue="No">
      <conditionvar><varequal respident="response1">opt_${q.correctIndex}</varequal></conditionvar>
      <setvar action="Set" varname="SCORE">100</setvar>
    </respcondition>
  </resprocessing>
  ${q.rationale ? `<itemfeedback ident="general_fb"><flow_mat><material><mattext texttype="text/html">${encodeXml(`<p>${q.rationale}</p>`)}</mattext></material></flow_mat></itemfeedback>` : ''}
</item>`
  }).join('\n')

  const assessmentXml = `<?xml version="1.0" encoding="UTF-8"?>
<questestinterop xmlns="http://www.imsglobal.org/xsd/ims_qtiasiv1p2">
  <assessment ident="${assessId}" title="${encodeXml(bank.title)}">
    <section ident="root_section">
${itemsXml}
    </section>
  </assessment>
</questestinterop>`

  const manifestXml = `<?xml version="1.0" encoding="UTF-8"?>
<manifest identifier="man_${assessId}" xmlns="http://www.imsglobal.org/xsd/imsccv1p1/imscp_v1p1">
  <organizations/>
  <resources>
    <resource identifier="${assessId}" type="imsqti_xmlv1p2">
      <file href="${assessId}.xml"/>
    </resource>
  </resources>
</manifest>`

  const dest = path.resolve(outPath)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  const zip = zipSync({
    'imsmanifest.xml': Buffer.from(manifestXml, 'utf8'),
    [`${assessId}.xml`]: Buffer.from(assessmentXml, 'utf8'),
  }, { level: 6 })
  const tmp = `${dest}.${randomUUID()}.tmp`
  fs.writeFileSync(tmp, zip, { flag: 'wx' })
  try { fs.renameSync(tmp, dest) } finally { try { fs.unlinkSync(tmp) } catch {} }
  return { qtiPath: dest, sha256: hashFile(dest), questionCount: bank.questions.length, totalPoints: bank.totalPoints, verified: fs.existsSync(dest) }
}

async function exportExamDocxPair(outputDir, quiz) {
  const bank = validateQuestionBank(quiz)
  const dir = path.resolve(outputDir)
  fs.mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const base = slug(bank.title, 1)
  const studentPath = path.join(dir, `${base}-student-exam-${stamp}.docx`)
  const keyPath = path.join(dir, `${base}-answer-key-${stamp}.docx`)
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

  const studentMd = [`# ${bank.title}`, '', `Total Points: ${bank.totalPoints}`, '']
  const keyMd = [`# ${bank.title} — Instructor Answer Key`, '', `Total Points: ${bank.totalPoints}`, '']
  for (let i = 0; i < bank.questions.length; i++) {
    const q = bank.questions[i]
    studentMd.push(`## Question ${i + 1} (${q.points} pts)`, '', q.stem, '')
    keyMd.push(`## Question ${i + 1} (${q.points} pts)${q.learningObjective ? ` — ${q.learningObjective}` : ''}`, '', q.stem, '')
    if (q.type === 'short_answer') {
      studentMd.push('_Answer:_', '', '')
      keyMd.push(`**Sample Answer:** ${q.sampleAnswer}`, q.rationale ? `**Rationale:** ${q.rationale}` : '', q.citation ? `**Source:** ${q.citation}` : '', '')
    } else {
      for (let oi = 0; oi < q.options.length; oi++) {
        studentMd.push(`- **${letters[oi]}.** ${q.options[oi]}`)
        keyMd.push(`- **${letters[oi]}.** ${q.options[oi]}${oi === q.correctIndex ? ' **(CORRECT)**' : ''}`)
      }
      studentMd.push('')
      keyMd.push('', `**Correct Answer:** ${letters[q.correctIndex]}`, q.rationale ? `**Rationale:** ${q.rationale}` : '', q.citation ? `**Source:** ${q.citation}` : '', '')
    }
  }
  await createWord(studentPath, studentMd.join('\n'))
  await createWord(keyPath, keyMd.join('\n'))
  return { studentPath, keyPath, studentSha256: hashFile(studentPath), keySha256: hashFile(keyPath), verified: fs.existsSync(studentPath) && fs.existsSync(keyPath) }
}

// ---------- Slide-to-Study-Guide Builder ----------
async function extractSlideMaterial(filePath, { extractPdf } = {}) {
  const abs = path.resolve(filePath)
  const ext = path.extname(abs).toLowerCase()
  if (ext === '.pptx') {
    const slides = parsePptxSlides(fs.readFileSync(abs), abs)
    return {
      title: path.basename(abs, ext),
      slideCount: slides.length,
      text: slides.map(s => `### Slide ${s.number}: ${s.title}\n${(s.body || []).join('\n')}${s.notes ? `\nSpeaker notes: ${s.notes}` : ''}`).join('\n\n'),
    }
  }
  if (ext === '.pdf' && typeof extractPdf === 'function') {
    const raw = String(await extractPdf(abs) || '')
    const pages = raw.split('\f').map(p => p.trim()).filter(Boolean)
    return {
      title: path.basename(abs, ext),
      slideCount: pages.length,
      text: pages.map((p, i) => `### Slide/Page ${i + 1}\n${p}`).join('\n\n'),
    }
  }
  throw new Error('Choose a PowerPoint (.pptx) or PDF lecture slide file')
}

function buildStudyGuidePrompt({ title, slideText, objectives = '' }) {
  return [
    `Create a clear, exam-ready university Human Physiology Study Guide from the lecture slides "${title}".`,
    objectives ? `Focus learning objectives:\n${objectives}` : '',
    'Structure with clean Markdown headings:',
    '1. High-Yield Overview & Key Mechanisms',
    '2. Core Terminology & Physiological Equations/Relationships',
    '3. Clinical Correlations & Pathophysiology',
    '4. Common Exam Traps & Misconceptions',
    '5. 6 Self-Check Practice Questions (with hidden/bottom Answer Key)',
    'Stay strictly grounded in the lecture content below. Do not invent facts or citations.',
    '',
    'LECTURE SLIDES:',
    String(slideText || '').slice(0, 32_000),
  ].filter(Boolean).join('\n\n')
}

async function exportStudyGuideDocx(outputDir, { title, markdown }) {
  const dir = path.resolve(outputDir)
  fs.mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const docxPath = path.join(dir, `study-guide-${slug(title, 1)}-${stamp}.docx`)
  const mdPath = path.join(dir, `study-guide-${slug(title, 1)}-${stamp}.md`)
  fs.writeFileSync(mdPath, String(markdown || ''), 'utf8')
  await createWord(docxPath, String(markdown || ''))
  return { docxPath, mdPath, docxSha256: hashFile(docxPath), verified: fs.existsSync(docxPath) && fs.existsSync(mdPath) }
}

module.exports = {
  scanSyllabusDocx,
  applySyllabusRevisions,
  parseRubric,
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
  EXAM_SCHEMA,
  buildExamPrompt,
  validateQuestionBank,
  exportQtiZip,
  exportExamDocxPair,
  extractSlideMaterial,
  buildStudyGuidePrompt,
  exportStudyGuideDocx,
}
