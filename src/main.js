// Quorum: main process. Owns the window, chat and project storage, file reading and model calls.
const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { execFile } = require('node:child_process')
const B = require('./backends')

// Test mode (QUORUM_TEST=<folder>): throwaway data folder; QUORUM_SCRIPT=<file.js> drives the window, then quits.
const TEST = process.env.QUORUM_TEST
if (TEST) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-test-'))
  if (process.env.QUORUM_SEED) fs.cpSync(process.env.QUORUM_SEED, path.join(tmp, 'chats'), { recursive: true })
  app.setPath('userData', tmp)
}
else if (!app.requestSingleInstanceLock()) app.quit()
else {
  // The app was called Model Hub before; bring its chats and settings across once.
  const old = path.join(app.getPath('appData'), 'Model Hub')
  const now = app.getPath('userData')
  if (old !== now && fs.existsSync(path.join(old, 'chats')) && !fs.existsSync(path.join(now, 'chats'))) {
    fs.cpSync(path.join(old, 'chats'), path.join(now, 'chats'), { recursive: true })
    if (fs.existsSync(path.join(old, 'settings.json'))) fs.copyFileSync(path.join(old, 'settings.json'), path.join(now, 'settings.json'))
  }
}

const USER = () => app.getPath('userData')
const CHATS = () => path.join(USER(), 'chats')
const SETTINGS = () => path.join(USER(), 'settings.json')
const PROJECTS = () => path.join(USER(), 'projects.json')
const MAX_FILE_CHARS = 90_000
const running = new Map() // chatId -> AbortController
const pulls = new Map() // model name -> AbortController
let win

// ---------- settings and storage ----------
const DEFAULT_SETTINGS = {
  defaultModel: 'claude-sonnet',
  defaultCwd: path.join(os.homedir(), 'Documents'),
  permission: 'safe',
  theme: 'dark', accent: 'teal', fontSize: 'normal', sendKey: 'enter',
  displayName: '', aboutMe: '', responseStyle: '',
  quorumModels: ['claude-sonnet', 'ollama:gemma4-26b-32k', 'gemini'], autoCompare: true,
  localModels: {}, prompts: [],
  // Permission levels for Claude. Every level can read, edit and search files, use skills, the web and the allowed connectors.
  permissionLevels: [
    { id: 'safe', label: 'Safe', description: 'Read, search and edit files in the folder; skills, web and connectors', commands: [] },
    { id: 'figures', label: 'Figures', description: 'Safe, plus running node and python scripts (figure builds, analyses)', commands: ['node', 'python', 'python3', 'py'] },
    { id: 'full', label: 'Full', description: 'Everything, including any command. Only for folders you trust', full: true },
  ],
  connectors: null, // null: the automatic research set; otherwise the list of connector names Claude may use
  judgeModel: 'claude-sonnet', // compares quorum answers and runs "Check"
  compareRules: B.COMPARE_RULES, checkRules: B.CHECK_RULES,
  starters: [
    { title: 'Summarize a paper', text: 'Summarize the attached paper for lab meeting in about 200 words, with the key numbers and p values exactly as written, and list the limitations.', modelId: 'ollama:gemma4-26b-32k' },
    { title: 'Write an analysis script', text: "Write a Python script that reads my CSV, averages wells within each sample, compares groups with Welch's t-test and saves a boxplot.", modelId: 'ollama:gemma4-26b-32k' },
    { title: 'Review a manuscript', text: 'Do a full review of the attached manuscript: inconsistent numbers between sections, claims the data do not support, statistics problems and reporting gaps.', modelId: 'claude-sonnet' },
    { title: 'Ask the quorum', text: 'What are the strongest objections a reviewer could raise to this argument, and how would you answer each?', quorum: true },
  ],
  bounds: null,
}
const levelOf = id => { const l = getSettings().permissionLevels; return l.find(x => x.id === id) || l[0] || { commands: [] } }
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1), 'utf8')
  fs.renameSync(tmp, file)
}
function getSettings() {
  const s = { ...DEFAULT_SETTINGS, ...readJson(SETTINGS(), {}) }
  s.defaultModel = B.resolveModelId(s.defaultModel)
  s.quorumModels = s.quorumModels.map(B.resolveModelId)
  if (!Array.isArray(s.permissionLevels) || !s.permissionLevels.length) s.permissionLevels = DEFAULT_SETTINGS.permissionLevels
  if (!s.compareRules?.trim()) s.compareRules = B.COMPARE_RULES
  if (!s.checkRules?.trim()) s.checkRules = B.CHECK_RULES
  return s
}
function setSettings(patch) {
  const cur = getSettings()
  if (patch.localModels) patch = { ...patch, localModels: { ...cur.localModels, ...patch.localModels } }
  const s = { ...cur, ...patch }
  writeJson(SETTINGS(), s)
  return s
}

