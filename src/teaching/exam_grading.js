// Grading exam essay answers: prompts, checks, checkpoints and the result files.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { randomUUID } = require('node:crypto')
const { csvCell, hashFile } = require('./common')
const { slug } = require('./assignments')

function snapCriterionScore(rawPoints, maxPoints, { halfCreditOnly = true } = {}) {
  const clamped = Math.max(0, Math.min(maxPoints, Number(rawPoints) || 0))
  if (!halfCreditOnly) return Math.round(clamped * 1000) / 1000
  const allowed = [0, maxPoints / 2, maxPoints]
  let best = allowed[0]
  let bestDist = Math.abs(clamped - best)
  for (const val of allowed.slice(1)) {
    const d = Math.abs(clamped - val)
    if (d < bestDist || (d === bestDist && val > best)) {
      best = val
      bestDist = d
    }
  }
  return Math.round(best * 1000) / 1000
}

function buildExamGradingPrompt({ examName, question, globalInstructions = '', examAdjustmentNotes = '', globalProfile = null, globalStyleExamples = [], exemplars = [], submissionText, anonymizedLabel = 'Student', halfCreditOnly = true, effortFloor = 0 }) {
  const criteriaText = (question.criteria || []).map(c => {
    const half = Math.round((c.maxPoints / 2) * 1000) / 1000
    const stepNote = halfCreditOnly ? ` [allowed: 0, ${half}, or ${c.maxPoints}]` : ` [0 to ${c.maxPoints}]`
    return `- id="${c.id}" | ${c.name} (${c.maxPoints} pts${stepNote}): ${c.description}`
  }).join('\n')

  const globalProfileBlock = globalProfile
    ? [
      `TIER 1 — GLOBAL INSTRUCTOR GRADING PROFILE (learned across ${globalProfile.sampleSize} graded FRQs & ${globalProfile.questionCount} questions across all exams):`,
      `- Historical mean: ${Math.round(globalProfile.meanNormalized * 100)}% (median ${Math.round(globalProfile.medianNormalized * 100)}%).`,
      `- Distribution: ${globalProfile.pctFullCredit}% full (≥0.90), ${globalProfile.pctHighPartial}% high-partial (0.65–0.89), ${globalProfile.pctMidPartial}% mid-partial (0.35–0.64), ${globalProfile.pctLowAttempt}% low-effort/wrong attempt (0.01–0.34), ${globalProfile.pctZero}% zero.`,
      globalProfile.commonScores?.length ? `- Most common fractional scores awarded: ${globalProfile.commonScores.join(', ')}.` : '',
      ...(globalStyleExamples || []).map((ex, i) => `Global Style Anchor ${i + 1} (Other exam prompt: "${String(ex.crossQuestionPrompt || '').slice(0, 120)}") — Instructor assigned ${ex.instructorScore} / ${ex.maxPoints}:\n"""\n${String(ex.responseText || '').slice(0, 750)}\n"""`),
    ].filter(Boolean).join('\n')
    : ''

  const hasCrossQ = (exemplars || []).some(ex => ex.crossQuestionPrompt)
  const exemplarBlock = (exemplars || []).length
    ? [
      hasCrossQ
        ? 'TIER 2 — CROSS-QUESTION STYLE EXAMPLES (no prior history for this brand-new prompt — match the instructor\'s strictness and partial-credit threshold, NOT their topic content):'
        : 'TIER 2 — QUESTION-SPECIFIC CALIBRATION EXAMPLES (anonymized prior answers to THIS exact prompt — adjust from the global profile to match this question\'s exact criteria):',
      ...exemplars.map((ex, i) => `${ex.crossQuestionPrompt ? `Style Example ${i + 1} (Other prompt: "${String(ex.crossQuestionPrompt).slice(0, 140)}")` : `Question Example ${i + 1}`} — Instructor assigned ${ex.instructorScore} / ${ex.maxPoints}:\n"""\n${String(ex.responseText || '').slice(0, 1100)}\n"""`),
    ].join('\n\n')
    : ''

  const floorRule = Number(effortFloor) > 0
    ? `EFFORT CREDIT RULE: Set isReasonableAttempt=true if the student made a genuine, substantive written attempt to answer (even if physiologically wrong), or false if blank, off-topic filler, or minimal/no effort. Note: the system applies a minimum ${effortFloor} pt effort floor when isReasonableAttempt=true, so still score each individual rubric criterion strictly on scientific accuracy.`
    : ''

  const tier3Block = examAdjustmentNotes
    ? `TIER 3 — CURRENT-EXAM ADJUSTMENT NOTES (highest priority for this exam — if these conflict with older historical examples above, follow these adjustments):\n${examAdjustmentNotes}`
    : ''

  return [
    `You are assisting a university human physiology instructor by drafting rubric-aligned FRQ scores for "${examName || 'Exam'}" — Question ${question.number || ''}: ${question.title}.`,
    'This output is a DRAFT recommendation only; the instructor or TA will verify and assign the final grade.',
    globalProfileBlock,
    globalInstructions ? `INSTRUCTOR GRADING RULES:\n${globalInstructions}` : '',
    `EXAM PROMPT:\n${question.prompt}`,
    question.notes ? `QUESTION-SPECIFIC NOTES:\n${question.notes}` : '',
    `RUBRIC CRITERIA (total ${question.totalMaxPoints} pts):\n${criteriaText}`,
    halfCreditOnly
      ? 'SCORING RULE: For each criterion, assign ONLY 0 (missing/wrong), half credit (partly right), or full credit (correct). Do not invent content not present in the student answer. Quote short exact phrases as evidence. Flag any ambiguous or borderline answers in flagsForInstructor.'
      : 'SCORING RULE: Grade strictly against the rubric criteria. Quote short exact phrases as evidence. Never invent content not present in the answer. Flag uncertainty or borderline cases in flagsForInstructor.',
    floorRule,
    exemplarBlock,
    tier3Block,
    `RESPONSE TO GRADE (${anonymizedLabel}):`,
    `"""\n${String(submissionText || '').slice(0, 12_000)}\n"""`,
    'Return valid JSON matching the schema with one score entry per rubric criterionId.',
  ].filter(Boolean).join('\n\n')
}

