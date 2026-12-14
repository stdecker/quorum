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
  const paused = await engine.runMission('teaching-syllabus-reviser', 'Update Fall 2025 to Spring 2026')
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
