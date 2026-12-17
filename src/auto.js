// Auto mode: pick the cheapest model that can do the job, check its answer, move up when it falls short.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

// 1 = small local, 2 = strong local, 3 = cloud.
function strength(info) {
  if (info.kind !== 'ollama') return 3
  return (parseFloat(info.params) || 0) >= 14 ? 2 : 1
}
const MIN = { simple: 1, moderate: 2, hard: 3 }

function skillHasScripts(name) {
  if (!name) return false
  const dir = path.join(os.homedir(), '.claude', 'skills', name)
  try { return fs.readdirSync(dir).some(f => f === 'scripts') } catch { return false }
}

// What the question needs, before any model is asked.
function needsOf(question, maxChars, requiresScript = skillHasScripts) {
  const files = question.files || []
  return {
    images: files.some(f => f.image),
    long: files.some(f => !f.image && (f.text == null || f.chars > maxChars)),
    scriptSkill: !!requiresScript(question.skill),
  }
}

function eligible(info, need) {
  if (!info || ['missing', 'auto'].includes(info.kind) || info.embedding) return false
  if (need.tools && !(need.toolOK ? need.toolOK(info) : info.kind === 'claude')) return false
  if (need.images && !(info.vision || info.kind === 'codex')) return false
  if (need.long && info.kind === 'ollama') return false
  return true
}

