// Learning the instructor's grading style from earlier exams.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { slug } = require('./assignments')
const { promptSimilarity, parseCanvasQuizAnalysis, matchQuizQuestionsToRubric } = require('./exam_files')

function discoverMatchingHistoricalCsvs(folderPath, rubricDoc, { excludeFile = null, maxDepth = 3 } = {}) {
  const abs = path.resolve(String(folderPath || ''))
  const st = fs.lstatSync(abs)
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('Choose a real folder to scan')
  const excl = excludeFile ? path.resolve(excludeFile).toLowerCase() : null
  const csvFiles = []
  const walk = (dir, depth) => {
    if (depth < 0) return
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const e of entries) {
      if (e.isSymbolicLink() || e.name.startsWith('.')) continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walk(full, depth - 1)
      else if (e.isFile() && /\.csv$/i.test(e.name)) csvFiles.push(full)
    }
  }
  walk(abs, maxDepth)
  const studentFiles = csvFiles.filter(f => /student\s*analysis/i.test(path.basename(f)))
  const candidates = studentFiles.length ? studentFiles : csvFiles
  const matched = []
  for (const file of candidates) {
    if (excl && path.resolve(file).toLowerCase() === excl) continue
    try {
      const parsed = parseCanvasQuizAnalysis(fs.readFileSync(file, 'utf8'), { fileName: path.basename(file), rubricQuestions: rubricDoc?.questions || null })
      const matches = rubricDoc?.questions?.length ? matchQuizQuestionsToRubric(parsed.essayQuestions, rubricDoc.questions, { minSimilarity: 0.5 }) : []
      const matchedQs = matches.filter(m => m.matched)
      const gradedMatched = matchedQs.reduce((s, m) => s + m.gradedCount, 0)
      const ungradedMatched = matchedQs.reduce((s, m) => s + m.ungradedCount, 0)
      if (rubricDoc?.questions?.length) {
        const minQs = rubricDoc.questions.length >= 3 ? 2 : 1
        // Require strong question matches with graded responses and majority graded (skips ungraded current exams).
        if (matchedQs.length < minQs || gradedMatched < 1 || ungradedMatched > gradedMatched) continue
      }
      matched.push({
        file,
        rel: path.relative(abs, file),
        format: parsed.format,
        matchedQuestions: matchedQs.length,
        gradedResponses: gradedMatched,
        ungradedResponses: ungradedMatched,
      })
    } catch {}
  }
  return matched
}

// Scans a parent folder (e.g. Exams/Grading) across all semesters and builds ONE strictly de-identified
// course-wide calibration bank covering all exams (Exam 1, Exam 2, Final, etc.).
// Prompts are clustered by similarity across semesters; ungraded exams and suspicious all-zero rows are filtered out.
function buildCourseCalibrationBankFromFolder(folderPath, { bankName = 'Course Calibration Bank', rubricDocs = [], excludeFiles = [], maxDepth = 3 } = {}) {
  const abs = path.resolve(String(folderPath || ''))
  const st = fs.lstatSync(abs)
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('Choose a real Grading folder to scan')
  const excl = new Set((excludeFiles || []).filter(Boolean).map(f => path.resolve(f).toLowerCase()))

  const csvFiles = []
  const walk = (dir, depth) => {
    if (depth < 0) return
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const e of entries) {
      if (e.isSymbolicLink() || e.name.startsWith('.')) continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walk(full, depth - 1)
      else if (e.isFile() && /\.csv$/i.test(e.name)) csvFiles.push(full)
    }
  }
  walk(abs, maxDepth)
  const studentFiles = csvFiles.filter(f => /student\s*analysis/i.test(path.basename(f)))
  const candidates = studentFiles.length ? studentFiles : csvFiles
  const allRubricQs = (rubricDocs || []).flatMap(d => d?.questions || [])

  const parsedQuizzes = []
  for (const file of candidates) {
    if (excl.has(path.resolve(file).toLowerCase())) continue
    try {
      const q = parseCanvasQuizAnalysis(fs.readFileSync(file, 'utf8'), { fileName: path.relative(abs, file), rubricQuestions: allRubricQs.length ? allRubricQs : null })
      if (!q.essayQuestions.length) continue
      // Skip ungraded current-semester exams (no graded essays, or more ungraded than graded responses).
      if (q.gradedResponseCount < 1 || q.ungradedResponseCount > q.gradedResponseCount) continue
      parsedQuizzes.push(q)
    } catch {}
  }
  if (!parsedQuizzes.length) throw new Error('No graded Canvas Student Analysis CSV files were found in that folder.')
  return extractCourseCalibrationBank(parsedQuizzes, { bankName, rubricDocs })
}

