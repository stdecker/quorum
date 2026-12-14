// Provider capabilities are described independently of agent and skill definitions.
const path = require('node:path')
const fs = require('node:fs')

const EXT_RUNTIME = Object.freeze({
  '.py': 'python', '.r': 'Rscript', '.R': 'Rscript', '.js': 'node', '.mjs': 'node', '.cjs': 'node',
  '.sh': 'bash', '.ps1': 'pwsh', '.bat': 'cmd', '.cmd': 'cmd',
})

function scriptRuntimes(skill) {
  return [...new Set((skill?.files || []).filter(f => /^scripts?\//i.test(f)).map(f => EXT_RUNTIME[path.extname(f)]).filter(Boolean))]
}

function installedRuntimes(env = process.env) {
  const pathEntries = String(env.PATH || '').split(path.delimiter).filter(Boolean)
  const extensions = process.platform === 'win32' ? String(env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';') : ['']
  return [...new Set(Object.values(EXT_RUNTIME))].filter(runtime => pathEntries.some(dir => extensions.some(ext => {
    const candidate = path.join(dir, process.platform === 'win32' && !path.extname(runtime) ? `${runtime}${ext.toLowerCase()}` : runtime)
    try { return fs.statSync(candidate).isFile() } catch { return false }
  })))
}

function canRunRuntime(runtime, model, permission = {}) {
  if (model?.kind === 'ollama') return !!model.tools && (!!permission.full || (permission.commands || []).some(c => c.toLowerCase() === runtime.toLowerCase()))
  if (model?.kind === 'claude') return !!permission.full || (permission.commands || []).some(c => c.toLowerCase() === runtime.toLowerCase())
  if (model?.kind === 'gemini') return !!permission.full // Gemini CLI's non-full mode does not have a reliable per-program allowlist.
  if (model?.kind === 'codex') return !!permission.full || !!permission.commands?.length // Codex's workspace-write sandbox cannot restrict executable names.
  return false
}

function modelCapabilities(model, { folderAccess = false, permission = {}, skill = null, availableRuntimes: available = null } = {}) {
  const provider = model?.kind || 'unknown'
  const runtimes = scriptRuntimes(skill)
  const canUseWorkspace = provider === 'claude' || (!!folderAccess && ['ollama', 'gemini', 'codex'].includes(provider))
  const canReadSkillResources = !!skill && (provider === 'ollama' ? !!model.tools : canUseWorkspace)
  const canWriteWorkspace = canUseWorkspace && (provider === 'claude' || provider === 'ollama' || provider === 'gemini' || (provider === 'codex' && (!!permission.full || permission.commands?.length > 0)))
  const availableSet = available == null ? null : new Set(available.map(x => x.toLowerCase()))
  const runnable = runtimes.filter(runtime => canRunRuntime(runtime, model, permission) && (!availableSet || availableSet.has(runtime.toLowerCase())))
  return {
    provider, modelId: model?.id || null,
    skillInstructions: true, skillResources: canReadSkillResources,
    workspaceRead: canUseWorkspace, workspaceWrite: canWriteWorkspace,
    requiredRuntimes: runtimes, runnableRuntimes: runnable,
    canRunSkillScripts: runtimes.length > 0 && runnable.length === runtimes.length,
    limitations: provider === 'codex' && runnable.length ? ['workspace-write permits commands beyond the named runtime allowlist'] : [],
  }
}

function rankModels(models, requirements = {}) {
  return (models || []).map(model => {
    const capabilities = modelCapabilities(model, requirements)
    let score = model.kind === 'ollama' ? 0 : model.kind === 'gemini' ? 1 : model.kind === 'codex' ? 2 : model.kind === 'claude' ? 3 : 10
    if (requirements.skill && !capabilities.skillResources) score += 100
    if (requirements.scripts && !capabilities.canRunSkillScripts) score += 100
    if (requirements.workspaceRead && !capabilities.workspaceRead) score += 100
    if (requirements.workspaceWrite && !capabilities.workspaceWrite) score += 100
    if (requirements.privacy === 'local-only' && model.kind !== 'ollama') score += 1000
    return { model, capabilities, score }
  }).filter(x => x.score < 100).sort((a, b) => a.score - b.score)
}

module.exports = { scriptRuntimes, installedRuntimes, canRunRuntime, modelCapabilities, rankModels }
