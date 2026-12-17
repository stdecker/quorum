const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { unzipSync, zipSync } = require('fflate')
const Teaching = require('../src/teaching')
const { createWord } = require('../src/word')
const { readDocxAnnotations } = require('../src/docx_edit')

test('Canvas gradebook CSV parses, matches downloaded Canvas submission filenames, exports valid upload CSV, and annotates DOCX feedback', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-canvas-'))
  const csv = [
    'Student,ID,SIS User ID,SIS Login ID,Section,Lab 1 (101),Exam 1 (102)',
    '    Points Possible,,,,,25,100',
    '"Smith, Jane",44512,U001,jsmith,Biol 2420-01,,88',
    '"Doe, John",44513,U002,jdoe,Biol 2420-01,,92',
  ].join('\r\n')

  const gb = Teaching.parseCanvasGradebook(csv)
  assert.equal(gb.students.length, 2)
  assert.deepEqual(gb.assignmentColumns, ['Lab 1 (101)', 'Exam 1 (102)'])

  const doc1 = path.join(tmp, 'smithjane_44512_991122_RenalLab.docx')
  await createWord(doc1, '# Renal Physiology Lab\n\nGlomerular filtration rate stays stable via tubuloglomerular feedback.\n')
  const subs = Teaching.discoverSubmissions(tmp)
  const matched = Teaching.matchSubmissionsToCanvas(gb, subs)
  assert.equal(matched[0].matched, true)
  assert.equal(matched[0].canvasStudent.canvasId, '44512')

  const exported = Teaching.exportCanvasGradebookCsv(tmp, {
    gradebook: gb,
    assignmentColumn: 'Lab 1 (101)',
    approvedScores: [{ canvasId: '44512', finalScore: 23.5 }],
  })
  assert.equal(exported.verified, true)
  assert.equal(exported.updatedCount, 1)
  const outCsv = fs.readFileSync(exported.csvPath, 'utf8')
  assert.match(outCsv, /Points Possible,,,,,25,100/)
  assert.match(outCsv, /"Smith, Jane",44512,U001,jsmith,Biol 2420-01,23\.5,88/)
  assert.match(outCsv, /"Doe, John",44513,U002,jdoe,Biol 2420-01,,92/)

  const annRes = Teaching.annotateStudentDocxFeedback(doc1, {
    suggestedTotal: 23.5,
    totalMaxPoints: 25,
    suggestedPercent: 94,
    overallFeedback: 'Clear explanation of autoregulation.',
    scores: [{ criterionName: 'Accuracy', suggestedPoints: 23.5, maxPoints: 25, rationale: 'Accurate TGF mechanism.', evidenceQuote: 'tubuloglomerular feedback' }],
  })
  assert.equal(annRes.annotated, true)
  const ann = readDocxAnnotations(doc1)
  assert.ok(ann.comments.length >= 2)

  fs.rmSync(tmp, { recursive: true, force: true })
})

