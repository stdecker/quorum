// Quorum: main process. Owns the window, chat and project storage, file reading and model calls.
const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, nativeImage, Notification, screen } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { execFile } = require('node:child_process')
const B = require('./backends')
const { shouldDisableHardwareAcceleration, normalizeWindowBounds } = require('./runtime')
const { createWord } = require('./word')
const { editDocx, editDocxStructure } = require('./docx_edit')
const { SkillManager, suggestSkills, stageSkillWorkspace } = require('./skills')
const { modelCapabilities, installedRuntimes } = require('./capabilities')
const { agentForSkill, AgentRegistry, buildAgentSystemPrompt } = require('./agents')
const { VALID_PRIVACY_POLICIES, effectivePrivacyPolicy, enforcePrivacyPolicy, estimateTokens, ResourceBudget, mergeBudgets, accumulateUsage } = require('./orchestration')
const { runScientificScript } = require('./scientific')
const { TemplateLibrary } = require('./templates')
const { LocalLibrary } = require('./rag')
const Notes = require('./notes')
const { completedChatStatus: resolveCompletedChatStatus, recoverInterruptedChat: markInterruptedChat, ConversationTaskRegistry } = require('./conversation_state')
const backendCooldowns = new Map()
let backendCooldownsHydrated = false
let skillManager
const skillsStore = () => skillManager ||= new SkillManager(USER())
let templateLibrary
const templatesStore = () => templateLibrary ||= new TemplateLibrary(path.join(USER(), 'templates-library'))
let agentRegistry
const agentsStore = () => agentRegistry ||= new AgentRegistry(USER())
let localLibrary
const libraryStore = () => localLibrary ||= new LocalLibrary(path.join(USER(), 'rag'))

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
const APP_LOG = () => path.join(USER(), 'logs', 'quorum.log')
function logAppEvent(level, message) {
  try {
    const file = APP_LOG()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 200_000) {
        const tail = fs.readFileSync(file, 'utf8').slice(-80_000)
        fs.writeFileSync(file, tail, 'utf8')
      }
    } catch {}
    fs.appendFileSync(file, `${new Date().toISOString()} [${level}] ${String(message || '')}\n`, 'utf8')
  } catch {}
}
// On Windows hybrid-GPU machines (e.g., AMD iGPU + NVIDIA dGPU running Ollama), Chromium's GPU
// process frequently crashes once on startup during DirectComposition / shader cache init and
// auto-restarts. Disable hardware acceleration by default on Windows unless explicitly opted in.
try {
  const earlySettings = (() => { try { return JSON.parse(fs.readFileSync(SETTINGS(), 'utf8')) } catch { return {} } })()
  if (shouldDisableHardwareAcceleration(earlySettings)) {
    app.disableHardwareAcceleration()
  }
} catch {}
process.on('uncaughtException', err => logAppEvent('error', `uncaughtException: ${err?.stack || err?.message || err}`))
process.on('unhandledRejection', err => logAppEvent('error', `unhandledRejection: ${err?.stack || err?.message || err}`))
app.on('child-process-gone', (_e, details) => {
  logAppEvent('warn', `child-process-gone: ${JSON.stringify(details)}`)
})
const MAX_FILE_CHARS = 90_000
const running = new ConversationTaskRegistry() // independent AbortController per conversation
const pulls = new Map() // model name -> AbortController
const workbenchExtraRoots = new Set() // folders/files explicitly opened by the user in the Workbench this session
let win
let activeChatId = null
let completionDot

function notifyCompleted() {
  if (!win || win.isDestroyed() || win.isFocused()) return
  if (completionDot) win.setOverlayIcon(completionDot, 'A response is ready')
  if (Notification.isSupported()) new Notification({ title: 'Quorum', body: 'A task has finished. Open Quorum for its result.', silent: true }).show()
}
function notifyInputNeeded(info) {
  if (!getSettings().inputNotifications || !Notification.isSupported() || !win || win.isDestroyed() || win.isFocused()) return
  const n = new Notification({ title: 'Quorum needs your input', body: `Allow ${info.label} to continue?`, silent: true })
  n.on('click', () => { if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus() } })
  n.show()
}
function completedChatStatus(chat) {
  return resolveCompletedChatStatus(chat, activeChatId)
}
function recoverInterruptedChats() {
  fs.mkdirSync(CHATS(), { recursive: true })
  for (const file of fs.readdirSync(CHATS()).filter(n => n.endsWith('.json'))) {
    const chat = readJson(path.join(CHATS(), file), null)
    if (!chat) continue
    if (!markInterruptedChat(chat)) continue
    writeJson(path.join(CHATS(), file), chat)
  }
}