// Builds a single de-identified course-wide calibration bank from 1+ parsed historical Canvas quizzes (all exams).
function extractCourseCalibrationBank(historicalQuizzes, { bankName = 'Course Calibration Bank', rubricDocs = [] } = {}) {
  const buckets = []
  const allRubricQs = (rubricDocs || []).flatMap(d => d?.questions || [])
  // Pre-seed buckets from any supplied rubric docs for crisp titles.
  for (const rq of allRubricQs) {
    if (buckets.some(b => promptSimilarity(b.canonicalPrompt, rq.prompt) >= 0.72)) continue
    buckets.push({
      bucketId: slug(rq.title || rq.prompt, buckets.length + 1),
      title: rq.title,
      canonicalPrompt: rq.prompt,
      maxPoints: rq.totalMaxPoints || 1,
      examples: [],
    })
  }

  const seenHashes = new Set()
  let skippedSuspiciousZeros = 0
  const skippedAnomalousQuestions = []
  const sourceFiles = []

  const findOrCreateBucket = qq => {
    let best = null, bestSim = 0
    for (const b of buckets) {
      const sim = Math.max(promptSimilarity(qq.prompt, b.canonicalPrompt), promptSimilarity(qq.prompt, `${b.title} ${b.canonicalPrompt}`))
      if (sim > bestSim) { bestSim = sim; best = b }
    }
    if (best && bestSim >= 0.58) return best
    // Skip short MCQ-like prompts that slipped through Classic Quizzes without a rubric.
    if (qq.prompt.length < 35) return null
    const cleanTitle = qq.prompt.replace(/\s+/g, ' ').trim().slice(0, 56)
    const created = {
      bucketId: `prompt_${buckets.length + 1}_${slug(cleanTitle, buckets.length + 1)}`,
      title: cleanTitle,
      canonicalPrompt: qq.prompt,
      maxPoints: qq.maxPoints > 0 ? qq.maxPoints : 1,
      examples: [],
    }
    buckets.push(created)
    return created
  }

  for (const quiz of historicalQuizzes || []) {
    if (quiz.fileName) sourceFiles.push(quiz.fileName)
    // Detect students whose FRQ set in this exam was zeroed out despite writing substantial prose
    // (e.g. academic misconduct 0 or ungraded Classic Quiz rows).
    const studentStats = new Map()
    for (const qq of quiz.essayQuestions || []) {
      for (const resp of qq.responses || []) {
        if (resp.isBlank || !resp.isGraded) continue
        const st = studentStats.get(resp.rowIndex) || { longZeroCount: 0, zeroCount: 0, posCount: 0 }
        if (resp.earnedPoints === 0) {
          st.zeroCount++
          if (resp.text.length >= 120) st.longZeroCount++
        } else if (resp.earnedPoints > 0) {
          st.posCount++
        }
        studentStats.set(resp.rowIndex, st)
      }
    }
    const zeroedStudents = new Set()
    for (const [ri, st] of studentStats.entries()) {
      const total = st.zeroCount + st.posCount
      if (st.longZeroCount >= 2 && total > 0 && (st.zeroCount / total) >= 0.7) zeroedStudents.add(ri)
    }

    for (const qq of quiz.essayQuestions || []) {
      if (qq.gradedCount < 1) continue
      // Detect giveaway / zero-variance question columns (e.g. instructor awarded 1.0 to all students
      // for fairness after a content/prompt mishap) so non-discriminating scores never skew calibration.
      const gradedNonBlank = (qq.responses || []).filter(r => !r.isBlank && r.isGraded && r.earnedPoints !== null && Number.isFinite(r.earnedPoints))
      if (gradedNonBlank.length >= 8) {
        const qMax = qq.maxPoints > 0 ? qq.maxPoints : 1
        const fullCreditCount = gradedNonBlank.filter(r => (r.earnedPoints / qMax) >= 0.99).length
        const distinctScores = new Set(gradedNonBlank.map(r => Math.round((r.earnedPoints / qMax) * 100)))
        if ((fullCreditCount / gradedNonBlank.length) >= 0.95 || distinctScores.size <= 1) {
          skippedAnomalousQuestions.push({
            source: quiz.fileName || 'historical',
            prompt: qq.prompt.slice(0, 72),
            count: gradedNonBlank.length,
            reason: `${fullCreditCount}/${gradedNonBlank.length} (${Math.round((fullCreditCount / gradedNonBlank.length) * 100)}%) identical/full credit — skipped as giveaway/override`,
          })
          continue
        }
      }

      const bucket = findOrCreateBucket(qq)
      if (!bucket) continue
      for (const resp of qq.responses || []) {
        if (resp.isBlank || !resp.isGraded || !resp.text || resp.text.length < 15) continue
        if (resp.earnedPoints === null || !Number.isFinite(resp.earnedPoints)) continue
        // Filter out misconduct-zeroed students and long (>=220 char) zero-score paragraphs (almost always
        // AI/misconduct zeros or ungraded Classic Quiz exports rather than genuine rubric zeros).
        if (resp.earnedPoints === 0 && (zeroedStudents.has(resp.rowIndex) || resp.text.length >= 220)) {
          skippedSuspiciousZeros++
          continue
        }
        const normHash = crypto.createHash('sha256').update(`${bucket.bucketId}|${resp.text.trim().toLowerCase()}`).digest('hex').slice(0, 16)
        if (seenHashes.has(normHash)) continue
        seenHashes.add(normHash)
        const maxPts = qq.maxPoints > 0 ? qq.maxPoints : (bucket.maxPoints || 1)
        const normScore = Math.max(0, Math.min(1, resp.earnedPoints / maxPts))
        const scaledScore = Math.round(normScore * (bucket.maxPoints || 1) * 1000) / 1000
        bucket.examples.push({
          exampleId: normHash,
          responseText: resp.text,
          instructorScore: scaledScore,
          maxPoints: bucket.maxPoints || 1,
          normalizedScore: Math.round(normScore * 1000) / 1000,
          sourceLabel: quiz.fileName || 'historical',
          sourceFormat: quiz.format || 'unknown',
        })
      }
    }
  }

  const nonEmptyBuckets = buckets.filter(b => b.examples.length > 0).sort((a, b) => b.examples.length - a.examples.length)
  const totalExamples = nonEmptyBuckets.reduce((s, b) => s + b.examples.length, 0)
  const instructorProfile = computeGlobalInstructorProfile(nonEmptyBuckets)
  return {
    version: 2,
    kind: 'course-wide',
    rubricTitle: bankName,
    bankName,
    createdAt: new Date().toISOString(),
    deidentified: true,
    sourceFileCount: sourceFiles.length,
    sourceFiles,
    questionCount: nonEmptyBuckets.length,
    totalExamples,
    skippedSuspiciousZeros,
    skippedAnomalousQuestions,
    instructorProfile,
    buckets: nonEmptyBuckets,
  }
}

