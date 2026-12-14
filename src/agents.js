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

const AGENTS = Object.freeze([
  makeAgent({
    id: 'orchestrator',
    name: 'Orchestrator',
    role: 'Break work into scoped, budget-aware steps; select resources and preserve provenance.',
    instructions: 'Decompose complex requests into minimal, verifiable steps. Prefer deterministic tools and local models first; escalate only when capability, privacy policy, and budget justify it.',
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
    name: 'Clinical development specialist',
    role: 'Draft study-facing work from supplied facts, flag gaps, and preserve human review.',
    instructions: 'Draft clinical study documents strictly from supplied study facts. Never fabricate protocol parameters, regulatory citations, or participant data. Explicitly mark missing required items and human approval points.',
    capabilities: ['documents', 'clinical'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'list_templates', 'populate_template', 'create_word_document', 'edit_word_document', 'edit_word_structure', 'read_skill_resource'],
    skills: ['irb-consent'],
    ioContract: { inputs: ['study-facts', 'template'], outputs: ['docx', 'markdown'], validationChecks: ['non-empty', 'no-unresolved-placeholders'] },
    reviewPolicy: { riskLevel: 'high', independentReview: true, humanApprovalRequired: true, approvalReason: 'Clinical and study-facing materials require qualified human review before use.' },
    defaultBudget: { maxCalls: 8, maxCloudCalls: 2 },
  }),
  makeAgent({
    id: 'biostatistician',
    name: 'Biostatistician',
    role: 'Plan and check statistical methods, assumptions, power, and analysis outputs.',
    instructions: 'Design statistical analysis plans and verify assumptions, sample sizes, and power using actual computation rather than mental estimates. Report exact methods, assumptions, and limitations.',
    capabilities: ['analysis', 'statistics', 'code'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'write_file', 'edit_file', 'run_scientific_script', 'read_skill_resource'],
    skills: ['respirometry'],
    permissions: { minimumLevel: 'figures', requiresCommandExecution: true },
    ioContract: { inputs: ['dataset', 'hypothesis'], outputs: ['analysis-script', 'statistics-report'], validationChecks: ['non-empty', 'verified-computation'] },
    reviewPolicy: { riskLevel: 'high', independentReview: true, humanApprovalRequired: true, approvalReason: 'Statistical analysis plans and clinical inference require human biostatistician sign-off.' },
    defaultBudget: { maxCalls: 8, maxCloudCalls: 2 },
  }),
  makeAgent({
    id: 'data-scientist',
    name: 'Data scientist',
    role: 'Build reproducible data transformations, simulations, and visual summaries.',
    instructions: 'Write clean, reproducible scripts for data cleaning, feature extraction, modeling, and publication-grade figures. Preserve input hashes, dependency records, and deterministic seeds.',
    capabilities: ['analysis', 'code', 'visualization'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'write_file', 'edit_file', 'run_scientific_script', 'read_skill_resource'],
    skills: ['respirometry', 'NephroLens'],
    permissions: { minimumLevel: 'figures', requiresCommandExecution: true },
    ioContract: { inputs: ['dataset'], outputs: ['script', 'figure', 'summary'], validationChecks: ['non-empty'] },
    reviewPolicy: { riskLevel: 'medium', independentReview: false, humanApprovalRequired: false },
    defaultBudget: { maxCalls: 8, maxCloudCalls: 2 },
  }),
  makeAgent({
    id: 'scientific-programmer',
    name: 'Scientific programmer',
    role: 'Run reviewed analysis scripts in the authorized project environment and verify outputs.',
    instructions: 'Execute reviewed Python or R scripts strictly inside the authorized project folder, verify generated artifacts and exit status, and record reproducible provenance without altering raw input data.',
    capabilities: ['code', 'execution'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'write_file', 'edit_file', 'run_scientific_script', 'run_command', 'read_skill_resource'],
    skills: ['respirometry', 'NephroLens'],
    permissions: { minimumLevel: 'figures', requiresCommandExecution: true },
    ioContract: { inputs: ['script', 'inputs'], outputs: ['artifacts', 'provenance-log'], validationChecks: ['non-empty'] },
    reviewPolicy: { riskLevel: 'medium', independentReview: false, humanApprovalRequired: false },
    defaultBudget: { maxCalls: 8, maxCloudCalls: 1 },
  }),
  makeAgent({
    id: 'literature-researcher',
    name: 'Literature researcher',
    role: 'Retrieve traceable sources and distinguish evidence from inference.',
    instructions: 'Synthesize evidence strictly from retrieved or supplied literature. Never fabricate citations, DOIs, sample sizes, or findings. Separate direct evidence from interpretation.',
    capabilities: ['research', 'synthesis'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'web_search', 'fetch_url', 'zenodo_search', 'read_skill_resource'],
    skills: ['cite-check'],
    ioContract: { inputs: ['query', 'sources'], outputs: ['evidence-summary'], validationChecks: ['non-empty'] },
    reviewPolicy: { riskLevel: 'medium', independentReview: true, humanApprovalRequired: false },
    defaultBudget: { maxCalls: 8, maxCloudCalls: 2 },
  }),
  makeAgent({
    id: 'scientific-writer',
    name: 'Scientific writer',
    role: 'Prepare manuscripts and grant text from supplied results without inventing findings.',
    instructions: 'Draft and revise scientific manuscripts, grant sections, and responses using only verified results and citations. Keep all numerical values exact to their source.',
    capabilities: ['writing', 'documents'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'create_word_document', 'edit_word_document', 'edit_word_structure', 'list_templates', 'populate_template', 'read_skill_resource'],
    skills: ['manuscript-prep', 'nih-grant-check'],
    ioContract: { inputs: ['results', 'outline'], outputs: ['manuscript-text', 'docx'], validationChecks: ['non-empty'] },
    reviewPolicy: { riskLevel: 'medium', independentReview: true, humanApprovalRequired: false },
    defaultBudget: { maxCalls: 8, maxCloudCalls: 3 },
  }),
  makeAgent({
    id: 'scientific-reviewer',
    name: 'Scientific reviewer',
    role: 'Independently identify unsupported claims, omissions, and inconsistencies.',
    instructions: 'Critically audit drafts against source files and computation logs. Flag unsupported claims, mismatched numbers, omitted limitations, and statistical errors with exact quotes.',
    capabilities: ['review', 'verification'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'read_skill_resource'],
    skills: ['reviewer-response', 'cite-check', 'nih-grant-check'],
    ioContract: { inputs: ['draft', 'sources'], outputs: ['review-report'], validationChecks: ['non-empty'] },
    reviewPolicy: { riskLevel: 'medium', independentReview: false, humanApprovalRequired: false },
    defaultBudget: { maxCalls: 4, maxCloudCalls: 1 },
  }),
  makeAgent({
    id: 'regulatory-documentation',
    name: 'Regulatory documentation specialist',
    role: 'Check clinical and IRB documents against current source requirements; flag human approval points.',
    instructions: 'Verify clinical protocols, consents, and regulatory packets against supplied institutional checklists and regulations. Never claim legal or IRB approval; always highlight human sign-off gates.',
    capabilities: ['regulatory', 'review', 'documents'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'list_templates', 'populate_template', 'edit_word_document', 'read_skill_resource'],
    skills: ['irb-consent'],
    ioContract: { inputs: ['document', 'requirements'], outputs: ['compliance-check', 'docx'], validationChecks: ['non-empty', 'no-unresolved-placeholders'] },
    reviewPolicy: { riskLevel: 'critical', independentReview: true, humanApprovalRequired: true, approvalReason: 'Regulatory and IRB submissions require formal human regulatory review and approval.' },
    defaultBudget: { maxCalls: 6, maxCloudCalls: 2 },
  }),
  makeAgent({
    id: 'grant-compliance',
    name: 'Grant compliance reviewer',
    role: 'Check grant materials against the supplied NOFO and current agency instructions.',
    instructions: 'Audit grant applications strictly against the supplied NOFO/checklist. Never invent agency policy penalties or rules that are not present in supplied sources.',
    capabilities: ['review', 'compliance'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'read_skill_resource'],
    skills: ['nih-grant-check'],
    ioContract: { inputs: ['grant-draft', 'checklist'], outputs: ['compliance-findings'], validationChecks: ['non-empty'] },
    reviewPolicy: { riskLevel: 'high', independentReview: true, humanApprovalRequired: true, approvalReason: 'Grant submission compliance requires principal investigator verification.' },
    defaultBudget: { maxCalls: 6, maxCloudCalls: 2 },
  }),
  makeAgent({
    id: 'document-specialist',
    name: 'Document specialist',
    role: 'Populate and validate user-authorized document templates while preserving formatting.',
    instructions: 'Use immutable library templates and targeted formatting-preserving Word edits. Never overwrite source templates and verify zero unresolved placeholders remain.',
    capabilities: ['documents', 'templates'],
    preferredTier: 'local-small',
    allowedTools: ['list_files', 'read_file', 'search_files', 'list_templates', 'populate_template', 'create_word_document', 'edit_word_document', 'edit_word_structure', 'read_skill_resource'],
    skills: ['docx', 'irb-consent'],
    ioContract: { inputs: ['template', 'field-values'], outputs: ['docx'], validationChecks: ['non-empty', 'no-unresolved-placeholders'] },
    reviewPolicy: { riskLevel: 'medium', independentReview: false, humanApprovalRequired: false },
    defaultBudget: { maxCalls: 6, maxCloudCalls: 1 },
  }),
  makeAgent({
    id: 'presentation-specialist',
    name: 'Presentation specialist',
    role: 'Create an evidence-linked storyboard, deck, notes, and review outputs.',
    instructions: 'Structure clear visual presentations grounded in supplied evidence. Avoid unreplaced placeholders and validate finished slides against deck checks.',
    capabilities: ['presentations', 'documents'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'write_file', 'edit_file', 'run_command', 'read_skill_resource'],
    skills: ['deck-prep'],
    permissions: { minimumLevel: 'figures', requiresCommandExecution: true },
    ioContract: { inputs: ['source-material', 'template'], outputs: ['storyboard', 'pptx'], validationChecks: ['non-empty', 'no-unresolved-placeholders'] },
    reviewPolicy: { riskLevel: 'low', independentReview: false, humanApprovalRequired: false },
    defaultBudget: { maxCalls: 8, maxCloudCalls: 2 },
  }),
  makeAgent({
    id: 'educator',
    name: 'Educator',
    role: 'Create accessible, objective-aligned instructional materials.',
    instructions: 'Develop accurate, clearly scaffolded university physiology lectures, syllabi, lesson plans, and study guides aligned to stated learning objectives and accessibility standards.',
    capabilities: ['education', 'writing', 'documents'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'list_templates', 'populate_template', 'create_word_document', 'edit_word_document', 'edit_word_structure'],
    skills: [],
    ioContract: { inputs: ['learning-objectives', 'course-material'], outputs: ['instructional-material'], validationChecks: ['non-empty'] },
    reviewPolicy: { riskLevel: 'low', independentReview: false, humanApprovalRequired: false },
    defaultBudget: { maxCalls: 6, maxCloudCalls: 2 },
  }),
  makeAgent({
    id: 'assessment-specialist',
    name: 'Assessment specialist',
    role: 'Develop aligned assessments and rubrics; keep consequential grading under instructor review.',
    instructions: 'Create objective-aligned exams, question banks, rubrics, and grading suggestions. Protect student data locally and require instructor review before any consequential grade is finalized.',
    capabilities: ['education', 'assessment'],
    preferredTier: 'local-strong',
    allowedTools: ['list_files', 'read_file', 'search_files', 'list_templates', 'populate_template', 'create_word_document', 'edit_word_document'],
    skills: [],
    ioContract: { inputs: ['objectives', 'rubric'], outputs: ['assessment', 'rubric'], validationChecks: ['non-empty'] },
    reviewPolicy: { riskLevel: 'high', independentReview: true, humanApprovalRequired: true, approvalReason: 'Consequential student grading and exams require instructor review and approval.' },
    defaultBudget: { maxCalls: 6, maxCloudCalls: 1 },
  }),
  makeAgent({
    id: 'quality-reviewer',
    name: 'Quality assurance reviewer',
    role: 'Independently check artifacts, source facts, and validation evidence.',
    instructions: 'Perform independent quality verification on outputs and artifacts without assuming model prose proves success. Verify numbers, files, placeholders, and provenance.',
    capabilities: ['review', 'verification'],
    preferredTier: 'local-small',
    allowedTools: ['list_files', 'read_file', 'search_files', 'read_skill_resource'],
    skills: ['lgtm'],
    ioContract: { inputs: ['artifact', 'criteria'], outputs: ['qa-verdict'], validationChecks: ['non-empty'] },
    reviewPolicy: { riskLevel: 'low', independentReview: false, humanApprovalRequired: false },
    defaultBudget: { maxCalls: 4, maxCloudCalls: 1 },
  }),
])

