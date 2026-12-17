const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { makeTools } = require('../src/localtools')
const { createWord } = require('../src/word')
const { editDocx } = require('../src/docx_edit')

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-tools-'))
  const root = path.join(base, 'workspace'), outside = path.join(base, 'private')
  fs.mkdirSync(root); fs.mkdirSync(outside)
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  return { root, outside }
}

test('filesystem tools stay in the explicitly authorized folder', async t => {
  const { root, outside } = fixture(t)
  fs.writeFileSync(path.join(root, 'notes.txt'), 'safe text')
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'private marker')
  const tools = makeTools({ root, level: { commands: [] } })
  assert.match(await tools.call('read_file', { path: 'notes.txt' }), /safe text/)
  assert.match(await tools.call('read_file', { path: '../private/secret.txt' }), /outside the folders/)
  assert.match(await tools.call('write_file', { path: '../private/new.txt', content: 'no' }), /outside the folders/)
  assert.equal(fs.existsSync(path.join(outside, 'new.txt')), false)
})

test('duplicate identical side-effecting tool calls share one verified execution', async t => {
  const { root } = fixture(t), artifacts = []
  const tools = makeTools({ root, level: { commands: [] }, onFile: file => artifacts.push(file) })
  const args = { path: 'once.txt', content: 'one execution' }
  const first = await tools.call('write_file', args)
  const second = await tools.call('write_file', args)
  assert.equal(second, first)
  assert.equal(fs.readFileSync(path.join(root, 'once.txt'), 'utf8'), 'one execution')
  assert.deepEqual(artifacts, [path.join(root, 'once.txt')])
})

test('recursive search skips symlinked files and directories', async t => {
  const { root, outside } = fixture(t)
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'private marker')
  let linked = true
  try {
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'linked-file.txt'), 'file')
    fs.symlinkSync(outside, path.join(root, 'linked-dir'), 'junction')
  } catch {
    linked = false // Windows may disallow symlink creation without Developer Mode/elevation.
  }
  if (!linked) return t.skip('This Windows account cannot create symlinks')
  const tools = makeTools({ root, level: { commands: [] } })
  assert.equal(await tools.call('search_files', { pattern: 'private marker' }), 'No matches.')
  assert.match(await tools.call('read_file', { path: 'linked-file.txt' }), /outside the allowed folders/)
})