// Computes an empirical global grading fingerprint across ALL exams & questions in the course bank.
function computeGlobalInstructorProfile(buckets) {
  const all = (buckets || []).flatMap(b => b.examples || [])
  const n = all.length
  if (!n) return null
  const scores = all.map(e => Number(e.normalizedScore) || 0).sort((a, b) => a - b)
  const mean = Math.round((scores.reduce((s, v) => s + v, 0) / n) * 1000) / 1000
  const median = Math.round(scores[Math.floor(n / 2)] * 1000) / 1000
  const pct = fn => Math.round((scores.filter(fn).length / n) * 1000) / 10
  const freq = new Map()
  for (const s of scores) {
    const k = (Math.round(s * 20) / 20).toFixed(2)
    freq.set(k, (freq.get(k) || 0) + 1)
  }
  const commonScores = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k]) => Number(k))
  return {
    sampleSize: n,
    questionCount: (buckets || []).length,
    meanNormalized: mean,
    medianNormalized: median,
    pctFullCredit: pct(v => v >= 0.9),
    pctHighPartial: pct(v => v >= 0.65 && v < 0.9),
    pctMidPartial: pct(v => v >= 0.35 && v < 0.65),
    pctLowAttempt: pct(v => v > 0 && v < 0.35),
    pctZero: pct(v => v === 0),
    commonScores,
  }
}

