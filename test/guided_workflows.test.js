const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const MissionEngine = require('../missions/mission_engine')
const { TemplateLibrary } = require('../src/templates')
const { createWord } = require('../src/word')
const { verifyDocxPlaceholders } = require('../src/docx_edit')
const { SkillManager } = require('../src/skills')
const { BUILTIN_WORKFLOWS, seedBuiltinWorkflows } = require('../src/workflows')

test('guided clinical workflow runs 0-token template inspection, interactive feedback, single-step escalation, deterministic DOCX population, and auto de-escalation', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-guided-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  // Import a real Word template with placeholders.
  const srcDocx = path.join(dir, 'protocol-template.docx')
  await createWord(srcDocx, '# {{STUDY_TITLE}}\n\nPI: **{{PI_NAME}}**\n\nPrimary Objective: {{OBJECTIVE}}')
  const lib = new TemplateLibrary(path.join(dir, 'templates'))
  const tpl = lib.importFile(srcDocx, { id: 'proto-tpl', name: 'Protocol Template', category: 'clinical', requiredFields: ['STUDY_TITLE'] })

  const stepCalls = []
  const engine = new MissionEngine(dir, async (step, prompt, ctx) => {
    stepCalls.push({ name: step.name, escalateToCloud: !!step.escalateToCloud, prevWasCloud: !!ctx.prevWasCloud })
    if (step.outputKey === 'intake_plan') {
      return { text: 'Outline ready. Clarifying question: What is the primary objective?', modelId: 'ollama:gemma4:e4b', validation: { usedCloud: false } }
    }
    if (step.outputKey === 'draft') {
      assert.match(prompt, /Measure heart rate accuracy/)
      return {
        text: 'Complete draft.\n```json\n{"OBJECTIVE": "Measure wearable heart rate accuracy during exercise"}\n```',
        modelId: step.escalateToCloud ? 'claude-sonnet' : 'ollama:gemma4:e4b',
        validation: { usedCloud: !!step.escalateToCloud },
      }
    }
    return { text: 'Independent local QA passed; human sign-off required.', modelId: 'ollama:gemma4:e4b', validation: { usedCloud: false } }
  })

  seedBuiltinWorkflows(engine)
  assert.ok(engine.listMissions().length >= BUILTIN_WORKFLOWS.length)
  const sprintWf = engine.getMission('teaching-case-sprint-session')
  assert.ok(sprintWf)
  assert.equal(sprintWf.steps[0].agent, 'course-developer')
  // Re-seeding does not overwrite user edits.
  const custom = engine.getMission('clinical-protocol-icf-guided')
  custom.description = 'User customized'
  engine.saveMission('clinical-protocol-icf-guided', custom)
  assert.deepEqual(seedBuiltinWorkflows(engine), [])
  assert.equal(engine.getMission('clinical-protocol-icf-guided').description, 'User customized')

  const hooks = {
    inspectTemplate: id => lib.inspect(id),
    populateTemplate: ({ templateId, outputName, values, allowPartial }) => lib.populate(templateId, path.join(dir, `${outputName}.docx`), values, { allowPartial }),
  }

  // 1. Start workflow → pauses deterministically at Step 1 (template_inspect) with 0 LLM calls.
  const s1 = await engine.runMission('clinical-protocol-icf-guided', 'Wearable HR study', { templateId: tpl.id, ...hooks })
  assert.equal(s1.status, 'needs-feedback')
  assert.equal(stepCalls.length, 0)
  assert.deepEqual(s1.pendingFeedback.fields.map(f => f.key).sort(), ['OBJECTIVE', 'PI_NAME', 'STUDY_TITLE'])

  // 2. Submit known template fields → completes Step 1 (0 tokens) and Step 2 (local intake), pauses for feedback.
  const s2 = await engine.submitFeedback(s1.runId, { fields: { STUDY_TITLE: 'Wearable Validation Trial', PI_NAME: 'Dr. Jordan Rivera' }, ...hooks })
  assert.equal(s2.status, 'needs-feedback')
  assert.equal(stepCalls.length, 1)
  assert.equal(stepCalls[0].escalateToCloud, false)
  assert.match(s2.pendingFeedback.draftPreview, /Clarifying question/)

  // 3. Submit answers and escalate ONLY Step 3 (Draft) to cloud → Step 3 uses cloud, Step 4 populates DOCX deterministically, pauses at Step 5 approval.
  const s3 = await engine.submitFeedback(s1.runId, { feedback: 'Primary objective: Measure heart rate accuracy during exercise.', escalateNextStep: true, ...hooks })
  assert.equal(s3.status, 'needs-approval')
  assert.equal(stepCalls.length, 2)
  assert.equal(stepCalls[1].escalateToCloud, true)

  // Verify the DOCX was populated deterministically with zero unresolved placeholders!
  const midRun = engine.getRun(s1.runId)
  const popHistory = midRun.history.find(h => h.model === 'deterministic' && h.artifacts.length)
  assert.ok(popHistory)
  assert.equal(verifyDocxPlaceholders(popHistory.artifacts[0]).clean, true)
  assert.match(popHistory.verifiedArtifacts[0].sha256, /^[0-9a-f]{64}$/)

  // 4. Approve Step 5 → runs locally with automatic de-escalation!
  const done = await engine.approveMission(s1.runId, hooks)
  assert.equal(done.status, 'completed')
  assert.equal(stepCalls.length, 3)
  assert.equal(stepCalls[2].escalateToCloud, false)
  const qaEntry = engine.getRun(s1.runId).history.at(-1)
  assert.equal(qaEntry.model, 'ollama:gemma4:e4b')
})

