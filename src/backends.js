// Model backends. Each `run*` streams text through onText and resolves the final answer.
// Local models talk to Ollama on 127.0.0.1 only. Claude, Gemini and ChatGPT run through
// their own command-line tools, which use the accounts you are already signed into.
const { spawn } = require('node:child_process')
const { backendEnv } = require('./runtime')
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const { SkillManager, listAvailableSkills, parseSkill, safeRelative, buildSkillContext } = require('./skills')

const OLLAMA = 'http://127.0.0.1:11434'
const HOME = os.homedir()
const NPM = path.join(process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming'), 'npm', 'node_modules')
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i

// Fixed models. Local models are added from whatever Ollama has installed.
const CLOUD_MODELS = [
  { id: 'claude-sonnet', group: 'Claude', label: 'Claude Sonnet', hint: 'Your skills and plugins. Default for most work.', kind: 'claude', model: 'sonnet', vision: true },
  { id: 'claude-opus', group: 'Claude', label: 'Claude Opus', hint: 'Hardest reasoning. Can refuse some biology work.', kind: 'claude', model: 'opus', vision: true },
  { id: 'claude-haiku', group: 'Claude', label: 'Claude Haiku', hint: 'Quick and cheap.', kind: 'claude', model: 'haiku', vision: true },
  { id: 'gemini', group: 'Other accounts', label: 'Gemini', hint: 'Your Google account.', kind: 'gemini' },
  { id: 'chatgpt', group: 'Other accounts', label: 'ChatGPT (Codex)', hint: 'Your OpenAI account.', kind: 'codex' },
]
// Older chats saved these ids before local models were discovered automatically.
const ALIASES = { 'local-26b': 'ollama:gemma4-26b-32k', 'local-fast': 'ollama:gemma4:e4b' }
const LOCAL_HINTS = {
  'gemma4-26b-32k': 'Accurate for summaries, scripts, short edits.',
  'gemma4:e4b': 'Very fast, rough. Check its work.',
  'phi4:14b': 'Good at reasoning and math, text only.',
  'qwen3.8:27b': 'Strong all-rounder, slower. Reads images.',
}

const ollamaName = n => n.replace(/:latest$/, '')
function prettyLocal(name) {
  // gemma4-26b-32k -> Gemma4 26B 32k, qwen3.8:27b -> Qwen3.8 27B
  const [base, tag] = name.split(':')
  const fix = w => /^\d+(\.\d+)?b$/i.test(w) ? w.toUpperCase() : /^[a-z]/i.test(w) ? w[0].toUpperCase() + w.slice(1) : w
  const words = base.split(/[-_]/).map(fix).join(' ')
  return tag ? `${words} ${tag.split('-').map(t => t.toUpperCase()).join('-')}` : words
}

let localCache = { at: 0, models: [] }
async function ollamaModels({ fresh } = {}) {
  if (!fresh && Date.now() - localCache.at < 20_000) return localCache.models
  let tags
  try {
    const r = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(2500) })
    tags = (await r.json()).models || []
  } catch { return localCache.models } // Ollama not running: keep what we knew
  const models = await Promise.all(tags.map(async t => {
    const name = ollamaName(t.name)
    let caps = [], params = t.details?.parameter_size || ''
    try {
      const s = await (await fetch(`${OLLAMA}/api/show`, { method: 'POST', body: JSON.stringify({ model: t.name }), signal: AbortSignal.timeout(4000) })).json()
      caps = s.capabilities || []
      params = s.details?.parameter_size || params
    } catch {}
    return { name, size: t.size, params, vision: caps.includes('vision'), thinking: caps.includes('thinking'), tools: caps.includes('tools'), embedding: caps.includes('embedding') && !caps.includes('completion'), modified: t.modified_at }
  }))
  models.sort((a, b) => a.name.localeCompare(b.name))
  localCache = { at: Date.now(), models }
  return models
}