// Resolves NESTED calibration for ANY rubric question:
//   Tier 1 (Global): Course-wide empirical Instructor Profile (plus up to 2 cross-exam style essays ONLY when question history is sparse < sparseThreshold).
//   Tier 2 (Question-specific): Stratified anchors from this exact prompt (or cross-exam style fallback for brand-new questions).
function resolveCalibrationExemplars(bank, rubricQuestion, { count = 4, globalStyleCount = 2, sparseThreshold = 20, excludeIds = null, minSimilarity = 0.42 } = {}) {
  if (!bank || !rubricQuestion || count <= 0) {
    return { mode: 'none', bucketTitle: null, similarity: 0, poolSize: 0, globalProfile: null, globalStyleExamples: [], examples: [] }
  }
  const targetMax = Number(rubricQuestion.totalMaxPoints) > 0 ? Number(rubricQuestion.totalMaxPoints) : 1
  const rescale = (list, promptLabel = null) => list.map(e => ({
    ...e,
    instructorScore: Math.round(Math.max(0, Math.min(targetMax, (Number(e.normalizedScore) || 0) * targetMax)) * 1000) / 1000,
    maxPoints: targetMax,
    ...(promptLabel ? { crossQuestionPrompt: promptLabel } : {}),
  }))

  // Legacy v1 exam-specific bank support (byRubricId)
  if (bank.byRubricId && !Array.isArray(bank.buckets)) {
    const direct = bank.byRubricId[rubricQuestion.id]
    if (direct?.examples?.length) {
      const picked = selectStratifiedExemplars(direct.examples, { count, excludeIds })
      return { mode: 'question-matched', bucketTitle: direct.rubricTitle, similarity: 1, poolSize: direct.examples.length, pool: rescale(direct.examples), globalProfile: null, globalStyleExamples: [], examples: rescale(picked) }
    }
    return { mode: 'none', bucketTitle: null, similarity: 0, poolSize: 0, globalProfile: null, globalStyleExamples: [], examples: [] }
  }

  const buckets = Array.isArray(bank.buckets) ? bank.buckets : []
  const globalProfile = bank.instructorProfile || computeGlobalInstructorProfile(buckets)
  let best = null, bestSim = 0
  for (const b of buckets) {
    const sim = Math.max(
      promptSimilarity(rubricQuestion.prompt, b.canonicalPrompt),
      promptSimilarity(`${rubricQuestion.title} ${rubricQuestion.prompt}`, `${b.title} ${b.canonicalPrompt}`),
    )
    if (sim > bestSim) { bestSim = sim; best = b }
  }

  // Build cross-exam global style pool strictly from OTHER questions (used for brand-new or sparse questions).
  const otherBuckets = buckets.filter(b => !best || b.bucketId !== best.bucketId)
  const stylePool = []
  for (const b of otherBuckets.slice(0, 6)) {
    const rep = selectStratifiedExemplars(b.examples, { count: 4, excludeIds })
    for (const ex of rep) stylePool.push({ ...ex, _promptLabel: b.canonicalPrompt || b.title })
  }

  if (best && bestSim >= minSimilarity && best.examples?.length) {
    const pickedQ = selectStratifiedExemplars(best.examples, { count, excludeIds })
    const isSparse = best.examples.length < sparseThreshold
    const pickedGlobal = (isSparse && globalStyleCount > 0)
      ? selectStratifiedExemplars(stylePool, { count: Math.min(globalStyleCount, 2), excludeIds }).map(e => ({
        ...e,
        instructorScore: Math.round(Math.max(0, Math.min(targetMax, (Number(e.normalizedScore) || 0) * targetMax)) * 1000) / 1000,
        maxPoints: targetMax,
        crossQuestionPrompt: e._promptLabel,
      }))
      : []
    return {
      mode: globalProfile ? 'nested-global+question' : 'question-matched',
      bucketTitle: best.title,
      similarity: Math.round(bestSim * 1000) / 1000,
      poolSize: best.examples.length,
      pool: rescale(best.examples),
      globalProfile,
      globalStyleExamples: pickedGlobal,
      examples: rescale(pickedQ),
    }
  }

  // Brand-new question fallback: Tier 1 global profile + cross-exam style anchors.
  const pickedStyle = selectStratifiedExemplars(stylePool, { count: Math.min(count, 4), excludeIds })
  return {
    mode: pickedStyle.length ? 'course-style-fallback' : 'none',
    bucketTitle: null,
    similarity: 0,
    poolSize: stylePool.length,
    globalProfile,
    globalStyleExamples: [],
    examples: pickedStyle.map(e => ({
      ...e,
      instructorScore: Math.round(Math.max(0, Math.min(targetMax, (Number(e.normalizedScore) || 0) * targetMax)) * 1000) / 1000,
      maxPoints: targetMax,
      crossQuestionPrompt: e._promptLabel,
    })),
  }
}

