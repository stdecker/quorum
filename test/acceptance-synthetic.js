// Opt-in local end-to-end acceptance run. Uses only synthetic content and staged skill copies.
// Usage: node test/acceptance-synthetic.js [artifact-root]
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')
const B = require('../src/backends')
const { stageSkillWorkspace } = require('../src/skills')
const { createWord } = require('../src/word')
const { getAgent } = require('../src/agents')
const { unzipSync } = require('fflate')

const py = process.env.QUORUM_PYTHON || 'python'
const primary = process.env.QUORUM_ACCEPTANCE_MODEL || 'gemma4:e4b'
const escalation = process.env.QUORUM_ACCEPTANCE_ESCALATION || 'qwen4'
const outRoot = path.resolve(process.argv[2] || path.join(__dirname, '..', 'test-artifacts', `synthetic-skills-${new Date().toISOString().replace(/[:.]/g, '-')}`))
fs.mkdirSync(outRoot, { recursive: true })
const runs = []
const quote = x => JSON.stringify(x)
function runPython(script, args, cwd) {
  return execFileSync(py, [script, ...args], { cwd, encoding: 'utf8', timeout: 120_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 })
}
function getSkill(name) {
  const skill = B.listSkills().find(s => s.name === name && s.enabled)
  if (!skill) throw new Error(`Enabled local acceptance skill not found: ${name}`)
  return skill
}
function skillVersion(skill) {
  if (skill.version || skill.sourceCommit) return skill.version || skill.sourceCommit
  const hash = crypto.createHash('sha256')
  for (const rel of [...(skill.files || [])].sort()) {
    const file = path.join(skill.path, ...rel.split('/'))
    hash.update(rel).update('\0').update(fs.readFileSync(file))
  }
  return `sha256:${hash.digest('hex')}`
}
async function draft({ key, skillNames, agentId, request, syntheticInput, validate, artifact, deterministic }) {
  const skills = skillNames.map(getSkill)
  const agent = getAgent(agentId)
  const contexts = skills.map(skill => ({ skill, ...B.skillContext(skill.id, { request, maxChars: key === 'deck-prep' ? 12_000 : 7000, maxResources: 3 }) }))
  const system = `You are the ${agent.name}. ${agent.role}\nUse only the synthetic supplied information. Never invent facts, findings, citations, or regulatory requirements. Clearly flag missing information.\n\n${contexts.map(x => x.text).join('\n\n')}`
  const prompt = `${request}\n\nSynthetic input (fictional; no real participant or company data):\n${syntheticInput}`
  const calls = []
  async function call(model, reason) {
    const r = await B.runOllama({ model, turns: [{ role: 'user', content: prompt }], system, ctx: 16384, onText: () => {} })
    calls.push({ model, reason, usage: r.usage || null, estimatedInputTokens: Math.ceil((system.length + prompt.length) / 4), providerReported: !!r.usage?.providerReported })
    return r.text || ''
  }
  let text = await call(primary, 'Lowest-cost available compatible local model; all supplied data is synthetic and remains on this computer.')
  let checks = validate(text)
  if (!checks.pass) {
    text = await call(escalation, `Escalated this subtask only because the initial local draft failed independent checks: ${checks.failed.join('; ')}.`)
    checks = validate(text)
  }
  const data = { id: key, agents: [{ id: agent.id, name: agent.name }], models: calls, selection: calls.map(c => ({ model: c.model, reason: c.reason })), skills: contexts.map(x => ({ name: x.skill.name, version: skillVersion(x.skill), source: x.skill.source || 'local Claude skill', resources: x.resources })), tools: [], artifacts: [], validation: checks }
  const saved = await artifact({ text, data, skills, deterministic })
  data.tools = saved.tools || []
  data.artifacts = saved.artifacts || []
  data.resourceConsumption = {
    actualProviderReportedTokens: calls.reduce((sum, call) => sum + (call.usage?.providerReported ? (call.usage.promptTokens || 0) + (call.usage.completionTokens || 0) : 0), 0),
    estimatedInputTokens: calls.reduce((sum, call) => sum + call.estimatedInputTokens, 0),
    actualMonetaryCostUsd: null,
    estimatedMonetaryCostUsd: 0,
    note: 'Ollama reports local token counts; monetary cost is not reported. $0 is an estimate for local inference, not metered billing.'
  }
  runs.push(data)
  fs.writeFileSync(path.join(outRoot, `${key}.run.json`), JSON.stringify(data, null, 2))
  return data
}
function hasAll(text, terms) {
  const failed = terms.filter(term => !new RegExp(term, 'i').test(text))
  return { pass: failed.length === 0, checked: terms, failed }
}