const getProjects = () => readJson(PROJECTS(), [])
const saveProjects = list => writeJson(PROJECTS(), list)
const getProject = id => (id ? getProjects().find(p => p.id === id) : null) || null
const newId = p => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

const chatFile = id => path.join(CHATS(), `${id.replace(/[^\w-]/g, '')}.json`)
function loadChat(id) {
  const c = readJson(chatFile(id), null)
  if (c) {
    c.modelId = B.resolveModelId(c.modelId)
    for (const m of c.messages) if (m.modelId) m.modelId = B.resolveModelId(m.modelId)
  }
  return c
}
function saveChat(chat) {
  chat.updated = Date.now()
  writeJson(chatFile(chat.id), chat)
  return chat
}
function chatCost(c) {
  let sum = 0
  for (const m of c.messages || []) {
    sum += m.cost || 0
    for (const a of m.answers || []) sum += a.cost || 0
    sum += m.compare?.cost || 0
  }
  return sum
}
function listChats() {
  fs.mkdirSync(CHATS(), { recursive: true })
  return fs.readdirSync(CHATS())
    .filter(f => f.endsWith('.json'))
    .map(f => readJson(path.join(CHATS(), f), null))
    .filter(Boolean)
    .map(c => ({ id: c.id, title: c.title, updated: c.updated, modelId: B.resolveModelId(c.modelId), pinned: !!c.pinned, projectId: c.projectId || null }))
    .sort((a, b) => (b.pinned - a.pinned) || (b.updated - a.updated))
}
function newChat({ modelId, projectId } = {}) {
  const s = getSettings()
  const p = getProject(projectId)
  return saveChat({ id: newId('c'), title: 'New chat', created: Date.now(), projectId: p?.id || null,
    modelId: B.resolveModelId(modelId || p?.modelId || s.defaultModel), cwd: null, permission: null, instructions: '',
    claudeSessionId: null, claudeSyncedCount: 0, messages: [] })
}
// What actually applies to a chat: its own setting, else its project's, else the app default.
function effective(chat) {
  const s = getSettings(), p = getProject(chat.projectId)
  const parts = []
  if (s.aboutMe.trim()) parts.push(`About the user:\n${s.aboutMe.trim()}`)
  if (s.responseStyle.trim()) parts.push(`How to respond:\n${s.responseStyle.trim()}`)
  if (p?.instructions?.trim()) parts.push(`Project "${p.name}":\n${p.instructions.trim()}`)
  if (chat.instructions?.trim()) parts.push(`For this chat:\n${chat.instructions.trim()}`)
  return {
    cwd: chat.cwd || p?.cwd || s.defaultCwd,
    permission: chat.permission || p?.permission || s.permission,
    instructions: parts.join('\n\n'),
    project: p,
  }
}
const msgId = () => newId('m')

// ---------- reading attached files ----------
function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, windowsHide: true, ...opts }, (e, out, err) =>
      e ? reject(new Error(err || e.message)) : resolve(out)))
}
function findPdftotext() {
  const base = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages')
  try {
    for (const d of fs.readdirSync(base).filter(n => n.startsWith('oschwartz10612.Poppler'))) {
      const root = path.join(base, d)
      for (const v of fs.readdirSync(root)) {
        const exe = path.join(root, v, 'Library', 'bin', 'pdftotext.exe')
        if (fs.existsSync(exe)) return exe
      }
    }
  } catch {}
  return 'pdftotext'
}
function findPandoc() {
  const home = os.homedir()
  for (const p of [path.join(home, 'anaconda3', 'Scripts', 'pandoc.exe'), path.join(home, 'anaconda3', 'Library', 'bin', 'pandoc.exe'),
    path.join(home, 'miniconda3', 'Scripts', 'pandoc.exe'), path.join(process.env.LOCALAPPDATA || '', 'Pandoc', 'pandoc.exe'),
    'C:\\Program Files\\Pandoc\\pandoc.exe']) if (fs.existsSync(p)) return p
  return 'pandoc'
}
async function extractText(file) {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.pdf') return run(findPdftotext(), ['-layout', file, '-'])
  if (ext === '.docx') return run(findPandoc(), [file, '-t', 'gfm', '--wrap=none'])
  return fs.readFileSync(file, 'utf8')
}
async function readAttachments(files) {
  const out = []
  for (const f of files) {
    if (B.IMAGE_EXT.test(f)) { out.push({ name: path.basename(f), path: f, image: true, chars: 0 }); continue }
    let text
    try { text = await extractText(f) } catch (e) { throw new Error(`Could not read ${path.basename(f)}: ${e.message}`) }
    out.push({ name: path.basename(f), path: f, chars: text.length, text })
  }
  return out
}

