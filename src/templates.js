const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { randomUUID } = require('node:crypto')
const { unzipSync, zipSync } = require('fflate')
const { editDocx, extractDocxPlaceholders, verifyDocxPlaceholders, PLACEHOLDER_RE } = require('./docx_edit')

const decodeXml = text => String(text || '').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
  return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e.toLowerCase()]
})
const encodeXml = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

// Replace text across split XML text runs inside a container (supports DrawingML <a:t> for PPTX and SpreadsheetML <t> for XLSX).
function replaceSplitTagRuns(containerXml, tagName, find, replacement) {
  const re = new RegExp(`(<${tagName}\\b[^>]*>)([\\s\\S]*?)(<\\/${tagName}>)`, 'g')
  const nodes = [...containerXml.matchAll(re)].map(m => ({ open: m[1], value: decodeXml(m[2]), close: m[3], start: m.index, end: m.index + m[0].length }))
  const text = nodes.map(n => n.value).join('')
  const at = text.indexOf(find)
  if (at < 0) return { xml: containerXml, count: 0 }
  const end = at + find.length
  let offset = 0, first = -1, last = -1, firstOff = 0, lastOff = 0
  for (let i = 0; i < nodes.length; i++) {
    const next = offset + nodes[i].value.length
    if (first < 0 && at < next) { first = i; firstOff = at - offset }
    if (end <= next) { last = i; lastOff = end - offset; break }
    offset = next
  }
  if (first < 0 || last < 0) return { xml: containerXml, count: 0 }
  if (first === last) nodes[first].value = nodes[first].value.slice(0, firstOff) + replacement + nodes[first].value.slice(lastOff)
  else {
    nodes[first].value = nodes[first].value.slice(0, firstOff) + replacement
    for (let i = first + 1; i < last; i++) nodes[i].value = ''
    nodes[last].value = nodes[last].value.slice(lastOff)
  }
  let output = '', cursor = 0
  for (const n of nodes) {
    output += containerXml.slice(cursor, n.start)
    let open = n.open
    if (tagName === 't' && /^\s|\s$/.test(n.value) && !/\bxml:space=/.test(open)) open = open.replace(/>$/, ' xml:space="preserve">')
    output += open + encodeXml(n.value) + n.close
    cursor = n.end
  }
  return { xml: output + containerXml.slice(cursor), count: 1 }
}