test('Exam generator exports Canvas QTI 1.2 ZIP and Student/Answer-Key DOCX pair, and extracts PPTX slides for study guides', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-qti-'))
  const quiz = {
    title: 'Cardiovascular Physiology Quiz',
    questions: [
      {
        type: 'clinical_vignette',
        stem: 'A 62-year-old patient has acute hemorrhage. Which reflex immediately increases heart rate?',
        options: ['Baroreceptor reflex', 'Renin-angiotensin slow phase', 'Bainbridge reflex', 'Cushing reflex'],
        correctIndex: 0,
        rationale: 'Decreased arterial stretch reduces glossopharyngeal/vagal firing, disinhibiting sympathetic outflow.',
        learningObjective: 'LO-3.2 Baroreceptor reflex',
        points: 2,
      },
      {
        type: 'short_answer',
        stem: 'Explain how preload alters stroke volume according to the Frank-Starling law.',
        sampleAnswer: 'Increased venous return stretches sarcomeres toward optimal length, increasing actin-myosin overlap and stroke volume.',
        points: 5,
      },
    ],
  }

  const qtiOut = path.join(tmp, 'cardio-qti.zip')
  const qti = Teaching.exportQtiZip(qtiOut, quiz)
  assert.equal(qti.verified, true)
  assert.equal(qti.questionCount, 2)
  assert.equal(qti.totalPoints, 7)
  const z = unzipSync(fs.readFileSync(qtiOut))
  assert.ok(z['imsmanifest.xml'])
  const xmlName = Object.keys(z).find(k => k.endsWith('.xml') && k !== 'imsmanifest.xml')
  const xml = Buffer.from(z[xmlName]).toString('utf8')
  assert.match(xml, /multiple_choice_question/)
  assert.match(xml, /essay_question/)
  assert.match(xml, /Baroreceptor reflex/)

  const pair = await Teaching.exportExamDocxPair(tmp, quiz)
  assert.equal(pair.verified, true)

  const pptx = path.join(tmp, 'lecture.pptx')
  fs.writeFileSync(pptx, zipSync({
    '[Content_Types].xml': Buffer.from('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    'ppt/slides/slide1.xml': Buffer.from('<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Cardiac Cycle</a:t></a:r></a:p><a:p><a:r><a:t>Isovolumetric contraction precedes ejection.</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'),
  }))
  const slides = await Teaching.extractSlideMaterial(pptx)
  assert.equal(slides.slideCount, 1)
  assert.match(slides.text, /Isovolumetric contraction/)

  const guide = await Teaching.exportStudyGuideDocx(tmp, { title: 'Cardiac Cycle', markdown: '# Cardiac Cycle Study Guide\n\nKey phases.\n' })
  assert.equal(guide.verified, true)

  fs.rmSync(tmp, { recursive: true, force: true })
})

test('Canvas QTI 1.2 exporter supports multi-answer questions and randomized question groups (selection_number)', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-qti-groups-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const quiz = {
    title: 'Sample Quiz Bank',
    questions: [
      {
        type: 'multi_answer',
        stem: 'Select all statements true of an electric kettle:',
        options: ['Needs electricity', 'Boils water', 'Keeps food frozen', 'Has a spout'],
        correctIndices: [0, 1, 3],
        rationale: 'A kettle uses electricity to boil water and pours it from a spout.',
        points: 0.5,
      },
    ],
    questionGroups: [
      {
        title: 'Kitchen Question Pool',
        pickCount: 1,
        pointsPerItem: 1,
        questions: [
          { type: 'short_answer', stem: 'Explain how to make toast without burning it.', sampleAnswer: 'Medium heat, and watch the color.', points: 1 },
          { type: 'short_answer', stem: 'Describe how to brew tea for two people.', sampleAnswer: 'Boil water, steep the leaves, then pour two cups.', points: 1 },
        ],
      },
    ],
  }
  const qtiOut = path.join(tmp, 'exam1-qti.zip')
  const qti = Teaching.exportQtiZip(qtiOut, quiz)
  assert.equal(qti.verified, true)
  assert.equal(qti.questionCount, 3)
  assert.equal(qti.groupCount, 1)
  assert.equal(qti.totalPoints, 1.5)

  const z = unzipSync(fs.readFileSync(qtiOut))
  const xmlName = Object.keys(z).find(k => k.endsWith('.xml') && k !== 'imsmanifest.xml')
  const xml = Buffer.from(z[xmlName]).toString('utf8')
  assert.match(xml, /multiple_answers_question/)
  assert.match(xml, /rcardinality="Multiple"/)
  assert.match(xml, /<not><varequal respident="response1">opt_2<\/varequal><\/not>/)
  assert.match(xml, /<selection_number>1<\/selection_number>/)
  assert.match(xml, /<points_per_item>1<\/points_per_item>/)
  assert.match(xml, /Kitchen Question Pool/)

  const pair = await Teaching.exportExamDocxPair(tmp, quiz)
  assert.equal(pair.verified, true)
})
