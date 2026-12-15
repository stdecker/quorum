// Quorum: main process. Owns the window, chat and project storage, file reading and model calls.
const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, nativeImage, Notification, screen } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { execFile } = require('node:child_process')
const B = require('./backends')
const { cooldown, classifyBackendError, fallbackTitle, shouldDisableHardwareAcceleration, normalizeWindowBounds } = require('./runtime')
const { createWord } = require('./word')
const { editDocx, editDocxStructure, applyDocxRedlines, addDocxComments } = require('./docx_edit')
const { SkillManager, suggestSkills, stageSkillWorkspace } = require('./skills')
const { modelCapabilities, scriptRuntimes, installedRuntimes } = require('./capabilities')
const { agentForSkill, getAgent, AgentRegistry, buildAgentSystemPrompt, validateAgentOutput } = require('./agents')
const { VALID_PRIVACY_POLICIES, effectivePrivacyPolicy, enforcePrivacyPolicy, estimateTokens, ResourceBudget, mergeBudgets, accumulateUsage, selectReviewer, shouldIndependentlyReview } = require('./orchestration')
const { runScientificScript, discoverScientificEnvironment, createProjectVenv, resolvePythonExecutable } = require('./scientific')
const { TemplateLibrary } = require('./templates')
const { seedBuiltinWorkflows } = require('./workflows')
const Teaching = require('./teaching')
const Workbench = require('./workbench')
const { LocalLibrary } = require('./rag')
const Citations = require('./citations')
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
const MissionEngine = require('../missions/mission_engine')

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
      skillReaders, onFile, signal, web: allowWeb, readChars: Math.round((info.ctx || 8192) * 0.8) }) : null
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
    return B.runOllama({ model: info.model, turns, system, ctx: info.ctx, think: info.think, tools, onText, onActivity, signal })
  }
  if (info.kind === 'claude') {
    const r = await B.runClaude({ model: info.model, prompt: claudePrompt(chat, upto, { useSession }), sessionId: useSession ? chat.claudeSessionId : null,
      cwd: eff.cwd, extraDirs: [...typedDirsFor(chat, upto), ...(activeFileDir ? [activeFileDir] : []), ...skillDirs], level: permission, connectors: getSettings().connectors, system: [eff.instructions, activeFileNote, ...skillInstructions, skillWorkspaceNote].filter(Boolean).join('\n\n'), onText, onActivity, onFile, signal })
    if (useSession && r.sessionId) { chat.claudeSessionId = r.sessionId; chat.claudeSyncedCount = upto + 1 }
    return r
  }
  const turns = historyTurns(chat, upto, { vision: false })
  if (selectedSkills.length) turns[turns.length - 1].content = `Use the ${selectedSkills.map(s => s.name).join(', ')} skill workflow.\n\n${turns.at(-1).content}`
  return B.runCli({ kind: info.kind, turns, system: [eff.instructions, activeFileNote, ...skillInstructions, skillWorkspaceNote].filter(Boolean).join('\n\n'), images: info.kind === 'codex' ? images.map(f => f.path) : [],
    ...(usesFolder(info, eff) ? { folder: eff.cwd, extraDirs: [...typedDirsFor(chat, upto), ...(activeFileDir ? [activeFileDir] : []), ...skillDirs], level: permission } : {}),
    onText, signal, userData: USER() })
  } finally { for (const stage of skillStages) stage.cleanup() }
}

function finishSlot(slot, r, started) {
  slot.text = r.text || (r.aborted ? '' : '(empty answer)')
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

async function sendMessage({ chatId, text, files, modelId, quorum, skill, deck, activeFile }) {
  const chat = loadChat(chatId)
  if (!chat) throw new Error('Chat not found')
  if (running.has(chatId)) throw new Error('This chat is still answering')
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

function relevantExcerpt(text, query, maxChars = 28_000) {
  const terms = [...new Set(String(query || '').toLowerCase().match(/[a-z0-9]{3,}/g) || [])]
    .filter(t => !new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'about', 'make', 'build', 'slides', 'lecture', 'create']).has(t))
  const pages = String(text).split('\f')
  const ranked = pages.map((body, i) => {
    const lower = body.toLowerCase()
    const score = terms.reduce((n, term) => n + Math.min(5, lower.split(term).length - 1), 0)
    return { i, body: body.trim(), score }
  }).filter(p => p.body).sort((a, b) => b.score - a.score || a.i - b.i)
  const selected = []
  let chars = 0
  for (const p of ranked) {
    const body = p.body.slice(0, 3500)
    const row = `[Page ${p.i + 1}]\n${body}`
    if (chars + row.length > maxChars) continue
    selected.push({ i: p.i, row }); chars += row.length
    if (selected.length >= 10) break
  }
  return selected.sort((a, b) => a.i - b.i).map(p => p.row).join('\n\n')
}

async function deckMaterial(chat, upto, query = '') {
  // Every document and image the user attached in this chat so far.
  const users = chat.messages.slice(0, upto + 1).filter(m => m.role === 'user')
  const docs = users.flatMap(m => (m.files || []).filter(f => !f.image))
  const figures = [...new Set(users.flatMap(m => (m.files || []).filter(f => f.image).map(f => f.path)))]
  const material = (await Promise.all(docs.map(async f => {
    let text = f.text
    if (text == null && f.path) {
      try { text = await extractText(f.path) } catch (e) { text = `[Could not extract this source: ${e.message}]` }
    }
    if (text == null) text = `(source unavailable: ${f.path})`
    if (text.length > MAX_FILE_CHARS) text = relevantExcerpt(text, query)
    return `--- File: ${f.name} ---\n${text}\n--- End of ${f.name} ---`
  }))).join('\n\n')
  return { material, figures }
}