function extractOoxmlPlaceholders(file, ext) {
  const files = unzipSync(fs.readFileSync(file))
  const found = new Map()
  const record = (text, part) => {
    for (const m of text.matchAll(PLACEHOLDER_RE)) {
      const token = m[0], key = m[1]
      const prev = found.get(token) || { token, key, count: 0, parts: [] }
      prev.count++
      if (!prev.parts.includes(part)) prev.parts.push(part)
      found.set(token, prev)
    }
  }
  if (ext === '.pptx') {
    const targets = Object.keys(files).filter(n => /^ppt\/(slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/i.test(n))
    for (const name of targets) {
      const xml = Buffer.from(files[name]).toString('utf8')
      for (const p of xml.matchAll(/<a:p\b[^>]*>[\s\S]*?<\/a:p>/g)) {
        const text = [...p[0].matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map(m => decodeXml(m[1])).join('')
        record(text, name)
      }
    }
  } else if (ext === '.xlsx') {
    const targets = Object.keys(files).filter(n => /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/i.test(n))
    for (const name of targets) {
      const xml = Buffer.from(files[name]).toString('utf8')
      const blockRe = name.endsWith('sharedStrings.xml') ? /<si\b[^>]*>[\s\S]*?<\/si>/g : /<is\b[^>]*>[\s\S]*?<\/is>/g
      for (const b of xml.matchAll(blockRe)) {
        const text = [...b[0].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(m => decodeXml(m[1])).join('')
        record(text, name)
      }
    }
  }
  const items = [...found.values()]
  return { items, tokens: items.map(x => x.token), keys: [...new Set(items.map(x => x.key))] }
}

function populateOoxmlPackage(dest, ext, replacements) {
  const files = unzipSync(fs.readFileSync(dest))
  const counts = Object.fromEntries(replacements.map(r => [r.find, 0]))
  const targets = ext === '.pptx'
    ? Object.keys(files).filter(n => /^ppt\/(slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/i.test(n))
    : Object.keys(files).filter(n => /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/i.test(n))
  for (const name of targets) {
    let xml = Buffer.from(files[name]).toString('utf8')
    const blockRe = ext === '.pptx'
      ? /<a:p\b[^>]*>[\s\S]*?<\/a:p>/g
      : (name.endsWith('sharedStrings.xml') ? /<si\b[^>]*>[\s\S]*?<\/si>/g : /<is\b[^>]*>[\s\S]*?<\/is>/g)
    const tag = ext === '.pptx' ? 'a:t' : 't'
    xml = xml.replace(blockRe, block => {
      for (const item of replacements) {
        let guard = 50
        while (guard-- > 0) {
          const r = replaceSplitTagRuns(block, tag, item.find, item.replace)
          if (!r.count) break
          block = r.xml
          counts[item.find] = (counts[item.find] || 0) + 1
        }
      }
      return block
    })
    files[name] = Buffer.from(xml, 'utf8')
  }
  const missing = Object.entries(counts).filter(([, n]) => !n).map(([k]) => k)
  if (missing.length) throw new Error(`Replacement text not found in ${ext.toUpperCase()}: ${missing.join(', ')}`)
  const out = zipSync(files, { level: 6 })
  const tmp = `${dest}.${randomUUID()}.tmp`
  fs.writeFileSync(tmp, out, { flag: 'wx' })
  try { fs.renameSync(tmp, dest) } finally { try { fs.unlinkSync(tmp) } catch {} }
  return counts
}

const SUPPORTED = new Set(['.docx', '.xlsx', '.pptx', '.md', '.markdown', '.txt', '.csv', '.json'])
const TEXT_TEMPLATES = new Set(['.md', '.markdown', '.txt', '.csv', '.json'])
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

function extractTextPlaceholders(text) {
  const found = new Map()
  for (const m of String(text || '').matchAll(PLACEHOLDER_RE)) {
    const token = m[0], key = m[1]
    const prev = found.get(token) || { token, key, count: 0 }
    prev.count++
    found.set(token, prev)
  }
  const items = [...found.values()]
  return { items, tokens: items.map(x => x.token), keys: [...new Set(items.map(x => x.key))] }
}

function extractPlaceholdersFromFile(file) {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.docx') return extractDocxPlaceholders(file)
  if (ext === '.xlsx' || ext === '.pptx') return extractOoxmlPlaceholders(file, ext)
  if (TEXT_TEMPLATES.has(ext)) return extractTextPlaceholders(fs.readFileSync(file, 'utf8'))
  return { items: [], tokens: [], keys: [] }
}

function publishExclusive(temp, target, expectedDigest) {
  try {
    fs.linkSync(temp, target)
  } catch (e) {
    if (e.code === 'EEXIST') return
    if (['EPERM', 'EXDEV', 'ENOTSUP', 'EACCES'].includes(e.code)) {
      try {
        fs.copyFileSync(temp, target, fs.constants.COPYFILE_EXCL)
        if (hash(target) !== expectedDigest) {
          try { fs.unlinkSync(target) } catch {}
          throw new Error('Template copy verification failed')
        }
      } catch (copyErr) {
        if (copyErr.code !== 'EEXIST') throw copyErr
      }
    } else throw e
  }
}

// Stores immutable content-addressed template versions. Original inputs are copied, never edited.
class TemplateLibrary {
  constructor(root) {
    this.root = path.resolve(root)
    fs.mkdirSync(path.join(this.root, 'blobs'), { recursive: true })
    this.indexFile = path.join(this.root, 'templates.json')
  }
  read() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.indexFile, 'utf8'))
      return Array.isArray(parsed.templates) ? parsed : { templates: [] }
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
      return { templates: [] }
    }
  }
  save(index) {
    const temp = `${this.indexFile}.${randomUUID()}.tmp`
    fs.writeFileSync(temp, JSON.stringify(index, null, 2), { flag: 'wx' })
    try { fs.renameSync(temp, this.indexFile) } finally { try { fs.unlinkSync(temp) } catch {} }
  }
  importFile(file, metadata = {}) {
    const source = path.resolve(file), st = fs.lstatSync(source), ext = path.extname(source).toLowerCase()
    if (!st.isFile() || st.isSymbolicLink()) throw new Error('Template must be a regular file, not a symbolic link')
    if (!SUPPORTED.has(ext)) throw new Error(`Unsupported template type: ${ext || '(no extension)'}`)
    if (st.size > 100 * 1024 * 1024) throw new Error('Template exceeds 100 MB limit')
    if (['.docx', '.xlsx', '.pptx'].includes(ext)) {
      try {
        const zip = unzipSync(fs.readFileSync(source))
        if (!zip['[Content_Types].xml'] || !Object.keys(zip).some(name => name.startsWith(ext === '.docx' ? 'word/' : ext === '.xlsx' ? 'xl/' : 'ppt/'))) {
          throw new Error('required Office package parts are missing')
        }
      } catch (e) { throw new Error(`Invalid ${ext.slice(1).toUpperCase()} template: ${e.message}`) }
    }
    if (ext === '.json') { try { JSON.parse(fs.readFileSync(source, 'utf8')) } catch (e) { throw new Error(`Invalid JSON template: ${e.message}`) } }
    const discovered = extractPlaceholdersFromFile(source)
    const digest = hash(source), blob = path.join(this.root, 'blobs', `${digest}${ext}`)
    if (!fs.existsSync(blob)) {
      const temp = `${blob}.${randomUUID()}.tmp`
      fs.copyFileSync(source, temp, fs.constants.COPYFILE_EXCL)
      if (hash(temp) !== digest) { fs.unlinkSync(temp); throw new Error('Template copy verification failed') }
      try { publishExclusive(temp, blob, digest) } finally { try { fs.unlinkSync(temp) } catch {} }
    }
    const index = this.read()
    const id = String(metadata.id || crypto.createHash('sha256').update(`${metadata.name || path.basename(source)}\0${metadata.category || 'general'}`).digest('hex').slice(0, 24))
    const current = index.templates.find(x => x.id === id), version = (current?.versions?.length || 0) + 1
    const explicitPlaceholders = Array.isArray(metadata.placeholders) ? metadata.placeholders : []
    const placeholders = [...new Set([...discovered.keys, ...explicitPlaceholders])]
    const placeholderTokens = discovered.tokens
    const requiredFields = Array.isArray(metadata.requiredFields) ? [...new Set(metadata.requiredFields)] : (current?.metadata?.requiredFields || [])
    const record = {
      id,
      name: String(metadata.name || path.basename(source, ext)),
      category: String(metadata.category || 'general'),
      description: String(metadata.description || ''),
      format: ext,
      version,
      sha256: digest,
      blob: path.relative(this.root, blob).split(path.sep).join('/'),
      sourceName: path.basename(source),
      importedAt: new Date().toISOString(),
      metadata: {
        placeholders,
        placeholderTokens,
        requiredFields,
        validation: metadata.validation || current?.metadata?.validation || [],
        agents: metadata.agents || current?.metadata?.agents || [],
        skills: metadata.skills || current?.metadata?.skills || [],
        workflows: metadata.workflows || current?.metadata?.workflows || [],
      },
    }
    if (current) {
      current.versions.push(record)
      Object.assign(current, record, { versions: current.versions, activeVersion: version })
    } else {
      index.templates.push({ ...record, activeVersion: version, versions: [record] })
    }
    this.save(index)
    return structuredClone(record)
  }
  list() { return structuredClone(this.read().templates) }
  get(id, version) {
    const item = this.read().templates.find(x => x.id === id)
    if (!item) return null
    const record = version ? item.versions.find(v => v.version === version) : item.versions.find(v => v.version === item.activeVersion) || item.versions.at(-1)
    return record ? { ...structuredClone(record), path: path.join(this.root, ...record.blob.split('/')) } : null
  }
  inspect(id, version) {
    const selected = this.get(id, version)
    if (!selected) throw new Error('Template not found')
    const discovered = extractPlaceholdersFromFile(selected.path)
    return {
      ...selected,
      discoveredPlaceholders: discovered.items,
      placeholderKeys: discovered.keys,
      placeholderTokens: discovered.tokens,
    }
  }
  updateMetadata(id, patch = {}) {
    const index = this.read()
    const item = index.templates.find(x => x.id === id)
    if (!item) throw new Error('Template not found')
    const active = item.versions.find(v => v.version === item.activeVersion) || item.versions.at(-1)
    if (typeof patch.name === 'string' && patch.name.trim()) item.name = active.name = patch.name.trim().slice(0, 120)
    if (typeof patch.category === 'string' && patch.category.trim()) item.category = active.category = patch.category.trim().slice(0, 60)
    if (typeof patch.description === 'string') item.description = active.description = patch.description.trim().slice(0, 500)
    const meta = { ...(active.metadata || {}) }
    for (const key of ['requiredFields', 'validation', 'agents', 'skills', 'workflows']) {
      if (Array.isArray(patch[key])) meta[key] = [...new Set(patch[key].map(v => String(v).trim()).filter(Boolean))]
    }
    active.metadata = meta
    item.metadata = meta
    this.save(index)
    return structuredClone(item)
  }
  restore(id, version) {
    const index = this.read(), item = index.templates.find(x => x.id === id), selected = item?.versions.find(v => v.version === version)
    if (!item || !selected) throw new Error('Template version not found')
    Object.assign(item, selected, { versions: item.versions, activeVersion: version })
    this.save(index)
    return structuredClone(selected)
  }
  copyTo(id, destination, version) {
    const selected = this.get(id, version)
    if (!selected) throw new Error('Template not found')
    const dest = path.resolve(destination)
    if (fs.existsSync(dest)) throw new Error('Refusing to overwrite an existing template destination')
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(selected.path, dest, fs.constants.COPYFILE_EXCL)
    if (hash(dest) !== selected.sha256) {
      try { fs.unlinkSync(dest) } catch {}
      throw new Error('Generated template copy failed hash verification')
    }
    return { ...selected, path: dest, verified: true }
  }
  populate(id, destination, values = {}, { version, allowPartial = false, extraReplacements = [] } = {}) {
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('Template values must be a key-value object')
    const selected = this.get(id, version)
    if (!selected) throw new Error('Template not found')
    const ext = selected.format.toLowerCase()
    if (!['.docx', '.xlsx', '.pptx'].includes(ext) && !TEXT_TEMPLATES.has(ext)) {
      throw new Error(`Template population is not supported for ${ext.toUpperCase()}; supported formats are DOCX, XLSX, PPTX, and text/Markdown/CSV/JSON`)
    }
    const discovered = extractPlaceholdersFromFile(selected.path)
    const lookupValue = (key, token) => {
      if (Object.hasOwn(values, key) && values[key] !== undefined && values[key] !== null) return String(values[key])
      if (token && Object.hasOwn(values, token) && values[token] !== undefined && values[token] !== null) return String(values[token])
      return null
    }
    const required = selected.metadata?.requiredFields || []
    const missingRequired = required.filter(field => {
      const v = lookupValue(field, `{{${field}}}`)
      return v === null || !v.trim()
    })
    if (missingRequired.length) throw new Error(`Missing required template field(s): ${missingRequired.join(', ')}`)

    const replacements = []
    const missingDiscovered = []
    for (const item of discovered.items) {
      const val = lookupValue(item.key, item.token)
      if (val === null) {
        missingDiscovered.push(item.key)
      } else {
        replacements.push({ find: item.token, replace: val })
      }
    }
    if (!allowPartial && missingDiscovered.length) {
      throw new Error(`Missing values for template placeholder(s): ${[...new Set(missingDiscovered)].join(', ')}`)
    }
    for (const extra of extraReplacements || []) {
      if (extra && typeof extra.find === 'string' && extra.find && typeof extra.replace === 'string') {
        replacements.push({ find: extra.find, replace: extra.replace })
      }
    }

    const copied = this.copyTo(id, destination, version)
    const dest = copied.path
    try {
      let replacedCounts = {}
      let remainingPlaceholders = []
      if (ext === '.docx') {
        if (replacements.length) {
          const edited = editDocx(dest, replacements, { requireEveryReplacement: true })
          replacedCounts = edited.replacements
          // Remove redundant backup of the freshly copied template (source remains immutable in TemplateLibrary)
          try { if (edited.backup && fs.existsSync(edited.backup)) fs.unlinkSync(edited.backup) } catch {}
        }
        const verify = verifyDocxPlaceholders(dest)
        remainingPlaceholders = verify.remaining
        if (!allowPartial && !verify.clean) {
          throw new Error(`Populated DOCX still contains unresolved placeholder(s): ${verify.remaining.join(', ')}`)
        }
      } else if (ext === '.xlsx' || ext === '.pptx') {
        if (replacements.length) {
          replacedCounts = populateOoxmlPackage(dest, ext, replacements)
        }
        const verify = extractOoxmlPlaceholders(dest, ext)
        remainingPlaceholders = verify.tokens
        if (!allowPartial && verify.tokens.length) {
          throw new Error(`Populated ${ext.toUpperCase()} still contains unresolved placeholder(s): ${verify.tokens.join(', ')}`)
        }
      } else {
        let content = fs.readFileSync(dest, 'utf8')
        for (const item of replacements) {
          const parts = content.split(item.find)
          if (parts.length < 2) throw new Error(`Replacement text not found: ${item.find}`)
          replacedCounts[item.find] = parts.length - 1
          content = parts.join(item.replace)
        }
        if (ext === '.json') {
          try { JSON.parse(content) } catch (e) { throw new Error(`Populated JSON is invalid: ${e.message}`) }
        }
        const check = extractTextPlaceholders(content)
        remainingPlaceholders = check.tokens
        if (!allowPartial && check.tokens.length) {
          throw new Error(`Populated template still contains unresolved placeholder(s): ${check.tokens.join(', ')}`)
        }
        const temp = `${dest}.${randomUUID()}.tmp`
        fs.writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx' })
        try { fs.renameSync(temp, dest) } finally { try { fs.unlinkSync(temp) } catch {} }
      }
      const outputSha256 = hash(dest)
      const bytes = fs.statSync(dest).size
      return {
        templateId: selected.id,
        templateName: selected.name,
        version: selected.version,
        format: selected.format,
        sourceSha256: selected.sha256,
        outputPath: dest,
        outputSha256,
        bytes,
        replaced: replacedCounts,
        remainingPlaceholders,
        verified: true,
      }
    } catch (error) {
      // Clean up partially generated destination so failed population leaves no unverified artifact behind.
      try { if (fs.existsSync(dest)) fs.unlinkSync(dest) } catch {}
      throw error
    }
  }
}

module.exports = { TemplateLibrary, SUPPORTED_TEMPLATE_EXTENSIONS: [...SUPPORTED], extractPlaceholdersFromFile, extractTextPlaceholders }