// Full model list for the window, with per-model settings (label, hidden, context, skills) applied.
async function listModels(localSettings = {}, { includeHidden = false, fresh = false } = {}) {
  const locals = (await ollamaModels({ fresh })).map(m => {
    const s = localSettings[m.name] || {}
    return {
      id: `ollama:${m.name}`, group: 'Local (free, stays on this PC)', kind: 'ollama', model: m.name,
      label: s.label || prettyLocal(m.name),
      hint: s.hint || LOCAL_HINTS[m.name] || `${m.params || 'Local model'}${m.vision ? ', reads images' : ''}.`,
      // Embedding models can't chat: they stay out of every model list but show in Settings.
      vision: m.vision, thinking: m.thinking, tools: m.tools, params: m.params, size: m.size, hidden: !!s.hidden || m.embedding, embedding: m.embedding,
      ctx: s.ctx || 32768, think: !!s.think, skills: s.skills || [],
    }
  }).filter(m => includeHidden || !m.hidden)
  const claude = CLOUD_MODELS.filter(m => m.kind === 'claude')
  const other = CLOUD_MODELS.filter(m => m.kind !== 'claude')
  return [...claude, ...locals, ...other]
}
function resolveModelId(id) { return ALIASES[id] || id }

async function pullModel(name, onProgress, signal) {
  const res = await fetch(`${OLLAMA}/api/pull`, { method: 'POST', body: JSON.stringify({ model: name, stream: true }), signal })
  if (!res.ok) throw new Error(`Ollama could not pull ${name}: ${(await res.text()).slice(0, 200)}`)
  const reader = res.body.getReader(), dec = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let nl
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl); buf = buf.slice(nl + 1)
      if (!line.trim()) continue
      const o = JSON.parse(line)
      if (o.error) throw new Error(o.error)
      onProgress({ status: o.status, completed: o.completed, total: o.total })
    }
  }
  localCache.at = 0
}
async function deleteModel(name) {
  const res = await fetch(`${OLLAMA}/api/delete`, { method: 'DELETE', body: JSON.stringify({ model: name }) })
  if (!res.ok) throw new Error(`Ollama could not remove ${name}: ${(await res.text()).slice(0, 200)}`)
  localCache.at = 0
}