const ROUTE_SCHEMA = {
  type: 'object', required: ['level', 'tools', 'edits', 'web', 'code', 'why'],
  properties: {
    level: { type: 'string', enum: ['simple', 'moderate', 'hard'] },
    tools: { type: 'boolean' }, edits: { type: 'boolean' }, web: { type: 'boolean' }, code: { type: 'boolean' }, why: { type: 'string' },
  },
}
// Folders the user pointed at by typing a full path (C:\...). A file's folder counts, and so does
// the project it sits in (the nearest parent with .git, package.json or pyproject.toml, up to 5 levels).
function typedDirs(texts) {
  const out = new Set()
  for (const t of texts) for (const m of String(t || '').matchAll(/[A-Za-z]:\\[^\s`"'<>|*?\r\n]*/g)) {
    let p = m[0].replace(/[.,;:)\]]+$/, '')
    try {
      if (!fs.existsSync(p)) continue
      let dir = fs.statSync(p).isDirectory() ? p : path.dirname(p)
      out.add(path.resolve(dir))
      for (let up = dir, i = 0; i < 5; i++) {
        if (['.git', 'package.json', 'pyproject.toml'].some(f => fs.existsSync(path.join(up, f)))) { out.add(path.resolve(up)); break }
        const parent = path.dirname(up); if (parent === up) break; up = parent
      }
    } catch {}
  }
  return [...out]
}
// Words that mean the earlier turn's work continues ("now try it", "make these changes").
const FOLLOW_ON = /^(now |ok,? |okay,? |yes,? |go ahead|try|do it|make (these|those|the) changes|can you (make|do|fix|change|apply|implement))/i

function routePrompt(question, files, earlier, context = '') {
  return `You route requests to AI models. Classify this request. Reply with JSON only.

level:
- "simple": rewording, short summaries, quick factual or definitional questions, formatting, short emails.
- "moderate": analysis or statistics code, summarizing a paper with its numbers, structured drafting, explaining methods, short reviews.
- "hard": long multi-step reasoning, reviewing a whole manuscript or grant, subtle statistics or study design, building or changing features in a program's code, anything where a wrong answer is costly.
tools: true if doing it needs to create, edit or save files on the computer, run code or scripts, open files that are not attached below, or search the web or literature databases (PubMed, Zotero, bioRxiv). A request about "this program", "my project", "the code", "my folder" or "my files" with nothing attached needs tools, because the model has to open those files itself. Reading the attached files does not need tools.
edits: true if the user wants files or code on the computer created or changed (including "implement it", "add it to the program", "make these changes"), not just described.
web: true if it needs current information from the internet or a web page or online account (for example GitHub).
code: true if the main output is code.
why: one short phrase, such as "short rewrite, no tools needed".

${earlier ? `This is a follow-up in an ongoing chat. Judge it with the earlier messages in mind: a short follow-up such as "now try it" or "make these changes" continues the earlier task and needs what it needed.\n${context ? `\nEarlier in the chat:\n${context}\n` : ''}` : ''}Attached files: ${files || 'none'}

Request:
${question.text.slice(0, 4000)}`
}

const CHECK_SCHEMA = { type: 'object', required: ['adequate', 'problem'], properties: { adequate: { type: 'boolean' }, problem: { type: 'string' } } }
// Requests that point at files on this computer without attaching them.
const LOCAL_REF = /\b(this|my|our|the) (program|app|application|project|repo|repository|codebase|code base|folder|directory|source code|scripts?|files?)\b/i
function pointsAtLocalFiles(question) {
  const docs = (question.files || []).filter(f => !f.image)
  return !docs.length && question.text.length < 2000 && !/```/.test(question.text) && LOCAL_REF.test(question.text)
}
function checkPrompt(questionText, answer, given = '', { context = '', folders = false, toolLog = null } = {}) {
  return `You decide whether an AI answer is good enough to give the user, or whether a stronger model should try instead.
${given ? `\nThe answering model was given these instructions by the user. Following them, or mentioning them, is correct and not made up:\n${given.slice(0, 6000)}\n` : ''}
Fail it only for a real problem:
- it doesn't do what was asked, or skips part of the request
- it is cut off, empty, or refuses or says it can't${folders ? `
- it says it can't see, open or access files, folders, programs or code, or asks the user to upload or paste them: this model can open files on the user's computer with its tools, so such an answer means it didn't try` : ''}
- it says it can't do something (edit files, write code, make the changes) that the user asked it to do
- it says it will look at, explore or do something but ends without the result${toolLog != null ? `
- it claims it read, inspected, searched or browsed something that its tool log below doesn't show (tool log: ${toolLog || 'no tools used'})` : ''}
- it has clear factual, math, code or statistics errors
- it states numbers or facts about the attached material that the material doesn't contain
Style, tone and length are not reasons to fail it. When unsure, pass it.

Reply with JSON: "adequate" (true or false) and "problem" (one sentence naming what's wrong; empty when adequate).

${toolLog != null ? `What the model did with its tools while answering (this really happened): ${toolLog || 'nothing'}.
Changes it made with tools count as done, even if the answer only describes them. Today is ${new Date().toISOString().slice(0, 10)}, and your own knowledge is older than that. When the model looked something up on the web or in files, take the facts it reports as correct: never fail an answer because a looked-up fact (a version, date, price or recent event) disagrees with what you remember.

` : ''}${context ? `Earlier in the chat:\n${context}\n\n` : ''}Request (with any attached material):
${questionText.slice(0, 24000)}

Answer:
${answer.slice(0, 16000)}`
}

// An answer that says it looked at files, code or the web when the model used no tools at all.
const CLAIMED_LOOK = /\b(based on (my|an?|the) (inspection|review|analysis|reading|look|search|exploration)|I (have |just )?(inspected|checked|reviewed|looked (at|through)|read|searched|examined|analy[sz]ed|explored|browsed|opened)|after (inspecting|reviewing|reading|looking at|searching|examining|exploring))\b/i
const LOOKED_AT = /\b(code|codebase|source|files?|folders?|director(y|ies)|repo(sitor(y|ies))?|project|README|web|pages?|site|documents?)\b/i
const unfoundedClaim = (answer, toolLog) => {
  if (toolLog !== '') return false
  const m = answer.match(CLAIMED_LOOK)
  return !!m && LOOKED_AT.test(answer.slice(m.index, m.index + m[0].length + 80))
}

const CODE_FILE_EXT = /\.(py|r|js|mjs|cjs|ts|tsx|jsx|sql|sh|ps1|html?|css|json|ya?ml)$/i
const DOC_FILE_EXT = /\.(docx|xlsx|pptx|csv|tsv|pdf|md)$/i
const EDIT_INTENT = /\b(edit|fix|change|add|update|implement|refactor|modify|write|create|populate|revise|insert|replace|debug)\b/i
// "function" and "class" only count next to a programming word: "kidney function" and "my class" are not code.
const CODE_INTENT = /\b(python|rscript|script|(?:helper|async|callback|recursive|js|code|this|lambda) function|function (?:that (?:returns|takes)|returns|signature|call)|(?:base|parent|abstract|data) class|regex|sql|javascript|typescript|pandas|scipy|matplotlib|plot|simulate|simulation|debug|traceback|syntax error|refactor|unit test)\b/i
const HARD_INTENT = /\b(full review|manuscript review|peer review|protocol|informed consent|irb application|statistical analysis plan|sap\b|mixed[- ]effects|regulatory submission|nih grant|f32|r01|k99|sample size|power calculation)\b/i
const WEB_INTENT = /\b(search the web|(?:search|check|scan|review) the (?:\w+ )?literature|literature (?:search|review)|(?:find|search for|look for) (?:\w+ ){0,3}(?:papers|studies|articles)|look up online|latest|current|pubmed|zenodo|github repo|fetch url|http:\/\/|https:\/\/)\b/i

// Instant 0 ms deterministic router for unambiguous requests; returns null when the LLM router should decide.
function fastRoute(question, { activeFile = null, selectedSkills = [], hasHistory = false } = {}) {
  const text = String(question?.text || '').trim()
  const files = question?.files || []
  const ext = activeFile ? path.extname(activeFile).toLowerCase() : ''
  const wantsWeb = WEB_INTENT.test(text)
  const wantsEdit = EDIT_INTENT.test(text)

  if (activeFile && CODE_FILE_EXT.test(ext) && !wantsWeb) {
    return { level: HARD_INTENT.test(text) ? 'hard' : 'moderate', code: true, tools: true, edits: wantsEdit, web: false, why: `active code file ${path.basename(activeFile)} (instant route)` }
  }
  if (activeFile && DOC_FILE_EXT.test(ext) && !wantsWeb) {
    return { level: HARD_INTENT.test(text) ? 'hard' : 'moderate', code: CODE_INTENT.test(text), tools: true, edits: wantsEdit, web: false, why: `active workbench file ${path.basename(activeFile)} (instant route)` }
  }
  if (HARD_INTENT.test(text) && !wantsWeb) {
    return { level: 'hard', code: CODE_INTENT.test(text), tools: false, edits: wantsEdit, web: false, why: 'high-complexity clinical/scientific task (instant route)' }
  }
  if (CODE_INTENT.test(text) && !wantsWeb && text.length < 1500) {
    return { level: 'moderate', code: true, tools: false, edits: wantsEdit, web: false, why: 'coding or data analysis request (instant route)' }
  }
  if (!hasHistory && !files.length && !selectedSkills.length && !wantsWeb && text.length > 0 && text.length <= 220 && !/\b(file|folder|directory|csv|docx|pptx|pdf|excel|xlsx|analyze|analyse)\b/i.test(text)) {
    return { level: 'simple', code: false, tools: false, edits: false, web: false, why: 'short routine request (instant route)' }
  }
  return null
}

const FALSE_CANT_ACCESS = /\b(i (?:cannot|can't|do not|don't) (?:access|see|open|read|edit|modify|view) (?:your )?(?:local )?(?:files?|folders?|code|documents?|computer|disk)|please (?:paste|upload|share|provide) the (?:file|code|document|contents))\b/i

// Zero-cost (<1 ms) quality check that catches empty/truncated outputs, false tool refusals, and unfounded file claims.
function deterministicCheck(answerText, { folders = false, toolLog = null } = {}) {
  const text = String(answerText || '').trim()
  if (!text) return { adequate: false, retrySameModel: false, problem: 'The model returned an empty answer.' }
  if (toolLog != null && unfoundedClaim(text, toolLog)) {
    return { adequate: false, retrySameModel: true, problem: 'It claimed to inspect or read files/code without calling any tools.' }
  }
  if (folders && toolLog === '' && FALSE_CANT_ACCESS.test(text)) {
    return { adequate: false, retrySameModel: true, problem: 'It said it cannot access local files even though file tools are enabled.' }
  }
  const fences = (text.match(/```/g) || []).length
  if (fences % 2 === 1 && text.length > 400) {
    return { adequate: false, retrySameModel: false, problem: 'The answer was cut off inside an unclosed code block.' }
  }
  return { adequate: true }
}

module.exports = { unfoundedClaim, deterministicCheck, fastRoute, typedDirs, FOLLOW_ON, pointsAtLocalFiles, strength, MIN, needsOf, eligible, ROUTE_SCHEMA, routePrompt, CHECK_SCHEMA, checkPrompt }