async function main() {
  const irb = getSkill('irb-consent')
  const irbStage = stageSkillWorkspace(irb, { baseDir: outRoot })
  try {
    const irbRun = await draft({ key: 'irb-consent', skillNames: ['irb-consent'], agentId: 'regulatory-documentation',
      request: 'Draft a plain-language informed consent document for this fictional wearable feasibility study. Use clear headings for Purpose, What Will Happen, Risks, Benefits, Keeping Information Confidential, Costs and Payment, Your Choice and Withdrawal, and Contacts. State that IRB review is required and approval is pending/not yet granted; never say it was approved. Include placeholders for contact details. No regulatory eligibility or risk determination.',
      syntheticInput: 'Study: PulseBand-0 (fictional nonmedical research sensor), 12 healthy adult volunteers age 18-55, one 45-minute seated session at Fictional University. The wrist sensor records synthetic pulse and motion signals. No blood draw, treatment, diagnosis, or medical decision. Possible temporary skin irritation from strap. No direct benefit; no payment; no charge. Coded records retained 2 years by fictional study team. Participation voluntary; may stop at any time without penalty. Research contact: [study contact]; ethics contact: [IRB contact].',
      validate: text => {
        const result = hasAll(text, ['purpose', 'what will happen|procedures', '45 minutes|45-minute', 'risk|discomfort', 'benefit', 'confidential', 'voluntary|your choice', 'withdraw|stop at any time', 'contact', 'IRB review|required.*review|human review'])
        const unsupported = text.match(/has been reviewed and approved|approved by the institutional review board|IRB has approved/ig) || []
        result.unsupportedApprovalClaims = unsupported
        if (unsupported.length) { result.pass = false; result.failed.push('unsupported IRB approval claim') }
        return result
      },
      artifact: async ({ text, data }) => {
        const file = path.join(outRoot, 'synthetic-consent.docx')
        await createWord(file, `# PulseBand-0 Study: Consent Information\n\n${text}`)
        const zip = fs.readFileSync(file)
        const zipOK = zip.subarray(0, 2).toString() === 'PK' && zip.includes(Buffer.from('word/document.xml'))
        const readability = runPython(path.join(irbStage.dir, 'scripts', 'readability.py'), [file], outRoot)
        const score = readability.match(/OVERALL\s+grade\s+([\d.]+)/)
        data.validation.docxPackage = zipOK
        data.validation.readabilityScript = !!score
        data.validation.readabilityGrade = score ? Number(score[1]) : null
        data.validation.pass &&= zipOK && !!score
        if (data.artifacts?.[0]) data.artifacts[0].verified = data.validation.pass
        if (!zipOK || !score) data.validation.failed.push('DOCX package or skill readability script failed')
        return { tools: ['Quorum createWord (atomic create/no overwrite)', 'irb-consent/scripts/readability.py (Python stdlib)', 'DOCX ZIP/XML package check'], artifacts: [{ path: file, bytes: fs.statSync(file).size, verified: zipOK }], validation: data.validation }
      } })
    irbRun.validation.readabilityOutput = path.join(outRoot, 'irb-readability.txt')
    fs.writeFileSync(irbRun.validation.readabilityOutput, runPython(path.join(irbStage.dir, 'scripts', 'readability.py'), [path.join(outRoot, 'synthetic-consent.docx')], outRoot))
    fs.writeFileSync(path.join(outRoot, 'irb-consent.run.json'), JSON.stringify(irbRun, null, 2))
  } finally { irbStage.cleanup() }

  await draft({ key: 'nih-grant-check', skillNames: ['nih-grant-check'], agentId: 'grant-compliance',
    request: 'Review this synthetic R21-like application against the attached skill instructions/reference and only the explicitly supplied mock NOFO checklist. Report which checklist elements are present or missing, and label all other items not assessed. State this synthetic exercise is not verified against current NIH policy or a real NOFO. Do not add citations, severity judgments, predictions about withdrawal/scoring, or claim a live policy check. The only required findings are directly observable omissions from the supplied mock checklist.',
    syntheticInput: 'Mock NOFO checklist: 1) Include a Specific Aims page. 2) For human participants, describe recruitment, eligibility, consent, privacy, and oversight. 3) Explain sample-size justification and analysis plan. 4) Include a data sharing plan. Synthetic application: Specific Aims are provided. Proposed study enrolls adults wearing a wrist sensor for 8 weeks and collects pulse/activity data. It does not describe eligibility criteria, consent, privacy controls, oversight, sample size, analysis, or data sharing.',
    validate: text => {
      const result = hasAll(text, ['synthetic', 'not verified|not checked.*current|not a real NOFO', 'human subjects|participants', 'sample[- ]size|power', 'data (management and sharing|sharing)', 'consent|privacy'])
      const unsupported = text.match(/administrative withdrawal|could cause withdrawal|scored deficiency|reviewer penalty|almost certainly result/ig) || []
      result.unsupportedPolicyClaims = unsupported
      if (unsupported.length) { result.pass = false; result.failed.push('unsupported consequence/severity claims') }
      return result
    },
    artifact: async ({ text, data }) => {
      const file = path.join(outRoot, 'synthetic-grant-review.md')
      fs.writeFileSync(file, `# Synthetic grant compliance review\n\n${text}\n`)
      const reread = fs.readFileSync(file, 'utf8')
      const unsupported = reread.match(/administrative withdrawal|could cause withdrawal|scored deficiency|reviewer penalty|almost certainly result/ig) || []
      const verify = { ...data.validation, persistedArtifact: true, unsupportedPolicyClaims: unsupported, pass: data.validation.pass && unsupported.length === 0 }
      return { tools: ['nih-grant-check bounded instruction/reference loader', 'Quorum atomic file write', 'independent required-finding text checks'], artifacts: [{ path: file, bytes: fs.statSync(file).size, verified: verify.pass }], validation: verify }
    } })

  const deck = getSkill('deck-prep')
  const stage = stageSkillWorkspace(deck, { baseDir: outRoot })
  try {
    await draft({ key: 'deck-prep', skillNames: ['deck-prep'], agentId: 'presentation-specialist',
      request: 'Using the deck-prep workflow, deck spec and slide-craft reference, create a concise 3-slide research talk narrative (title, methods, result/conclusion) from only these supplied synthetic aggregate values. Preserve every number exactly, state the synthetic data context, and do not infer clinical effectiveness.',
      syntheticInput: 'Fictional usability pilot, n=12 healthy volunteers, one 45-minute session. Wrist sensor signal availability: 94.2% (SD 2.1 percentage points). Strap-related transient redness: 2/12 participants. These are invented test fixture values, not real observations.',
      validate: text => hasAll(text, ['94.2', '2/12|2 of 12', '12', 'synthetic|fictional', 'not.*(effectiveness|clinical benefit)|no.*(effectiveness|clinical benefit)']),
      artifact: async ({ text, data }) => {
        const dir = path.join(outRoot, 'deck'); fs.mkdirSync(dir, { recursive: true })
        const brief = path.join(dir, 'brief.yaml')
        fs.writeFileSync(brief, 'name: Synthetic Quorum Acceptance\naspect: "16:9"\nfooter: "Synthetic data only | Quorum acceptance"\ncolors:\n  dark: "#1B2A3A"\n  light: "#FFFFFF"\n  accents: ["#0072B2", "#E69F00", "#009E73"]\nfonts:\n  heading: "Aptos Display"\n  body: "Aptos"\n')
        const template = path.join(dir, 'synthetic-template.pptx')
        const spec = path.join(dir, 'deck.yaml')
        const out = path.join(dir, 'synthetic-pilot.pptx')
        const narrative = path.join(dir, 'model-storyboard-draft.md')
        fs.writeFileSync(narrative, `# Model-drafted storyboard notes (synthetic; review required)\n\n${text}\n`)
        runPython(path.join(stage.dir, 'scripts', 'design_template.py'), [brief, '--out', template], dir)
        const slides = [
          { id: 'title', role: 'title', title: 'Synthetic wearable sensor feasibility pilot', subtitle: ['Fictional acceptance fixture', '12 healthy adult volunteers'], notes: 'All figures in this synthetic presentation are invented for software validation.' },
          { id: 'methods', role: 'content', title: 'One 45-minute seated session', body: ['12 healthy adult volunteers', 'Wrist sensor recorded pulse and motion', 'No diagnosis or treatment decisions'], notes: 'Synthetic protocol details supplied in the test fixture.' },
          { id: 'results', role: 'content', title: 'Signal availability reached 94.2%', body: ['94.2% (SD 2.1 percentage points)', 'Transient strap redness: 2 of 12', 'No inference about clinical effectiveness'], notes: 'Synthetic values only. No inference about clinical effectiveness.' },
        ]
        fs.writeFileSync(spec, JSON.stringify({ deck: { title: 'Synthetic wearable sensor feasibility pilot', template, minutes: 4 }, slides }, null, 2))
        runPython(path.join(stage.dir, 'scripts', 'build_deck.py'), [spec, '--out', out], dir)
        const check = path.join(dir, 'check.json')
        const checker = runPython(path.join(stage.dir, 'scripts', 'check_deck.py'), [out, '--spec', spec, '--json', check], dir)
        const checkJson = JSON.parse(fs.readFileSync(check, 'utf8'))
        const pptx = fs.readFileSync(out)
        const zipOK = pptx.subarray(0, 2).toString() === 'PK'
        const pptxFiles = zipOK ? unzipSync(pptx) : {}
        const slideXml = Buffer.from(pptxFiles['ppt/slides/slide3.xml'] || []).toString('utf8')
        const pptxTextCheck = /94\.2/.test(slideXml) && /2 of 12|2\/12/.test(slideXml)
        const checkerOK = Array.isArray(checkJson.slides) && checkJson.slides.length === slides.length
        const checkerClean = checkerOK && checkJson.slides.every(slide => Array.isArray(slide.issues) && slide.issues.length === 0 && !(slide.placeholders || []).length)
        data.validation.deckChecker = checkerClean
        data.validation.pptxPackage = zipOK
        data.validation.syntheticValueInArtifact = pptxTextCheck
        data.validation.checkerSummary = checker.trim().slice(0, 1000)
        data.validation.pass &&= checkerClean && zipOK && pptxTextCheck
        if (!checkerClean || !zipOK || !pptxTextCheck) data.validation.failed.push('deck-prep checker findings or PPTX content verification failed')
        return { tools: ['deck-prep/scripts/design_template.py', 'deck-prep/scripts/build_deck.py', 'deck-prep/scripts/check_deck.py', 'python-pptx', 'independent PPTX package/value check'], artifacts: [{ path: out, bytes: fs.statSync(out).size, verified: zipOK && pptxTextCheck && checkerClean }, { path: spec, bytes: fs.statSync(spec).size, verified: true }, { path: check, bytes: fs.statSync(check).size, verified: checkerOK && checkerClean }, { path: narrative, bytes: fs.statSync(narrative).size, verified: data.validation.pass, note: 'Intermediate AI draft; not inserted into final deck without human review.' }], validation: data.validation }
      } })
  } finally { stage.cleanup() }

  const report = { syntheticOnly: true, providerPolicy: 'Ollama only; no network/cloud provider used; no real clinical, research, participant, or student data.', estimatedCostUsd: 0, actualMonetaryCost: 'Not reported by Ollama (local execution); token counts are provider-reported where present.', workflows: runs, limitations: ['LibreOffice not installed: PDF and slide thumbnails/render review were not run.', 'Rscript not installed: this run covers Python skill scripts only.', 'A DOCX readability score is heuristic; it does not establish legal readability or consent adequacy.', 'Synthetic NIH workflow uses a mock checklist and did not verify current NIH policy/NOFO requirements.'] }
  fs.writeFileSync(path.join(outRoot, 'acceptance-report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ outRoot, syntheticOnly: true, workflowCount: runs.length, workflows: runs.map(w => ({ id: w.id, models: w.models.map(x => ({ model: x.model, usage: x.usage })), skills: w.skills.map(x => ({ name: x.name, version: x.version, resources: x.resources.map(r => r.path) })), tools: w.tools, artifacts: w.artifacts, validation: w.validation })) }, null, 2))
  if (runs.some(x => !x.validation.pass)) process.exitCode = 1
}
main().catch(error => { console.error(error.stack || error); process.exitCode = 1 })
