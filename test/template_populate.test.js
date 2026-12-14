const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { unzipSync, zipSync } = require('fflate')
const { createWord } = require('../src/word')
const { extractDocxPlaceholders, verifyDocxPlaceholders } = require('../src/docx_edit')
const { TemplateLibrary } = require('../src/templates')
const { makeTools } = require('../src/localtools')

test('DOCX placeholder discovery finds placeholders across split runs and populates cleanly with formatting intact', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-tpl-pop-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const source = path.join(dir, 'irb-consent-template.docx')
  await createWord(source, '# {{STUDY_TITLE}}\n\nPrincipal Investigator: **{{PI_NAME}}**\n\n| Site | Duration |\n| - | - |\n| {{SITE_NAME}} | {{DURATION}} |')

  // Split one placeholder across multiple Word runs to verify run-spanning discovery & replacement.
  const files = unzipSync(fs.readFileSync(source))
  let docXml = Buffer.from(files['word/document.xml']).toString('utf8')
  docXml = docXml.replace('{{PI_NAME}}', '{{PI_</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>NAME}}')
  files['word/document.xml'] = Buffer.from(docXml, 'utf8')
  fs.writeFileSync(source, zipSync(files, { level: 6 }))

  const discovered = extractDocxPlaceholders(source)
  assert.deepEqual(discovered.keys.sort(), ['DURATION', 'PI_NAME', 'SITE_NAME', 'STUDY_TITLE'])

  const lib = new TemplateLibrary(path.join(dir, 'library'))
  const imported = lib.importFile(source, {
    id: 'irb-consent',
    name: 'IRB Consent',
    category: 'clinical',
    requiredFields: ['STUDY_TITLE', 'PI_NAME'],
  })
  assert.deepEqual(imported.metadata.placeholders.sort(), ['DURATION', 'PI_NAME', 'SITE_NAME', 'STUDY_TITLE'])

  // Missing required field fails and leaves no partial file behind.
  const outFail = path.join(dir, 'failed.docx')
  assert.throws(() => lib.populate('irb-consent', outFail, { STUDY_TITLE: 'Wearable Validation', PI_NAME: '   ', SITE_NAME: 'Lab A', DURATION: '4 weeks' }), /Missing required/)
  assert.equal(fs.existsSync(outFail), false)

  // Missing non-required placeholder fails when allowPartial is false.
  assert.throws(() => lib.populate('irb-consent', outFail, { STUDY_TITLE: 'Wearable Validation', PI_NAME: 'Dr. Rivera' }), /Missing values/)
  assert.equal(fs.existsSync(outFail), false)

  // Complete population succeeds, preserves bold formatting and table, and passes post-check.
  const outOk = path.join(dir, 'consent-populated.docx')
  const result = lib.populate('irb-consent', outOk, {
    STUDY_TITLE: 'Wearable Heart Rate Study',
    PI_NAME: 'Dr. Jordan Rivera',
    SITE_NAME: 'Physiology Lab B',
    DURATION: '6 weeks',
  })
  assert.equal(result.verified, true)
  assert.deepEqual(result.remainingPlaceholders, [])
  assert.equal(verifyDocxPlaceholders(outOk).clean, true)
  const outXml = Buffer.from(unzipSync(fs.readFileSync(outOk))['word/document.xml']).toString('utf8')
  assert.match(outXml, /Wearable Heart Rate Study/)
  assert.match(outXml, /Dr\. Jordan Rivera/)
  assert.match(outXml, /<w:b\/>/)
  assert.match(outXml, /<w:tbl>/)
  // Original template blob remains unchanged.
  assert.equal(extractDocxPlaceholders(lib.get('irb-consent').path).keys.length, 4)
  // Refuses overwrite.
  assert.throws(() => lib.populate('irb-consent', outOk, { STUDY_TITLE: 'X', PI_NAME: 'Y', SITE_NAME: 'Z', DURATION: '1w' }), /overwrite/)
})

