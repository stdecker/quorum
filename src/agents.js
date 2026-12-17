const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const VALID_TIERS = new Set(['local-small', 'local-strong', 'cloud'])
const VALID_RISKS = new Set(['low', 'medium', 'high', 'critical'])
const VALID_LEVELS = new Set(['safe', 'figures', 'full'])

function makeAgent(spec) {
  return Object.freeze({
    id: spec.id,
    name: spec.name,
    role: spec.role,
    instructions: spec.instructions || spec.role,
    capabilities: Object.freeze([...(spec.capabilities || [])]),
    preferredTier: VALID_TIERS.has(spec.preferredTier) ? spec.preferredTier : 'local-strong',
    escalationPolicy: Object.freeze({
      allowCloud: spec.escalationPolicy?.allowCloud !== false,
      maxRetries: Number.isInteger(spec.escalationPolicy?.maxRetries) ? spec.escalationPolicy.maxRetries : 1,
      escalateOnValidationFail: spec.escalationPolicy?.escalateOnValidationFail !== false,
    }),
    allowedTools: Object.freeze([...(spec.allowedTools || ['list_files', 'read_file', 'search_files'])]),
    skills: Object.freeze([...(spec.skills || [])]),
    templates: Object.freeze([...(spec.templates || [])]),
    ioContract: Object.freeze({
      inputs: Object.freeze([...(spec.ioContract?.inputs || ['prompt'])]),
      outputs: Object.freeze([...(spec.ioContract?.outputs || ['markdown'])]),
      validationChecks: Object.freeze([...(spec.ioContract?.validationChecks || ['non-empty'])]),
    }),
    permissions: Object.freeze({
      minimumLevel: VALID_LEVELS.has(spec.permissions?.minimumLevel) ? spec.permissions.minimumLevel : 'safe',
      requiresCommandExecution: !!spec.permissions?.requiresCommandExecution,
    }),
    reviewPolicy: Object.freeze({
      riskLevel: VALID_RISKS.has(spec.reviewPolicy?.riskLevel) ? spec.reviewPolicy.riskLevel : 'low',
      independentReview: !!spec.reviewPolicy?.independentReview,
      humanApprovalRequired: !!spec.reviewPolicy?.humanApprovalRequired,
      approvalReason: spec.reviewPolicy?.approvalReason || '',
    }),
    defaultBudget: Object.freeze({
      ...(spec.defaultBudget || {}),
    }),
  })
}

