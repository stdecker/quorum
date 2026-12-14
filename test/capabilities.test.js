const { test } = require('node:test')
const assert = require('node:assert/strict')
const { modelCapabilities, rankModels, scriptRuntimes } = require('../src/capabilities')

const skill = { files: ['SKILL.md', 'references/rules.md', 'scripts/check.py', 'scripts/summary.R'] }

test('capability registry detects script runtimes and honors provider permissions', () => {
  assert.deepEqual(scriptRuntimes(skill), ['python', 'Rscript'])
  assert.equal(modelCapabilities({ id: 'local', kind: 'ollama', tools: true }, { folderAccess: true, permission: { commands: ['python'] }, skill }).canRunSkillScripts, false)
  const claude = modelCapabilities({ id: 'claude', kind: 'claude' }, { folderAccess: true, permission: { commands: ['python', 'Rscript'] }, skill })
  assert.equal(claude.canRunSkillScripts, true)
  const gemini = modelCapabilities({ id: 'gemini', kind: 'gemini' }, { folderAccess: true, permission: { commands: ['python', 'Rscript'] }, skill })
  assert.equal(gemini.canRunSkillScripts, false)
  assert.equal(modelCapabilities({ id: 'gemini', kind: 'gemini' }, { folderAccess: true, permission: { full: true }, skill }).canRunSkillScripts, true)
  const codex = modelCapabilities({ id: 'codex', kind: 'codex' }, { folderAccess: true, permission: { commands: ['python'] }, skill })
  assert.equal(codex.canRunSkillScripts, true)
  assert.ok(codex.limitations.length)
  assert.equal(modelCapabilities({ id: 'claude', kind: 'claude' }, { folderAccess: true, permission: { commands: ['python', 'Rscript'] }, skill, availableRuntimes: ['python'] }).canRunSkillScripts, false)
})

test('cost order prefers a compatible local tool model over cloud models', () => {
  const models = [
    { id: 'claude', kind: 'claude' },
    { id: 'ollama', kind: 'ollama', tools: true },
    { id: 'gemini', kind: 'gemini' },
  ]
  const ranked = rankModels(models, { skill, scripts: true, workspaceRead: true, folderAccess: true, permission: { commands: ['python', 'Rscript'] } })
  assert.deepEqual(ranked.map(x => x.model.id), ['ollama', 'claude'])
})
