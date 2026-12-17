const test = require('node:test')
const assert = require('node:assert/strict')
const { ResourceBudget, mergeBudgets, selectInitialResource, selectReviewer, selectMissionModel, shouldIndependentlyReview, createExecutionLedger } = require('../src/orchestration')
const { modelCapabilities } = require('../src/capabilities')
const { getAgent } = require('../src/agents')
const B = require('../src/backends')
const { stageSkillWorkspace } = require('../src/skills')
const { fastRoute, deterministicCheck } = require('../src/auto')

const local = { id: 'ollama:small', kind: 'ollama', tools: true }
const cloud = { id: 'claude-sonnet', kind: 'claude' }

test('deterministic or capable local routing avoids unnecessary cloud escalation', () => {
  assert.equal(selectInitialResource([cloud, local], { privacy: 'local-only' }).model, local)
  assert.equal(shouldIndependentlyReview({ risk: 'low', complexity: 'routine', validationFailed: false }), false)
  assert.equal(shouldIndependentlyReview({ risk: 'high' }), true)
  assert.equal(shouldIndependentlyReview({ validationFailed: true }), true)
  assert.equal(selectReviewer([local, cloud, { id: 'ollama:review', kind: 'ollama', size: 10 }], local.id, { privacy: 'local-only' }).id, 'ollama:review')
})

test('resource budget blocks unknown-priced cloud and enforces calls, token, time, and cost limits', () => {
  const budget = new ResourceBudget({ maxCalls: 1, maxTokens: 150, maxCloudCalls: 1, maxCostUsd: 0.1, modelRates: { 'claude-sonnet': { inputPer1k: 1, outputPer1k: 2 } } })
  assert.equal(budget.canStart({ modelId: 'claude-sonnet', isCloud: true, inputTokens: 20, outputTokens: 10 }).allowed, true)
  budget.record({ modelId: 'claude-sonnet', isCloud: true, inputTokens: 20, outputTokens: 10, usage: { providerReported: true, promptTokens: 22, completionTokens: 8 }, actualCostUsd: 0.05, elapsedMs: 30 })
  assert.equal(budget.canStart({ modelId: 'ollama:small', inputTokens: 10, outputTokens: 10 }).allowed, false)
  const unknownPrice = new ResourceBudget({ maxCostUsd: 1 })
  assert.match(unknownPrice.canStart({ modelId: 'gemini', isCloud: true }).reason, /No configured price estimate/)
  assert.equal(budget.snapshot().providerReportedTokens, 30)
  assert.equal(mergeBudgets({ maxCalls: 5, maxTokens: 500 }, { maxCalls: 2, maxTokens: 600 }).maxCalls, 2)
})

test('escalation is subtask-local; later routine operations can de-escalate to local', async () => {
  const results = []
  for (const task of [{ complexity: 'routine', valid: true }, { complexity: 'complex', valid: false }]) {
    const first = selectInitialResource([local, cloud], { privacy: 'local-only' })
    results.push(first.model.id)
    if (task.complexity === 'complex' && !task.valid) results.push(cloud.id)
    else assert.equal(first.model.kind, 'ollama')
  }
  const nextRoutine = selectInitialResource([cloud, local], { privacy: 'local-only' })
  assert.deepEqual(results, ['ollama:small', 'ollama:small', 'claude-sonnet'])
  assert.equal(nextRoutine.model.id, 'ollama:small')
})

test('tool execution ledger shares concurrent duplicates and caches the side-effect result', async () => {
  const ledger = createExecutionLedger(); let calls = 0
  const operation = () => ledger.execute('write:artifact', async () => { calls++; await new Promise(resolve => setTimeout(resolve, 10)); return 'written and verified' })
  const [a, b] = await Promise.all([operation(), operation()])
  assert.equal(calls, 1)
  assert.equal(a, 'written and verified')
  assert.equal(b, a)
  assert.equal(await ledger.execute('write:artifact', () => 'should not run'), a)
})

test('selectReviewer excludes embedding and hidden models even when smallest on disk', () => {
  const models = [
    { id: 'ollama:embeddinggemma', kind: 'ollama', size: 621e6, embedding: true, hidden: true },
    { id: 'ollama:gemma4:e4b', kind: 'ollama', size: 6.6e9, embedding: false, hidden: false },
    { id: 'ollama:gemma4-26b-32k', kind: 'ollama', size: 18e9, embedding: false, hidden: false },
    { id: 'claude-sonnet', kind: 'claude' },
  ]
  assert.equal(selectReviewer(models, 'ollama:gemma4-26b-32k', { privacy: 'local-only' }).id, 'ollama:gemma4:e4b')
  assert.equal(selectReviewer(models, 'ollama:gemma4:e4b', { privacy: 'local-only' }).id, 'ollama:gemma4-26b-32k')
})

