const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { zipSync } = require('fflate')
const { createWord } = require('../src/word')
const {
  listWorkspaceFiles,
  readWorkbenchFile,
  saveWorkbenchFile,
  createWorkbenchFile,
  parseDelimited,
  serializeDelimited,
} = require('../src/workbench')

test('Workbench enforces workspace confinement and detects agent-vs-user save conflicts', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-wb-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const ws = path.join(base, 'workspace'), outside = path.join(base, 'outside')
  fs.mkdirSync(ws); fs.mkdirSync(outside)
  fs.writeFileSync(path.join(outside, 'secret.py'), 'secret = 1\n', 'utf8')

  assert.throws(() => readWorkbenchFile(ws, '../outside/secret.py'), /outside the authorized workspace/)
  assert.throws(() => saveWorkbenchFile(ws, '../outside/secret.py', 'x'), /outside the authorized workspace/)
  await assert.rejects(createWorkbenchFile(ws, '../outside/new.py'), /outside the authorized workspace/)

  const created = await createWorkbenchFile(ws, 'analysis.py')
  assert.equal(created.kind, 'code')
  assert.equal(created.rel, 'analysis.py')

  // Simulate user editing while agent updates disk first -> conflict detected instead of clobbering.
  const userSha = created.sha256
  fs.writeFileSync(created.path, '# Agent edit\nprint("agent")\n', 'utf8')
  const conflict = saveWorkbenchFile(ws, created.path, '# User edit\nprint("user")\n', { expectedSha256: userSha })
  assert.equal(conflict.conflict, true)
  assert.equal(conflict.saved, false)
  assert.match(fs.readFileSync(created.path, 'utf8'), /Agent edit/)

  // Explicit force save succeeds and creates a verified backup.
  const forced = saveWorkbenchFile(ws, created.path, '# Merged\nprint("both")\n', { expectedSha256: userSha, force: true })
  assert.equal(forced.saved, true)
  assert.ok(fs.existsSync(forced.backup))
  assert.match(fs.readFileSync(forced.backup, 'utf8'), /Agent edit/)
})

