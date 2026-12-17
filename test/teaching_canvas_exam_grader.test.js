const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Teaching = require('../src/teaching')
const { createWord } = require('../src/word')

test('parseRubricDocx extracts global rules, half-credit flag, and multi-question criterion tables', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-exam-rubric-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'Exam1Rubric.docx')
  await createWord(file, [
    '# Exam 1 Free Response Rubric',
    '',
    'Grade for content and understanding. Half credit for a criterion that is partly right; zero if missing or wrong.',
    'Terms that matter: dough rises; batter spreads.',
    '',
    '## 1. Bread Rising',
    '',
    'Prompt (Canvas): Explain how yeast, warmth, and salt change how quickly bread dough rises.',
    '',
    '| Criterion | Full credit | Points | Key terms |',
    '| --- | --- | --- | --- |',
    '| Yeast and warmth | Explains what each does | 0.20 | Gas bubbles, warm water |',
    '| Role of salt | Explains why salt slows rising | 0.40 | Slower yeast |',
    '| Clarity | Organized answer | 0.40 | Coherent |',
    '| Total | | 1.00 | |',
    '',
    '## 2. Compost Heap',
    '',
    'Prompt (Canvas): Explain how a compost heap shows the connection between kitchen scraps, air, and garden soil.',
    '',
    '| Criterion | Full credit | Points | Key terms |',
    '| --- | --- | --- | --- |',
    '| Role of air | Turning the heap | 0.50 | Oxygen, mixing |',
    '| Scraps to soil | Explains how scraps break down | 0.50 | Dark, crumbly soil |',
    '| Total | | 1.00 | |',
  ].join('\n'))

  const parsed = Teaching.parseRubricDocx(file)
  assert.equal(parsed.questions.length, 2)
  assert.equal(parsed.halfCreditOnly, true)
  assert.match(parsed.globalInstructions, /dough rises/)
  assert.equal(parsed.questions[0].number, 1)
  assert.equal(parsed.questions[0].title, 'Bread Rising')
  assert.equal(parsed.questions[0].criteria.length, 3)
  assert.equal(parsed.questions[0].totalMaxPoints, 1)
  assert.equal(parsed.questions[1].criteria.length, 2)
  assert.equal(parsed.questions[1].totalMaxPoints, 1)
})