// ---------- skills (read from your Claude skills folder) ----------
const SKILLS_DIR = path.join(HOME, '.claude', 'skills')
const BUILTIN_SKILLS_DIR = path.join(__dirname, 'builtin-skills')
function listSkills({ userDataDir } = {}) {
  const manager = userDataDir ? new SkillManager(userDataDir) : null
  return listAvailableSkills({ roots: [BUILTIN_SKILLS_DIR, SKILLS_DIR], builtinRoots: [BUILTIN_SKILLS_DIR], manager })
}
function skillText(name, { userDataDir } = {}) {
  const manager = userDataDir ? new SkillManager(userDataDir) : null
  const skill = listSkills({ userDataDir }).find(x => x.id === name || x.name === name || x.dir === name)
  if (!skill) return ''
  const body = skill.managed ? manager.loadInstructions(skill.id) : parseSkill(fs.readFileSync(path.join(skill.path, 'SKILL.md'), 'utf8')).instructions
  return body ? `# Skill: ${skill.name}\n${body.trim()}`.slice(0, 48_000) : ''
}
function skillContext(name, { userDataDir, request = '', maxChars = 8000, maxResources = 3 } = {}) {
  const skill = listSkills({ userDataDir }).find(x => x.id === name || x.name === name || x.dir === name)
  if (!skill?.enabled) return { text: '', resources: [], chars: 0 }
  const body = skillText(skill.id, { userDataDir }).replace(/^# Skill: [^\n]+\n/, '')
  return buildSkillContext({ ...skill, instructions: body }, {
    request, maxChars, maxResources,
    readResource: relative => readSkillResource(skill.id, relative, { userDataDir }),
  })
}
function readSkillResource(name, relative, { userDataDir } = {}) {
  const manager = userDataDir ? new SkillManager(userDataDir) : null
  const skill = listSkills({ userDataDir }).find(x => x.id === name || x.name === name || x.dir === name)
  if (!skill?.enabled) throw new Error('Skill is not enabled')
  if (skill.managed) return manager.readResource(skill.id, relative)
  const root = fs.realpathSync(skill.path), file = path.resolve(root, ...safeRelative(relative).split('/'))
  const rel = path.relative(root, file)
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error('Skill resource not found')
  const actual = fs.realpathSync(file), actualRel = path.relative(root, actual)
  if (actualRel === '..' || actualRel.startsWith(`..${path.sep}`) || path.isAbsolute(actualRel)) throw new Error('Skill resource resolves outside its folder')
  if (fs.statSync(actual).size > 512 * 1024) throw new Error('Skill resource exceeds the 512 KB read limit')
  return fs.readFileSync(actual, 'utf8')
}

// ---------- Claude connectors ----------
// Connectors Claude may use without asking: literature and reference lookups only.
// Mail, calendar, Drive/Docs, trading, music and anything else stay blocked in Quorum.
const RESEARCH_MCP = /pubmed|zotero|biorxiv|scite|consensus|chembl|clinical.?trials|c-trials|open.?targets|icd-10|human atlas|elicit|openalex|alphaxiv|scholar/i
let mcpNames = null
// Claude Code names a server's tools mcp__<name with anything but letters, digits, _ and - turned into _>__<tool>.
const mcpRule = name => 'mcp__' + name.replace(/[^A-Za-z0-9_-]/g, '_')
// Read the connector list from Claude Code's startup message, then stop it before it asks the model anything.
function listMcpServers(cwd) {
  if (mcpNames) return Promise.resolve(mcpNames)
  return new Promise(resolve => {
    let buf = '', done = false
    const p = spawn(claudePath(), ['-p', '--output-format', 'stream-json', '--verbose', '--model', 'haiku'], { cwd, env: backendEnv(), windowsHide: true })
    const finish = names => { if (done) return; done = true; try { p.kill() } catch {} ; if (names) mcpNames = names; resolve(names || []) }
    p.stdout.on('data', d => {
      buf += d
      const lines = buf.split('\n'); buf = lines.pop()
      for (const line of lines) { try { const j = JSON.parse(line); if (j.type === 'system' && j.subtype === 'init') finish((j.mcp_servers || []).map(s => s.name)) } catch {} }
    })
    p.on('error', () => finish(null)); p.on('close', () => finish(null))
    p.stdin.end('.')
    setTimeout(() => finish(null), 45000)
  })
}
async function researchToolRules(cwd) {
  return (await listMcpServers(cwd)).filter(n => RESEARCH_MCP.test(n)).map(mcpRule)
}
// The connector list for Settings: every server Claude Code has, marked if it's in the automatic research set.
async function listConnectors(cwd, fresh) {
  if (fresh) mcpNames = null
  return (await listMcpServers(cwd)).map(name => ({ name, research: RESEARCH_MCP.test(name) }))
}
// allowed: null means the automatic research set, otherwise the exact list of server names the person picked.
async function connectorRules(cwd, allowed) {
  if (!Array.isArray(allowed)) return researchToolRules(cwd)
  return allowed.map(mcpRule)
}
const COMMAND_NAME = /^[A-Za-z0-9_.+-]+$/

function claudePath() {
  const local = path.join(HOME, '.local', 'bin', 'claude.exe')
  return fs.existsSync(local) ? local : 'claude'
}

// Run a child process, feed it stdin, stream stdout lines, and allow cancelling its full process tree.
function terminateTree(child) {
  if (!child || child.killed) return
  if (process.platform === 'win32' && child.pid) {
    try {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, shell: false, stdio: 'ignore' })
      killer.on('error', () => { try { child.kill() } catch {} })
      killer.on('close', code => { if (code !== 0) { try { child.kill() } catch {} } })
      return
    } catch {}
  }
  try { child.kill('SIGTERM') } catch { try { child.kill() } catch {} }
}

