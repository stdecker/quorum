const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { zipSync, unzipSync } = require('fflate')
const { createWord } = require('../src/word')
const { applyDocxRedlines, addDocxComments, readDocxAnnotations } = require('../src/docx_edit')
const { TemplateLibrary } = require('../src/templates')
const Workbench = require('../src/workbench')

function makeMinimalXlsx(filePath, cells = { A1: 'Study', B1: 'Value', A2: '{{STUDY_NAME}}', B2: '42' }) {
  const rowMap = new Map()
  for (const [ref, val] of Object.entries(cells)) {
    const r = Number(ref.match(/\d+$/)[0])
    if (!rowMap.has(r)) rowMap.set(r, [])
    const isNum = /^-?\d+(?:\.\d+)?$/.test(String(val))
    rowMap.get(r).push(isNum ? `<c r="${ref}"><v>${val}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${val}</t></is></c>`)
  }
  const sheetData = [...rowMap.entries()].sort((a, b) => a[0] - b[0]).map(([r, cs]) => `<row r="${r}">${cs.join('')}</row>`).join('')
  const pkg = {
    '[Content_Types].xml': Buffer.from('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>'),
    'xl/workbook.xml': Buffer.from('<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': Buffer.from('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetData}</sheetData></worksheet>`),
  }
  fs.writeFileSync(filePath, zipSync(pkg))
}

function makeMinimalPptx(filePath) {
  const pkg = {
    '[Content_Types].xml': Buffer.from('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>'),
    'ppt/slides/slide1.xml': Buffer.from('<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Protocol: {{PRO</a:t></a:r><a:r><a:t>TOCOL_ID}}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'),
  }
  fs.writeFileSync(filePath, zipSync(pkg))
}

test('Word Track Changes redlines and margin comments produce valid OOXML with verified backup', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-redline-'))
  const doc = path.join(tmp, 'protocol.docx')
  await createWord(doc, '# Clinical Protocol\n\nParticipants will wear the sensor for 7 days.\n\nExclusion criteria include arrhythmia.\n')

  const red = applyDocxRedlines(doc, [{ find: '7 days', replace: '14 days' }], { author: 'Dr. Decker' })
  assert.equal(red.verified, true)
  assert.equal(red.redlines, 1)
  assert.ok(fs.existsSync(red.backup))

  const com = addDocxComments(doc, [{ anchor: 'arrhythmia', text: 'Clarify atrial fibrillation threshold in IRB amendment.' }], { author: 'Dr. Decker', initials: 'SD' })
  assert.equal(com.verified, true)
  assert.equal(com.comments.length, 1)

  const ann = readDocxAnnotations(doc)
  assert.equal(ann.deletions[0].text, '7 days')
  assert.equal(ann.insertions[0].text, '14 days')
  assert.equal(ann.comments[0].author, 'Dr. Decker')
  assert.match(ann.comments[0].text, /IRB amendment/)

  const zip = unzipSync(fs.readFileSync(doc))
  assert.ok(zip['word/comments.xml'])
  assert.match(Buffer.from(zip['[Content_Types].xml']).toString('utf8'), /\/word\/comments\.xml/)
  assert.match(Buffer.from(zip['word/_rels/document.xml.rels']).toString('utf8'), /relationships\/comments/)

  fs.rmSync(tmp, { recursive: true, force: true })
})

test('Workbench diff, revert-to-backup, editable XLSX cells, and deterministic table summary stats work end-to-end', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-wb2-'))
  const script = path.join(tmp, 'sim.py')
  fs.writeFileSync(script, 'x = 1\ny = 2\nprint(x + y)\n', 'utf8')
  Workbench.saveWorkbenchFile([tmp], script, 'x = 1\ny = 10\nprint(x * y)\n')

  const diff = Workbench.getFileDiff([tmp], script)
  assert.equal(diff.hasBackup, true)
  assert.ok(diff.added >= 2 && diff.removed >= 2)

  const rev = Workbench.revertFileToBackup([tmp], script)
  assert.equal(rev.reverted, true)
  assert.equal(rev.doc.content, 'x = 1\ny = 2\nprint(x + y)\n')

  const xlsx = path.join(tmp, 'cohort.xlsx')
  makeMinimalXlsx(xlsx, { A1: 'Group', B1: 'HR', A2: 'Control', B2: '68', A3: 'Exercise', B3: '112' })
  const saved = Workbench.saveXlsxEdits([tmp], xlsx, 0, [{ row: 1, col: 1, value: '72' }, { row: 2, col: 0, value: 'Trained' }])
  assert.equal(saved.saved, true)
  assert.equal(saved.doc.sheets[0].rows[1][1], '72')
  assert.equal(saved.doc.sheets[0].rows[2][0], 'Trained')

  const stats = Workbench.summarizeTable(['Group', 'HR'], [['Control', '72'], ['Trained', '112'], ['Control', '68']])
  assert.equal(stats.rowCount, 3)
  assert.equal(stats.columns[0].type, 'categorical')
  assert.equal(stats.columns[1].type, 'numeric')
  assert.equal(stats.columns[1].min, 68)
  assert.equal(stats.columns[1].max, 112)
  assert.equal(stats.columns[1].median, 72)

  fs.rmSync(tmp, { recursive: true, force: true })
})

test('TemplateLibrary populates XLSX and split-run PPTX templates with formatting intact', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-tpl2-'))
  const lib = new TemplateLibrary(path.join(tmp, 'lib'))

  const xlsxSrc = path.join(tmp, 'tracker.xlsx')
  makeMinimalXlsx(xlsxSrc)
  const xt = lib.importFile(xlsxSrc, { name: 'Clinical Tracker', category: 'clinical' })
  assert.deepEqual(xt.metadata.placeholders, ['STUDY_NAME'])
  const xOut = path.join(tmp, 'filled.xlsx')
  const xRes = lib.populate(xt.id, xOut, { STUDY_NAME: 'WEAR-2026' })
  assert.equal(xRes.verified, true)
  assert.equal(Workbench.parseXlsx(fs.readFileSync(xOut)).sheets[0].rows[1][0], 'WEAR-2026')

  const pptxSrc = path.join(tmp, 'deck.pptx')
  makeMinimalPptx(pptxSrc)
  const pt = lib.importFile(pptxSrc, { name: 'Executive Deck', category: 'clinical' })
  assert.deepEqual(pt.metadata.placeholders, ['PROTOCOL_ID'])
  const pOut = path.join(tmp, 'filled.pptx')
  const pRes = lib.populate(pt.id, pOut, { PROTOCOL_ID: 'PROTO-042' })
  assert.equal(pRes.verified, true)
  assert.equal(Workbench.parsePptxSlides(fs.readFileSync(pOut), pOut)[0].title, 'Protocol: PROTO-042')

  fs.rmSync(tmp, { recursive: true, force: true })
})
