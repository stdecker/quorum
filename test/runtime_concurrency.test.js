const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { completedChatStatus, recoverInterruptedChat, ConversationTaskRegistry } = require('../src/conversation_state')
const { runProcess } = require('../src/backends')
const { resolvePythonExecutable, createProjectVenv } = require('../src/scientific')
const MissionEngine = require('../missions/mission_engine')

test('concurrent OS child processes stay isolated when one conversation is paused and another finishes', async () => {
  const registry = new ConversationTaskRegistry()
  const acA = registry.start('chat-a')
  const acB = registry.start('chat-b')

  const procA = runProcess(process.execPath, ['-e', 'console.log("ready-a"); setTimeout(()=>{}, 30000)'], {
    cwd: process.cwd(),
    signal: acA.signal,
    onLine: line => { if (line.trim() === 'ready-a') registry.pause('chat-a') },
  })
  const procB = runProcess(process.execPath, ['-e', 'setTimeout(()=>console.log("done-b"), 120)'], {
    cwd: process.cwd(),
    signal: acB.signal,
  })

  const [resA, resB] = await Promise.all([procA, procB])
  assert.equal(resA.aborted, true)
  assert.equal(registry.isPauseRequested('chat-a'), true)
  assert.equal(resB.aborted, undefined)
  assert.equal(resB.code, 0)
  assert.match(resB.out, /done-b/)

  const chatA = { id: 'chat-a', messages: [{ role: 'assistant', stopped: true, paused: true }] }
  const chatB = { id: 'chat-b', messages: [{ role: 'assistant', text: 'done-b' }] }
  assert.equal(completedChatStatus(chatA, 'chat-a'), 'paused')
  assert.equal(completedChatStatus(chatB, 'chat-a'), 'completed-unread')
  registry.finish('chat-a', acA)
  registry.finish('chat-b', acB)
})

test('unread completion persists across simulated disk restart while interrupted work recovers as paused', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-restart-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const unreadFile = path.join(dir, 'unread.json')
  const interruptedFile = path.join(dir, 'interrupted.json')

  fs.writeFileSync(unreadFile, JSON.stringify({ id: 'c-unread', status: 'completed-unread', messages: [{ role: 'assistant', text: 'ready' }] }))
  fs.writeFileSync(interruptedFile, JSON.stringify({ id: 'c-work', status: 'working', messages: [{ role: 'user', text: 'run' }, { role: 'assistant', pending: true, text: '' }] }))

  // Simulated restart: read back from disk and run recovery.
  const unread = JSON.parse(fs.readFileSync(unreadFile, 'utf8'))
  const interrupted = JSON.parse(fs.readFileSync(interruptedFile, 'utf8'))
  assert.equal(recoverInterruptedChat(unread), false)
  assert.equal(unread.status, 'completed-unread')
  assert.equal(recoverInterruptedChat(interrupted), true)
  assert.equal(interrupted.status, 'paused')
  assert.equal(interrupted.messages[1].paused, true)
  assert.equal(interrupted.messages[1].pending, false)
})

test('mission human approval checkpoints pause cleanly, reject unapproved resume, and verify artifacts with SHA-256', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-mission-gate-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const artifact = path.join(dir, 'consent-draft.txt')
  const engine = new MissionEngine(dir, async (step, prompt) => {
    if (step.outputKey === 'draft') {
      fs.writeFileSync(artifact, `Draft for ${prompt}`, 'utf8')
      return { text: 'Initial draft ready', artifacts: [artifact] }
    }
    return { text: 'Final QA approved' }
  })
  engine.saveMission('gated', {
    name: 'Clinical Approval Mission',
    description: 'Requires human sign-off before final QA.',
    steps: [
      { name: 'Draft', agent: 'clinical-development', model: 'local', prompt: 'Draft {{input}}', outputKey: 'draft' },
      { name: 'Final QA', agent: 'quality-reviewer', model: 'local', requireApproval: true, approvalReason: 'PI sign-off required', prompt: 'Check {{draft}}', outputKey: 'qa' },
    ],
  })

  const paused = await engine.runMission('gated', 'Wearable Study A', { projectId: 'proj-1' })
  assert.equal(paused.status, 'needs-approval')
  assert.equal(paused.pendingApproval.stepNumber, 2)
  assert.equal(engine.getRun(paused.runId).projectId, 'proj-1')
  assert.equal(engine.getRun(paused.runId).history[0].verifiedArtifacts[0].exists, true)
  assert.match(engine.getRun(paused.runId).history[0].verifiedArtifacts[0].sha256, /^[0-9a-f]{64}$/)

  await assert.rejects(engine.resumeMission(paused.runId), /explicit human approval/)
  const completed = await engine.approveMission(paused.runId)
  assert.equal(completed.status, 'completed')
  assert.equal(completed.finalOutput, 'Final QA approved')
})

test('resolvePythonExecutable prefers project venv then workspace .venv then configured fallback', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-venv-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const ws = path.join(dir, 'ws')
  const customVenv = path.join(dir, 'custom-venv')
  const pySub = process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']
  fs.mkdirSync(ws, { recursive: true })

  // Fallback when no venv exists.
  const fb = resolvePythonExecutable({ workspaceRoot: ws, configuredPython: 'python-custom' })
  assert.equal(fb.source, 'configured')
  assert.equal(fb.executable, 'python-custom')

  // Auto-detect workspace .venv.
  const wsPy = path.join(ws, '.venv', ...pySub)
  fs.mkdirSync(path.dirname(wsPy), { recursive: true })
  fs.writeFileSync(wsPy, '', 'utf8')
  const detected = resolvePythonExecutable({ workspaceRoot: ws })
  assert.equal(detected.source, 'workspace-venv')
  assert.equal(detected.executable, wsPy)

  // Explicit projectVenv takes precedence over workspace .venv.
  const customPy = path.join(customVenv, ...pySub)
  fs.mkdirSync(path.dirname(customPy), { recursive: true })
  fs.writeFileSync(customPy, '', 'utf8')
  const explicit = resolvePythonExecutable({ workspaceRoot: ws, projectVenv: customVenv })
  assert.equal(explicit.source, 'project-venv')
  assert.equal(explicit.executable, customPy)

  // createProjectVenv rejects path traversal.
  await assert.rejects(createProjectVenv(ws, { dirName: '../escape' }), /Invalid virtual environment/)
})
