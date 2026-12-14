const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { randomUUID } = require('node:crypto')
const { unzipSync } = require('fflate')
const { extractDocxPlaceholders } = require('./docx_edit')
const { createWord } = require('./word')

const SKIP_DIRS = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv', 'dist', 'build', '.next', '.cache', '.quorum-backups', '.quorum'])
const CODE_EXT = /\.(py|r|js|mjs|cjs|ts|tsx|jsx|json|ya?ml|toml|ini|cfg|md|markdown|txt|sql|sh|ps1|bat|html?|css|xml|tex|bib|rmd|qmd|log)$/i
const CSV_EXT = /\.(csv|tsv)$/i
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg)$/i
const MAX_TEXT_BYTES = 2 * 1024 * 1024
const MAX_OFFICE_BYTES = 50 * 1024 * 1024
const MAX_PDF_BYTES = 150 * 1024 * 1024
const MAX_PREVIEW_ROWS = 250

const decodeXml = text => String(text || '').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
  return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e.toLowerCase()]
})

const hashBytes = buf => crypto.createHash('sha256').update(buf).digest('hex')
const within = (base, abs) => { const r = path.relative(base, abs); return r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r) }

function normalizeRoots(roots) {
  const list = Array.isArray(roots) ? roots : [roots]
  const dirs = [], files = []
  for (const r of list) {
    if (!r || typeof r !== 'string') continue
    try {
      const real = fs.realpathSync(r)
      const st = fs.statSync(real)
      if (st.isDirectory()) dirs.push(real)
      else if (st.isFile()) files.push(real)
    } catch {}
  }
  return { dirs: [...new Set(dirs)], files: [...new Set(files)] }
}

function resolveWorkspaceFile(roots, filePath, { mustExist = true } = {}) {
  const { dirs, files } = normalizeRoots(roots)
  if (!dirs.length && !files.length) throw new Error('No authorized workspace folder or file is available')
  const primaryRoot = dirs[0] || path.dirname(files[0])
  const abs = path.isAbsolute(filePath || '') ? path.resolve(filePath) : path.resolve(primaryRoot, filePath || '')
  let ancestor = abs
  while (!fs.existsSync(ancestor)) {
    try { if (fs.lstatSync(ancestor).isSymbolicLink()) throw new Error('Symbolic link is not allowed') } catch (e) { if (e.code !== 'ENOENT') throw e }
    const parent = path.dirname(ancestor)
    if (parent === ancestor) throw new Error('No existing ancestor directory')
    ancestor = parent
  }
  const actual = path.resolve(fs.realpathSync(ancestor), path.relative(ancestor, abs))
  const matchingDir = dirs.find(d => within(d, actual))
  const matchingFile = files.find(f => f.toLowerCase() === actual.toLowerCase())
  if (!matchingDir && !matchingFile) throw new Error('File is outside the authorized workspace folders')
  if (mustExist) {
    const st = fs.lstatSync(abs)
    if (!st.isFile() || st.isSymbolicLink()) throw new Error('Target must be a regular file, not a symbolic link')
  }
  const relBase = matchingDir || path.dirname(actual)
  const rel = matchingDir ? path.relative(relBase, actual).split(path.sep).join('/') : path.basename(actual)
  return { abs: actual, rel, root: relBase }
}

function classifyKind(file) {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.pdf') return 'pdf'
  if (ext === '.docx') return 'docx'
  if (ext === '.xlsx') return 'xlsx'
  if (ext === '.pptx') return 'pptx'
  if (CSV_EXT.test(ext)) return 'csv'
  if (IMAGE_EXT.test(ext)) return 'image'
  if (CODE_EXT.test(ext)) return 'code'
  return 'other'
}

function listWorkspaceFiles(root, { maxFiles = 300, maxDepth = 4 } = {}) {
  if (!root || !fs.existsSync(root)) return []
  const realRoot = fs.realpathSync(root)
  const items = []
  const walk = (dir, depth) => {
    if (items.length >= maxFiles || depth < 0) return
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    entries.sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name))
    for (const e of entries) {
      if (items.length >= maxFiles) return
      if (e.isSymbolicLink() || SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) { walk(full, depth - 1); continue }
      if (!e.isFile()) continue
      const kind = classifyKind(e.name)
      if (kind === 'other') continue
      try {
        const st = fs.statSync(full)
        items.push({
          path: full,
          rel: path.relative(realRoot, full).split(path.sep).join('/'),
          name: e.name,
          ext: path.extname(e.name).toLowerCase(),
          kind,
          bytes: st.size,
          mtimeMs: st.mtimeMs,
        })
      } catch {}
    }
  }
  walk(realRoot, maxDepth)
  return items.sort((a, b) => b.mtimeMs - a.mtimeMs)
}

