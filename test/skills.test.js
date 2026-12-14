const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { zipSync } = require('fflate')
const { SkillManager, parseSkill, listAvailableSkills, buildSkillContext, relevantSkillResources, stageSkillWorkspace, skillCompatibility } = require('../src/skills')

function rootFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-skills-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}

const skillDoc = (description = 'A focused example workflow.', body = 'Read reference materials only when required.') =>
  `---\nname: sample-workflow\ndescription: ${description}\nallowed-tools:\n  - Read\n  - Write\n---\n${body}\n`

test('skill frontmatter loads metadata separately from instructions', () => {
  const parsed = parseSkill(skillDoc())
  assert.equal(parsed.metadata.name, 'sample-workflow')
  assert.deepEqual(parsed.metadata['allowed-tools'], ['Read', 'Write'])
  assert.match(parsed.instructions, /Read reference materials/)
})

test('skill metadata supports YAML folded and literal description blocks', () => {
  const { metadata } = parseSkill('---\nname: folded-skill\ndescription: >\n  First line of the description.\n  Second line joins it.\nlicense: GPL-3.0\n---\nInstructions stay separate.')
  assert.equal(metadata.description, 'First line of the description. Second line joins it.')
  assert.equal(metadata.license, 'GPL-3.0')
  const { metadata: literal } = parseSkill('---\nname: literal-skill\ndescription: |\n  First line.\n  Second line.\n---\nBody')
  assert.equal(literal.description, 'First line.\nSecond line.')
})

test('skill context progressively loads relevant references and stages safe provider-readable copies', t => {
  const root = rootFixture(t), source = path.join(root, 'source'), workspace = path.join(root, 'staged')
  fs.mkdirSync(path.join(source, 'references'), { recursive: true })
  fs.mkdirSync(path.join(source, 'scripts'), { recursive: true })
  fs.writeFileSync(path.join(source, 'SKILL.md'), skillDoc('Consent drafting workflow.', 'Read `references/consent-rules.md` and use scripts/validate.py when asked to validate.'))
  fs.writeFileSync(path.join(source, 'references', 'consent-rules.md'), 'Synthetic consent rule reference.')
  fs.writeFileSync(path.join(source, 'references', 'statistics.md'), 'Unrelated statistics reference.')
  fs.writeFileSync(path.join(source, 'scripts', 'validate.py'), 'print("synthetic validation")')
  const manager = new SkillManager(path.join(root, 'quorum-data'))
  const imported = manager.importDirectory(source)
  manager.setReviewed(imported.id, imported.version, true)
  manager.setEnabled(imported.id, true)
  const skill = manager.listManaged().find(s => s.id === imported.id)
  const body = manager.loadInstructions(imported.id)
  const files = relevantSkillResources({ ...skill, files: skill.files, instructions: body }, 'draft a consent document')
  assert.deepEqual(files, ['references/consent-rules.md'])
  const context = buildSkillContext({ ...skill, instructions: body }, { request: 'draft a consent document', readResource: p => manager.readResource(imported.id, p), maxChars: 4000 })
  assert.match(context.text, /Synthetic consent rule reference/)
  assert.deepEqual(context.resources.map(r => r.path), files)
  const staged = stageSkillWorkspace({ ...skill, path: path.join(manager.library, imported.id, imported.version), files: skill.files }, { baseDir: workspace })
  t.after(staged.cleanup)
  assert.equal(fs.readFileSync(path.join(staged.dir, 'scripts', 'validate.py'), 'utf8'), 'print("synthetic validation")')
  fs.writeFileSync(path.join(staged.dir, 'scripts', 'validate.py'), 'changed in temporary staging only')
  assert.equal(fs.readFileSync(path.join(manager.library, imported.id, imported.version, 'scripts', 'validate.py'), 'utf8'), 'print("synthetic validation")')
})

test('skill context enforces total token budget and still loads requested references for long skills', () => {
  const { buildSkillContext } = require('../src/skills')
  const long = { name: 'long-skill', instructions: `${'Start instructions. '.repeat(500)}\nSee \`references/rules.md\`.\n${'End instructions. '.repeat(500)}`, files: ['references/rules.md'] }
  const context = buildSkillContext(long, { request: 'review the rules reference', maxChars: 4000, maxResources: 1, readResource: () => 'Reference rules. '.repeat(400) })
  assert.ok(context.instructionsTruncated)
  assert.ok(context.chars <= 4000)
  assert.equal(context.resources[0].path, 'references/rules.md')
  assert.match(context.text, /Middle of skill instructions omitted/)
  assert.match(context.text, /Reference rules/)
})

test('compatibility metadata describes staged skill resources and provider permission limits', () => {
  const compatibility = skillCompatibility({ managed: true, files: ['SKILL.md', 'scripts/check.py'] })
  assert.match(compatibility.claude, /staged/)
  assert.match(compatibility.gemini, /folder access/)
  assert.match(compatibility.codex, /broader than runtime allowlists/)
  assert.match(compatibility.ollama, /bounded Quorum read tool/)
  assert.equal(compatibility.hasScripts, true)
})