// ---------- building what each model sees ----------
let modelCache = []
async function models({ fresh = false } = {}) {
  modelCache = await B.listModels(getSettings().localModels, { includeHidden: true, fresh })
  return modelCache
}
const modelInfo = id => modelCache.find(m => m.id === B.resolveModelId(id)) || { id, label: id, kind: 'missing' }
const send = (channel, payload) => win && !win.isDestroyed() && win.webContents.send(channel, payload)

function userContent(msg, { inlineFiles }) {
  const docs = (msg.files || []).filter(f => !f.image)
  const images = (msg.files || []).filter(f => f.image)
  let out = msg.text
  if (docs.length) {
    out += inlineFiles
      ? '\n\n' + docs.map(f => `--- File: ${f.name} ---\n${f.text ?? `(too long to include; path: ${f.path})`}\n--- End of ${f.name} ---`).join('\n\n')
      : `\n\nAttached files (read them as needed):\n${docs.map(f => `- ${f.path}`).join('\n')}`
  }
  if (images.length && !inlineFiles) out += `\n\nAttached images (look at them with the Read tool):\n${images.map(f => `- ${f.path}`).join('\n')}`
  return out
}
// A quorum turn becomes one assistant turn for later questions: the comparison if there is one, else every answer.
function quorumText(m) {
  if (m.compare?.text && !m.compare.failed) return `(Several models answered; this is Claude's comparison of them.)\n\n${m.compare.text}`
  return m.answers.filter(a => !a.failed && a.text).map(a => `Answer from ${modelInfo(a.modelId).label}:\n${a.text}`).join('\n\n---\n\n')
}
function assistantText(m) { return m.role === 'quorum' ? quorumText(m) : m.text }
const isTurn = m => (m.role === 'user' || m.role === 'assistant' || m.role === 'quorum') && !m.failed

function historyTurns(chat, uptoIndex, { vision }) {
  return chat.messages.slice(0, uptoIndex).filter(isTurn).map(m => m.role === 'user'
    ? { role: 'user', content: userContent(m, { inlineFiles: true }), images: vision ? (m.files || []).filter(f => f.image).map(f => f.path) : [] }
    : { role: 'assistant', content: assistantText(m) })
}

function claudePrompt(chat, uptoIndex, { useSession }) {
  const msgs = chat.messages.slice(0, uptoIndex).filter(isTurn)
  const current = msgs.at(-1)
  const synced = useSession && chat.claudeSessionId ? chat.claudeSyncedCount : 0
  const between = chat.messages.slice(synced, uptoIndex - 1).filter(isTurn)
  const needsInline = f => /\.docx$/i.test(f.name)
  const own = current.files?.some(needsInline)
    ? userContent({ ...current, files: current.files.filter(needsInline) }, { inlineFiles: true }) +
      (current.files.some(f => !needsInline(f)) ? userContent({ text: '', files: current.files.filter(f => !needsInline(f)) }, { inlineFiles: false }) : '')
    : userContent(current, { inlineFiles: false })
  const skilled = current.skill ? `Use the ${current.skill} skill.\n\n${own}` : own
  if (!between.length) return skilled
  const label = m => (m.role === 'user' ? 'User' : m.role === 'quorum' ? 'Several models' : `Assistant (${modelInfo(m.modelId).label})`)
  const context = between.map(m => `${label(m)}: ${m.role === 'user' ? userContent(m, { inlineFiles: false }) : assistantText(m)}`).join('\n\n')
  return `Earlier in this chat (some answers came from other models in my Quorum app):\n\n${context}\n\n---\n\n${skilled}`
}

