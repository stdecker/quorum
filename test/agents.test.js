const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { AGENTS, AGENT_ALIASES, getAgent, listAgents, agentForSkill, buildAgentSystemPrompt, validateAgentOutput, AgentRegistry } = require('../src/agents')

test('built-in agents define streamlined 10-agent provider-independent roster with legacy aliases', () => {
  assert.equal(AGENTS.length, 10)
  const swe = getAgent('software-engineer')
  assert.equal(swe.name, 'Research software engineer')
  assert.equal(swe.permissions.requiresCommandExecution, true)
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

  const edu = getAgent('educator')
  assert.equal(edu.escalationPolicy.allowCloud, false)
  assert.equal(edu.reviewPolicy.humanApprovalRequired, true)

  // Legacy aliases stay backwards-compatible.
  assert.equal(Object.keys(AGENT_ALIASES).length, 6)
  assert.equal(getAgent('data-scientist').id, 'biostatistician')
  assert.equal(getAgent('scientific-programmer').id, 'biostatistician')
  assert.equal(getAgent('quality-reviewer').id, 'scientific-reviewer')
  assert.equal(getAgent('grant-compliance').id, 'scientific-reviewer')
  assert.equal(getAgent('document-specialist').id, 'scientific-writer')
  assert.equal(getAgent('assessment-specialist').id, 'educator')

  assert.equal(agentForSkill({ name: 'irb-consent' }).id, 'regulatory-documentation')
  assert.equal(agentForSkill({ name: 'respirometry' }).id, 'biostatistician')
  assert.equal(agentForSkill({ name: 'nih-grant-check' }).id, 'scientific-reviewer')
})

test('agent output validation catches unresolved placeholders and uncomputed statistical claims', () => {
  const writer = getAgent('scientific-writer')
  const badDoc = validateAgentOutput(writer, { text: 'Study title: {{STUDY_TITLE}}' })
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

test('AgentRegistry persists sanitized overrides and applies project scoping including legacy alias IDs', t => {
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

  const reloaded = new AgentRegistry(dir)
  assert.equal(reloaded.get('educator').preferredTier, 'local-small')
  const projectScoped = reloaded.list({ agents: ['assessment-specialist', 'clinical-development'], agentOverrides: { educator: { preferredTier: 'local-strong' } } })
  assert.equal(projectScoped.length, 2)
  assert.equal(projectScoped.find(a => a.id === 'educator').preferredTier, 'local-strong')

  const prompt = buildAgentSystemPrompt(reloaded.get('assessment-specialist'))
  assert.match(prompt, /Physiology educator & grader/)
  assert.match(prompt, /Human review requirement/)

  reloaded.resetOverride('educator')
  assert.equal(reloaded.get('educator').preferredTier, 'local-strong')
})
