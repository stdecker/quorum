// Writing exams and study guides, and exporting them for Canvas and Word.
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { zipSync } = require('fflate')
const { createWord } = require('../word')
const { parsePptxSlides } = require('../workbench')
const { encodeXml, hashFile } = require('./common')
const { slug } = require('./assignments')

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
          type: { type: 'string', enum: ['mcq', 'multi_answer', 'short_answer', 'clinical_vignette'] },
          stem: { type: 'string' },
          options: { type: 'array', items: { type: 'string' } },
          correctIndex: { type: 'integer' },
          correctIndices: { type: 'array', items: { type: 'integer' } },
          group: { type: 'string' },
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

function buildExamPrompt({ title, topic, objectives = '', mcqCount = 6, multiAnswerCount = 0, shortCount = 2, vignetteCount = 2, sourceExcerpts = '' }) {
  const parts = []
  if (mcqCount > 0) parts.push(`${mcqCount} single-choice multiple-choice ("mcq", 4 options A-D, 0-based correctIndex)`)
  if (multiAnswerCount > 0) parts.push(`${multiAnswerCount} select-all-that-apply multiple-answer ("multi_answer", 4-5 options, 0-based correctIndices array with 2-3 correct options)`)
  if (vignetteCount > 0) parts.push(`${vignetteCount} clinical physiology vignette MCQs ("clinical_vignette", 4 options, 0-based correctIndex)`)
  if (shortCount > 0) parts.push(`${shortCount} short-answer / FRQ ("short_answer", with detailed sampleAnswer)`)
  return [
    `Create a university human physiology exam question bank titled "${title || topic || 'Physiology Quiz'}".`,
    `Topic: ${topic || 'Human Physiology'}`,
    objectives ? `Learning objectives:\n${objectives}` : '',
    `Question mix: ${parts.join(', ') || '6 mcq, 2 clinical_vignette, 2 short_answer'}.`,
    'Use physics-first, anti-teleological physiology reasoning. Every question must include a concise rationale explaining why the correct answer(s) are right and why key distractors are wrong, plus a learningObjective tag.',
    sourceExcerpts ? `\nGROUNDING EXCERPTS FROM COURSE TEXTBOOKS/SLIDES (cite exact file/page when used):\n${sourceExcerpts.slice(0, 24_000)}` : '',
    '\nReturn valid JSON matching the schema.',
  ].filter(Boolean).join('\n\n')
}

function normalizeBankQuestion(q, idPrefix) {
  if (!q || !String(q.stem || '').trim()) return null
  const validTypes = ['mcq', 'multi_answer', 'short_answer', 'clinical_vignette']
  const type = validTypes.includes(q.type)
    ? q.type
    : (Array.isArray(q.correctIndices) && q.correctIndices.length ? 'multi_answer' : (Array.isArray(q.options) && q.options.length >= 2 ? 'mcq' : 'short_answer'))
  const points = Number.isFinite(Number(q.points)) && Number(q.points) > 0 ? Number(q.points) : (type === 'short_answer' ? 1 : 0.5)
  const group = String(q.group || '').trim()
  if (type === 'short_answer') {
    return {
      id: idPrefix,
      type,
      stem: String(q.stem).trim(),
      sampleAnswer: String(q.sampleAnswer || q.rationale || '').trim(),
      rationale: String(q.rationale || '').trim(),
      learningObjective: String(q.learningObjective || '').trim(),
      citation: String(q.citation || '').trim(),
      ...(group ? { group } : {}),
      points,
    }
  }
  const options = (Array.isArray(q.options) ? q.options : []).map(o => String(o || '').trim()).filter(Boolean)
  if (options.length < 2) return null
  if (type === 'multi_answer') {
    const rawIdx = Array.isArray(q.correctIndices) ? q.correctIndices : (Number.isInteger(q.correctIndex) ? [q.correctIndex] : [0])
    const cleanIdx = [...new Set(rawIdx.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n < options.length))].sort((a, b) => a - b)
    const correctIndices = cleanIdx.length ? cleanIdx : [0]
    return {
      id: idPrefix,
      type,
      stem: String(q.stem).trim(),
      options,
      correctIndices,
      rationale: String(q.rationale || '').trim(),
      learningObjective: String(q.learningObjective || '').trim(),
      citation: String(q.citation || '').trim(),
      ...(group ? { group } : {}),
      points,
    }
  }
  const correctIndex = Number.isInteger(q.correctIndex) && q.correctIndex >= 0 && q.correctIndex < options.length ? q.correctIndex : 0
  return {
    id: idPrefix,
    type,
    stem: String(q.stem).trim(),
    options,
    correctIndex,
    rationale: String(q.rationale || '').trim(),
    learningObjective: String(q.learningObjective || '').trim(),
    citation: String(q.citation || '').trim(),
    ...(group ? { group } : {}),
    points,
  }
}

