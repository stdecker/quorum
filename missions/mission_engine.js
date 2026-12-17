const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { randomUUID } = require('node:crypto')

function hashIfExists(file) {
  try {
    const st = fs.statSync(file)
    if (!st.isFile()) return null
    return { path: file, exists: true, bytes: st.size, sha256: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') }
  } catch {
    return { path: file, exists: false, bytes: 0, sha256: null }
  }
}

function tryExtractJsonObject(text) {
  const raw = String(text || '').trim()
  if (!raw) return null
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidates = [fenced?.[1]?.trim(), raw].filter(Boolean)
  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch {}
  }
  const first = raw.indexOf('{'), last = raw.lastIndexOf('}')
  if (first >= 0 && last > first) {
    try {
      const parsed = JSON.parse(raw.slice(first, last + 1))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch {}
  }
  return null
}

/** Executes JSON mission definitions and stores resumable run state in the user's data folder. */
class MissionEngine {
  constructor(userDataDir, executeStep) {
    this.userDataDir = userDataDir
    this.missionsDir = path.join(userDataDir, 'missions')
    this.runsDir = path.join(userDataDir, 'mission-runs')
    this.executeStep = executeStep
    this.active = new Map()
    fs.mkdirSync(this.missionsDir, { recursive: true })
    fs.mkdirSync(this.runsDir, { recursive: true })
    this.recoverInterrupted()
  }

  // A run still marked as running when the app starts was cut off when it closed: pause it so it can be resumed.
  recoverInterrupted() {
    for (const name of fs.readdirSync(this.runsDir).filter(n => n.endsWith('.json'))) {
      const file = path.join(this.runsDir, name)
      try {
        const run = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (!['running', 'queued'].includes(run.status)) continue
        fs.writeFileSync(file, JSON.stringify({ ...run, status: 'paused', error: 'Interrupted when Quorum closed.' }, null, 2))
      } catch {}
    }
  }

  listMissions() {
    return fs.readdirSync(this.missionsDir)
      .filter(name => name.endsWith('.json'))
      .map(file => {
        try {
          const mission = JSON.parse(fs.readFileSync(path.join(this.missionsDir, file), 'utf8'))
          return {
            id: path.basename(file, '.json'),
            name: mission.name || path.basename(file, '.json'),
            description: mission.description || '',
            domain: mission.domain || 'general',
            privacyLock: mission.privacyLock || null,
            supportsTemplate: !!mission.supportsTemplate,
            steps: Array.isArray(mission.steps) ? mission.steps.length : 0,
            stepSummaries: Array.isArray(mission.steps) ? mission.steps.map((s, idx) => ({
              name: s.name || `Step ${idx + 1}`,
              type: s.type || 'model',
              agent: s.agent || 'orchestrator',
              model: s.model || s.modelId || 'auto',
              requireApproval: !!s.requireApproval,
              pauseForFeedbackAfter: !!s.pauseForFeedbackAfter,
            })) : [],
          }
        } catch { return null }
      }).filter(Boolean)
  }

  getMission(missionName) {
    if (typeof missionName !== 'string' || !/^[\w.-]+$/.test(missionName)) throw new Error('Invalid mission name')
    const missionPath = path.join(this.missionsDir, `${missionName}.json`)
    if (!fs.existsSync(missionPath)) return null
    return JSON.parse(fs.readFileSync(missionPath, 'utf8'))
  }

  saveMission(missionName, definition) {
    if (typeof missionName !== 'string' || !/^[\w.-]+$/.test(missionName)) throw new Error('Invalid mission name')
    if (!definition || typeof definition !== 'object' || !Array.isArray(definition.steps) || !definition.steps.length) {
      throw new Error('Mission definition requires at least one step')
    }
    const clean = {
      id: missionName,
      name: String(definition.name || missionName).slice(0, 120),
      description: String(definition.description || '').slice(0, 500),
      domain: String(definition.domain || 'general').slice(0, 40),
      ...(definition.privacyLock ? { privacyLock: String(definition.privacyLock) } : {}),
      ...(definition.supportsTemplate ? { supportsTemplate: true } : {}),
      ...(definition.supportsHorizon ? { supportsHorizon: true } : {}),
      steps: definition.steps,
    }
    const missionPath = path.join(this.missionsDir, `${missionName}.json`)
    const temp = `${missionPath}.${randomUUID()}.tmp`
    fs.writeFileSync(temp, JSON.stringify(clean, null, 2), { flag: 'wx' })
    try { fs.renameSync(temp, missionPath) } finally { try { fs.unlinkSync(temp) } catch {} }
    return clean
  }

  listRuns() {
    return fs.readdirSync(this.runsDir).filter(name => name.endsWith('.json')).map(file => {
      try {
        const { outputs, ...summary } = JSON.parse(fs.readFileSync(path.join(this.runsDir, file), 'utf8'))
        return summary
      } catch { return null }
    }).filter(Boolean).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  getRun(runId) {
    if (typeof runId !== 'string' || !/^[\w-]+$/.test(runId)) throw new Error('Invalid mission run id')
    try { return JSON.parse(fs.readFileSync(path.join(this.runsDir, `${runId}.json`), 'utf8')) }
    catch (e) { if (e.code === 'ENOENT') return null; throw e }
  }

  cancelMission(runId) {
    const active = this.active.get(runId)
    if (!active) return false
    active.abort()
    return true
  }

  async runMission(missionName, initialInput, context = {}) {
    if (typeof missionName !== 'string' || !/^[\w.-]+$/.test(missionName)) throw new Error('Invalid mission name')
    const missionPath = path.join(this.missionsDir, `${missionName}.json`)
    if (!fs.existsSync(missionPath)) throw new Error(`Mission "${missionName}" not found`)
    const mission = JSON.parse(fs.readFileSync(missionPath, 'utf8'))
    if (!Array.isArray(mission.steps) || !mission.steps.length) throw new Error(`Mission "${missionName}" has no steps`)
    const fields = context.fields && typeof context.fields === 'object' ? { ...context.fields } : {}
    const state = {
      id: randomUUID(),
      missionId: missionName,
      missionName: mission.name || missionName,
      domain: mission.domain || 'general',
      privacyLock: mission.privacyLock || null,
      projectId: context.projectId || null,
      templateId: context.templateId || null,
      targetFile: context.targetFile || null,
      input: String(initialInput ?? ''),
      status: 'queued',
      nextStep: 0,
      pendingApproval: null,
      pendingFeedback: null,
      approvedSteps: [],
      feedbackProvidedFor: [],
      escalateStepIndex: null,
      fields,
      outputs: { input: String(initialInput ?? ''), user_feedback: '', ...fields },
      history: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      error: null,
    }
    return this.execute(state, mission, context)
  }

  async resumeMission(runId, context = {}) {
    const state = this.getRun(runId)
    if (!state) throw new Error(`Mission run "${runId}" not found`)
    if (!['paused', 'failed', 'needs-approval', 'needs-feedback'].includes(state.status)) {
      throw new Error(`Mission run cannot resume from ${state.status}`)
    }
    const missionPath = path.join(this.missionsDir, `${state.missionId}.json`)
    const mission = JSON.parse(fs.readFileSync(missionPath, 'utf8'))
    if (!Array.isArray(mission.steps) || !mission.steps.length) throw new Error(`Mission "${state.missionId}" has no steps`)
    if (state.status === 'needs-approval') {
      if (!context.approved) throw new Error('This mission step requires explicit human approval to continue')
      state.approvedSteps = [...new Set([...(state.approvedSteps || []), state.nextStep])]
      state.pendingApproval = null
      if (context.escalateNextStep) state.escalateStepIndex = state.nextStep
    }
    if (state.status === 'needs-feedback') {
      if (!context.feedbackSubmitted) throw new Error('This mission step is waiting for your feedback or field values to continue')
      const fb = state.pendingFeedback || {}
      const key = fb.feedbackKey || 'user_feedback'
      if (typeof context.feedback === 'string') {
        state.outputs[key] = context.feedback
        state.outputs.user_feedback = context.feedback
      }
      if (context.fields && typeof context.fields === 'object') {
        state.fields = { ...(state.fields || {}), ...context.fields }
        for (const [k, v] of Object.entries(context.fields)) {
          if (k !== 'input' && v !== undefined && v !== null) state.outputs[k] = String(v)
        }
      }
      if (fb.stepIndex !== undefined) {
        state.feedbackProvidedFor = [...new Set([...(state.feedbackProvidedFor || []), fb.stepIndex])]
      }
      if (context.escalateNextStep) state.escalateStepIndex = state.nextStep
      state.pendingFeedback = null
    }
    state.error = null
    return this.execute(state, mission, {
      ...context,
      projectId: context.projectId ?? state.projectId,
      templateId: context.templateId ?? state.templateId,
      targetFile: context.targetFile ?? state.targetFile,
    })
  }

  async approveMission(runId, context = {}) {
    return this.resumeMission(runId, { ...context, approved: true })
  }

  async submitFeedback(runId, { feedback = '', fields = null, escalateNextStep = false, ...rest } = {}) {
    return this.resumeMission(runId, { ...rest, feedbackSubmitted: true, feedback, fields, escalateNextStep: !!escalateNextStep })
  }

  async execute(state, mission, context) {
    if (this.active.has(state.id)) throw new Error('Mission is already running')
    const controller = new AbortController()
    if (context.signal?.aborted) controller.abort()
    else context.signal?.addEventListener('abort', () => controller.abort(), { once: true })
    this.active.set(state.id, controller)
    const save = () => {
      state.updatedAt = Date.now()
      const file = path.join(this.runsDir, `${state.id}.json`)
      const temp = `${file}.${randomUUID()}.tmp`
      fs.writeFileSync(temp, JSON.stringify(state, null, 2), { flag: 'wx' })
      try { fs.renameSync(temp, file) } catch (e) { try { fs.unlinkSync(temp) } catch {}; throw e }
    }
    const progress = detail => {
      save()
      try { context.onProgress?.({ runId: state.id, status: state.status, ...detail }) } catch {}
    }
    try {
      state.status = 'running'; save()
      for (let i = state.nextStep; i < mission.steps.length; i++) {
        if (controller.signal.aborted) throw Object.assign(new Error('Mission cancelled'), { name: 'AbortError' })
        const step = mission.steps[i]

        // 1. Human approval gate before running this step.
        if (step.requireApproval && !(state.approvedSteps || []).includes(i)) {
          state.nextStep = i
          state.status = 'needs-approval'
          state.pendingApproval = {
            stepIndex: i,
            stepNumber: i + 1,
            stepName: step.name || `Step ${i + 1}`,
            agent: step.agent || 'orchestrator',
            canEscalate: state.privacyLock !== 'local-only' && step.allowEscalation !== false,
            reason: step.approvalReason || 'Human review and approval is required before running this step.',
          }
          progress({ step: i + 1, total: mission.steps.length, name: step.name || `Step ${i + 1}`, awaitingApproval: true, pendingApproval: state.pendingApproval })
          return { runId: state.id, status: 'needs-approval', pendingApproval: state.pendingApproval, history: state.history }
        }

        // 2. Deterministic template inspection step (zero LLM tokens).
        if (step.type === 'template_inspect') {
          const tplId = step.templateId || state.templateId
          if (tplId && typeof context.inspectTemplate === 'function') {
            const inspected = await context.inspectTemplate(tplId)
            const keys = inspected?.placeholderKeys || []
            const req = new Set(inspected?.metadata?.requiredFields || [])
            const missing = keys.filter(k => !String(state.fields?.[k] || '').trim())
            const alreadyConfirmed = (state.feedbackProvidedFor || []).includes(i)
            if ((missing.length || step.confirmFields) && !alreadyConfirmed) {
              state.nextStep = i
              state.status = 'needs-feedback'
              state.pendingFeedback = {
                stepIndex: i,
                stepNumber: i + 1,
                stepName: step.name || `Inspect template (${inspected.name})`,
                feedbackKey: step.feedbackKey || 'user_feedback',
                prompt: `Template "${inspected.name}" has ${keys.length} placeholder field(s). Fill in any known values or notes below (leave blank to let the drafting agent propose values from your prompt).`,
                fields: keys.map(k => ({ key: k, required: req.has(k), value: state.fields?.[k] || '' })),
                canEscalate: state.privacyLock !== 'local-only',
              }
              progress({ step: i + 1, total: mission.steps.length, name: state.pendingFeedback.stepName, awaitingFeedback: true, pendingFeedback: state.pendingFeedback })
              return { runId: state.id, status: 'needs-feedback', pendingFeedback: state.pendingFeedback, history: state.history }
            }
            const summary = `Template "${inspected.name}" (v${inspected.version}) inspected deterministically. Placeholders: ${keys.join(', ') || 'none'}. Supplied values: ${Object.keys(state.fields || {}).join(', ') || 'none'}.`
            state.outputs[step.outputKey || 'template_info'] = summary
            state.history.push({
              step: step.name || `Inspect template`,
              model: 'deterministic',
              modelReason: 'Deterministic template placeholder inspection (0 tokens).',
              agent: step.agent || 'document-specialist',
              skills: [],
              resources: [],
              usage: null,
              tools: ['template_inspect'],
              artifacts: [],
              verifiedArtifacts: [],
              validation: { deterministic: true, placeholderCount: keys.length },
              output: summary,
              at: Date.now(),
            })
          } else {
            state.outputs[step.outputKey || 'template_info'] = 'No template selected; proceeding with standalone draft.'
          }
          state.nextStep = i + 1
          progress({ step: i + 1, total: mission.steps.length, completed: true, name: step.name || `Step ${i + 1}` })
          continue
        }

        // 3. Deterministic template population step (zero LLM tokens).
        if (step.type === 'template_populate') {
          const tplId = step.templateId || state.templateId
          if (tplId && typeof context.populateTemplate === 'function') {
            const drafted = step.valuesFromOutput ? tryExtractJsonObject(state.outputs[step.valuesFromOutput]) : null
            const mergedValues = { ...(drafted || {}), ...(state.fields || {}) }
            const populated = await context.populateTemplate({
              templateId: tplId,
              outputName: step.outputName || `${state.missionId}-${state.id.slice(0, 8)}`,
              values: mergedValues,
              allowPartial: !!step.allowPartial,
              projectId: state.projectId,
              runId: state.id,
            })
            const summary = `Populated template "${populated.templateName}" (v${populated.version}) into ${populated.outputPath} (${populated.bytes} bytes, SHA-256 ${populated.outputSha256.slice(0, 12)}, ${populated.remainingPlaceholders.length} unresolved placeholders).`
            state.outputs[step.outputKey || 'populated_document'] = summary
            state.history.push({
              step: step.name || 'Populate document template',
              model: 'deterministic',
              modelReason: 'Deterministic formatting-preserving template population (0 tokens).',
              agent: step.agent || 'document-specialist',
              skills: [],
              resources: [],
              usage: null,
              tools: ['populate_template'],
              artifacts: [populated.outputPath],
              verifiedArtifacts: [hashIfExists(populated.outputPath)],
              validation: { deterministic: true, verified: populated.verified, remainingPlaceholders: populated.remainingPlaceholders },
              output: summary,
              at: Date.now(),
            })
          } else {
            state.outputs[step.outputKey || 'populated_document'] = 'Skipped template population (no template selected).'
          }
          state.nextStep = i + 1
          progress({ step: i + 1, total: mission.steps.length, completed: true, name: step.name || `Step ${i + 1}` })
          continue
        }

        // 3b. Deterministic multi-source timeline literature fetch (zero LLM tokens).
        if (step.type === 'horizon_fetch') {
          if (state.privacyLock === 'local-only') {
            throw new Error('External research horizon fetch is blocked because this mission is locked to local-only privacy.')
          }
          if (typeof context.fetchHorizon !== 'function') {
            throw new Error('Research horizon retrieval hook is unavailable in this MissionEngine context.')
          }
          state.nextStep = i
          progress({ step: i + 1, total: mission.steps.length, name: step.name || 'Retrieve multi-source timeline corpus', agent: step.agent || 'research-horizon' })
          const rawSources = state.fields?.sources ?? step.sources
          const sources = Array.isArray(rawSources) ? rawSources : (typeof rawSources === 'string' && rawSources.trim() ? rawSources.split(/[,\s]+/).filter(Boolean) : undefined)
          // Search terms an earlier step proposed (and the user could edit), one query per line.
          const queries = step.queriesFrom
            ? String(state.outputs[step.queriesFrom] || '').split(/\r?\n/).map(l => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/["`*]/g, '').trim()).filter(l => l && l.length <= 160 && !/:$/.test(l)).slice(0, 4)
            : null
          const horizon = await context.fetchHorizon({
            topic: state.fields?.topic || state.input,
            ...(queries?.length ? { queries } : {}),
            ...(step.sort ? { sort: step.sort } : {}),
            timeframe: state.fields?.timeframe || step.timeframe || '30d',
            fromDate: state.fields?.fromDate || step.fromDate || null,
            toDate: state.fields?.toDate || step.toDate || null,
            sources,
            maxPerSource: Number(state.fields?.maxPerSource || step.maxPerSource || 8),
            projectId: state.projectId,
            runId: state.id,
            signal: controller.signal,
          })
          // Nothing found: ask for other search terms rather than let a model write a summary of no papers.
          if (step.queriesFrom && horizon.counts?.total === 0) {
            const failed = Object.entries(horizon.sourceStatus || {}).filter(([, v]) => v && v.ok === false).map(([k, v]) => `${k}: ${v.error}`)
            state.status = 'needs-feedback'
            state.pendingFeedback = {
              stepIndex: i,
              stepNumber: i + 1,
              stepName: step.name || `Step ${i + 1}`,
              feedbackKey: step.feedbackKey || 'user_feedback',
              prompt: `No papers were found with these search terms.${failed.length ? ` Some sources could not be reached (${failed.join('; ')}).` : ''} Try fewer or broader words, one search per line.`,
              editable: { key: step.queriesFrom, value: (queries || []).join('\n') },
              fields: [],
              canEscalate: false,
            }
            progress({ step: i + 1, total: mission.steps.length, name: state.pendingFeedback.stepName, awaitingFeedback: true, pendingFeedback: state.pendingFeedback })
            return { runId: state.id, status: 'needs-feedback', pendingFeedback: state.pendingFeedback, history: state.history }
          }
          const formatted = horizon.formatted || String(horizon.summary || '')
          const artifacts = Array.isArray(horizon.artifacts) ? horizon.artifacts : []
          const verifiedArtifacts = artifacts.map(a => (typeof a === 'string' ? hashIfExists(a) : a))
          state.outputs[step.outputKey || 'horizon_corpus'] = formatted
          if (horizon.dateRange) state.outputs.horizon_window = `${horizon.dateRange.fromDate} to ${horizon.dateRange.toDate} (${horizon.dateRange.label})`
          state.history.push({
            step: step.name || 'Retrieve multi-source timeline corpus',
            model: 'deterministic',
            modelReason: 'Deterministic multi-source timeline retrieval across PubMed, OpenAlex, bioRxiv/medRxiv, and ClinicalTrials.gov (0 tokens).',
            agent: step.agent || 'research-horizon',
            skills: [],
            resources: [],
            usage: null,
            tools: ['search_research_horizon'],
            artifacts,
            verifiedArtifacts,
            validation: {
              deterministic: true,
              counts: horizon.counts || null,
              dateRange: horizon.dateRange || null,
              sourceStatus: horizon.sourceStatus || null,
            },
            output: formatted,
            at: Date.now(),
          })
          state.nextStep = i + 1
          progress({ step: i + 1, total: mission.steps.length, completed: true, name: step.name || `Step ${i + 1}` })
          continue
        }

        // 3c. Deterministic citation verification & BibTeX/RIS export (zero LLM tokens).
        if (step.type === 'citation_verify') {
          if (state.privacyLock === 'local-only') {
            throw new Error('External citation verification is blocked because this mission is locked to local-only privacy.')
          }
          if (typeof context.verifyCitations !== 'function') {
            throw new Error('Citation verification hook is unavailable in this MissionEngine context.')
          }
          state.nextStep = i
          progress({ step: i + 1, total: mission.steps.length, name: step.name || 'Verify citations deterministically', agent: step.agent || 'research-horizon' })
          const sourceText = step.sourceOutput ? (state.outputs[step.sourceOutput] || '') : (state.history.at(-1)?.output || '')
          const audit = await context.verifyCitations({
            text: sourceText,
            projectId: state.projectId,
            runId: state.id,
          })
          const s = audit.summary || { total: 0, verified: 0, mismatch: 0, notFound: 0, errors: 0 }
          const lines = [
            `Deterministic Citation Audit (0 tokens): ${s.total} identifier(s) checked — ${s.verified} verified, ${s.mismatch} mismatch(es), ${s.notFound} not found, ${s.errors} lookup error(s).`,
          ]
          for (const r of audit.results || []) {
            const label = r.status === 'verified' ? 'OK' : r.status.toUpperCase()
            const detail = r.record ? `${r.record.title || ''} (${r.record.year || 'n.d.'})` : (r.issues || []).join(' ')
            lines.push(`- [${label}] ${r.kind.toUpperCase()}: ${r.id} — ${detail}${r.status === 'mismatch' && r.issues?.length ? ` [Issues: ${r.issues.join(' ')}]` : ''}`)
          }
          const report = lines.join('\n')
          const artifacts = Array.isArray(audit.artifacts) ? audit.artifacts : []
          const verifiedArtifacts = artifacts.map(a => (typeof a === 'string' ? hashIfExists(a) : a))
          state.outputs[step.outputKey || 'citation_audit'] = report
          state.history.push({
            step: step.name || 'Verify citations deterministically',
            model: 'deterministic',
            modelReason: 'Deterministic DOI/PMID/NCT verification against Crossref, PubMed, and ClinicalTrials.gov (0 tokens).',
            agent: step.agent || 'research-horizon',
            skills: [],
            resources: [],
            usage: null,
            tools: ['verify_citations'],
            artifacts,
            verifiedArtifacts,
            validation: { deterministic: true, summary: s },
            output: report,
            at: Date.now(),
          })
          state.nextStep = i + 1
          progress({ step: i + 1, total: mission.steps.length, completed: true, name: step.name || `Step ${i + 1}` })
          continue
        }

        // 4. Standard model-backed step.
        const modelId = step.model || step.modelId || (step.agent ? 'auto' : null)
        const skills = Array.isArray(step.skills) ? step.skills.filter(s => typeof s === 'string') : (step.skill ? [step.skill] : [])
        const template = step.prompt || step.instruction
        const instruction = typeof template === 'string' ? template.replace(/\{\{([\w.-]+)\}\}/g, (_, key) => {
          if (!Object.hasOwn(state.outputs, key)) throw new Error(`Unknown mission variable: ${key}`)
          return state.outputs[key]
        }) : null
        if (!modelId || !instruction) throw new Error(`Mission step ${i + 1} needs a model (or auto-routed agent) and instruction`)
        if (step.outputKey === 'input') throw new Error('Mission outputKey cannot overwrite input')
        state.nextStep = i
        const escalateThisStep = state.escalateStepIndex === i && state.privacyLock !== 'local-only'
        const prevWasCloud = state.history.length > 0 && state.history.at(-1).validation?.usedCloud === true
        progress({ step: i + 1, total: mission.steps.length, name: step.name || `Step ${i + 1}`, agent: step.agent || 'orchestrator', skills, escalated: escalateThisStep })
        const fieldSummary = Object.keys(state.fields || {}).length ? `\n\nUSER-SUPPLIED FIELDS:\n${JSON.stringify(state.fields, null, 2)}` : ''
        // Add the previous output only when the instruction doesn't already contain it: sending it twice fills a local model's window.
        const previous = state.history.at(-1)?.output || state.input
        const prompt = `${instruction}${fieldSummary}${previous && instruction.includes(previous) ? '' : `\n\n---\nPREVIOUS CONTEXT/OUTPUT:\n${previous}`}`
        const result = await this.executeStep(
          { ...step, modelId, skills, instruction, allowCloud: escalateThisStep ? true : step.allowCloud, escalateToCloud: escalateThisStep },
          prompt,
          { ...context, projectId: state.projectId, privacyLock: state.privacyLock, templateId: state.templateId, targetFile: state.targetFile, runId: state.id, signal: controller.signal, prevWasCloud },
        )
        // Always reset single-step escalation immediately so subsequent steps return to local-first!
        if (state.escalateStepIndex === i) state.escalateStepIndex = null
        if (controller.signal.aborted || result?.aborted) throw Object.assign(new Error('Mission cancelled'), { name: 'AbortError' })
        if (typeof result?.text !== 'string' || !result.text.trim()) throw new Error(`Mission step ${i + 1} returned no usable output`)
        const output = result.text
        const artifacts = Array.isArray(result.artifacts) ? result.artifacts : []
        const verifiedArtifacts = artifacts.map(a => (typeof a === 'string' ? hashIfExists(a) : a))
        state.outputs[step.outputKey || `step${i + 1}`] = output
        const validation = {
          ...(result.validation || {}),
          ...(prevWasCloud && result.validation?.usedCloud === false ? { deescalatedFromCloud: true } : {}),
        }
        state.history.push({
          step: step.name || `Step ${i + 1}`,
          model: result.modelId || modelId,
          modelReason: result.modelReason || null,
          agent: result.agent || step.agent || 'orchestrator',
          skills: result.skills || skills,
          resources: result.resources || [],
          usage: result.usage || null,
          tools: result.tools || [],
          artifacts,
          verifiedArtifacts,
          validation: Object.keys(validation).length ? validation : null,
          output,
          at: Date.now(),
        })
        state.nextStep = i + 1
        progress({ step: i + 1, total: mission.steps.length, completed: true, name: step.name || `Step ${i + 1}` })

        // Pause for user feedback after an intake / planning / outlining step before continuing.
        if (step.pauseForFeedbackAfter && i + 1 < mission.steps.length && !(state.feedbackProvidedFor || []).includes(i)) {
          state.status = 'needs-feedback'
          state.pendingFeedback = {
            stepIndex: i,
            stepNumber: i + 1,
            stepName: step.name || `Step ${i + 1}`,
            feedbackKey: step.feedbackKey || 'user_feedback',
            prompt: step.feedbackPrompt || 'Review the questions or outline above and provide your answers, adjustments, or approval to proceed.',
            draftPreview: step.editableOutput ? '' : output,
            // The user can correct this step's output directly; the corrected text replaces it.
            ...(step.editableOutput && step.outputKey ? { editable: { key: step.outputKey, value: output.trim() } } : {}),
            fields: [],
            canEscalate: state.privacyLock !== 'local-only',
          }
          progress({ step: i + 1, total: mission.steps.length, name: step.name || `Step ${i + 1}`, awaitingFeedback: true, pendingFeedback: state.pendingFeedback })
          return { runId: state.id, status: 'needs-feedback', pendingFeedback: state.pendingFeedback, history: state.history }
        }

        if (step.stop) { state.nextStep = mission.steps.length; break }
      }
      state.status = 'completed'; state.error = null; state.pendingApproval = null; state.pendingFeedback = null; save()
      return { runId: state.id, status: 'completed', finalOutput: state.history.at(-1)?.output || state.input, history: state.history }
    } catch (e) {
      state.status = controller.signal.aborted || e.name === 'AbortError' ? 'paused' : 'failed'
      state.error = e.message
      save()
      throw Object.assign(e, { runId: state.id, status: state.status })
    } finally {
      this.active.delete(state.id)
    }
  }
}

module.exports = MissionEngine
