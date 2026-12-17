const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  effectivePrivacyPolicy,
  enforcePrivacyPolicy,
  cloudDecision,
  ResourceBudget,
  mergeBudgets,
  accumulateUsage,
  estimateTokens,
} = require('../src/orchestration')

const localModel = { id: 'ollama:gemma4:e4b', label: 'Gemma 4', kind: 'ollama' }
const cloudModel = { id: 'claude-sonnet', label: 'Claude Sonnet', kind: 'claude' }
const geminiModel = { id: 'gemini', label: 'Gemini', kind: 'gemini' }

test('local-only project privacy policy blocks cloud models and web tools even if global settings allow cloud', () => {
  const project = { id: 'p1', name: 'Wearable IRB Study', privacyPolicy: 'local-only' }
  const settings = { autoCloud: 'always', fileAccess: { local: true, cloud: true, web: true } }

  assert.equal(effectivePrivacyPolicy(project, settings), 'local-only')
  assert.equal(enforcePrivacyPolicy({ project, settings, modelInfo: localModel }).allowed, true)

  const claudeBlocked = enforcePrivacyPolicy({ project, settings, modelInfo: cloudModel })
  assert.equal(claudeBlocked.allowed, false)
  assert.match(claudeBlocked.reason, /local-only/)

  const geminiBlocked = enforcePrivacyPolicy({ project, settings, modelInfo: geminiModel })
  assert.equal(geminiBlocked.allowed, false)

  const webBlocked = enforcePrivacyPolicy({ project, settings, action: 'web' })
  assert.equal(webBlocked.allowed, false)
  assert.match(webBlocked.reason, /web access is disabled/)
})

test('project allow-cloud and ask-before-cloud policies resolve cleanly with global settings', () => {
  assert.equal(effectivePrivacyPolicy({ privacyPolicy: 'ask-before-cloud' }, { autoCloud: 'always' }), 'ask-before-cloud')
  assert.equal(effectivePrivacyPolicy({ privacyPolicy: 'allow-cloud' }, { autoCloud: 'chat' }), 'allow-cloud')
  assert.equal(effectivePrivacyPolicy(null, { autoCloud: 'never' }), 'local-only')
  assert.equal(enforcePrivacyPolicy({ project: null, settings: { autoCloud: 'never' }, modelInfo: cloudModel }).allowed, false)
  assert.equal(enforcePrivacyPolicy({ project: { privacyPolicy: 'allow-cloud' }, settings: { autoCloud: 'chat' }, modelInfo: cloudModel }).allowed, true)
})

test('cumulative project resource budgets persist across tasks without colliding with per-task limits', () => {
  const projectPolicy = { maxCalls: 3, maxCloudCalls: 1, maxCostUsd: 0.5, modelRates: { 'claude-sonnet': { inputPer1k: 3, outputPer1k: 15 } } }
  let storedUsage = null

  // Task 1: 1 local call + 1 cloud call.
  const b1 = new ResourceBudget(projectPolicy, storedUsage)
  assert.equal(b1.canStart({ modelId: localModel.id, isCloud: false, inputTokens: 100, outputTokens: 100 }).allowed, true)
  b1.record({ modelId: localModel.id, isCloud: false, inputTokens: 100, outputTokens: 100, usage: { providerReported: true, promptTokens: 90, completionTokens: 80 }, elapsedMs: 50 })
  assert.equal(b1.canStart({ modelId: cloudModel.id, isCloud: true, inputTokens: 10, outputTokens: 10 }).allowed, true)
  b1.record({ modelId: cloudModel.id, isCloud: true, inputTokens: 10, outputTokens: 10, actualCostUsd: 0.18, elapsedMs: 200 })
  storedUsage = accumulateUsage(storedUsage, b1.deltaSnapshot())

  assert.equal(storedUsage.calls, 2)
  assert.equal(storedUsage.cloudCalls, 1)
  assert.equal(storedUsage.providerReportedTokens, 170)

  // Task 2: cloud call limit (1) is already exhausted at the project level, while 1 local call remains.
  const b2 = new ResourceBudget(projectPolicy, storedUsage)
  const cloudCheck = b2.canStart({ modelId: cloudModel.id, isCloud: true, inputTokens: 10, outputTokens: 10 })
  assert.equal(cloudCheck.allowed, false)
  assert.match(cloudCheck.reason, /Cloud-call budget reached/)

  assert.equal(b2.canStart({ modelId: localModel.id, isCloud: false, inputTokens: 50, outputTokens: 50 }).allowed, true)
  b2.record({ modelId: localModel.id, isCloud: false, inputTokens: 50, outputTokens: 50, elapsedMs: 40 })
  storedUsage = accumulateUsage(storedUsage, b2.deltaSnapshot())
  assert.equal(storedUsage.calls, 3)

  // Task 3: total call limit reached.
  const b3 = new ResourceBudget(projectPolicy, storedUsage)
  assert.equal(b3.canStart({ modelId: localModel.id, isCloud: false, inputTokens: 10, outputTokens: 10 }).allowed, false)
  assert.equal(estimateTokens('abcd'.repeat(10)), 10)
  assert.equal(mergeBudgets({ maxCalls: '' }, { maxCalls: 4 }).maxCalls, 4)
})

test('a project set to ask before cloud asks even when the global setting is always', () => {
  const ask = { privacyPolicy: 'ask-before-cloud' }
  assert.equal(cloudDecision({ project: ask, settings: { autoCloud: 'always' } }), 'ask')
  assert.equal(cloudDecision({ project: ask, settings: { autoCloud: 'always' }, chatOK: true }), 'allow')
  assert.equal(cloudDecision({ project: ask, settings: { autoCloud: 'ask' }, chatOK: true }), 'ask')
  assert.equal(cloudDecision({ project: null, settings: { autoCloud: 'always' } }), 'allow')
  assert.equal(cloudDecision({ project: { privacyPolicy: 'allow-cloud' }, settings: { autoCloud: 'chat' } }), 'allow')
  assert.equal(cloudDecision({ project: { privacyPolicy: 'allow-cloud' }, settings: { autoCloud: 'never' } }), 'deny')
  assert.equal(cloudDecision({ project: { privacyPolicy: 'local-only' }, settings: { autoCloud: 'always' } }), 'deny')
})