// Builds a strictly de-identified calibration bank from 1+ historical graded Canvas CSVs.
// Student names, Canvas IDs, SIS IDs, sections, and timestamps are stripped immediately.
function extractCalibrationBank(historicalQuizzes, rubricDoc) {
  const byRubricId = {}
  for (const rq of rubricDoc.questions || []) {
    byRubricId[rq.id] = { rubricId: rq.id, rubricTitle: rq.title, totalMaxPoints: rq.totalMaxPoints, examples: [] }
  }
  const seenHashes = new Set()
  let skippedSuspiciousZeros = 0
  for (const quiz of historicalQuizzes || []) {
    const matches = matchQuizQuestionsToRubric(quiz.essayQuestions, rubricDoc.questions)
    const matchMap = new Map(matches.filter(m => m.matched).map(m => [m.quizKey, m]))
    // Detect students whose entire FRQ set was zeroed out despite writing substantial prose
    // (e.g. academic misconduct 0 or ungraded Classic Quiz rows), so they never poison calibration.
    const studentStats = new Map()
    for (const qq of quiz.essayQuestions || []) {
      if (!matchMap.has(qq.key)) continue
      for (const resp of qq.responses || []) {
        if (resp.isBlank || !resp.isGraded) continue
        const st = studentStats.get(resp.rowIndex) || { longCount: 0, zeroCount: 0, posCount: 0 }
        if (resp.text.length >= 120) st.longCount++
        if (resp.earnedPoints === 0) st.zeroCount++
        else if (resp.earnedPoints > 0) st.posCount++
        studentStats.set(resp.rowIndex, st)
      }
    }
    const zeroedStudents = new Set()
    for (const [ri, st] of studentStats.entries()) {
      if (st.posCount === 0 && st.zeroCount >= 2 && st.longCount >= 2) zeroedStudents.add(ri)
    }

    for (const qq of quiz.essayQuestions || []) {
      const m = matchMap.get(qq.key)
      if (!m) continue
      const bucket = byRubricId[m.rubricId]
      if (!bucket) continue
      for (const resp of qq.responses || []) {
        if (resp.isBlank || !resp.isGraded || !resp.text || resp.text.length < 15) continue
        if (resp.earnedPoints === null || !Number.isFinite(resp.earnedPoints)) continue
        if (zeroedStudents.has(resp.rowIndex) && resp.earnedPoints === 0) { skippedSuspiciousZeros++; continue }
        const normHash = crypto.createHash('sha256').update(`${m.rubricId}|${resp.text.trim().toLowerCase()}`).digest('hex').slice(0, 16)
        if (seenHashes.has(normHash)) continue
        seenHashes.add(normHash)
        const maxPts = qq.maxPoints > 0 ? qq.maxPoints : bucket.totalMaxPoints
        const scaledScore = Math.round(Math.max(0, Math.min(bucket.totalMaxPoints, (resp.earnedPoints / maxPts) * bucket.totalMaxPoints)) * 1000) / 1000
        bucket.examples.push({
          exampleId: normHash,
          responseText: resp.text,
          instructorScore: scaledScore,
          maxPoints: bucket.totalMaxPoints,
          normalizedScore: bucket.totalMaxPoints > 0 ? Math.round((scaledScore / bucket.totalMaxPoints) * 1000) / 1000 : 0,
          sourceLabel: quiz.fileName || 'historical',
        })
      }
    }
  }
  const totalExamples = Object.values(byRubricId).reduce((s, b) => s + b.examples.length, 0)
  return {
    rubricTitle: rubricDoc.title,
    createdAt: new Date().toISOString(),
    deidentified: true,
    totalExamples,
    skippedSuspiciousZeros,
    byRubricId,
  }
}