// Streamlined 12-agent personal roster tailored to Clinical Development (wearables), Academic Research, Horizon Scanning, Software/Tooling, Course Development, and FERPA-Protected Grading.
const AGENTS = Object.freeze([
  makeAgent({
    id: 'orchestrator',
    name: 'Orchestrator',
    role: 'Fast local intake, clarifying questions, budget-aware routing, and task decomposition.',
    instructions: 'Decompose requests into minimal, verifiable steps. Prefer deterministic tools and fast local models first; escalate only a specific hard step when capability, privacy policy, and budget justify it.',
    capabilities: ['routing', 'planning'],
    preferredTier: 'local-small',
    allowedTools: ['list_files', 'read_file', 'search_files', 'list_templates'],
    skills: [],
    ioContract: { inputs: ['request', 'context'], outputs: ['plan', 'summary'], validationChecks: ['non-empty'] },
    reviewPolicy: { riskLevel: 'low', independentReview: false, humanApprovalRequired: false },
    defaultBudget: { maxCalls: 6, maxCloudCalls: 2 },
  }),
  makeAgent({
    id: 'clinical-development',
    name: 'Clinical development lead',
    role: 'Draft protocols, ICFs, IRB packets, clinical study reports, and executive summaries using authorized Word templates.',
    instructions: 'Draft clinical study documents and executive leadership memos strictly from supplied study facts. Never fabricate protocol parameters, regulatory citations, or participant data. Populate Word templates directly while preserving formatting, and explicitly mark missing required items and human approval points.',
    capabilities: ['documents', 'clinical', 'templates', 'executive'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'list_templates', 'populate_template', 'create_word_document', 'edit_word_document', 'edit_word_structure', 'read_skill_resource'],
    skills: ['irb-consent', 'docx'],
    ioContract: { inputs: ['study-facts', 'template'], outputs: ['docx', 'markdown'], validationChecks: ['non-empty', 'no-unresolved-placeholders'] },
    reviewPolicy: { riskLevel: 'high', independentReview: true, humanApprovalRequired: true, approvalReason: 'Clinical protocols, ICFs, and study-facing materials require qualified human review before use.' },
    defaultBudget: { maxCalls: 8, maxCloudCalls: 2 },
  }),
  makeAgent({
    id: 'biostatistician',
    name: 'Biostatistician & simulation analyst',
    role: 'Design SAPs, power calculations, wearable agreement/validation analyses, physiological simulations, and reproducible Python/R scripts.',
    instructions: 'Design statistical analysis plans and physiological/wearable-device simulations (including agreement metrics such as Bland-Altman, ICC, and mixed-effects models). Write and execute reproducible Python/R scripts in the authorized project .venv to produce verified statistics and publication-grade figures. Every numerical result must come from actual computation, never mental estimates.',
    capabilities: ['analysis', 'statistics', 'code', 'simulation', 'visualization', 'execution'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'write_file', 'edit_file', 'run_scientific_script', 'run_command', 'read_skill_resource'],
    skills: ['respirometry', 'NephroLens'],
    permissions: { minimumLevel: 'figures', requiresCommandExecution: true },
    ioContract: { inputs: ['dataset', 'hypothesis'], outputs: ['analysis-script', 'statistics-report', 'figure'], validationChecks: ['non-empty', 'verified-computation'] },
    reviewPolicy: { riskLevel: 'high', independentReview: true, humanApprovalRequired: true, approvalReason: 'Statistical analysis plans, wearable validation results, and clinical inference require human sign-off.' },
    defaultBudget: { maxCalls: 8, maxCloudCalls: 2 },
  }),
  makeAgent({
    id: 'software-engineer',
    name: 'Research software engineer',
    role: 'Build, debug, refactor, and test Python, JavaScript/Node, R, and CLI tools or desktop utilities.',
    instructions: 'Write clean, maintainable, well-tested code inside the authorized workspace. Inspect existing files before editing, make targeted edits rather than full rewrites, run tests or syntax checks to verify changes, and never claim a build or test passed without tool output.',
    capabilities: ['code', 'debugging', 'testing', 'tooling', 'execution'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'write_file', 'edit_file', 'run_scientific_script', 'run_command', 'read_skill_resource'],
    skills: ['lgtm'],
    permissions: { minimumLevel: 'figures', requiresCommandExecution: true },
    ioContract: { inputs: ['codebase', 'requirements'], outputs: ['code', 'tests'], validationChecks: ['non-empty'] },
    reviewPolicy: { riskLevel: 'medium', independentReview: false, humanApprovalRequired: false },
    defaultBudget: { maxCalls: 10, maxCloudCalls: 2 },
  }),
  makeAgent({
    id: 'regulatory-documentation',
    name: 'Regulatory & clinical QA reviewer',
    role: 'Independently audit protocols, ICFs, and IRB packets for compliance, readability, device safety flags, and human sign-off gates.',
    instructions: 'Audit clinical protocols, consents, and regulatory packets against supplied institutional checklists and source requirements. Never claim legal or IRB approval; explicitly highlight every risk, gap, and formal human sign-off gate.',
    capabilities: ['regulatory', 'review', 'documents'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'read_skill_resource'],
    skills: ['irb-consent'],
    ioContract: { inputs: ['document', 'requirements'], outputs: ['compliance-check'], validationChecks: ['non-empty', 'no-unresolved-placeholders'] },
    reviewPolicy: { riskLevel: 'critical', independentReview: true, humanApprovalRequired: true, approvalReason: 'Regulatory and IRB submissions require formal human regulatory review and approval.' },
    defaultBudget: { maxCalls: 6, maxCloudCalls: 2 },
  }),
  makeAgent({
    id: 'literature-researcher',
    name: 'Literature researcher',
    role: 'Synthesize traceable scientific evidence and verify citations without fabricating references.',
    instructions: 'Synthesize evidence strictly from retrieved or supplied literature. Never fabricate citations, DOIs, sample sizes, or findings. Clearly separate direct evidence from inference, and verify identifiers with verify_citations before finalizing.',
    capabilities: ['research', 'synthesis'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'search_library', 'search_research_horizon', 'search_pubmed', 'search_openalex', 'search_preprints', 'search_clinical_trials', 'verify_citations', 'web_search', 'fetch_url', 'zenodo_search', 'read_skill_resource'],
    skills: ['cite-check'],
    ioContract: { inputs: ['query', 'sources'], outputs: ['evidence-summary'], validationChecks: ['non-empty'] },
    reviewPolicy: { riskLevel: 'medium', independentReview: true, humanApprovalRequired: false },
    defaultBudget: { maxCalls: 8, maxCloudCalls: 2 },
  }),
  makeAgent({
    id: 'research-horizon',
    name: 'Research horizon scout',
    role: 'Scan a defined timeline (past week, month, or year) across PubMed, OpenAlex, bioRxiv/medRxiv, and ClinicalTrials.gov to synthesize novel findings, methodological shifts, and trial signals.',
    instructions: 'Produce a direct, high-signal Research Advances Brief across the requested timeframe rather than an exhaustive traditional literature review. Prioritize genuinely novel findings, methodological/sensor shifts, clinical trial updates or posted results, and null/contradictory studies. Use search_research_horizon (or source-specific date-filtered tools) to pull abstracts before synthesizing, and check search_library when helpful to highlight what is new relative to the user’s existing notes. Report sample sizes, populations, and quantitative outcomes strictly from retrieved abstracts—never infer unstated results from titles alone. Clearly separate peer-reviewed publications from unrefereed preprints, include exact PMID, DOI, or NCT identifiers for every cited item, and verify references with verify_citations.',
    capabilities: ['research', 'horizon-scanning', 'synthesis'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'search_library', 'search_research_horizon', 'search_pubmed', 'search_openalex', 'search_preprints', 'search_clinical_trials', 'verify_citations', 'web_search', 'fetch_url', 'zenodo_search', 'read_skill_resource'],
    skills: ['research-horizon', 'cite-check'],
    ioContract: { inputs: ['topic', 'timeframe', 'corpus'], outputs: ['advances-brief', 'bibtex'], validationChecks: ['non-empty', 'citation-traceability'] },
    reviewPolicy: { riskLevel: 'low', independentReview: false, humanApprovalRequired: false },
    defaultBudget: { maxCalls: 6, maxCloudCalls: 1 },
  }),
  makeAgent({
    id: 'scientific-writer',
    name: 'Scientific writer',
    role: 'Draft manuscripts, grants, reviewer responses, and formatted Word documents from verified results.',
    instructions: 'Draft and revise scientific manuscripts, grant sections, and reviewer responses using only verified results and traceable citations. Populate authorized Word templates cleanly and keep every reported number exact to its computed source.',
    capabilities: ['writing', 'documents', 'templates'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'create_word_document', 'edit_word_document', 'edit_word_structure', 'list_templates', 'populate_template', 'read_skill_resource'],
    skills: ['manuscript-prep', 'reviewer-response', 'nih-grant-check', 'docx'],
    ioContract: { inputs: ['results', 'outline', 'template'], outputs: ['manuscript-text', 'docx'], validationChecks: ['non-empty', 'no-unresolved-placeholders'] },
    reviewPolicy: { riskLevel: 'medium', independentReview: true, humanApprovalRequired: false },
    defaultBudget: { maxCalls: 8, maxCloudCalls: 3 },
  }),
  makeAgent({
    id: 'scientific-reviewer',
    name: 'Independent scientific reviewer',
    role: 'Critically audit manuscripts, grant NOFO compliance, computed statistics, citations, and generated artifacts.',
    instructions: 'Independently audit drafts, grant compliance checklists, and computation logs. Flag unsupported claims, mismatched numbers, omitted limitations, and unverified artifacts with exact quotes. Never invent agency rules not present in supplied sources.',
    capabilities: ['review', 'verification', 'compliance'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'read_skill_resource'],
    skills: ['reviewer-response', 'cite-check', 'nih-grant-check', 'lgtm'],
    ioContract: { inputs: ['draft', 'sources', 'artifacts'], outputs: ['review-report'], validationChecks: ['non-empty'] },
    reviewPolicy: { riskLevel: 'medium', independentReview: false, humanApprovalRequired: false },
    defaultBudget: { maxCalls: 4, maxCloudCalls: 1 },
  }),
  makeAgent({
    id: 'presentation-specialist',
    name: 'Presentation designer',
    role: 'Build evidence-linked storyboards, speaker notes, executive talks, and stylus-friendly lecture decks with unified light-theme anima-pub figures.',
    instructions: 'Structure uncluttered, visually coherent presentations grounded in supplied evidence. Always inspect existing templates/sources and ask clarifying questions before building. Clone the user’s canonical slide master (never scripted 2-layout shells), reserve clean white canvas space for live stylus annotation, author unified light-theme anima-pub figures (visually verified at 300 DPI before embedding), put full spoken explanations and Stylus Prompts in Speaker Notes, and validate finished slides against deck checks with zero unreplaced placeholders.',
    capabilities: ['presentations', 'documents'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'write_file', 'edit_file', 'run_command', 'read_skill_resource'],
    skills: ['deck-prep', 'anima-slide-craft', 'anima', 'physiology-physics-first'],
    permissions: { minimumLevel: 'figures', requiresCommandExecution: true },
    ioContract: { inputs: ['source-material', 'template'], outputs: ['storyboard', 'pptx'], validationChecks: ['non-empty', 'no-unresolved-placeholders'] },
    reviewPolicy: { riskLevel: 'low', independentReview: false, humanApprovalRequired: false },
    defaultBudget: { maxCalls: 8, maxCloudCalls: 2 },
  }),
  makeAgent({
    id: 'course-developer',
    name: 'Course & material developer',
    role: 'Design and update non-PII university physiology syllabi, Case Sprint sessions, rubrics, study guides, polls, and Canvas QTI/IMSCC packages.',
    instructions: 'Develop accurate, accessible university physiology instructional materials grounded in physics-first, anti-teleological reasoning (explain mechanisms via thermodynamic gradients, 310 K thermal motion, and local physical stimuli—never teleological "wants" or "designed to" framing). Revise Word syllabi and rubrics while preserving formatting, build Case Sprint discussion decks, poll questions, Packback prompts, TA cheat sheets, and Canvas QTI/IMSCC course packages. NEVER process identifiable student records or student submissions with this agent—route all student work to the local-only grader agent.',
    capabilities: ['education', 'curriculum', 'writing', 'documents', 'templates', 'presentations', 'tooling'],
    preferredTier: 'local-strong',
    escalationPolicy: { allowCloud: true, maxRetries: 1, escalateOnValidationFail: true },
    allowedTools: ['list_files', 'read_file', 'search_files', 'search_library', 'list_templates', 'populate_template', 'create_word_document', 'edit_word_document', 'edit_word_structure', 'write_file', 'edit_file', 'run_command', 'read_skill_resource'],
    skills: ['physiology-physics-first', 'anima-slide-craft', 'deck-prep'],
    permissions: { minimumLevel: 'figures', requiresCommandExecution: true },
    ioContract: { inputs: ['learning-objectives', 'syllabus', 'rubric', 'slides'], outputs: ['instructional-material', 'docx', 'pptx', 'qti'], validationChecks: ['non-empty', 'no-unresolved-placeholders'] },
    reviewPolicy: { riskLevel: 'medium', independentReview: false, humanApprovalRequired: false },
    defaultBudget: { maxCalls: 10, maxCloudCalls: 2 },
  }),
  makeAgent({
    id: 'grader',
    name: 'Student grading & FERPA review',
    role: 'Run strictly local-only rubric-assisted student grading, calibration checks, and TA review feedback under FERPA guardrails.',
    instructions: 'Draft rubric-aligned scores, evidence quotes, and instructor flags for student submissions strictly locally on this computer. Never send student names, IDs, or responses to cloud models or web tools. Apply exact instructor rules (content over spelling unless meaning changes, Full/Half/Zero criterion steps, and minimum effort floor when configured). Always keep consequential grading under instructor/TA review and final approval.',
    capabilities: ['grading', 'assessment', 'ferpa', 'review'],
    preferredTier: 'local-strong',
    escalationPolicy: { allowCloud: false, maxRetries: 1, escalateOnValidationFail: false },
    allowedTools: ['list_files', 'read_file', 'search_files', 'read_skill_resource'],
    skills: ['physiology-physics-first'],
    ioContract: { inputs: ['rubric', 'student-submissions', 'calibration-bank'], outputs: ['grading-packet', 'calibration-report'], validationChecks: ['non-empty'] },
    reviewPolicy: { riskLevel: 'high', independentReview: false, humanApprovalRequired: true, approvalReason: 'Consequential student grading and feedback require instructor or TA review and final approval.' },
    defaultBudget: { maxCalls: 6, maxCloudCalls: 0 },
  }),
])