// Run one model into one answer slot. Used for normal answers and for each quorum answer.
async function runSlot(chat, slot, info, upto, signal, { useSession }) {
  const eff = effective(chat)
  const question = chat.messages[upto - 1]
  const images = (question.files || []).filter(f => f.image)
  let lastPush = 0
  const push = () => send('chat:stream', { chatId: chat.id, msgId: slot.id, text: slot.text, activity: slot.activity, outputs: slot.outputs })
  const onText = t => { slot.text = t; const now = Date.now(); if (now - lastPush > 50) { lastPush = now; push() } }
  const onActivity = a => { slot.activity.push(a); push() }
  const onFile = f => { if (!slot.outputs.includes(f)) slot.outputs.push(f); push() }

  if (info.kind === 'missing') throw new Error(`The model "${info.id}" isn't available any more. Pick another one.`)
  if (images.length && !info.vision && info.kind !== 'codex') {
    const vis = modelCache.filter(m => m.vision && !m.hidden).map(m => m.label).join(', ')
    throw new Error(`${info.label} can't look at images. Models here that can: ${vis}.`)
  }
  if (info.kind === 'ollama') {
    const big = (question.files || []).find(f => !f.image && f.chars > MAX_FILE_CHARS)
    if (big) throw new Error(`${big.name} is ${big.chars.toLocaleString()} characters, too long for ${info.label}. Use a Claude model for long files.`)
    const skills = [...new Set([...(info.skills || []), ...(question.skill ? [question.skill] : [])])]
    const system = [eff.instructions, ...skills.map(B.skillText)].filter(Boolean).join('\n\n')
    return B.runOllama({ model: info.model, turns: historyTurns(chat, upto, { vision: info.vision }), system, ctx: info.ctx, think: info.think, onText, signal })
  }
  if (info.kind === 'claude') {
    const r = await B.runClaude({ model: info.model, prompt: claudePrompt(chat, upto, { useSession }), sessionId: useSession ? chat.claudeSessionId : null,
      cwd: eff.cwd, level: levelOf(eff.permission), connectors: getSettings().connectors, system: eff.instructions, onText, onActivity, onFile, signal })
    if (useSession && r.sessionId) { chat.claudeSessionId = r.sessionId; chat.claudeSyncedCount = upto + 1 }
    return r
  }
  const turns = historyTurns(chat, upto, { vision: false })
  if (question.skill) turns[turns.length - 1].content = `Use the ${question.skill} skill.\n\n${turns.at(-1).content}`
  return B.runCli({ kind: info.kind, turns, system: eff.instructions, images: info.kind === 'codex' ? images.map(f => f.path) : [],
    onText, signal, userData: USER() })
}

function finishSlot(slot, r, started) {
  slot.text = r.text || (r.aborted ? '' : '(empty answer)')
  if (r.cost) slot.cost = r.cost
  if (r.aborted) slot.stopped = true
}
function failSlot(slot, e) { slot.failed = true; slot.error = e.message }
function saveRun(chat) {
  const fresh = loadChat(chat.id)
  if (!fresh) return // deleted while answering
  // Keep renames, moves and settings made while answering; take the messages and Claude session from this run.
  saveChat({ ...fresh, messages: chat.messages, modelId: chat.modelId, claudeSessionId: chat.claudeSessionId,
    claudeSyncedCount: chat.claudeSyncedCount, title: fresh.title === 'New chat' ? chat.title : fresh.title })
}
const slot = (modelId, extra = {}) => ({ id: msgId(), role: 'assistant', text: '', modelId, activity: [], outputs: [], at: Date.now(), pending: true, ...extra })

async function sendMessage({ chatId, text, files, modelId, quorum, skill }) {
  const chat = loadChat(chatId)
  if (!chat) throw new Error('Chat not found')
  if (running.has(chatId)) throw new Error('This chat is still answering')
  await models()
  const attached = await readAttachments(files || [])
  const user = { id: msgId(), role: 'user', text, skill: skill || null, at: Date.now(),
    files: attached.map(a => ({ name: a.name, path: a.path, image: !!a.image, chars: a.chars, text: a.image ? undefined : (a.chars <= MAX_FILE_CHARS ? a.text : null) })) }
  if (chat.title === 'New chat') chat.title = text.replace(/\s+/g, ' ').trim().slice(0, 60) || 'New chat'
  if (quorum?.length) {
    const q = { id: msgId(), role: 'quorum', at: Date.now(), pending: true, answers: quorum.map(id => slot(B.resolveModelId(id))), compare: null }
    chat.messages.push(user, q)
    saveChat(chat)
    const ac = new AbortController(); running.set(chatId, ac)
    send('chat:changed', { chatId })
    void answerQuorum(chat, q, ac)
  } else {
    const info = modelInfo(modelId || chat.modelId)
    const reply = slot(info.id)
    chat.messages.push(user, reply)
    chat.modelId = info.id
    saveChat(chat)
    const ac = new AbortController(); running.set(chatId, ac)
    send('chat:changed', { chatId })
    void answer(chat, reply, info, ac)
  }
  return { chatId }
}