function sourceRecencyRank(example) {
  const s = String(example?.sourceLabel || '')
  const yearM = s.match(/(20\d{2})/)
  const year = yearM ? Number(yearM[1]) : 2000
  let term = 0
  if (/fall/i.test(s)) term = 4
  else if (/summer[_ -]?2/i.test(s)) term = 3
  else if (/summer/i.test(s)) term = 2
  else if (/spring/i.test(s)) term = 1
  const fmtBonus = example?.sourceFormat === 'new-quizzes' ? 10 : 0
  return year * 100 + term * 10 + fmtBonus
}

function selectStratifiedExemplars(examples, { count = 6, excludeIds = null } = {}) {
  const excluded = excludeIds instanceof Set ? excludeIds : new Set(excludeIds || [])
  const pool = (examples || []).filter(e => e && !excluded.has(e.exampleId) && e.responseText)
  if (!pool.length || count <= 0) return []

  // Prefer recent New Quizzes semesters first, and within those prefer clear, moderately sized responses (180-950 chars).
  const rankQuality = e => {
    const len = e.responseText.length
    const idealDist = len < 180 ? (180 - len) * 2 : (len > 950 ? (len - 950) : 0)
    return idealDist
  }
  const cmpExamples = (a, b) => {
    const recDiff = sourceRecencyRank(b) - sourceRecencyRank(a)
    if (recDiff !== 0) return recDiff
    return rankQuality(a) - rankQuality(b)
  }

  const bands = [
    pool.filter(e => e.normalizedScore >= 0.9),
    pool.filter(e => e.normalizedScore >= 0.65 && e.normalizedScore < 0.9),
    pool.filter(e => e.normalizedScore >= 0.35 && e.normalizedScore < 0.65),
    pool.filter(e => e.normalizedScore > 0 && e.normalizedScore < 0.35),
    pool.filter(e => e.normalizedScore === 0),
  ].map(b => [...b].sort(cmpExamples))

  const picked = []
  const pickedIds = new Set()
  let round = 0
  while (picked.length < count) {
    let addedAny = false
    for (const band of bands) {
      if (picked.length >= count) break
      if (round < band.length && !pickedIds.has(band[round].exampleId)) {
        picked.push(band[round])
        pickedIds.add(band[round].exampleId)
        addedAny = true
      }
    }
    if (!addedAny) break
    round++
  }
  return picked.sort((a, b) => b.instructorScore - a.instructorScore)
}

module.exports = {
  discoverMatchingHistoricalCsvs,
  buildCourseCalibrationBankFromFolder,
  extractCourseCalibrationBank,
  computeGlobalInstructorProfile,
  resolveCalibrationExemplars,
  extractCalibrationBank,
  selectStratifiedExemplars,
}