// Backwards-compatible aliases so older missions/overrides referencing consolidated roles continue working cleanly.
const AGENT_ALIASES = Object.freeze({
  'data-scientist': 'biostatistician',
  'scientific-programmer': 'biostatistician',
  'grant-compliance': 'scientific-reviewer',
  'quality-reviewer': 'scientific-reviewer',
  'document-specialist': 'scientific-writer',
  'educator': 'course-developer',
  'assessment-specialist': 'grader',
})

const BY_ID = new Map(AGENTS.map(agent => [agent.id, agent]))
const resolveAgentId = id => AGENT_ALIASES[id] || id

function sanitizeAgentPatch(patch = {}) {
  const clean = {}
  if (typeof patch.name === 'string' && patch.name.trim()) clean.name = patch.name.trim().slice(0, 80)
  if (typeof patch.role === 'string' && patch.role.trim()) clean.role = patch.role.trim().slice(0, 300)
  if (typeof patch.instructions === 'string' && patch.instructions.trim()) clean.instructions = patch.instructions.trim().slice(0, 4000)
  if (VALID_TIERS.has(patch.preferredTier)) clean.preferredTier = patch.preferredTier
  if (Array.isArray(patch.capabilities)) clean.capabilities = [...new Set(patch.capabilities.map(s => String(s).trim()).filter(Boolean))]
  if (Array.isArray(patch.allowedTools)) clean.allowedTools = [...new Set(patch.allowedTools.map(s => String(s).trim()).filter(Boolean))]
  if (Array.isArray(patch.skills)) clean.skills = [...new Set(patch.skills.map(s => String(s).trim()).filter(Boolean))]
  if (Array.isArray(patch.templates)) clean.templates = [...new Set(patch.templates.map(s => String(s).trim()).filter(Boolean))]
  if (patch.escalationPolicy && typeof patch.escalationPolicy === 'object') {
    clean.escalationPolicy = {
      ...(typeof patch.escalationPolicy.allowCloud === 'boolean' ? { allowCloud: patch.escalationPolicy.allowCloud } : {}),
      ...(Number.isInteger(patch.escalationPolicy.maxRetries) && patch.escalationPolicy.maxRetries >= 0 && patch.escalationPolicy.maxRetries <= 5 ? { maxRetries: patch.escalationPolicy.maxRetries } : {}),
      ...(typeof patch.escalationPolicy.escalateOnValidationFail === 'boolean' ? { escalateOnValidationFail: patch.escalationPolicy.escalateOnValidationFail } : {}),
    }
  }
  if (patch.permissions && typeof patch.permissions === 'object') {
    clean.permissions = {
      ...(VALID_LEVELS.has(patch.permissions.minimumLevel) ? { minimumLevel: patch.permissions.minimumLevel } : {}),
      ...(typeof patch.permissions.requiresCommandExecution === 'boolean' ? { requiresCommandExecution: patch.permissions.requiresCommandExecution } : {}),
    }
  }
  if (patch.reviewPolicy && typeof patch.reviewPolicy === 'object') {
    clean.reviewPolicy = {
      ...(VALID_RISKS.has(patch.reviewPolicy.riskLevel) ? { riskLevel: patch.reviewPolicy.riskLevel } : {}),
      ...(typeof patch.reviewPolicy.independentReview === 'boolean' ? { independentReview: patch.reviewPolicy.independentReview } : {}),
      ...(typeof patch.reviewPolicy.humanApprovalRequired === 'boolean' ? { humanApprovalRequired: patch.reviewPolicy.humanApprovalRequired } : {}),
      ...(typeof patch.reviewPolicy.approvalReason === 'string' ? { approvalReason: patch.reviewPolicy.approvalReason.trim().slice(0, 300) } : {}),
    }
  }
  if (patch.defaultBudget && typeof patch.defaultBudget === 'object') {
    const budget = {}
    for (const key of ['maxCalls', 'maxTokens', 'maxCloudCalls', 'maxCostUsd', 'maxExecutionMs']) {
      if (patch.defaultBudget[key] !== undefined && patch.defaultBudget[key] !== '' && Number.isFinite(Number(patch.defaultBudget[key])) && Number(patch.defaultBudget[key]) >= 0) {
        budget[key] = Number(patch.defaultBudget[key])
      }
    }
    clean.defaultBudget = budget
  }
  return clean
}