async function answer(chat, reply, info, ac) {
  const started = Date.now()
  try {
    finishSlot(reply, await runSlot(chat, reply, info, chat.messages.indexOf(reply), ac.signal, { useSession: true }), started)
  } catch (e) { failSlot(reply, e) } finally {
    reply.pending = false
    reply.seconds = Math.round((Date.now() - started) / 1000)
    running.delete(chat.id)
    saveRun(chat)
    send('chat:changed', { chatId: chat.id })
  }
}

async function answerQuorum(chat, q, ac) {
  const upto = chat.messages.indexOf(q)
  const one = async a => {
    const started = Date.now()
    try { finishSlot(a, await runSlot(chat, a, modelInfo(a.modelId), upto, ac.signal, { useSession: false }), started) } catch (e) { failSlot(a, e) }
    a.pending = false
    a.seconds = Math.round((Date.now() - started) / 1000)
    saveRun(chat)
    send('chat:changed', { chatId: chat.id })
  }
  try {
    // Cloud models run side by side. Local models share one graphics card, so they take turns.
    const local = q.answers.filter(a => modelInfo(a.modelId).kind === 'ollama')
    const cloud = q.answers.filter(a => modelInfo(a.modelId).kind !== 'ollama')
    await Promise.all([...cloud.map(one), (async () => { for (const a of local) await one(a) })()])
    if (getSettings().autoCompare && !ac.signal.aborted && q.answers.filter(a => !a.failed && a.text).length >= 2) await compareInto(chat, q, ac.signal)
  } finally {
    q.pending = false
    running.delete(chat.id)
    saveRun(chat)
    send('chat:changed', { chatId: chat.id })
  }
}

// The comparison and check model: any model, run read-only with no chat history.
async function runJudge(chat, slotObj, prompt, signal) {
  const info = modelInfo(slotObj.modelId)
  const onText = t => { slotObj.text = t; send('chat:stream', { chatId: chat.id, msgId: slotObj.id, text: t, activity: [] }) }
  if (info.kind === 'missing') throw new Error(`The comparison model "${info.id}" isn't available. Pick another in Settings > Quorum.`)
  if (info.kind === 'claude') return B.runClaude({ model: info.model, prompt, cwd: effective(chat).cwd, level: levelOf('safe'), connectors: getSettings().connectors, onText, signal })
  if (info.kind === 'ollama') return B.runOllama({ model: info.model, turns: [{ role: 'user', content: prompt }], ctx: Math.max(info.ctx || 0, 16384), think: info.think, onText, signal })
  return B.runCli({ kind: info.kind, turns: [{ role: 'user', content: prompt }], onText, signal, userData: USER() })
}
const judgeId = () => { const id = B.resolveModelId(getSettings().judgeModel); return modelInfo(id).kind === 'missing' ? 'claude-sonnet' : id }

async function compareInto(chat, q, signal) {
  const i = chat.messages.indexOf(q)
  const question = chat.messages[i - 1]
  const answers = q.answers.filter(a => !a.failed && a.text).map(a => `### ${modelInfo(a.modelId).label}\n${a.text}`).join('\n\n')
  const prompt = `${getSettings().compareRules}\n\n---\n\nQuestion:\n${userContent(question, { inlineFiles: false })}\n\n---\n\nAnswers:\n\n${answers}`
  q.compare = slot(judgeId(), { role: 'compare' })
  saveRun(chat)
  send('chat:changed', { chatId: chat.id })
  const started = Date.now()
  try {
    finishSlot(q.compare, await runJudge(chat, q.compare, prompt, signal), started)
  } catch (e) { failSlot(q.compare, e) }
  q.compare.pending = false
  q.compare.seconds = Math.round((Date.now() - started) / 1000)
}

