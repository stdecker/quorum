const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { runOllama, runProcess, computeAdaptiveCtx } = require('../src/backends')
const { recoverInterruptedChat } = require('../src/conversation_state')
const MissionEngine = require('../missions/mission_engine')
const Teaching = require('../src/teaching')

const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-reg-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d }
function stubOllama(t, replies) {
  const real = globalThis.fetch, sent = []
  globalThis.fetch = async (url, opts) => {
    sent.push(JSON.parse(opts.body))
    const lines = replies[Math.min(sent.length, replies.length) - 1]
    return new Response(lines.map(l => JSON.stringify(l)).join('\n') + '\n')
  }
  t.after(() => { globalThis.fetch = real })
  return sent
}

test('a local answer that fills the context window is written again with the full window', async t => {
  const sent = stubOllama(t, [
    [{ message: { content: 'one two' } }, { done: true, done_reason: 'length' }],
    [{ message: { content: 'one two three.' } }, { done: true, done_reason: 'stop' }],
  ])
  let alive = 0
  const r = await runOllama({ model: 'm', turns: [{ role: 'user', content: 'hi' }], ctx: 32768, onText: () => {}, onAlive: () => alive++ })
  assert.deepEqual(sent.map(s => s.options.num_ctx), [4096, 32768])
  assert.equal(r.text, 'one two three.')
  assert.equal(r.truncated, undefined)
  assert.ok(alive > 0)
})

test('an answer that still does not fit is marked as cut off, without looping', async t => {
  const sent = stubOllama(t, [[{ message: { content: 'abc' } }, { done: true, done_reason: 'length' }]])
  const r = await runOllama({ model: 'm', turns: [{ role: 'user', content: 'hi' }], ctx: 8192, onText: () => {} })
  assert.equal(sent.length, 2)
  assert.equal(r.truncated, true)
})

test('attached images count toward the context window', () => {
  assert.ok(computeAdaptiveCtx([{ role: 'user', content: 'x', images: Array(12).fill('i') }], null, 32768) >= 16384)
})

test('a program that exits before reading its input does not crash the app', async () => {
  const r = await runProcess(process.execPath, ['-e', 'process.exit(3)'], { cwd: process.cwd(), stdin: 'x'.repeat(5_000_000) })
  assert.equal(r.code, 3)
})

test('stderr output counts as a sign of life', async () => {
  let alive = 0
  await runProcess(process.execPath, ['-e', 'console.error("working")'], { cwd: process.cwd(), onAlive: () => alive++ })
  assert.ok(alive > 0)
})

test('an interrupted quorum comparison does not stay pending after a restart', () => {
  const chat = { status: 'working', messages: [{ role: 'quorum', answers: [], compare: { pending: true } }] }
  assert.equal(recoverInterruptedChat(chat), true)
  assert.equal(chat.messages[0].compare.pending, false)
})

test('a mission cut off by closing the app can be resumed', t => {
  const dir = tmp(t)
  new MissionEngine(dir, async () => ({}))
  const file = path.join(dir, 'mission-runs', 'run1.json')
  fs.writeFileSync(file, JSON.stringify({ id: 'run1', status: 'running', nextStep: 2, outputs: { input: 'a' } }))
  const run = new MissionEngine(dir, async () => ({})).getRun('run1')
  assert.equal(run.status, 'paused')
  assert.equal(run.nextStep, 2)
})