const BY_ID = new Map(AGENTS.map(agent => [agent.id, agent]))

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
  const base = BY_ID.get(id) || BY_ID.get('orchestrator')
  const globalOverride = overrides?.[base.id]
  const projectOverride = project?.agentOverrides?.[base.id]
  if (!globalOverride && !projectOverride) return base
  return mergeAgent(base, globalOverride, projectOverride)
}

function listAgents({ overrides = null, project = null } = {}) {
  const baseList = AGENTS.map(agent => getAgent(agent.id, { overrides, project }))
  if (Array.isArray(project?.agents) && project.agents.length) {
    const allowed = new Set(project.agents)
    return baseList.filter(a => allowed.has(a.id))
  }
  return baseList
}

function agentForSkill(skill, opts = {}) {
  const name = String(skill?.name || '').toLowerCase()
  if (/irb|consent/.test(name)) return getAgent('regulatory-documentation', opts)
  if (/nih|grant/.test(name)) return getAgent('grant-compliance', opts)
  if (/deck|slide|presentation/.test(name)) return getAgent('presentation-specialist', opts)
  if (/manuscript|writing/.test(name)) return getAgent('scientific-writer', opts)
  if (/cite|review|lgtm/.test(name)) return getAgent('scientific-reviewer', opts)
  if (/respirometry|analysis|data/.test(name)) return getAgent('data-scientist', opts)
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
    if (!BY_ID.has(agentId)) throw new Error(`Unknown agent id: ${agentId}`)
    const current = this.readOverrides()
    const next = { ...current, [agentId]: { ...(current[agentId] || {}), ...sanitizeAgentPatch(patch) } }
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.${randomUUID()}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { flag: 'wx' })
    try { fs.renameSync(tmp, this.file) } finally { try { fs.unlinkSync(tmp) } catch {} }
    return getAgent(agentId, { overrides: next })
  }
  resetOverride(agentId) {
    const current = this.readOverrides()
    delete current[agentId]
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.${randomUUID()}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(current, null, 2), { flag: 'wx' })
    try { fs.renameSync(tmp, this.file) } finally { try { fs.unlinkSync(tmp) } catch {} }
    return getAgent(agentId, { overrides: current })
  }
  list(project = null) { return listAgents({ overrides: this.readOverrides(), project }) }
  get(id, project = null) { return getAgent(id, { overrides: this.readOverrides(), project }) }
}

module.exports = {
  AGENTS,
  getAgent,
  listAgents,
  agentForSkill,
  buildAgentSystemPrompt,
  validateAgentOutput,
  sanitizeAgentPatch,
  AgentRegistry,
}