test('text and JSON template population validates syntax and leaves no unverified files on error', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-tpl-txt-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const mdSource = path.join(dir, 'syllabus.md')
  fs.writeFileSync(mdSource, '# {{COURSE_CODE}} — {{COURSE_TITLE}}\nInstructor: {{INSTRUCTOR}}\n', 'utf8')
  const jsonSource = path.join(dir, 'config.json')
  fs.writeFileSync(jsonSource, JSON.stringify({ study: '{{STUDY_ID}}', status: 'draft' }, null, 2), 'utf8')

  const lib = new TemplateLibrary(path.join(dir, 'lib'))
  lib.importFile(mdSource, { id: 'syllabus', name: 'Course Syllabus', category: 'education' })
  lib.importFile(jsonSource, { id: 'cfg', name: 'Study Config', category: 'clinical' })

  const updated = lib.updateMetadata('syllabus', { requiredFields: ['COURSE_CODE'], agents: ['educator'], description: 'Standard physiology syllabus' })
  assert.deepEqual(updated.metadata.requiredFields, ['COURSE_CODE'])
  assert.deepEqual(updated.metadata.agents, ['educator'])

  const outMd = path.join(dir, 'phys-301.md')
  const mdRes = lib.populate('syllabus', outMd, { COURSE_CODE: 'PHYS 301', COURSE_TITLE: 'Cardiopulmonary Physiology', INSTRUCTOR: 'Dr. Lee' })
  assert.equal(mdRes.verified, true)
  assert.match(fs.readFileSync(outMd, 'utf8'), /PHYS 301 — Cardiopulmonary Physiology/)

  // Invalid JSON result is rejected and cleaned up.
  const badJson = path.join(dir, 'bad.json')
  assert.throws(() => lib.populate('cfg', badJson, { STUDY_ID: 'broken"quote' }), /Populated JSON is invalid/)
  assert.equal(fs.existsSync(badJson), false)
})

test('scoped local tools list and populate templates within authorized workspace and project allowlist', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-tpl-tool-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const workspace = path.join(dir, 'workspace')
  fs.mkdirSync(workspace)
  const src1 = path.join(dir, 'consent.docx'), src2 = path.join(dir, 'other.md')
  await createWord(src1, '# Consent for {{STUDY}}')
  fs.writeFileSync(src2, 'Hello {{NAME}}', 'utf8')

  const lib = new TemplateLibrary(path.join(dir, 'lib'))
  lib.importFile(src1, { id: 't-consent', name: 'Consent', category: 'clinical' })
  lib.importFile(src2, { id: 't-other', name: 'Other', category: 'general' })

  const artifacts = []
  const tools = makeTools({
    root: workspace,
    level: { commands: [] },
    templateLibrary: lib,
    allowedTemplateIds: ['t-consent'],
    onFile: p => artifacts.push(p),
  })

  const listed = JSON.parse(await tools.call('list_templates', {}))
  assert.equal(listed.length, 1)
  assert.equal(listed[0].id, 't-consent')
  assert.deepEqual(listed[0].placeholders, ['STUDY'])

  // Unauthorized template blocked.
  assert.match(await tools.call('populate_template', { template_id: 't-other', path: 'out.md', values: { NAME: 'X' } }), /not authorized/)
  // Path escape blocked.
  assert.match(await tools.call('populate_template', { template_id: 't-consent', path: '../escape.docx', values: { STUDY: 'X' } }), /outside the folders/)

  // Valid population succeeds and deduplicates identical calls.
  const callArgs = { template_id: 't-consent', path: 'study-consent.docx', values: { STUDY: 'VO2 Max Trial' } }
  const first = await tools.call('populate_template', callArgs)
  const second = await tools.call('populate_template', callArgs)
  assert.equal(second, first)
  const parsed = JSON.parse(first)
  assert.equal(parsed.verified, true)
  assert.equal(artifacts.length, 1)
  assert.equal(fs.existsSync(path.join(workspace, 'study-consent.docx')), true)
})