function validateQuestionBank(raw, fallbackTitle = 'Physiology Exam') {
  const title = String(raw?.title || fallbackTitle).trim() || fallbackTitle
  const items = Array.isArray(raw?.questions) ? raw.questions : []
  const questions = []
  for (let i = 0; i < items.length; i++) {
    const norm = normalizeBankQuestion(items[i], `q${questions.length + 1}`)
    if (norm) questions.push(norm)
  }

  // Optional randomized question groups: [{ id, title, pickCount, pointsPerItem, questions: [...] }]
  const rawGroups = Array.isArray(raw?.questionGroups) ? raw.questionGroups : []
  const questionGroups = []
  for (let gi = 0; gi < rawGroups.length; gi++) {
    const g = rawGroups[gi]
    const gTitle = String(g?.title || `Question Group ${gi + 1}`).trim()
    const gQuestions = []
    for (let j = 0; j < (Array.isArray(g?.questions) ? g.questions.length : 0); j++) {
      const norm = normalizeBankQuestion(g.questions[j], `g${gi + 1}_q${gQuestions.length + 1}`)
      if (norm) gQuestions.push(norm)
    }
    if (!gQuestions.length) continue
    const pickCount = Math.max(1, Math.min(gQuestions.length, Math.floor(Number(g?.pickCount) || 1)))
    const pointsPerItem = Number.isFinite(Number(g?.pointsPerItem)) && Number(g.pointsPerItem) > 0
      ? Number(g.pointsPerItem)
      : gQuestions[0].points
    questionGroups.push({
      id: String(g?.id || `grp_${gi + 1}_${slug(gTitle, gi + 1)}`),
      title: gTitle,
      pickCount,
      pointsPerItem,
      questions: gQuestions.map(q => ({ ...q, points: pointsPerItem })),
    })
  }

  const flatPts = questions.reduce((s, q) => s + q.points, 0)
  const groupPts = questionGroups.reduce((s, g) => s + (g.pickCount * g.pointsPerItem), 0)
  const totalPoints = Math.round((flatPts + groupPts) * 100) / 100
  const totalQuestionCount = questions.length + questionGroups.reduce((s, g) => s + g.questions.length, 0)
  return { title, questions, questionGroups, totalPoints, totalQuestionCount }
}