test('student totals keep free-response points already graded in Canvas, once', t => {
  const dir = tmp(t)
  const quiz = {
    studentCount: 1,
    students: [{ rowIndex: 0, name: 'Alex Test', canvasId: '501', sisId: 'u', section: 'S', autoGradedOtherPoints: 10, pointsPossible: 13 }],
    essayQuestions: [
      { key: 'a', responses: [{ rowIndex: 0, isGraded: true, isBlank: false, earnedPoints: 1.5 }] },
      { key: 'b', responses: [{ rowIndex: 0, isGraded: true, isBlank: false, earnedPoints: 1 }] },
    ],
  }
  const records = [{ quizKey: 'b', questionId: 'q', questionNumber: 1, questionTitle: 'T', rowIndex: 0, studentName: 'Alex Test', canvasId: '501', scores: [], suggestedTotal: 0.5, totalMaxPoints: 1 }]
  const out = Teaching.exportExamGradingPackets(dir, { quiz, records })
  const [head, row] = fs.readFileSync(out.totalsCsvPath, 'utf8').trim().split(/\r?\n/).map(l => l.split(','))
  assert.equal(row[head.indexOf('Already_Graded_FRQ_Points')], '1.5')
  assert.equal(row[head.indexOf('Draft_Combined_Total')], '12')
})

test('changing a grading setting changes the checkpoint signature; rebuilding the same bank does not', () => {
  const base = { halfCreditOnly: true, effortFloor: 0.2, examAdjustmentNotes: '', exemplarsPerQuestion: 4, bank: { createdAt: 'a', buckets: [1] } }
  const sig = Teaching.gradingSettingsSignature(base)
  assert.equal(Teaching.gradingSettingsSignature({ ...base, bank: { createdAt: 'b', buckets: [1] } }), sig)
  for (const change of [{ effortFloor: 0 }, { examAdjustmentNotes: 'x' }, { halfCreditOnly: false }, { exemplarsPerQuestion: 2 }, { bank: null }]) {
    assert.notEqual(Teaching.gradingSettingsSignature({ ...base, ...change }), sig)
  }
})

test('a fill-in-the-blank answer with no model verdict is listed for hand review, not called wrong', t => {
  const dir = tmp(t)
  const q = {
    questionKey: 'q', prompt: 'P', acceptedKey: 'preload', acceptedPerBlank: [['preload']], blankCount: 1, maxPoints: 1, findings: [], keyAdditions: [],
    pendingLlm: [{ id: 'm1', blanks: ['pre load'], displayAnswer: 'pre load', canvasScore: 0, students: [{ studentName: 'Alex Test', canvasId: '501' }] }],
  }
  Teaching.applyFillBlankLlmJudgments(q, {})
  assert.equal(q.findings.length, 0)
  const out = Teaching.exportExamAuditReport(dir, { fibAudit: [q] })
  assert.equal(out.unreviewedCount, 1)
  assert.match(fs.readFileSync(out.csvPath, 'utf8'), /review_by_hand,not_reviewed,P,Alex Test/)
  assert.match(fs.readFileSync(out.mdPath, 'utf8'), /check by hand:\*\* 1 answer/)
})

test('a long abstract keeps its results, and a table row is not judged by its neighbour', async () => {
  const C = require('../src/citations')
  const abstract = `${'Background words. '.repeat(80)}Mean error was 1.8 bpm.`
  const horizon = { topic: 't', dateRange: { fromDate: 'a', toDate: 'b', label: 'c' }, counts: { peerReviewed: 1, preprints: 0, clinicalTrials: 0, deduplicatedMerged: 0 }, sourceStatus: {},
    peerReviewed: [{ title: 'One', abstract }], preprints: [], clinicalTrials: [] }
  assert.match(C.formatHorizonCorpusForPrompt(horizon), /Mean error was 1\.8 bpm/)
  const rows = '| A (2016) | PMID: 11111111 |\n| B (2022) | PMID: 22222222 |'
  assert.deepEqual(C.extractCitations(rows).map(c => c.claimedYear), [2016, 2022])
})

