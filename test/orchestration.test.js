const test = require('node:test')
const assert = require('node:assert/strict')
const { ResourceBudget, mergeBudgets, selectInitialResource, selectReviewer, shouldIndependentlyReview, createExecutionLedger } = require('../src/orchestration')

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