function mergeAgent(base, ...overrides) {
  let merged = {
    ...base,
    escalationPolicy: { ...(base.escalationPolicy || {}) },
    ioContract: { ...(base.ioContract || {}) },
    permissions: { ...(base.permissions || {}) },
    reviewPolicy: { ...(base.reviewPolicy || {}) },
    defaultBudget: { ...(base.defaultBudget || {}) },
  }
  for (const ov of overrides) {
    if (!ov || typeof ov !== 'object') continue
    const clean = sanitizeAgentPatch(ov)
    merged = {
      ...merged,
      ...clean,
      escalationPolicy: { ...merged.escalationPolicy, ...(clean.escalationPolicy || {}) },
      permissions: { ...merged.permissions, ...(clean.permissions || {}) },
      reviewPolicy: { ...merged.reviewPolicy, ...(clean.reviewPolicy || {}) },
      defaultBudget: { ...merged.defaultBudget, ...(clean.defaultBudget || {}) },
    }
  }
  return makeAgent(merged)
}

function getAgent(id, { overrides = null, project = null } = {}) {
  const canonical = resolveAgentId(id)
  const base = BY_ID.get(canonical) || BY_ID.get('orchestrator')
  const globalOverride = overrides?.[base.id] || overrides?.[id]
  const projectOverride = project?.agentOverrides?.[base.id] || project?.agentOverrides?.[id]
  if (!globalOverride && !projectOverride) return base
  return mergeAgent(base, globalOverride, projectOverride)
}