test('parseCanvasQuizAnalysis parses New Quizzes & Classic Quizzes, strips HTML, ignores Not Attempted, and matches rubric', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-exam-csv-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const rubricFile = path.join(dir, 'Rubric.docx')
  await createWord(rubricFile, [
    '# Exam Rubric',
    '',
    'Half credit for partly right; zero for wrong.',
    '',
    '## 1. Compost Heap',
    '',
    'Prompt (Canvas): Explain how a compost heap shows the connection between kitchen scraps, air, and healthy garden soil.',
    '',
    '| Criterion | Full credit | Points | Key terms |',
    '| --- | --- | --- | --- |',
    '| Role of air | Explains turning the heap | 0.50 | oxygen, mixing |',
    '| Scraps to soil | Links scraps to garden soil | 0.50 | peelings, worms |',
    '| Total | | 1.00 | |',
    '',
    '## 2. Kettle and Teapot',
    '',
    'Prompt (Canvas): Explain how an A+ rated kettle and a well-insulated teapot keep water hot enough to brew tea.',
    '',
    '| Criterion | Full credit | Points | Key terms |',
    '| --- | --- | --- | --- |',
    '| Kettle | Heating element uses electricity | 0.50 | boils, switches off |',
    '| Teapot | Insulation slows cooling | 0.50 | lid, trapped heat |',
    '| Total | | 1.00 | |',
  ].join('\n'))
  const rubricDoc = Teaching.parseRubricDocx(rubricFile)

  // Synthetic New Quizzes CSV (5-col repeating blocks)
  const newQuizCsv = [
    'Name,ID,SISID,SectionIDs,SectionNames,SectionSISIDs,Submitted,ElapsedTime,Attempt,ItemID,ItemType,Which tea is green?,EarnedPoints,Status,ItemID,ItemType,"Explain how a compost heap shows the connection between kitchen scraps, air, and healthy garden soil.",EarnedPoints,Status,ItemID,ItemType,"Explain how an A⁺ rated kettle and a well‑insulated teapot keep water hot enough to brew tea.",EarnedPoints,Status,NumberOfCorrect,NumberOfIncorrect,NoResponse,PointsPossible,OverallScore',
    'Student One,1001,u0001,1,Sec-1,s1,2026-09-24,00:40:00,1,101,choice,Sencha,0.5,Graded,201,essay,"<p>Turning the heap lets air reach the scraps.&nbsp;Worms then break the peelings down into soil.</p>",0.9,Graded,202,essay,"","",Not Attempted,1,0,0,25,18.4',
    'Student Two,1002,u0002,1,Sec-1,s1,2026-09-24,00:45:00,1,101,choice,Assam,0.0,Graded,201,essay,"",0.0,No Answer,202,essay,"<p>The kettle uses electricity to boil the water, and the teapot traps the heat so the tea keeps brewing.</p>","",Ungraded,0,1,1,25,12.0',
  ].join('\r\n')

  const parsedNew = Teaching.parseCanvasQuizAnalysis(newQuizCsv, { fileName: 'Fall2026.csv', rubricQuestions: rubricDoc.questions })
  assert.equal(parsedNew.format, 'new-quizzes')
  assert.equal(parsedNew.studentCount, 2)
  assert.equal(parsedNew.essayQuestions.length, 2)
  assert.equal(parsedNew.students[0].autoGradedOtherPoints, 0.5)
  // Student One did NOT attempt Q202 (randomized out) -> Q202 should have only 1 assigned response
  assert.equal(parsedNew.essayQuestions[1].assignedCount, 1)
  assert.equal(parsedNew.essayQuestions[1].ungradedCount, 1)
  // Student Two had No Answer on Q201 -> blankCount = 1
  assert.equal(parsedNew.essayQuestions[0].blankCount, 1)
  assert.equal(parsedNew.essayQuestions[0].gradedCount, 1)
  assert.match(parsedNew.essayQuestions[0].responses[0].text, /Turning the heap lets air/)
  assert.doesNotMatch(parsedNew.essayQuestions[0].responses[0].text, /<p>|&nbsp;/)

  // Auto-match CSV essay prompts to DOCX rubric
  const matches = Teaching.matchQuizQuestionsToRubric(parsedNew.essayQuestions, rubricDoc.questions)
  assert.equal(matches.filter(m => m.matched).length, 2)
  assert.equal(matches[0].rubricTitle, 'Compost Heap')
  assert.equal(matches[1].rubricTitle, 'Kettle and Teapot')

  // Synthetic Classic Quizzes CSV (2-col repeating blocks)
  const classicCsv = [
    'name,id,sis_id,root_account,section,section_id,section_sis_id,submitted,attempt,"72851105: Explain how a compost heap shows the connection between kitchen scraps, air, and healthy garden soil.",1.0,"72851002: Which tea is green?",0.5,score',
    'Historic Student A,9001,u9001,utah,Sec-1,1,s1,2025-09-24,1,"<p>Air gets in when the heap is turned; worms and warmth break the peelings down until they become dark, crumbly soil.</p>",1.0,Sencha,0.5,20.0',
    'Historic Student B,9002,u9002,utah,Sec-1,1,s1,2025-09-24,1,"<p>It is a pile of old food that turns into something for plants.</p>",0.3,Sencha,0.5,14.0',
  ].join('\r\n')

  const parsedClassic = Teaching.parseCanvasQuizAnalysis(classicCsv, { fileName: 'Fall2025.csv', rubricQuestions: rubricDoc.questions })
  assert.equal(parsedClassic.format, 'classic-quizzes')
  assert.equal(parsedClassic.essayQuestions.length, 1)
  assert.equal(parsedClassic.essayQuestions[0].gradedCount, 2)

  // De-identified calibration bank strips all student names/IDs
  const bank = Teaching.extractCalibrationBank([parsedNew, parsedClassic], rubricDoc)
  assert.equal(bank.deidentified, true)
  const bankJson = JSON.stringify(bank)
  assert.doesNotMatch(bankJson, /Student One|Historic Student|u0001|u9001|1001|9001/)
  const liBucket = bank.byRubricId[rubricDoc.questions[0].id]
  assert.equal(liBucket.examples.length, 3)

  // Stratified exemplar selector respects exclusions (for leakage-free holdout tests)
  const holdout = Teaching.selectStratifiedExemplars(liBucket.examples, { count: 1 })
  const anchors = Teaching.selectStratifiedExemplars(liBucket.examples, { count: 2, excludeIds: holdout.map(e => e.exampleId) })
  assert.equal(anchors.length, 2)
  assert.ok(!anchors.some(a => a.exampleId === holdout[0].exampleId))

  // Prompt builder injects rules, criteria, and prior examples without PII
  const prompt = Teaching.buildExamGradingPrompt({
    examName: 'Exam 1',
    question: rubricDoc.questions[0],
    globalInstructions: rubricDoc.globalInstructions,
    exemplars: anchors,
    submissionText: 'Air helps the heap.',
    anonymizedLabel: 'Student #1',
    halfCreditOnly: true,
  })
  assert.match(prompt, /QUESTION-SPECIFIC CALIBRATION EXAMPLES/)
  assert.match(prompt, /allowed: 0, 0\.25, or 0\.5/)
  assert.doesNotMatch(prompt, /Student One|Historic Student/)
})

