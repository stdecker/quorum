const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { unzipSync } = require('fflate')
const { createWord } = require('../src/word')
const {
  scanSyllabusDocx,
  applySyllabusRevisions,
  parseRubric,
  discoverSubmissions,
  assertLocalGradingModel,
  validateGradingRecord,
  exportGradingPacket,
} = require('../src/teaching')

test('Syllabus Reviser scans DOCX terms/dates/policies and applies formatting-preserving updates with verified backup', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-syllabus-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'BIOL-2420-Syllabus.docx')
  await createWord(file, '# Human Physiology — Fall 2025\n\n**Office Hours:** Tuesdays 2–4 PM\n\n## Grading and Attendance Policy\n\nFinal Exam: December 12, 2025\n\n| Week | Topic |\n| - | - |\n| 1 | Cardiovascular |\n')

  const scan = scanSyllabusDocx(file)
  assert.ok(scan.detectedTerms.includes('Fall 2025'))
  assert.ok(scan.detectedDates.some(d => /December 12, 2025/i.test(d)))
  assert.ok(scan.detectedPolicyHeadings.some(h => /Grading/i.test(h)))

  const revised = applySyllabusRevisions(file, {
    replacements: [
      { find: 'Fall 2025', replace: 'Spring 2026' },
      { find: 'December 12, 2025', replace: 'May 8, 2026' },
    ],
  })
  assert.equal(revised.verified, true)
  assert.equal(revised.backups.length, 1)
  assert.ok(fs.existsSync(revised.backups[0]))

  const xml = Buffer.from(unzipSync(fs.readFileSync(file))['word/document.xml']).toString('utf8')
  assert.match(xml, /Spring 2026/)
  assert.match(xml, /May 8, 2026/)
  assert.doesNotMatch(xml, /Fall 2025/)
  assert.match(xml, /<w:b\/>/)
  assert.match(xml, /<w:tbl>/)
})

test('parseRubric supports Markdown tables, bullets, and JSON criteria', () => {
  const fromBullets = parseRubric('- Physiology accuracy (20 pts): Explains Starling mechanism\n- Data analysis (10 pts): Correct HR trend')
  assert.equal(fromBullets.criteria.length, 2)
  assert.equal(fromBullets.totalMaxPoints, 30)

  const fromTable = parseRubric('| Criterion | Points | Description |\n| --- | --- | --- |\n| Methods | 15 | Clear design |\n| Discussion | 10 | Addresses limitations |')
  assert.equal(fromTable.criteria.length, 2)
  assert.equal(fromTable.totalMaxPoints, 25)

  const fromJson = parseRubric(JSON.stringify([{ id: 'c1', name: 'Synthesis', maxPoints: 12, description: 'Integrates systems' }]))
  assert.equal(fromJson.totalMaxPoints, 12)
})

test('local-only rubric grading blocks cloud models, recomputes totals deterministically, and exports instructor-review packet', t => {
  assert.throws(() => assertLocalGradingModel({ id: 'claude-sonnet', kind: 'claude' }), /strictly local-only/)
  assert.throws(() => assertLocalGradingModel({ id: 'gemini', kind: 'gemini' }), /strictly local-only/)
  assert.doesNotThrow(() => assertLocalGradingModel({ id: 'ollama:gemma4:e4b', kind: 'ollama' }))

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-grade-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, 'student_01.txt'), 'Preload increases stroke volume via Frank-Starling law.', 'utf8')
  fs.writeFileSync(path.join(dir, 'student_02.md'), 'Heart rate rises during exercise.', 'utf8')
  fs.writeFileSync(path.join(dir, 'rubric.md'), 'Ignored rubric file', 'utf8')

  const subs = discoverSubmissions(dir)
  assert.equal(subs.length, 2)
  assert.deepEqual(subs.map(s => s.studentId), ['student_01', 'student_02'])

  const rubric = parseRubric([
    '- Mechanism (20 pts): Explains Frank-Starling mechanism',
    '- Writing (10 pts): Clear scientific language',
  ].join('\n'))

  // Out-of-range score (25 > 20) is clamped and flagged; missing criterion defaults to 0 and is flagged; total is computed deterministically.
  const rec1 = validateGradingRecord(rubric, {
    scores: [
      { criterionId: rubric.criteria[0].id, suggestedPoints: 25, rationale: 'Accurate', evidenceQuote: 'Frank-Starling law' },
      { criterionId: rubric.criteria[1].id, suggestedPoints: 9, rationale: 'Clear', evidenceQuote: 'stroke volume' },
    ],
    overallFeedback: 'Strong physiological explanation.',
    flagsForInstructor: [],
  }, subs[0])
  assert.equal(rec1.suggestedTotal, 29)
  assert.equal(rec1.totalMaxPoints, 30)
  assert.equal(rec1.instructorApprovalRequired, true)
  assert.ok(rec1.flagsForInstructor.some(f => /clamped/i.test(f)))

  const rec2 = validateGradingRecord(rubric, { scores: [], overallFeedback: 'Brief response.' }, subs[1])
  assert.equal(rec2.suggestedTotal, 0)
  assert.equal(rec2.flagsForInstructor.length, 2)

  const packet = exportGradingPacket(dir, { assignmentName: 'Lab 3 Cardio', modelId: 'ollama:gemma4:e4b', rubric, results: [rec1, rec2] })
  assert.equal(packet.verified, true)
  const csv = fs.readFileSync(packet.csvPath, 'utf8')
  assert.match(csv, /Instructor_Final_Score,Instructor_Approved/)
  assert.match(csv, /student_01.*29.*PENDING_REVIEW/)
  const md = fs.readFileSync(packet.mdPath, 'utf8')
  assert.match(md, /Instructor review required/)
  assert.match(md, /Frank-Starling law/)
})
