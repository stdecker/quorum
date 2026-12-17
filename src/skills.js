const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { unzipSync } = require('fflate')

const MAX_FILES = 2000
const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_TOTAL_BYTES = 80 * 1024 * 1024
const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__'])
const DEPENDENCY_FILES = /(^|\/)(requirements[^/]*|pyproject\.toml|package\.json|package-lock\.json|uv\.lock|renv\.lock|environment\.ya?ml|Gemfile|Cargo\.toml)$/i
const SCRIPT_FILE = /\.(py|r|R|js|mjs|cjs|sh|ps1|bat|cmd|pl|rb)$/i
const RISK_PATTERNS = [
  ['shell', /\b(?:child_process|execFile|execSync|subprocess|os\.system|shell=True|powershell(?:\.exe)?|cmd\.exe)\b/i],
  ['network', /\b(?:https?:\/\/|requests\.|urllib\.|fetch\(|curl\s|wget\s|socket\.)/i],
  ['destructive file operation', /\b(?:rm\s+-rf|Remove-Item\s+-Recurse|rmtree\(|unlink\(|shutil\.rmtree|format\s+[A-Z]:)/i],
  ['dynamic code execution', /\b(?:eval\(|exec\(|Invoke-Expression|from\s+pickle\s+import|pickle\.loads?\()/i],
]
const ROUTING_STOPWORDS = new Set('a an and are as at be build can create do for from get has have how i in into is it its make me my of on or please read review that the them this to use want what when with write'.split(' '))

function scalar(value) {
  const v = value.trim()
  if (/^(true|false)$/i.test(v)) return v.toLowerCase() === 'true'
  if (/^(null|~)$/i.test(v)) return null
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1)
  return v.replace(/\s+#.*$/, '')
}

// Parse the small, non-executable YAML subset used by Agent Skills frontmatter.
function parseSkill(markdown) {
  const clean = String(markdown).replace(/^\uFEFF/, '')
  const match = clean.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/)
  if (!match) throw new Error('SKILL.md needs YAML frontmatter delimited by --- lines')
  const lines = match[1].split(/\r?\n/), metadata = {}
  for (let i = 0; i < lines.length; i++) {
    const row = lines[i].match(/^([A-Za-z0-9_-]+):(?:\s*(.*))?$/)
    if (!row) continue
    const key = row[1], value = row[2] || ''
    if (/^[|>][+-]?$/.test(value.trim())) {
      const block = []
      for (let j = i + 1; j < lines.length && (!lines[j].trim() || /^\s+/.test(lines[j])); j++) {
        block.push(lines[j].trim() ? lines[j].replace(/^\s+/, '') : '')
        i = j
      }
      metadata[key] = value.trim().startsWith('>') ? block.join(' ').replace(/\s+/g, ' ').trim() : block.join('\n').replace(/\n+$/, '')
    } else if (value) metadata[key] = scalar(value)
    else {
      const list = []
      for (let j = i + 1; j < lines.length && /^\s+-\s+/.test(lines[j]); j++) list.push(scalar(lines[j].replace(/^\s+-\s+/, '')))
      if (list.length) { metadata[key] = list; i += list.length }
      else metadata[key] = ''
    }
  }
  if (typeof metadata.name !== 'string' || !metadata.name.trim()) throw new Error('SKILL.md frontmatter must define name')
  if (typeof metadata.description !== 'string' || !metadata.description.trim()) throw new Error('SKILL.md frontmatter must define description')
  return { metadata, instructions: clean.slice(match[0].length).trim() }
}

function suggestSkills(skills, request, limit = 1) {
  const words = new Set(String(request || '').toLowerCase().match(/[a-z0-9][a-z0-9._-]{2,}/g)?.filter(w => !ROUTING_STOPWORDS.has(w)) || [])
  if (!words.size) return []
  const ranked = skills.filter(s => s.enabled !== false).map(skill => {
    const nameWords = new Set(skill.name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean))
    const descriptionWords = new Set(String(skill.description || '').toLowerCase().match(/[a-z0-9][a-z0-9._-]{2,}/g)?.filter(w => !ROUTING_STOPWORDS.has(w)) || [])
    const nameHits = [...words].filter(w => nameWords.has(w)), descriptionHits = [...words].filter(w => descriptionWords.has(w))
    return { skill, score: nameHits.length * 3 + descriptionHits.length, hits: [...new Set([...nameHits, ...descriptionHits])] }
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score)
  if (!ranked.length || ranked[0].score < 2) return []
  const floor = Math.max(2, ranked[0].score * 0.55)
  return ranked.filter(x => x.score >= floor).slice(0, Math.max(1, Math.min(3, limit))).map(x => ({ ...x, reason: `matched request terms: ${x.hits.slice(0, 5).join(', ')}` }))
}

function relevantSkillResources(skill, request, limit = 3) {
  const files = (skill.files || []).filter(f => /^(references|templates|assets|scripts)\//i.test(f) && !/\.(png|jpe?g|gif|webp|pdf|pptx?|xlsx?|docx?)$/i.test(f))
  const words = [...new Set(String(request || '').toLowerCase().match(/[a-z0-9][a-z0-9._-]{2,}/g) || [])]
  const listed = new Set()
  const instructions = String(skill.instructions || '')
  const refPattern = /(?:`|\]\()((?:references|templates|assets|scripts)\/[A-Za-z0-9_./-]+)(?:`|\))/g
  for (const match of instructions.matchAll(refPattern)) if (files.includes(match[1])) listed.add(match[1])
  const ranked = files.map(file => {
    const pathWords = file.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
    const hits = words.filter(word => pathWords.some(part => part === word || part.startsWith(word) || word.startsWith(part)))
    const isScript = /^scripts?\//i.test(file)
    const asksForTools = /\b(run|execute|script|calculate|validate|generate|build|render|analy[sz]e|analysis)\b/i.test(request || '')
    const score = hits.length * 3 + (listed.has(file) ? 3 : 0) + (/^templates?\//i.test(file) && /template/i.test(request || '') ? 5 : 0) - (isScript && !asksForTools ? 2 : 0)
    return { path: file, score }
  }).filter(x => listed.has(x.path) || x.score > 0).sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
  // Directly referenced files have priority, but text is still loaded only up to the caller's budget.
  for (const file of [...listed]) if (!ranked.some(x => x.path === file)) ranked.push({ path: file, score: 3 })
  return ranked.slice(0, Math.max(0, Math.min(5, limit))).map(x => x.path)
}

function buildSkillContext(skill, { request = '', readResource, maxChars = 8000, maxResources = 3 } = {}) {
  if (!skill || typeof readResource !== 'function') return { text: '', resources: [], chars: 0 }
  const instructions = String(skill.instructions || '').trim()
  const paths = relevantSkillResources(skill, request, maxResources)
  const resourceReserve = paths.length ? Math.min(Math.floor(maxChars * 0.4), paths.length * 1200 + 100) : 0
  const heading = `# Skill: ${skill.name}\n`
  const omission = '\n\n[Middle of skill instructions omitted to fit the context budget.]\n\n'
  const instructionBudget = Math.max(0, maxChars - heading.length - resourceReserve)
  const instructionsTruncated = instructions.length > instructionBudget
  const keptBudget = Math.max(0, instructionBudget - (instructionsTruncated ? omission.length : 0))
  const clipped = instructionsTruncated
    ? `${instructions.slice(0, Math.ceil(keptBudget * 0.68))}${omission}${instructions.slice(-Math.floor(keptBudget * 0.32))}`
    : instructions
  const sections = [`${heading}${clipped}`]
  let remaining = Math.max(0, maxChars - sections[0].length)
  const resources = []
  for (const file of paths) {
    if (remaining < 256) break
    try {
      const body = String(readResource(file))
      const header = `## Skill resource: ${file}`
      const truncationLabel = ' (truncated)'
      const allowance = Math.max(0, remaining - header.length - truncationLabel.length - 2)
      if (allowance < 128) break
      const content = body.slice(0, allowance)
      const truncated = content.length < body.length
      resources.push({ path: file, text: content, truncated })
      const section = `${header}${truncated ? ' (truncated)' : ''}\n${content}`
      sections.push(section)
      remaining -= section.length + 2
    } catch {}
  }
  const assembled = sections.filter(Boolean).join('\n\n')
  if (assembled.length > maxChars && resources.length) resources.at(-1).truncated = true
  const text = assembled.slice(0, Math.max(0, maxChars))
  return { text, resources: resources.map(({ path, truncated }) => ({ path, truncated })), chars: text.length, instructionsTruncated }
}

function safeRealpath(target) {
  try { return fs.realpathSync(target) } catch { return path.resolve(target) }
}

function stageSkillWorkspace(skill, { baseDir = os.tmpdir() } = {}) {
  if (!skill?.path || !Array.isArray(skill.files)) throw new Error('A discovered skill is required')
  const sourceRoot = safeRealpath(skill.path)
  fs.mkdirSync(baseDir, { recursive: true })
  const dir = fs.mkdtempSync(path.join(baseDir, 'quorum-skill-stage-'))
  let total = 0
  try {
    for (const rel of skill.files) {
      const safe = safeRelative(rel), source = path.resolve(sourceRoot, ...safe.split('/'))
      if (!within(sourceRoot, source) || !fs.existsSync(source)) continue
      const actual = safeRealpath(source)
      if (!within(sourceRoot, actual) || !fs.statSync(actual).isFile()) throw new Error(`Skill file escapes its source directory: ${safe}`)
      const stat = fs.statSync(actual)
      if (stat.size > MAX_FILE_BYTES || total + stat.size > MAX_TOTAL_BYTES) throw new Error('Skill staging exceeds its size limit')
      total += stat.size
      const target = path.resolve(dir, ...safe.split('/'))
      if (!within(dir, target)) throw new Error(`Unsafe skill path: ${safe}`)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, fs.readFileSync(actual), { flag: 'wx' })
    }
    return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) }
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw error
  }
}

function skillCompatibility(skill) {
  const files = skill.files || []
  return {
    claude: 'instructions injected; selected skill files are staged in a temporary provider-readable directory; script use still requires chat permissions',
    ollama: 'instructions injected; selected references are available through a bounded Quorum read tool and staged files are available under workspace permissions',
    gemini: 'instructions injected; selected skill files are staged as an additional directory when project folder access is enabled; CLI permission mode limits execution',
    codex: 'instructions injected; selected skill files are staged as an additional directory when project folder access is enabled; Codex workspace-write command scope is broader than runtime allowlists',
    hasScripts: files.some(file => /(^|\/)scripts?\//i.test(file)),
    dependencies: (skill.dependencies || []).slice(),
  }
}

function safeRelative(input) {
  const name = String(input || '').replace(/\\/g, '/')
  if (!name || name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.includes('\0')) throw new Error(`Unsafe skill path: ${input}`)
  const parts = name.split('/').filter(Boolean)
  if (!parts.length || parts.some(p => p === '.' || p === '..' || p.includes(':'))) throw new Error(`Unsafe skill path: ${input}`)
  return parts.join('/')
}
const hash = data => crypto.createHash('sha256').update(data).digest('hex')
const slug = value => String(value).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'skill'
const within = (base, target) => { const rel = path.relative(base, target); return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel)) }

function scanSkillDirectory(dir) {
  const root = fs.realpathSync(dir), file = path.join(root, 'SKILL.md')
  if (!fs.existsSync(file) || !fs.lstatSync(file).isFile()) throw new Error(`No regular SKILL.md in ${dir}`)
  const raw = fs.readFileSync(file, 'utf8')
  const parsed = parseSkill(raw)
  const files = [], warnings = [], dependencies = []
  let total = 0
  const visit = (folder, rel = '', depth = 0) => {
    if (depth > 20) throw new Error('Skill directory nesting exceeds the limit')
    for (const entry of fs.readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (SKIP_DIRS.has(entry.name)) continue
      const abs = path.join(folder, entry.name), relative = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) throw new Error(`Skill contains a symbolic link (${relative}); resolve it before import`)
      if (entry.isDirectory()) { visit(abs, relative, depth + 1); continue }
      if (!entry.isFile()) continue
      const stat = fs.statSync(abs)
      total += stat.size
      if (stat.size > MAX_FILE_BYTES || total > MAX_TOTAL_BYTES || files.length >= MAX_FILES) throw new Error('Skill files exceed import size or count limits')
      files.push(relative)
      if (DEPENDENCY_FILES.test(relative)) dependencies.push(relative)
      if (SCRIPT_FILE.test(relative)) {
        const sample = fs.readFileSync(abs).subarray(0, Math.min(stat.size, 256 * 1024)).toString('utf8')
        for (const [kind, pattern] of RISK_PATTERNS) if (pattern.test(sample)) warnings.push(`${relative} contains ${kind} operations; review before enabling or running it`)
      }
    }
  }
  visit(root)
  if (!files.includes('SKILL.md')) throw new Error('Skill entry point was not found')
  return { root, file, metadata: parsed.metadata, instructions: parsed.instructions, files: files.sort(), dependencies: [...new Set(dependencies)].sort(), warnings: [...new Set(warnings)], totalBytes: total }
}

function scanSkillPaths(files, skillPath = '') {
  const normalized = new Map()
  for (const [name, bytes] of files) normalized.set(safeRelative(name), Buffer.from(bytes))
  const entries = [...normalized.keys()].filter(name => /(^|\/)SKILL\.md$/i.test(name))
  let selected
  if (skillPath) {
    const folder = safeRelative(skillPath).replace(/\/SKILL\.md$/i, '')
    selected = entries.find(name => name === `${folder}/SKILL.md` || name === 'SKILL.md' && !folder)
    if (!selected) throw new Error(`No SKILL.md at ${folder || '.'}`)
  } else {
    if (entries.length !== 1) throw new Error(entries.length ? 'Archive or repository contains multiple skills; choose a skill path' : 'No SKILL.md was found')
    selected = entries[0]
  }
  const prefix = selected.slice(0, -'SKILL.md'.length)
  return [...normalized].filter(([name]) => name.startsWith(prefix)).map(([name, bytes]) => [name.slice(prefix.length), bytes])
}

class SkillManager {
  constructor(userDataDir) {
    this.root = path.join(userDataDir, 'skills')
    this.library = path.join(this.root, 'library')
    this.registryFile = path.join(this.root, 'registry.json')
    fs.mkdirSync(this.library, { recursive: true })
  }

  registry() {
    try { const value = JSON.parse(fs.readFileSync(this.registryFile, 'utf8')); return value && typeof value === 'object' ? value : {} }
    catch (e) { if (e.code === 'ENOENT' || e instanceof SyntaxError) return {}; throw e }
  }

  saveRegistry(value) {
    const temp = `${this.registryFile}.${crypto.randomUUID()}.tmp`
    fs.writeFileSync(temp, JSON.stringify(value, null, 2), { flag: 'wx' })
    try { fs.renameSync(temp, this.registryFile) } catch (e) { try { fs.unlinkSync(temp) } catch {}; throw e }
  }

  listManaged() {
    const registry = this.registry()
    return Object.values(registry).map(item => {
      const version = item.versions.find(v => v.version === item.currentVersion)
      return { id: item.id, name: item.name, dir: item.id, description: item.description, license: item.license || '', source: item.source, version: item.currentVersion, enabled: !!version?.enabled, reviewed: !!version?.reviewed, managed: true, dependencies: item.dependencies || [], files: item.files || [] }
    }).sort((a, b) => a.name.localeCompare(b.name))
  }

  inspect(id) {
    const registry = this.registry(), item = registry[id]
    if (!item) throw new Error('Skill not found')
    const version = item.versions.find(v => v.version === item.currentVersion)
    const dir = path.join(this.library, id, item.currentVersion)
    const scanned = scanSkillDirectory(dir)
    const inspection = { ...this.listManaged().find(x => x.id === id), metadata: scanned.metadata, files: scanned.files, dependencies: scanned.dependencies, warnings: scanned.warnings, totalBytes: scanned.totalBytes, versions: item.versions.map(v => ({ version: v.version, installedAt: v.installedAt, reviewed: v.reviewed, enabled: v.enabled })), sourceCommit: version.sourceCommit || null }
    inspection.compatibility = skillCompatibility(inspection)
    return inspection
  }

  loadInstructions(id) {
    const registry = this.registry(), item = registry[id]
    if (!item) return ''
    const version = item.versions.find(v => v.version === item.currentVersion)
    if (!version?.enabled || !version.reviewed) return ''
    return parseSkill(fs.readFileSync(path.join(this.library, id, item.currentVersion, 'SKILL.md'), 'utf8')).instructions
  }

  readResource(id, relative) {
    const registry = this.registry(), item = registry[id]
    if (!item) throw new Error('Skill not found')
    const version = item.versions.find(v => v.version === item.currentVersion)
    if (!version?.enabled || !version.reviewed) throw new Error('Skill is not reviewed and enabled')
    return this.previewResource(id, relative)
  }

  previewResource(id, relative) {
    const registry = this.registry(), item = registry[id]
    if (!item) throw new Error('Skill not found')
    const safe = safeRelative(relative), root = fs.realpathSync(path.join(this.library, id, item.currentVersion))
    const file = path.resolve(root, ...safe.split('/'))
    if (!within(root, file) || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error('Skill resource not found')
    const actual = fs.realpathSync(file)
    if (!within(root, actual)) throw new Error('Skill resource resolves outside its folder')
    const stat = fs.statSync(actual)
    if (stat.size > 512 * 1024) throw new Error('Skill resource exceeds the 512 KB read limit')
    return fs.readFileSync(actual, 'utf8')
  }

  importDirectory(sourceDir, { source = `local:${path.resolve(sourceDir)}`, sourceCommit = null, skillPath = '' } = {}) {
    const base = fs.realpathSync(sourceDir)
    const skillDir = skillPath ? path.resolve(base, ...safeRelative(skillPath).split('/')) : base
    if (!within(base, skillDir)) throw new Error('Selected skill folder is outside the import source')
    const inspected = scanSkillDirectory(skillDir)
    const files = inspected.files.map(rel => {
      const file = path.join(inspected.root, ...rel.split('/'))
      if (!within(inspected.root, fs.realpathSync(file))) throw new Error(`Skill path changed during import: ${rel}`)
      return [rel, fs.readFileSync(file)]
    })
    return this.installFiles(files, { source, sourceCommit, metadata: inspected.metadata })
  }

  importZip(zipPath, { sourceCommit = null, skillPath = '', sourceKey } = {}) {
    const stat = fs.statSync(zipPath)
    if (!stat.isFile() || stat.size > 50 * 1024 * 1024) throw new Error('ZIP must be a file no larger than 50 MB')
    const data = fs.readFileSync(zipPath)
    let count = 0, total = 0
    const files = unzipSync(data, { filter: item => {
      if (item.name.endsWith('/')) return false
      safeRelative(item.name)
      count++; total += item.originalSize
      if (count > MAX_FILES || item.originalSize > MAX_FILE_BYTES || total > MAX_TOTAL_BYTES) throw new Error('ZIP contents exceed skill import limits')
      return true
    } })
    const selected = scanSkillPaths(Object.entries(files), skillPath)
    const source = sourceKey || `zip:${path.basename(zipPath)}`
    return this.installFiles(selected, { source, sourceCommit, sourceKey: source, metadata: parseSkill(selected.find(([n]) => n === 'SKILL.md')[1].toString('utf8')).metadata })
  }

  importGitHub(repository, { ref = '', skillPath = '', cloneUrl = '' } = {}) {
    const match = String(repository).match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/)
    if (!match) throw new Error('Give a GitHub repository as owner/name; use ref and skillPath options to select a version or skill')
    const [, owner, repo] = match
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-skill-'))
    const clone = path.join(temp, 'repo')
    try {
      const url = cloneUrl || `https://github.com/${owner}/${repo}.git`
      const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
      // Ask gh for a token only when cloning GitHub. Keep credentials out of the
      // command line and let public repositories continue to work without gh auth.
      if (!cloneUrl && /^https:\/\/github\.com\//i.test(url)) {
        try {
          const token = execFileSync('gh', ['auth', 'token', '--hostname', 'github.com'], { encoding: 'utf8', windowsHide: true, timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
          if (token) {
            gitEnv.GIT_CONFIG_COUNT = '1'
            gitEnv.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraheader'
            gitEnv.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`
          }
        } catch { /* anonymous access remains available for public repositories */ }
      }
      const args = ['clone', '--quiet', '--depth', '1', '--no-checkout']
      if (ref) args.push('--branch', ref)
      args.push('--', url, clone)
      execFileSync('git', args, { windowsHide: true, timeout: 120_000, maxBuffer: 8 * 1024 * 1024, env: gitEnv })
      const commit = execFileSync('git', ['-C', clone, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim()
      const rows = execFileSync('git', ['-C', clone, 'ls-tree', '-rz', '-l', 'HEAD'], { encoding: 'buffer', windowsHide: true, maxBuffer: 16 * 1024 * 1024 }).toString('utf8').split('\0').filter(Boolean)
      const tree = []
      for (const row of rows) {
        const tab = row.indexOf('\t'), fields = row.slice(0, tab).split(/\s+/), file = safeRelative(row.slice(tab + 1))
        if (fields[0] === '120000') throw new Error(`Repository contains a symbolic link (${file}); import it manually after review`)
        if (fields[1] !== 'blob') continue
        tree.push([file, fields[2]])
      }
      const skillEntries = tree.filter(([file]) => /(^|\/)SKILL\.md$/i.test(file)).map(([file]) => file)
      let selected
      if (skillPath) {
        const wanted = `${safeRelative(skillPath).replace(/\/SKILL\.md$/i, '')}/SKILL.md`.replace(/^\.\//, '')
        selected = skillEntries.find(f => f === wanted || !skillPath && f === 'SKILL.md')
        if (!selected) throw new Error(`No SKILL.md at ${skillPath}`)
      } else {
        if (skillEntries.length !== 1) throw new Error(skillEntries.length ? 'Repository contains multiple skills; specify skillPath' : 'Repository does not contain a SKILL.md')
        selected = skillEntries[0]
      }
      const prefix = selected.slice(0, -'SKILL.md'.length)
      const chosen = tree.filter(([file]) => file.startsWith(prefix))
      if (chosen.length > MAX_FILES) throw new Error('Skill contains too many files')
      let total = 0
      const content = chosen.map(([file, blob]) => {
        const bytes = execFileSync('git', ['-C', clone, 'show', `${commit}:${file}`], { encoding: 'buffer', windowsHide: true, maxBuffer: MAX_FILE_BYTES + 1 })
        total += bytes.length
        if (bytes.length > MAX_FILE_BYTES || total > MAX_TOTAL_BYTES) throw new Error('Skill files exceed import size limits')
        return [file.slice(prefix.length), bytes]
      })
      const metadata = parseSkill(content.find(([file]) => file === 'SKILL.md')[1].toString('utf8')).metadata
      return this.installFiles(content, {
        source: `github:${owner}/${repo}`,
        sourceCommit: commit,
        sourceKey: `${owner}/${repo}/${prefix}`,
        sourceRepo: `${owner}/${repo}`,
        sourceSkillPath: prefix.replace(/\/$/, ''),
        sourceRef: ref || '',
        metadata,
      })
    } finally { fs.rmSync(temp, { recursive: true, force: true }) }
  }

  installFiles(files, { source, sourceCommit = null, sourceKey = source, sourceRepo = null, sourceSkillPath = '', sourceRef = '', metadata }) {
    if (!Array.isArray(files) || !files.length) throw new Error('Skill has no files')
    const safeName = slug(metadata.name), id = `${safeName}-${hash(sourceKey).slice(0, 8)}`
    const normalized = new Map()
    let total = 0
    for (const [input, bytesLike] of files) {
      const name = safeRelative(input), bytes = Buffer.from(bytesLike)
      if (normalized.has(name)) throw new Error(`Duplicate skill path: ${name}`)
      total += bytes.length
      if (bytes.length > MAX_FILE_BYTES || total > MAX_TOTAL_BYTES || normalized.size >= MAX_FILES) throw new Error('Skill files exceed import size or count limits')
      normalized.set(name, bytes)
    }
    if (!normalized.has('SKILL.md')) throw new Error('Selected directory has no SKILL.md at its root')
    parseSkill(normalized.get('SKILL.md').toString('utf8'))
    const contentHash = crypto.createHash('sha256')
    for (const [name, bytes] of [...normalized].sort(([a], [b]) => a.localeCompare(b))) contentHash.update(Buffer.from(`${name}\0`)).update(bytes)
    const version = sourceCommit || contentHash.digest('hex')
    const registry = this.registry(), old = registry[id] || { id, name: metadata.name, description: metadata.description, source, dependencies: [], versions: [], currentVersion: null }
    if (old.versions.some(v => v.version === version)) return { id, name: old.name, version, existing: true, enabled: false }
    const temp = path.join(this.library, id, `.import-${crypto.randomUUID()}`)
    const dest = path.join(this.library, id, version)
    fs.mkdirSync(temp, { recursive: true })
    try {
      for (const [name, bytes] of normalized) {
        const file = path.resolve(temp, ...name.split('/'))
        if (!within(temp, file)) throw new Error(`Unsafe skill path: ${name}`)
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, bytes, { flag: 'wx' })
      }
      if (fs.existsSync(dest)) throw new Error('Skill version directory already exists')
      fs.renameSync(temp, dest)
    } catch (e) { fs.rmSync(temp, { recursive: true, force: true }); throw e }
    const skillMeta = parseSkill(fs.readFileSync(path.join(dest, 'SKILL.md'), 'utf8')).metadata
    old.name = skillMeta.name; old.description = skillMeta.description; old.license = skillMeta.license || ''; old.source = source; old.files = [...normalized.keys()].sort(); old.dependencies = old.files.filter(file => DEPENDENCY_FILES.test(file))
    if (sourceRepo) old.sourceRepo = sourceRepo
    if (sourceRepo !== null) old.sourceSkillPath = sourceSkillPath
    if (sourceRef !== undefined) old.sourceRef = sourceRef
    old.versions.push({ version, sourceCommit, path: path.relative(this.root, dest), installedAt: Date.now(), reviewed: false, enabled: false })
    old.currentVersion = version
    registry[id] = old
    try { this.saveRegistry(registry) } catch (e) { fs.rmSync(dest, { recursive: true, force: true }); throw e }
    return { id, name: old.name, description: old.description, source, version, sourceCommit, files: normalized.size, reviewed: false, enabled: false }
  }

  setReviewed(id, version, reviewed) {
    const registry = this.registry(), item = registry[id], target = item?.versions.find(v => v.version === version)
    if (!target || item.currentVersion !== version) throw new Error('Current skill version not found')
    target.reviewed = !!reviewed
    target.reviewedAt = reviewed ? Date.now() : null
    if (!reviewed) target.enabled = false
    this.saveRegistry(registry)
    return this.inspect(id)
  }

  setEnabled(id, enabled) {
    const registry = this.registry(), item = registry[id], target = item?.versions.find(v => v.version === item.currentVersion)
    if (!target) throw new Error('Skill not found')
    if (enabled && !target.reviewed) throw new Error('Review the skill and its dependencies before enabling it')
    target.enabled = !!enabled
    this.saveRegistry(registry)
    return this.listManaged().find(skill => skill.id === id)
  }

  rollback(id) {
    const registry = this.registry(), item = registry[id]
    const currentIndex = item?.versions.findIndex(v => v.version === item.currentVersion) ?? -1
    if (!item || currentIndex <= 0) throw new Error('No previous skill version is available')
    const previous = item.versions[currentIndex - 1]
    item.currentVersion = previous.version
    this.saveRegistry(registry)
    return this.listManaged().find(skill => skill.id === id)
  }

  readGhToken() {
    try {
      return execFileSync('gh', ['auth', 'token', '--hostname', 'github.com'], { encoding: 'utf8', windowsHide: true, timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    } catch { return '' }
  }

  async ghGetJson(apiPath, { fetchImpl = fetch, token = null } = {}) {
    const auth = token !== null ? token : this.readGhToken()
    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Quorum',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
    }
    const res = await fetchImpl(`https://api.github.com${apiPath}`, { headers, signal: AbortSignal.timeout(20_000) })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`GitHub API ${res.status}: ${text.slice(0, 200)}`)
    }
    return res.json()
  }

  async mapWithConcurrency(items, limit, worker) {
    const out = new Array(items.length)
    let next = 0
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const idx = next++
        out[idx] = await worker(items[idx], idx)
      }
    })
    await Promise.all(runners)
    return out
  }

  // Read-only discovery of SKILL.md entries across the user's (or specified owner's) GitHub repos.
  async discoverGitHubSkills({ owner = '', maxRepos = 35, fetchImpl = fetch, token = null } = {}) {
    const auth = token !== null ? token : this.readGhToken()
    const cleanOwner = String(owner || '').trim()
    if (!cleanOwner && !auth) {
      throw new Error('Sign in with GitHub CLI ("gh auth login") or enter a GitHub username to browse skill repositories.')
    }
    const endpoint = cleanOwner
      ? `/users/${encodeURIComponent(cleanOwner)}/repos?per_page=${Math.min(100, maxRepos)}&sort=updated`
      : `/user/repos?per_page=${Math.min(100, maxRepos)}&sort=updated&affiliation=owner,collaborator`
    const repos = await this.ghGetJson(endpoint, { fetchImpl, token: auth })
    if (!Array.isArray(repos)) return []
    const managed = Object.values(this.registry())
    const perRepo = await this.mapWithConcurrency(repos.slice(0, maxRepos), 6, async repo => {
      if (!repo?.full_name || !repo.default_branch) return []
      try {
        const tree = await this.ghGetJson(`/repos/${repo.full_name}/git/trees/${encodeURIComponent(repo.default_branch)}?recursive=1`, { fetchImpl, token: auth })
        const skillFiles = (tree?.tree || []).filter(item => item.type === 'blob' && /(^|\/)SKILL\.md$/i.test(item.path))
        if (!skillFiles.length) return []
        const headSha = tree.sha || null
        return skillFiles.map(sf => {
          const skillPath = sf.path === 'SKILL.md' ? '' : sf.path.replace(/\/SKILL\.md$/i, '')
          const existing = managed.find(m =>
            (m.sourceRepo === repo.full_name || m.source === `github:${repo.full_name}`) &&
            (m.sourceSkillPath || '') === skillPath)
          const currentVer = existing?.versions?.find(v => v.version === existing.currentVersion)
          return {
            repository: repo.full_name,
            private: !!repo.private,
            defaultBranch: repo.default_branch,
            skillPath,
            displayName: skillPath ? `${repo.name}/${skillPath}` : repo.name,
            description: repo.description || '',
            updatedAt: repo.updated_at || null,
            latestTreeSha: headSha,
            installed: !!existing,
            installedId: existing?.id || null,
            installedVersion: currentVer?.version || null,
            installedCommit: currentVer?.sourceCommit || null,
          }
        })
      } catch { return [] /* skip empty or inaccessible repos */ }
    })
    return perRepo.flat()
  }

  // Checks remote HEAD commits for all GitHub-imported managed skills without cloning or executing anything.
  async checkGitHubUpdates({ fetchImpl = fetch, token = null } = {}) {
    const auth = token !== null ? token : this.readGhToken()
    const items = Object.values(this.registry()).filter(m => String(m.source || '').startsWith('github:'))
    return this.mapWithConcurrency(items, 6, async item => {
      const repo = item.sourceRepo || String(item.source).replace(/^github:/, '')
      const current = item.versions.find(v => v.version === item.currentVersion)
      const ref = item.sourceRef || ''
      try {
        const commit = ref
          ? await this.ghGetJson(`/repos/${repo}/commits/${encodeURIComponent(ref)}`, { fetchImpl, token: auth })
          : (await this.ghGetJson(`/repos/${repo}/commits?per_page=1`, { fetchImpl, token: auth }))[0]
        const latestCommit = commit?.sha || null
        return {
          id: item.id,
          name: item.name,
          repository: repo,
          skillPath: item.sourceSkillPath || '',
          ref,
          installedCommit: current?.sourceCommit || null,
          latestCommit,
          latestMessage: commit?.commit?.message?.split('\n')[0] || '',
          latestDate: commit?.commit?.committer?.date || null,
          updateAvailable: !!(latestCommit && current?.sourceCommit && latestCommit !== current.sourceCommit),
          error: null,
        }
      } catch (e) {
        return {
          id: item.id,
          name: item.name,
          repository: repo,
          skillPath: item.sourceSkillPath || '',
          ref,
          installedCommit: current?.sourceCommit || null,
          latestCommit: null,
          updateAvailable: false,
          error: e.message,
        }
      }
    })
  }
}

function discoverLocalSkillDirs(root) {
  if (!root || !fs.existsSync(root)) return []
  const found = [], seen = new Set()
  const visit = (dir, depth = 0) => {
    if (depth > 6) return
    let real
    try { real = fs.realpathSync(dir) } catch { return }
    if (seen.has(real)) return
    seen.add(real)
    const skillFile = path.join(real, 'SKILL.md')
    if (fs.existsSync(skillFile) && fs.statSync(skillFile).isFile()) { found.push(real); return }
    let entries
    try { entries = fs.readdirSync(real, { withFileTypes: true }) } catch { return }
    for (const entry of entries) if (entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name)) visit(path.join(real, entry.name), depth + 1)
  }
  visit(root)
  return found
}

function listRelativeFiles(root) {
  const found = []
  const visit = (dir, rel = '') => {
    if (found.length >= MAX_FILES) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || SKIP_DIRS.has(entry.name)) continue
      const name = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) visit(path.join(dir, entry.name), name)
      else if (entry.isFile()) found.push(name)
    }
  }
  try { visit(root) } catch {}
  return found
}

