const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { AGENTS, AGENT_ALIASES, getAgent, listAgents, agentForSkill, buildAgentSystemPrompt, validateAgentOutput, AgentRegistry } = require('../src/agents')

test('built-in agents define streamlined 12-agent provider-independent roster with legacy aliases', () => {
  assert.equal(AGENTS.length, 12)
  const swe = getAgent('software-engineer')
  assert.equal(swe.name, 'Research software engineer')
  assert.equal(swe.permissions.requiresCommandExecution, true)
  const horizon = getAgent('research-horizon')
  assert.equal(horizon.name, 'Research horizon scout')
  assert.equal(horizon.reviewPolicy.riskLevel, 'low')
  assert.equal(horizon.reviewPolicy.independentReview, false)
  assert.ok(horizon.allowedTools.includes('search_research_horizon'))
  assert.ok(horizon.allowedTools.includes('search_pubmed'))
  assert.ok(horizon.allowedTools.includes('search_openalex'))
  assert.ok(horizon.allowedTools.includes('search_preprints'))
  assert.ok(horizon.allowedTools.includes('search_clinical_trials'))
  assert.ok(horizon.allowedTools.includes('verify_citations'))
  assert.ok(horizon.allowedTools.includes('search_library'))
  const lit = getAgent('literature-researcher')
  assert.ok(lit.allowedTools.includes('search_research_horizon'))
  assert.ok(lit.allowedTools.includes('search_pubmed'))
  assert.ok(lit.allowedTools.includes('verify_citations'))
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

  const grader = getAgent('grader')
  assert.equal(grader.escalationPolicy.allowCloud, false)
  assert.equal(grader.reviewPolicy.humanApprovalRequired, true)
  assert.equal(grader.defaultBudget.maxCloudCalls, 0)

  const courseDev = getAgent('course-developer')
  assert.equal(courseDev.escalationPolicy.allowCloud, true)
  assert.equal(courseDev.permissions.requiresCommandExecution, true)

  // Legacy aliases stay backwards-compatible.
  assert.equal(Object.keys(AGENT_ALIASES).length, 7)
  assert.equal(getAgent('data-scientist').id, 'biostatistician')
  assert.equal(getAgent('scientific-programmer').id, 'biostatistician')
  assert.equal(getAgent('quality-reviewer').id, 'scientific-reviewer')
  assert.equal(getAgent('grant-compliance').id, 'scientific-reviewer')
  assert.equal(getAgent('document-specialist').id, 'scientific-writer')
  assert.equal(getAgent('educator').id, 'course-developer')
  assert.equal(getAgent('assessment-specialist').id, 'grader')

  assert.equal(agentForSkill({ name: 'irb-consent' }).id, 'regulatory-documentation')
  assert.equal(agentForSkill({ name: 'respirometry' }).id, 'biostatistician')
  assert.equal(agentForSkill({ name: 'nih-grant-check' }).id, 'scientific-reviewer')
  assert.equal(agentForSkill({ name: 'research-horizon' }).id, 'research-horizon')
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

  const horizon = getAgent('research-horizon')
  const untraceable = validateAgentOutput(horizon, { text: 'Recent wearable blood pressure research made major progress over the past month across multiple cohorts with improved calibration accuracy and stronger nocturnal tracking performance across diverse clinical populations, demonstrating clinically meaningful reductions in drift without requiring cuff re-calibration.' })
  assert.equal(untraceable.passed, false)
  assert.match(untraceable.issues[0], /traceable DOI, PMID, or NCT/)

  const traceable = validateAgentOutput(horizon, { text: 'Recent wearable blood pressure validation showed improved calibration accuracy across n=140 adults (PMID: 40112233; DOI: 10.1000/wearable.2026) alongside newly updated trial NCT06123456.' })
  assert.equal(traceable.passed, true)
})

test('AgentRegistry persists sanitized overrides and applies project scoping including legacy alias IDs', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-agents-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const registry = new AgentRegistry(dir)
  const updated = registry.saveOverride('grader', {
    preferredTier: 'local-small',
    defaultBudget: { maxCalls: 3, maxCloudCalls: 0 },
    templates: ['rubric-v1'],
    escalationPolicy: { allowCloud: false },
  })
  assert.equal(updated.preferredTier, 'local-small')
  assert.equal(updated.defaultBudget.maxCloudCalls, 0)
  assert.deepEqual(updated.templates, ['rubric-v1'])
  assert.equal(updated.escalationPolicy.allowCloud, false)

  const reloaded = new AgentRegistry(dir)
  assert.equal(reloaded.get('grader').preferredTier, 'local-small')
  const projectScoped = reloaded.list({ agents: ['assessment-specialist', 'clinical-development'], agentOverrides: { grader: { preferredTier: 'local-strong' } } })
  assert.equal(projectScoped.length, 2)
  assert.equal(projectScoped.find(a => a.id === 'grader').preferredTier, 'local-strong')

  const prompt = buildAgentSystemPrompt(reloaded.get('assessment-specialist'))
  assert.match(prompt, /Student grading & FERPA review/)
  assert.match(prompt, /Human review requirement/)

  reloaded.resetOverride('grader')
  assert.equal(reloaded.get('grader').preferredTier, 'local-strong')
})
