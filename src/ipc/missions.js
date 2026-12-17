// Guided tasks: runs each step with a suitable model, and the window's requests about tasks.
const { dialog } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const B = require('../backends')
const { createWord } = require('../word')
const { editDocx, editDocxStructure } = require('../docx_edit')
const { suggestSkills, stageSkillWorkspace } = require('../skills')
const { modelCapabilities, installedRuntimes } = require('../capabilities')
const { agentForSkill, getAgent, buildAgentSystemPrompt, validateAgentOutput } = require('../agents')
const { effectivePrivacyPolicy, estimateTokens, mergeBudgets, selectMissionModel } = require('../orchestration')
const { runScientificScript } = require('../scientific')
const { MISSION_GUIDE, seedBuiltinWorkflows } = require('../workflows')
const Citations = require('../citations')
const MissionEngine = require('../../missions/mission_engine')
const T = require('../localtools')

module.exports = (handle, host) => {
  const { USER, models, getProject, agentsStore, activeSkills, asksToRunSkillScripts, skillHasScripts, levelOf, getSettings, modelInfo,
    createBudgetGuard, send, extractText, templatesStore, libraryStore, MATERIAL_CHARS } = host

  const missions = new MissionEngine(USER(), async (step, prompt, context = {}) => {
    await models()
    const project = getProject(context.projectId)
    const overrides = agentsStore().readOverrides()
    const agent = getAgent(step.agent, { overrides, project })
    const catalog = activeSkills(project)
    // A text-only step just writes from what it is given: no tools and no skills for a small model to get lost in.
    const skillRefs = [...new Set([...(step.skills || []), ...(step.textOnly ? [] : agent.skills)])]
    const explicitSkills = skillRefs.map(ref => catalog.find(s => s.id === ref || s.name === ref || s.dir === ref)).filter(Boolean)
    const selected = [...explicitSkills]
    // Match optional suggested skills only against the step's own prompt template (never substituted corpora/abstracts).
    const stepTemplateText = String(step.prompt || '').slice(0, 1200)
    if (!step.textOnly && step.autoSuggestSkills !== false && !explicitSkills.length && stepTemplateText) {
      for (const match of suggestSkills(catalog, stepTemplateText, 3)) if (!selected.some(s => s.id === match.skill.id)) selected.push(match.skill)
    }
    const selectedSkills = selected.slice(0, 3)
    const requestsScript = step.requireScriptExecution === true || (agent.permissions?.requiresCommandExecution === true && asksToRunSkillScripts({ text: stepTemplateText }))
    const scriptSkill = requestsScript ? explicitSkills.find(skillHasScripts) : null
    const permission = levelOf(step.permission || project?.permission || getSettings().permission)
    const s = getSettings()
    const effectiveProject = context.privacyLock === 'local-only'
      ? { ...(project || {}), name: project?.name || 'Local-only mission', privacyPolicy: 'local-only' }
      : project
    const asked = B.resolveModelId(step.modelId)
    const requestedAuto = asked === 'auto' || !asked
    const candidates = requestedAuto ? s.autoLadder.map(id => modelInfo(B.resolveModelId(id))) : [modelInfo(asked)]
    const selection = selectMissionModel({
      candidates,
      fallbackModels: host.modelCache,
      requestedAuto,
      effectiveProject,
      settings: s,
      agent,
      step,
      scriptSkill,
      permission,
      availableRuntimes: installedRuntimes(),
      capabilitiesFn: modelCapabilities,
    })
    const { info, privacy, cloudAllowed: cloudAllowedForMission } = selection
    if (!info) throw new Error(selection.error)
    const budget = createBudgetGuard(project, mergeBudgets(agent.defaultBudget, step.resourceBudget))
    const inputTokens = estimateTokens(prompt), outputTokens = 1024
    const permit = budget.canStart({ modelId: info.id, isCloud: info.kind !== 'ollama', inputTokens, outputTokens })
    if (!permit.allowed) throw new Error(`Mission step blocked by budget: ${permit.reason}`)
    const usedCloud = info.kind !== 'ollama'
    const modelReason = step.escalateToCloud && usedCloud
      ? `Single-step escalation to ${info.label}; next step returns to local-first automatically.`
      : requestedAuto
        ? (!usedCloud ? `Selected ${step.tier === 'strong' ? 'the strongest' : 'the lowest-cost capable'} local model (${info.label}); mission inputs stay on this computer.${context.prevWasCloud ? ' Automatically de-escalated back to local.' : ''}` : `Selected ${info.label}; mission policy permits cloud use.`)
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
        const allowMissionWeb = privacy !== 'local-only' && step.allowWeb !== false && (step.allowWeb === true || agent.id === 'research-horizon' || agent.id === 'literature-researcher')
        const tools = info.tools && !step.textOnly ? T.makeTools({ root: missionDir, extraRoots: stageDirs, level: permission, readDoc: extractText, writeDoc: createWord, editWord: editDocx, editWordStructure: editDocxStructure, runScience, templateLibrary: templatesStore(), allowedTemplateIds: project?.templates || null, localLibrary: libraryStore(), skillReaders: readers, onFile, onActivity, signal: context.signal, web: allowMissionWeb, privacyPolicy: privacy }) : null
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
  seedBuiltinWorkflows(missions, path.join(USER(), 'builtin-missions.json'))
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
    fetchHorizon: async ({ topic, queries, sort, timeframe, fromDate, toDate, sources, maxPerSource, projectId, runId, signal }) => {
      const proj = getProject(projectId)
      const privacy = effectivePrivacyPolicy(proj, getSettings())
      const horizon = await Citations.searchResearchHorizon({ topic, queries, sort, timeframe, fromDate, toDate, sources, maxPerSource, privacyPolicy: privacy, signal })
      const dir = (proj?.cwd && fs.existsSync(proj.cwd)) ? proj.cwd : path.join(USER(), 'mission-workdir', runId)
      fs.mkdirSync(dir, { recursive: true })
      const stamp = String(runId || Date.now()).slice(0, 8)
      const artifacts = []
      const jsonPath = path.join(dir, `horizon-corpus-${stamp}.json`)
      fs.writeFileSync(jsonPath, JSON.stringify(horizon, null, 2), 'utf8')
      artifacts.push(jsonPath)
      if (horizon.bibtex && horizon.bibtex.trim()) {
        const bibPath = path.join(dir, `horizon-corpus-${stamp}.bib`)
        fs.writeFileSync(bibPath, horizon.bibtex + '\n', 'utf8')
        artifacts.push(bibPath)
      }
      return { ...horizon, formatted: Citations.formatHorizonCorpusForPrompt(horizon, sort === 'relevance' ? { maxChars: 56_000, abstractChars: 2200, maxArticles: 22, maxTrials: 5 } : {}), artifacts }
    },
    verifyCitations: async ({ text, projectId, runId }) => {
      const proj = getProject(projectId)
      const privacy = effectivePrivacyPolicy(proj, getSettings())
      const audit = await Citations.verifyCitationsInText(text, { privacyPolicy: privacy })
      const dir = (proj?.cwd && fs.existsSync(proj.cwd)) ? proj.cwd : path.join(USER(), 'mission-workdir', runId)
      fs.mkdirSync(dir, { recursive: true })
      const stamp = String(runId || Date.now()).slice(0, 8)
      const artifacts = []
      if (audit.bibtex && audit.bibtex.trim()) {
        const bibPath = path.join(dir, `verified-citations-${stamp}.bib`)
        fs.writeFileSync(bibPath, audit.bibtex + '\n', 'utf8')
        artifacts.push(bibPath)
      }
      if (audit.ris && audit.ris.trim()) {
        const risPath = path.join(dir, `verified-citations-${stamp}.ris`)
        fs.writeFileSync(risPath, audit.ris + '\n', 'utf8')
        artifacts.push(risPath)
      }
      return { ...audit, artifacts }
    },
  })
  handle('missions:list', () => missions.listMissions().map(m => ({ ...m, guide: MISSION_GUIDE[m.id] || null })))
  // Read files the user picks as material for a guided task. Long files are cut so they fit a local model.
  handle('missions:pickMaterial', async () => {
    const r = await dialog.showOpenDialog(host.win, { properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Documents and text', extensions: ['docx', 'pdf', 'md', 'txt', 'csv', 'tsv', 'json', 'tex', 'html', 'bib', 'ris'] }, { name: 'All files', extensions: ['*'] }] })
    if (r.canceled) return []
    const out = []
    for (const file of r.filePaths) {
      const text = String(await extractText(file) || '').trim()
      if (!text) throw new Error(`No readable text in ${path.basename(file)}`)
      out.push({ name: path.basename(file), text: text.slice(0, MATERIAL_CHARS), cut: text.length > MATERIAL_CHARS })
    }
    return out
  })
  handle('missions:saveWord', async ({ runId, key }) => {
    const run = missions.getRun(runId)
    const text = run?.outputs?.[key]
    if (!text) throw new Error('This task has no finished text to save')
    const proj = getProject(run.projectId)
    const dir = (proj?.cwd && fs.existsSync(proj.cwd)) ? proj.cwd : path.join(USER(), 'mission-workdir', run.id)
    fs.mkdirSync(dir, { recursive: true })
    const base = `${run.missionName || run.missionId} ${run.id.slice(0, 6)}`.replace(/[\\/:*?"<>|]+/g, '_')
    let file = path.join(dir, `${base}.docx`)
    for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `${base} (${n}).docx`)
    await createWord(file, text)
    return { path: file }
  })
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
}