function listAvailableSkills({ roots = [], builtinRoots = [], manager } = {}) {
  const results = [], seen = new Set()
  const builtinSet = new Set((builtinRoots || []).map(r => safeRealpath(r)))
  for (const root of roots) {
    const isBuiltin = builtinSet.has(safeRealpath(root))
    for (const dir of discoverLocalSkillDirs(root)) {
      try {
        const parsed = parseSkill(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'))
        const id = `${parsed.metadata.name}@${hash(safeRealpath(dir)).slice(0, 8)}`
        if (seen.has(id)) continue
        seen.add(id)
        const files = listRelativeFiles(dir)
        const item = { id, name: parsed.metadata.name, dir: path.basename(dir), description: parsed.metadata.description, path: dir, source: isBuiltin ? 'built-in' : 'local', enabled: true, managed: false, dependencies: files.filter(file => DEPENDENCY_FILES.test(file)), files }
        item.compatibility = skillCompatibility(item)
        results.push(item)
      } catch {}
    }
  }
  if (manager) for (const item of manager.listManaged()) {
    const registry = manager.registry()[item.id], version = registry.versions.find(v => v.version === registry.currentVersion)
    const skill = { ...item, path: path.join(manager.library, item.id, item.version), sourceCommit: version.sourceCommit }
    skill.compatibility = skillCompatibility(skill)
    results.push(skill)
  }
  return results.sort((a, b) => a.name.localeCompare(b.name))
}

module.exports = { SkillManager, parseSkill, scanSkillDirectory, listAvailableSkills, suggestSkills, relevantSkillResources, buildSkillContext, stageSkillWorkspace, skillCompatibility, safeRelative, MAX_FILES, MAX_TOTAL_BYTES }