test('a literature search sends each query, keeps the best matches first, and merges duplicates', async () => {
  const C = require('../src/citations')
  const asked = []
  const work = (title, doi) => ({ title, doi, publication_year: 2020, publication_date: '2020-01-01', authorships: [] })
  const fetchFn = async url => {
    const q = new URL(url).searchParams.get('search'); asked.push(q)
    return { ok: true, status: 200, json: async () => ({ results: q === 'first' ? [work('Best', '10.1000/a1'), work('Shared', '10.1000/b2')] : [work('Shared', '10.1000/b2')] }) }
  }
  const r = await C.searchResearchHorizon({ topic: 'long question', queries: ['first', 'second'], sort: 'relevance', timeframe: '10y', sources: ['openalex'], fetchFn })
  assert.deepEqual(asked, ['first', 'second'])
  assert.equal(r.counts.total, 2)
  assert.equal(r.topic, 'first; second')
})

test('a literature search uses the edited search terms, and asks again when nothing is found', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-lit-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const { seedBuiltinWorkflows } = require('../src/workflows')
  const engine = new MissionEngine(dir, async step => ({ text: step.outputKey === 'search_terms' ? '1. "secret product" accuracy\n2. heart rate' : `text for ${step.outputKey}`, modelId: 'ollama:x' }))
  seedBuiltinWorkflows(engine)
  const sent = []
  const hooks = { fetchHorizon: async a => { sent.push(a.queries); return { counts: { total: sent.length > 1 ? 3 : 0 }, sourceStatus: {}, dateRange: { fromDate: 'a', toDate: 'b', label: 'c' }, formatted: 'papers', artifacts: [] } }, verifyCitations: async () => ({ summary: { total: 0, verified: 0, mismatch: 0, notFound: 0, errors: 0 }, results: [] }) }
  const first = await engine.runMission('literature-search', 'question', hooks)
  assert.equal(first.status, 'needs-feedback'); assert.equal(sent.length, 0)
  const again = await engine.submitFeedback(first.runId, { fields: { search_terms: '- device accuracy\n2) heart rate' }, ...hooks })
  assert.deepEqual(sent[0], ['device accuracy', 'heart rate'])
  assert.equal(again.status, 'needs-feedback'); assert.match(again.pendingFeedback.prompt, /No papers were found/)
  const done = await engine.submitFeedback(first.runId, { fields: { search_terms: 'wearables' }, ...hooks })
  assert.equal(done.status, 'completed'); assert.deepEqual(sent[1], ['wearables'])
})

test('built-in tasks update an untouched copy and leave an edited one alone', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-seed-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const { BUILTIN_WORKFLOWS, seedBuiltinWorkflows, missionHash } = require('../src/workflows')
  const engine = new MissionEngine(dir, async () => ({ text: 'x' })), record = path.join(dir, 'builtin.json')
  seedBuiltinWorkflows(engine, record)
  const [a, b] = BUILTIN_WORKFLOWS
  const old = engine.saveMission(a.id, { ...a, name: 'Older default' })
  fs.writeFileSync(record, JSON.stringify({ ...JSON.parse(fs.readFileSync(record, 'utf8')), [a.id]: missionHash(old) }))
  engine.saveMission(b.id, { ...b, name: 'My version' })
  assert.deepEqual(seedBuiltinWorkflows(engine, record), [a.id])
  assert.equal(engine.getMission(a.id).name, a.name)
  assert.equal(engine.getMission(b.id).name, 'My version')
  seedBuiltinWorkflows(engine, record)
  assert.equal(engine.getMission(b.id).name, 'My version')
})

test('a question about kidney function or a class is not a coding request, and a literature search is not routine', () => {
  const { fastRoute } = require('../src/auto')
  for (const q of ['Search the literature for kidney function in sloths. How is renal function measured?', 'Find recent papers on cardiac function']) assert.equal(fastRoute({ text: q }), null, q)
  for (const q of ['What is the function of the loop of Henle?', 'Give me a warm-up question for my class']) assert.equal(fastRoute({ text: q }).code, false, q)
  for (const q of ['Write a helper function that returns the mean', 'Write a python class for samples', 'Why does this function call fail?']) assert.equal(fastRoute({ text: q }).code, true, q)
})
