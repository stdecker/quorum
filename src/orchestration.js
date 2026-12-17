const { rankModels } = require('./capabilities')

const VALID_PRIVACY_POLICIES = Object.freeze(['local-only', 'ask-before-cloud', 'allow-cloud'])
const finiteLimit = value => (value !== '' && value !== null && value !== undefined && Number.isFinite(Number(value)) && Number(value) >= 0) ? Number(value) : null
const estimateTokens = text => Math.ceil(String(text || '').length / 4)

function effectivePrivacyPolicy(project = null, settings = null) {
  const p = project?.privacyPolicy
  if (p === 'local-only') return 'local-only'
  if (p === 'ask-before-cloud') return 'ask-before-cloud'
  if (p === 'allow-cloud') return 'allow-cloud'
  if (settings?.autoCloud === 'never') return 'local-only'
  if (settings?.autoCloud === 'always') return 'allow-cloud'
  return 'ask-before-cloud'
}

function enforcePrivacyPolicy({ project = null, settings = null, modelInfo = null, action = 'model' } = {}) {
  const policy = effectivePrivacyPolicy(project, settings)
  const label = project?.name ? `Project "${project.name}"` : 'Current privacy policy'
  if (action === 'web') {
    if (project?.privacyPolicy === 'local-only') {
      return { allowed: false, policy, reason: `${label} is locked to local-only mode; web access is disabled to prevent sensitive data from leaving this PC.` }
    }
    return { allowed: true, policy }
  }
  const isCloud = !!(modelInfo && modelInfo.kind && !['ollama', 'auto'].includes(modelInfo.kind))
  if (policy === 'local-only' && isCloud) {
    return { allowed: false, policy, reason: `${label} is set to local-only privacy; cloud model "${modelInfo.label || modelInfo.id}" is blocked.` }
  }
  return { allowed: true, policy }
}

// What Auto does before sending to a cloud model: 'allow', 'deny' or 'ask'. A project's own setting beats the global one;
// "Ask before cloud" asks once per chat, or every time when the global setting is "ask every time".
function cloudDecision({ project = null, settings = null, chatOK = false } = {}) {
  const mode = settings?.autoCloud
  if (mode === 'never' || project?.privacyPolicy === 'local-only') return 'deny'
  if (project?.privacyPolicy === 'allow-cloud') return 'allow'
  if (mode === 'always' && project?.privacyPolicy !== 'ask-before-cloud') return 'allow'
  return mode !== 'ask' && chatOK ? 'allow' : 'ask'
}

function mergeBudgets(...budgets) {
  const keys = ['maxCalls', 'maxTokens', 'maxCloudCalls', 'maxCostUsd', 'maxExecutionMs']
  const merged = {}
  for (const key of keys) {
    const values = budgets.map(b => finiteLimit(b?.[key])).filter(v => v != null)
    if (values.length) merged[key] = Math.min(...values)
  }
  const modelRates = Object.assign({}, ...budgets.map(b => b?.modelRates || {}))
  if (Object.keys(modelRates).length) merged.modelRates = modelRates
  return merged
}

function accumulateUsage(existing = null, delta = null) {
  const prev = existing || {}
  const add = delta || {}
  return {
    calls: (Number(prev.calls) || 0) + (Number(add.calls) || 0),
    cloudCalls: (Number(prev.cloudCalls) || 0) + (Number(add.cloudCalls) || 0),
    estimatedTokens: (Number(prev.estimatedTokens) || 0) + (Number(add.estimatedTokens) || 0),
    providerReportedTokens: (Number(prev.providerReportedTokens) || 0) + (Number(add.providerReportedTokens) || 0),
    estimatedCostUsd: (Number(prev.estimatedCostUsd) || 0) + (Number(add.estimatedCostUsd) || 0),
    actualCostUsd: (Number(prev.actualCostUsd) || 0) + (Number(add.actualCostUsd) || 0),
    costUnknownCalls: (Number(prev.costUnknownCalls) || 0) + (Number(add.costUnknownCalls) || 0),
    executionMs: (Number(prev.executionMs) || 0) + (Number(add.executionMs) || 0),
    updatedAt: Date.now(),
  }
}

