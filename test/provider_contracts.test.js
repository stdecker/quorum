const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { buildCliSpec, transcriptOf, runProcess, computeAdaptiveCtx } = require('../src/backends')
const { snapshotFileMetadata } = require('../src/scientific')
const { stageSkillWorkspace } = require('../src/skills')

test('Gemini and Codex CLI specs map permission levels and staged skill directories safely', t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-cli-spec-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const userData = path.join(base, 'userdata')
  const folder = path.join(base, 'project')
  const skillSrc = path.join(base, 'skill-src')
  fs.mkdirSync(folder, { recursive: true })
  fs.mkdirSync(skillSrc, { recursive: true })
  fs.writeFileSync(path.join(skillSrc, 'SKILL.md'), '---\nname: synth\ndescription: synthetic\n---\nInstructions', 'utf8')
  const stage = stageSkillWorkspace({ id: 'synth', name: 'synth', path: skillSrc, files: ['SKILL.md'] })
  t.after(() => stage.cleanup())

  // Read-only when folder access is omitted.
  const gemClosed = buildCliSpec({ kind: 'gemini', userData })
  assert.equal(gemClosed.open, false)
  assert.equal(gemClosed.mode, 'plan')
  assert.equal(gemClosed.args.includes('--include-directories'), false)

  const codexClosed = buildCliSpec({ kind: 'codex', userData })
  assert.equal(codexClosed.open, false)
  assert.equal(codexClosed.mode, 'read-only')
  assert.equal(codexClosed.args.includes('--add-dir'), false)

  // Open folder with Safe permission: Gemini auto_edit, Codex read-only (no commands), staged skill dir attached.
  const gemSafe = buildCliSpec({ kind: 'gemini', folder, extraDirs: [stage.dir], level: { commands: [] }, userData })
  assert.equal(gemSafe.open, true)
  assert.equal(gemSafe.mode, 'auto_edit')
  assert.ok(gemSafe.args.includes('--include-directories'))
  assert.ok(gemSafe.args.includes(stage.dir))

  const codexSafe = buildCliSpec({ kind: 'codex', folder, extraDirs: [stage.dir], level: { commands: [] }, userData })
  assert.equal(codexSafe.mode, 'read-only')
  assert.ok(codexSafe.args.includes('--add-dir'))
  assert.ok(codexSafe.args.includes(stage.dir))

  // Open folder with commands / full permission.
  const codexFigures = buildCliSpec({ kind: 'codex', folder, level: { commands: ['python'] }, userData })
  assert.equal(codexFigures.mode, 'workspace-write')
  const gemFull = buildCliSpec({ kind: 'gemini', folder, level: { full: true }, userData })
  assert.equal(gemFull.mode, 'yolo')
  const codexFull = buildCliSpec({ kind: 'codex', folder, level: { full: true }, userData })
  assert.equal(codexFull.mode, 'danger-full-access')
})

test('transcriptOf formats multi-turn context with system prompt cleanly', () => {
  const single = transcriptOf([{ role: 'user', content: 'Hello' }], 'Be concise.')
  assert.match(single, /Instructions to follow:\nBe concise\./)
  assert.match(single, /Hello$/)
  const multi = transcriptOf([{ role: 'user', content: 'Q1' }, { role: 'assistant', content: 'A1' }, { role: 'user', content: 'Q2' }], 'System')
  assert.match(multi, /User: Q1[\s\S]*Assistant: A1[\s\S]*User: Q2[\s\S]*Answer the last User message\./)
})

test('runProcess streams lines, delivers stdin, and aborts cleanly via signal', async () => {
  const lines = []
  const ok = await runProcess(process.execPath, ['-e', 'let d=""; process.stdin.on("data", c=>d+=c); process.stdin.on("end", ()=>console.log("ECHO:"+d.trim()))'], {
    cwd: process.cwd(),
    stdin: 'synthetic-payload',
    onLine: l => lines.push(l),
  })
  assert.equal(ok.code, 0)
  assert.deepEqual(lines, ['ECHO:synthetic-payload'])

  const ac = new AbortController()
  const running = runProcess(process.execPath, ['-e', 'console.log("started"); setTimeout(()=>{}, 30000)'], {
    cwd: process.cwd(),
    signal: ac.signal,
    onLine: line => { if (line.trim() === 'started') ac.abort() },
  })
  const aborted = await running
  assert.equal(aborted.aborted, true)
})

test('computeAdaptiveCtx scales Ollama context window cleanly and snapshotFileMetadata captures nested relative paths', t => {
  assert.equal(computeAdaptiveCtx([{ role: 'user', content: 'Hello world' }], null, 32768), 4096)
  assert.equal(computeAdaptiveCtx([{ role: 'user', content: 'x'.repeat(20000) }], null, 32768), 8192)
  assert.equal(computeAdaptiveCtx([{ role: 'user', content: 'x'.repeat(200000) }], null, 32768), 32768)
  assert.equal(computeAdaptiveCtx([{ role: 'user', content: 'x'.repeat(200000) }], null, 16384), 16384)

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-meta-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'figures'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'figures', 'plot.png'), 'pngbytes', 'utf8')
  const meta = snapshotFileMetadata(dir)
  assert.ok(meta['figures/plot.png'])
  assert.equal(meta['figures/plot.png'].bytes, 8)
})
