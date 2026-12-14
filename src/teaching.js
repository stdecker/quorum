const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { randomUUID } = require('node:crypto')
const { unzipSync } = require('fflate')
const { editDocx, editDocxStructure } = require('./docx_edit')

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
}