async function compareQuorum({ chatId, msgId: id }) {
  const chat = loadChat(chatId)
  const q = chat?.messages.find(m => m.id === id && m.role === 'quorum')
  if (!q) throw new Error('Quorum answers not found')
  if (running.has(chatId)) throw new Error('This chat is still answering')
  await models()
  const ac = new AbortController()
  running.set(chatId, ac)
  try { await compareInto(chat, q, ac.signal) } finally { running.delete(chatId); saveRun(chat); send('chat:changed', { chatId }) }
}

// Find an answer anywhere in a chat: a normal message or one inside a quorum turn.
function findAnswer(chat, id) {
  for (let i = 0; i < chat.messages.length; i++) {
    const m = chat.messages[i]
    if (m.id === id) return { ans: m, index: i }
    const a = m.answers?.find(x => x.id === id)
    if (a) return { ans: a, index: i, quorum: m }
  }
  return null
}

async function checkAnswer({ chatId, msgId: id }) {
  const chat = loadChat(chatId)
  const found = chat && findAnswer(chat, id)
  if (!found || found.index < 1) throw new Error('Answer not found')
  if (running.has(chatId)) throw new Error('This chat is still answering')
  await models()
  const { ans, index } = found
  const q = [...chat.messages.slice(0, index)].reverse().find(m => m.role === 'user')
  const files = (q?.files || []).filter(f => !f.image).map(f => `Source file ${f.name}:\n${f.text ?? `(read it at ${f.path})`}`).join('\n\n')
  const prompt = `${getSettings().checkRules}\n\n---\n\nQuestion:\n${q?.text ?? ''}\n\n${files || 'No source file was attached.'}\n\n---\n\nAnswer from ${modelInfo(ans.modelId).label}:\n${ans.text}`
  const check = slot(judgeId(), { role: 'check', checks: ans.id })
  chat.messages.splice(index + 1, 0, check)
  saveChat(chat)
  const ac = new AbortController()
  running.set(chatId, ac)
  send('chat:changed', { chatId })
  const started = Date.now()
  try {
    finishSlot(check, await runJudge(chat, check, prompt, ac.signal), started)
  } catch (e) { failSlot(check, e) } finally {
    check.pending = false
    check.seconds = Math.round((Date.now() - started) / 1000)
    running.delete(chatId)
    saveRun(chat)
    send('chat:changed', { chatId })
  }
}

// ---------- export ----------
function chatMarkdown(chat, onlyId) {
  const label = m => (m.role === 'check' ? 'Claude check' : modelInfo(m.modelId).label)
  if (onlyId) {
    const one = chat.messages.flatMap(m => [m, ...(m.answers || []), ...(m.compare ? [m.compare] : [])]).find(x => x.id === onlyId)
    if (one) return `${one.text}\n`
  }
  const out = [`# ${chat.title}`, '']
  for (const m of chat.messages) {
    if (m.role === 'user') {
      out.push(`**You:** ${m.text}`)
      if (m.files?.length) out.push(`\n_Attached: ${m.files.map(f => f.name).join(', ')}_`)
      out.push('')
    } else if (m.role === 'quorum') {
      for (const a of m.answers) out.push(`## ${label(a)}`, '', a.failed ? `_Failed: ${a.error}_` : a.text, '')
      if (m.compare?.text) out.push('## Comparison (Claude)', '', m.compare.text, '')
    } else if (!m.failed) {
      out.push(`**${label(m)}:**`, '', m.text, '')
    }
  }
  return out.join('\n')
}
async function exportChat({ chatId, format, msgId: only }) {
  const chat = loadChat(chatId)
  if (!chat) throw new Error('Chat not found')
  await models()
  const base = (only ? `${chat.title} - answer` : chat.title).replace(/[\\/:*?"<>|]+/g, '').slice(0, 80) || 'Quorum chat'
  const r = TEST ? { filePath: path.join(TEST, `${base}.${format}`) } : await dialog.showSaveDialog(win, { defaultPath: path.join(effective(chat).cwd, `${base}.${format}`),
    filters: format === 'docx' ? [{ name: 'Word document', extensions: ['docx'] }] : [{ name: 'Markdown', extensions: ['md'] }] })
  if (r.canceled || !r.filePath) return null
  const md = chatMarkdown(chat, only)
  if (format === 'docx') {
    const tmp = path.join(os.tmpdir(), `quorum-export-${Date.now()}.md`)
    fs.writeFileSync(tmp, md, 'utf8')
    try { await run(findPandoc(), [tmp, '-f', 'gfm', '-o', r.filePath]) } catch (e) { throw new Error(`Word export needs pandoc: ${e.message}`) } finally { fs.rmSync(tmp, { force: true }) }
  } else fs.writeFileSync(r.filePath, md, 'utf8')
  return r.filePath
}

// ---------- usage ----------
function usageSummary() {
  const byMonth = {}, byModel = {}
  let total = 0
  const add = (m, at) => {
    if (!m?.cost) return
    const month = new Date(at || m.at || Date.now()).toISOString().slice(0, 7)
    byMonth[month] = (byMonth[month] || 0) + m.cost
    const label = m.role === 'check' ? 'Answer checks' : m.role === 'compare' ? 'Quorum comparisons' : modelInfo(m.modelId).label
    byModel[label] = (byModel[label] || 0) + m.cost
    total += m.cost
  }
  for (const c of listChats()) {
    const chat = loadChat(c.id); if (!chat) continue
    for (const m of chat.messages) { add(m); for (const a of m.answers || []) add(a, m.at); add(m.compare, m.at) }
  }
  return { total, byMonth, byModel }
}

// ---------- tool status ----------
async function toolStatus() {
  const status = {}
  try { const r = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(2000) }); status.ollama = r.ok } catch { status.ollama = false }
  status.claude = fs.existsSync(B.claudePath()) || B.claudePath() === 'claude'
  const npm = path.join(process.env.APPDATA || '', 'npm', 'node_modules')
  status.gemini = fs.existsSync(path.join(npm, '@google', 'gemini-cli'))
  status.codex = fs.existsSync(path.join(npm, '@openai', 'codex'))
  status.pandoc = findPandoc() !== 'pandoc'
  return status
}