// Generates a valid Canvas-importable QTI 1.2 ZIP package (imsmanifest.xml + assessment XML).
// Supports single-choice MCQ, multi-answer ("select all that apply"), essay/FRQ, and randomized question groups (selection_number).
function exportQtiZip(outPath, quiz) {
  const bank = validateQuestionBank(quiz)
  if (!bank.questions.length && !bank.questionGroups.length) throw new Error('Question bank has no valid questions to export')
  const assessId = `quorum_qti_${randomUUID().slice(0, 8)}`

  const renderQtiItem = (q, itemId, numLabel) => {
    const title = `Question ${numLabel}${q.learningObjective ? ` (${q.learningObjective.slice(0, 40)})` : ''}`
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
    if (q.type === 'multi_answer') {
      const correctSet = new Set(q.correctIndices || [0])
      const conds = q.options.map((_, oi) => (correctSet.has(oi)
        ? `        <varequal respident="response1">opt_${oi}</varequal>`
        : `        <not><varequal respident="response1">opt_${oi}</varequal></not>`)).join('\n')
      return `<item ident="${itemId}" title="${encodeXml(title)}">
  <itemmetadata><qtimetadata>
    <qtimetadatafield><fieldlabel>question_type</fieldlabel><fieldentry>multiple_answers_question</fieldentry></qtimetadatafield>
    <qtimetadatafield><fieldlabel>points_possible</fieldlabel><fieldentry>${q.points}</fieldentry></qtimetadatafield>
  </qtimetadata></itemmetadata>
  <presentation>
    <material><mattext texttype="text/html">${encodeXml(`<p>${q.stem}</p>`)}</mattext></material>
    <response_lid ident="response1" rcardinality="Multiple"><render_choice>
${labels}
    </render_choice></response_lid>
  </presentation>
  <resprocessing>
    <outcomes><decvar maxvalue="100" minvalue="0" varname="SCORE" vartype="Decimal"/></outcomes>
    <respcondition continue="No">
      <conditionvar><and>
${conds}
      </and></conditionvar>
      <setvar action="Set" varname="SCORE">100</setvar>
    </respcondition>
  </resprocessing>
  ${q.rationale ? `<itemfeedback ident="general_fb"><flow_mat><material><mattext texttype="text/html">${encodeXml(`<p>${q.rationale}</p>`)}</mattext></material></flow_mat></itemfeedback>` : ''}
</item>`
    }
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
  }

  let seq = 0
  const flatItemsXml = bank.questions.map(q => renderQtiItem(q, `${assessId}_item_${++seq}`, seq)).join('\n')
  const groupsXml = bank.questionGroups.map((g, gi) => {
    const secId = `${assessId}_grp_${gi + 1}`
    const gItems = g.questions.map(q => renderQtiItem(q, `${assessId}_item_${++seq}`, seq)).join('\n')
    return `    <section ident="${secId}" title="${encodeXml(g.title)}">
      <selection_ordering>
        <selection>
          <selection_number>${g.pickCount}</selection_number>
          <selection_extension><points_per_item>${g.pointsPerItem}</points_per_item></selection_extension>
        </selection>
      </selection_ordering>
${gItems}
    </section>`
  }).join('\n')

  const assessmentXml = `<?xml version="1.0" encoding="UTF-8"?>
<questestinterop xmlns="http://www.imsglobal.org/xsd/ims_qtiasiv1p2">
  <assessment ident="${assessId}" title="${encodeXml(bank.title)}">
    <section ident="root_section">
${flatItemsXml}
${groupsXml}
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
  return {
    qtiPath: dest,
    sha256: hashFile(dest),
    questionCount: bank.totalQuestionCount,
    groupCount: bank.questionGroups.length,
    totalPoints: bank.totalPoints,
    verified: fs.existsSync(dest),
  }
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
  let qNum = 0
  const appendQuestion = q => {
    qNum++
    const tag = q.type === 'multi_answer' ? ' — Select all that apply' : ''
    studentMd.push(`## Question ${qNum} (${q.points} pts${tag})`, '', q.stem, '')
    keyMd.push(`## Question ${qNum} (${q.points} pts${tag})${q.learningObjective ? ` — ${q.learningObjective}` : ''}`, '', q.stem, '')
    if (q.type === 'short_answer') {
      studentMd.push('_Answer:_', '', '')
      keyMd.push(`**Sample Answer:** ${q.sampleAnswer}`, q.rationale ? `**Rationale:** ${q.rationale}` : '', q.citation ? `**Source:** ${q.citation}` : '', '')
    } else if (q.type === 'multi_answer') {
      const correctSet = new Set(q.correctIndices || [0])
      for (let oi = 0; oi < q.options.length; oi++) {
        studentMd.push(`- [ ] **${letters[oi]}.** ${q.options[oi]}`)
        keyMd.push(`- [${correctSet.has(oi) ? 'x' : ' '}] **${letters[oi]}.** ${q.options[oi]}${correctSet.has(oi) ? ' **(CORRECT)**' : ''}`)
      }
      studentMd.push('')
      keyMd.push('', `**Correct Answers:** ${(q.correctIndices || [0]).map(i => letters[i]).join(', ')}`, q.rationale ? `**Rationale:** ${q.rationale}` : '', q.citation ? `**Source:** ${q.citation}` : '', '')
    } else {
      for (let oi = 0; oi < q.options.length; oi++) {
        studentMd.push(`- **${letters[oi]}.** ${q.options[oi]}`)
        keyMd.push(`- **${letters[oi]}.** ${q.options[oi]}${oi === q.correctIndex ? ' **(CORRECT)**' : ''}`)
      }
      studentMd.push('')
      keyMd.push('', `**Correct Answer:** ${letters[q.correctIndex]}`, q.rationale ? `**Rationale:** ${q.rationale}` : '', q.citation ? `**Source:** ${q.citation}` : '', '')
    }
  }
  for (const q of bank.questions) appendQuestion(q)
  for (const g of bank.questionGroups) {
    studentMd.push(`# Randomized Pool: ${g.title} (Pick ${g.pickCount} of ${g.questions.length} · ${g.pointsPerItem} pts each)`, '')
    keyMd.push(`# Randomized Pool: ${g.title} (Pick ${g.pickCount} of ${g.questions.length} · ${g.pointsPerItem} pts each)`, '')
    for (const q of g.questions) appendQuestion(q)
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
  EXAM_SCHEMA,
  buildExamPrompt,
  validateQuestionBank,
  exportQtiZip,
  exportExamDocxPair,
  extractSlideMaterial,
  buildStudyGuidePrompt,
  exportStudyGuideDocx,
}