test('snapCriterionScore, validateExamGradingRecord, calibration metrics, checkpointing, and horizontal TA packet export work end-to-end', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-exam-export-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  // Full / Half / Zero snapping
  assert.equal(Teaching.snapCriterionScore(0.18, 0.20, { halfCreditOnly: true }), 0.2)
  assert.equal(Teaching.snapCriterionScore(0.11, 0.20, { halfCreditOnly: true }), 0.1)
  assert.equal(Teaching.snapCriterionScore(0.03, 0.20, { halfCreditOnly: true }), 0)
  assert.equal(Teaching.snapCriterionScore(0.07, 0.15, { halfCreditOnly: true }), 0.075)

  const question = {
    id: 'q1_kettle',
    number: 1,
    title: 'Kettle',
    totalMaxPoints: 1.0,
    criteria: [
      { id: 'kettle', name: 'Kettle', maxPoints: 0.5 },
      { id: 'teapot', name: 'Teapot', maxPoints: 0.5 },
    ],
  }

  const rec1 = Teaching.validateExamGradingRecord(question, {
    scores: [
      { criterionId: 'kettle', suggestedPoints: 0.48, rationale: 'Clear use of electricity', evidenceQuote: 'uses electricity' },
      { criterionId: 'teapot', suggestedPoints: 0.22, rationale: 'Mentioned the lid briefly', evidenceQuote: 'the lid' },
    ],
    overallFeedback: 'Good kettle explanation; expand the teapot part.',
    flagsForInstructor: ['Borderline partial credit on the teapot'],
  }, { rowIndex: 0, studentName: 'Alex Test', canvasId: '501', sisId: 'u501', section: 'Sec-1', text: 'It uses electricity and the lid.' }, { halfCreditOnly: true })
  assert.equal(rec1.suggestedTotal, 0.75)
  assert.equal(rec1.flagsForInstructor.length, 1)

  const rec2 = Teaching.validateExamGradingRecord(question, {
    scores: [
      { criterionId: 'kettle', suggestedPoints: 0.5, rationale: 'Complete', evidenceQuote: 'boils water' },
      { criterionId: 'teapot', suggestedPoints: 0.5, rationale: 'Complete', evidenceQuote: 'traps heat' },
    ],
    overallFeedback: 'Full credit.',
    flagsForInstructor: [],
  }, { rowIndex: 1, studentName: 'Blair Test', canvasId: '502', sisId: 'u502', section: 'Sec-1', text: 'It boils water and traps heat.' }, { halfCreditOnly: true })
  assert.equal(rec2.suggestedTotal, 1.0)

  // Calibration metrics
  const metrics = Teaching.computeCalibrationMetrics([
    { actual: 0.8, predicted: 0.75, maxPoints: 1, questionTitle: 'Q1', responsePreview: 'abc' },
    { actual: 1.0, predicted: 1.0, maxPoints: 1, questionTitle: 'Q1', responsePreview: 'def' },
    { actual: 0.4, predicted: 0.5, maxPoints: 1, questionTitle: 'Q1', responsePreview: 'ghi' },
  ])
  assert.equal(metrics.n, 3)
  assert.equal(metrics.mae, 0.05)
  assert.equal(metrics.within010, 100)
  assert.ok(metrics.pearsonR > 0.95)

  // Checkpoint save/load round-trip
  const ckPath = path.join(dir, 'checkpoint.json')
  Teaching.saveGradingCheckpoint(ckPath, { modelId: 'ollama:gemma4-26b-32k', completed: { 'q1::501': rec1 } })
  const loaded = Teaching.loadGradingCheckpoint(ckPath)
  assert.equal(loaded.completed['q1::501'].suggestedTotal, 0.75)

  // Horizontal TA packet + Student totals export (flagged row sorted first!)
  const quiz = {
    studentCount: 2,
    students: [
      { rowIndex: 0, name: 'Alex Test', canvasId: '501', sisId: 'u501', section: 'Sec-1', autoGradedOtherPoints: 18.5, pointsPossible: 25 },
      { rowIndex: 1, name: 'Blair Test', canvasId: '502', sisId: 'u502', section: 'Sec-1', autoGradedOtherPoints: 20.0, pointsPossible: 25 },
    ],
  }
  const packets = Teaching.exportExamGradingPackets(dir, {
    examName: 'Exam 1 Test',
    modelId: 'ollama:gemma4-26b-32k',
    rubric: { title: 'Exam 1 Rubric' },
    quiz,
    records: [rec2, rec1], // Unflagged passed first; exporter should sort flagged rec1 first
  })
  assert.equal(packets.verified, true)
  const hCsv = fs.readFileSync(packets.horizontalCsvPath, 'utf8')
  const hLines = hCsv.trim().split(/\r?\n/)
  assert.match(hLines[1], /Alex Test/) // Flagged student sorted first!
  assert.match(hLines[1], /PENDING_REVIEW/)
  const tCsv = fs.readFileSync(packets.totalsCsvPath, 'utf8')
  assert.match(tCsv, /Alex Test,501,u501,Sec-1,18\.5,1,0\.75,19\.25,25,1/)
  assert.match(tCsv, /Blair Test,502,u502,Sec-1,20,1,1,21,25,0/)
})