async function runDeck(chat, d, ac, job) {
  const started = Date.now()
  try { await job() } catch (e) { if (ac.signal.aborted) { d.stopped = true; if (ac.pauseRequested) d.paused = true } else failSlot(d, e) } finally {
    if (ac.signal.aborted && ac.pauseRequested) d.paused = true
    d.pending = false
    d.seconds = Math.round((Date.now() - started) / 1000)
    running.delete(chat.id)
    chat.status = completedChatStatus(chat)
    saveRun(chat)
    send('chat:changed', { chatId: chat.id })
    notifyCompleted()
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
  const { material, figures } = await deckMaterial(chat, chat.messages.indexOf(user), user.text)
  let supplement = ''
  if (o.webEnrichment && webOK(chat)) {
    const tools = T.makeTools({ root: effective(chat).cwd, level: levelOf(effective(chat).permission), readDoc: extractText, web: true, signal })
    const results = await tools.call('web_search', { query: user.text.replace(/[\r\n]+/g, ' ').slice(0, 240) })
    const urls = [...new Set(results.match(/https?:\/\/[^\s)<>]+/g) || [])].slice(0, 3)
    const pages = []
    for (const url of urls) {
      if (signal.aborted) break
      const text = await tools.call('fetch_url', { url })
      if (!/^Error:/.test(text)) pages.push(`Source URL: ${url}\n${text.slice(0, 7000)}`)
    }
    if (pages.length) supplement = pages.join('\n\n---\n\n')
  }
  const { prompt, roles } = S.storyboardPrompt(s, { request: user.text, material, supplement, figures, template: o.template, arc, minutes: +o.minutes || 12, current: prev?.spec ? { title: prev.spec.deck.title, slides: prev.spec.slides.map(({ notes, ...x }) => x) } : null })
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
  chat.status = 'working'
  const ac = running.start(chatId)
  saveChat(chat); send('chat:changed', { chatId })
  const storyboard = d.text
  void runDeck(chat, d, ac, async () => {
    const s = getSettings()
    const user = [...chat.messages.slice(0, chat.messages.indexOf(d))].reverse().find(m => m.role === 'user')
    const { material } = await deckMaterial(chat, chat.messages.indexOf(user), user.text)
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
  chat.status = 'working'
  const ac = running.start(chatId)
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
    notifyCompleted()
  }
  return true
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

// ---------- auto mode ----------
const approvals = new Map() // answer id -> resolve(choice)
function autoRouterId() {
  const want = B.resolveModelId(getSettings().autoRouter || '')
  const ok = m => m && m.kind === 'ollama' && !m.embedding
  if (ok(modelInfo(want))) return want
  const locals = modelCache.filter(m => ok(m) && !m.hidden)
  return (locals.find(m => A.strength(m) >= 2) || locals[0])?.id || null
}
// Prefer the smallest available local model for tiny helper tasks (like chat titles) to avoid VRAM swaps.
function fastLocalModelId() {
  const locals = modelCache.filter(m => m && m.kind === 'ollama' && !m.embedding && !m.hidden)
  if (!locals.length) return autoRouterId()
  locals.sort((a, b) => (Number(a.size) || Number.MAX_SAFE_INTEGER) - (Number(b.size) || Number.MAX_SAFE_INTEGER))
  return locals[0].id
}
function isObviousSimplePrompt(chat, question, selectedSkills) {
  const text = String(question?.text || '').trim()
  if (!text || text.length > 180) return false
  if ((question?.files || []).length || selectedSkills.length) return false
  if (chat.messages.filter(m => m.role === 'user').length > 1) return false
  if (/\b(code|script|python|rscript|debug|fix|edit|file|folder|csv|docx|pptx|pdf|protocol|irb|consent|statistic|power|simulate|manuscript|grant|review|search|web|github|latest|current|202\d)\b/i.test(text)) return false
  return true
}
function questionOf(chat, reply) {
  const i = chat.messages.indexOf(reply)
  return { upto: i, question: chat.messages[i - 1] }
}
// The ordered models Auto may use for this question, and where to start.
async function routeFor(chat, question, signal, onStep, budget = null) {
  const s = getSettings()
  const eff = effective(chat)
  const selectedSkills = skillRunsFor(question, null, eff.project)
  const scriptSkill = asksToRunSkillScripts(question) ? selectedSkills.find(skillHasScripts) : null
  const need = A.needsOf(question, MAX_FILE_CHARS, name => !!scriptSkill || skillHasScripts(activeSkills(eff.project).find(x => x.id === name || x.name === name || x.dir === name)))
  const why = []
  const permission = levelOf(eff.permission)
  need.toolOK = m => usesFolder(m, eff)
  if (scriptSkill) {
    need.tools = true
    need.toolOK = m => modelCapabilities(m, { folderAccess: usesFolder(m, eff), permission, skill: scriptSkill, availableRuntimes: installedRuntimes() }).canRunSkillScripts
    const runtimes = scriptRuntimes(scriptSkill)
    why.push(`${scriptSkill.name} needs its ${runtimes.join(' and ')} script runtime; selecting the lowest-cost provider allowed to run it`)
  }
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
  const fast = A.fastRoute(question, { activeFile: question.activeFile, selectedSkills, hasHistory: chat.messages.filter(m => m.role === 'user').length > 1 })
  if (fast) {
    level = fast.level
    code = !!fast.code
    if (fast.edits) need.edits = true
    if (fast.web) need.web = true
    if (fast.tools) need.tools = true
    why.unshift(fast.why)
  } else if (!need.tools && router) {
    onStep(`Choosing a model with ${modelInfo(router).label}`)
    const files = (question.files || []).map(f => `${f.name}${f.image ? ' (image)' : f.chars ? ` (${f.chars.toLocaleString()} characters)` : ''}`).join(', ')
    try {
      const info = modelInfo(router)
      const routePrompt = A.routePrompt(question, files, chat.messages.indexOf(question) > 0, recentContext(chat, chat.messages.indexOf(question) + 1))
      const inputTokens = Math.ceil(routePrompt.length / 4)
      const permit = budget?.canStart({ modelId: info.id, inputTokens, outputTokens: 128 })
      if (permit && !permit.allowed) throw Object.assign(new Error(permit.reason), { budgetBlocked: true })
      const routeStarted = Date.now()
      const r = await B.runOllama({ model: info.model, turns: [{ role: 'user', content: routePrompt }], ctx: 4096, keepAlive: '2m', format: A.ROUTE_SCHEMA, onText: () => {}, signal })
      budget?.record({ modelId: info.id, inputTokens, outputTokens: 128, usage: r.usage, elapsedMs: Date.now() - routeStarted })
      const v = JSON.parse(r.text.trim().replace(/^```(?:json)?|```$/g, ''))
      if (A.MIN[v.level]) level = v.level
      code = !!v.code
      if (v.edits) need.edits = true
      if (v.web) need.web = true
      if (v.tools || v.edits || v.web) { need.tools = true; why.unshift(v.why ? `${v.why}; needs to work with files` : 'needs to work with files') }
      else if (v.why) why.unshift(`${v.why} (${level})`)
    } catch (e) { if (signal.aborted) throw e; why.push(e.budgetBlocked ? e.message : 'the router model didn\'t answer, so starting at a strong local model') }
  }
  let ids = [...s.autoLadder]
  const codeId = B.resolveModelId(s.autoCodeModel || '')
  if (code && modelInfo(codeId).kind === 'ollama' && !ids.includes(codeId)) {
    const at = ids.findIndex(id => A.strength(modelInfo(id)) >= 2)
    ids.splice(at < 0 ? ids.length : at, 0, codeId)
  }
  // Edits: ChatGPT only reads at levels without commands, so it can't make changes there.
  const lvl = levelOf(eff.permission)
  const canEdit = m => !(m.kind === 'codex' && !lvl.full && !lvl.commands?.length)
  const baseOK = need.toolOK
  need.toolOK = m => baseOK(m) && (!need.edits || canEdit(m)) && (!need.web || m.kind !== 'ollama' || webOK(chat))
  let list = ids.map(modelInfo).filter(m => A.eligible(m, need) && enforcePrivacyPolicy({ project: eff.project, settings: s, modelInfo: m }).allowed)
  if (need.tools && !list.length && !need.scriptSkill && eff.privacyPolicy !== 'local-only') list = [modelInfo('claude-sonnet')]
  if (need.scriptSkill && !list.length) throw new Error(`No enabled provider can run the ${scriptRuntimes(scriptSkill).join(', ')} script required by ${scriptSkill.name}. Allow the required program in this chat's permissions and enable folder access for its provider.`)
  if (need.edits) why.push('it asks for changes to files')
  // File work needs at least a strong local model.
  let start = list.findIndex(m => A.strength(m) >= Math.max(A.MIN[level], need.tools ? 2 : 1))
  if (code && start >= 0 && list[start].id !== codeId) { const c = list.findIndex(m => m.id === codeId); if (c >= 0 && A.strength(list[c]) >= A.MIN[level] - 0) start = Math.min(start, c) }
  if (start < 0) start = Math.max(0, list.length - 1)
  // Tool work that isn't trivial goes straight to Sonnet when it's on the list: Claude answers aren't re-checked.
  if (need.tools && level !== 'simple' && list[start]?.kind === 'claude') { const so = list.findIndex(m => m.id === 'claude-sonnet'); if (so > start) start = so }
  return { list, start, level, why: why.join('; ') || `${level} task` }
}
// May this answer leave the PC for this model? Asks in the chat when settings say so.
async function cloudAllowed(chat, reply, info, reason, signal) {
  const eff = effective(chat)
  const privacy = enforcePrivacyPolicy({ project: eff.project, settings: getSettings(), modelInfo: info })
  if (!privacy.allowed) return false
  if (eff.project?.privacyPolicy === 'allow-cloud' && getSettings().autoCloud !== 'never') return true
  const mode = getSettings().autoCloud
  if (mode === 'always' || (mode === 'chat' && chat.cloudOK)) return true
  if (mode === 'never') return false
  reply.awaiting = { modelId: info.id, reason, perChat: mode === 'chat', files: (chat.messages[chat.messages.indexOf(reply) - 1]?.files || []).length }
  chat.status = 'needs-input'
  saveRun(chat); send('chat:changed', { chatId: chat.id })
  notifyInputNeeded(info)
  const choice = await new Promise(res => {
    approvals.set(reply.id, res)
    signal.addEventListener('abort', () => res('local'), { once: true })
  })
  approvals.delete(reply.id)
  delete reply.awaiting
  if (choice === 'chat') chat.cloudOK = true
  if (choice === 'always') setSettings({ autoCloud: 'always' })
  chat.status = 'working'
  saveRun(chat); send('chat:changed', { chatId: chat.id })
  return choice === 'once' || choice === 'chat' || choice === 'always'
}
// What the answering model was told besides the question: chat/project instructions and any skills.
function givenTo(chat, info, question) {
  const skills = info.kind === 'ollama' ? [...new Set([...(info.skills || []), ...(question.skill ? [question.skill] : [])])] : (question.skill ? [question.skill] : [])
  return [effective(chat).instructions, ...skills.map(n => `Skill "${n}":\n${B.skillText(n, { userDataDir: USER() }) || ''}`)].filter(Boolean).join('\n\n')
}
async function autoVerdict(chat, question, answerText, signal, answeredBy, activity, budget = null) {
  const reviewer = selectReviewer(modelCache, answeredBy.id, { privacy: 'local-only' })
  if (!reviewer) return { adequate: true, reviewSkipped: 'No different available local model can independently review this answer.' }
  const info = reviewer
  const qi = chat.messages.indexOf(question)
  const toolLog = answeredBy.kind === 'ollama' ? (activity || []).filter(a => !/^Checking /.test(a)).join('; ') : null
  if (A.unfoundedClaim(answerText, toolLog ?? null)) return { adequate: false, problem: 'It says it inspected or read things, but it used no tools, so it could not have.' }
  const prompt = A.checkPrompt(userContent(question, { inlineFiles: true }), answerText, givenTo(chat, answeredBy, question), { context: recentContext(chat, qi + 1), folders: usesFolder(answeredBy, effective(chat)), toolLog })
  const inputTokens = Math.ceil(prompt.length / 4), permit = budget?.canStart({ modelId: info.id, inputTokens, outputTokens: 256 })
  if (permit && !permit.allowed) return { adequate: true, reviewSkipped: permit.reason, reviewerId: info.id }
  const started = Date.now()
  try {
    const r = await B.runOllama({ model: info.model, turns: [{ role: 'user', content: prompt }], ctx: 16384, keepAlive: '2m', format: A.CHECK_SCHEMA, onText: () => {}, signal })
    budget?.record({ modelId: info.id, inputTokens, outputTokens: 256, usage: r.usage, elapsedMs: Date.now() - started })
    try { return { ...JSON.parse(r.text.trim().replace(/^```(?:json)?|```$/g, '')), reviewerId: info.id, usage: r.usage || null } }
    catch { return { adequate: true, reviewSkipped: 'Independent reviewer returned non-JSON output; keeping answer.', reviewerId: info.id, usage: r.usage || null } }
  } catch (e) {
    if (signal?.aborted) throw e
    return { adequate: true, reviewSkipped: `Independent reviewer unavailable (${e.message}); keeping answer.`, reviewerId: info.id }
  }
}
// Replace the placeholder title (the first prompt's text) with a short topic name from the local router model.
// Runs once, after the first answer; a rename made by the user in the meantime is kept.
const TITLE_SCHEMA = { type: 'object', required: ['title'], properties: { title: { type: 'string' } } }
async function retitle(chatId) {
  try {
    const chat = loadChat(chatId)
    await models()
    const id = fastLocalModelId()
    if (!chat?.titleAuto || getSettings().autoTitle === false) return
    const q = chat.messages.find(m => m.role === 'user')
    // Quorum answers are stored under the quorum message, not alongside it.
    const a = chat.messages.flatMap(m => m.role === 'quorum' ? (m.answers || []) : [m])
      .find(m => m.role === 'assistant' && m.text && !m.failed)
    if (!q || !a) return
    const prompt = `Write a short title for this chat, 3 to 6 words, naming its topic. Use sentence case, no quotes and no ending punctuation. Do not copy the user's first words. Reply with JSON.\n\nUser's message:\n${q.text.slice(0, 1500)}\n\nStart of the answer:\n${a.text.slice(0, 1500)}`
    const budget = createBudgetGuard(getProject(chat.projectId))
    const inputTokens = estimateTokens(prompt)
    const permit = id ? budget.canStart({ modelId: id, isCloud: false, inputTokens, outputTokens: 48 }) : { allowed: false }
    const started = Date.now()
    const r = (id && permit.allowed) ? await B.runOllama({ model: modelInfo(id).model, turns: [{ role: 'user', content: prompt }], ctx: 4096, keepAlive: '2m', think: false, format: TITLE_SCHEMA, onText: () => {}, signal: AbortSignal.timeout(15000) }).catch(() => ({ text: '' })) : { text: '' }
    if (id && permit.allowed && r.text) budget.record({ modelId: id, isCloud: false, inputTokens, outputTokens: 48, usage: r.usage, elapsedMs: Date.now() - started })
    const raw = String(r.text || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '')
    let candidate
    try { candidate = JSON.parse(raw).title } catch { if (!/[{}\n]/.test(raw) && raw.split(/\s+/).length <= 10) candidate = raw }
    const title = String(candidate || fallbackTitle(q.text)).replace(/\s+/g, ' ').replace(/^["'“”]+|["'“”.]+$/g, '').trim().slice(0, 60)
    const fresh = loadChat(chatId)
    if (!title || !fresh?.titleAuto) return
    saveChat({ ...fresh, title, titleAuto: false })
    send('chat:changed', { chatId })
  } catch (e) {
    // Keep the first-prompt title, but make a failed local title request visible for troubleshooting.
    send('app:error', `Couldn't generate a chat name: ${e.message}`)
  }
}
async function autoAnswer(chat, reply, ac) {
  hydrateBackendCooldowns()
  const started = Date.now(), signal = ac.signal
  const { upto, question } = questionOf(chat, reply)
  const project = getProject(chat.projectId)
  const budget = createBudgetGuard(project, reply.resourceBudget)
  const highRisk = /\b(clinical|irb|informed consent|regulatory|medical device|participant safety|statistical analysis|p\s*[<=>]|sample size|student grading|grade an exam)\b/i.test(question.text || '')
  const push = () => send('chat:stream', { chatId: chat.id, msgId: reply.id, text: reply.text, activity: reply.activity, outputs: reply.outputs })
  const step = t => { reply.activity.push(t); push() }
  try {
    const route = await routeFor(chat, question, signal, step, budget)
    reply.auto.why = route.why
    const reviewRequired = shouldIndependentlyReview({ risk: highRisk ? 'high' : 'low', complexity: /complex|expert/i.test(route.why) ? 'complex' : 'routine' })
    reply.auto.reviewRequired = reviewRequired
    let i = route.start, reason = route.why, retryWith = null
    while (i < route.list.length && !signal.aborted) {
      const info = route.list[i]
      const key = info.kind === 'ollama' ? info.id : info.kind
      const requestText = userContent(question, { inlineFiles: true }) + givenTo(chat, info, question)
      const inputTokens = Math.ceil(requestText.length / 4), outputTokens = 1024
      const budgetDecision = budget.canStart({ modelId: info.id, isCloud: info.kind !== 'ollama', inputTokens, outputTokens })
      if (!budgetDecision.allowed) {
        reason = budgetDecision.reason
        reply.auto.steps.push({ modelId: info.id, outcome: 'budget-blocked', note: reason })
        if (!reply.text) failSlot(reply, new Error(`Auto stopped before ${info.label}: ${reason}`))
        else reply.auto.note = reason
        break
      }
      if ((backendCooldowns.get(key) || 0) > Date.now()) { reason = `${info.label} is temporarily unavailable`; reply.auto.steps.push({ modelId: info.id, outcome: 'failed', note: reason }); i++; continue }
      if (info.kind !== 'ollama' && !(await cloudAllowed(chat, reply, info, reason, signal))) { reply.auto.keptLocal = true; break }
      if (signal.aborted) break
      Object.assign(reply, { modelId: info.id, text: '', failed: false, error: undefined, activity: [], outputs: [], cost: undefined })
      reply.auto.picked = info.id
      saveRun(chat); send('chat:changed', { chatId: chat.id })
      const claudeTried = reply.auto.steps.some(x => modelInfo(x.modelId).kind === 'claude')
      // Each model but the last gets a smart stall watchdog (60s cold-start / 45s mid-stream silence) + total duration cap.
      const mins = +getSettings().autoMinutes || 0, lastLevel = i === route.list.length - 1
      const attempt = new AbortController(), onStop = () => attempt.abort()
      signal.addEventListener('abort', onStop, { once: true })
      let timedOut = false, stalled = false, hadProgress = false
      const timer = mins > 0 && !lastLevel ? setTimeout(() => { timedOut = true; attempt.abort() }, mins * 60_000) : null
      let stallTimer = null
      const armStall = ms => {
        clearTimeout(stallTimer)
        if (!lastLevel) stallTimer = setTimeout(() => { stalled = true; attempt.abort() }, ms)
      }
      armStall(60_000)
      const onProgress = () => { hadProgress = true; armStall(45_000) }
      let r, err
      const feedback = retryWith?.modelId === info.id ? retryWith : null
      const callStarted = Date.now()
      try { r = await runSlot(chat, reply, info, upto, attempt.signal, { useSession: !claudeTried, feedback, onProgress }) } catch (e) { err = e } finally { clearTimeout(timer); clearTimeout(stallTimer); signal.removeEventListener('abort', onStop) }
      if (r) budget.record({ modelId: info.id, isCloud: info.kind !== 'ollama', inputTokens, outputTokens, usage: r.usage, actualCostUsd: r.cost, elapsedMs: Date.now() - callStarted })
      if (signal.aborted) { reply.stopped = true; if (ac.pauseRequested) reply.paused = true; break }
      if (stalled) err = new Error(hadProgress ? 'Stalled with no new output for 45 seconds' : 'No response started within 60 seconds')
      else if (timedOut) err = new Error(`No answer after ${mins} minute${mins === 1 ? '' : 's'}`)
      if (err || !r?.text?.trim() || r.aborted) {
        const wait = cooldown(err?.message || '')
        if (wait) { backendCooldowns.set(key, Date.now() + wait); saveBackendCooldowns() }
        if (reply.outputs.length) { failSlot(reply, new Error('Task interrupted after writing files; inspect outputs before retrying. ' + (err?.message || 'Incomplete answer'))); break }
        reply.text = ''
        reason = `${info.label} couldn't answer: ${err?.message || 'it returned nothing'}`
        reply.auto.steps.push({ modelId: info.id, outcome: 'failed', errorType: classifyBackendError(err?.message || ''), cooldownUntil: wait ? Date.now() + wait : null, note: err?.message || 'Empty answer' })
        retryWith = null
        i++; continue
      }
      finishSlot(reply, r, started)
      if (backendCooldowns.delete(key)) saveBackendCooldowns()
      if (reply.outputs.length) break // Do not repeat a task that has already written files.
      const last = i === route.list.length - 1

      // 1. Instant (<1 ms, 0 VRAM swap) deterministic check on every non-final answer.
      const toolLog = info.kind === 'ollama' ? (reply.activity || []).filter(a => !/^Checking /.test(a)).join('; ') : null
      const det = A.deterministicCheck(reply.text, { folders: usesFolder(info, effective(chat)), toolLog })
      if (!det.adequate && !last) {
        reason = `${info.label}'s answer fell short: ${det.problem}`
        reply.auto.steps.push({ modelId: info.id, outcome: 'fell short', note: det.problem, text: reply.text, outputs: reply.outputs })
        // Only retry the SAME local model (still warm in VRAM!) when it made a fixable tool-use slip.
        if (det.retrySameModel && info.kind === 'ollama' && !retryWith) {
          retryWith = { modelId: info.id, text: reply.text, problem: det.problem }
          step(`Nudging ${info.label} to use its tools`)
          continue
        }
        retryWith = null
        i++; continue
      }

      // 2. Second-model LLM check: reserved for high-risk/complex tasks, or non-simple local answers when autoCheck is on.
      // Never swap VRAM to check a simple local answer or re-check Gemini/ChatGPT/Claude unless high-risk reviewRequired is set.
      const needsLlmCheck = reviewRequired || (getSettings().autoCheck && !last && info.kind === 'ollama' && route.level !== 'simple')
      if (!needsLlmCheck) break
      step(`Checking ${info.label}'s answer`)
      const v = await autoVerdict(chat, question, reply.text, signal, info, [...reply.activity], budget)
      if (signal.aborted) break
      if (v.reviewerId) reply.auto.review = { agentId: 'scientific-reviewer', modelId: v.reviewerId, reason: 'Independent local review of the answer.' }
      if (v.reviewSkipped) reply.auto.reviewSkipped = v.reviewSkipped
      if (v.reviewSkipped && reviewRequired) reply.auto.humanReviewRequired = true
      if (v.adequate !== false) { reply.auto.checked = !v.reviewSkipped; break }
      reason = `${info.label}'s answer fell short: ${v.problem || 'the check failed it'}`
      reply.auto.steps.push({ modelId: info.id, outcome: 'fell short', note: v.problem || '', text: reply.text, outputs: reply.outputs })
      // Punt immediately to the next stronger model rather than swapping VRAM twice to retry a weaker local model.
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
  } catch (e) { if (!signal.aborted) failSlot(reply, e); else { reply.stopped = true; if (ac.pauseRequested) reply.paused = true } } finally {
    reply.auto.resourceConsumption = budget.snapshot()
    delete reply.awaiting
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
// The next model up from an answer's model, for the "Try a stronger model" button. Opus sits above Auto's ceiling.
function nextStronger(chat, reply) {
  if (reply.role !== 'assistant' || reply.modelId === 'auto') return null
  const { question } = questionOf(chat, reply)
  if (!question || question.role !== 'user') return null
  const eff = effective(chat)
  const selectedSkills = skillRunsFor(question, modelInfo(reply.modelId), eff.project)
  const scriptSkill = asksToRunSkillScripts(question) ? selectedSkills.find(skillHasScripts) : null
  const need = A.needsOf(question, MAX_FILE_CHARS, name => !!scriptSkill || skillHasScripts(activeSkills(eff.project).find(x => x.id === name || x.name === name || x.dir === name)))
  const permission = levelOf(eff.permission)
  need.toolOK = m => usesFolder(m, eff)
  if (scriptSkill) { need.tools = true; need.toolOK = m => modelCapabilities(m, { folderAccess: usesFolder(m, eff), permission, skill: scriptSkill, availableRuntimes: installedRuntimes() }).canRunSkillScripts }
  else if (A.pointsAtLocalFiles(question)) need.tools = true
  const cur = modelInfo(reply.modelId)
  const ids = [...new Set([...getSettings().autoLadder, 'claude-sonnet', 'claude-opus'])]
  const list = ids.map(modelInfo).filter(m => A.eligible(m, need) && enforcePrivacyPolicy({ project: eff.project, settings: getSettings(), modelInfo: m }).allowed)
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
  chat.status = 'working'
  reply.auto.picked = target
  saveChat(chat)
  const ac = running.start(chatId)
  send('chat:changed', { chatId })
  void answer(chat, reply, modelInfo(target), ac, { useSession: !prevClaude })
}

// The comparison and check model: any model, run read-only with no chat history.
async function runJudge(chat, slotObj, prompt, signal, budget = null) {
  const eff = effective(chat)
  const info = modelInfo(slotObj.modelId)
  const privacyCheck = enforcePrivacyPolicy({ project: eff.project, settings: getSettings(), modelInfo: info })
  if (!privacyCheck.allowed) throw new Error(privacyCheck.reason)
  const guard = budget || createBudgetGuard(eff.project)
  const inputTokens = estimateTokens(prompt), outputTokens = 768
  const permit = guard.canStart({ modelId: info.id, isCloud: info.kind !== 'ollama', inputTokens, outputTokens })
  if (!permit.allowed) throw new Error(`Budget limit reached before ${info.label}: ${permit.reason}`)
  const onText = t => { slotObj.text = t; send('chat:stream', { chatId: chat.id, msgId: slotObj.id, text: t, activity: [] }) }
  if (info.kind === 'missing') throw new Error(`The comparison model "${info.id}" isn't available. Pick another in Settings > Quorum.`)
  const callStarted = Date.now()
  let r
  if (info.kind === 'claude') r = await B.runClaude({ model: info.model, prompt, cwd: eff.cwd, level: levelOf('safe'), connectors: getSettings().connectors, onText, signal })
  else if (info.kind === 'ollama') r = await B.runOllama({ model: info.model, turns: [{ role: 'user', content: prompt }], ctx: Math.max(info.ctx || 0, 16384), think: info.think, onText, signal })
  else r = await B.runCli({ kind: info.kind, turns: [{ role: 'user', content: prompt }], onText, signal, userData: USER() })
  guard.record({ modelId: info.id, isCloud: info.kind !== 'ollama', inputTokens, outputTokens, usage: r.usage, actualCostUsd: r.cost, elapsedMs: Date.now() - callStarted })
  return r
}
const judgeId = (chat = null, excludeModelId = null) => {
  const eff = chat ? effective(chat) : null
  const id = B.resolveModelId(getSettings().judgeModel)
  const chosen = modelInfo(id)
  if (eff?.privacyPolicy === 'local-only' && chosen.kind !== 'ollama') {
    const local = selectReviewer(modelCache, excludeModelId, { privacy: 'local-only' }) || modelCache.find(m => m.kind === 'ollama' && !m.hidden && !m.embedding)
    if (local) return local.id
  }
  return chosen.kind === 'missing' ? 'claude-sonnet' : id
}

async function compareInto(chat, q, signal, budget = null) {
  const i = chat.messages.indexOf(q)
  const question = chat.messages[i - 1]
  const answers = q.answers.filter(a => !a.failed && a.text).map(a => `### ${modelInfo(a.modelId).label}\n${a.text}`).join('\n\n')
  const prompt = `${getSettings().compareRules}\n\n---\n\nQuestion:\n${userContent(question, { inlineFiles: false })}\n\n---\n\nAnswers:\n\n${answers}`
  q.compare = slot(judgeId(chat), { role: 'compare' })
  saveRun(chat)
  send('chat:changed', { chatId: chat.id })
  const started = Date.now()
  try {
    finishSlot(q.compare, await runJudge(chat, q.compare, prompt, signal, budget), started)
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
  chat.status = 'working'
  running.start(chatId, ac)
  try { await compareInto(chat, q, ac.signal) } finally { running.delete(chatId); chat.status = completedChatStatus(chat); saveRun(chat); send('chat:changed', { chatId }); notifyCompleted() }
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
  const check = slot(judgeId(chat, ans.modelId), { role: 'check', checks: ans.id })
  chat.messages.splice(index + 1, 0, check)
  chat.status = 'working'
  saveChat(chat)
  const ac = new AbortController()
  running.start(chatId, ac)
  send('chat:changed', { chatId })
  const started = Date.now()
  try {
    finishSlot(check, await runJudge(chat, check, prompt, ac.signal), started)
  } catch (e) { failSlot(check, e) } finally {
    check.pending = false
    check.seconds = Math.round((Date.now() - started) / 1000)
    running.delete(chatId)
    chat.status = completedChatStatus(chat)
    saveRun(chat)
    send('chat:changed', { chatId })
    notifyCompleted()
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

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus() } })
app.whenReady().then(() => {
  recoverInterruptedChats()
  const handle = (ch, fn) => ipcMain.handle(ch, (event, arg) => {
    if (event.sender !== win?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Unauthorized IPC sender')
    return fn(arg)
  })
  const existing = p => typeof p === 'string' && path.isAbsolute(p) && fs.existsSync(p)
  const missions = new MissionEngine(USER(), async (step, prompt, context = {}) => {
    await models()
    const project = getProject(context.projectId)
    const overrides = agentsStore().readOverrides()
    const agent = getAgent(step.agent, { overrides, project })
    const catalog = activeSkills(project)
    const skillRefs = [...new Set([...(step.skills || []), ...agent.skills])]
    const selected = skillRefs.map(ref => catalog.find(s => s.id === ref || s.name === ref || s.dir === ref)).filter(Boolean)
    for (const match of suggestSkills(catalog, prompt, 3)) if (!selected.some(s => s.id === match.skill.id)) selected.push(match.skill)
    const selectedSkills = selected.slice(0, 3)
    const requestsScript = asksToRunSkillScripts({ text: step.instruction })
    const scriptSkill = requestsScript ? selectedSkills.find(skillHasScripts) : null
    const permission = levelOf(step.permission || project?.permission || getSettings().permission)
    const s = getSettings()
    const effectiveProject = context.privacyLock === 'local-only'
      ? { ...(project || {}), name: project?.name || 'Local-only mission', privacyPolicy: 'local-only' }
      : project
    const privacy = effectivePrivacyPolicy(effectiveProject, s)
    const asked = B.resolveModelId(step.modelId)
    const requestedAuto = asked === 'auto' || !asked
    const candidates = requestedAuto ? s.autoLadder.map(id => modelInfo(B.resolveModelId(id))) : [modelInfo(asked)]
    const cloudAllowedForMission = privacy !== 'local-only' && (step.allowCloud === true || step.escalateToCloud === true || privacy === 'allow-cloud') && agent.escalationPolicy?.allowCloud !== false
    let suitable = candidates.filter(candidate => {
      if (!candidate || candidate.kind === 'missing' || candidate.kind === 'auto') return false
      if (!enforcePrivacyPolicy({ project: effectiveProject, settings: s, modelInfo: candidate }).allowed) return false
      if (!cloudAllowedForMission && candidate.kind !== 'ollama') return false
      if (scriptSkill) return modelCapabilities(candidate, { folderAccess: candidate.kind === 'ollama' ? !!s.fileAccess.local : !!s.fileAccess.cloud, permission, skill: scriptSkill, availableRuntimes: installedRuntimes() }).canRunSkillScripts
      return true
    })
    // Single-step cloud escalation: if explicitly requested for this step (and permitted by privacy),
    // pick the first eligible cloud model for THIS step only; subsequent steps automatically de-escalate to local.
    if (step.escalateToCloud && cloudAllowedForMission) {
      const cloudOnly = suitable.filter(c => c.kind !== 'ollama')
      if (cloudOnly.length) suitable = cloudOnly
    }
    const info = suitable[0]
    if (!info) throw new Error(requestedAuto
      ? `No available model meets the mission step's privacy (${privacy}) and tool requirements for ${agent.name}. Allow cloud use explicitly or add a capable local model/permission.`
      : `Mission model "${step.modelId}" is unavailable or blocked by privacy (${privacy}) / tool requirements.`)
    const budget = createBudgetGuard(project, mergeBudgets(agent.defaultBudget, step.resourceBudget))
    const inputTokens = estimateTokens(prompt), outputTokens = 1024
    const permit = budget.canStart({ modelId: info.id, isCloud: info.kind !== 'ollama', inputTokens, outputTokens })
    if (!permit.allowed) throw new Error(`Mission step blocked by budget: ${permit.reason}`)
    const usedCloud = info.kind !== 'ollama'
    const modelReason = step.escalateToCloud && usedCloud
      ? `Single-step escalation to ${info.label}; next step returns to local-first automatically.`
      : requestedAuto
        ? (!usedCloud ? `Selected the lowest-cost capable local model (${info.label}); mission inputs stay on this computer.${context.prevWasCloud ? ' Automatically de-escalated back to local.' : ''}` : `Selected ${info.label}; mission policy permits cloud use.`)
        : `Explicit mission model selection: ${info.label}.`
    const missionDir = (project?.cwd && fs.existsSync(project.cwd)) ? project.cwd : path.join(USER(), 'mission-workdir', context.runId)
    fs.mkdirSync(missionDir, { recursive: true })
    const stages = selectedSkills.map(skill => stageSkillWorkspace(skill))
    const stageDirs = stages.map(stage => stage.dir)
    const skillContexts = selectedSkills.map(skill => ({ skill, context: B.skillContext(skill.id, { userDataDir: USER(), request: prompt, maxChars: Math.floor(9000 / Math.max(1, selectedSkills.length)), maxResources: 2 }) }))
    const resources = skillContexts.flatMap(x => x.context.resources.map(r => ({ skill: x.skill.name, ...r })))
    const skillMeta = skillContexts.map(x => ({ id: x.skill.id, name: x.skill.name, version: x.skill.version || null, source: x.skill.source, agentId: agentForSkill(x.skill, { overrides, project }).id, resources: x.context.resources }))
    const system = [buildAgentSystemPrompt(agent), project?.instructions ? `Project "${project.name}":\n${project.instructions}` : '', ...skillContexts.map(x => `Skill: ${x.skill.name}\n${x.context.text}`),
      stageDirs.length ? `Temporary skill copies are at ${selectedSkills.map((skill, i) => `${skill.name}: ${stageDirs[i]}`).join('; ')}. Use scripts only if needed and permitted. Installed sources are unchanged.` : '']
      .filter(Boolean).join('\n\n')
    const toolLog = [], artifactPaths = []
    const onText = text => send('mission:stream', { runId: context.runId, text })
    const onActivity = detail => toolLog.push(String(detail))
    const onFile = file => { if (!artifactPaths.includes(file)) artifactPaths.push(file) }
    const readers = selectedSkills.map(skill => ({ id: skill.id, name: skill.name, read: rel => B.readSkillResource(skill.id, rel, { userDataDir: USER() }) }))
    try {
      const callStarted = Date.now()
      let result
      if (info.kind === 'ollama') {
        const canRunScience = permission.full || (permission.commands || []).some(c => ['python', 'python3', 'rscript'].includes(c.toLowerCase()))
        const runScience = canRunScience ? args => runScientificScript({ ...args, workspaceRoot: missionDir, projectVenv: project?.pythonVenv || null, python: getSettings().pythonPath || 'python', signal: context.signal, onActivity }) : null
        const tools = info.tools ? T.makeTools({ root: missionDir, extraRoots: stageDirs, level: permission, readDoc: extractText, writeDoc: createWord, editWord: editDocx, editWordStructure: editDocxStructure, runScience, templateLibrary: templatesStore(), allowedTemplateIds: project?.templates || null, localLibrary: libraryStore(), skillReaders: readers, onFile, onActivity, signal: context.signal, web: false }) : null
        result = await B.runOllama({ model: info.model, turns: [{ role: 'user', content: prompt }], system, ctx: info.ctx, think: info.think, tools, onText, onActivity, signal: context.signal })
      } else if (info.kind === 'claude') {
        result = await B.runClaude({ model: info.model, prompt, cwd: missionDir, extraDirs: stageDirs, system, level: permission, connectors: [], onText, onActivity, onFile, signal: context.signal })
      } else if (['gemini', 'codex'].includes(info.kind)) {
        result = await B.runCli({ kind: info.kind, turns: [{ role: 'user', content: prompt }], system, folder: missionDir, extraDirs: stageDirs, level: permission, onText, signal: context.signal, userData: USER() })
      } else throw new Error(`Mission model type "${info.kind}" isn't supported`)
      budget.record({ modelId: info.id, isCloud: info.kind !== 'ollama', inputTokens, outputTokens, usage: result.usage, actualCostUsd: result.cost, elapsedMs: Date.now() - callStarted })
      const artifacts = artifactPaths.filter(file => { try { return fs.statSync(file).isFile() && fs.statSync(file).size >= 0 } catch { return false } })
      const contractCheck = validateAgentOutput(agent, { text: result.text, artifacts, tools: toolLog })
      return { ...result, modelId: info.id, modelReason, agent: agent.id, skills: skillMeta, resources, usage: result.usage || null, tools: toolLog, artifacts,
        validation: { artifactPathsChecked: artifacts.length, providerReportedUsage: !!result.usage?.providerReported, cloudAllowed: cloudAllowedForMission, usedCloud, privacyPolicy: privacy, contract: contractCheck, budget: budget.snapshot() } }
    } finally { for (const stage of stages) stage.cleanup() }
  })
  // Seed built-in Clinical, Analysis, and Teaching guided workflow kits (never overwrites user edits).
  seedBuiltinWorkflows(missions)
  const missionHooks = () => ({
    onProgress: p => send('mission:progress', p),
    inspectTemplate: tplId => templatesStore().inspect(tplId),
    populateTemplate: ({ templateId, outputName, values, allowPartial, projectId, runId }) => {
      const tpl = templatesStore().get(templateId)
      if (!tpl) throw new Error(`Template not found: ${templateId}`)
      const proj = getProject(projectId)
      const dir = (proj?.cwd && fs.existsSync(proj.cwd)) ? proj.cwd : path.join(USER(), 'mission-workdir', runId)
      fs.mkdirSync(dir, { recursive: true })
      const dest = path.join(dir, `${outputName.replace(/[\\/:*?"<>|]+/g, '_')}${tpl.format}`)
      return templatesStore().populate(templateId, dest, values, { allowPartial })
    },
  })
  handle('missions:list', () => missions.listMissions())
  handle('missions:get', id => missions.getMission(id))
  handle('missions:save', ({ id, definition }) => missions.saveMission(id, definition))
  handle('missions:runs', () => missions.listRuns())
  handle('missions:getRun', id => missions.getRun(id))
  handle('missions:run', ({ id, input, projectId, templateId, fields }) => missions.runMission(id, input, { projectId: projectId || null, templateId: templateId || null, fields: fields || {}, ...missionHooks() }))
  handle('missions:resume', id => missions.resumeMission(id, missionHooks()))
  handle('missions:approve', arg => {
    const runId = typeof arg === 'string' ? arg : arg?.id
    return missions.approveMission(runId, { escalateNextStep: !!arg?.escalateNextStep, ...missionHooks() })
  })
  handle('missions:submitFeedback', ({ id, feedback, fields, escalateNextStep }) => missions.submitFeedback(id, { feedback, fields, escalateNextStep: !!escalateNextStep, ...missionHooks() }))
  handle('missions:cancel', id => missions.cancelMission(id))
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
    const last = c.messages.at(-1)
    const userIdx = c.messages.map(m => m.role).lastIndexOf('user')
    if (userIdx < 0) throw new Error('Nothing to resume in this chat')
    const user = c.messages[userIdx]
    const wasQuorum = last?.role === 'quorum' ? (last.answers || []).map(a => a.modelId) : null
    // Drop the paused/incomplete assistant turn and re-submit the user message cleanly.
    c.messages = c.messages.slice(0, userIdx)
    c.status = 'idle'
    saveChat(c)
    activeChatId = id
    return sendMessage({ chatId: id, text: user.text, files: (user.files || []).map(f => f.path).filter(Boolean), modelId: c.modelId, quorum: wasQuorum, skill: user.skill || null })
  })
  handle('chat:stronger', arg => { void tryStronger(arg).catch(e => send('app:error', e.message)); return true })
  handle('auto:approve', ({ msgId: id, choice }) => { approvals.get(id)?.(choice); return true })
  handle('chat:check', arg => { void checkAnswer(arg).catch(e => send('app:error', e.message)); return true })
  handle('chat:compare', arg => { void compareQuorum(arg).catch(e => send('app:error', e.message)); return true })
  handle('chat:export', arg => exportChat(arg))
  handle('usage:summary', async () => { await models(); return usageSummary() })
  handle('skills:list', () => cachedSkills({ fresh: true }))
  handle('skills:discoverGitHub', ({ owner } = {}) => skillsStore().discoverGitHubSkills({ owner }))
  handle('skills:checkUpdates', () => skillsStore().checkGitHubUpdates())
  handle('skills:importGitHub', ({ repository, ref, skillPath }) => { const r = skillsStore().importGitHub(repository, { ref, skillPath }); invalidateSkillsCache(); return r })
  handle('skills:importLocal', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
    if (r.canceled) return null
    const imported = skillsStore().importDirectory(r.filePaths[0])
    invalidateSkillsCache()
    return imported
  })
  handle('skills:importZip', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Skill archive', extensions: ['zip'] }] })
    if (r.canceled) return null
    const imported = skillsStore().importZip(r.filePaths[0])
    invalidateSkillsCache()
    return imported
  })
  handle('skills:inspect', id => skillsStore().inspect(id))
  handle('skills:preview', ({ id, path: file }) => skillsStore().previewResource(id, file))
  handle('skills:review', ({ id, version, reviewed }) => { const r = skillsStore().setReviewed(id, version, reviewed); invalidateSkillsCache(); return r })
  handle('skills:enable', ({ id, enabled }) => { const r = skillsStore().setEnabled(id, enabled); invalidateSkillsCache(); return r })
  handle('skills:rollback', id => { const r = skillsStore().rollback(id); invalidateSkillsCache(); return r })
  handle('templates:list', () => templatesStore().list())
  handle('templates:inspect', ({ id, version }) => templatesStore().inspect(id, version))
  handle('templates:update', ({ id, patch }) => templatesStore().updateMetadata(id, patch))
  handle('templates:import', async metadata => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Documents and templates', extensions: ['docx', 'xlsx', 'pptx', 'md', 'markdown', 'txt', 'csv', 'json'] }] })
    return r.canceled ? null : templatesStore().importFile(r.filePaths[0], metadata || {})
  })
  handle('templates:restore', ({ id, version }) => templatesStore().restore(id, version))
  handle('templates:populate', async ({ id, version, values, allowPartial, defaultDir }) => {
    const tpl = templatesStore().get(id, version)
    if (!tpl) throw new Error('Template not found')
    const ext = tpl.format.replace(/^\./, '')
    const baseName = `${tpl.name.replace(/[\\/:*?"<>|]+/g, '_')}-${new Date().toISOString().slice(0, 10)}.${ext}`
    const r = TEST ? { canceled: false, filePath: path.join(TEST, baseName) } : await dialog.showSaveDialog(win, {
      defaultPath: path.join(defaultDir || getSettings().defaultCwd, baseName),
      filters: [{ name: `${ext.toUpperCase()} document`, extensions: [ext] }],
    })
    if (r.canceled || !r.filePath) return null
    return templatesStore().populate(id, r.filePath, values || {}, { version, allowPartial: !!allowPartial })
  })
  handle('science:discover', async ({ workspaceRoot, projectVenv } = {}) => {
    return discoverScientificEnvironment({ python: getSettings().pythonPath || 'python', workspaceRoot: workspaceRoot || getSettings().defaultCwd, projectVenv: projectVenv || null })
  })
  handle('science:createVenv', async ({ workspaceRoot, dirName } = {}) => {
    if (!workspaceRoot || !fs.existsSync(workspaceRoot)) throw new Error('Select an existing project folder first')
    return createProjectVenv(workspaceRoot, { basePython: getSettings().pythonPath || 'python', dirName: dirName || '.venv' })
  })
  handle('dialog:pickDocx', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Word documents', extensions: ['docx'] }] })
    return r.canceled ? null : r.filePaths[0]
  })
  const workbenchRuns = new Map()
  const workbenchContext = ({ chatId, projectId, folder } = {}) => {
    const c = chatId ? loadChat(chatId) : null
    const eff = c ? effective(c) : null
    const p = eff?.project || getProject(projectId)
    const chatCwd = eff?.cwd || p?.cwd || getSettings().defaultCwd
    const activeDir = (folder && fs.existsSync(folder)) ? folder : chatCwd
    const attachedFiles = []
    if (c) {
      for (const m of c.messages || []) {
        for (const f of m.files || []) if (f?.path && fs.existsSync(f.path)) attachedFiles.push(f.path)
        for (const f of m.outputs || []) if (typeof f === 'string' && fs.existsSync(f)) attachedFiles.push(f)
        for (const a of m.answers || []) for (const f of a.outputs || []) if (typeof f === 'string' && fs.existsSync(f)) attachedFiles.push(f)
      }
    }
    const roots = [activeDir, chatCwd, ...workbenchExtraRoots, ...attachedFiles]
    return { cwd: activeDir, chatCwd, roots, attachedFiles: [...new Set(attachedFiles)], project: p, pythonVenv: eff?.pythonVenv || p?.pythonVenv || null }
  }
  handle('workbench:list', arg => {
    const { cwd, chatCwd, attachedFiles } = workbenchContext(arg)
    const attached = attachedFiles.map(file => {
      try {
        const st = fs.statSync(file)
        return { path: file, rel: path.basename(file), name: path.basename(file), ext: path.extname(file).toLowerCase(), kind: Workbench.classifyKind(file), bytes: st.size, mtimeMs: st.mtimeMs, attached: true }
      } catch { return null }
    }).filter(Boolean)
    return { cwd, chatCwd, files: Workbench.listWorkspaceFiles(cwd), attached }
  })
  handle('workbench:pickFolder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
    if (r.canceled || !r.filePaths[0]) return null
    const folder = r.filePaths[0]
    workbenchExtraRoots.add(folder)
    return { folder, files: Workbench.listWorkspaceFiles(folder) }
  })
  handle('workbench:pickFile', async arg => {
    const ctx = workbenchContext(arg)
    const r = await dialog.showOpenDialog(win, {
      defaultPath: fs.existsSync(ctx.cwd) ? ctx.cwd : os.homedir(),
      properties: ['openFile'],
      filters: [
        { name: 'Scripts, Data, Docs, Slides & PDFs', extensions: ['py', 'r', 'R', 'js', 'ts', 'md', 'txt', 'json', 'yaml', 'yml', 'sql', 'csv', 'tsv', 'xlsx', 'docx', 'pptx', 'pdf', 'png', 'jpg', 'jpeg', 'svg', 'webp'] },
        { name: 'All files', extensions: ['*'] },
      ],
    })
    if (r.canceled || !r.filePaths[0]) return null
    const file = r.filePaths[0]
    workbenchExtraRoots.add(file)
    workbenchExtraRoots.add(path.dirname(file))
    return Workbench.readWorkbenchFile([...ctx.roots, file, path.dirname(file)], file)
  })
  handle('workbench:openExternalPath', arg => {
    const file = String(arg?.file || '')
    if (!file || !path.isAbsolute(file) || !fs.existsSync(file)) throw new Error('File not found')
    const st = fs.lstatSync(file)
    if (!st.isFile() || st.isSymbolicLink()) throw new Error('Select a regular file')
    workbenchExtraRoots.add(file)
    workbenchExtraRoots.add(path.dirname(file))
    const ctx = workbenchContext(arg)
    return Workbench.readWorkbenchFile([...ctx.roots, file, path.dirname(file)], file)
  })
  handle('workbench:read', arg => {
    const { roots } = workbenchContext(arg)
    return Workbench.readWorkbenchFile(roots, arg.file)
  })
  handle('workbench:pdfText', async arg => {
    const { roots } = workbenchContext(arg)
    const { abs } = Workbench.resolveWorkspaceFile(roots, arg.file, { mustExist: true })
    return { path: abs, text: await extractText(abs) }
  })
  handle('workbench:save', arg => {
    const { roots } = workbenchContext(arg)
    return Workbench.saveWorkbenchFile(roots, arg.file, arg.content, { expectedSha256: arg.expectedSha256 || null, force: !!arg.force })
  })
  handle('workbench:create', arg => {
    const { cwd } = workbenchContext(arg)
    workbenchExtraRoots.add(cwd)
    return Workbench.createWorkbenchFile(cwd, arg.relPath, arg.initialContent || '')
  })
  handle('workbench:editDocx', arg => {
    const { roots } = workbenchContext(arg)
    const { abs } = Workbench.resolveWorkspaceFile(roots, arg.file, { mustExist: true })
    const results = {}
    if (Array.isArray(arg.replacements) && arg.replacements.length) results.replacements = editDocx(abs, arg.replacements)
    if (Array.isArray(arg.operations) && arg.operations.length) results.structure = editDocxStructure(abs, arg.operations)
    return { ...results, doc: Workbench.readWorkbenchFile(roots, abs) }
  })
  handle('workbench:redlineDocx', arg => {
    const { roots } = workbenchContext(arg)
    const { abs } = Workbench.resolveWorkspaceFile(roots, arg.file, { mustExist: true })
    const res = applyDocxRedlines(abs, arg.edits, { author: arg.author || getSettings().displayName || 'Quorum' })
    return { ...res, doc: Workbench.readWorkbenchFile(roots, abs) }
  })
  handle('workbench:commentDocx', arg => {
    const { roots } = workbenchContext(arg)
    const { abs } = Workbench.resolveWorkspaceFile(roots, arg.file, { mustExist: true })
    const author = arg.author || getSettings().displayName || 'Quorum'
    const res = addDocxComments(abs, arg.comments, { author, initials: author.slice(0, 2).toUpperCase() })
    return { ...res, doc: Workbench.readWorkbenchFile(roots, abs) }
  })
  handle('workbench:diff', arg => {
    const { roots } = workbenchContext(arg)
    return Workbench.getFileDiff(roots, arg.file, arg.backupPath || null)
  })
  handle('workbench:revert', arg => {
    const { roots } = workbenchContext(arg)
    return Workbench.revertFileToBackup(roots, arg.file, arg.backupPath || null)
  })
  handle('workbench:saveXlsx', arg => {
    const { roots } = workbenchContext(arg)
    return Workbench.saveXlsxEdits(roots, arg.file, arg.sheetIndex || 0, arg.cellUpdates || [])
  })
  handle('workbench:tableStats', arg => {
    return Workbench.summarizeTable(arg.headers || [], arg.rows || [])
  })
  handle('workbench:runScript', async arg => {
    const { roots, pythonVenv } = workbenchContext(arg)
    const { abs, root } = Workbench.resolveWorkspaceFile(roots, arg.file, { mustExist: true })
    const key = arg.chatId || 'default'
    if (workbenchRuns.has(key)) throw new Error('A workbench script is already running. Cancel it first.')
    const ac = new AbortController()
    workbenchRuns.set(key, ac)
    try {
      return await runScientificScript({
        scriptPath: abs,
        workspaceRoot: root,
        projectVenv,
        inputs: Array.isArray(arg.inputs) ? arg.inputs : [],
        python: getSettings().pythonPath || 'python',
        signal: ac.signal,
      })
    } finally { workbenchRuns.delete(key) }
  })
  handle('workbench:cancelScript', ({ chatId } = {}) => {
    const ac = workbenchRuns.get(chatId || 'default')
    if (!ac) return false
    ac.abort()
    return true
  })
  handle('rag:list', () => libraryStore().listCollections())
  handle('rag:add', async ({ name, folder } = {}) => {
    let dir = folder
    if (!dir) {
      const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
      if (r.canceled || !r.filePaths[0]) return null
      dir = r.filePaths[0]
    }
    return libraryStore().addCollection({ name, folder: dir })
  })
  handle('rag:remove', id => libraryStore().removeCollection(id))
  handle('rag:index', async ({ id } = {}) => libraryStore().indexCollection(id, {
    extractPdf: file => run(findPdftotext(), ['-layout', file, '-']),
    onProgress: p => send('rag:progress', p),
  }))
  handle('rag:search', async ({ query, collectionIds, topK } = {}) => libraryStore().search(query, { collectionIds, topK }))
  handle('citations:verify', async ({ text, chatId, projectId } = {}) => {
    const c = chatId ? loadChat(chatId) : null
    const eff = c ? effective(c) : null
    const proj = eff?.project || getProject(projectId)
    const privacy = effectivePrivacyPolicy(proj, getSettings())
    return Citations.verifyCitationsInText(text, { privacyPolicy: privacy })
  })
  handle('citations:pubmed', async ({ query, maxResults, chatId, projectId } = {}) => {
    const c = chatId ? loadChat(chatId) : null
    const proj = c ? effective(c).project : getProject(projectId)
    return Citations.searchPubMed(query, { maxResults, privacyPolicy: effectivePrivacyPolicy(proj, getSettings()) })
  })
  handle('citations:trials', async ({ query, maxResults, chatId, projectId } = {}) => {
    const c = chatId ? loadChat(chatId) : null
    const proj = c ? effective(c).project : getProject(projectId)
    return Citations.searchClinicalTrials(query, { maxResults, privacyPolicy: effectivePrivacyPolicy(proj, getSettings()) })
  })
  handle('teaching:scanSyllabus', ({ file }) => Teaching.scanSyllabusDocx(file))
  handle('teaching:applySyllabus', ({ file, replacements, structuralOperations }) => Teaching.applySyllabusRevisions(file, { replacements, structuralOperations }))
  handle('teaching:gradeFolder', async ({ folder, rubricText, assignmentName, modelId, canvasCsvFile = null }) => {
    await models()
    const chosenId = modelId || autoRouterId()
    const info = modelInfo(chosenId)
    Teaching.assertLocalGradingModel(info)
    const rubric = Teaching.parseRubric(rubricText)
    let submissions = Teaching.discoverSubmissions(folder)
    if (!submissions.length) throw new Error('No supported student submission files (.txt, .md, .docx, .pdf) were found in that folder')
    let canvasGradebook = null
    if (canvasCsvFile && fs.existsSync(canvasCsvFile)) {
      canvasGradebook = Teaching.parseCanvasGradebook(fs.readFileSync(canvasCsvFile, 'utf8'))
      submissions = Teaching.matchSubmissionsToCanvas(canvasGradebook, submissions)
    }
    const results = []
    for (let idx = 0; idx < submissions.length; idx++) {
      const sub = submissions[idx]
      send('teaching:progress', { current: idx + 1, total: submissions.length, studentId: sub.canvasStudent?.student || sub.studentId })
      const text = await extractText(sub.path)
      const prompt = Teaching.buildGradingPrompt({ assignmentName, rubric, submissionText: text, studentId: sub.studentId })
      const r = await B.runOllama({ model: info.model, turns: [{ role: 'user', content: prompt }], ctx: Math.max(info.ctx || 0, 16384), think: false, format: Teaching.GRADING_SCHEMA, onText: () => {} })
      let parsed = {}
      try { parsed = JSON.parse(String(r.text || '').trim().replace(/^```(?:json)?|```$/g, '')) } catch {}
      const rec = Teaching.validateGradingRecord(rubric, parsed, sub)
      results.push({ ...rec, filePath: sub.path, canvasStudent: sub.canvasStudent || null, matchedCanvas: !!sub.matched })
    }
    const packet = Teaching.exportGradingPacket(folder, { assignmentName, modelId: info.id, rubric, results })
    return { ...packet, results, rubric, canvasMatchedCount: results.filter(r => r.matchedCanvas).length }
  })
  handle('teaching:pickCanvasCsv', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Canvas Gradebook CSV', extensions: ['csv'] }] })
    if (r.canceled || !r.filePaths[0]) return null
    const file = r.filePaths[0]
    const parsed = Teaching.parseCanvasGradebook(fs.readFileSync(file, 'utf8'))
    return { file, headers: parsed.headers, assignmentColumns: parsed.assignmentColumns, studentCount: parsed.students.length }
  })
  handle('teaching:exportCanvasCsv', ({ canvasCsvFile, outputDir, assignmentColumn, approvedScores }) => {
    const gb = Teaching.parseCanvasGradebook(fs.readFileSync(canvasCsvFile, 'utf8'))
    return Teaching.exportCanvasGradebookCsv(outputDir || path.dirname(canvasCsvFile), { gradebook: gb, assignmentColumn, approvedScores })
  })
  handle('teaching:annotateDocx', ({ file, record }) => Teaching.annotateStudentDocxFeedback(file, record, { author: getSettings().displayName || 'Instructor' }))
  handle('teaching:generateExam', async ({ title, topic, objectives, mcqCount = 6, shortCount = 2, vignetteCount = 2, collectionIds = null, outputDir, modelId }) => {
    await models()
    const chosenId = modelId || autoRouterId()
    const info = modelInfo(chosenId)
    if (!info || info.kind !== 'ollama') throw new Error('Select a local Ollama model for exam generation')
    let sourceExcerpts = ''
    if (topic) {
      const searchRes = await libraryStore().search(`${title || ''} ${topic} ${objectives || ''}`, { collectionIds, topK: 6 })
      if (searchRes.results?.length) sourceExcerpts = searchRes.results.map(r => `[${r.fileName} (${r.locator})]\n${r.text}`).join('\n\n')
    }
    const prompt = Teaching.buildExamPrompt({ title, topic, objectives, mcqCount, shortCount, vignetteCount, sourceExcerpts })
    const r = await B.runOllama({ model: info.model, turns: [{ role: 'user', content: prompt }], ctx: Math.max(info.ctx || 0, 16384), think: false, format: Teaching.EXAM_SCHEMA, onText: () => {} })
    let parsed = {}
    try { parsed = JSON.parse(String(r.text || '').trim().replace(/^```(?:json)?|```$/g, '')) } catch {}
    const bank = Teaching.validateQuestionBank(parsed, title || topic)
    if (!bank.questions.length) throw new Error('Model returned no valid exam questions; try refining the topic or objectives.')
    const dir = outputDir || getSettings().defaultCwd
    const qtiPath = path.join(dir, `${String(bank.title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'exam'}-canvas-qti-${Date.now()}.zip`)
    const qti = Teaching.exportQtiZip(qtiPath, bank)
    const docx = await Teaching.exportExamDocxPair(dir, bank)
    return { bank, qti, docx, groundedChunks: sourceExcerpts ? 6 : 0 }
  })
  handle('teaching:pickSlides', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Lecture Slides (PPTX or PDF)', extensions: ['pptx', 'pdf'] }] })
    return r.canceled ? null : r.filePaths[0]
  })
  handle('teaching:studyGuide', async ({ file, objectives = '', outputDir, modelId }) => {
    await models()
    const chosenId = modelId || autoRouterId()
    const info = modelInfo(chosenId)
    if (!info || info.kind !== 'ollama') throw new Error('Select a local Ollama model for study guide generation')
    const mat = await Teaching.extractSlideMaterial(file, { extractPdf: f => run(findPdftotext(), ['-layout', f, '-']) })
    const prompt = Teaching.buildStudyGuidePrompt({ title: mat.title, slideText: mat.text, objectives })
    const r = await B.runOllama({ model: info.model, turns: [{ role: 'user', content: prompt }], ctx: Math.max(info.ctx || 0, 16384), think: false, onText: () => {} })
    const exported = await Teaching.exportStudyGuideDocx(outputDir || path.dirname(file), { title: mat.title, markdown: r.text })
    return { ...exported, slideCount: mat.slideCount, title: mat.title, markdown: r.text }
  })
  handle('notes:detectWhisper', ({ projectId } = {}) => {
    const p = getProject(projectId)
    return Notes.detectLocalWhisper({ python: getSettings().pythonPath || 'python', projectVenv: p?.pythonVenv || null, workspaceRoot: p?.cwd || getSettings().defaultCwd })
  })
  handle('notes:transcribeAudio', async ({ base64, mimeType, title, model = 'base', projectId } = {}) => {
    const p = getProject(projectId)
    const saved = Notes.saveRecordedAudio(path.join(USER(), 'recordings'), { base64, mimeType, title })
    const result = await Notes.transcribeAudioLocal(saved.path, { python: getSettings().pythonPath || 'python', projectVenv: p?.pythonVenv || null, workspaceRoot: p?.cwd || getSettings().defaultCwd, model })
    return { ...result, audioPath: saved.path }
  })
  handle('notes:summarizeAndSave', async ({ title, transcript, mode = 'meeting', tags = [], links = [], project = '', saveToObsidian = true, subfolder = null, modelId = null } = {}) => {
    await models()
    const chosenId = modelId || autoRouterId()
    const info = modelInfo(chosenId)
    let summary = String(transcript || '').trim()
    if (info && info.kind === 'ollama' && summary) {
      const prompt = Notes.buildNoteSummaryPrompt({ title, transcript: summary, mode })
      const r = await B.runOllama({ model: info.model, turns: [{ role: 'user', content: prompt }], ctx: Math.max(info.ctx || 0, 16384), think: false, onText: () => {} })
      if (r.text?.trim()) summary = `${r.text.trim()}\n\n<details><summary>Raw Transcript</summary>\n\n${String(transcript || '').trim()}\n\n</details>`
    }
    let obsidian = null
    if (saveToObsidian) {
      const s = getSettings()
      const vault = s.obsidianVault || Notes.detectDefaultObsidianVault()
      obsidian = Notes.saveObsidianNote(vault, {
        subfolder: subfolder || s.obsidianSubfolder || 'Quorum Notes',
        title: title || 'Recorded Note',
        body: summary,
        tags: ['voice-note', mode, ...(tags || [])],
        project,
        source: 'quorum-recorder',
        links,
      })
    }
    return { summary, obsidian }
  })
  handle('obsidian:saveNote', ({ title, body, tags = [], links = [], project = '', source = 'quorum', subfolder = null } = {}) => {
    const s = getSettings()
    const vault = s.obsidianVault || Notes.detectDefaultObsidianVault()
    return Notes.saveObsidianNote(vault, { subfolder: subfolder || s.obsidianSubfolder || 'Quorum Notes', title, body, tags, project, source, links })
  })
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
      course: path.join(os.homedir(), 'Box', 'Teaching', 'Biol 2420 - Human Phys', 'Book Slides and Resources'),
    }
    const folder = folders[kind]
    if (!folder) return []
    const r = await dialog.showOpenDialog(win, { defaultPath: fs.existsSync(folder) ? folder : os.homedir(), properties: ['openFile', 'multiSelections'], filters: [{ name: 'PDF textbooks and resources', extensions: ['pdf'] }] })
    return r.canceled ? [] : r.filePaths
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