test('local-only locked missions never escalate to cloud even if escalateNextStep is requested', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-local-lock-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  let sawEscalate = false
  const engine = new MissionEngine(dir, async (step, _prompt, ctx) => {
    assert.equal(ctx.privacyLock, 'local-only')
    if (step.escalateToCloud) sawEscalate = true
    return { text: 'Local-only response', modelId: 'ollama:local' }
  })
  seedBuiltinWorkflows(engine)
  const paused = await engine.runMission('teaching-student-grading-qa', 'Review flagged Exam 1 FRQ disagreements')
  assert.equal(paused.status, 'needs-feedback')
  assert.equal(paused.pendingFeedback.canEscalate, false)
  const done = await engine.submitFeedback(paused.runId, { feedback: 'Looks good', escalateNextStep: true })
  assert.equal(done.status, 'completed')
  assert.equal(sawEscalate, false)
})

test('GitHub skill browser discovers repos with SKILL.md and checkGitHubUpdates detects newer remote commits', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-gh-skills-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const manager = new SkillManager(dir)

  // Install a simulated GitHub skill at commit aaa111.
  manager.installFiles([['SKILL.md', Buffer.from('---\nname: irb-consent\ndescription: IRB helper\n---\nInstructions')]], {
    source: 'github:stdecker/clinical-skills',
    sourceCommit: 'aaa1111111111111',
    sourceKey: 'stdecker/clinical-skills/irb-consent/',
    sourceRepo: 'stdecker/clinical-skills',
    sourceSkillPath: 'irb-consent',
    sourceRef: 'main',
    metadata: { name: 'irb-consent', description: 'IRB helper' },
  })

  const mockFetch = async url => {
    const u = String(url)
    const ok = data => ({ ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) })
    if (u.includes('/user/repos')) {
      return ok([
        { full_name: 'stdecker/clinical-skills', name: 'clinical-skills', private: true, default_branch: 'main', description: 'Clinical skills' },
        { full_name: 'stdecker/notes-only', name: 'notes-only', private: false, default_branch: 'main', description: 'No skills' },
      ])
    }
    if (u.includes('/repos/stdecker/clinical-skills/git/trees/main')) {
      return ok({
        sha: 'bbb2222222222222',
        tree: [
          { type: 'blob', path: 'irb-consent/SKILL.md' },
          { type: 'blob', path: 'sap-builder/SKILL.md' },
        ],
      })
    }
    if (u.includes('/repos/stdecker/notes-only/git/trees/main')) {
      return ok({ sha: 'ccc333', tree: [{ type: 'blob', path: 'README.md' }] })
    }
    if (u.includes('/repos/stdecker/clinical-skills/commits/main')) {
      return ok({ sha: 'bbb2222222222222', commit: { message: 'Update IRB checklist\ndetails', committer: { date: '2026-12-14T00:00:00Z' } } })
    }
    return { ok: false, status: 404, text: async () => 'Not found' }
  }

  const discovered = await manager.discoverGitHubSkills({ fetchImpl: mockFetch, token: 'fake-token' })
  assert.equal(discovered.length, 2)
  const installed = discovered.find(d => d.skillPath === 'irb-consent')
  const fresh = discovered.find(d => d.skillPath === 'sap-builder')
  assert.equal(installed.installed, true)
  assert.equal(installed.private, true)
  assert.equal(fresh.installed, false)

  const updates = await manager.checkGitHubUpdates({ fetchImpl: mockFetch, token: 'fake-token' })
  assert.equal(updates.length, 1)
  assert.equal(updates[0].updateAvailable, true)
  assert.equal(updates[0].installedCommit, 'aaa1111111111111')
  assert.equal(updates[0].latestCommit, 'bbb2222222222222')
  assert.equal(updates[0].latestMessage, 'Update IRB checklist')
})