// ---------- window ----------
const OVERLAY = { light: { color: '#efede8', symbolColor: '#3a3935' }, dark: { color: '#151514', symbolColor: '#d8d6cf' } }
const themeOf = s => (s.theme === 'system' ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : s.theme)
function applyTheme() {
  const s = getSettings()
  nativeTheme.themeSource = s.theme === 'system' ? 'system' : s.theme
  if (win && !win.isDestroyed()) win.setTitleBarOverlay({ ...OVERLAY[themeOf(s)], height: 40 })
}
function createWindow() {
  const s = getSettings()
  nativeTheme.themeSource = s.theme === 'system' ? 'system' : s.theme
  const t = themeOf(s)
  win = new BrowserWindow({
    width: s.bounds?.width || 1280, height: s.bounds?.height || 860, x: s.bounds?.x, y: s.bounds?.y,
    minWidth: 760, minHeight: 520, show: false, title: 'Quorum',
    backgroundColor: t === 'light' ? '#f7f6f3' : '#1b1b1a',
    titleBarStyle: 'hidden', titleBarOverlay: { ...OVERLAY[t], height: 40 },
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true },
  })
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'))
  win.once('ready-to-show', () => { win.show(); if (TEST && process.env.QUORUM_SCRIPT) { win.webContents.setBackgroundThrottling(false); void runTestScript() } })
  win.on('close', () => { if (!TEST) setSettings({ bounds: win.getBounds() }) })
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' } })
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:')) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url) } })
  nativeTheme.on('updated', () => { applyTheme(); send('theme:changed', themeOf(getSettings())) })
}