function validateExamGradingRecord(question, rawModelResult, item, { halfCreditOnly = true, effortFloor = 0, minEffortChars = 40 } = {}) {
  const scoresById = new Map()
  for (const s of rawModelResult?.scores || []) {
    if (s && typeof s.criterionId === 'string') scoresById.set(s.criterionId.toLowerCase(), s)
  }
  const flags = [...(Array.isArray(rawModelResult?.flagsForInstructor) ? rawModelResult.flagsForInstructor.map(String) : [])]
  const verifiedScores = []
  let suggestedTotal = 0

  for (const c of question.criteria || []) {
    const match = scoresById.get(c.id.toLowerCase()) || (rawModelResult?.scores || []).find(s => String(s?.criterionId || '').toLowerCase() === c.name.toLowerCase())
    const rawPts = Number(match?.suggestedPoints)
    let pts
    if (!Number.isFinite(rawPts)) {
      pts = 0
      flags.push(`Missing numeric score for "${c.name}"; defaulted to 0 for review.`)
    } else {
      if (rawPts < 0 || rawPts > c.maxPoints) {
        flags.push(`Out-of-range score (${rawPts}) for "${c.name}" clamped to [0, ${c.maxPoints}].`)
      }
      pts = snapCriterionScore(rawPts, c.maxPoints, { halfCreditOnly })
    }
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

  suggestedTotal = Math.round(Math.min(question.totalMaxPoints, Math.max(0, suggestedTotal)) * 100) / 100
  const floorVal = Number(effortFloor) > 0 ? Math.min(question.totalMaxPoints, Number(effortFloor)) : 0
  const cleanResp = String(item.text || '').trim()
  const isReasonableAttempt = !item.isBlank && cleanResp.length >= minEffortChars && rawModelResult?.isReasonableAttempt !== false
  let effortFloorApplied = false
  if (floorVal > 0 && isReasonableAttempt && suggestedTotal < floorVal) {
    suggestedTotal = Math.round(floorVal * 100) / 100
    effortFloorApplied = true
    flags.push(`Minimum effort floor (${suggestedTotal} pts) applied for substantive attempt; verify credit.`)
  }
  const percent = question.totalMaxPoints > 0 ? Math.round((suggestedTotal / question.totalMaxPoints) * 1000) / 10 : 0
  return {
    questionId: question.id,
    questionNumber: question.number,
    questionTitle: question.title,
    rowIndex: item.rowIndex,
    studentName: item.studentName || '',
    canvasId: item.canvasId || '',
    sisId: item.sisId || '',
    section: item.section || '',
    responseText: item.text || '',
    isBlank: !!item.isBlank,
    isReasonableAttempt,
    effortFloorApplied,
    scores: verifiedScores,
    suggestedTotal,
    totalMaxPoints: question.totalMaxPoints,
    suggestedPercent: percent,
    overallFeedback: String(rawModelResult?.overallFeedback || '').trim(),
    flagsForInstructor: [...new Set(flags.filter(Boolean))],
    instructorApprovalRequired: true,
  }
}

// Determines whether a fast Pass-1 local grade should escalate to a stronger local Pass-2 model.
function shouldEscalateGradingRecord(rec, { lowRatio = 0.2, highRatio = 0.85, shortFullChars = 120, longZeroChars = 220 } = {}) {
  if (!rec || rec.isBlank) return { escalate: false, reasons: [] }
  const reasons = []
  const maxPts = Number(rec.totalMaxPoints) > 0 ? Number(rec.totalMaxPoints) : 1
  const ratio = (Number(rec.suggestedTotal) || 0) / maxPts
  const len = String(rec.responseText || '').trim().length
  if (ratio > lowRatio && ratio < highRatio) reasons.push(`partial-credit band (${rec.suggestedTotal}/${maxPts})`)
  if ((rec.flagsForInstructor || []).length > 0) reasons.push(`flagged in Pass 1 (${rec.flagsForInstructor.length})`)
  if (ratio >= highRatio && len > 0 && len < shortFullChars) reasons.push(`short high-score answer (${len} chars)`)
  if (ratio <= lowRatio && len >= longZeroChars) reasons.push(`substantive low-score answer (${len} chars)`)
  return { escalate: reasons.length > 0, reasons }
}

function computeCalibrationMetrics(pairs) {
  const valid = (pairs || []).filter(p => Number.isFinite(Number(p.predicted)) && Number.isFinite(Number(p.actual)))
  const n = valid.length
  if (!n) {
    return { n: 0, mae: null, rmse: null, bias: null, biasDirection: 'none', within010: 0, within015: 0, within020: 0, pearsonR: null, topDisagreements: [] }
  }
  let sumAbs = 0, sumSq = 0, sumDiff = 0
  let w10 = 0, w15 = 0, w20 = 0
  const xs = [], ys = []
  for (const p of valid) {
    const pred = Number(p.predicted), act = Number(p.actual)
    const maxPts = Number(p.maxPoints) > 0 ? Number(p.maxPoints) : 1
    const diff = pred - act
    const absErr = Math.abs(diff)
    const relErr = absErr / maxPts
    sumAbs += absErr
    sumSq += diff * diff
    sumDiff += diff
    if (relErr <= 0.10 + 1e-9) w10++
    if (relErr <= 0.15 + 1e-9) w15++
    if (relErr <= 0.20 + 1e-9) w20++
    xs.push(act); ys.push(pred)
  }
  const mae = Math.round((sumAbs / n) * 1000) / 1000
  const rmse = Math.round(Math.sqrt(sumSq / n) * 1000) / 1000
  const bias = Math.round((sumDiff / n) * 1000) / 1000
  const meanX = xs.reduce((a, b) => a + b, 0) / n
  const meanY = ys.reduce((a, b) => a + b, 0) / n
  let num = 0, denX = 0, denY = 0
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX, dy = ys[i] - meanY
    num += dx * dy; denX += dx * dx; denY += dy * dy
  }
  const pearsonR = (denX > 0 && denY > 0) ? Math.round((num / Math.sqrt(denX * denY)) * 1000) / 1000 : null
  const topDisagreements = [...valid]
    .map(p => ({ ...p, absError: Math.round(Math.abs(Number(p.predicted) - Number(p.actual)) * 1000) / 1000, diff: Math.round((Number(p.predicted) - Number(p.actual)) * 1000) / 1000 }))
    .sort((a, b) => b.absError - a.absError)
    .slice(0, 8)

  return {
    n,
    mae,
    rmse,
    bias,
    biasDirection: Math.abs(bias) < 0.02 ? 'balanced' : (bias > 0 ? 'more generous than instructor' : 'stricter than instructor'),
    within010: Math.round((w10 / n) * 1000) / 10,
    within015: Math.round((w15 / n) * 1000) / 10,
    within020: Math.round((w20 / n) * 1000) / 10,
    pearsonR,
    topDisagreements,
  }
}