test('guided research-horizon-brief workflow runs 0-token multi-source fetch, local triage pause, synthesis, and 0-token citation audit', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-horizon-wf-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const corpusPath = path.join(dir, 'horizon-corpus.json')
  const bibPath = path.join(dir, 'verified-citations.bib')
  const stepCalls = []
  let fetchedArgs = null

  const engine = new MissionEngine(dir, async (step, prompt) => {
    stepCalls.push({ name: step.name, agent: step.agent, escalateToCloud: !!step.escalateToCloud })
    if (step.outputKey === 'triage_plan') {
      assert.match(prompt, /PMID: 40112233/)
      assert.match(prompt, /2026-11-15 to 2026-12-15/)
      return { text: 'Cluster 1: Optical SpO2 calibration (PMID: 40112233). Clarifying question: focus on clinical validation?', modelId: 'ollama:gemma4:e4b', validation: { usedCloud: false } }
    }
    if (step.outputKey === 'advances_brief') {
      assert.match(prompt, /Focus on clinical validation/)
      return {
        text: '## Executive Snapshot\n- Multi-wavelength PPG reduced ARMS error to 1.6% in n=210 adults (PMID: 40112233; DOI: 10.1038/s41746-026-0001).\n- Trial NCT06543210 posted results.',
        modelId: step.escalateToCloud ? 'claude-sonnet' : 'ollama:gemma4:e4b',
        validation: { usedCloud: !!step.escalateToCloud },
      }
    }
    return { text: 'unexpected', modelId: 'ollama:gemma4:e4b' }
  })

  seedBuiltinWorkflows(engine)
  const def = engine.getMission('research-horizon-brief')
  assert.ok(def)
  assert.equal(def.supportsHorizon, true)
  assert.equal(def.steps[0].type, 'horizon_fetch')
  assert.equal(def.steps[3].type, 'citation_verify')

  const hooks = {
    fetchHorizon: async args => {
      fetchedArgs = args
      fs.writeFileSync(corpusPath, JSON.stringify({ topic: args.topic }), 'utf8')
      return {
        dateRange: { fromDate: '2026-11-15', toDate: '2026-12-15', label: 'past 30 days' },
        counts: { total: 2, peerReviewed: 1, preprints: 0, clinicalTrials: 1, deduplicatedMerged: 0 },
        sourceStatus: { pubmed: { ok: true, count: 1 }, clinicaltrials: { ok: true, count: 1 } },
        formatted: '# Research Horizon Corpus\n1. Multi-wavelength PPG SpO2 (PMID: 40112233 | DOI: 10.1038/s41746-026-0001)\n2. NCT06543210',
        artifacts: [corpusPath],
      }
    },
    verifyCitations: async ({ text }) => {
      assert.match(text, /PMID: 40112233/)
      assert.match(text, /NCT06543210/)
      fs.writeFileSync(bibPath, '@article{rivera2026, title={PPG SpO2}}\n', 'utf8')
      return {
        summary: { total: 3, verified: 3, mismatch: 0, notFound: 0, errors: 0 },
        results: [
          { kind: 'pmid', id: '40112233', status: 'verified', record: { title: 'PPG SpO2', year: 2026 }, issues: [] },
          { kind: 'doi', id: '10.1038/s41746-026-0001', status: 'verified', record: { title: 'PPG SpO2', year: 2026 }, issues: [] },
          { kind: 'nct', id: 'NCT06543210', status: 'verified', record: { title: 'Wearable Validation', year: 2025 }, issues: [] },
        ],
        artifacts: [bibPath],
      }
    },
  }

  // Step 1 (0-token fetch) + Step 2 (local triage) → pauses for user feedback.
  const s1 = await engine.runMission('research-horizon-brief', 'wearable SpO2 accuracy', {
    fields: { timeframe: '30d', sources: ['pubmed', 'openalex', 'biorxiv', 'medrxiv', 'clinicaltrials'] },
    ...hooks,
  })
  assert.equal(s1.status, 'needs-feedback')
  assert.equal(fetchedArgs.timeframe, '30d')
  assert.equal(stepCalls.length, 1)
  assert.equal(stepCalls[0].agent, 'research-horizon')

  // Submit feedback + escalate ONLY synthesis step → Step 3 runs synthesis, Step 4 runs deterministic citation audit.
  const done = await engine.submitFeedback(s1.runId, { feedback: 'Focus on clinical validation outcomes.', escalateNextStep: true, ...hooks })
  assert.equal(done.status, 'completed')
  assert.equal(stepCalls.length, 2)
  assert.equal(stepCalls[1].escalateToCloud, true)

  const run = engine.getRun(s1.runId)
  assert.equal(run.history.length, 4)
  assert.equal(run.history[0].model, 'deterministic')
  assert.match(run.history[0].verifiedArtifacts[0].sha256, /^[0-9a-f]{64}$/)
  assert.equal(run.history[3].model, 'deterministic')
  assert.match(run.history[3].output, /3 verified/)
  assert.match(run.history[3].verifiedArtifacts[0].sha256, /^[0-9a-f]{64}$/)

  // Local-only privacyLock blocks horizon_fetch deterministically.
  const lockedDef = { ...def, id: 'locked-horizon', privacyLock: 'local-only' }
  engine.saveMission('locked-horizon', lockedDef)
  await assert.rejects(() => engine.runMission('locked-horizon', 'wearable SpO2', hooks), /local-only privacy/i)
})