class ResourceBudget {
  constructor(policy = {}, initialUsage = null) {
    this.policy = policy || {}
    this.startedAt = Date.now()
    const base = initialUsage || {}
    this.calls = Number(base.calls) || 0
    this.cloudCalls = Number(base.cloudCalls) || 0
    this.estimatedTokens = Number(base.estimatedTokens) || 0
    this.providerReportedTokens = Number(base.providerReportedTokens) || 0
    this.estimatedCostUsd = Number(base.estimatedCostUsd) || 0
    this.actualCostUsd = Number(base.actualCostUsd) || 0
    this.costUnknownCalls = Number(base.costUnknownCalls) || 0
    this.executionMs = Number(base.executionMs) || 0
    this.delta = { calls: 0, cloudCalls: 0, estimatedTokens: 0, providerReportedTokens: 0, estimatedCostUsd: 0, actualCostUsd: 0, costUnknownCalls: 0, executionMs: 0 }
  }
  estimateCost(modelId, inputTokens, outputTokens) {
    const rate = this.policy.modelRates?.[modelId]
    if (!rate) return null
    return (inputTokens * Math.max(0, Number(rate.inputPer1k) || 0) + outputTokens * Math.max(0, Number(rate.outputPer1k) || 0)) / 1000
  }
  canStart({ modelId, isCloud = false, inputTokens = 0, outputTokens = 0 } = {}) {
    const p = this.policy, cost = this.estimateCost(modelId, inputTokens, outputTokens)
    if (p.maxCalls != null && this.calls >= p.maxCalls) return { allowed: false, reason: `Task call budget reached (${p.maxCalls}).` }
    if (isCloud && p.maxCloudCalls != null && this.cloudCalls >= p.maxCloudCalls) return { allowed: false, reason: `Cloud-call budget reached (${p.maxCloudCalls}).` }
    if (p.maxTokens != null && this.estimatedTokens + inputTokens + outputTokens > p.maxTokens) return { allowed: false, reason: `Estimated token budget would be exceeded (${p.maxTokens}).` }
    if (p.maxCostUsd != null && cost == null && isCloud) return { allowed: false, reason: `No configured price estimate for ${modelId}; refusing cloud call under a monetary budget.` }
    if (p.maxCostUsd != null && this.estimatedCostUsd + (cost || 0) > p.maxCostUsd) return { allowed: false, reason: `Estimated monetary budget would be exceeded ($${p.maxCostUsd}).` }
    if (p.maxExecutionMs != null && Date.now() - this.startedAt >= p.maxExecutionMs) return { allowed: false, reason: `Execution-time budget reached (${p.maxExecutionMs} ms).` }
    return { allowed: true, estimatedCostUsd: cost }
  }
  record({ modelId, isCloud = false, inputTokens = 0, outputTokens = 0, usage = null, actualCostUsd = null, elapsedMs = 0 } = {}) {
    const tokEst = Math.max(0, inputTokens + outputTokens)
    const estimate = this.estimateCost(modelId, inputTokens, outputTokens)
    const reported = usage?.providerReported ? Math.max(0, Number(usage.promptTokens) || 0) + Math.max(0, Number(usage.completionTokens) || 0) : 0
    const actual = Number.isFinite(actualCostUsd) ? Math.max(0, actualCostUsd) : 0
    const ms = Math.max(0, elapsedMs)

    this.calls++; this.delta.calls++
    if (isCloud) { this.cloudCalls++; this.delta.cloudCalls++ }
    this.estimatedTokens += tokEst; this.delta.estimatedTokens += tokEst
    if (estimate == null && isCloud) { this.costUnknownCalls++; this.delta.costUnknownCalls++ }
    else { this.estimatedCostUsd += estimate || 0; this.delta.estimatedCostUsd += estimate || 0 }
    this.providerReportedTokens += reported; this.delta.providerReportedTokens += reported
    this.actualCostUsd += actual; this.delta.actualCostUsd += actual
    this.executionMs += ms; this.delta.executionMs += ms
  }
  snapshot() {
    return {
      calls: this.calls,
      cloudCalls: this.cloudCalls,
      estimatedTokens: this.estimatedTokens,
      providerReportedTokens: this.providerReportedTokens,
      estimatedCostUsd: this.estimatedCostUsd,
      actualCostUsd: this.actualCostUsd || null,
      costUnknownCalls: this.costUnknownCalls,
      executionMs: this.executionMs,
      policy: { ...this.policy },
    }
  }
  deltaSnapshot() { return { ...this.delta } }
}

function selectInitialResource(models, requirements = {}) {
  const ranked = rankModels(models, requirements)
  return ranked[0] || null
}

function selectReviewer(models, authorModelId, { privacy = 'local-first' } = {}) {
  const candidates = (models || []).filter(m =>
    m &&
    m.id !== authorModelId &&
    !m.embedding &&
    !m.hidden &&
    !['missing', 'auto'].includes(m.kind) &&
    (privacy !== 'local-only' || m.kind === 'ollama'))
  const ranked = candidates.map(model => ({ model, score: model.kind === 'ollama' ? 0 : model.kind === 'gemini' ? 1 : model.kind === 'codex' ? 2 : 3 }))
  ranked.sort((a, b) => a.score - b.score || (Number(a.model.size) || 0) - (Number(b.model.size) || 0))
  return ranked[0]?.model || null
}

// A single independent check is reserved for high-risk/complex tasks or when a prior check failed.
function shouldIndependentlyReview({ risk = 'low', complexity = 'routine', validationFailed = false } = {}) {
  return validationFailed || ['high', 'critical'].includes(risk) || ['complex', 'expert'].includes(complexity)
}