function loadGradingCheckpoint(checkpointPath) {
  try {
    if (!checkpointPath || !fs.existsSync(checkpointPath)) return null
    const raw = JSON.parse(fs.readFileSync(checkpointPath, 'utf8'))
    if (raw && typeof raw === 'object' && raw.completed && typeof raw.completed === 'object') return raw
  } catch {}
  return null
}

// Fingerprint of everything besides the model and rubric that changes a draft grade.
function gradingSettingsSignature({ halfCreditOnly, effortFloor, examAdjustmentNotes, exemplarsPerQuestion, bank }) {
  const { createdAt, updatedAt, generatedAt, ...calibration } = bank || {}
  return crypto.createHash('sha256').update(JSON.stringify([!!halfCreditOnly, effortFloor, examAdjustmentNotes, exemplarsPerQuestion, bank ? calibration : null])).digest('hex')
}

function saveGradingCheckpoint(checkpointPath, state) {
  const abs = path.resolve(checkpointPath)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  const tmp = `${abs}.${randomUUID()}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { encoding: 'utf8', flag: 'wx' })
  try { fs.renameSync(tmp, abs) } finally { try { fs.unlinkSync(tmp) } catch {} }
  return abs
}

function exportExamGradingPackets(outputDir, { examName = 'Exam', modelId = 'local', rubric, quiz, records }) {
  const dir = path.resolve(outputDir)
  fs.mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const slugName = slug(examName, 1)
  const horizontalCsvPath = path.join(dir, `${slugName}-horizontal-ta-review-${stamp}.csv`)
  const totalsCsvPath = path.join(dir, `${slugName}-student-totals-${stamp}.csv`)
  const mdPath = path.join(dir, `${slugName}-review-packet-${stamp}.md`)

  // Group horizontally by question; sort flagged responses first within each question for fast TA triage.
  const sortedRecords = [...(records || [])].sort((a, b) => {
    if ((a.questionNumber || 0) !== (b.questionNumber || 0)) return (a.questionNumber || 0) - (b.questionNumber || 0)
    const aFlag = (a.flagsForInstructor?.length || 0) > 0 ? 0 : 1
    const bFlag = (b.flagsForInstructor?.length || 0) > 0 ? 0 : 1
    if (aFlag !== bFlag) return aFlag - bFlag
    return String(a.studentName || a.canvasId).localeCompare(String(b.studentName || b.canvasId))
  })

  const hHeaders = [
    'Question_Number', 'Question_Title', 'Student_Name', 'Canvas_ID', 'SIS_ID', 'Section',
    'Response_Status', 'Student_Response', 'Criterion_Breakdown', 'Draft_FRQ_Score', 'Max_Points',
    'Flags', 'Draft_Feedback', 'Approved_Score', 'Review_Status',
  ]
  const hRows = [hHeaders.map(csvCell).join(',')]
  for (const r of sortedRecords) {
    const breakdown = (r.scores || []).map(s => `${s.criterionName}: ${s.suggestedPoints}/${s.maxPoints}`).join(' | ')
    hRows.push([
      r.questionNumber ?? '',
      r.questionTitle ?? '',
      r.studentName ?? '',
      r.canvasId ?? '',
      r.sisId ?? '',
      r.section ?? '',
      r.isBlank ? 'No Answer' : 'Answered',
      r.responseText ?? '',
      breakdown,
      r.suggestedTotal,
      r.totalMaxPoints,
      (r.flagsForInstructor || []).join('; '),
      r.overallFeedback ?? '',
      r.isBlank ? 0 : '',
      r.isBlank ? 'BLANK_AUTO_ZERO' : 'PENDING_REVIEW',
    ].map(csvCell).join(','))
  }

  // Per-student rollup combining auto-graded non-essay points + draft FRQ totals.
  const byStudent = new Map()
  for (const st of quiz?.students || []) {
    byStudent.set(st.rowIndex, { student: st, items: [] })
  }
  for (const r of sortedRecords) {
    if (!byStudent.has(r.rowIndex)) {
      byStudent.set(r.rowIndex, { student: { rowIndex: r.rowIndex, name: r.studentName, canvasId: r.canvasId, sisId: r.sisId, section: r.section, autoGradedOtherPoints: 0, pointsPossible: null }, items: [] })
    }
    byStudent.get(r.rowIndex).items.push(r)
  }
  // Free-response points already graded in Canvas and not redrafted here still belong in the total.
  const drafted = new Set(sortedRecords.map(r => `${r.quizKey}::${r.rowIndex}`))
  const alreadyGraded = new Map()
  for (const q of quiz?.essayQuestions || []) {
    for (const r of q.responses || []) {
      if (r.isBlank || !r.isGraded || drafted.has(`${q.key}::${r.rowIndex}`)) continue
      alreadyGraded.set(r.rowIndex, (alreadyGraded.get(r.rowIndex) || 0) + (Number(r.earnedPoints) || 0))
    }
  }

  const tHeaders = [
    'Student_Name', 'Canvas_ID', 'SIS_ID', 'Section',
    'Auto_Graded_Other_Points', 'Assigned_FRQ_Count', 'Draft_FRQ_Total', 'Draft_Combined_Total',
    'Points_Possible', 'Flagged_FRQ_Count', 'FRQ_Breakdown', 'Instructor_Approved', 'Already_Graded_FRQ_Points',
  ]
  const tRows = [tHeaders.map(csvCell).join(',')]
  for (const { student, items } of [...byStudent.values()].sort((a, b) => String(a.student.name).localeCompare(String(b.student.name)))) {
    const frqTotal = Math.round(items.reduce((s, x) => s + (Number(x.suggestedTotal) || 0), 0) * 100) / 100
    const otherPts = Math.round((Number(student.autoGradedOtherPoints) || 0) * 100) / 100
    const gradedPts = Math.round((alreadyGraded.get(student.rowIndex) || 0) * 100) / 100
    const combined = Math.round((otherPts + frqTotal + gradedPts) * 100) / 100
    const flagCount = items.filter(x => (x.flagsForInstructor?.length || 0) > 0).length
    const frqSummary = items.map(x => `Q${x.questionNumber} (${x.questionTitle}): ${x.suggestedTotal}/${x.totalMaxPoints}`).join(' | ')
    tRows.push([
      student.name,
      student.canvasId,
      student.sisId,
      student.section,
      otherPts,
      items.length,
      frqTotal,
      combined,
      student.pointsPossible ?? '',
      flagCount,
      frqSummary,
      'PENDING_REVIEW',
      gradedPts,
    ].map(csvCell).join(','))
  }

  const mdLines = [
    `# Horizontal Exam FRQ Draft Review Packet: ${examName}`,
    '',
    '> **Instructor/TA verification required:** All draft scores were generated locally on this computer via Ollama. Flagged items are listed first within each question.',
    '',
    `- **Model (local-only):** \`${modelId}\``,
    `- **Rubric:** ${rubric?.title || 'Custom'}`,
    `- **Students in CSV:** ${quiz?.studentCount ?? byStudent.size}`,
    `- **FRQ responses evaluated:** ${sortedRecords.length}`,
    '',
  ]
  let lastQ = null
  for (const r of sortedRecords) {
    if (r.questionId !== lastQ) {
      lastQ = r.questionId
      mdLines.push(`## Q${r.questionNumber}: ${r.questionTitle} (/${r.totalMaxPoints})`, '')
    }
    const flagTag = r.flagsForInstructor?.length ? ` · **FLAGGED (${r.flagsForInstructor.length})**` : ''
    mdLines.push(`### ${r.studentName || r.canvasId} (ID: ${r.canvasId}) — Draft: ${r.suggestedTotal}/${r.totalMaxPoints}${flagTag}`)
    if (r.isBlank) {
      mdLines.push('_No Answer (auto-scored 0)._', '')
      continue
    }
    if (r.flagsForInstructor?.length) mdLines.push(`**Flags:** ${r.flagsForInstructor.join(' | ')}`)
    mdLines.push('', '| Criterion | Draft | Max | Rationale | Evidence |', '| --- | ---: | ---: | --- | --- |')
    for (const s of r.scores || []) {
      mdLines.push(`| ${s.criterionName.replace(/\|/g, '/')} | ${s.suggestedPoints} | ${s.maxPoints} | ${s.rationale.replace(/[\r\n|]+/g, ' ')} | ${s.evidenceQuote.replace(/[\r\n|]+/g, ' ')} |`)
    }
    if (r.overallFeedback) mdLines.push('', `**Draft feedback:** ${r.overallFeedback}`)
    mdLines.push('')
  }

  const writeAtomic = (file, content) => {
    const tmp = `${file}.${randomUUID()}.tmp`
    fs.writeFileSync(tmp, content, { encoding: 'utf8', flag: 'wx' })
    try { fs.renameSync(tmp, file) } finally { try { fs.unlinkSync(tmp) } catch {} }
  }
  writeAtomic(horizontalCsvPath, hRows.join('\r\n') + '\r\n')
  writeAtomic(totalsCsvPath, tRows.join('\r\n') + '\r\n')
  writeAtomic(mdPath, mdLines.join('\n'))

  return {
    horizontalCsvPath,
    horizontalCsvSha256: hashFile(horizontalCsvPath),
    totalsCsvPath,
    totalsCsvSha256: hashFile(totalsCsvPath),
    mdPath,
    mdSha256: hashFile(mdPath),
    evaluatedCount: sortedRecords.length,
    verified: fs.existsSync(horizontalCsvPath) && fs.existsSync(totalsCsvPath) && fs.existsSync(mdPath),
  }
}

module.exports = {
  snapCriterionScore,
  buildExamGradingPrompt,
  validateExamGradingRecord,
  shouldEscalateGradingRecord,
  computeCalibrationMetrics,
  loadGradingCheckpoint,
  gradingSettingsSignature,
  saveGradingCheckpoint,
  exportExamGradingPackets,
}
