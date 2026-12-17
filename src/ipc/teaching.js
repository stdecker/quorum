// The teaching tools: syllabus, grading, exams and study guides.
const { dialog } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const B = require('../backends')
const Teaching = require('../teaching')

module.exports = (handle, host) => {
  const { models, autoRouterId, modelInfo, send, extractText, USER, getSettings, levelOf, libraryStore, run, findPdftotext } = host

  handle('teaching:scanSyllabus', ({ file }) => Teaching.scanSyllabusDocx(file))
  handle('teaching:applySyllabus', ({ file, replacements, structuralOperations }) => Teaching.applySyllabusRevisions(file, { replacements, structuralOperations }))
  handle('teaching:gradeFolder', async ({ folder, rubricText, assignmentName, modelId, canvasCsvFile = null }) => {
    await models()
    const chosenId = modelId || autoRouterId()
    const info = modelInfo(chosenId)
    Teaching.assertLocalGradingModel(info)
    const rubric = Teaching.parseRubric(rubricText)
    let submissions = Teaching.discoverSubmissions(folder)
    if (!submissions.length) throw new Error('No supported student submission files (.txt, .md, .docx, .pdf) were found in that folder')
    let canvasGradebook = null
    if (canvasCsvFile && fs.existsSync(canvasCsvFile)) {
      canvasGradebook = Teaching.parseCanvasGradebook(fs.readFileSync(canvasCsvFile, 'utf8'))
      submissions = Teaching.matchSubmissionsToCanvas(canvasGradebook, submissions)
    }
    const results = []
    for (let idx = 0; idx < submissions.length; idx++) {
      const sub = submissions[idx]
      send('teaching:progress', { current: idx + 1, total: submissions.length, studentId: sub.canvasStudent?.student || sub.studentId })
      const text = await extractText(sub.path)
      const prompt = Teaching.buildGradingPrompt({ assignmentName, rubric, submissionText: text, studentId: sub.studentId })
      const r = await B.runOllama({ model: info.model, turns: [{ role: 'user', content: prompt }], ctx: Math.max(info.ctx || 0, 16384), think: false, format: Teaching.GRADING_SCHEMA, onText: () => {} })
      let parsed = {}
      try { parsed = JSON.parse(String(r.text || '').trim().replace(/^```(?:json)?|```$/g, '')) } catch {}
      const rec = Teaching.validateGradingRecord(rubric, parsed, sub)
      results.push({ ...rec, filePath: sub.path, canvasStudent: sub.canvasStudent || null, matchedCanvas: !!sub.matched })
    }
    const packet = Teaching.exportGradingPacket(folder, { assignmentName, modelId: info.id, rubric, results })
    return { ...packet, results, rubric, canvasMatchedCount: results.filter(r => r.matchedCanvas).length }
  })
  handle('teaching:pickCanvasCsv', async () => {
    const r = await dialog.showOpenDialog(host.win, { properties: ['openFile'], filters: [{ name: 'Canvas Gradebook CSV', extensions: ['csv'] }] })
    if (r.canceled || !r.filePaths[0]) return null
    const file = r.filePaths[0]
    const parsed = Teaching.parseCanvasGradebook(fs.readFileSync(file, 'utf8'))
    return { file, headers: parsed.headers, assignmentColumns: parsed.assignmentColumns, studentCount: parsed.students.length }
  })
  let activeGradingAbort = null
  const calibrationDir = () => {
    const d = path.join(USER(), 'grading-calibrations')
    fs.mkdirSync(d, { recursive: true })
    return d
  }
  const loadOrBuildCalibration = ({ rubricDoc, historicalCsvFiles = [], calibrationBankFile = null }) => {
    if (calibrationBankFile && fs.existsSync(calibrationBankFile)) {
      return JSON.parse(fs.readFileSync(calibrationBankFile, 'utf8'))
    }
    const histFiles = (historicalCsvFiles || []).filter(f => f && fs.existsSync(f))
    if (!histFiles.length) return null
    const parsedQuizzes = histFiles.map(f => Teaching.parseCanvasQuizAnalysis(fs.readFileSync(f, 'utf8'), { fileName: path.basename(f), rubricQuestions: rubricDoc?.questions || null }))
    return Teaching.extractCourseCalibrationBank(parsedQuizzes, { bankName: rubricDoc?.title || 'Ad-hoc Calibration', rubricDocs: rubricDoc ? [rubricDoc] : [] })
  }
  const resolveRubricFiles = (rubricFiles, rubricFile) => {
    const raw = Array.isArray(rubricFiles) && rubricFiles.length ? rubricFiles : (rubricFile ? [rubricFile] : [])
    const seen = new Set()
    const out = []
    for (const f of raw) {
      if (!f || !fs.existsSync(f)) continue
      const k = f.toLowerCase()
      if (!seen.has(k)) { seen.add(k); out.push(f) }
    }
    return out
  }
  const loadCombinedRubric = (rubricFiles, rubricFile) => {
    const files = resolveRubricFiles(rubricFiles, rubricFile)
    return files.length ? Teaching.parseRubricDocxFiles(files) : null
  }
  handle('teaching:pickRubricDocx', async ({ calibrationBankFile = null, existingFiles = [], files = null } = {}) => {
    let allFiles
    if (Array.isArray(files)) {
      allFiles = resolveRubricFiles(files, null)
    } else {
      const r = await dialog.showOpenDialog(host.win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Word Rubric (.docx)', extensions: ['docx'] }] })
      if (r.canceled || !r.filePaths?.length) return null
      allFiles = resolveRubricFiles([...(existingFiles || []), ...r.filePaths], null)
    }
    if (!allFiles.length) return { file: null, files: [], rubric: null, coverage: null }
    const rubric = Teaching.parseRubricDocxFiles(allFiles)
    let coverage = null
    if (calibrationBankFile && fs.existsSync(calibrationBankFile)) {
      try {
        const bank = JSON.parse(fs.readFileSync(calibrationBankFile, 'utf8'))
        coverage = rubric.questions.map(q => {
          const res = Teaching.resolveCalibrationExemplars(bank, q, { count: 4 })
          return { rubricId: q.id, mode: res.mode, poolSize: res.poolSize, similarity: res.similarity }
        })
      } catch {}
    }
    return { file: allFiles[0], files: allFiles, rubric, coverage }
  })
  handle('teaching:previewBankCoverage', ({ rubricFile = null, rubricFiles = [], calibrationBankFile }) => {
    const rubric = loadCombinedRubric(rubricFiles, rubricFile)
    if (!rubric || !calibrationBankFile || !fs.existsSync(calibrationBankFile)) return null
    const bank = JSON.parse(fs.readFileSync(calibrationBankFile, 'utf8'))
    return rubric.questions.map(q => {
      const res = Teaching.resolveCalibrationExemplars(bank, q, { count: 4 })
      return { rubricId: q.id, mode: res.mode, poolSize: res.poolSize, similarity: res.similarity }
    })
  })
  handle('teaching:pickQuizCsv', async ({ rubricFile = null, rubricFiles = [], file = null } = {}) => {
    let target = file
    if (!target || !fs.existsSync(target)) {
      const r = await dialog.showOpenDialog(host.win, { properties: ['openFile'], filters: [{ name: 'Canvas Quiz Student Analysis CSV', extensions: ['csv'] }] })
      if (r.canceled || !r.filePaths[0]) return null
      target = r.filePaths[0]
    }
    const rubric = loadCombinedRubric(rubricFiles, rubricFile)
    const quiz = Teaching.parseCanvasQuizAnalysis(fs.readFileSync(target, 'utf8'), { fileName: path.basename(target), rubricQuestions: rubric?.questions || null })
    const matches = rubric ? Teaching.matchQuizQuestionsToRubric(quiz.essayQuestions, rubric.questions) : quiz.essayQuestions.map(q => ({
      quizKey: q.key, itemId: q.itemId, quizPrompt: q.prompt, assignedCount: q.assignedCount, gradedCount: q.gradedCount, ungradedCount: q.ungradedCount, blankCount: q.blankCount, rubricId: null, rubricTitle: null, similarity: 0, matched: false,
    }))
    return {
      file: target,
      format: quiz.format,
      studentCount: quiz.studentCount,
      totalAssignedResponses: quiz.totalAssignedResponses,
      gradedResponseCount: quiz.gradedResponseCount,
      ungradedResponseCount: quiz.ungradedResponseCount,
      fillBlankCount: (quiz.fillBlankQuestions || []).length,
      fillBlankMissedCount: (quiz.fillBlankQuestions || []).reduce((s, q) => s + q.missedCount, 0),
      orderedSequenceCount: (quiz.fillBlankQuestions || []).filter(q => q.isOrderedSequence).length,
      objectiveCount: (quiz.objectiveQuestions || []).length,
      matches,
    }
  })
  handle('teaching:pickHistoricalQuizCsvs', async () => {
    const r = await dialog.showOpenDialog(host.win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Historical Graded Canvas Quiz CSVs', extensions: ['csv'] }] })
    if (r.canceled || !r.filePaths?.length) return []
    return r.filePaths
  })
  handle('teaching:scanHistoricalFolder', async ({ rubricFile = null, rubricFiles = [], excludeFile = null } = {}) => {
    const r = await dialog.showOpenDialog(host.win, { properties: ['openDirectory'] })
    if (r.canceled || !r.filePaths?.[0]) return null
    const folder = r.filePaths[0]
    const rubricDoc = loadCombinedRubric(rubricFiles, rubricFile)
    const matches = Teaching.discoverMatchingHistoricalCsvs(folder, rubricDoc, { excludeFile })
    return { folder, matches }
  })
  handle('teaching:listCalibrationBanks', () => {
    const dir = calibrationDir()
    return fs.readdirSync(dir).filter(n => n.endsWith('.json')).sort().reverse().map(name => {
      const file = path.join(dir, name)
      try {
        const d = JSON.parse(fs.readFileSync(file, 'utf8'))
        const qCount = Array.isArray(d.buckets) ? d.buckets.length : Object.keys(d.byRubricId || {}).length
        return {
          file,
          name,
          kind: d.kind || (Array.isArray(d.buckets) ? 'course-wide' : 'exam'),
          rubricTitle: d.bankName || d.rubricTitle || name,
          totalExamples: d.totalExamples || 0,
          sourceFileCount: d.sourceFileCount || null,
          createdAt: d.createdAt || null,
          questionCount: qCount,
        }
      } catch { return null }
    }).filter(Boolean)
  })
  handle('teaching:buildCourseBank', async ({ bankName = 'BIOL 2420 Master Bank', rubricFile = null, rubricFiles = [], excludeFile = null } = {}) => {
    const r = await dialog.showOpenDialog(host.win, { properties: ['openDirectory'], title: 'Select parent Grading folder containing all semester subfolders' })
    if (r.canceled || !r.filePaths?.[0]) return null
    const folder = r.filePaths[0]
    const rFiles = resolveRubricFiles(rubricFiles, rubricFile)
    const rubricDocs = rFiles.map(f => Teaching.parseRubricDocx(f))
    const cleanName = String(bankName || '').trim() || `${path.basename(folder)} Course Bank`
    const bank = Teaching.buildCourseCalibrationBankFromFolder(folder, { bankName: cleanName, rubricDocs, excludeFiles: excludeFile ? [excludeFile] : [] })
    const safeName = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'course-bank'
    const outFile = path.join(calibrationDir(), `${safeName}-${new Date().toISOString().slice(0, 10)}.json`)
    fs.writeFileSync(outFile, JSON.stringify(bank, null, 2), 'utf8')
    return {
      file: outFile,
      bankName: bank.bankName,
      sourceFileCount: bank.sourceFileCount,
      questionCount: bank.questionCount,
      totalExamples: bank.totalExamples,
      skippedSuspiciousZeros: bank.skippedSuspiciousZeros,
      skippedAnomalousQuestions: bank.skippedAnomalousQuestions || [],
      instructorProfile: bank.instructorProfile || null,
      deidentified: true,
      topBuckets: bank.buckets.slice(0, 25).map(b => ({ title: b.title, exampleCount: b.examples.length })),
    }
  })
  handle('teaching:buildCalibrationBank', ({ rubricFile = null, rubricFiles = [], historicalCsvFiles = [], bankName = '' }) => {
    const rubricDoc = loadCombinedRubric(rubricFiles, rubricFile)
    if (!rubricDoc) throw new Error('Choose at least one Word rubric (.docx) first')
    const histFiles = (historicalCsvFiles || []).filter(f => f && fs.existsSync(f))
    if (!histFiles.length) throw new Error('Choose at least one historical graded Canvas Quiz CSV')
    const parsedQuizzes = histFiles.map(f => Teaching.parseCanvasQuizAnalysis(fs.readFileSync(f, 'utf8'), { fileName: path.basename(f), rubricQuestions: rubricDoc.questions }))
    const bank = Teaching.extractCalibrationBank(parsedQuizzes, rubricDoc)
    const safeName = (bankName || rubricDoc.title || 'exam-calibration').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'calibration'
    const outFile = path.join(calibrationDir(), `${safeName}-${new Date().toISOString().slice(0, 10)}.json`)
    fs.writeFileSync(outFile, JSON.stringify(bank, null, 2), 'utf8')
    const perQuestion = Object.values(bank.byRubricId).map(b => ({ rubricId: b.rubricId, rubricTitle: b.rubricTitle, exampleCount: b.examples.length }))
    return { file: outFile, rubricTitle: bank.rubricTitle, totalExamples: bank.totalExamples, deidentified: true, perQuestion }
  })
  handle('teaching:cancelGrading', () => {
    if (!activeGradingAbort) return false
    activeGradingAbort.abort()
    return true
  })
  handle('teaching:testCalibration', async ({ rubricFile = null, rubricFiles = [], historicalCsvFiles = [], calibrationBankFile = null, modelId, escalationModelId = null, questionIds = null, holdoutPerQuestion = 8, exemplarsPerQuestion = 4, halfCreditOnly = null, effortFloor = 0.2, examAdjustmentNotes = '' }) => {
    if (activeGradingAbort) throw new Error('A grading or calibration run is already in progress. Cancel it first.')
    await models()
    const chosenId = modelId || autoRouterId()
    const info = modelInfo(chosenId)
    Teaching.assertLocalGradingModel(info)
    const escInfo = escalationModelId && escalationModelId !== info.id ? modelInfo(escalationModelId) : null
    if (escInfo) Teaching.assertLocalGradingModel(escInfo)
    const rubricDoc = loadCombinedRubric(rubricFiles, rubricFile)
    if (!rubricDoc) throw new Error('Choose at least one Word rubric (.docx) first')
    const bank = loadOrBuildCalibration({ rubricDoc, historicalCsvFiles, calibrationBankFile })
    if (!bank || !bank.totalExamples) throw new Error('No historical graded examples matched this rubric. Select prior graded Canvas Quiz CSVs first.')

    const useHalfSteps = halfCreditOnly === null ? rubricDoc.halfCreditOnly : !!halfCreditOnly
    const floorVal = Math.max(0, Number(effortFloor) || 0)
    const adjNotes = String(examAdjustmentNotes || '').trim()
    const selectedSet = Array.isArray(questionIds) && questionIds.length ? new Set(questionIds) : null
    const getResolvedForQuestion = q => {
      if (bank.byRubricId && !Array.isArray(bank.buckets)) {
        const ex = bank.byRubricId[q.id]?.examples || []
        return { pool: ex, globalProfile: null, globalStyleExamples: [] }
      }
      const resolved = Teaching.resolveCalibrationExemplars(bank, q, { count: 1, globalStyleCount: 2 })
      return {
        pool: (resolved.mode === 'nested-global+question' || resolved.mode === 'question-matched') && Array.isArray(resolved.pool) ? resolved.pool : [],
        globalProfile: resolved.globalProfile || bank.instructorProfile || null,
        globalStyleExamples: resolved.globalStyleExamples || [],
      }
    }
    const targetQuestions = rubricDoc.questions
      .map(q => ({ question: q, resolved: getResolvedForQuestion(q) }))
      .filter(x => (!selectedSet || selectedSet.has(x.question.id)) && x.resolved.pool.length >= 2)
    if (!targetQuestions.length) throw new Error('No selected rubric questions have at least 2 historical graded examples in this bank to run a holdout test.')

    const plan = targetQuestions.map(({ question: q, resolved }) => {
      const allEx = resolved.pool
      const holdoutCount = Math.min(Math.max(1, Number(holdoutPerQuestion) || 8), Math.max(1, Math.floor(allEx.length / 2)))
      const holdout = Teaching.selectStratifiedExemplars(allEx, { count: holdoutCount })
      const holdoutIds = new Set(holdout.map(e => e.exampleId))
      const anchors = Teaching.selectStratifiedExemplars(allEx, { count: Math.max(0, Number(exemplarsPerQuestion) || 4), excludeIds: holdoutIds })
      return { question: q, holdout, anchors, globalProfile: resolved.globalProfile, globalStyleExamples: resolved.globalStyleExamples }
    })
    const totalCalls = plan.reduce((s, p) => s + p.holdout.length, 0)

    const ac = new AbortController()
    activeGradingAbort = ac
    const entries = []
    let done = 0
    let escalatedCount = 0
    try {
      // Pass 1 across all questions (single model residency in VRAM; 0-shot + global profile when 2-pass escalation is active).
      for (const p of plan) {
        for (let i = 0; i < p.holdout.length; i++) {
          if (ac.signal.aborted) break
          const ex = p.holdout[i]
          done++
          send('teaching:progress', { phase: 'calibration', current: done, total: totalCalls, studentId: `Pass 1 · Q${p.question.number} holdout ${i + 1}/${p.holdout.length} (${p.question.title})` })
          const prompt = Teaching.buildExamGradingPrompt({
            examName: `${rubricDoc.title} (Calibration)`,
            question: p.question,
            globalInstructions: rubricDoc.globalInstructions,
            examAdjustmentNotes: adjNotes,
            globalProfile: p.globalProfile,
            globalStyleExamples: escInfo ? [] : p.globalStyleExamples,
            exemplars: escInfo ? [] : p.anchors,
            submissionText: ex.responseText,
            anonymizedLabel: `Historical Sample #${i + 1}`,
            halfCreditOnly: useHalfSteps,
            effortFloor: floorVal,
          })
          const r = await B.runOllama({ model: info.model, turns: [{ role: 'user', content: prompt }], ctx: 8192, think: false, format: Teaching.GRADING_SCHEMA, signal: ac.signal, onText: () => {} })
          if (r.aborted) break
          let parsed = {}
          try { parsed = JSON.parse(String(r.text || '').trim().replace(/^```(?:json)?|```$/g, '')) } catch {}
          const rec = Teaching.validateExamGradingRecord(p.question, parsed, { rowIndex: i, text: ex.responseText }, { halfCreditOnly: useHalfSteps, effortFloor: floorVal })
          entries.push({ p, i, ex, rec })
        }
        if (ac.signal.aborted) break
      }

      // Pass 2 (optional): load stronger local model ONCE and re-grade only escalated borderline/flagged items with nested Global + Question calibration.
      if (escInfo && !ac.signal.aborted) {
        const toEscalate = entries.filter(e => Teaching.shouldEscalateGradingRecord(e.rec).escalate)
        for (let ei = 0; ei < toEscalate.length; ei++) {
          if (ac.signal.aborted) break
          const e = toEscalate[ei]
          send('teaching:progress', { phase: 'calibration', current: ei + 1, total: toEscalate.length, studentId: `Pass 2 (${escInfo.label}) · Q${e.p.question.number} (${ei + 1}/${toEscalate.length})` })
          const prompt = Teaching.buildExamGradingPrompt({
            examName: `${rubricDoc.title} (Calibration Pass 2)`,
            question: e.p.question,
            globalInstructions: rubricDoc.globalInstructions,
            examAdjustmentNotes: adjNotes,
            globalProfile: e.p.globalProfile,
            globalStyleExamples: e.p.globalStyleExamples,
            exemplars: e.p.anchors,
            submissionText: e.ex.responseText,
            anonymizedLabel: `Historical Sample #${e.i + 1}`,
            halfCreditOnly: useHalfSteps,
            effortFloor: floorVal,
          })
          const r = await B.runOllama({ model: escInfo.model, turns: [{ role: 'user', content: prompt }], ctx: 8192, think: false, format: Teaching.GRADING_SCHEMA, signal: ac.signal, onText: () => {} })
          if (r.aborted) break
          let parsed = {}
          try { parsed = JSON.parse(String(r.text || '').trim().replace(/^```(?:json)?|```$/g, '')) } catch {}
          escalatedCount++
          e.rec = Teaching.validateExamGradingRecord(e.p.question, parsed, { rowIndex: e.i, text: e.ex.responseText }, { halfCreditOnly: useHalfSteps, effortFloor: floorVal })
        }
      }

      const byQ = new Map()
      const allPairs = []
      for (const e of entries) {
        const pair = {
          questionId: e.p.question.id,
          questionTitle: `Q${e.p.question.number}: ${e.p.question.title}`,
          actual: e.ex.instructorScore,
          predicted: e.rec.suggestedTotal,
          maxPoints: e.p.question.totalMaxPoints,
          responsePreview: e.ex.responseText.slice(0, 220),
          rationale: e.rec.overallFeedback || e.rec.scores.map(s => `${s.criterionName}: ${s.suggestedPoints}/${s.maxPoints}`).join('; '),
          flags: e.rec.flagsForInstructor,
        }
        allPairs.push(pair)
        if (!byQ.has(e.p.question.id)) byQ.set(e.p.question.id, { p: e.p, pairs: [] })
        byQ.get(e.p.question.id).pairs.push(pair)
      }
      const perQuestionMetrics = [...byQ.values()].map(({ p, pairs }) => ({
        questionId: p.question.id, questionNumber: p.question.number, questionTitle: p.question.title, anchorCount: p.anchors.length, ...Teaching.computeCalibrationMetrics(pairs),
      }))
      return {
        modelId: escInfo ? `${info.id} → ${escInfo.id}` : info.id,
        halfCreditOnly: useHalfSteps,
        effortFloor: floorVal,
        escalatedCount,
        cancelled: ac.signal.aborted,
        overall: Teaching.computeCalibrationMetrics(allPairs),
        perQuestion: perQuestionMetrics,
      }
    } finally {
      activeGradingAbort = null
    }
  })
  handle('teaching:gradeCanvasExam', async ({ rubricFile = null, rubricFiles = [], targetCsvFile, questionMapping = null, historicalCsvFiles = [], calibrationBankFile = null, modelId, escalationModelId = null, outputDir = null, examName = '', selectedQuizKeys = null, exemplarsPerQuestion = 4, halfCreditOnly = null, effortFloor = 0.2, examAdjustmentNotes = '', onlyUngraded = true, resume = true }) => {
    if (activeGradingAbort) throw new Error('A grading or calibration run is already in progress. Cancel it first.')
    await models()
    const chosenId = modelId || autoRouterId()
    const info = modelInfo(chosenId)
    Teaching.assertLocalGradingModel(info)
    const escInfo = escalationModelId && escalationModelId !== info.id ? modelInfo(escalationModelId) : null
    if (escInfo) Teaching.assertLocalGradingModel(escInfo)
    const rubricDoc = loadCombinedRubric(rubricFiles, rubricFile)
    if (!rubricDoc) throw new Error('Choose at least one Word rubric (.docx) first')
    if (!targetCsvFile || !fs.existsSync(targetCsvFile)) throw new Error('Choose the target Canvas Quiz Student Analysis CSV first')

    const quiz = Teaching.parseCanvasQuizAnalysis(fs.readFileSync(targetCsvFile, 'utf8'), { fileName: path.basename(targetCsvFile), rubricQuestions: rubricDoc.questions })
    const bank = loadOrBuildCalibration({ rubricDoc, historicalCsvFiles, calibrationBankFile })
    const useHalfSteps = halfCreditOnly === null ? rubricDoc.halfCreditOnly : !!halfCreditOnly
    const floorVal = Math.max(0, Number(effortFloor) || 0)
    const adjNotes = String(examAdjustmentNotes || '').trim()
    const outDir = outputDir && fs.existsSync(outputDir) ? outputDir : path.dirname(targetCsvFile)
    const label = examName.trim() || path.basename(targetCsvFile, '.csv')

    const autoMatches = Teaching.matchQuizQuestionsToRubric(quiz.essayQuestions, rubricDoc.questions)
    const rubricById = new Map(rubricDoc.questions.map(q => [q.id, q]))
    const mapping = questionMapping && typeof questionMapping === 'object'
      ? questionMapping
      : Object.fromEntries(autoMatches.filter(m => m.matched).map(m => [m.quizKey, m.rubricId]))

    const selectedKeySet = Array.isArray(selectedQuizKeys) && selectedQuizKeys.length ? new Set(selectedQuizKeys) : null
    const workQuestions = quiz.essayQuestions
      .filter(qq => (!selectedKeySet || selectedKeySet.has(qq.key)) && mapping[qq.key] && rubricById.has(mapping[qq.key]))
      .map(qq => {
        const rq = rubricById.get(mapping[qq.key])
        const cal = Teaching.resolveCalibrationExemplars(bank, rq, { count: Math.max(0, Number(exemplarsPerQuestion) || 4), globalStyleCount: 2 })
        const exemplars = cal.examples || []
        const items = (qq.responses || []).filter(r => (!onlyUngraded || !r.isGraded || r.isBlank))
        return { quizQuestion: qq, rubricQuestion: rq, exemplars, globalProfile: cal.globalProfile || null, globalStyleExamples: cal.globalStyleExamples || [], calibrationMode: cal.mode, items }
      })
      .sort((a, b) => (a.rubricQuestion.number || 0) - (b.rubricQuestion.number || 0))

    if (!workQuestions.length) throw new Error('No matched essay questions selected for grading.')

    const modelSig = escInfo ? `${info.id}=>${escInfo.id}` : info.id
    const ckSlug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'exam'
    const checkpointPath = path.join(outDir, `.quorum-grading-checkpoint-${ckSlug}.json`)
    // Drafts made under other settings must not be reused. Checkpoints saved before this was recorded are still accepted.
    const settingsSig = Teaching.gradingSettingsSignature({ halfCreditOnly: useHalfSteps, effortFloor: floorVal, examAdjustmentNotes: adjNotes, exemplarsPerQuestion: Math.max(0, Number(exemplarsPerQuestion) || 4), bank })
    const existingCk = resume ? Teaching.loadGradingCheckpoint(checkpointPath) : null
    const ckValid = existingCk && existingCk.modelId === modelSig && existingCk.rubricSha256 === rubricDoc.sha256 && existingCk.targetCsv === path.basename(targetCsvFile) && (!existingCk.settingsSig || existingCk.settingsSig === settingsSig)
    const completed = ckValid ? { ...existingCk.completed } : {}
    let resumedCount = 0
    let escalatedCount = 0

    const saveCk = () => Teaching.saveGradingCheckpoint(checkpointPath, {
      examName: label,
      targetCsv: path.basename(targetCsvFile),
      modelId: modelSig,
      rubricSha256: rubricDoc.sha256,
      settingsSig,
      updatedAt: new Date().toISOString(),
      completed,
    })

    const totalItems = workQuestions.reduce((s, w) => s + w.items.length, 0)
    const ac = new AbortController()
    activeGradingAbort = ac
    const recordMap = new Map()
    const escalationQueue = []
    const seenKeys = new Set()
    let processed = 0
    try {
      // Pass 1: grade horizontally across all questions using primary local model (single VRAM load).
      for (const w of workQuestions) {
        const { quizQuestion, rubricQuestion, exemplars, items } = w
        for (let idx = 0; idx < items.length; idx++) {
          if (ac.signal.aborted) break
          const item = items[idx]
          let itemKey = `${quizQuestion.key}::${item.canvasId || item.rowIndex}`
          if (seenKeys.has(itemKey)) itemKey += `#${item.rowIndex}` // a second attempt by the same student
          seenKeys.add(itemKey)
          processed++
          if (completed[itemKey] && completed[itemKey].questionId !== rubricQuestion.id) delete completed[itemKey] // now mapped to another rubric question
          if (completed[itemKey] && (!escInfo || completed[itemKey].pass2Checked)) {
            resumedCount++
            completed[itemKey].quizKey = quizQuestion.key
            recordMap.set(itemKey, completed[itemKey])
            send('teaching:progress', { phase: 'exam', current: processed, total: totalItems, studentId: `Q${rubricQuestion.number} (${idx + 1}/${items.length}) · resumed` })
            continue
          }
          if (item.isBlank) {
            const blankRec = {
              quizKey: quizQuestion.key,
              questionId: rubricQuestion.id,
              questionNumber: rubricQuestion.number,
              questionTitle: rubricQuestion.title,
              rowIndex: item.rowIndex,
              studentName: item.studentName,
              canvasId: item.canvasId,
              sisId: item.sisId,
              section: item.section,
              responseText: '',
              isBlank: true,
              pass2Checked: true,
              scores: rubricQuestion.criteria.map(c => ({ criterionId: c.id, criterionName: c.name, maxPoints: c.maxPoints, suggestedPoints: 0, rationale: 'No Answer', evidenceQuote: '' })),
              suggestedTotal: 0,
              totalMaxPoints: rubricQuestion.totalMaxPoints,
              suggestedPercent: 0,
              overallFeedback: 'Blank / No Answer (auto-scored 0).',
              flagsForInstructor: [],
              instructorApprovalRequired: true,
            }
            completed[itemKey] = blankRec
            recordMap.set(itemKey, blankRec)
            continue
          }
          let rec = completed[itemKey]
          if (!rec) {
            send('teaching:progress', { phase: 'exam', current: processed, total: totalItems, studentId: `${escInfo ? 'Pass 1 · ' : ''}Q${rubricQuestion.number} ${rubricQuestion.title} (${idx + 1}/${items.length})` })
            const prompt = Teaching.buildExamGradingPrompt({
              examName: label,
              question: rubricQuestion,
              globalInstructions: rubricDoc.globalInstructions,
              examAdjustmentNotes: adjNotes,
              globalProfile: w.globalProfile,
              globalStyleExamples: escInfo ? [] : w.globalStyleExamples,
              exemplars: escInfo ? [] : exemplars,
              submissionText: item.text,
              anonymizedLabel: `Student #${idx + 1}`,
              halfCreditOnly: useHalfSteps,
              effortFloor: floorVal,
            })
            const r = await B.runOllama({ model: info.model, turns: [{ role: 'user', content: prompt }], ctx: 8192, think: false, format: Teaching.GRADING_SCHEMA, signal: ac.signal, onText: () => {} })
            if (r.aborted) break // cancelled mid-answer: leave this student for Resume
            let parsed = {}
            try { parsed = JSON.parse(String(r.text || '').trim().replace(/^```(?:json)?|```$/g, '')) } catch {}
            rec = Teaching.validateExamGradingRecord(rubricQuestion, parsed, item, { halfCreditOnly: useHalfSteps, effortFloor: floorVal })
          }
          if (escInfo) {
            const check = Teaching.shouldEscalateGradingRecord(rec)
            if (check.escalate) {
              escalationQueue.push({ itemKey, w, idx, item, pass1Rec: rec, reasons: check.reasons })
            } else {
              rec.pass2Checked = true
            }
          } else {
            rec.pass2Checked = true
          }
          rec.quizKey = quizQuestion.key
          completed[itemKey] = rec
          recordMap.set(itemKey, rec)
          saveCk()
        }
        if (ac.signal.aborted) break
      }

      // Pass 2: load stronger local model ONCE for only the escalated borderline/flagged responses.
      if (escInfo && escalationQueue.length && !ac.signal.aborted) {
        for (let ei = 0; ei < escalationQueue.length; ei++) {
          if (ac.signal.aborted) break
          const job = escalationQueue[ei]
          const { itemKey, w, idx, item, pass1Rec, reasons } = job
          const { rubricQuestion, exemplars } = w
          send('teaching:progress', { phase: 'exam', current: ei + 1, total: escalationQueue.length, studentId: `Pass 2 (${escInfo.label}) · Q${rubricQuestion.number} (${ei + 1}/${escalationQueue.length})` })
          const prompt = Teaching.buildExamGradingPrompt({
            examName: label,
            question: rubricQuestion,
            globalInstructions: rubricDoc.globalInstructions,
            examAdjustmentNotes: adjNotes,
            globalProfile: w.globalProfile,
            globalStyleExamples: w.globalStyleExamples,
            exemplars,
            submissionText: item.text,
            anonymizedLabel: `Student #${idx + 1}`,
            halfCreditOnly: useHalfSteps,
            effortFloor: floorVal,
          })
          const r = await B.runOllama({ model: escInfo.model, turns: [{ role: 'user', content: prompt }], ctx: 8192, think: false, format: Teaching.GRADING_SCHEMA, signal: ac.signal, onText: () => {} })
          if (r.aborted) break
          let parsed = {}
          try { parsed = JSON.parse(String(r.text || '').trim().replace(/^```(?:json)?|```$/g, '')) } catch {}
          const rec2 = Teaching.validateExamGradingRecord(rubricQuestion, parsed, item, { halfCreditOnly: useHalfSteps, effortFloor: floorVal })
          escalatedCount++
          rec2.escalated = true
          rec2.pass1Total = pass1Rec.suggestedTotal
          rec2.escalationReasons = reasons
          rec2.pass2Checked = true
          if (Math.abs(rec2.suggestedTotal - pass1Rec.suggestedTotal) >= 0.25) {
            rec2.flagsForInstructor = [...new Set([...rec2.flagsForInstructor, `Fast vs Strong disagreement (Pass 1: ${pass1Rec.suggestedTotal} → Pass 2: ${rec2.suggestedTotal})`])]
          }
          rec2.quizKey = w.quizQuestion.key
          completed[itemKey] = rec2
          recordMap.set(itemKey, rec2)
          saveCk()
        }
      }

      const records = [...recordMap.values()]
      const packets = Teaching.exportExamGradingPackets(outDir, { examName: label, modelId: modelSig, rubric: rubricDoc, quiz, records })
      return {
        ...packets,
        cancelled: ac.signal.aborted,
        resumedCount,
        escalatedCount,
        totalPlanned: totalItems,
        checkpointPath,
        exemplarsUsed: Object.fromEntries(workQuestions.map(w => [w.rubricQuestion.title, w.exemplars.length])),
        records,
      }
    } finally {
      activeGradingAbort = null
    }
  })
  handle('teaching:auditCanvasObjective', async ({ targetCsvFile, modelId = null, outputDir = null, examName = '', useLlm = true, allowOrderPreservingLcs = true }) => {
    if (activeGradingAbort) throw new Error('A grading or audit run is already in progress. Cancel it first.')
    if (!targetCsvFile || !fs.existsSync(targetCsvFile)) throw new Error('Choose a target Canvas Quiz Student Analysis CSV first')
    let info = null
    if (useLlm) {
      await models()
      const chosenId = modelId || autoRouterId()
      info = modelInfo(chosenId)
      Teaching.assertLocalGradingModel(info)
    }
    const quiz = Teaching.parseCanvasQuizAnalysis(fs.readFileSync(targetCsvFile, 'utf8'), { fileName: path.basename(targetCsvFile) })
    const outDir = outputDir && fs.existsSync(outputDir) ? outputDir : path.dirname(targetCsvFile)
    const label = examName.trim() || path.basename(targetCsvFile, '.csv')

    const fibAudit = (quiz.fillBlankQuestions || []).map(q => Teaching.auditFillBlankQuestion(q, { allowOrderPreservingLcs }))
    const pendingQuestions = fibAudit.filter(a => a.pendingLlm.length > 0)
    const ac = new AbortController()
    activeGradingAbort = ac
    let llmQuestionsAudited = 0
    try {
      if (useLlm && info && pendingQuestions.length) {
        for (let i = 0; i < pendingQuestions.length; i++) {
          if (ac.signal.aborted) break
          const qa = pendingQuestions[i]
          send('teaching:progress', { phase: 'audit', current: i + 1, total: pendingQuestions.length, studentId: `Auditing Fill-in-Blank ${i + 1}/${pendingQuestions.length} (${qa.pendingLlm.length} unique miss(es))` })
          const prompt = Teaching.buildFillBlankAuditPrompt(qa)
          const r = await B.runOllama({ model: info.model, turns: [{ role: 'user', content: prompt }], ctx: 8192, think: false, format: Teaching.FIB_AUDIT_SCHEMA, signal: ac.signal, onText: () => {} })
          if (r.aborted) break
          let parsed = {}
          try { parsed = JSON.parse(String(r.text || '').trim().replace(/^```(?:json)?|```$/g, '')) } catch {}
          Teaching.applyFillBlankLlmJudgments(qa, parsed)
          llmQuestionsAudited++
        }
      }
      const itemAnomalies = Teaching.detectExamItemAnomalies(quiz.objectiveQuestions || [])
      const exported = Teaching.exportExamAuditReport(outDir, {
        examName: label,
        modelId: useLlm && info ? info.id : 'deterministic',
        fibAudit,
        itemAnomalies,
      })
      return {
        ...exported,
        cancelled: ac.signal.aborted,
        llmQuestionsAudited,
        fillBlankQuestionCount: fibAudit.length,
        objectiveQuestionCount: (quiz.objectiveQuestions || []).length,
        fibAudit,
        itemAnomalies,
      }
    } finally {
      activeGradingAbort = null
    }
  })
  handle('teaching:exportCanvasCsv', ({ canvasCsvFile, outputDir, assignmentColumn, approvedScores }) => {
    const gb = Teaching.parseCanvasGradebook(fs.readFileSync(canvasCsvFile, 'utf8'))
    return Teaching.exportCanvasGradebookCsv(outputDir || path.dirname(canvasCsvFile), { gradebook: gb, assignmentColumn, approvedScores })
  })
  handle('teaching:annotateDocx', ({ file, record }) => Teaching.annotateStudentDocxFeedback(file, record, { author: getSettings().displayName || 'Instructor' }))
  const runNonPiiTeachingModel = async (info, prompt, { format = null, cwd = null } = {}) => {
    if (!info || info.kind === 'missing') throw new Error('Select an available local or cloud model')
    if (info.kind === 'ollama') {
      return B.runOllama({ model: info.model, turns: [{ role: 'user', content: prompt }], ctx: Math.max(info.ctx || 0, 16384), think: false, ...(format ? { format } : {}), onText: () => {} })
    }
    if (info.kind === 'claude') {
      return B.runClaude({ model: info.model, prompt, cwd: cwd || getSettings().defaultCwd, level: levelOf('safe'), connectors: [], onText: () => {} })
    }
    if (['gemini', 'codex'].includes(info.kind)) {
      return B.runCli({ kind: info.kind, turns: [{ role: 'user', content: prompt }], onText: () => {}, userData: USER() })
    }
    throw new Error(`Unsupported model type "${info.kind}"`)
  }
  handle('teaching:generateExam', async ({ title, topic, objectives, mcqCount = 6, multiAnswerCount = 0, shortCount = 2, vignetteCount = 2, frqPickCount = 0, collectionIds = null, outputDir, modelId }) => {
    await models()
    const chosenId = modelId || autoRouterId()
    const info = modelInfo(chosenId)
    let sourceExcerpts = '', groundedChunks = 0
    if (topic) {
      const searchRes = await libraryStore().search(`${title || ''} ${topic} ${objectives || ''}`, { collectionIds, topK: 6 })
      groundedChunks = searchRes.results?.length || 0
      if (groundedChunks) sourceExcerpts = searchRes.results.map(r => `[${r.fileName} (${r.locator})]\n${r.text}`).join('\n\n')
    }
    const prompt = Teaching.buildExamPrompt({ title, topic, objectives, mcqCount, multiAnswerCount, shortCount, vignetteCount, sourceExcerpts })
    const r = await runNonPiiTeachingModel(info, prompt, { format: Teaching.EXAM_SCHEMA, cwd: outputDir || getSettings().defaultCwd })
    let parsed = {}
    try {
      const rawText = String(r.text || '').trim().replace(/^```(?:json)?|```$/gi, '').trim()
      const a = rawText.indexOf('{'), b = rawText.lastIndexOf('}')
      parsed = JSON.parse(a >= 0 && b > a ? rawText.slice(a, b + 1) : rawText)
    } catch {}
    // Optional: group generated short-answer FRQs into a randomized Canvas question group (pick frqPickCount of N).
    const pickN = Number(frqPickCount) || 0
    if (pickN > 0 && Array.isArray(parsed?.questions)) {
      const frqs = parsed.questions.filter(q => q?.type === 'short_answer')
      if (frqs.length > pickN) {
        parsed = {
          ...parsed,
          questions: parsed.questions.filter(q => q?.type !== 'short_answer'),
          questionGroups: [{
            title: `${title || topic || 'Exam'} — Randomized FRQ Pool`,
            pickCount: pickN,
            pointsPerItem: Number(frqs[0]?.points) > 0 ? Number(frqs[0].points) : 1,
            questions: frqs,
          }],
        }
      }
    }
    const bank = Teaching.validateQuestionBank(parsed, title || topic)
    if (!bank.questions.length && !bank.questionGroups.length) throw new Error('Model returned no valid exam questions; try refining the topic or objectives.')
    const dir = outputDir || getSettings().defaultCwd
    const qtiPath = path.join(dir, `${String(bank.title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'exam'}-canvas-qti-${Date.now()}.zip`)
    const qti = Teaching.exportQtiZip(qtiPath, bank)
    const docx = await Teaching.exportExamDocxPair(dir, bank)
    return { bank, qti, docx, groundedChunks, modelId: info.id }
  })
  handle('teaching:pickSlides', async () => {
    const r = await dialog.showOpenDialog(host.win, { properties: ['openFile'], filters: [{ name: 'Lecture Slides (PPTX or PDF)', extensions: ['pptx', 'pdf'] }] })
    return r.canceled ? null : r.filePaths[0]
  })
  handle('teaching:studyGuide', async ({ file, objectives = '', outputDir, modelId }) => {
    await models()
    const chosenId = modelId || autoRouterId()
    const info = modelInfo(chosenId)
    const mat = await Teaching.extractSlideMaterial(file, { extractPdf: f => run(findPdftotext(), ['-layout', f, '-']) })
    const prompt = Teaching.buildStudyGuidePrompt({ title: mat.title, slideText: mat.text, objectives })
    const r = await runNonPiiTeachingModel(info, prompt, { cwd: outputDir || path.dirname(file) })
    const exported = await Teaching.exportStudyGuideDocx(outputDir || path.dirname(file), { title: mat.title, markdown: r.text })
    return { ...exported, slideCount: mat.slideCount, title: mat.title, markdown: r.text, modelId: info.id }
  })
}