function createExecutionLedger() {
  const calls = new Map()
  return {
    async execute(key, operation) {
      if (typeof key !== 'string' || !key) throw new Error('An idempotency key is required')
      if (calls.has(key)) return calls.get(key)
      const pending = Promise.resolve().then(operation)
      calls.set(key, pending)
      return pending
    },
    has: key => calls.has(key),
    size: () => calls.size,
  }
}

function selectMissionModel({
  candidates = [],
  fallbackModels = [],
  requestedAuto = true,
  effectiveProject = null,
  settings = {},
  agent = {},
  step = {},
  scriptSkill = null,
  permission = {},
  availableRuntimes = [],
  capabilitiesFn = null,
} = {}) {
  const privacy = effectivePrivacyPolicy(effectiveProject, settings)
  const cloudAllowed = privacy !== 'local-only'
    && (step.allowCloud === true || step.escalateToCloud === true || privacy === 'allow-cloud')
    && agent.escalationPolicy?.allowCloud !== false

  const seen = new Set()
  const pool = []
  const push = m => {
    if (!m || !m.id || seen.has(m.id)) return
    seen.add(m.id)
    pool.push(m)
  }
  for (const m of candidates || []) push(m)
  if (requestedAuto && Array.isArray(fallbackModels) && fallbackModels.length) {
    const locals = fallbackModels.filter(m => m && m.kind === 'ollama' && !m.hidden && !m.embedding)
    const clouds = fallbackModels.filter(m => m && !['ollama', 'auto', 'missing'].includes(m.kind) && !m.hidden && !m.embedding)
    for (const m of [...locals, ...clouds]) push(m)
  }

  const baseEligible = pool.filter(candidate => {
    if (!candidate || candidate.kind === 'missing' || candidate.kind === 'auto' || candidate.embedding) return false
    if (!enforcePrivacyPolicy({ project: effectiveProject, settings, modelInfo: candidate }).allowed) return false
    if (!cloudAllowed && candidate.kind !== 'ollama') return false
    return true
  })

  const mustRunScripts = !!scriptSkill && (step.requireScriptExecution === true || agent.permissions?.requiresCommandExecution === true)
  let suitable = baseEligible
  let scriptExecutionFallback = false
  if (mustRunScripts && typeof capabilitiesFn === 'function') {
    const scriptCapable = baseEligible.filter(candidate => capabilitiesFn(candidate, {
      folderAccess: candidate.kind === 'ollama' ? !!settings.fileAccess?.local : !!settings.fileAccess?.cloud,
      permission,
      skill: scriptSkill,
      availableRuntimes,
    }).canRunSkillScripts)
    if (scriptCapable.length) suitable = scriptCapable
    else if (step.requireScriptExecution === true) suitable = []
    else scriptExecutionFallback = true
  }

  if (step.escalateToCloud && cloudAllowed) {
    const cloudOnly = suitable.filter(c => c.kind !== 'ollama')
    if (cloudOnly.length) suitable = cloudOnly
  }

  // A step can ask for the strongest model on this PC (the last local one in the Auto list) instead of the quickest.
  const strongLocal = requestedAuto && step.tier === 'strong' && !step.escalateToCloud
    ? (candidates || []).filter(m => m?.kind === 'ollama' && suitable.includes(m)).at(-1) : null
  const info = strongLocal || suitable[0] || null
  let error = null
  if (!info) {
    const availableCount = pool.filter(m => m && m.kind !== 'missing' && m.kind !== 'auto' && !m.embedding).length
    if (mustRunScripts && baseEligible.length) {
      error = `Skill "${scriptSkill.name}" requires script execution permission/runtime that no enabled model currently has for ${agent.name || 'this step'}.`
    } else if (!availableCount) {
      error = `No local Ollama or cloud models are currently available for ${agent.name || 'this step'}. Start Ollama or connect a cloud provider in Settings.`
    } else if (!cloudAllowed) {
      error = `No local model is available for ${agent.name || 'this step'} under privacy (${privacy}). Start a local Ollama model or allow cloud use.`
    } else {
      error = requestedAuto
        ? `No available model meets the mission step's privacy (${privacy}) and tool requirements for ${agent.name || 'this step'}.`
        : `Mission model "${step.modelId}" is unavailable or blocked by privacy (${privacy}) / tool requirements.`
    }
  }
  return { info, suitable, privacy, cloudAllowed, scriptExecutionFallback, error }
}

module.exports = {
  VALID_PRIVACY_POLICIES,
  effectivePrivacyPolicy,
  enforcePrivacyPolicy,
  cloudDecision,
  estimateTokens,
  mergeBudgets,
  accumulateUsage,
  ResourceBudget,
  selectInitialResource,
  selectReviewer,
  selectMissionModel,
  shouldIndependentlyReview,
  createExecutionLedger,
}
