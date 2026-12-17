// Auto: picks a model for each question, checks the answer, and moves up when needed. Also second opinions and chat titles.
const B = require('./backends')
const { cooldown, classifyBackendError, fallbackTitle } = require('./runtime')
const { modelCapabilities, scriptRuntimes, installedRuntimes } = require('./capabilities')
const { enforcePrivacyPolicy, cloudDecision, estimateTokens, selectReviewer, shouldIndependentlyReview } = require('./orchestration')
const A = require('./auto')

module.exports = (host) => {
  const { getSettings, modelInfo, effective, skillRunsFor, asksToRunSkillScripts, skillHasScripts, MAX_FILE_CHARS, activeSkills, levelOf, usesFolder,
    workedWithFiles, typedDirsFor, recentContext, webOK, saveRun, send, notifyInputNeeded, getProjects, saveProjects, setSettings, USER, userContent,
    loadChat, models, createBudgetGuard, getProject, saveChat, hydrateBackendCooldowns, failSlot, backendCooldowns, runSlot, saveBackendCooldowns,
    finishSlot, running, completedChatStatus, notifyCompleted, answer, slot } = host

  // ---------- auto mode ----------
  const approvals = new Map() // answer id -> resolve(choice)
  function autoRouterId() {
    const want = B.resolveModelId(getSettings().autoRouter || '')
    const ok = m => m && m.kind === 'ollama' && !m.embedding
    if (ok(modelInfo(want))) return want
    const locals = host.modelCache.filter(m => ok(m) && !m.hidden)
    return (locals.find(m => A.strength(m) >= 2) || locals[0])?.id || null
  }
  // Prefer the smallest available local model for tiny helper tasks (like chat titles) to avoid VRAM swaps.
  function fastLocalModelId() {
    const locals = host.modelCache.filter(m => m && m.kind === 'ollama' && !m.embedding && !m.hidden)
    if (!locals.length) return autoRouterId()
    locals.sort((a, b) => (Number(a.size) || Number.MAX_SAFE_INTEGER) - (Number(b.size) || Number.MAX_SAFE_INTEGER))
    return locals[0].id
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
    const decision = cloudDecision({ project: eff.project, settings: getSettings(), chatOK: chat.cloudOK })
    if (decision !== 'ask') return decision === 'allow'
    reply.awaiting = { modelId: info.id, reason, perChat: getSettings().autoCloud !== 'ask', project: eff.project?.name || null, files: (chat.messages[chat.messages.indexOf(reply) - 1]?.files || []).length }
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
    if (choice === 'always') {
      // In a project, "always" means this project; the global setting stays as it is.
      const list = getProjects(), p = eff.project && list.find(x => x.id === eff.project.id)
      if (p) { p.privacyPolicy = 'allow-cloud'; saveProjects(list) } else setSettings({ autoCloud: 'always' })
    }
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
    const reviewer = selectReviewer(host.modelCache, answeredBy.id, { privacy: 'local-only' })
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
        // Each model but the last gets a stall watchdog (60s without any sign of life, 120s for the command-line services, which can work silently) + total duration cap.
        const mins = +getSettings().autoMinutes || 0, lastLevel = i === route.list.length - 1
        const attempt = new AbortController(), onStop = () => attempt.abort()
        signal.addEventListener('abort', onStop, { once: true })
        let timedOut = false, stalled = false, hadProgress = false
        const timer = mins > 0 && !lastLevel ? setTimeout(() => {
          // Once it has written files no other model can take over, so it gets to finish (the stall watchdog still runs).
          if (reply.outputs.length) return
          timedOut = true; attempt.abort()
        }, mins * 60_000) : null
        let stallTimer = null
        const armStall = ms => {
          clearTimeout(stallTimer)
          if (!lastLevel) stallTimer = setTimeout(() => { stalled = true; attempt.abort() }, ms)
        }
        const quietMs = info.kind === 'ollama' ? 60_000 : 120_000
        armStall(quietMs)
        const onProgress = () => { hadProgress = true; armStall(quietMs) }
        let r, err
        const feedback = retryWith?.modelId === info.id ? retryWith : null
        const callStarted = Date.now()
        try { r = await runSlot(chat, reply, info, upto, attempt.signal, { useSession: !claudeTried, feedback, onProgress }) } catch (e) { err = e } finally { clearTimeout(timer); clearTimeout(stallTimer); signal.removeEventListener('abort', onStop) }
        if (r) budget.record({ modelId: info.id, isCloud: info.kind !== 'ollama', inputTokens, outputTokens, usage: r.usage, actualCostUsd: r.cost, elapsedMs: Date.now() - callStarted })
        if (signal.aborted) { reply.stopped = true; if (ac.pauseRequested) reply.paused = true; break }
        if (stalled) err = new Error(hadProgress ? `Stalled with no new output for ${quietMs / 1000} seconds` : `No response started within ${quietMs / 1000} seconds`)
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
    Object.assign(reply, { modelId: target, text: '', failed: false, error: undefined, activity: [], outputs: [], cost: undefined, stopped: false, paused: false, pending: true, stronger: null })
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
      const local = selectReviewer(host.modelCache, excludeModelId, { privacy: 'local-only' }) || host.modelCache.find(m => m.kind === 'ollama' && !m.hidden && !m.embedding)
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

  return { approvals, autoRouterId, cloudAllowed, retitle, autoAnswer, nextStronger, tryStronger, compareInto, compareQuorum, checkAnswer }
}