// RFC 4180 CSV/TSV parser supporting quoted newlines and escaped quotes.
function parseDelimited(text, delimiter = ',') {
  const rows = []
  let row = [], field = '', inQuotes = false
  const s = String(text || '').replace(/^\uFEFF/, '')
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (inQuotes) {
      if (ch === '"' && s[i + 1] === '"') { field += '"'; i++ }
      else if (ch === '"') inQuotes = false
      else field += ch
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === delimiter) {
      row.push(field); field = ''
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && s[i + 1] === '\n') i++
      row.push(field); rows.push(row); row = []; field = ''
    } else {
      field += ch
    }
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row) }
  // Drop a single trailing empty line.
  if (rows.length && rows.at(-1).length === 1 && rows.at(-1)[0] === '') rows.pop()
  return rows
}

function serializeDelimited(rows, delimiter = ',') {
  const quote = cell => {
    const s = String(cell ?? '')
    return (s.includes(delimiter) || /["\r\n]/.test(s)) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return rows.map(r => r.map(quote).join(delimiter)).join('\r\n') + '\r\n'
}

// Convert Excel column letters (e.g. "A" -> 0, "AA" -> 26) to zero-based index.
function colRefToIndex(ref) {
  const letters = String(ref || '').match(/^[A-Za-z]+/)?.[0]?.toUpperCase()
  if (!letters) return -1
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

function parseXlsx(buf) {
  const files = unzipSync(buf)
  if (!files['[Content_Types].xml'] || !files['xl/workbook.xml']) throw new Error('Invalid Excel .xlsx package')
  const sharedStrings = []
  if (files['xl/sharedStrings.xml']) {
    const ssXml = Buffer.from(files['xl/sharedStrings.xml']).toString('utf8')
    for (const si of ssXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
      const text = [...si[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(m => decodeXml(m[1])).join('')
      sharedStrings.push(text)
    }
  }
  const rels = new Map()
  if (files['xl/_rels/workbook.xml.rels']) {
    const relXml = Buffer.from(files['xl/_rels/workbook.xml.rels']).toString('utf8')
    for (const m of relXml.matchAll(/<Relationship\b[^>]*>/g)) {
      const id = m[0].match(/\bId="([^"]+)"/)?.[1]
      const target = m[0].match(/\bTarget="([^"]+)"/)?.[1]
      if (id && target) rels.set(id, target.replace(/^\/+/, '').startsWith('xl/') ? target.replace(/^\/+/, '') : `xl/${target.replace(/^\.?\//, '')}`)
    }
  }
  const wbXml = Buffer.from(files['xl/workbook.xml']).toString('utf8')
  const sheetDefs = []
  for (const m of wbXml.matchAll(/<sheet\b[^>]*>/g)) {
    const name = decodeXml(m[0].match(/\bname="([^"]+)"/)?.[1] || `Sheet ${sheetDefs.length + 1}`)
    const rid = m[0].match(/\br:id="([^"]+)"/)?.[1]
    const target = (rid && rels.get(rid)) || `xl/worksheets/sheet${sheetDefs.length + 1}.xml`
    if (files[target]) sheetDefs.push({ name, target })
  }
  if (!sheetDefs.length) {
    for (const k of Object.keys(files).filter(f => /^xl\/worksheets\/sheet\d+\.xml$/i.test(f)).sort()) {
      sheetDefs.push({ name: path.basename(k, '.xml'), target: k })
    }
  }
  const sheets = sheetDefs.map(def => {
    const xml = Buffer.from(files[def.target]).toString('utf8')
    const allRows = []
    let maxCols = 0
    for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = []
      for (const cMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attrs = cMatch[1], inner = cMatch[2]
        const ref = attrs.match(/\br="([^"]+)"/)?.[1]
        const type = attrs.match(/\bt="([^"]+)"/)?.[1] || ''
        const idx = colRefToIndex(ref)
        let val = ''
        if (type === 's') {
          const si = Number(inner.match(/<v>([\s\S]*?)<\/v>/)?.[1])
          val = Number.isInteger(si) && sharedStrings[si] !== undefined ? sharedStrings[si] : ''
        } else if (type === 'inlineStr') {
          val = [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(t => decodeXml(t[1])).join('')
        } else if (type === 'b') {
          val = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1] === '1' ? 'TRUE' : 'FALSE'
        } else {
          val = decodeXml(inner.match(/<v>([\s\S]*?)<\/v>/)?.[1] || '')
        }
        const colIdx = idx >= 0 ? idx : cells.length
        while (cells.length < colIdx) cells.push('')
        cells[colIdx] = val
      }
      if (cells.length > maxCols) maxCols = cells.length
      allRows.push(cells)
    }
    const preview = allRows.slice(0, MAX_PREVIEW_ROWS).map(r => {
      const padded = [...r]
      while (padded.length < maxCols) padded.push('')
      return padded
    })
    return { name: def.name, rows: preview, totalRows: allRows.length, colCount: maxCols, truncated: allRows.length > MAX_PREVIEW_ROWS }
  })
  return { sheets }
}