test('effortFloor applies 0.20 minimum only to substantive attempts and shouldEscalateGradingRecord routes borderline/flagged answers', () => {
  const q = {
    id: 'q1',
    number: 1,
    title: 'Tomato Repotting',
    totalMaxPoints: 1.0,
    criteria: [
      { id: 'soil', name: 'Soil', maxPoints: 0.5 },
      { id: 'light', name: 'Light', maxPoints: 0.5 },
    ],
  }
  // Substantive wrong answer -> gets 0.20 floor
  const wrongSubstantive = Teaching.validateExamGradingRecord(q, {
    scores: [
      { criterionId: 'soil', suggestedPoints: 0, rationale: 'Confused with watering' },
      { criterionId: 'light', suggestedPoints: 0, rationale: 'Not addressed' },
    ],
    isReasonableAttempt: true,
    overallFeedback: 'Wrong idea, genuine effort.',
    flagsForInstructor: [],
  }, { rowIndex: 0, text: 'The size of the watering can changes how quickly water reaches the roots of plants along the far garden wall.' }, { halfCreditOnly: true, effortFloor: 0.2 })
  assert.equal(wrongSubstantive.suggestedTotal, 0.2)
  assert.equal(wrongSubstantive.effortFloorApplied, true)
  assert.ok(wrongSubstantive.flagsForInstructor.some(f => /effort floor/i.test(f)))

  // Minimal / low-effort answer -> stays 0
  const lowEffort = Teaching.validateExamGradingRecord(q, {
    scores: [
      { criterionId: 'soil', suggestedPoints: 0, rationale: 'No explanation' },
      { criterionId: 'light', suggestedPoints: 0, rationale: 'No explanation' },
    ],
    isReasonableAttempt: false,
    overallFeedback: 'Minimal effort.',
    flagsForInstructor: [],
  }, { rowIndex: 1, text: 'I am not sure about this one.' }, { halfCreditOnly: true, effortFloor: 0.2 })
  assert.equal(lowEffort.suggestedTotal, 0)
  assert.equal(lowEffort.effortFloorApplied, false)

  // Escalation routing checks
  const clearFull = { isBlank: false, suggestedTotal: 1.0, totalMaxPoints: 1.0, responseText: 'A'.repeat(240), flagsForInstructor: [] }
  assert.equal(Teaching.shouldEscalateGradingRecord(clearFull).escalate, false)

  const partialMid = { isBlank: false, suggestedTotal: 0.6, totalMaxPoints: 1.0, responseText: 'A'.repeat(240), flagsForInstructor: [] }
  assert.equal(Teaching.shouldEscalateGradingRecord(partialMid).escalate, true)

  const shortFull = { isBlank: false, suggestedTotal: 1.0, totalMaxPoints: 1.0, responseText: 'Short answer', flagsForInstructor: [] }
  assert.equal(Teaching.shouldEscalateGradingRecord(shortFull).escalate, true)

  const longLow = { isBlank: false, suggestedTotal: 0.1, totalMaxPoints: 1.0, responseText: 'A'.repeat(260), flagsForInstructor: [] }
  assert.equal(Teaching.shouldEscalateGradingRecord(longLow).escalate, true)

  // New Quizzes "Not Graded" status is recognized as ungraded even if EarnedPoints is 0
  const nqCsv = [
    'Name,ID,SISID,SectionIDs,SectionNames,SectionSISIDs,Submitted,ElapsedTime,Attempt,ItemID,ItemType,"Describe how to repot a tomato plant.",EarnedPoints,Status',
    'Student One,1,u1,1,S1,s1,2026-12-14,00:30:00,1,10,essay,"<p>A larger pot gives the roots room so the plant grows more fruit.</p>",0,Not Graded',
  ].join('\r\n')
  const parsed = Teaching.parseCanvasQuizAnalysis(nqCsv)
  assert.equal(parsed.essayQuestions[0].ungradedCount, 1)
  assert.equal(parsed.essayQuestions[0].gradedCount, 0)

  // discoverMatchingHistoricalCsvs scans nested semester folders and skips ungraded exams
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-scan-'))
  try {
    fs.mkdirSync(path.join(tmpRoot, '2025_Fall'))
    fs.mkdirSync(path.join(tmpRoot, '2026_Fall'))
    fs.writeFileSync(path.join(tmpRoot, '2025_Fall', 'Final Student Analysis Report.csv'), [
      'Name,ID,SISID,SectionIDs,SectionNames,SectionSISIDs,Submitted,ElapsedTime,Attempt,ItemID,ItemType,"Describe how to repot a tomato plant. How does it influence the harvest?",EarnedPoints,Status',
      'S1,1,u1,1,Sec,s,2025-12-10,00:40:00,1,10,essay,"<p>A larger pot gives roots more room and boosts the number of tomatoes.</p>",0.9,Graded',
    ].join('\r\n'), 'utf8')
    fs.writeFileSync(path.join(tmpRoot, '2026_Fall', 'Final Student Analysis Report.csv'), nqCsv, 'utf8')
    const found = Teaching.discoverMatchingHistoricalCsvs(tmpRoot, {
      questions: [{ id: 'q1', title: 'Tomato Repotting', prompt: 'Describe how to repot a tomato plant. How does it influence the harvest?' }],
    })
    assert.equal(found.length, 1)
    assert.match(found[0].rel, /2025_Fall/)

    // Course-wide calibration bank matches across exams and falls back to style examples for brand-new questions
    const courseBank = Teaching.buildCourseCalibrationBankFromFolder(tmpRoot, { bankName: 'Sample Course Master' })
    assert.equal(courseBank.version, 2)
    assert.equal(courseBank.kind, 'course-wide')
    assert.equal(courseBank.deidentified, true)
    assert.equal(courseBank.totalExamples, 1)
    const matched = Teaching.resolveCalibrationExemplars(courseBank, { id: 'q1', title: 'Tomato Repotting', prompt: 'Describe how to repot a tomato plant. How does it influence the harvest?', totalMaxPoints: 1.0 }, { count: 4 })
    assert.equal(matched.mode, 'nested-global+question')
    assert.equal(matched.examples.length, 1)
    assert.ok(matched.globalProfile)

    // Mature question (>= sparseThreshold) keeps Tier 1 compact (no unrelated cross-exam essays); sparse (< threshold) includes them
    const multiBucketBank = {
      version: 2,
      kind: 'course-wide',
      instructorProfile: courseBank.instructorProfile,
      buckets: [
        {
          bucketId: 'b_mature',
          title: 'Tomato Repotting',
          canonicalPrompt: 'Describe how to repot a tomato plant. How does it influence the harvest?',
          maxPoints: 1,
          examples: Array.from({ length: 25 }, (_, i) => ({ exampleId: `m${i}`, responseText: `A larger pot gives roots room sample ${i} to increase growth and the tomato harvest.`, instructorScore: (i % 5) * 0.25, maxPoints: 1, normalizedScore: (i % 5) * 0.25, sourceLabel: '2026_Spring' })),
        },
        {
          bucketId: 'b_sparse',
          title: 'Jam Making',
          canonicalPrompt: 'Explain how strawberry jam sets using sugar, lemon, and heat.',
          maxPoints: 1,
          examples: Array.from({ length: 5 }, (_, i) => ({ exampleId: `s${i}`, responseText: `Sugar and lemon thicken the fruit as it boils and then cools sample ${i}.`, instructorScore: (i % 4) * 0.25, maxPoints: 1, normalizedScore: (i % 4) * 0.25, sourceLabel: '2026_Spring' })),
        },
      ],
    }
    const matureCal = Teaching.resolveCalibrationExemplars(multiBucketBank, { id: 'q1', title: 'Tomato Repotting', prompt: 'Describe how to repot a tomato plant. How does it influence the harvest?', totalMaxPoints: 1.0 }, { count: 4, sparseThreshold: 20 })
    assert.equal(matureCal.mode, 'nested-global+question')
    assert.equal(matureCal.globalStyleExamples.length, 0)
    assert.equal(matureCal.examples.length, 4)
    const sparseCal = Teaching.resolveCalibrationExemplars(multiBucketBank, { id: 'q9', title: 'Jam Making', prompt: 'Explain how strawberry jam sets using sugar, lemon, and heat.', totalMaxPoints: 1.0 }, { count: 4, sparseThreshold: 20 })
    assert.equal(sparseCal.mode, 'nested-global+question')
    assert.equal(sparseCal.globalStyleExamples.length, 2)

    const brandNew = Teaching.resolveCalibrationExemplars(courseBank, { id: 'q99', title: 'Brand New Topic', prompt: 'Explain why cyclists shift gears when climbing steep hills.', totalMaxPoints: 1.0 }, { count: 4 })
    assert.equal(brandNew.mode, 'course-style-fallback')
    assert.equal(brandNew.examples.length, 1)
    assert.ok(brandNew.examples[0].crossQuestionPrompt)
    const stylePrompt = Teaching.buildExamGradingPrompt({ examName: 'Spring 2027', question: { number: 1, title: 'Bicycle Gears', prompt: 'Explain how gears work.', totalMaxPoints: 1, criteria: [{ id: 'c1', name: 'Gears', maxPoints: 1, description: 'Chain and cogs' }] }, globalProfile: courseBank.instructorProfile, examAdjustmentNotes: 'Be lenient on hair cell mechanics.', exemplars: brandNew.examples, submissionText: 'Stereocilia deflect.' })
    const idxTier1 = stylePrompt.indexOf('TIER 1 — GLOBAL INSTRUCTOR GRADING PROFILE')
    const idxRubric = stylePrompt.indexOf('RUBRIC CRITERIA')
    const idxTier2 = stylePrompt.indexOf('TIER 2 — CROSS-QUESTION STYLE EXAMPLES')
    const idxTier3 = stylePrompt.indexOf('TIER 3 — CURRENT-EXAM ADJUSTMENT NOTES')
    const idxResp = stylePrompt.indexOf('RESPONSE TO GRADE')
    assert.ok(idxTier1 > 0 && idxTier1 < idxRubric && idxRubric < idxTier2 && idxTier2 < idxTier3 && idxTier3 < idxResp, 'Expected strict prompt order: Tier 1 -> Rubric -> Tier 2 -> Tier 3 -> Student Response')

    // Giveaway / 100%-full-credit override question column is auto-skipped from calibration bank
    const giveawayRows = [
      'Name,ID,SISID,SectionIDs,SectionNames,SectionSISIDs,Submitted,ElapsedTime,Attempt,ItemID,ItemType,"Explain how strawberry jam sets using sugar and heat.",EarnedPoints,Status',
      ...Array.from({ length: 10 }, (_, idx) => `S${idx},${100 + idx},u${idx},1,Sec,s,2026-08-01,00:30:00,1,55,essay,"<p>Sample response ${idx} about boiling fruit with sugar until the jam sets.</p>",1.0,Graded`),
    ].join('\r\n')
    const parsedGiveaway = Teaching.parseCanvasQuizAnalysis(giveawayRows, { fileName: '2026_Summer_1/Final.csv' })
    const gBank = Teaching.extractCourseCalibrationBank([parsedGiveaway], { bankName: 'Giveaway Test' })
    assert.equal(gBank.totalExamples, 0)
    assert.equal(gBank.skippedAnomalousQuestions.length, 1)
    assert.match(gBank.skippedAnomalousQuestions[0].reason, /100%/)
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Fill-in-the-blank auditor catches typos, word forms, swapped commutative blanks, Letter Delivery LCS order credit, confusable guardrails, and objective key anomalies', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-fib-audit-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  // Inner CSV splitting preserves commas inside quoted blanks
  const parts = Teaching.splitFillBlankResponse('Kettle filled,"Water heats up, making bubbles",Tea poured')
  assert.equal(parts.length, 3)
  assert.equal(parts[1], 'Water heats up, making bubbles')

  // Physiology confusable guardrails prevent false-positive credit on wrong concepts
  assert.equal(Teaching.matchBlankToAccepted('ESV', ['EDV']).matched, false)
  assert.equal(Teaching.matchBlankToAccepted('afferent', ['efferent']).matched, false)
  assert.equal(Teaching.matchBlankToAccepted('primary', ['secondary']).matched, false)
  assert.equal(Teaching.matchBlankToAccepted('arteries', ['arterioles']).matched, false)
  assert.equal(Teaching.matchBlankToAccepted('left atrium', ['right atrium']).matched, false)
  assert.equal(Teaching.matchBlankToAccepted('anterior', ['posterior']).matched, false)
  assert.equal(Teaching.matchBlankToAccepted('decreasing', ['increasing']).matched, false)
  assert.equal(Teaching.matchBlankToAccepted('free elements', ['formed elements']).matched, false)
  assert.equal(Teaching.matchBlankToAccepted('cross-bridge cycling', ['sliding filament theory']).matched, false)

  // Valid typos, word forms, anatomical modifiers, number words, and prefix stripping ARE matched
  assert.equal(Teaching.matchBlankToAccepted('Orange Marmelade recipe', ['orange marmalade recipe']).kind, 'typo')
  assert.equal(Teaching.matchBlankToAccepted('strawbery', ['strawberry']).kind, 'typo')
  assert.equal(Teaching.matchBlankToAccepted('beehive', ['beehives']).kind, 'word_form')
  assert.equal(Teaching.matchBlankToAccepted('cross bridge cycle', ['cross bridge cycling']).kind, 'word_form')
  assert.equal(Teaching.matchBlankToAccepted('six', ['6']).kind, 'word_form')
  assert.equal(Teaching.matchBlankToAccepted('inferior vena cava', ['vena cava']).kind, 'word_form')
  assert.equal(Teaching.matchBlankToAccepted('right atria', ['right atrium']).kind, 'word_form')
  assert.equal(Teaching.matchBlankToAccepted('teaspoon', ['spoon'], { prefix: 'tea' }).kind, 'exact_normalized')

  // Build synthetic New Quizzes CSV containing:
  //   1) Standard 2-blank word-form miss (beehive,nest vs beehives,nests) + confusable miss (nest,beehive)
  //   2) Commutative 2-blank (A sandwich is made up of `blank1` and `blank2`)
  //   3) Letter Delivery 12-blank ordered sequence (missing `stamp` + 3 typos -> 11/12 = 1.833/2)
  //   4) Broken-key MCQ anomaly (0/10 full credit, distractor chosen 80%)
  const keyLetter = 'envelope,stamp,postbox,collection van,sorting office,night train,regional depot,local office,delivery bag,garden gate,letterbox,doormat'
  const shiftedLetter = 'envelope,postbox,collection van,sorting office,night train,bicycle courier,Regional depot,local offcie,delivery bag,garden gate,letterbxo,doormta'
  const q1Hdr = 'Bees live in `blank1`, birds live in `blank2`.'
  const q2Hdr = 'A sandwich is made up of `blank1` and `blank2`.'
  const q3Hdr = 'List the path of a letter, starting with the writer: 1. `blank1` 2. `blank2` 3. `blank3` 4. `blank4` 5. `blank5` 6. `blank6` 7. Station Platform 8. `blank7` 9. `blank8` 10. `blank9` 11. `blank10` 12. `blank11` 13. `blank12`'
  const q4Hdr = 'Which tool tightens a screw?'
  const header = [
    'Name,ID,SISID,SectionIDs,SectionNames,SectionSISIDs,Submitted,ElapsedTime,Attempt',
    `ItemID,ItemType,"${q1Hdr}",EarnedPoints,Status`,
    `ItemID,ItemType,"${q2Hdr}",EarnedPoints,Status`,
    `ItemID,ItemType,"${q3Hdr}",EarnedPoints,Status`,
    `ItemID,ItemType,"${q4Hdr}",EarnedPoints,Status`,
  ].join(',')

  const rows = [header]
  for (let i = 1; i <= 10; i++) {
    const a1 = i <= 7 ? '"beehives,nests",0.5,Graded' : (i <= 9 ? '"beehive,nest",0,Graded' : '"garage,teacup",0,Graded')
    const a2 = i <= 5 ? '"Bread,Cheese filling",0.5,Graded' : (i <= 8 ? '"cheese filling,bread",0.5,Graded' : (i === 9 ? '"cheese fillnig,bread",0,Graded' : '"bread,gravel",0.25,Graded'))
    const a3 = i <= 8 ? `"${keyLetter}",2,Graded` : `"${shiftedLetter}",0.5,Graded`
    const a4 = i <= 8 ? '"Screwdriver",0,Graded' : '"Hammer",0,Graded'
    rows.push(`Student ${i},${100 + i},u${i},1,S1,s1,2026-12-10,00:40:00,1,1,rich-fill-blank,${a1},2,rich-fill-blank,${a2},3,rich-fill-blank,${a3},4,choice,${a4}`)
  }

  const parsed = Teaching.parseCanvasQuizAnalysis(rows.join('\r\n'), { fileName: 'Exam3.csv' })
  assert.equal(parsed.fillBlankQuestions.length, 3)
  assert.equal(parsed.objectiveQuestions.length, 1)

  // Q1: word_form credit-back (beehive,nest -> 0.5/0.5) & added to Canvas key
  const a1 = Teaching.auditFillBlankQuestion(parsed.fillBlankQuestions[0])
  const wf = a1.findings.find(f => /beehive, nest/i.test(f.displayAnswer))
  assert.ok(wf, 'Expected word_form finding for beehive, nest')
  assert.equal(wf.recommendedAction, 'credit_back')
  assert.equal(wf.suggestedScore, 0.5)
  assert.equal(wf.studentCount, 2)
  assert.ok(a1.keyAdditions.some(k => /beehive, nest/i.test(k)))

  // Q2: commutative swapped-order typo (cheese fillnig, bread -> 0.5/0.5)
  assert.equal(parsed.fillBlankQuestions[1].isCommutative, true)
  const a2 = Teaching.auditFillBlankQuestion(parsed.fillBlankQuestions[1])
  const swapHit = a2.findings.find(f => /cheese fillnig/i.test(f.displayAnswer))
  assert.ok(swapHit, 'Expected swapped-order typo match on commutative prompt')
  assert.equal(swapHit.suggestedScore, 0.5)

  // Q3: Letter Delivery order-preserving LCS recovers 11/12 = 1.833 / 2.0 pts despite skipped `stamp` + 3 typos
  assert.equal(parsed.fillBlankQuestions[2].isOrderedSequence, true)
  const a3 = Teaching.auditFillBlankQuestion(parsed.fillBlankQuestions[2], { allowOrderPreservingLcs: true })
  const lcsHit = a3.findings.find(f => f.recommendedAction === 'credit_back')
  assert.ok(lcsHit, 'Expected Letter Delivery LCS credit-back')
  assert.equal(lcsHit.category, 'sequence_order')
  assert.equal(lcsHit.suggestedScore, 1.833)
  assert.equal(lcsHit.studentCount, 2)

  // LLM judgment helper clamps and excludes typos from Canvas key additions
  const promptText = Teaching.buildFillBlankAuditPrompt(a1)
  assert.match(promptText, /STRICT PHYSIOLOGY GUARDRAILS/)
  Teaching.applyFillBlankLlmJudgments(a1, {
    items: [{ id: a1.pendingLlm[0].id, verdict: 'wrong', blanksCorrect: 0, addToCanvasKey: false, rationale: 'Not where they live.' }],
  })
  assert.equal(a1.pendingLlm.length, 0)

  // Objective item anomaly catches broken-key MCQ (0/10 full credit)
  const anomalies = Teaching.detectExamItemAnomalies(parsed.objectiveQuestions)
  assert.equal(anomalies.length, 1)
  assert.match(anomalies[0].reasons.join(' '), /0\/10/)

  // Export CSV + Markdown reports
  const exp = Teaching.exportExamAuditReport(dir, { examName: 'Exam 3', modelId: 'deterministic', fibAudit: [a1, a2, a3], itemAnomalies: anomalies })
  assert.equal(exp.verified, true)
  assert.ok(exp.creditBackGroupCount >= 3)
  assert.ok(fs.readFileSync(exp.csvPath, 'utf8').includes('credit_back'))
  assert.ok(fs.readFileSync(exp.mdPath, 'utf8').includes('Canvas New Quizzes Key Additions'))

  // Merging multiple exam rubrics preserves unique question IDs and tags source exam titles
  const merged = Teaching.mergeRubricDocs([
    {
      title: 'Exam 1 Free Response Rubric',
      filePath: 'exam1.docx',
      sha256: 'aaa',
      globalInstructions: 'Use half credit steps.',
      halfCreditOnly: true,
      questions: [{ id: 'q1_topic', number: 1, title: 'Making Toast', prompt: 'Explain toasting.', totalMaxPoints: 1, criteria: [{ id: 'c1', name: 'A', maxPoints: 1 }] }],
    },
    {
      title: 'Final Exam Free Response Rubric',
      filePath: 'final.docx',
      sha256: 'bbb',
      globalInstructions: 'Use half credit steps.\nAward 0.2 effort floor.',
      halfCreditOnly: true,
      questions: [{ id: 'q1_topic', number: 1, title: 'Tomato Repotting', prompt: 'Describe repotting a tomato plant.', totalMaxPoints: 1, criteria: [{ id: 'c1', name: 'B', maxPoints: 1 }] }],
    },
  ])
  assert.equal(merged.sourceCount, 2)
  assert.equal(merged.questions.length, 2)
  assert.notEqual(merged.questions[0].id, merged.questions[1].id)
  assert.equal(merged.questions[0].sourceRubricTitle, 'Exam 1')
  assert.equal(merged.questions[1].sourceRubricTitle, 'Final Exam')
})
