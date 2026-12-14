const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { AGENTS, getAgent, listAgents, agentForSkill, buildAgentSystemPrompt, validateAgentOutput, AgentRegistry } = require('../src/agents')

test('built-in agents define provider-independent contracts with review and permission metadata', () => {
  assert.ok(AGENTS.length >= 14)
  for (const agent of AGENTS) {
    assert.ok(agent.id && agent.name && agent.role)
    assert.ok(['local-small', 'local-strong', 'cloud'].includes(agent.preferredTier))
    assert.ok(Array.isArray(agent.allowedTools))
    assert.ok(Array.isArray(agent.ioContract.validationChecks))
    // Provider-independent: no hardcoded vendor model IDs on agent definitions.
    assert.equal('modelId' in agent, false)
  }
  const reg = getAgent('regulatory-documentation')
  assert.equal(reg.reviewPolicy.riskLevel, 'critical')
  assert.equal(reg.reviewPolicy.humanApprovalRequired, true)
  assert.equal(reg.reviewPolicy.independentReview, true)
  const bio = getAgent('biostatistician')
  assert.equal(bio.permissions.requiresCommandExecution, true)
  assert.equal(bio.permissions.minimumLevel, 'figures')
  assert.equal(agentForSkill({ name: 'irb-consent' }).id, 'regulatory-documentation')
})

test('agent output validation catches unresolved placeholders and uncomputed statistical claims', () => {
  const doc = getAgent('document-specialist')
  const badDoc = validateAgentOutput(doc, { text: 'Study title: {{STUDY_TITLE}}' })
  assert.equal(badDoc.passed, false)
  assert.match(badDoc.issues[0], /unresolved/)

  const bio = getAgent('biostatistician')
  const uncomputed = validateAgentOutput(bio, { text: 'Paired t-test showed t = 3.45, p = 0.002.', tools: [] })
  assert.equal(uncomputed.passed, false)
  assert.match(uncomputed.issues[0], /without an executed computation/)
  assert.equal(uncomputed.humanApprovalRequired, true)

  const computed = validateAgentOutput(bio, { text: 'Paired t-test showed t = 3.45, p = 0.002.', tools: ['Ran scientific script stats.py'] })
  assert.equal(computed.passed, true)
})

test('AgentRegistry persists sanitized overrides and applies project scoping', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-agents-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const registry = new AgentRegistry(dir)
  const updated = registry.saveOverride('educator', {
    preferredTier: 'local-small',
    defaultBudget: { maxCalls: 3, maxCloudCalls: 0 },
    templates: ['syllabus-v1'],
    escalationPolicy: { allowCloud: false },
  })
  assert.equal(updated.preferredTier, 'local-small')
  assert.equal(updated.defaultBudget.maxCloudCalls, 0)
  assert.deepEqual(updated.templates, ['syllabus-v1'])
  assert.equal(updated.escalationPolicy.allowCloud, false)

  // Reload from disk in a fresh registry instance.
  const reloaded = new AgentRegistry(dir)
  assert.equal(reloaded.get('educator').preferredTier, 'local-small')
  const projectScoped = reloaded.list({ agents: ['educator', 'assessment-specialist'], agentOverrides: { educator: { preferredTier: 'local-strong' } } })
  assert.equal(projectScoped.length, 2)
  assert.equal(projectScoped.find(a => a.id === 'educator').preferredTier, 'local-strong')

  const prompt = buildAgentSystemPrompt(reloaded.get('assessment-specialist'))
  assert.match(prompt, /Assessment specialist/)
  assert.match(prompt, /Human review requirement/)

  reloaded.resetOverride('educator')
  assert.equal(reloaded.get('educator').preferredTier, 'local-strong')
})