function parseDocxBlocks(buf) {
  const files = unzipSync(buf)
  if (!files['[Content_Types].xml'] || !files['word/document.xml']) throw new Error('Invalid Word .docx package')
  const xml = Buffer.from(files['word/document.xml']).toString('utf8')
  const body = xml.match(/<w:body\b[^>]*>([\s\S]*?)<\/w:body>/)?.[1] || xml
  const textOf = chunk => [...chunk.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map(m => decodeXml(m[1])).join('')
  const blocks = []
  for (const m of body.matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>|<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>/g)) {
    const chunk = m[0]
    if (chunk.startsWith('<w:tbl')) {
      const rows = [...chunk.matchAll(/<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g)].map(tr =>
        [...tr[1].matchAll(/<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g)].map(tc =>
          [...tc[1].matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)].map(p => textOf(p[0])).join('\n').trim()))
      if (rows.length) blocks.push({ type: 'table', rows })
    } else {
      const text = textOf(chunk)
      if (!text.trim()) continue
      const style = chunk.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/)?.[1] || ''
      const hMatch = style.match(/Heading(\d)/i)
      if (hMatch) blocks.push({ type: 'heading', level: Number(hMatch[1]), text })
      else blocks.push({ type: 'paragraph', text })
    }
  }
  return blocks
}

function parsePptxSlides(buf, filePath) {
  const files = unzipSync(buf)
  if (!files['[Content_Types].xml']) throw new Error('Invalid PowerPoint .pptx package')
  const slideKeys = Object.keys(files)
    .filter(k => /^ppt\/slides\/slide(\d+)\.xml$/i.test(k))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)[1]) - Number(b.match(/(\d+)\.xml$/)[1]))
  const dir = path.dirname(filePath)
  const thumbDir = [path.join(dir, 'slides'), path.join(dir, 'thumbs'), dir].find(d => fs.existsSync(d))
  let pngs = []
  if (thumbDir) {
    try {
      pngs = fs.readdirSync(thumbDir)
        .filter(n => /slide.*\d+\.png$/i.test(n))
        .sort((a, b) => Number(a.match(/(\d+)\.png$/i)[1]) - Number(b.match(/(\d+)\.png$/i)[1]))
        .map(n => path.join(thumbDir, n))
    } catch {}
  }
  const extractTexts = xml => [...xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)]
    .map(p => [...p[1].matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map(t => decodeXml(t[1])).join('').trim())
    .filter(Boolean)

  return slideKeys.map((key, idx) => {
    const num = Number(key.match(/(\d+)\.xml$/)[1])
    const lines = extractTexts(Buffer.from(files[key]).toString('utf8'))
    const notesKey = `ppt/notesSlides/notesSlide${num}.xml`
    const notesLines = files[notesKey] ? extractTexts(Buffer.from(files[notesKey]).toString('utf8')).filter(l => l !== String(num)) : []
    return {
      number: idx + 1,
      title: lines[0] || `Slide ${idx + 1}`,
      body: lines.slice(1),
      notes: notesLines.join('\n'),
      thumbPath: pngs[idx] || null,
    }
  })
}