async function runTestScript() {
  const wait = ms => new Promise(r => setTimeout(r, ms))
  const js = code => win.webContents.executeJavaScript(code)
  const shot = async name => fs.writeFileSync(path.join(TEST, `${name}.png`), (await win.capturePage()).toPNG())
  const log = []
  try { await require(process.env.QUORUM_SCRIPT)({ wait, js, shot, log, win, userData: USER() }) } catch (e) { log.push(`SCRIPT ERROR: ${e.stack || e.message}`) }
  fs.writeFileSync(path.join(TEST, 'log.txt'), log.join('\n'))
  app.quit()
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus() } })
app.whenReady().then(() => {
  const handle = (ch, fn) => ipcMain.handle(ch, (_e, arg) => fn(arg))
  const existing = p => typeof p === 'string' && path.isAbsolute(p) && fs.existsSync(p)
  handle('models:list', async opts => (await models(opts || {})).filter(m => opts?.includeHidden || !m.hidden))
  handle('settings:get', () => ({ ...getSettings(), resolvedTheme: themeOf(getSettings()) }))
  handle('settings:set', patch => { const s = setSettings(patch); if ('theme' in patch) applyTheme(); return { ...s, resolvedTheme: themeOf(s) } })
  handle('projects:list', () => getProjects())
  handle('project:save', p => {
    const list = getProjects()
    const i = list.findIndex(x => x.id === p.id)
    const clean = { id: p.id || newId('p'), name: (p.name || 'Untitled project').slice(0, 80), cwd: p.cwd || null, permission: p.permission || null,
      modelId: p.modelId || null, instructions: p.instructions || '', collapsed: !!p.collapsed, created: p.created || Date.now() }
    if (i >= 0) list[i] = { ...list[i], ...clean }; else list.push(clean)
    saveProjects(list)
    return clean
  })
  handle('project:delete', id => {
    saveProjects(getProjects().filter(p => p.id !== id))
    for (const c of listChats().filter(c => c.projectId === id)) { const ch = loadChat(c.id); ch.projectId = null; saveChat(ch) }
    return true
  })
  handle('chats:list', () => listChats())
  handle('chat:get', id => { const c = loadChat(id); if (c) { c.isRunning = running.has(id); c.cost = chatCost(c); c.effective = effective(c) } return c })
  handle('chat:create', arg => newChat(typeof arg === 'string' ? { modelId: arg } : arg))
  handle('chat:delete', id => { running.get(id)?.abort(); fs.rmSync(chatFile(id), { force: true }); return true })
  handle('chat:update', ({ id, patch }) => {
    const c = loadChat(id); if (!c) return null
    for (const k of ['title', 'pinned', 'modelId', 'cwd', 'permission', 'instructions', 'projectId']) if (k in patch) c[k] = patch[k]
    if ('cwd' in patch || 'projectId' in patch) { c.claudeSessionId = null; c.claudeSyncedCount = 0 } // a new folder means a new Claude session
    saveChat(c)
    c.cost = chatCost(c); c.effective = effective(c); c.isRunning = running.has(id)
    return c
  })
  handle('chat:send', arg => sendMessage(arg))
  handle('chat:stop', id => { running.get(id)?.abort(); return true })
  handle('chat:check', arg => { void checkAnswer(arg).catch(e => send('app:error', e.message)); return true })
  handle('chat:compare', arg => { void compareQuorum(arg).catch(e => send('app:error', e.message)); return true })
  handle('chat:export', arg => exportChat(arg))
  handle('usage:summary', async () => { await models(); return usageSummary() })
  handle('skills:list', () => B.listSkills())
  handle('connectors:list', fresh => B.listConnectors(getSettings().defaultCwd, !!fresh))
  handle('settings:defaults', () => ({ compareRules: B.COMPARE_RULES, checkRules: B.CHECK_RULES, starters: DEFAULT_SETTINGS.starters, permissionLevels: DEFAULT_SETTINGS.permissionLevels }))
  handle('ollama:pull', name => {
    if (pulls.has(name)) return true
    const ac = new AbortController(); pulls.set(name, ac)
    B.pullModel(name, p => send('ollama:progress', { name, ...p }), ac.signal)
      .then(() => send('ollama:progress', { name, done: true }))
      .catch(e => send('ollama:progress', { name, error: ac.signal.aborted ? 'Cancelled' : e.message }))
      .finally(() => pulls.delete(name))
    return true
  })
  handle('ollama:cancelPull', name => { pulls.get(name)?.abort(); return true })
  handle('ollama:delete', name => B.deleteModel(name))
  handle('file:open', p => (existing(p) ? shell.openPath(p) : 'File not found'))
  handle('file:reveal', p => { if (existing(p)) shell.showItemInFolder(p); return existing(p) })
  handle('dialog:pickFiles', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Documents, data and images', extensions: ['pdf', 'docx', 'md', 'txt', 'csv', 'tsv', 'json', 'py', 'r', 'R', 'tex', 'html', 'xml', 'yaml', 'yml', 'log', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] }, { name: 'All files', extensions: ['*'] }] })
    return r.canceled ? [] : r.filePaths
  })
  handle('dialog:pickFolder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })
  handle('tools:status', () => toolStatus())
  handle('shell:open', url => { if (/^https?:/.test(url)) shell.openExternal(url) })
  createWindow()
})
app.on('window-all-closed', () => { for (const ac of running.values()) ac.abort(); for (const ac of pulls.values()) ac.abort(); app.quit() })