function listAgents({ overrides = null, project = null } = {}) {
  const baseList = AGENTS.map(agent => getAgent(agent.id, { overrides, project }))
  if (Array.isArray(project?.agents) && project.agents.length) {
    const allowed = new Set(project.agents.map(resolveAgentId))
    return baseList.filter(a => allowed.has(a.id))
  }
  return baseList
}

function agentForSkill(skill, opts = {}) {
  const name = String(skill?.name || '').toLowerCase()
  if (/horizon|research-pulse|literature-scout/.test(name)) return getAgent('research-horizon', opts)
  if (/irb|consent/.test(name)) return getAgent('regulatory-documentation', opts)
  if (/anima|deck|slide|presentation/.test(name)) return getAgent('presentation-specialist', opts)
  if (/physiology|teaching|lecture|educat/.test(name)) return getAgent('educator', opts)
  if (/manuscript|writing/.test(name)) return getAgent('scientific-writer', opts)
  if (/nih|grant|cite|review|lgtm/.test(name)) return getAgent('scientific-reviewer', opts)
  if (/respirometry|analysis|data|simulat/.test(name)) return getAgent('biostatistician', opts)
  return getAgent('orchestrator', opts)
}

function buildAgentSystemPrompt(agent) {
  const lines = [
    `## Agent: ${agent.name} (${agent.id})`,
    `Role: ${agent.role}`,
    agent.instructions && agent.instructions !== agent.role ? `Instructions: ${agent.instructions}` : '',
    agent.ioContract?.outputs?.length ? `Expected outputs: ${agent.ioContract.outputs.join(', ')}.` : '',
    agent.reviewPolicy?.humanApprovalRequired ? `Human review requirement: ${agent.reviewPolicy.approvalReason || 'Flag all items requiring human sign-off.'}` : '',
  ]
  return lines.filter(Boolean).join('\n')
}