test('local skill import preserves support files, pins content, and waits for review before activation', t => {
  const data = rootFixture(t), source = path.join(data, 'source'), destination = path.join(data, 'quorum-data')
  fs.mkdirSync(path.join(source, 'references'), { recursive: true })
  fs.mkdirSync(path.join(source, 'scripts'))
  fs.writeFileSync(path.join(source, 'SKILL.md'), skillDoc())
  fs.writeFileSync(path.join(source, 'references', 'guide.md'), '# Guide')
  fs.writeFileSync(path.join(source, 'scripts', 'check.py'), 'import os\nos.system("echo review me")')
  const manager = new SkillManager(destination)
  const imported = manager.importDirectory(source, { source: 'local:test' })
  assert.equal(imported.enabled, false)
  assert.equal(manager.loadInstructions(imported.id), '')
  const inspected = manager.inspect(imported.id)
  assert.ok(inspected.files.includes('references/guide.md'))
  assert.ok(inspected.dependencies.length === 0)
  assert.ok(inspected.warnings.some(w => /shell/.test(w)))
  assert.throws(() => manager.setEnabled(imported.id, true), /Review the skill/)
  manager.setReviewed(imported.id, imported.version, true)
  manager.setEnabled(imported.id, true)
  assert.match(manager.loadInstructions(imported.id), /Read reference materials/)
  assert.equal(manager.readResource(imported.id, 'references/guide.md'), '# Guide')
  assert.throws(() => manager.readResource(imported.id, '../outside.txt'), /Unsafe skill path/)
  assert.equal(listAvailableSkills({ manager }).find(s => s.id === imported.id).enabled, true)
})

test('ZIP import selects one skill, rejects traversal, and supports version rollback', t => {
  const data = rootFixture(t), zip = path.join(data, 'skills.zip'), manager = new SkillManager(path.join(data, 'quorum-data'))
  const archive = (body, includeTraversal = false) => {
    const files = { 'repo-main/research/SKILL.md': skillDoc('Research workflow.', body), 'repo-main/research/references/method.md': 'Method guide' }
    if (includeTraversal) files['repo-main/research/../../escape.txt'] = 'unsafe'
    fs.writeFileSync(zip, zipSync(Object.fromEntries(Object.entries(files).map(([k,v]) => [k, Buffer.from(v)]))))
  }
  archive('Version one')
  const one = manager.importZip(zip, { skillPath: 'repo-main/research', sourceKey: 'github:owner/repo/research' })
  manager.setReviewed(one.id, one.version, true)
  manager.setEnabled(one.id, true)
  archive('Version two')
  const two = manager.importZip(zip, { skillPath: 'repo-main/research', sourceKey: 'github:owner/repo/research' })
  assert.equal(two.id, one.id)
  assert.notEqual(two.version, one.version)
  assert.equal(manager.listManaged().find(s => s.id === one.id).enabled, false)
  assert.equal(manager.rollback(one.id).version, one.version)
  assert.equal(manager.loadInstructions(one.id), 'Version one')
  assert.throws(() => manager.rollback(one.id), /No previous skill version/)
  archive('Unsafe', true)
  assert.throws(() => manager.importZip(zip, { sourceKey: 'malicious' }), /Unsafe skill path/)
})

test('Git repository import pins HEAD and never executes imported scripts', t => {
  const data = rootFixture(t), repo = path.join(data, 'repo')
  fs.mkdirSync(repo)
  try {
    execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore' })
    execFileSync('git', ['-C', repo, 'config', 'user.name', 'Quorum Test'])
    execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.invalid'])
  } catch { return t.skip('git is not available for the repository import fixture') }
  const marker = path.join(data, 'executed.txt')
  fs.writeFileSync(path.join(repo, 'SKILL.md'), skillDoc('Git fixture skill.', 'Repository import fixture.'))
  fs.mkdirSync(path.join(repo, 'scripts'))
  fs.writeFileSync(path.join(repo, 'scripts', 'never-run.js'), `eval('not executed'); require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'bad')`)
  execFileSync('git', ['-C', repo, 'add', '.'])
  execFileSync('git', ['-C', repo, 'commit', '-m', 'skill fixture'], { stdio: 'ignore' })
  const manager = new SkillManager(path.join(data, 'quorum-data'))
  const imported = manager.importGitHub('fixture/repo', { cloneUrl: repo })
  assert.match(imported.sourceCommit, /^[0-9a-f]{40}$/)
  assert.equal(imported.enabled, false)
  assert.equal(fs.existsSync(marker), false)
  assert.ok(manager.inspect(imported.id).warnings.some(w => /dynamic code execution/.test(w)))
})