test('fastRoute and deterministicCheck avoid unnecessary router LLM calls and VRAM ping-pong', () => {
  const pyRoute = fastRoute({ text: 'Fix the Bland-Altman function in this script' }, { activeFile: 'C:\\work\\analysis.py' })
  assert.equal(pyRoute.code, true)
  assert.equal(pyRoute.tools, true)
  assert.equal(pyRoute.edits, true)

  const docRoute = fastRoute({ text: 'Update the study dates in this document' }, { activeFile: 'C:\\work\\protocol.docx' })
  assert.equal(docRoute.tools, true)
  assert.equal(docRoute.edits, true)

  const simpleRoute = fastRoute({ text: 'Define cardiac output in two sentences.' })
  assert.equal(simpleRoute.level, 'simple')

  const hardRoute = fastRoute({ text: 'Draft a statistical analysis plan with mixed-effects power calculation.' })
  assert.equal(hardRoute.level, 'hard')

  const refusal = deterministicCheck('I cannot access your local files. Please paste the contents.', { folders: true, toolLog: '' })
  assert.equal(refusal.adequate, false)
  assert.equal(refusal.retrySameModel, true)

  const truncated = deterministicCheck('Here is the script:\n```python\n' + 'x = 1\n'.repeat(80), { folders: false, toolLog: '' })
  assert.equal(truncated.adequate, false)
  assert.equal(truncated.retrySameModel, false)

  assert.equal(deterministicCheck('Cardiac output equals heart rate times stroke volume.', { folders: true, toolLog: '' }).adequate, true)
})

test('selectMissionModel ignores unrelated script skills for non-command agents, falls back from stale autoLadder entries, and honors escalation/privacy', () => {
  const horizonAgent = getAgent('research-horizon')
  const scriptSkill = { name: 'conference-abstract', files: ['SKILL.md', 'scripts/count.py'] }
  const safePerm = { full: false, commands: [] }
  const settings = { autoCloud: 'always', fileAccess: { local: true, cloud: true } }

  // Regression: allow-cloud + safe permissions + script-bearing skill must NOT block research-horizon!
  const sel = selectMissionModel({
    candidates: [local, cloud],
    requestedAuto: true,
    settings,
    agent: horizonAgent,
    step: { name: 'Local Triage', modelId: 'auto' },
    scriptSkill,
    permission: safePerm,
    availableRuntimes: [],
    capabilitiesFn: modelCapabilities,
  })
  assert.equal(sel.info.id, local.id)
  assert.equal(sel.error, null)

  // Stale autoLadder entries fall back to live available models (local first, then cloud).
  const staleFallback = selectMissionModel({
    candidates: [{ id: 'ollama:removed', kind: 'missing' }],
    fallbackModels: [{ id: 'ollama:embed', kind: 'ollama', embedding: true }, cloud, local],
    requestedAuto: true,
    settings,
    agent: horizonAgent,
    step: { modelId: 'auto' },
  })
  assert.equal(staleFallback.info.id, local.id)

  // Single-step cloud escalation picks cloud when allowed, and local-only blocks cloud.
  const escalated = selectMissionModel({
    candidates: [local, cloud],
    requestedAuto: true,
    settings,
    agent: horizonAgent,
    step: { modelId: 'auto', escalateToCloud: true },
  })
  assert.equal(escalated.info.id, cloud.id)

  const blocked = selectMissionModel({
    candidates: [cloud],
    requestedAuto: true,
    effectiveProject: { name: 'Private', privacyPolicy: 'local-only' },
    settings,
    agent: horizonAgent,
    step: { modelId: 'auto', escalateToCloud: true },
  })
  assert.equal(blocked.info, null)
  assert.match(blocked.error, /local-only/i)

  // Explicit requireScriptExecution still enforces script capability checks.
  const strict = selectMissionModel({
    candidates: [local, cloud],
    requestedAuto: true,
    settings,
    agent: horizonAgent,
    step: { modelId: 'auto', requireScriptExecution: true },
    scriptSkill,
    permission: safePerm,
    availableRuntimes: [],
    capabilitiesFn: modelCapabilities,
  })
  assert.equal(strict.info, null)
  assert.match(strict.error, /requires script execution/)
})

test('built-in research-horizon skill is discovered, marked built-in, and stages cleanly with zero scripts', () => {
  const skills = B.listSkills()
  const horizon = skills.find(s => s.name === 'research-horizon')
  assert.ok(horizon, 'Expected built-in research-horizon skill to be discovered')
  assert.equal(horizon.source, 'built-in')
  assert.equal(horizon.enabled, true)
  const ctx = B.skillContext(horizon.id, { request: 'wearable SpO2 past 30 days' })
  assert.match(ctx.text, /search_research_horizon/)
  const staged = stageSkillWorkspace(horizon)
  try {
    assert.ok(staged.dir)
  } finally {
    staged.cleanup()
  }
})