function readWorkbenchFile(roots, filePath) {
  const { abs, rel } = resolveWorkspaceFile(roots, filePath, { mustExist: true })
  const st = fs.statSync(abs)
  const ext = path.extname(abs).toLowerCase()
  const kind = classifyKind(abs)
  if (kind === 'pdf') {
    if (st.size > MAX_PDF_BYTES) throw new Error('PDF exceeds 150 MB preview limit')
    const buf = fs.readFileSync(abs)
    return { kind, path: abs, rel, name: path.basename(abs), ext, bytes: st.size, mtimeMs: st.mtimeMs, sha256: hashBytes(buf) }
  }
  if (kind === 'image') {
    const buf = fs.readFileSync(abs)
    return { kind, path: abs, rel, name: path.basename(abs), ext, bytes: st.size, mtimeMs: st.mtimeMs, sha256: hashBytes(buf) }
  }
  if (['docx', 'xlsx', 'pptx'].includes(kind)) {
    if (st.size > MAX_OFFICE_BYTES) throw new Error('Office file exceeds 50 MB preview limit')
    const buf = fs.readFileSync(abs)
    const base = { kind, path: abs, rel, name: path.basename(abs), ext, bytes: st.size, mtimeMs: st.mtimeMs, sha256: hashBytes(buf) }
    if (kind === 'xlsx') return { ...base, ...parseXlsx(buf) }
    if (kind === 'docx') {
      const blocks = parseDocxBlocks(buf)
      const ph = extractDocxPlaceholders(abs)
      return { ...base, blocks, placeholders: ph.keys, placeholderTokens: ph.tokens }
    }
    return { ...base, slides: parsePptxSlides(buf, abs) }
  }
  if (st.size > MAX_TEXT_BYTES) throw new Error('Text/script file exceeds 2 MB editor limit')
  const buf = fs.readFileSync(abs)
  const content = buf.toString('utf8')
  const base = { kind: kind === 'csv' ? 'csv' : 'code', path: abs, rel, name: path.basename(abs), ext, content, bytes: st.size, mtimeMs: st.mtimeMs, sha256: hashBytes(buf) }
  if (kind === 'csv') {
    const delim = ext === '.tsv' ? '\t' : ','
    const parsed = parseDelimited(content, delim)
    return { ...base, delimiter: delim, headers: parsed[0] || [], rows: parsed.slice(1, MAX_PREVIEW_ROWS + 1), totalRows: Math.max(0, parsed.length - 1), truncated: parsed.length - 1 > MAX_PREVIEW_ROWS }
  }
  return base
}

function saveWorkbenchFile(root, filePath, content, { expectedSha256 = null, force = false } = {}) {
  const { abs, rel } = resolveWorkspaceFile(root, filePath, { mustExist: true })
  const ext = path.extname(abs).toLowerCase()
  if (['.docx', '.xlsx', '.pptx', '.pdf', '.zip'].includes(ext) || IMAGE_EXT.test(ext)) {
    throw new Error('Use dedicated document tools for binary formats')
  }
  const currentBuf = fs.readFileSync(abs)
  const currentSha = hashBytes(currentBuf)
  if (expectedSha256 && !force && expectedSha256 !== currentSha) {
    return { saved: false, conflict: true, path: abs, rel, diskSha256: currentSha, diskContent: currentBuf.toString('utf8') }
  }
  const backupDir = path.join(path.dirname(abs), '.quorum-backups')
  fs.mkdirSync(backupDir, { recursive: true })
  const backup = path.join(backupDir, `${path.basename(abs)}.${Date.now()}.${randomUUID()}.bak`)
  fs.copyFileSync(abs, backup, fs.constants.COPYFILE_EXCL)
  if (fs.statSync(backup).size !== currentBuf.length) {
    try { fs.unlinkSync(backup) } catch {}
    throw new Error('Backup verification failed; file was not modified')
  }
  const text = String(content ?? '')
  const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.${randomUUID()}.tmp`)
  fs.writeFileSync(tmp, text, { encoding: 'utf8', flag: 'wx' })
  try { fs.renameSync(tmp, abs) } finally { try { fs.unlinkSync(tmp) } catch {} }
  const nextBuf = fs.readFileSync(abs)
  return { saved: true, conflict: false, path: abs, rel, backup, bytes: nextBuf.length, sha256: hashBytes(nextBuf), mtimeMs: fs.statSync(abs).mtimeMs }
}

async function createWorkbenchFile(root, relPath, initialContent = '') {
  const { abs, rel } = resolveWorkspaceFile(root, relPath, { mustExist: false })
  if (fs.existsSync(abs)) throw new Error(`${rel} already exists; choose a new filename`)
  const ext = path.extname(abs).toLowerCase()
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  if (ext === '.docx') {
    await createWord(abs, initialContent || `# ${path.basename(abs, '.docx')}\n\nDraft section.\n`)
  } else {
    const starter = initialContent || (ext === '.py'
      ? '#!/usr/bin/env python3\nimport pandas as pd\nimport numpy as np\n\nprint("Ready")\n'
      : ext === '.r'
        ? '# R analysis script\nprint("Ready")\n'
        : ext === '.csv'
          ? 'id,group,value\n1,control,0\n'
          : '')
    fs.writeFileSync(abs, starter, { encoding: 'utf8', flag: 'wx' })
  }
  return readWorkbenchFile(root, abs)
}

module.exports = {
  resolveWorkspaceFile,
  listWorkspaceFiles,
  readWorkbenchFile,
  saveWorkbenchFile,
  createWorkbenchFile,
  parseDelimited,
  serializeDelimited,
  parseXlsx,
  parseDocxBlocks,
  parsePptxSlides,
  classifyKind,
}