// onAlive: called for any output at all, so a caller can tell a busy program from a hung one.
function runProcess(cmd, args, { cwd, stdin, onLine, onAlive, signal, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env: backendEnv(process.env, env), windowsHide: true })
    let out = ''
    let err = ''
    let buf = ''
    const abort = () => terminateTree(child)
    if (signal?.aborted) { abort(); return resolve({ code: null, out: '', err: '', aborted: true }) }
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      onAlive?.()
      out += chunk
      if (!onLine) return
      buf += chunk
      let nl
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '')
        buf = buf.slice(nl + 1)
        onLine(line)
      }
    })
    child.stderr.on('data', chunk => { onAlive?.(); err += chunk })
    child.stdin.on('error', () => {}) // the program quit before reading its input; 'close' reports why
    child.on('error', e => reject(new Error(`Could not start ${path.basename(cmd)}: ${e.message}`)))
    child.on('close', code => {
      signal?.removeEventListener('abort', abort)
      if (buf && onLine) onLine(buf)
      if (signal?.aborted) return resolve({ code, out, err, aborted: true })
      resolve({ code, out, err })
    })
    if (stdin !== undefined) child.stdin.end(stdin, 'utf8')
    else child.stdin.end()
  })
}

function transcriptOf(turns, system) {
  const head = system ? `Instructions to follow:\n${system}\n\n---\n\n` : ''
  if (turns.length === 1) return head + turns[0].content
  return head + turns.map(t => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content}`).join('\n\n') +
    '\n\nAnswer the last User message.'
}

const IMAGE_TOKENS = 1200 // rough cost of one attached image
const CTX_BUCKETS = [4096, 8192, 16384, 32768, 65536, 131072]
function computeAdaptiveCtx(messages, tools, maxCtx = 32768) {
  const cap = Math.max(4096, Number(maxCtx) || 32768)
  const msgChars = (messages || []).reduce((n, m) => n + (m.content?.length || 0) + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0), 0)
  const toolChars = tools?.defs ? JSON.stringify(tools.defs).length : 0
  const images = (messages || []).reduce((n, m) => n + (m.images?.length || 0), 0)
  const estimatedTokens = Math.ceil((msgChars + toolChars) / 3.5) + images * IMAGE_TOKENS + 2048
  const bucket = CTX_BUCKETS.find(b => b >= estimatedTokens) || cap
  return Math.min(cap, bucket)
}

// Keeps reporting progress while a slow tool (a script, a download) runs.
async function whileAlive(promise, onAlive) {
  const timer = setInterval(onAlive, 10_000)
  try { return await promise } finally { clearInterval(timer) }
}

// turns: [{ role, content, images?: [absolute paths] }]
async function runOllama({ model, turns, system, ctx, think, format, tools, keepAlive, onText, onActivity = () => {}, onAlive = () => {}, signal }) {
  const messages = []
  if (system) messages.push({ role: 'system', content: system })
  for (const t of turns) {
    const m = { role: t.role, content: t.content }
    if (t.images?.length) m.images = t.images.map(p => fs.readFileSync(p).toString('base64'))
    messages.push(m)
  }
  let shown = '' // text from earlier rounds (before tool calls)
  const usage = { promptTokens: 0, completionTokens: 0 }
  const seen = new Map() // call signature -> times run
  let stuck = false, nudged = false
  let minCtx = 0, partial = '' // set when an answer ran out of room and is being written again with more
  // Keep the conversation inside the model's memory: past this, the oldest tool output is dropped.
  const budget = Math.round((ctx || 8192) * 2.6)
  const size = () => messages.reduce((n, m) => n + (m.content?.length || 0) + JSON.stringify(m.tool_calls || '').length, 0)
  const trim = () => {
    for (const m of messages) {
      if (size() <= budget) break
      if (m.role === 'tool' && !m.trimmed) { m.content = '(Earlier tool output removed to save memory. Run the tool again if you still need it.)'; m.trimmed = true; if (m.sig) seen.delete(m.sig) }
    }
  }
  // Gemma sometimes leaks its thinking markers ("thought" / "<channel|>") into the answer.
  const tidy = s => s.replace(/(^|\n)[ \t]*thought[ \t]*\n+[ \t]*<channel\|>/g, '$1').replace(/<\|?channel\|?>/g, '')
  for (let round = 0; ; round++) {
    const toolsNow = tools && round < 15 && !stuck
    trim()
    const effectiveCtx = Math.max(minCtx, computeAdaptiveCtx(messages, toolsNow ? tools : null, ctx || 32768))
    let res
    try {
      res = await fetch(`${OLLAMA}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, stream: true, think: !!think, ...(keepAlive !== undefined ? { keep_alive: keepAlive } : {}), messages: messages.map(({ role, content, tool_calls, tool_name, images }) => ({ role, content, ...(tool_calls ? { tool_calls } : {}), ...(tool_name ? { tool_name } : {}), ...(images ? { images } : {}) })), ...(format ? { format } : {}), ...(toolsNow ? { tools: tools.defs } : {}),
          options: { temperature: 0.2, num_ctx: effectiveCtx } }),
        signal,
      })
    } catch (e) {
      if (signal?.aborted) return { text: shown, aborted: true, usage: { ...usage, providerReported: usage.promptTokens + usage.completionTokens > 0 } }
      throw new Error('Could not reach Ollama. Is it running? It should be in the system tray.')
    }
    if (!res.ok) throw new Error(`Ollama answered ${res.status}: ${(await res.text()).slice(0, 300)}`)
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let buf = '', text = '', full = false
    const calls = []
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        onAlive()
        buf += dec.decode(value, { stream: true })
        let nl
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl)
          buf = buf.slice(nl + 1)
          if (!line.trim()) continue
          const o = JSON.parse(line)
          if (o.error) throw new Error(`Ollama: ${o.error}`)
          if (o.done) {
            full = o.done_reason === 'length'
            usage.promptTokens += Number(o.prompt_eval_count || 0)
            usage.completionTokens += Number(o.eval_count || 0)
          }
          if (o.message?.tool_calls?.length) calls.push(...o.message.tool_calls)
          const piece = o.message?.content ?? ''
          if (piece) { text += piece; if (text.length >= partial.length) onText(tidy(shown + text)) }
        }
      }
    } catch (e) {
      if (signal?.aborted) return { text: shown + (text.length >= partial.length ? text : partial), aborted: true, usage: { ...usage, providerReported: usage.promptTokens + usage.completionTokens > 0 } }
      throw e
    }
    // The memory window filled up before the answer ended: write it again with the model's full window.
    const maxCtx = Math.max(4096, Number(ctx) || 32768)
    if (full && effectiveCtx < maxCtx) { minCtx = maxCtx; partial = text; round--; continue }
    partial = ''
    // A model that announces it will look at something and then stops gets one push to actually do it.
    if (!calls.length && toolsNow && !nudged && /\b(I will|I'll|Let me|I am going to|I'm going to)\b[^.]{0,160}\b(start|begin|look|explor|read|list|check|examin|search|open|inspect|review|analy)/i.test(text.slice(-400))) {
      nudged = true
      messages.push({ role: 'assistant', content: text }, { role: 'user', content: 'Go ahead and do that now with your tools, then give the full answer.' })
      if (text.trim()) shown += text.trim() + '\n\n'
      continue
    }
    if (!calls.length || !toolsNow) return { text: tidy(shown + text), ...(full ? { truncated: true } : {}), usage: { ...usage, providerReported: usage.promptTokens + usage.completionTokens > 0 } }
    messages.push({ role: 'assistant', content: text, tool_calls: calls })
    if (text.trim()) shown += text.trim() + '\n\n'
    for (const c of calls) {
      const name = c.function?.name
      let args = c.function?.arguments || {}
      if (typeof args === 'string') { try { args = JSON.parse(args) } catch { args = {} } }
      // Small models can loop on the same call; refuse repeats and make them answer.
      const sig = name + JSON.stringify(args)
      const n = (seen.get(sig) || 0) + 1; seen.set(sig, n)
      if (n >= 3) stuck = true
      const out = n > 1 ? `You already ran ${name} with these arguments. Don't repeat it. Use what you have, or tell the user what you couldn't do.` : (onActivity(tools.describe(name, args)), await whileAlive(tools.call(name, args), onAlive))
      if (signal?.aborted) return { text: shown, aborted: true, usage: { ...usage, providerReported: usage.promptTokens + usage.completionTokens > 0 } }
      messages.push({ role: 'tool', content: out.slice(0, Math.max(6000, Math.round(budget / 3))), tool_name: name, sig })
    }
  }
}