test('tool definitions and permission checks agree', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-tools-'))
  try {
    const safe = makeTools({ root, level: { commands: [] } })
    assert.equal(safe.defs.some(d => d.function.name === 'run_command'), false)
    assert.match(await safe.call('run_command', { command: 'whoami' }), /Unknown tool/)
    const limited = makeTools({ root, level: { commands: ['node'] } })
    assert.match(await limited.call('run_command', { command: 'python -V' }), /isn't allowed/)
    assert.match(await safe.call('unknown_tool', {}), /Unknown tool/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('multiple enabled skills expose a provider-independent bounded resource tool', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-tools-skills-'))
  try {
    const tools = makeTools({ root, level: { commands: [] }, skillReaders: [
      { id: 'consent-1', name: 'irb-consent', read: async rel => `consent:${rel}` },
      { id: 'writer-2', name: 'scientific-writer', read: async rel => `writer:${rel}` },
    ] })
    const definition = tools.defs.find(d => d.function.name === 'read_skill_resource').function.parameters
    assert.deepEqual(definition.required, ['skill', 'path'])
    assert.equal(await tools.call('read_skill_resource', { skill: 'irb-consent', path: 'references/rules.md' }), 'consent:references/rules.md')
    assert.equal(await tools.call('read_skill_resource', { skill: 'writer-2', path: 'references/style.md' }), 'writer:references/style.md')
    assert.match(await tools.call('read_skill_resource', { skill: 'missing', path: 'x' }), /Choose an available enabled skill/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('Word template population is exposed as a scoped tool and reports its backup artifact', async t => {
  const { root } = fixture(t), file = path.join(root, 'template.docx'), artifacts = []
  await createWord(file, '# Consent\n\nParticipant: [NAME]')
  const tools = makeTools({ root, level: { commands: [] }, editWord: editDocx, onFile: p => artifacts.push(p) })
  const schema = tools.defs.find(x => x.function.name === 'edit_word_document').function.parameters
  assert.deepEqual(schema.required, ['path', 'replacements'])
  const result = await tools.call('edit_word_document', { path: 'template.docx', replacements: [{ find: '[NAME]', replace: 'Synthetic Participant' }] })
  assert.match(result, /verified backup/)
  assert.equal(artifacts.length, 2)
  assert.equal(artifacts[1], file)
  assert.equal(artifacts[0], fs.readdirSync(root).map(name => path.join(root, name)).find(p => p.endsWith('.bak')))
  assert.equal(fs.readFileSync(artifacts[0]).subarray(0, 2).toString(), 'PK')
  assert.equal(artifacts[1], file)
})

test('structural Word edits are an authorized scoped tool and verify inserted headings/tables', async t => {
  const { root } = fixture(t), file = path.join(root, 'study.docx'), artifacts = []
  await createWord(file, '# Study\n\nStudy overview')
  const tools = makeTools({ root, level: { commands: [] }, editWordStructure: require('../src/docx_edit').editDocxStructure, onFile: p => artifacts.push(p) })
  const result = await tools.call('edit_word_structure', { path: 'study.docx', operations: [
    { type: 'insertHeading', anchor: 'Study overview', text: 'Data collection', level: 2 },
    { type: 'insertTable', anchor: 'Data collection', rows: [['Measure', 'Window'], ['Pulse', '45 min']] },
  ] })
  assert.match(result, /2 structural operation\(s\) verified/)
  assert.equal(artifacts.length, 2)
  assert.equal(fs.existsSync(file), true)
})

test('text edits use verified backups and replacement requires explicit overwrite', async t => {
  const { root } = fixture(t)
  const tools = makeTools({ root, level: { commands: [] } })
  await tools.call('write_file', { path: 'report.md', content: 'first version' })
  assert.match(await tools.call('write_file', { path: 'report.md', content: 'replacement' }), /already exists/)
  const replaced = await tools.call('write_file', { path: 'report.md', content: 'replacement', overwrite: true })
  assert.match(replaced, /backup:/)
  assert.equal(fs.readFileSync(path.join(root, 'report.md'), 'utf8'), 'replacement')
  const backupDir = path.join(root, '.quorum-backups')
  assert.equal(fs.readFileSync(path.join(backupDir, fs.readdirSync(backupDir)[0]), 'utf8'), 'first version')
  assert.match(await tools.call('edit_file', { path: 'report.md', old_text: 'replacement', new_text: 'edited' }), /backup:/)
  assert.equal(fs.readFileSync(path.join(root, 'report.md'), 'utf8'), 'edited')
  assert.doesNotMatch(await tools.call('list_files', {}), /\.quorum-backups/)
})

test('research horizon tools are gated on web access and local-only privacy policy', async t => {
  const { root } = fixture(t)
  const offline = makeTools({ root, level: { commands: [] }, web: false })
  assert.equal(offline.defs.some(d => d.function.name === 'search_research_horizon'), false)
  assert.equal(offline.defs.some(d => d.function.name === 'search_openalex'), false)
  assert.equal(offline.defs.some(d => d.function.name === 'search_preprints'), false)

  const online = makeTools({ root, level: { commands: [] }, web: true, privacyPolicy: 'local-only' })
  assert.equal(online.defs.some(d => d.function.name === 'search_research_horizon'), true)
  assert.equal(online.defs.some(d => d.function.name === 'search_openalex'), true)
  assert.equal(online.defs.some(d => d.function.name === 'search_preprints'), true)
  assert.match(await online.call('search_research_horizon', { topic: 'wearable SpO2', timeframe: '30d' }), /local-only privacy/i)
  assert.match(await online.call('search_openalex', { query: 'wearable SpO2' }), /local-only privacy/i)
  assert.match(await online.call('search_preprints', { query: 'wearable SpO2' }), /local-only privacy/i)
})