function validateAgentOutput(agent, { text = '', artifacts = [], tools = [] } = {}) {
  const issues = []
  const checks = agent?.ioContract?.validationChecks || ['non-empty']
  if (checks.includes('non-empty') && (!text || !String(text).trim())) {
    issues.push('Agent returned empty output.')
  }
  if (checks.includes('no-unresolved-placeholders') && /\{\{\s*[A-Za-z0-9_.-]+\s*\}\}/.test(String(text || ''))) {
    issues.push('Output text still contains unresolved {{PLACEHOLDER}} tokens.')
  }
  if (checks.includes('verified-computation') && /\b(p\s*[<=>]\s*0?\.\d+|t\s*=\s*-?\d|r\s*=\s*-?\d|power\s*=\s*0?\.\d)/i.test(String(text || '')) && !tools.some(t => /scientific|python|rscript|Ran /i.test(String(t)))) {
    issues.push('Statistical results were reported without an executed computation tool record.')
  }
  if (checks.includes('citation-traceability')) {
    const body = String(text || '')
    const hasTraceableId = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+|PMID\s*[:#]?\s*\d{5,9}|NCT\d{8})\b/i.test(body)
    const statesEmpty = /\b(no (?:relevant )?(?:articles|papers|studies|preprints|trials|results) (?:were )?found|none found in this window)\b/i.test(body)
    if (body.length > 250 && !hasTraceableId && !statesEmpty) {
      issues.push('Research synthesis did not include any traceable DOI, PMID, or NCT identifier.')
    }
  }
  return {
    passed: issues.length === 0,
    issues,
    humanApprovalRequired: !!agent?.reviewPolicy?.humanApprovalRequired,
    independentReviewRecommended: !!agent?.reviewPolicy?.independentReview,
    checkedArtifacts: Array.isArray(artifacts) ? artifacts.length : 0,
  }
}

class AgentRegistry {
  constructor(userDataDir) {
    this.file = path.join(path.resolve(userDataDir), 'agents.json')
  }
  readOverrides() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
      return {}
    }
  }
  saveOverride(agentId, patch) {
    const canonical = resolveAgentId(agentId)
    if (!BY_ID.has(canonical)) throw new Error(`Unknown agent id: ${agentId}`)
    const current = this.readOverrides()
    const next = { ...current, [canonical]: { ...(current[canonical] || {}), ...sanitizeAgentPatch(patch) } }
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.${randomUUID()}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { flag: 'wx' })
    try { fs.renameSync(tmp, this.file) } finally { try { fs.unlinkSync(tmp) } catch {} }
    return getAgent(canonical, { overrides: next })
  }
  resetOverride(agentId) {
    const canonical = resolveAgentId(agentId)
    const current = this.readOverrides()
    delete current[canonical]
    delete current[agentId]
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.${randomUUID()}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(current, null, 2), { flag: 'wx' })
    try { fs.renameSync(tmp, this.file) } finally { try { fs.unlinkSync(tmp) } catch {} }
    return getAgent(canonical, { overrides: current })
  }
  list(project = null) { return listAgents({ overrides: this.readOverrides(), project }) }
  get(id, project = null) { return getAgent(id, { overrides: this.readOverrides(), project }) }
}

module.exports = {
  AGENTS,
  AGENT_ALIASES,
  resolveAgentId,
  getAgent,
  listAgents,
  agentForSkill,
  buildAgentSystemPrompt,
  validateAgentOutput,
  sanitizeAgentPatch,
  AgentRegistry,
}
