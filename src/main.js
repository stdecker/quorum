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
  defaultModel: 'auto',
  // Auto mode: tried in this order, cheapest first. Auto never goes past the last one on its own.
  autoLadder: ['ollama:gemma4:e4b', 'ollama:gemma4-26b-32k', 'gemini', 'chatgpt', 'claude-haiku', 'claude-sonnet'],
  autoRouter: 'ollama:gemma4-26b-32k', autoCodeModel: 'ollama:devstral-small-2:24b', autoCheck: true,
  autoCloud: 'chat', // always | chat (ask once per chat) | ask (every time) | never
  // Let other models use the chat's folder, under the chat's permission level (Claude always can).
  fileAccess: { local: true, cloud: false, web: true },
  autoMinutes: 3, // move on when a model hasn't finished in this time (0 = no limit; the last model on the list has none)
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
  // Slides (deck-prep). Empty model ids fall back to the first suitable local model.
  deckModel: 'ollama:gemma4-26b-32k', deckReviewModel: 'ollama:gemma4-26b-32k', deckTemplate: '', deckArc: 'conference-talk', deckMinutes: 12,
  deckPrepDir: '', pythonPath: 'python',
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
  if (!s.autoIntroduced) { s.defaultModel = 'auto'; s.autoIntroduced = true; try { writeJson(SETTINGS(), s) } catch {} }
  s.defaultModel = B.resolveModelId(s.defaultModel)
  if (!Array.isArray(s.autoLadder) || !s.autoLadder.length) s.autoLadder = DEFAULT_SETTINGS.autoLadder
  s.fileAccess = { ...DEFAULT_SETTINGS.fileAccess, ...(s.fileAccess || {}) }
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
const AUTO = { id: 'auto', group: 'Auto', label: 'Auto', kind: 'auto', vision: true, hint: 'Starts on this PC and moves up to a stronger model only when needed.' }
const modelInfo = id => (id === 'auto' ? AUTO : modelCache.find(m => m.id === B.resolveModelId(id)) || { id, label: id, kind: 'missing' })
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
const S = require('./slides')
const A = require('./auto')
const T = require('./localtools')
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

// Folders the user typed as full paths in this chat, up to this answer. They're opened alongside the chat's folder.
function typedDirsFor(chat, upto) {
  const cwd = effective(chat).cwd
  return A.typedDirs(chat.messages.slice(0, upto).filter(m => m.role === 'user').map(m => m.text))
    .filter(d => !cwd || path.relative(path.resolve(cwd), d).startsWith('..') || path.isAbsolute(path.relative(path.resolve(cwd), d)))
}
// A short account of the last exchange, for the router and the check.
function recentContext(chat, upto) {
  const before = chat.messages.slice(0, upto - 1).filter(m => m.role === 'user' || m.role === 'assistant').slice(-2)
  return before.map(m => m.role === 'user' ? `User: ${m.text.slice(0, 600)}` : `Answer (${modelInfo(m.modelId).label}${m.activity?.some(a => /^(Read|Listed|Searched|Ran|Wrote|Edited|Cloned|Pulled|Downloaded) /.test(a)) ? ', worked with files' : ''}): ${(m.text || '').slice(0, 500)}`).join('\n')
}
const workedWithFiles = m => !!m && (m.activity?.some(a => /^(Read|Listed|Searched|Ran|Wrote|Edited|Cloned|Pulled|Downloaded) /.test(a)) || /work with files|files in the chat/.test(m.auto?.why || ''))

const webOK = () => getSettings().fileAccess.web !== false

// Whether a model works in the chat's folder (Claude always does).
function usesFolder(info, eff = null) {
  const fa = getSettings().fileAccess
  const ok = info.kind === 'claude' || (info.kind === 'ollama' && info.tools && fa.local) || (['gemini', 'codex'].includes(info.kind) && fa.cloud)
  return ok && (!eff || (eff.cwd && fs.existsSync(eff.cwd)))
}

