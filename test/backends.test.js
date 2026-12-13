// Real end-to-end check of each backend (not run by the app). Usage: node test/backends.test.js
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const { runOllama, runClaude, runCli } = require('../src/backends')

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-test-'))
const cwd = userData
const results = []
async function check(name, fn) {
  const t0 = Date.now()
  try {
    const out = await fn()
    results.push({ name, ok: true, s: ((Date.now() - t0) / 1000).toFixed(1), out })
  } catch (e) {
    results.push({ name, ok: false, s: ((Date.now() - t0) / 1000).toFixed(1), out: e.message })
  }
}

;(async () => {
  let pieces = 0
  await check('Local Gemma e4b streams', async () => {
    const r = await runOllama({ model: 'gemma4:e4b', turns: [{ role: 'user', content: 'Reply with exactly: LOCAL OK' }], onText: () => pieces++ })
    if (!/LOCAL OK/.test(r.text)) throw new Error(`unexpected: ${r.text}`)
    return `${r.text.trim()} (${pieces} streamed updates)`
  })

  let session
  await check('Claude Haiku answers and returns a session', async () => {
    const acts = []
    const r = await runClaude({ model: 'haiku', prompt: 'Remember the word PLATYPUS. Reply with exactly: CLAUDE OK', cwd, permission: 'safe', onText: () => {}, onActivity: a => acts.push(a) })
    session = r.sessionId
    if (!/CLAUDE OK/.test(r.text) || !session) throw new Error(`unexpected: ${r.text} / ${session}`)
    return `${r.text.trim()} session=${session.slice(0, 8)} cost=${r.cost}`
  })
  await check('Claude resumes the same conversation', async () => {
    const r = await runClaude({ model: 'haiku', prompt: 'What word did I ask you to remember? One word.', sessionId: session, cwd, permission: 'safe', onText: () => {} })
    if (!/platypus/i.test(r.text)) throw new Error(`lost context: ${r.text}`)
    return r.text.trim()
  })

  await check('Claude can stop mid-answer', async () => {
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 1500)
    const r = await runClaude({ model: 'haiku', prompt: 'Count slowly from 1 to 300, one number per line.', cwd, permission: 'safe', onText: () => {}, signal: ac.signal })
    if (!r.aborted) throw new Error('did not stop')
    return 'stopped cleanly'
  })

  await check('Gemini answers read-only', async () => {
    const r = await runCli({ kind: 'gemini', turns: [{ role: 'user', content: 'Reply with exactly: GEMINI OK' }], onText: () => {}, userData })
    if (!/GEMINI OK/.test(r.text)) throw new Error(`unexpected: ${r.text}`)
    return r.text.trim()
  })
  await check('ChatGPT (Codex) answers read-only', async () => {
    const r = await runCli({ kind: 'codex', turns: [{ role: 'user', content: 'Reply with exactly: CODEX OK' }], onText: () => {}, userData })
    if (!/CODEX OK/.test(r.text)) throw new Error(`unexpected: ${r.text}`)
    return r.text.trim()
  })

  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  [${r.s}s]  ${r.out}`)
  process.exit(results.every(r => r.ok) ? 0 : 1)
})()
