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
function needsOf(question, maxChars) {
  const files = question.files || []
  return {
    images: files.some(f => f.image),
    long: files.some(f => !f.image && (f.text == null || f.chars > maxChars)),
    scriptSkill: skillHasScripts(question.skill),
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
  type: 'object', required: ['level', 'tools', 'code', 'why'],
  properties: {
    level: { type: 'string', enum: ['simple', 'moderate', 'hard'] },
    tools: { type: 'boolean' }, code: { type: 'boolean' }, why: { type: 'string' },
  },
}
function routePrompt(question, files, earlier) {
  return `You route requests to AI models. Classify this request. Reply with JSON only.

level:
- "simple": rewording, short summaries, quick factual or definitional questions, formatting, short emails.
- "moderate": analysis or statistics code, summarizing a paper with its numbers, structured drafting, explaining methods, short reviews.
- "hard": long multi-step reasoning, reviewing a whole manuscript or grant, subtle statistics or study design, anything where a wrong answer is costly.
tools: true if doing it needs to create, edit or save files on the computer, run code or scripts, open files that are not attached below, or search the web or literature databases (PubMed, Zotero, bioRxiv). A request about "this program", "my project", "the code", "my folder" or "my files" with nothing attached needs tools, because the model has to open those files itself. Reading the attached files does not need tools.
code: true if the main output is code.
why: one short phrase, such as "short rewrite, no tools needed".

${earlier ? 'This is a follow-up in an ongoing chat.\n' : ''}Attached files: ${files || 'none'}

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
function checkPrompt(questionText, answer, given = '') {
  return `You decide whether an AI answer is good enough to give the user, or whether a stronger model should try instead.
${given ? `\nThe answering model was given these instructions by the user. Following them, or mentioning them, is correct and not made up:\n${given.slice(0, 6000)}\n` : ''}
Fail it only for a real problem:
- it doesn't do what was asked, or skips part of the request
- it is cut off, empty, or refuses or says it can't
- it has clear factual, math, code or statistics errors
- it states numbers or facts about the attached material that the material doesn't contain
Style, tone and length are not reasons to fail it. When unsure, pass it.

Reply with JSON: "adequate" (true or false) and "problem" (one sentence naming what's wrong; empty when adequate).

Request (with any attached material):
${questionText.slice(0, 24000)}

Answer:
${answer.slice(0, 16000)}`
}

module.exports = { pointsAtLocalFiles, strength, MIN, needsOf, eligible, ROUTE_SCHEMA, routePrompt, CHECK_SCHEMA, checkPrompt }