// ---------- settings and storage ----------
const DEFAULT_SETTINGS = {
  defaultModel: 'auto',
  // Auto mode: tried in this order, cheapest first. Auto never goes past the last one on its own.
  autoLadder: ['ollama:gemma4:e4b', 'ollama:gemma4-26b-32k', 'gemini', 'chatgpt', 'claude-haiku', 'claude-sonnet'],
  autoRouter: 'ollama:gemma4-26b-32k', autoCodeModel: 'ollama:devstral-small-2:24b', autoCheck: true,
  resourceBudget: {},
  autoTitle: true, // name new chats with the local router model once the first answer is in
  autoCloud: 'chat', // always | chat (ask once per chat) | ask (every time) | never
  // Let other models use the chat's folder, under the chat's permission level (Claude always can).
  fileAccess: { local: true, cloud: false, web: true },
  autoMinutes: 3, // move on when a model hasn't finished in this time (0 = no limit; the last model on the list has none)
  defaultCwd: path.join(os.homedir(), 'Documents'),
  permission: 'safe',
  inputNotifications: false,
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
  obsidianVault: Notes.detectDefaultObsidianVault(),
  obsidianSubfolder: 'Quorum Notes',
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
function hydrateBackendCooldowns() {
  if (backendCooldownsHydrated) return
  const saved = readJson(path.join(USER(), 'backend-state.json'), {})
  for (const [provider, until] of Object.entries(saved)) if (Number.isFinite(until) && until > Date.now()) backendCooldowns.set(provider, until)
  backendCooldownsHydrated = true
}
function saveBackendCooldowns() {
  writeJson(path.join(USER(), 'backend-state.json'), Object.fromEntries([...backendCooldowns].filter(([, until]) => until > Date.now())))
}
let settingsCache = null
let projectsCache = null
let chatIndex = null
let skillsCache = { at: 0, items: null }
const invalidateSkillsCache = () => { skillsCache = { at: 0, items: null } }
function getSettings() {
  if (settingsCache) return settingsCache
  const s = { ...DEFAULT_SETTINGS, ...readJson(SETTINGS(), {}) }
  if (!s.autoIntroduced) { s.defaultModel = 'auto'; s.autoIntroduced = true; try { writeJson(SETTINGS(), s) } catch {} }
  s.defaultModel = B.resolveModelId(s.defaultModel)
  if (!Array.isArray(s.autoLadder) || !s.autoLadder.length) s.autoLadder = DEFAULT_SETTINGS.autoLadder
  s.fileAccess = { ...DEFAULT_SETTINGS.fileAccess, ...(s.fileAccess || {}) }
  s.resourceBudget = s.resourceBudget && typeof s.resourceBudget === 'object' ? s.resourceBudget : {}
  s.quorumModels = s.quorumModels.map(B.resolveModelId)
  if (!Array.isArray(s.permissionLevels) || !s.permissionLevels.length) s.permissionLevels = DEFAULT_SETTINGS.permissionLevels
  if (!s.compareRules?.trim()) s.compareRules = B.COMPARE_RULES
  if (!s.checkRules?.trim()) s.checkRules = B.CHECK_RULES
  settingsCache = s
  return s
}
function setSettings(patch) {
  const cur = getSettings()
  if (patch.localModels) patch = { ...patch, localModels: { ...cur.localModels, ...patch.localModels } }
  const s = { ...cur, ...patch }
  writeJson(SETTINGS(), s)
  settingsCache = s
  return s
}

const getProjects = () => (projectsCache ||= readJson(PROJECTS(), []))
const saveProjects = list => { projectsCache = list; writeJson(PROJECTS(), list) }
const getProject = id => (id ? getProjects().find(p => p.id === id) : null) || null
function recordProjectUsage(projectId, delta) {
  if (!projectId || !delta || (!delta.calls && !delta.estimatedTokens)) return null
  const list = getProjects()
  const idx = list.findIndex(p => p.id === projectId)
  if (idx < 0) return null
  list[idx] = { ...list[idx], budgetUsage: accumulateUsage(list[idx].budgetUsage, delta) }
  saveProjects(list)
  return list[idx].budgetUsage
}
function createBudgetGuard(project = null, extraBudget = null) {
  const s = getSettings()
  const taskPolicy = mergeBudgets(s.resourceBudget, extraBudget)
  const task = new ResourceBudget(taskPolicy)
  const projPolicy = project?.resourceBudget && Object.keys(project.resourceBudget).length
    ? { ...project.resourceBudget, modelRates: mergeBudgets(s.resourceBudget, project.resourceBudget, extraBudget).modelRates }
    : null
  const proj = projPolicy ? new ResourceBudget(projPolicy, project.budgetUsage) : null
  return {
    canStart(call) {
      const t = task.canStart(call)
      if (!t.allowed) return t
      if (proj) {
        const p = proj.canStart(call)
        if (!p.allowed) return { allowed: false, reason: `Project "${project.name}": ${p.reason}` }
      }
      return t
    },
    record(entry) {
      task.record(entry)
      proj?.record(entry)
      if (project?.id) recordProjectUsage(project.id, {
        calls: 1,
        cloudCalls: entry.isCloud ? 1 : 0,
        estimatedTokens: Math.max(0, (entry.inputTokens || 0) + (entry.outputTokens || 0)),
        providerReportedTokens: entry.usage?.providerReported ? Math.max(0, Number(entry.usage.promptTokens) || 0) + Math.max(0, Number(entry.usage.completionTokens) || 0) : 0,
        estimatedCostUsd: task.estimateCost(entry.modelId, entry.inputTokens || 0, entry.outputTokens || 0) || 0,
        actualCostUsd: Number.isFinite(entry.actualCostUsd) ? Math.max(0, entry.actualCostUsd) : 0,
        costUnknownCalls: (task.estimateCost(entry.modelId, entry.inputTokens || 0, entry.outputTokens || 0) == null && entry.isCloud) ? 1 : 0,
        executionMs: Math.max(0, entry.elapsedMs || 0),
      })
    },
    snapshot() {
      return {
        ...task.snapshot(),
        ...(proj ? { projectUsage: proj.snapshot() } : {}),
      }
    },
  }
}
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
const chatSummaryOf = c => ({ id: c.id, title: c.title, updated: c.updated, modelId: B.resolveModelId(c.modelId), pinned: !!c.pinned, projectId: c.projectId || null, status: c.status || 'idle' })
function saveChat(chat) {
  chat.updated = Date.now()
  writeJson(chatFile(chat.id), chat)
  if (chatIndex) chatIndex.set(chat.id, chatSummaryOf(chat))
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
  if (!chatIndex) {
    chatIndex = new Map()
    fs.mkdirSync(CHATS(), { recursive: true })
    for (const f of fs.readdirSync(CHATS()).filter(f => f.endsWith('.json'))) {
      const c = readJson(path.join(CHATS(), f), null)
      if (c?.id) chatIndex.set(c.id, chatSummaryOf(c))
    }
  }
  return [...chatIndex.values()]
    .map(c => ({ ...c, status: running.has(c.id) ? (c.status === 'multiple-agents' ? c.status : 'working') : c.status || 'idle' }))
    .sort((a, b) => (b.pinned - a.pinned) || (b.updated - a.updated))
}
function newChat({ modelId, projectId } = {}) {
  const s = getSettings()
  const p = getProject(projectId)
  return saveChat({ id: newId('c'), title: 'New chat', created: Date.now(), projectId: p?.id || null,
    modelId: B.resolveModelId(modelId || p?.modelId || s.defaultModel), cwd: null, permission: null, instructions: '',
    claudeSessionId: null, claudeSyncedCount: 0, status: 'idle', messages: [] })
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
    privacyPolicy: effectivePrivacyPolicy(p, s),
    pythonVenv: p?.pythonVenv || null,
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

const webOK = (chat = null) => {
  if (getSettings().fileAccess.web === false) return false
  const project = chat ? getProject(chat.projectId) : null
  return enforcePrivacyPolicy({ project, settings: getSettings(), action: 'web' }).allowed
}

function cachedSkills({ fresh = false } = {}) {
  if (!fresh && skillsCache.items && Date.now() - skillsCache.at < 15_000) return skillsCache.items
  skillsCache = { at: Date.now(), items: B.listSkills({ userDataDir: USER() }) }
  return skillsCache.items
}
function activeSkills(project = null) {
  const enabled = cachedSkills().filter(s => s.enabled !== false)
  if (Array.isArray(project?.skills) && project.skills.length) {
    return enabled.filter(s => project.skills.includes(s.id) || project.skills.includes(s.name))
  }
  return enabled
}
function relevantSkills(question, project = null) { return suggestSkills(activeSkills(project), question?.text, 3) }
function skillRunsFor(question, info, project = null) {
  const catalog = activeSkills(project), chosen = []
  const add = (ref, reason) => {
    const skill = catalog.find(s => s.id === ref || s.name === ref || s.dir === ref)
    if (skill && !chosen.some(x => x.id === skill.id)) chosen.push({ ...skill, reason })
  }
  if (question?.skill) add(question.skill, 'explicitly selected')
  if (info?.kind === 'ollama') for (const ref of info.skills || []) add(ref, 'model preference')
  for (const match of relevantSkills(question, project)) add(match.skill.id, match.reason)
  return chosen
}
function skillHasScripts(skill) {
  if (!skill) return false
  try { return fs.readdirSync(path.join(skill.path, 'scripts'), { withFileTypes: true }).some(e => e.isFile() || e.isDirectory()) } catch { return false }
}
function asksToRunSkillScripts(question) { return /\b(run|execute|build|render|validate|calculate|simulate|plot|generate|produce)\b/i.test(question?.text || '') }

// Whether a model works in the chat's folder (Claude always does).
function usesFolder(info, eff = null) {
  const fa = getSettings().fileAccess
  const ok = info.kind === 'claude' || (info.kind === 'ollama' && info.tools && fa.local) || (['gemini', 'codex'].includes(info.kind) && fa.cloud)
  return ok && (!eff || (eff.cwd && fs.existsSync(eff.cwd)))
}

// Run one model into one answer slot. Used for normal answers and for each quorum answer.
async function runSlot(chat, slot, info, upto, signal, { useSession, feedback = null, onProgress = null }) {
  const eff = effective(chat)
  const privacyCheck = enforcePrivacyPolicy({ project: eff.project, settings: getSettings(), modelInfo: info })
  if (!privacyCheck.allowed) throw new Error(privacyCheck.reason)
  const question = chat.messages[upto - 1]
  const selectedSkills = skillRunsFor(question, info, eff.project)
  const overrides = agentsStore().readOverrides()
  const skillContexts = selectedSkills.map(skill => ({ skill, agent: agentForSkill(skill, { overrides, project: eff.project }), context: B.skillContext(skill.id, { userDataDir: USER(), request: question.text, maxChars: Math.max(2500, Math.floor(10000 / Math.max(1, selectedSkills.length))), maxResources: 2 }) }))
  const permission = levelOf(eff.permission)
  const runtimeAvailability = installedRuntimes()
  const slotCapabilities = Object.fromEntries(selectedSkills.map(skill => [skill.id, modelCapabilities(info, { folderAccess: usesFolder(info, eff), permission, skill, availableRuntimes: runtimeAvailability })]))
  slot.skillRuns = skillContexts.map(({ skill, agent, context }) => ({ id: skill.id, name: skill.name, version: skill.version || null, source: skill.source || 'local', modelId: info.id, reason: skill.reason, agentId: agent.id, agentName: agent.name,
    resources: context.resources, resourceChars: context.chars, estimatedContextTokens: Math.ceil(context.chars / 4), capabilities: slotCapabilities[skill.id] }))
  const skillInstructions = skillContexts.map(x => `${buildAgentSystemPrompt(x.agent)}\n\n${x.context.text}`).filter(Boolean)
  const images = (question.files || []).filter(f => f.image)
  let lastPush = 0
  const push = () => send('chat:stream', { chatId: chat.id, msgId: slot.id, text: slot.text, activity: slot.activity, outputs: slot.outputs })
  const onText = t => { slot.text = t; onProgress?.(); const now = Date.now(); if (now - lastPush > 50) { lastPush = now; push() } }
  const onActivity = a => { slot.activity.push(a); onProgress?.(); push() }
  const onFile = f => { if (!slot.outputs.includes(f)) slot.outputs.push(f); push(); send('workbench:fileChanged', { chatId: chat.id, path: f }) }
  const activeFileDir = (question?.activeFile && path.isAbsolute(question.activeFile) && fs.existsSync(question.activeFile)) ? path.dirname(question.activeFile) : null
  const activeFileNote = question?.activeFile ? `Active file open in the user's Workbench pane: ${question.activeFile}. When the user refers to "this script", "this file", "this sheet", "this document", "this PDF", or "this deck", inspect and work on that file directly using your tools.` : ''

  if (info.kind === 'missing') throw new Error(`The model "${info.id}" isn't available any more. Pick another one.`)
  if (images.length && !info.vision && info.kind !== 'codex') {
    const vis = modelCache.filter(m => m.vision && !m.hidden).map(m => m.label).join(', ')
    throw new Error(`${info.label} can't look at images. Models here that can: ${vis}.`)
  }
  const skillStages = selectedSkills.map(skill => stageSkillWorkspace(skill))
  const skillDirs = skillStages.map(stage => stage.dir)
  const skillWorkspaceNote = skillDirs.length ? `\n\nTemporary copies of enabled skill resources and scripts are available at ${selectedSkills.map((s, i) => `${s.name}: ${skillDirs[i]}`).join('; ')}. Use only when required by the task and only under the normal command permission. The installed skill source remains unchanged.` : ''
  try {
  if (info.kind === 'ollama') {
    const big = (question.files || []).find(f => !f.image && f.chars > MAX_FILE_CHARS)
    if (big) throw new Error(`${big.name} is ${big.chars.toLocaleString()} characters, too long for ${info.label}. Use a Claude model for long files.`)
    const extra = [...typedDirsFor(chat, upto), ...(activeFileDir ? [activeFileDir] : [])]
    const isProject = d => ['.git', 'package.json', 'pyproject.toml'].some(f => fs.existsSync(path.join(d, f)))
    const projects = extra.filter(isProject)
    // A project the user pointed to becomes the working folder, so relative paths mean its files.
    const main = projects.at(-1) || eff.cwd
    const others = [eff.cwd, ...extra].filter(d => d && path.resolve(d) !== path.resolve(main))
    const skillReaders = selectedSkills.map(skill => ({ id: skill.id, name: skill.name, read: rel => B.readSkillResource(skill.id, rel, { userDataDir: USER() }) }))
    const canRunScience = permission.full || (permission.commands || []).some(c => ['python', 'python3', 'rscript'].includes(c.toLowerCase()))
    const runScience = usesFolder(info, eff) && canRunScience ? args => runScientificScript({ ...args, workspaceRoot: main, projectVenv: eff.pythonVenv, python: getSettings().pythonPath || 'python', signal, onActivity }) : null
    const allowWeb = webOK(chat)
    const tools = usesFolder(info, eff) ? T.makeTools({ root: main, extraRoots: [...others, ...skillDirs], level: permission, readDoc: extractText, writeDoc: createWord, editWord: editDocx, editWordStructure: editDocxStructure, runScience, templateLibrary: templatesStore(), allowedTemplateIds: eff.project?.templates || null, localLibrary: libraryStore(), onActivity,
      skillReaders, onFile, signal, web: allowWeb, privacyPolicy: eff.privacyPolicy, readChars: Math.round((info.ctx || 8192) * 0.8) }) : null
    const canRun = tools?.defs.some(d => d.function.name === 'run_command')
    const folderNote = tools && [
      `Your working folder is ${main}${projects.length ? ' (the project the user pointed you to; it has the source code)' : ''}. Relative paths mean files there.${others.length ? ` You can also use ${others.join(', ')} with full paths.` : ''}`,
      `Your tools work directly on the user's computer: list_files, read_file and search_files look at files, and edit_file and write_file SAVE changes to the files on disk${canRun ? '; run_command runs allowed commands' : ''}${allowWeb ? '. You can also search the web, read web pages, read GitHub (including the user\'s private repositories), search Zenodo, clone and pull git repositories, and download files' : ''}.`,
      'When the user asks you to change, fix, add or implement something in their files, make the change yourself with edit_file (or write_file for a new file), then say what you changed. Don\'t tell them you can\'t edit files, and don\'t give them code to paste instead.',
      'For Word documents use create_word_document with Markdown, or populate_template / edit_word_document for templates and existing DOCX files, not write_file. Report success only after a successful tool result. Existing Word documents must not be edited as plain text.',
      selectedSkills.length ? `Read additional supporting references or templates on demand with read_skill_resource. Enabled skills: ${selectedSkills.map(s => `${s.name} (${s.id})`).join(', ')}.` : '',
      'Never claim you read, checked or found something you didn\'t look at with a tool in this answer. Your memory holds only part of a long file: in a big file, use search_files to find the spot, then read_file from a little before that line, and copy old_text for edit_file exactly from what read_file showed.',
      projects.length ? 'To understand or change a program, work in its source files, not its build or dist output.' : '',
      allowWeb ? 'When you use the web, put only search terms in queries, never the user\'s private data or file contents.' : '',
      canRun ? '' : 'You cannot run commands or scripts at this chat\'s permission level; if a step needs one, say so in your answer instead of trying.',
    ].filter(Boolean).join(' ')
    const system = [eff.instructions, activeFileNote, folderNote, ...skillInstructions, skillWorkspaceNote].filter(Boolean).join('\n\n')
    const turns = historyTurns(chat, upto, { vision: info.vision })
    if (feedback) turns.push({ role: 'assistant', content: feedback.text }, { role: 'user', content: `A check found a problem with that answer: ${feedback.problem} Do it properly now${tools ? ', using your tools (they work on the user\'s files)' : ''}, then give the full answer.` })
    return B.runOllama({ model: info.model, turns, system, ctx: info.ctx, think: info.think, tools, onText, onActivity, onAlive: onProgress || undefined, signal })
  }
  if (info.kind === 'claude') {
    const r = await B.runClaude({ model: info.model, prompt: claudePrompt(chat, upto, { useSession }), sessionId: useSession ? chat.claudeSessionId : null,
      cwd: eff.cwd, extraDirs: [...typedDirsFor(chat, upto), ...(activeFileDir ? [activeFileDir] : []), ...skillDirs], level: permission, connectors: getSettings().connectors, system: [eff.instructions, activeFileNote, ...skillInstructions, skillWorkspaceNote].filter(Boolean).join('\n\n'), onText, onActivity, onFile, onAlive: onProgress, signal })
    if (useSession && r.sessionId) { chat.claudeSessionId = r.sessionId; chat.claudeSyncedCount = upto + 1 }
    return r
  }
  const turns = historyTurns(chat, upto, { vision: false })
  if (selectedSkills.length) turns[turns.length - 1].content = `Use the ${selectedSkills.map(s => s.name).join(', ')} skill workflow.\n\n${turns.at(-1).content}`
  return B.runCli({ kind: info.kind, turns, system: [eff.instructions, activeFileNote, ...skillInstructions, skillWorkspaceNote].filter(Boolean).join('\n\n'), images: info.kind === 'codex' ? images.map(f => f.path) : [],
    ...(usesFolder(info, eff) ? { folder: eff.cwd, extraDirs: [...typedDirsFor(chat, upto), ...(activeFileDir ? [activeFileDir] : []), ...skillDirs], level: permission } : {}),
    onText, onAlive: onProgress, signal, userData: USER() })
  } finally { for (const stage of skillStages) stage.cleanup() }
}

function finishSlot(slot, r, started) {
  slot.text = r.text || (r.aborted ? '' : '(empty answer)')
  if (r.truncated) slot.text += '\n\n*(Cut off here: this model\'s context is full. Raise it in Settings > Local models, or ask for the rest.)*'
  if (r.cost) slot.cost = r.cost
  if (r.usage) slot.usage = r.usage
  slot.resourceConsumption = { usage: r.usage || null, usageSource: r.usage?.providerReported ? 'provider-reported' : 'unavailable', estimatedSkillContextTokens: (slot.skillRuns || []).reduce((sum, s) => sum + (s.estimatedContextTokens || 0), 0) }
  if (r.aborted) slot.stopped = true
}
function failSlot(slot, e) { slot.failed = true; slot.error = e.message }
function saveRun(chat) {
  const fresh = loadChat(chat.id)
  if (!fresh) return // deleted while answering
  // Keep renames, moves and settings made while answering; take the messages and Claude session from this run.
  saveChat({ ...fresh, messages: chat.messages, modelId: chat.modelId, claudeSessionId: chat.claudeSessionId, cloudOK: chat.cloudOK || fresh.cloudOK || false,
    claudeSyncedCount: chat.claudeSyncedCount, status: chat.status || fresh.status || 'idle', title: fresh.title === 'New chat' ? chat.title : fresh.title })
}
const slot = (modelId, extra = {}) => ({ id: msgId(), role: 'assistant', text: '', modelId, activity: [], outputs: [], at: Date.now(), pending: true, ...extra })

// replaceFrom: id of an earlier user message this one replaces, with everything after it (edited or resumed).
// Nothing is saved until the new message is ready to go, so a failure leaves the chat as it was.
async function sendMessage({ chatId, text, files, modelId, quorum, skill, deck, activeFile, replaceFrom }) {
  const chat = loadChat(chatId)
  if (!chat) throw new Error('Chat not found')
  if (running.has(chatId)) throw new Error('This chat is still answering')
  if (replaceFrom) {
    const i = chat.messages.findIndex(m => m.id === replaceFrom && m.role === 'user')
    if (i < 0) throw new Error('Message not found')
    chat.messages = chat.messages.slice(0, i)
    chat.claudeSessionId = null; chat.claudeSyncedCount = 0 // the history changed, so Claude starts a fresh session from it
  }
  await models()
  const eff = effective(chat)
  if (quorum?.length) {
    for (const qId of quorum) {
      const check = enforcePrivacyPolicy({ project: eff.project, settings: getSettings(), modelInfo: modelInfo(B.resolveModelId(qId)) })
      if (!check.allowed) throw new Error(check.reason)
    }
  } else if (!deck && (modelId || chat.modelId) !== 'auto') {
    const check = enforcePrivacyPolicy({ project: eff.project, settings: getSettings(), modelInfo: modelInfo(modelId || chat.modelId) })
    if (!check.allowed) throw new Error(check.reason)
  } else if (deck) {
    const check = enforcePrivacyPolicy({ project: eff.project, settings: getSettings(), modelInfo: modelInfo(deckModelId(modelId)) })
    if (!check.allowed) throw new Error(check.reason)
  }
  const attached = await readAttachments(files || [])
  const user = { id: msgId(), role: 'user', text, skill: skill || null, activeFile: activeFile || null, at: Date.now(),
    files: attached.map(a => ({ name: a.name, path: a.path, image: !!a.image, chars: a.chars, text: a.image ? undefined : (a.chars <= MAX_FILE_CHARS ? a.text : null) })) }
  if (chat.title === 'New chat') { chat.title = text.replace(/\s+/g, ' ').trim().slice(0, 60) || 'New chat'; chat.titleAuto = !deck }
  chat.status = 'working'
  if (deck) {
    const prev = [...chat.messages].reverse().find(m => m.role === 'deck' && m.spec)
    const d = slot(deckModelId(modelId), { role: 'deck', stage: 'storyboard', opts: { ...deck, ...(prev && !deck.fresh ? { dir: prev.opts.dir } : {}) } })
    chat.messages.push(user, d)
    saveChat(chat)
    const ac = running.start(chatId)
    send('chat:changed', { chatId })
    void runDeck(chat, d, ac, () => planDeck(chat, d, user, prev && !deck.fresh ? prev : null, ac.signal))
  } else if (quorum?.length) {
    const q = { id: msgId(), role: 'quorum', at: Date.now(), pending: true, answers: quorum.map(id => slot(B.resolveModelId(id))), compare: null }
    chat.messages.push(user, q)
    saveChat(chat)
    const ac = running.start(chatId)
    send('chat:changed', { chatId })
    void answerQuorum(chat, q, ac)
  } else if ((modelId || chat.modelId) === 'auto') {
    const reply = slot('auto', { auto: { steps: [] } })
    chat.messages.push(user, reply)
    chat.modelId = 'auto'
    saveChat(chat)
    const ac = running.start(chatId)
    send('chat:changed', { chatId })
    void autoAnswer(chat, reply, ac)
  } else {
    const info = modelInfo(modelId || chat.modelId)
    const reply = slot(info.id)
    chat.messages.push(user, reply)
    chat.modelId = info.id
    saveChat(chat)
    const ac = running.start(chatId)
    send('chat:changed', { chatId })
    void answer(chat, reply, info, ac)
  }
  return { chatId }
}

async function answer(chat, reply, info, ac, { useSession = true } = {}) {
  const started = Date.now()
  const eff = effective(chat)
  const budget = createBudgetGuard(eff.project, reply.resourceBudget)
  const upto = chat.messages.indexOf(reply)
  const question = chat.messages[upto - 1]
  const inputTokens = estimateTokens(userContent(question || { text: '' }, { inlineFiles: true }) + eff.instructions)
  const outputTokens = 1024
  try {
    const permit = budget.canStart({ modelId: info.id, isCloud: info.kind !== 'ollama', inputTokens, outputTokens })
    if (!permit.allowed) throw new Error(`Budget limit reached before ${info.label}: ${permit.reason}`)
    const callStarted = Date.now()
    const r = await runSlot(chat, reply, info, upto, ac.signal, { useSession })
    budget.record({ modelId: info.id, isCloud: info.kind !== 'ollama', inputTokens, outputTokens, usage: r.usage, actualCostUsd: r.cost, elapsedMs: Date.now() - callStarted })
    finishSlot(reply, r, started)
    reply.resourceConsumption = { ...(reply.resourceConsumption || {}), budget: budget.snapshot() }
    if (ac.signal.aborted && ac.pauseRequested) reply.paused = true
  } catch (e) {
    if (ac.signal.aborted) { reply.stopped = true; if (ac.pauseRequested) reply.paused = true }
    else failSlot(reply, e)
  } finally {
    reply.stronger = nextStronger(chat, reply)
    reply.pending = false
    reply.seconds = Math.round((Date.now() - started) / 1000)
    running.delete(chat.id)
    chat.status = completedChatStatus(chat)
    saveRun(chat)
    send('chat:changed', { chatId: chat.id })
    notifyCompleted()
    void retitle(chat.id)
  }
}

async function answerQuorum(chat, q, ac) {
  const upto = chat.messages.indexOf(q)
  const eff = effective(chat)
  const budget = createBudgetGuard(eff.project)
  const question = chat.messages[upto - 1]
  const inputTokens = estimateTokens(userContent(question || { text: '' }, { inlineFiles: true }) + eff.instructions)
  chat.status = 'multiple-agents'
  saveChat(chat)
  send('chat:changed', { chatId: chat.id })
  const one = async a => {
    const started = Date.now()
    const info = modelInfo(a.modelId)
    try {
      const permit = budget.canStart({ modelId: info.id, isCloud: info.kind !== 'ollama', inputTokens, outputTokens: 1024 })
      if (!permit.allowed) throw new Error(`Budget limit reached: ${permit.reason}`)
      const callStarted = Date.now()
      const r = await runSlot(chat, a, info, upto, ac.signal, { useSession: false })
      budget.record({ modelId: info.id, isCloud: info.kind !== 'ollama', inputTokens, outputTokens: 1024, usage: r.usage, actualCostUsd: r.cost, elapsedMs: Date.now() - callStarted })
      finishSlot(a, r, started)
    } catch (e) { failSlot(a, e) }
    a.pending = false
    a.seconds = Math.round((Date.now() - started) / 1000)
    if (ac.signal.aborted) { a.stopped = true; if (ac.pauseRequested) a.paused = true }
    saveRun(chat)
    send('chat:changed', { chatId: chat.id })
    notifyCompleted()
  }
  try {
    // Cloud models run side by side. Local models share one graphics card, so they take turns.
    const local = q.answers.filter(a => modelInfo(a.modelId).kind === 'ollama')
    const cloud = q.answers.filter(a => modelInfo(a.modelId).kind !== 'ollama')
    await Promise.all([...cloud.map(one), (async () => { for (const a of local) await one(a) })()])
    if (getSettings().autoCompare && !ac.signal.aborted && q.answers.filter(a => !a.failed && a.text).length >= 2) await compareInto(chat, q, ac.signal, budget)
  } finally {
    if (ac.signal.aborted && ac.pauseRequested) q.paused = true
    q.pending = false
    running.delete(chat.id)
    chat.status = completedChatStatus(chat)
    saveRun(chat)
    send('chat:changed', { chatId: chat.id })
    notifyCompleted()
    void retitle(chat.id)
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
  if (win && !win.isDestroyed()) {
    try { win.setTitleBarOverlay({ ...OVERLAY[themeOf(s)], height: 40 }) } catch {}
  }
}
function createWindow() {
  const s = getSettings()
  nativeTheme.themeSource = s.theme === 'system' ? 'system' : s.theme
  const t = themeOf(s)
  const bounds = normalizeWindowBounds(s.bounds, screen.getAllDisplays())
  win = new BrowserWindow({
    width: bounds.width, height: bounds.height, x: bounds.x, y: bounds.y,
    minWidth: 760, minHeight: 520, show: false, title: 'Quorum',
    backgroundColor: t === 'light' ? '#f7f6f3' : '#1b1b1a',
    titleBarStyle: 'hidden', titleBarOverlay: { ...OVERLAY[t], height: 40 },
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true },
  })
  if (process.platform === 'win32') {
    completionDot = nativeImage.createFromPath(path.join(__dirname, '..', 'build', 'notification-dot.png'))
    if (completionDot.isEmpty()) completionDot = nativeImage.createFromDataURL('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAO0lEQVR4nGNQ3pLCQAnGJfEfBybKAFyasRpCqmYMQ8jRjGIIuZrhhowaQEUDKI5GqiQkqiRlqmQmkjAAKo/WdEg8NC4AAAAASUVORK5CYII=')
    win.on('focus', () => win.setOverlayIcon(null, ''))
  }
  let shown = false
  const showWindow = () => {
    if (shown || !win || win.isDestroyed()) return
    shown = true
    if (bounds.maximized) win.maximize()
    win.show()
    if (TEST && process.env.QUORUM_SCRIPT) { win.webContents.setBackgroundThrottling(false); void runTestScript() }
  }
  const showFallback = setTimeout(showWindow, 2500)
  win.once('ready-to-show', () => { clearTimeout(showFallback); showWindow() })
  win.on('close', () => {
    clearTimeout(showFallback)
    if (!TEST && !win.isDestroyed()) {
      const normal = win.getNormalBounds()
      setSettings({ bounds: { ...normal, maximized: win.isMaximized() } })
    }
  })
  let rendererReloads = 0
  let lastRendererCrashAt = 0
  win.webContents.on('render-process-gone', (_e, details) => {
    logAppEvent('error', `render-process-gone: ${JSON.stringify(details)}`)
    if (details?.reason === 'clean-exit' || details?.reason === 'killed') return
    const now = Date.now()
    if (now - lastRendererCrashAt > 30_000) rendererReloads = 0
    lastRendererCrashAt = now
    if (rendererReloads < 2 && win && !win.isDestroyed()) {
      rendererReloads++
      win.loadFile(path.join(__dirname, 'renderer', 'index.html'))
    }
  })
  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    logAppEvent('error', `did-fail-load (${code}): ${desc} [${url}]`)
  })
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'))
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

const MATERIAL_CHARS = 60_000 // per attached file in a guided task

// What the other main-process files need from this one. Values that change are read through getters.
const host = { USER, models, getProject, agentsStore, activeSkills, asksToRunSkillScripts, skillHasScripts, levelOf, getSettings, modelInfo,
    createBudgetGuard, send, extractText, templatesStore, libraryStore, MATERIAL_CHARS, cachedSkills, skillsStore, invalidateSkillsCache, TEST,
    loadChat, effective, workbenchExtraRoots, run, findPdftotext, skillRunsFor, MAX_FILE_CHARS, usesFolder, workedWithFiles, typedDirsFor,
    recentContext, webOK, saveRun, notifyInputNeeded, getProjects, saveProjects, setSettings, userContent, saveChat, hydrateBackendCooldowns,
    failSlot, backendCooldowns, runSlot, saveBackendCooldowns, finishSlot, running, completedChatStatus, notifyCompleted, answer, slot,
  get modelCache() { return modelCache }, get win() { return win } }
const autoMode = require('./auto_mode')(host)
const { approvals, retitle, autoAnswer, nextStronger, tryStronger,
    compareInto, compareQuorum, checkAnswer } = autoMode
Object.assign(host, autoMode)
const { deckModelId, runDeck, planDeck, buildDeck, reviewDeck } = require('./decks')(host)

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus() } })
app.whenReady().then(() => {
  recoverInterruptedChats()
  const handle = (ch, fn) => ipcMain.handle(ch, (event, arg) => {
    if (event.sender !== win?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Unauthorized IPC sender')
    return fn(arg)
  })
  const existing = p => typeof p === 'string' && path.isAbsolute(p) && fs.existsSync(p)
  require('./ipc/missions')(handle, host)
  handle('agents:list', projectId => agentsStore().list(getProject(projectId)))
  handle('agents:save', ({ id, patch }) => agentsStore().saveOverride(id, patch))
  handle('agents:reset', id => agentsStore().resetOverride(id))
  handle('models:list', async opts => [...(opts?.noAuto ? [] : [AUTO]), ...(await models(opts || {})).filter(m => opts?.includeHidden || !m.hidden)])
  handle('settings:get', () => ({ ...getSettings(), resolvedTheme: themeOf(getSettings()) }))
  handle('settings:set', patch => { const s = setSettings(patch); if ('theme' in patch) applyTheme(); return { ...s, resolvedTheme: themeOf(s) } })
  handle('projects:list', () => getProjects())
  handle('project:save', p => {
    const list = getProjects()
    const i = list.findIndex(x => x.id === p.id)
    const prev = i >= 0 ? list[i] : {}
    const policy = VALID_PRIVACY_POLICIES.includes(p.privacyPolicy) ? p.privacyPolicy : (prev.privacyPolicy || 'ask-before-cloud')
    const clean = {
      id: p.id || newId('p'),
      name: (p.name || 'Untitled project').slice(0, 80),
      cwd: p.cwd || null,
      permission: p.permission || null,
      modelId: p.modelId || null,
      privacyPolicy: policy,
      pythonVenv: p.pythonVenv || null,
      agents: Array.isArray(p.agents) ? [...new Set(p.agents.map(String).filter(Boolean))] : (prev.agents || []),
      skills: Array.isArray(p.skills) ? [...new Set(p.skills.map(String).filter(Boolean))] : (prev.skills || []),
      templates: Array.isArray(p.templates) ? [...new Set(p.templates.map(String).filter(Boolean))] : (prev.templates || []),
      agentOverrides: p.agentOverrides && typeof p.agentOverrides === 'object' ? p.agentOverrides : (prev.agentOverrides || {}),
      instructions: p.instructions || '',
      resourceBudget: mergeBudgets(p.resourceBudget || {}),
      budgetUsage: prev.budgetUsage || null,
      collapsed: !!p.collapsed,
      created: p.created || prev.created || Date.now(),
    }
    if (i >= 0) list[i] = { ...prev, ...clean }; else list.push(clean)
    saveProjects(list)
    return list[i >= 0 ? i : list.length - 1]
  })
  handle('project:resetBudget', id => {
    const list = getProjects()
    const i = list.findIndex(x => x.id === id)
    if (i < 0) return null
    list[i] = { ...list[i], budgetUsage: null }
    saveProjects(list)
    return list[i]
  })
  handle('project:delete', id => {
    saveProjects(getProjects().filter(p => p.id !== id))
    for (const c of listChats().filter(c => c.projectId === id)) { const ch = loadChat(c.id); ch.projectId = null; saveChat(ch) }
    return true
  })
  handle('chats:list', () => listChats())
  handle('chat:get', id => { const c = loadChat(id); if (c) { c.isRunning = running.has(id); c.cost = chatCost(c); c.effective = effective(c) } return c })
  handle('chat:ack', id => {
    if (typeof id !== 'string') return false
    activeChatId = id
    const c = loadChat(id)
    if (!c) return false
    if (c.status === 'completed-unread') { c.status = 'idle'; saveChat(c); send('chat:changed', { chatId: id }) }
    return true
  })
  handle('chat:create', arg => newChat(typeof arg === 'string' ? { modelId: arg } : arg))
  handle('chat:delete', id => { running.stop(id); chatIndex?.delete(id); fs.rmSync(chatFile(id), { force: true }); return true })
  handle('chat:update', ({ id, patch }) => {
    const c = loadChat(id); if (!c) return null
    if ('title' in patch && patch.title !== c.title) c.titleAuto = false
    for (const k of ['title', 'pinned', 'modelId', 'cwd', 'permission', 'instructions', 'projectId', 'cloudOK']) if (k in patch) c[k] = patch[k]
    if ('cwd' in patch || 'projectId' in patch) { c.claudeSessionId = null; c.claudeSyncedCount = 0 } // a new folder means a new Claude session
    saveChat(c)
    c.cost = chatCost(c); c.effective = effective(c); c.isRunning = running.has(id)
    return c
  })
  handle('chat:send', arg => { activeChatId = arg.chatId; return sendMessage(arg) })
  handle('chat:stop', id => running.stop(id))
  handle('chat:pause', id => running.pause(id))
  handle('chat:resume', async id => {
    const c = loadChat(id)
    if (!c) throw new Error('Chat not found')
    if (running.has(id)) throw new Error('This chat is already running')
    activeChatId = id
    const last = c.messages.at(-1)
    const background = job => { void job.catch(e => send('app:error', e.message)); return { chatId: id } }
    // An interrupted check runs again on its answer; the answer itself stays.
    const check = c.messages.findLast(m => m.role === 'check' && m.paused)
    if (check) {
      c.messages = c.messages.filter(m => m !== check)
      c.status = 'idle'
      saveChat(c)
      const arg = { chatId: id, msgId: check.checks }
      return background(c.messages.some(m => m.id === check.checks && m.role === 'deck') ? reviewDeck(arg) : checkAnswer(arg))
    }
    // The answers were in and only the comparison was interrupted.
    if (last?.role === 'quorum' && last.answers?.length && last.answers.every(a => !a.paused && !a.pending) && last.answers.filter(a => !a.failed && a.text).length >= 2) {
      delete last.paused
      saveChat(c)
      return background(compareQuorum({ chatId: id, msgId: last.id }))
    }
    // The storyboard was approved and only the build was interrupted.
    if (last?.role === 'deck' && last.stage === 'building') { await buildDeck({ chatId: id, msgId: last.id }); return { chatId: id } }
    const user = c.messages.findLast(m => m.role === 'user')
    if (!user) throw new Error('Nothing to resume in this chat')
    const quorum = last?.role === 'quorum' ? (last.answers || []).map(a => a.modelId) : null
    const deck = last?.role === 'deck' ? last.opts : null
    return sendMessage({ chatId: id, text: user.text, files: (user.files || []).map(f => f.path).filter(Boolean), modelId: c.modelId, quorum, skill: user.skill || null, deck, activeFile: user.activeFile || null, replaceFrom: user.id })
  })
  handle('chat:stronger', arg => { void tryStronger(arg).catch(e => send('app:error', e.message)); return true })
  handle('auto:approve', ({ msgId: id, choice }) => { approvals.get(id)?.(choice); return true })
  handle('chat:check', arg => { void checkAnswer(arg).catch(e => send('app:error', e.message)); return true })
  handle('chat:compare', arg => { void compareQuorum(arg).catch(e => send('app:error', e.message)); return true })
  handle('chat:export', arg => exportChat(arg))
  handle('usage:summary', async () => { await models(); return usageSummary() })
  require('./ipc/skills')(handle, host)
  handle('dialog:pickDocx', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Word documents', extensions: ['docx'] }] })
    return r.canceled ? null : r.filePaths[0]
  })
  require('./ipc/workbench')(handle, host)
  require('./ipc/library')(handle, host)
  require('./ipc/teaching')(handle, host)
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
  handle('dialog:pickTeachingFiles', async kind => {
    const folders = {
      books: path.join(os.homedir(), 'Box', 'Books'),
      course: getSettings().courseFolder || os.homedir(), // the last folder course files were chosen from
    }
    const folder = folders[kind]
    if (!folder) return []
    const r = await dialog.showOpenDialog(win, { defaultPath: fs.existsSync(folder) ? folder : os.homedir(), properties: ['openFile', 'multiSelections'], filters: [{ name: 'PDF textbooks and resources', extensions: ['pdf'] }] })
    if (r.canceled || !r.filePaths.length) return []
    if (kind === 'course') setSettings({ courseFolder: path.dirname(r.filePaths[0]) })
    return r.filePaths
  })
  handle('dialog:pickFolder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })
  handle('tools:status', () => toolStatus())
  handle('shell:open', url => {
    try { const parsed = new URL(url); if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return shell.openExternal(parsed.href) }
    catch {}
    return false
  })
  createWindow()
})
app.on('window-all-closed', () => { for (const ac of running.values()) ac.abort(); for (const ac of pulls.values()) ac.abort(); app.quit() })