// Claude Code headless: loads CLAUDE.md, skills, plugins and MCP servers like a normal session.
// level: { full } or { commands: ['node', ...] } from the permission levels in Settings. connectors: see connectorRules.
async function runClaude({ model, prompt, sessionId, cwd, extraDirs = [], level, connectors = null, system, onText, onActivity, onFile, onAlive, signal }) {
  level = level || { commands: [] }
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--model', model]
  for (const d of extraDirs) args.push('--add-dir', d)
  if (sessionId) args.push('--resume', sessionId)
  if (system) args.push('--append-system-prompt', system)
  if (level.full) {
    args.push('--permission-mode', 'bypassPermissions')
  } else {
    // Every level: read, search, edit files in the working folder, use skills, web and the allowed connectors.
    // A level's commands are added as Bash(<command>:*); any other command stays blocked.
    const tools = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'NotebookEdit', 'Skill', 'WebSearch', 'WebFetch', 'TodoWrite', 'ToolSearch', ...await connectorRules(cwd, connectors)]
    for (const c of level.commands || []) if (COMMAND_NAME.test(c)) tools.push(`Bash(${c}:*)`)
    args.push('--permission-mode', 'acceptEdits', '--allowedTools', tools.join(','))
  }
  let text = ''
  let newSession = sessionId || null
  let cost = null
  let errorText = null
  const r = await runProcess(claudePath(), args, {
    cwd, stdin: prompt, signal, onAlive,
    onLine: line => {
      let o
      try { o = JSON.parse(line) } catch { return }
      if (o.session_id) newSession = o.session_id
      if (o.type === 'stream_event' && o.event?.type === 'content_block_delta' && o.event.delta?.type === 'text_delta') {
        text += o.event.delta.text
        onText(text)
      } else if (o.type === 'stream_event' && o.event?.type === 'message_start' && text && !text.endsWith('\n\n')) {
        text += '\n\n'
      } else if (o.type === 'assistant') {
        for (const b of o.message?.content ?? []) {
          if (b.type !== 'tool_use') continue
          onActivity?.(describeTool(b))
          const f = b.input?.file_path || b.input?.notebook_path
          if (f && (b.name === 'Write' || b.name === 'Edit' || b.name === 'NotebookEdit')) onFile?.(path.resolve(cwd, f))
        }
      } else if (o.type === 'result') {
        cost = o.total_cost_usd ?? null
        if (o.is_error) errorText = o.result || 'Claude Code reported an error.'
        else if (o.result && !text.trim()) { text = o.result; onText(text) }
      }
    },
  })
  if (r.aborted) return { text, sessionId: newSession, aborted: true, cost }
  if (errorText) throw new Error(errorText)
  if (r.code !== 0 && !text) throw new Error(`Claude Code exited with ${r.code}. ${r.err.slice(-500)}`)
  return { text, sessionId: newSession, cost }
}

