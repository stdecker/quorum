// Local audio note recording, on-device Whisper transcription, and Obsidian vault Markdown integration.
// Zero cloud upload: audio stays on-device and notes save directly to the user's Obsidian vault.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const { randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')
const { resolvePythonExecutable } = require('./scientific')

const hashFile = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const within = (base, abs) => { const r = path.relative(base, abs); return r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r) }

function detectDefaultObsidianVault() {
  const candidates = [
    path.join(os.homedir(), 'OneDrive', 'Desktop', 'Notes'),
    path.join(os.homedir(), 'Desktop', 'Notes'),
    path.join(os.homedir(), 'Documents', 'Obsidian'),
  ]
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, '.obsidian'))) return dir
    } catch {}
  }
  return ''
}

function safeFileName(title) {
  return String(title || 'Untitled Note')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90) || 'Untitled Note'
}

function formatYamlList(items) {
  const clean = [...new Set((items || []).map(x => String(x || '').trim().replace(/^#/, '')).filter(Boolean))]
  if (!clean.length) return '[]'
  return '\n' + clean.map(x => `  - ${JSON.stringify(x)}`).join('\n')
}

function renderObsidianMarkdown({ title, body, tags = [], project = '', source = 'quorum', links = [], date = new Date() }) {
  const iso = (date instanceof Date ? date : new Date(date)).toISOString()
  const fm = [
    '---',
    `title: ${JSON.stringify(String(title || 'Quorum Note').trim())}`,
    `created: ${iso}`,
    `source: ${JSON.stringify(source)}`,
    project ? `project: ${JSON.stringify(project)}` : null,
    `tags:${formatYamlList(['quorum', ...tags])}`,
    '---',
    '',
  ].filter(x => x !== null).join('\n')
  const cleanBody = String(body || '').trim()
  const wikiLinks = (links || []).map(l => String(l || '').trim()).filter(Boolean)
  const footer = wikiLinks.length ? `\n\n## Related\n${wikiLinks.map(l => `- [[${l.replace(/^\[\[|\]\]$/g, '')}]]`).join('\n')}\n` : '\n'
  return `${fm}${cleanBody}${footer}`
}

function saveObsidianNote(vaultDir, { subfolder = 'Quorum Notes', title, body, tags = [], project = '', source = 'quorum', links = [], date = new Date() } = {}) {
  if (!vaultDir || !fs.existsSync(vaultDir) || !fs.statSync(vaultDir).isDirectory()) {
    throw new Error('Configure an existing Obsidian vault folder first')
  }
  const realVault = fs.realpathSync(vaultDir)
  const relSub = String(subfolder || '').trim().replace(/^[/\\]+|[/\\]+$/g, '')
  const targetDir = relSub ? path.resolve(realVault, relSub) : realVault
  if (!within(realVault, targetDir)) throw new Error('Subfolder escapes the Obsidian vault directory')
  fs.mkdirSync(targetDir, { recursive: true })

  const stamp = (date instanceof Date ? date : new Date(date)).toISOString().slice(0, 10)
  const base = `${stamp} ${safeFileName(title)}`
  let dest = path.join(targetDir, `${base}.md`)
  let suffix = 2
  while (fs.existsSync(dest)) dest = path.join(targetDir, `${base} (${suffix++}).md`)

  const md = renderObsidianMarkdown({ title: title || base, body, tags, project, source, links, date })
  const tmp = path.join(targetDir, `.${path.basename(dest)}.${randomUUID()}.tmp`)
  fs.writeFileSync(tmp, md, { encoding: 'utf8', flag: 'wx' })
  try { fs.renameSync(tmp, dest) } finally { try { fs.unlinkSync(tmp) } catch {} }
  const rel = path.relative(realVault, dest).split(path.sep).join('/')
  return { path: dest, rel, bytes: fs.statSync(dest).size, sha256: hashFile(dest), verified: true }
}

function saveRecordedAudio(audioDir, { base64, mimeType = 'audio/webm', title = 'voice-note' } = {}) {
  if (!base64 || typeof base64 !== 'string') throw new Error('Audio recording data is empty')
  const clean = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64
  const buf = Buffer.from(clean, 'base64')
  if (!buf.length) throw new Error('Audio recording buffer is empty')
  const dir = path.resolve(audioDir)
  fs.mkdirSync(dir, { recursive: true })
  const ext = /wav/i.test(mimeType) ? '.wav' : /mp4|m4a/i.test(mimeType) ? '.m4a' : /ogg/i.test(mimeType) ? '.ogg' : '.webm'
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const dest = path.join(dir, `${safeFileName(title).replace(/\s+/g, '-').toLowerCase()}-${stamp}${ext}`)
  const tmp = `${dest}.${randomUUID()}.tmp`
  fs.writeFileSync(tmp, buf, { flag: 'wx' })
  try { fs.renameSync(tmp, dest) } finally { try { fs.unlinkSync(tmp) } catch {} }
  return { path: dest, bytes: buf.length, sha256: hashFile(dest), mimeType }
}

function runPythonSnippet(pythonExe, code, args = [], { timeoutMs = 180_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonExe, ['-c', code, ...args], { windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })
    let out = '', err = ''
    child.stdout.on('data', d => { out += d.toString() })
    child.stderr.on('data', d => { err += d.toString() })
    const timer = setTimeout(() => { try { child.kill() } catch {}; reject(new Error('Local transcription timed out')) }, timeoutMs)
    child.on('error', e => { clearTimeout(timer); reject(e) })
    child.on('close', code => {
      clearTimeout(timer)
      if (code === 0) resolve({ stdout: out, stderr: err })
      else reject(new Error((err || out || `Python exited with code ${code}`).trim().slice(0, 800)))
    })
  })
}

async function detectLocalWhisper({ python = 'python', projectVenv = null, workspaceRoot = null } = {}) {
  const py = resolvePythonExecutable({ configuredPython: python, projectVenv, workspaceRoot }).executable
  const probe = `
import importlib.util, json
fw = importlib.util.find_spec("faster_whisper") is not None
ow = importlib.util.find_spec("whisper") is not None
print(json.dumps({"faster_whisper": fw, "whisper": ow}))
`
  try {
    const { stdout } = await runPythonSnippet(py, probe, [], { timeoutMs: 12_000 })
    const parsed = JSON.parse(stdout.trim().split(/\r?\n/).pop() || '{}')
    const engine = parsed.faster_whisper ? 'faster-whisper' : parsed.whisper ? 'openai-whisper' : null
    return {
      available: !!engine,
      engine,
      python: py,
      installHint: engine ? '' : `Install locally in your Python environment: "${py}" -m pip install faster-whisper`,
    }
  } catch (e) {
    return { available: false, engine: null, python: py, error: e.message, installHint: `Install faster-whisper in Python: pip install faster-whisper` }
  }
}

async function transcribeAudioLocal(audioPath, { python = 'python', projectVenv = null, workspaceRoot = null, model = 'base' } = {}) {
  const abs = path.resolve(audioPath)
  if (!fs.existsSync(abs)) throw new Error('Audio file not found')
  const py = resolvePythonExecutable({ configuredPython: python, projectVenv, workspaceRoot }).executable
  const script = `
import sys, json, importlib.util
audio, model_name = sys.argv[1], sys.argv[2]
if importlib.util.find_spec("faster_whisper") is not None:
    from faster_whisper import WhisperModel
    m = WhisperModel(model_name, device="auto", compute_type="int8")
    segs, info = m.transcribe(audio, vad_filter=True)
    items = [{"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()} for s in segs]
    text = " ".join(s["text"] for s in items).strip()
    print(json.dumps({"engine": "faster-whisper", "language": getattr(info, "language", ""), "durationSec": round(getattr(info, "duration", 0) or 0, 1), "text": text, "segments": items}))
elif importlib.util.find_spec("whisper") is not None:
    import whisper
    m = whisper.load_model(model_name)
    res = m.transcribe(audio)
    items = [{"start": round(s.get("start", 0), 2), "end": round(s.get("end", 0), 2), "text": str(s.get("text", "")).strip()} for s in res.get("segments", [])]
    print(json.dumps({"engine": "openai-whisper", "language": res.get("language", ""), "durationSec": items[-1]["end"] if items else 0, "text": str(res.get("text", "")).strip(), "segments": items}))
else:
    sys.stderr.write("Neither faster-whisper nor openai-whisper is installed. Run: pip install faster-whisper\\n")
    sys.exit(2)
`
  const { stdout } = await runPythonSnippet(py, script, [abs, String(model || 'base')], { timeoutMs: 300_000 })
  const lastLine = stdout.trim().split(/\r?\n/).pop() || '{}'
  return JSON.parse(lastLine)
}

function buildNoteSummaryPrompt({ title = 'Recorded Note', transcript, mode = 'meeting' }) {
  return [
    `Distill the following local audio note transcript ("${title}") into clean Obsidian-flavored Markdown.`,
    mode === 'clinical'
      ? 'Focus on clinical development decisions, protocol/IRB impacts, regulatory considerations, and concrete action items.'
      : mode === 'teaching'
        ? 'Focus on lecture/course ideas, physiology concepts, student feedback items, and teaching action items.'
        : 'Focus on clear decisions, takeaways, action items, and open questions.',
    'Use this exact structure:',
    '> [!summary] Executive Summary',
    '> (2-4 concise sentences)',
    '',
    '## Key Points & Decisions',
    '- ...',
    '',
    '## Action Items',
    '- [ ] ...',
    '',
    '## Open Questions',
    '- ...',
    '',
    'Do not invent facts not present in the transcript. Stay concise and factual.',
    '',
    'TRANSCRIPT:',
    String(transcript || '').slice(0, 32_000),
  ].join('\n')
}

module.exports = {
  detectDefaultObsidianVault,
  renderObsidianMarkdown,
  saveObsidianNote,
  saveRecordedAudio,
  detectLocalWhisper,
  transcribeAudioLocal,
  buildNoteSummaryPrompt,
}