test('Workbench reads and parses CSV, Excel .xlsx, Word .docx, and PowerPoint .pptx packages natively', async t => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-wb-formats-'))
  t.after(() => fs.rmSync(ws, { recursive: true, force: true }))

  // 1. CSV
  const csvPath = path.join(ws, 'wearable.csv')
  fs.writeFileSync(csvPath, 'subject,hr_bpm,note\nS01,72,"baseline, rest"\nS02,138,exercise\n', 'utf8')
  const csvDoc = readWorkbenchFile(ws, csvPath)
  assert.equal(csvDoc.kind, 'csv')
  assert.deepEqual(csvDoc.headers, ['subject', 'hr_bpm', 'note'])
  assert.equal(csvDoc.rows[0][2], 'baseline, rest')
  assert.deepEqual(parseDelimited(serializeDelimited([['a', 'b,c'], ['1', '2']])), [['a', 'b,c'], ['1', '2']])

  // 2. Excel .xlsx (2 sheets, shared strings, sparse columns)
  const xlsxBuf = zipSync({
    '[Content_Types].xml': Buffer.from('<Types/>'),
    'xl/workbook.xml': Buffer.from('<workbook><sheets><sheet name="Summary" r:id="rId1"/><sheet name="Raw" r:id="rId2"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': Buffer.from('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>'),
    'xl/sharedStrings.xml': Buffer.from('<sst><si><t>Metric</t></si><si><t>Mean</t></si><si><t>VO2max</t></si></sst>'),
    'xl/worksheets/sheet1.xml': Buffer.from('<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2"><v>48.5</v></c></row></sheetData></worksheet>'),
    'xl/worksheets/sheet2.xml': Buffer.from('<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Sample</t></is></c></row></sheetData></worksheet>'),
  })
  const xlsxPath = path.join(ws, 'results.xlsx')
  fs.writeFileSync(xlsxPath, xlsxBuf)
  const xlsxDoc = readWorkbenchFile(ws, xlsxPath)
  assert.equal(xlsxDoc.kind, 'xlsx')
  assert.equal(xlsxDoc.sheets.length, 2)
  assert.equal(xlsxDoc.sheets[0].name, 'Summary')
  assert.deepEqual(xlsxDoc.sheets[0].rows[0], ['Metric', '', 'Mean'])
  assert.deepEqual(xlsxDoc.sheets[0].rows[1], ['VO2max', '', '48.5'])
  assert.equal(xlsxDoc.sheets[1].rows[0][0], 'Sample')

  // 3. Word .docx
  const docxPath = path.join(ws, 'protocol.docx')
  await createWord(docxPath, '# {{STUDY_TITLE}}\n\nOverview paragraph.\n\n| Endpoint | Target |\n| - | - |\n| HR | < 3 bpm |\n')
  const docxDoc = readWorkbenchFile(ws, docxPath)
  assert.equal(docxDoc.kind, 'docx')
  assert.deepEqual(docxDoc.placeholders, ['STUDY_TITLE'])
  assert.ok(docxDoc.blocks.some(b => b.type === 'heading' && b.text === '{{STUDY_TITLE}}'))
  assert.ok(docxDoc.blocks.some(b => b.type === 'table' && b.rows[1][0] === 'HR'))

  // 4. PowerPoint .pptx + sibling thumbnail PNG
  const pptxBuf = zipSync({
    '[Content_Types].xml': Buffer.from('<Types/>'),
    'ppt/slides/slide1.xml': Buffer.from('<p:sld><a:p><a:t>Clinical Study Overview</a:t></a:p><a:p><a:t>Wearable PPG validation</a:t></a:p></p:sld>'),
    'ppt/notesSlides/notesSlide1.xml': Buffer.from('<p:notes><a:p><a:t>Introduce the primary endpoint.</a:t></a:p></p:notes>'),
    'ppt/slides/slide2.xml': Buffer.from('<p:sld><a:p><a:t>Results</a:t></a:p><a:p><a:t>Bias -0.4 bpm</a:t></a:p></p:sld>'),
  })
  const pptxPath = path.join(ws, 'deck.pptx')
  const thumb1 = path.join(ws, 'slide-01.png')
  fs.writeFileSync(pptxPath, pptxBuf)
  fs.writeFileSync(thumb1, Buffer.from([137, 80, 78, 71]))
  const pptxDoc = readWorkbenchFile(ws, pptxPath)
  assert.equal(pptxDoc.kind, 'pptx')
  assert.equal(pptxDoc.slides.length, 2)
  assert.equal(pptxDoc.slides[0].title, 'Clinical Study Overview')
  assert.match(pptxDoc.slides[0].notes, /primary endpoint/)
  assert.equal(pptxDoc.slides[0].thumbPath, thumb1)

  // 5. PDF support + multi-root / explicitly authorized external file access
  const extraDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-wb-extra-'))
  const blockedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-wb-blocked-'))
  t.after(() => { fs.rmSync(extraDir, { recursive: true, force: true }); fs.rmSync(blockedDir, { recursive: true, force: true }) })
  const pdfPath = path.join(extraDir, 'paper.pdf')
  const blockedPath = path.join(blockedDir, 'nope.txt')
  fs.writeFileSync(pdfPath, '%PDF-1.4\n% synthetic pdf\n', 'utf8')
  fs.writeFileSync(blockedPath, 'private', 'utf8')

  const pdfDoc = readWorkbenchFile([ws, pdfPath], pdfPath)
  assert.equal(pdfDoc.kind, 'pdf')
  assert.equal(pdfDoc.name, 'paper.pdf')
  assert.throws(() => readWorkbenchFile([ws, pdfPath], blockedPath), /outside the authorized workspace/)
  assert.ok(listWorkspaceFiles(extraDir).some(f => f.kind === 'pdf'))

  const listed = listWorkspaceFiles(ws)
  assert.ok(listed.some(f => f.kind === 'csv'))
  assert.ok(listed.some(f => f.kind === 'xlsx'))
  assert.ok(listed.some(f => f.kind === 'docx'))
  assert.ok(listed.some(f => f.kind === 'pptx'))
  assert.ok(listed.some(f => f.kind === 'image'))
})