// Run one model into one answer slot. Used for normal answers and for each quorum answer.
async function runSlot(chat, slot, info, upto, signal, { useSession, feedback = null }) {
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
    const extra = typedDirsFor(chat, upto)
    const isProject = d => ['.git', 'package.json', 'pyproject.toml'].some(f => fs.existsSync(path.join(d, f)))
    const projects = extra.filter(isProject)
    // A project the user pointed to becomes the working folder, so relative paths mean its files.
    const main = projects.at(-1) || eff.cwd
    const others = [eff.cwd, ...extra].filter(d => d && path.resolve(d) !== path.resolve(main))
    const tools = usesFolder(info, eff) ? T.makeTools({ root: main, extraRoots: others, level: levelOf(eff.permission), readDoc: extractText, onFile, signal, web: webOK(), readChars: Math.round((info.ctx || 8192) * 0.8) }) : null
    const canRun = tools?.defs.some(d => d.function.name === 'run_command')
    const folderNote = tools && [
      `Your working folder is ${main}${projects.length ? ' (the project the user pointed you to; it has the source code)' : ''}. Relative paths mean files there.${others.length ? ` You can also use ${others.join(', ')} with full paths.` : ''}`,
      `Your tools work directly on the user's computer: list_files, read_file and search_files look at files, and edit_file and write_file SAVE changes to the files on disk${canRun ? '; run_command runs allowed commands' : ''}${webOK() ? '. You can also search the web, read web pages, read GitHub (including the user\'s private repositories), search Zenodo, clone and pull git repositories, and download files' : ''}.`,
      'When the user asks you to change, fix, add or implement something in their files, make the change yourself with edit_file (or write_file for a new file), then say what you changed. Don\'t tell them you can\'t edit files, and don\'t give them code to paste instead.',
      'Never claim you read, checked or found something you didn\'t look at with a tool in this answer. Your memory holds only part of a long file: in a big file, use search_files to find the spot, then read_file from a little before that line, and copy old_text for edit_file exactly from what read_file showed.',
      projects.length ? 'To understand or change a program, work in its source files, not its build or dist output.' : '',
      webOK() ? 'When you use the web, put only search terms in queries, never the user\'s private data or file contents.' : '',
      canRun ? '' : 'You cannot run commands or scripts at this chat\'s permission level; if a step needs one, say so in your answer instead of trying.',
    ].filter(Boolean).join(' ')
    const system = [eff.instructions, folderNote, ...skills.map(B.skillText)].filter(Boolean).join('\n\n')
    const turns = historyTurns(chat, upto, { vision: info.vision })
    if (feedback) turns.push({ role: 'assistant', content: feedback.text }, { role: 'user', content: `A check found a problem with that answer: ${feedback.problem} Do it properly now${tools ? ', using your tools (they work on the user\'s files)' : ''}, then give the full answer.` })
    return B.runOllama({ model: info.model, turns, system, ctx: info.ctx, think: info.think, tools, onText, onActivity, signal })
  }
  if (info.kind === 'claude') {
    const r = await B.runClaude({ model: info.model, prompt: claudePrompt(chat, upto, { useSession }), sessionId: useSession ? chat.claudeSessionId : null,
      cwd: eff.cwd, extraDirs: typedDirsFor(chat, upto), level: levelOf(eff.permission), connectors: getSettings().connectors, system: eff.instructions, onText, onActivity, onFile, signal })
    if (useSession && r.sessionId) { chat.claudeSessionId = r.sessionId; chat.claudeSyncedCount = upto + 1 }
    return r
  }
  const turns = historyTurns(chat, upto, { vision: false })
  if (question.skill) turns[turns.length - 1].content = `Use the ${question.skill} skill.\n\n${turns.at(-1).content}`
  return B.runCli({ kind: info.kind, turns, system: eff.instructions, images: info.kind === 'codex' ? images.map(f => f.path) : [],
    ...(usesFolder(info, eff) ? { folder: eff.cwd, extraDirs: typedDirsFor(chat, upto), level: levelOf(eff.permission) } : {}),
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
  saveChat({ ...fresh, messages: chat.messages, modelId: chat.modelId, claudeSessionId: chat.claudeSessionId, cloudOK: chat.cloudOK || fresh.cloudOK || false,
    claudeSyncedCount: chat.claudeSyncedCount, title: fresh.title === 'New chat' ? chat.title : fresh.title })
}
const slot = (modelId, extra = {}) => ({ id: msgId(), role: 'assistant', text: '', modelId, activity: [], outputs: [], at: Date.now(), pending: true, ...extra })

async function sendMessage({ chatId, text, files, modelId, quorum, skill, deck }) {
  const chat = loadChat(chatId)
  if (!chat) throw new Error('Chat not found')
  if (running.has(chatId)) throw new Error('This chat is still answering')
  await models()
  const attached = await readAttachments(files || [])
  const user = { id: msgId(), role: 'user', text, skill: skill || null, at: Date.now(),
    files: attached.map(a => ({ name: a.name, path: a.path, image: !!a.image, chars: a.chars, text: a.image ? undefined : (a.chars <= MAX_FILE_CHARS ? a.text : null) })) }
  if (chat.title === 'New chat') chat.title = text.replace(/\s+/g, ' ').trim().slice(0, 60) || 'New chat'
  if (deck) {
    const prev = [...chat.messages].reverse().find(m => m.role === 'deck' && m.spec)
    const d = slot(deckModelId(modelId), { role: 'deck', stage: 'storyboard', opts: { ...deck, ...(prev && !deck.fresh ? { dir: prev.opts.dir } : {}) } })
    chat.messages.push(user, d)
    saveChat(chat)
    const ac = new AbortController(); running.set(chatId, ac)
    send('chat:changed', { chatId })
    void runDeck(chat, d, ac, () => planDeck(chat, d, user, prev && !deck.fresh ? prev : null, ac.signal))
  } else if (quorum?.length) {
    const q = { id: msgId(), role: 'quorum', at: Date.now(), pending: true, answers: quorum.map(id => slot(B.resolveModelId(id))), compare: null }
    chat.messages.push(user, q)
    saveChat(chat)
    const ac = new AbortController(); running.set(chatId, ac)
    send('chat:changed', { chatId })
    void answerQuorum(chat, q, ac)
  } else if ((modelId || chat.modelId) === 'auto') {
    const reply = slot('auto', { auto: { steps: [] } })
    chat.messages.push(user, reply)
    chat.modelId = 'auto'
    saveChat(chat)
    const ac = new AbortController(); running.set(chatId, ac)
    send('chat:changed', { chatId })
    void autoAnswer(chat, reply, ac)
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

// ---------- slides ----------
// The model that writes storyboards and notes: Settings > Slides, else the chat's model.
function deckModelId(fallback) {
  const ok = id => id && !['missing', 'auto'].includes(modelInfo(id).kind)
  const want = B.resolveModelId(getSettings().deckModel || '')
  if (ok(want)) return want
  const fb = B.resolveModelId(fallback || getSettings().defaultModel)
  return ok(fb) ? fb : (autoRouterId() || 'claude-sonnet')
}
function deckReviewId() {
  const want = B.resolveModelId(getSettings().deckReviewModel || '')
  if (want && modelInfo(want).vision) return want
  return modelCache.find(m => m.kind === 'ollama' && m.vision && !m.hidden)?.id || 'claude-sonnet'
}
const popplerDir = () => { const p = findPdftotext(); return p && path.isAbsolute(p) ? path.dirname(p) : '' }

// Any model, one prompt, text back. Local models get the JSON schema enforced by Ollama.
async function askModel(modelId, prompt, { schema, images = [], cwd, signal, onText = () => {} } = {}) {
  const info = modelInfo(modelId)
  if (info.kind === 'missing') throw new Error(`The model "${modelId}" isn't available. Pick another in Settings > Slides.`)
  if (info.kind === 'ollama') return B.runOllama({ model: info.model, turns: [{ role: 'user', content: prompt, images }], ctx: Math.max(info.ctx || 0, 32768), think: info.think, format: schema, onText, signal })
  const ask = schema ? `${prompt}\n\nJSON schema to follow:\n${JSON.stringify(schema)}` : prompt
  if (info.kind === 'claude') return B.runClaude({ model: info.model, prompt: images.length ? `${ask}\n\nImages (look at them with the Read tool):\n${images.join('\n')}` : ask, cwd, level: levelOf('safe'), connectors: [], onText, signal })
  return B.runCli({ kind: info.kind, turns: [{ role: 'user', content: ask }], images: info.kind === 'codex' ? images : [], onText, signal, userData: USER() })
}

function deckMaterial(chat, upto) {
  // Every document and image the user attached in this chat so far.
  const users = chat.messages.slice(0, upto + 1).filter(m => m.role === 'user')
  const docs = users.flatMap(m => (m.files || []).filter(f => !f.image))
  const figures = [...new Set(users.flatMap(m => (m.files || []).filter(f => f.image).map(f => f.path)))]
  const material = docs.map(f => `--- File: ${f.name} ---\n${f.text ?? `(too long to include: ${f.path})`}\n--- End of ${f.name} ---`).join('\n\n')
  return { material, figures }
}

async function runDeck(chat, d, ac, job) {
  const started = Date.now()
  try { await job() } catch (e) { if (ac.signal.aborted) d.stopped = true; else failSlot(d, e) } finally {
    d.pending = false
    d.seconds = Math.round((Date.now() - started) / 1000)
    running.delete(chat.id)
    saveRun(chat)
    send('chat:changed', { chatId: chat.id })
  }
}
const deckPush = (chat, d) => send('chat:stream', { chatId: chat.id, msgId: d.id, text: d.text, activity: d.activity })

async function planDeck(chat, d, user, prev, signal) {
  const s = getSettings()
  if (!S.status(s).skill) throw new Error(`The deck-prep skill wasn't found at ${S.status(s).dir}. Set its folder in Settings > Slides.`)
  const o = d.opts
  const arc = S.listArcs(s).find(a => a.id === o.arc) || null
  const tpl = S.listTemplates().find(t => t.slug === o.template)
  if (!tpl) throw new Error('Pick a slide template first (the Slides bar above the message box), or add one from a .pptx or .potx file.')
  const { material, figures } = deckMaterial(chat, chat.messages.indexOf(user))
  const { prompt, roles } = S.storyboardPrompt(s, { request: user.text, material, figures, template: o.template, arc, minutes: +o.minutes || 12, current: prev?.spec ? { title: prev.spec.deck.title, slides: prev.spec.slides.map(({ notes, ...x }) => x) } : null })
  d.activity.push(`${prev ? 'Revising' : 'Writing'} the storyboard with ${modelInfo(d.modelId).label}`); deckPush(chat, d)
  let chars = 0
  const r = await askModel(d.modelId, prompt, { schema: S.schema(roles), cwd: effective(chat).cwd, signal, onText: t => { if (t.length - chars > 400) { chars = t.length; d.activity[d.activity.length - 1] = `Writing the storyboard (${Math.round(t.length / 1000)}k characters)`; deckPush(chat, d) } } })
  if (r.aborted) { d.stopped = true; return }
  if (r.cost) d.cost = r.cost
  let spec = S.toSpec(S.parseJson(r.text), { template: o.template, arc, minutes: +o.minutes || 12, figures, previous: prev?.spec })
  const total = () => spec.slides.reduce((a, x) => a + (x.minutes || 0), 0)
  if (total() > spec.deck.minutes * 1.1) {
    d.activity.push(`Planned ${+total().toFixed(1)} min for a ${spec.deck.minutes}-min talk; fitting it to time`); deckPush(chat, d)
    const t = await askModel(d.modelId, S.timingPrompt(spec, spec.deck.minutes), { schema: S.schema(roles), cwd: effective(chat).cwd, signal })
    if (t.aborted) { d.stopped = true; return }
    try { spec = S.toSpec(S.parseJson(t.text), { template: o.template, arc, minutes: spec.deck.minutes, figures, previous: spec }) } catch {}
  }
  const dir = o.dir || path.join(effective(chat).cwd, 'Slides', `${S.slugify(spec.deck.title)}-${new Date().toISOString().slice(0, 10)}`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'deck.yaml'), JSON.stringify(spec, null, 2), 'utf8')
  d.opts = { ...o, dir }
  d.spec = spec
  d.text = S.storyboardTable(spec, { templateName: tpl.name, arcId: arc?.id })
  d.outputs = [path.join(dir, 'deck.yaml')]
}

// After approval: notes, then deck-prep builds and renders.
async function buildDeck({ chatId, msgId: id }) {
  const chat = loadChat(chatId)
  if (!chat) throw new Error('Chat not found')
  if (running.has(chatId)) throw new Error('This chat is still answering')
  await models()
  const d = chat.messages.find(m => m.id === id && m.role === 'deck')
  if (!d?.opts?.dir) throw new Error('That storyboard could not be found')
  // deck.yaml on disk wins, so edits made by hand are kept.
  try { d.spec = await S.readSpec(getSettings(), path.join(d.opts.dir, 'deck.yaml')) } catch (e) { throw new Error(`deck.yaml could not be read: ${e.message}`) }
  Object.assign(d, { pending: true, failed: false, error: undefined, stopped: false, stage: 'building', activity: [] })
  const ac = new AbortController(); running.set(chatId, ac)
  saveChat(chat); send('chat:changed', { chatId })
  const storyboard = d.text
  void runDeck(chat, d, ac, async () => {
    const s = getSettings()
    const user = [...chat.messages.slice(0, chat.messages.indexOf(d))].reverse().find(m => m.role === 'user')
    const { material } = deckMaterial(chat, chat.messages.indexOf(user))
    const need = d.spec.slides.filter(sl => !sl.notes)
    if (need.length) {
      d.activity.push(`Writing speaker notes with ${modelInfo(d.modelId).label}`); deckPush(chat, d)
      const r = await askModel(d.modelId, S.notesPrompt({ slides: need }, material), {
        schema: { type: 'object', required: ['notes'], properties: { notes: { type: 'array', items: { type: 'object', required: ['id', 'notes'], properties: { id: { type: 'string' }, notes: { type: 'string' } } } } } },
        cwd: effective(chat).cwd, signal: ac.signal })
      if (r.aborted) { d.stopped = true; return }
      if (r.cost) d.cost = (d.cost || 0) + r.cost
      for (const n of S.parseJson(r.text).notes || []) { const sl = d.spec.slides.find(x => x.id === n.id); if (sl && n.notes) sl.notes = n.notes.trim() }
    }
    const out = await S.buildAndRender(s, d.opts.dir, d.spec, { envPath: popplerDir(), signal: ac.signal, onActivity: a => { d.activity.push(a); deckPush(chat, d) } })
    d.stage = 'built'
    d.thumbs = out.thumbs
    d.outputs = out.files
    d.check = out.check
    d.text = `${S.buildSummary(d.spec, d.opts.dir, out.check, out.build)}\n\n<details><summary>Storyboard</summary>\n\n${storyboard.replace(/^\*\*Storyboard[^\n]*\n\n/, '').replace(/\n\nCheck the order[\s\S]*$/, '')}\n\n</details>`
  })
  return true
}

// A local vision model looks at the slide images and lists problems only.
async function reviewDeck({ chatId, msgId: id }) {
  const chat = loadChat(chatId)
  if (!chat) throw new Error('Chat not found')
  if (running.has(chatId)) throw new Error('This chat is still answering')
  await models()
  const d = chat.messages.find(m => m.id === id && m.role === 'deck')
  if (!d?.thumbs?.length) throw new Error('Build the deck first')
  const rev = slot(deckReviewId(), { role: 'check', checks: d.id })
  chat.messages.splice(chat.messages.indexOf(d) + 1, 0, rev)
  const ac = new AbortController(); running.set(chatId, ac)
  saveChat(chat); send('chat:changed', { chatId })
  const started = Date.now()
  try {
    const titles = d.spec.slides.map((sl, i) => `${i + 1}. ${sl.title}`).join('\n')
    const prompt = `These are the slides of a research talk, in order (one image per slide). Look at each image and report only visible problems: text that overflows its box or runs into other text, text too small to read from the back of a room, crowded slides, figures that are unreadable or cut off, low contrast, and yellow-highlighted [placeholders] still to fill. Name the slide number for each problem. Don't comment on wording or style. If there are no problems, reply only "Looks good."\n\nSlide titles:\n${titles}`
    const r = await askModel(rev.modelId, prompt, { images: d.thumbs.slice(0, 30), cwd: effective(chat).cwd, signal: ac.signal,
      onText: t => { rev.text = t; send('chat:stream', { chatId, msgId: rev.id, text: t, activity: [] }) } })
    finishSlot(rev, r, started)
  } catch (e) { failSlot(rev, e) } finally {
    rev.pending = false
    rev.seconds = Math.round((Date.now() - started) / 1000)
    running.delete(chatId)
    saveRun(chat)
    send('chat:changed', { chatId })
  }
  return true
}

async function answer(chat, reply, info, ac, { useSession = true } = {}) {
  const started = Date.now()
  try {
    finishSlot(reply, await runSlot(chat, reply, info, chat.messages.indexOf(reply), ac.signal, { useSession }), started)
  } catch (e) { failSlot(reply, e) } finally {
    reply.stronger = nextStronger(chat, reply)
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

// ---------- auto mode ----------
const approvals = new Map() // answer id -> resolve(choice)
function autoRouterId() {
  const want = B.resolveModelId(getSettings().autoRouter || '')
  const ok = m => m && m.kind === 'ollama' && !m.embedding
  if (ok(modelInfo(want))) return want
  const locals = modelCache.filter(m => ok(m) && !m.hidden)
  return (locals.find(m => A.strength(m) >= 2) || locals[0])?.id || null
}
function questionOf(chat, reply) {
  const i = chat.messages.indexOf(reply)
  return { upto: i, question: chat.messages[i - 1] }
}
// The ordered models Auto may use for this question, and where to start.
async function routeFor(chat, question, signal, onStep) {
  const s = getSettings()
  const need = A.needsOf(question, MAX_FILE_CHARS)
  const why = []
  need.toolOK = m => usesFolder(m)
  if (need.scriptSkill) { need.tools = true; need.toolOK = m => m.kind === 'claude'; why.push(`the ${question.skill} skill runs scripts, which needs Claude`) }
  else if (A.pointsAtLocalFiles(question)) { need.tools = true; why.push('it refers to files in the chat\'s folder that aren\'t attached') }
  else if (A.typedDirs([question.text]).length) { need.tools = true; why.push('it points to a folder or file on this computer') }
  else {
    // A short follow-up to an answer that worked with files carries on that work.
    const qi = chat.messages.indexOf(question)
    const answers = chat.messages.slice(0, qi).filter(m => m.role === 'assistant')
    const filesBefore = answers.slice(-3).some(workedWithFiles) || typedDirsFor(chat, qi).length > 0
    const short = question.text.length < 120 && workedWithFiles(answers.at(-1))
    if (filesBefore && (short || A.FOLLOW_ON.test(question.text.trim()))) { need.tools = true; why.push('it continues earlier work with files') }
  }
  if (need.long) why.push('an attached file is too long for the local models')
  if (need.images) why.push('it has images, so only models that read images')
  let level = 'moderate', code = false
  const router = autoRouterId()
  if (!need.tools && router) {
    onStep(`Choosing a model with ${modelInfo(router).label}`)
    const files = (question.files || []).map(f => `${f.name}${f.image ? ' (image)' : f.chars ? ` (${f.chars.toLocaleString()} characters)` : ''}`).join(', ')
    try {
      const info = modelInfo(router)
      const r = await B.runOllama({ model: info.model, turns: [{ role: 'user', content: A.routePrompt(question, files, chat.messages.indexOf(question) > 0, recentContext(chat, chat.messages.indexOf(question) + 1)) }], ctx: 8192, format: A.ROUTE_SCHEMA, onText: () => {}, signal })
      const v = JSON.parse(r.text.trim().replace(/^```(?:json)?|```$/g, ''))
      if (A.MIN[v.level]) level = v.level
      code = !!v.code
      if (v.edits) need.edits = true
      if (v.web) need.web = true
      if (v.tools || v.edits || v.web) { need.tools = true; why.unshift(v.why ? `${v.why}; needs to work with files` : 'needs to work with files') }
      else if (v.why) why.unshift(`${v.why} (${level})`)
    } catch (e) { if (signal.aborted) throw e; why.push('the router model didn\'t answer, so starting at a strong local model') }
  }
  let ids = [...s.autoLadder]
  const codeId = B.resolveModelId(s.autoCodeModel || '')
  if (code && modelInfo(codeId).kind === 'ollama' && !ids.includes(codeId)) {
    const at = ids.findIndex(id => A.strength(modelInfo(id)) >= 2)
    ids.splice(at < 0 ? ids.length : at, 0, codeId)
  }
  // Edits: ChatGPT only reads at levels without commands, so it can't make changes there.
  const lvl = levelOf(effective(chat).permission)
  const canEdit = m => !(m.kind === 'codex' && !lvl.full && !lvl.commands?.length)
  const baseOK = need.toolOK
  need.toolOK = m => baseOK(m) && (!need.edits || canEdit(m)) && (!need.web || m.kind !== 'ollama' || webOK())
  let list = ids.map(modelInfo).filter(m => A.eligible(m, need))
  if (need.tools && !list.length) list = [modelInfo('claude-sonnet')]
  if (need.edits) why.push('it asks for changes to files')
  // File work needs at least a strong local model.
  let start = list.findIndex(m => A.strength(m) >= Math.max(A.MIN[level], need.tools ? 2 : 1))
  if (code && start >= 0 && list[start].id !== codeId) { const c = list.findIndex(m => m.id === codeId); if (c >= 0 && A.strength(list[c]) >= A.MIN[level] - 0) start = Math.min(start, c) }
  if (start < 0) start = Math.max(0, list.length - 1)
  // Tool work that isn't trivial goes straight to Sonnet when it's on the list: Claude answers aren't re-checked.
  if (need.tools && level !== 'simple' && list[start]?.kind === 'claude') { const so = list.findIndex(m => m.id === 'claude-sonnet'); if (so > start) start = so }
  return { list, start, why: why.join('; ') || `${level} task` }
}
// May this answer leave the PC for this model? Asks in the chat when settings say so.
async function cloudAllowed(chat, reply, info, reason, signal) {
  const mode = getSettings().autoCloud
  if (mode === 'always' || (mode === 'chat' && chat.cloudOK)) return true
  if (mode === 'never') return false
  reply.awaiting = { modelId: info.id, reason, perChat: mode === 'chat', files: (chat.messages[chat.messages.indexOf(reply) - 1]?.files || []).length }
  saveRun(chat); send('chat:changed', { chatId: chat.id })
  const choice = await new Promise(res => {
    approvals.set(reply.id, res)
    signal.addEventListener('abort', () => res('local'), { once: true })
  })
  approvals.delete(reply.id)
  delete reply.awaiting
  if (choice === 'chat') chat.cloudOK = true
  saveRun(chat); send('chat:changed', { chatId: chat.id })
  return choice === 'once' || choice === 'chat'
}
// What the answering model was told besides the question: chat/project instructions and any skills.
function givenTo(chat, info, question) {
  const skills = info.kind === 'ollama' ? [...new Set([...(info.skills || []), ...(question.skill ? [question.skill] : [])])] : (question.skill ? [question.skill] : [])
  return [effective(chat).instructions, ...skills.map(n => `Skill "${n}":\n${B.skillText(n) || ''}`)].filter(Boolean).join('\n\n')
}
async function autoVerdict(chat, question, answerText, signal, answeredBy, activity) {
  const id = autoRouterId()
  if (!id) return { adequate: true }
  const info = modelInfo(id)
  const qi = chat.messages.indexOf(question)
  const toolLog = answeredBy.kind === 'ollama' ? (activity || []).filter(a => !/^Checking /.test(a)).join('; ') : null
  if (A.unfoundedClaim(answerText, toolLog ?? null)) return { adequate: false, problem: 'It says it inspected or read things, but it used no tools, so it could not have.' }
  const prompt = A.checkPrompt(userContent(question, { inlineFiles: true }), answerText, givenTo(chat, answeredBy, question), { context: recentContext(chat, qi + 1), folders: usesFolder(answeredBy, effective(chat)), toolLog })
  const r = await B.runOllama({ model: info.model, turns: [{ role: 'user', content: prompt }], ctx: 32768, format: A.CHECK_SCHEMA, onText: () => {}, signal })
  try { return JSON.parse(r.text.trim().replace(/^```(?:json)?|```$/g, '')) } catch { return { adequate: true } }
}
async function autoAnswer(chat, reply, ac) {
  const started = Date.now(), signal = ac.signal
  const { upto, question } = questionOf(chat, reply)
  const push = () => send('chat:stream', { chatId: chat.id, msgId: reply.id, text: reply.text, activity: reply.activity, outputs: reply.outputs })
  const step = t => { reply.activity.push(t); push() }
  try {
    const route = await routeFor(chat, question, signal, step)
    reply.auto.why = route.why
    let i = route.start, reason = route.why, retryWith = null
    while (i < route.list.length && !signal.aborted) {
      const info = route.list[i]
      if (info.kind !== 'ollama' && !(await cloudAllowed(chat, reply, info, reason, signal))) { reply.auto.keptLocal = true; break }
      if (signal.aborted) break
      Object.assign(reply, { modelId: info.id, text: '', failed: false, error: undefined, activity: [], outputs: [], cost: undefined })
      reply.auto.picked = info.id
      saveRun(chat); send('chat:changed', { chatId: chat.id })
      const claudeTried = reply.auto.steps.some(x => modelInfo(x.modelId).kind === 'claude')
      // Each model but the last gets a time limit; past it, Auto moves on.
      const mins = +getSettings().autoMinutes || 0, lastLevel = i === route.list.length - 1
      const attempt = new AbortController(), onStop = () => attempt.abort()
      signal.addEventListener('abort', onStop, { once: true })
      let timedOut = false
      const timer = mins > 0 && !lastLevel ? setTimeout(() => { timedOut = true; attempt.abort() }, mins * 60_000) : null
      let r, err
      const feedback = retryWith?.modelId === info.id ? retryWith : null
      try { r = await runSlot(chat, reply, info, upto, attempt.signal, { useSession: !claudeTried, feedback }) } catch (e) { err = e } finally { clearTimeout(timer); signal.removeEventListener('abort', onStop) }
      if (signal.aborted) { reply.stopped = true; break }
      if (timedOut) err = new Error(`No answer after ${mins} minute${mins === 1 ? '' : 's'}`)
      if (err || !r?.text?.trim() || r.aborted) {
        reason = `${info.label} couldn't answer: ${err?.message || 'it returned nothing'}`
        reply.auto.steps.push({ modelId: info.id, outcome: 'failed', note: err?.message || 'Empty answer' })
        i++; continue
      }
      finishSlot(reply, r, started)
      const last = i === route.list.length - 1
      if (!getSettings().autoCheck || last || info.kind === 'claude') break
      step(`Checking ${info.label}'s answer`)
      const v = await autoVerdict(chat, question, reply.text, signal, info, [...reply.activity])
      if (signal.aborted) break
      if (v.adequate !== false) { reply.auto.checked = true; break }
      reason = `${info.label}'s answer fell short: ${v.problem || 'the check failed it'}`
      reply.auto.steps.push({ modelId: info.id, outcome: 'fell short', note: v.problem || '', text: reply.text, outputs: reply.outputs })
      // A local model gets one more try with the check's note before Auto moves up.
      if (info.kind === 'ollama' && !retryWith) { retryWith = { modelId: info.id, text: reply.text, problem: v.problem || 'it fell short.' }; step(`Asking ${info.label} to try again`); continue }
      retryWith = null
      i++
    }
    if (reply.auto.keptLocal || (!reply.text && !reply.stopped)) {
      const best = [...reply.auto.steps].reverse().find(x => x.text)
      if (best) {
        reply.auto.steps = reply.auto.steps.filter(x => x !== best)
        Object.assign(reply, { modelId: best.modelId, text: best.text, outputs: best.outputs || [], failed: false })
        reply.auto.note = reply.auto.keptLocal ? `Kept on this PC. The check said: ${best.note}` : `No stronger model could answer. The check said: ${best.note}`
      } else if (!reply.text) {
        failSlot(reply, new Error(reply.auto.keptLocal
          ? `Kept on this PC, but no local model can do this (${reason}). Allow sending it, or pick a model yourself.`
          : `No model in the Auto list could answer. Last problem: ${reason}`))
      }
    }
  } catch (e) { if (!signal.aborted) failSlot(reply, e); else reply.stopped = true } finally {
    delete reply.awaiting
    reply.stronger = nextStronger(chat, reply)
    reply.pending = false
    reply.seconds = Math.round((Date.now() - started) / 1000)
    running.delete(chat.id)
    saveRun(chat)
    send('chat:changed', { chatId: chat.id })
  }
}
// The next model up from an answer's model, for the "Try a stronger model" button. Opus sits above Auto's ceiling.
function nextStronger(chat, reply) {
  if (reply.role !== 'assistant' || reply.modelId === 'auto') return null
  const { question } = questionOf(chat, reply)
  if (!question || question.role !== 'user') return null
  const need = A.needsOf(question, MAX_FILE_CHARS)
  need.toolOK = m => usesFolder(m)
  if (need.scriptSkill) { need.tools = true; need.toolOK = m => m.kind === 'claude' }
  else if (A.pointsAtLocalFiles(question)) need.tools = true
  const cur = modelInfo(reply.modelId)
  const ids = [...new Set([...getSettings().autoLadder, 'claude-sonnet', 'claude-opus'])]
  const list = ids.map(modelInfo).filter(m => A.eligible(m, need))
  const at = list.findIndex(m => m.id === cur.id)
  const next = at >= 0 ? list[at + 1] : list.find(m => A.strength(m) > A.strength(cur) || (cur.kind === 'claude' && m.id === 'claude-opus' && cur.id !== 'claude-opus'))
  return next && next.id !== cur.id ? next.id : null
}
// Rerun the last answer with the next model up. The old answer stays visible as an earlier attempt.
async function tryStronger({ chatId, msgId: id }) {
  const chat = loadChat(chatId)
  if (running.has(chatId)) throw new Error('This chat is still answering')
  await models()
  const reply = chat?.messages.at(-1)
  if (!reply || reply.id !== id) throw new Error('Only the last answer can be retried with a stronger model.')
  const target = reply.stronger || nextStronger(chat, reply)
  if (!target) throw new Error('There is no stronger model for this answer.')
  reply.auto = reply.auto || { steps: [] }
  reply.auto.steps.push({ modelId: reply.modelId, outcome: 'replaced', note: 'You asked for a stronger model', text: reply.text, outputs: reply.outputs })
  delete reply.auto.note
  const prevClaude = modelInfo(reply.modelId).kind === 'claude'
  Object.assign(reply, { modelId: target, text: '', failed: false, error: undefined, activity: [], outputs: [], cost: undefined, stopped: false, pending: true, stronger: null })
  reply.auto.picked = target
  saveChat(chat)
  const ac = new AbortController(); running.set(chatId, ac)
  send('chat:changed', { chatId })
  void answer(chat, reply, modelInfo(target), ac, { useSession: !prevClaude })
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
  const label = m => (m.role === 'check' ? `Check by ${modelInfo(m.modelId).label}` : modelInfo(m.modelId).label)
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
      if (m.compare?.text) out.push(`## Comparison (${modelInfo(m.compare.modelId).label})`, '', m.compare.text, '')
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
  handle('models:list', async opts => [...(opts?.noAuto ? [] : [AUTO]), ...(await models(opts || {})).filter(m => opts?.includeHidden || !m.hidden)])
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
  // Editing a sent message: drop it and everything after it; the renderer then sends the new text.
  handle('chat:editFrom', ({ chatId, msgId: id }) => {
    const c = loadChat(chatId); if (!c) throw new Error('Chat not found')
    if (running.has(chatId)) throw new Error('This chat is still answering. Stop it first.')
    const i = c.messages.findIndex(m => m.id === id)
    if (i < 0 || c.messages[i].role !== 'user') throw new Error('Message not found')
    const old = c.messages[i]
    c.messages = c.messages.slice(0, i)
    c.claudeSessionId = null; c.claudeSyncedCount = 0 // the history changed, so Claude starts a fresh session from it
    saveChat(c)
    return { files: (old.files || []).map(f => f.path), skill: old.skill || null }
  })
  handle('chat:update', ({ id, patch }) => {
    const c = loadChat(id); if (!c) return null
    for (const k of ['title', 'pinned', 'modelId', 'cwd', 'permission', 'instructions', 'projectId', 'cloudOK']) if (k in patch) c[k] = patch[k]
    if ('cwd' in patch || 'projectId' in patch) { c.claudeSessionId = null; c.claudeSyncedCount = 0 } // a new folder means a new Claude session
    saveChat(c)
    c.cost = chatCost(c); c.effective = effective(c); c.isRunning = running.has(id)
    return c
  })
  handle('chat:send', arg => sendMessage(arg))
  handle('chat:stop', id => { running.get(id)?.abort(); return true })
  handle('chat:stronger', arg => { void tryStronger(arg).catch(e => send('app:error', e.message)); return true })
  handle('auto:approve', ({ msgId: id, choice }) => { approvals.get(id)?.(choice); return true })
  handle('chat:check', arg => { void checkAnswer(arg).catch(e => send('app:error', e.message)); return true })
  handle('chat:compare', arg => { void compareQuorum(arg).catch(e => send('app:error', e.message)); return true })
  handle('chat:export', arg => exportChat(arg))
  handle('usage:summary', async () => { await models(); return usageSummary() })
  handle('skills:list', () => B.listSkills())
  handle('deck:info', () => { const s = getSettings(); return { ...S.status(s), templates: S.listTemplates(), arcs: S.listArcs(s) } })
  handle('deck:addTemplate', async ({ file, name }) => S.addTemplate(getSettings(), file, name))
  handle('deck:build', arg => buildDeck(arg).catch(e => { send('app:error', e.message); return false }))
  handle('deck:review', arg => reviewDeck(arg).catch(e => { send('app:error', e.message); return false }))
  handle('dialog:pickTemplate', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Slide templates', extensions: ['pptx', 'potx', 'potm'] }] })
    return r.canceled ? null : r.filePaths[0]
  })
  handle('connectors:list', fresh => B.listConnectors(getSettings().defaultCwd, !!fresh))
  // GitHub, git: who is signed in (through the GitHub CLI) and whether git is installed.
  const run = (cmd, args) => new Promise(res => execFile(cmd, args, { windowsHide: true, timeout: 15000 }, (err, out, errOut) => res({ ok: !err, out: String(out || '').trim(), err: String(errOut || err?.message || '').trim(), missing: err?.code === 'ENOENT' })))
  handle('sources:status', async () => {
    const [gh, git] = await Promise.all([run('gh', ['api', 'user', '--jq', '.login']), run('git', ['--version'])])
    return { gh: gh.missing ? 'missing' : gh.ok ? 'in' : 'out', login: gh.ok ? gh.out : '', git: git.ok ? git.out.replace(/^git version /, '') : '' }
  })
  handle('sources:githubSignIn', async () => {
    const { spawn } = require('node:child_process')
    spawn('cmd.exe', ['/k', 'gh auth login --web --hostname github.com --git-protocol https && echo. && echo Signed in. You can close this window and press "Check again" in Quorum.'], { detached: true, stdio: 'ignore', windowsHide: false }).unref()
    return true
  })
  handle('settings:defaults', () => ({ compareRules: B.COMPARE_RULES, checkRules: B.CHECK_RULES, starters: DEFAULT_SETTINGS.starters, permissionLevels: DEFAULT_SETTINGS.permissionLevels, autoLadder: DEFAULT_SETTINGS.autoLadder }))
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