function describeTool(b) {
  const i = b.input || {}
  switch (b.name) {
    case 'Skill': return `Using skill: ${i.skill ?? ''}`
    case 'Read': return `Reading ${path.basename(i.file_path ?? '')}`
    case 'Write': return `Writing ${path.basename(i.file_path ?? '')}`
    case 'Edit': return `Editing ${path.basename(i.file_path ?? '')}`
    case 'Glob': case 'Grep': return `Searching files`
    case 'Bash': return `Running ${String(i.command ?? '').split(/\s+/).slice(0, 3).join(' ')}`
    case 'WebSearch': return `Searching the web: ${i.query ?? ''}`
    case 'WebFetch': return `Reading a web page`
    default: return b.name.startsWith('mcp__') ? `Using ${b.name.split('__')[1]}: ${b.name.split('__').slice(2).join(' ')}` : `Using ${b.name}`
  }
}

function agentWorkdir(userData) {
  const dir = path.join(userData, 'agent-workdir')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function buildCliSpec({ kind, folder, extraDirs = [], level, images = [], userData }) {
  const cwd = folder && fs.existsSync(folder) ? folder : agentWorkdir(userData)
  const open = cwd === folder
  // Gemini: reads always; edits at every level (like Claude's); any command only at "allow everything".
  const gMode = !open ? 'plan' : level?.full ? 'yolo' : 'auto_edit'
  // Codex can't limit commands by name: read-only at levels without commands, its workspace sandbox when commands are allowed.
  const cMode = !open ? 'read-only' : level?.full ? 'danger-full-access' : level?.commands?.length ? 'workspace-write' : 'read-only'
  const args = kind === 'gemini'
    ? [path.join(NPM, '@google', 'gemini-cli', 'bundle', 'gemini.js'), '-p', ' ', '--approval-mode', gMode, '-o', 'text',
       ...(open ? ['--skip-trust', ...extraDirs.flatMap(d => ['--include-directories', d])] : [])]
    : [path.join(NPM, '@openai', 'codex', 'bin', 'codex.js'), 'exec', '--sandbox', cMode, '-C', cwd, ...(open ? extraDirs.flatMap(d => ['--add-dir', d]) : []), '--skip-git-repo-check', '--ephemeral',
       ...(images || []).flatMap(p => ['-i', p])]
  return { cmd: 'node', args, cwd, open, mode: kind === 'gemini' ? gMode : cMode }
}

// folder: when set, the CLI works in the chat's folder at the chat's permission level; otherwise read-only in an empty folder.
async function runCli({ kind, turns, system, images, onText, onAlive, signal, userData, folder, extraDirs = [], level }) {
  const spec = buildCliSpec({ kind, folder, extraDirs, level, images, userData })
  let text = ''
  const r = await runProcess(spec.cmd, spec.args, {
    cwd: spec.cwd, stdin: transcriptOf(turns, system), signal, onAlive,
    onLine: line => {
      if (kind === 'gemini' && /^(Warning: 256-color|Ripgrep is not available)/.test(line)) return
      text += (text ? '\n' : '') + line
      onText(text)
    },
  })
  if (r.aborted) return { text, aborted: true }
  if (r.code !== 0) {
    const name = kind === 'gemini' ? 'Gemini CLI' : 'Codex CLI'
    throw new Error(`${name} exited with ${r.code}: ${(r.err || r.out).slice(-500)}\nIf it asks you to sign in, run "${kind}" once in a terminal.`)
  }
  return { text: text.trim() }
}

const CHECK_RULES = `You are checking an answer written by another AI model for a life-science researcher.
Compare the answer with the question and, if given, the attached files.
Report only real problems: wrong or changed numbers, n or p values; claims not in the source;
important omissions (for example a dropped non-significant result); code that would not run or
computes the wrong thing; instructions in the question that were not followed.
Quote the exact text for each problem and give the correction. Do not rewrite the whole answer
and do not comment on style. If there are no problems, reply only: "Looks good."`

const COMPARE_RULES = `Several AI models answered the same question for a life-science researcher. Compare them.
Use these headings, and keep each part short:
## Where they agree
## Where they disagree
For each disagreement, say which answer is better supported and why, or that it can't be settled without checking.
## Claims to verify
Specific facts, numbers or citations that any answer states and that should be checked before use. Quote them.
## Best combined answer
A short answer that keeps what is right in each. Do not add new claims of your own without marking them.
Refer to the answers by model name. Do not comment on style.`

module.exports = {
  listModels, resolveModelId, ollamaModels, pullModel, deleteModel, listSkills, skillText, skillContext, readSkillResource,
  runOllama, runClaude, runCli, runProcess, buildCliSpec, computeAdaptiveCtx, transcriptOf, CHECK_RULES, COMPARE_RULES, claudePath, researchToolRules, listConnectors, IMAGE_EXT,
}
