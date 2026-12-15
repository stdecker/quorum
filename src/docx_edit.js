const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { unzipSync, zipSync } = require('fflate')

const decodeXml = text => text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
  return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e.toLowerCase()]
})
const encodeXml = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
function replaceParagraph(xml, find, replacement) {
  const nodes = [...xml.matchAll(/(<w:t\b[^>]*>)([\s\S]*?)(<\/w:t>)/g)].map(m => ({ open: m[1], value: decodeXml(m[2]), close: m[3], start: m.index, end: m.index + m[0].length }))
  const text = nodes.map(n => n.value).join('')
  const at = text.indexOf(find)
  if (at < 0) return { xml, count: 0 }
  const end = at + find.length
  let offset = 0, first = -1, last = -1, firstOffset = 0, lastOffset = 0
  for (let i = 0; i < nodes.length; i++) {
    const next = offset + nodes[i].value.length
    if (first < 0 && at < next) { first = i; firstOffset = at - offset }
    if (end <= next) { last = i; lastOffset = end - offset; break }
    offset = next
  }
  if (first < 0 || last < 0) return { xml, count: 0 }
  if (first === last) nodes[first].value = nodes[first].value.slice(0, firstOffset) + replacement + nodes[first].value.slice(lastOffset)
  else {
    nodes[first].value = nodes[first].value.slice(0, firstOffset) + replacement
    for (let i = first + 1; i < last; i++) nodes[i].value = ''
    nodes[last].value = nodes[last].value.slice(lastOffset)
  }
  let output = '', cursor = 0
  for (const node of nodes) {
    output += xml.slice(cursor, node.start)
    const preserve = /^\s|\s$/.test(node.value)
    let open = node.open
    if (preserve && !/\bxml:space=/.test(open)) open = open.replace(/>$/, ' xml:space="preserve">')
    else if (preserve) open = open.replace(/xml:space="[^"]*"/, 'xml:space="preserve"')
    output += open + encodeXml(node.value) + node.close
    cursor = node.end
  }
  return { xml: output + xml.slice(cursor), count: 1 }
}

function editDocx(file, replacements, { requireEveryReplacement = true } = {}) {
  const abs = path.resolve(file)
  if (path.extname(abs).toLowerCase() !== '.docx') throw new Error('Only .docx documents are supported')
  const stat = fs.lstatSync(abs)
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('DOCX must be a regular file, not a symbolic link')
  if (!Array.isArray(replacements) || !replacements.length || replacements.some(r => typeof r.find !== 'string' || !r.find || typeof r.replace !== 'string')) throw new Error('Provide replacement entries with nonempty find text and string replace text')
  const original = fs.readFileSync(abs), files = unzipSync(original)
  if (!files['[Content_Types].xml'] || !files['word/document.xml']) throw new Error('The file is not a valid Word DOCX package')
  const changed = new Map(replacements.map(r => [r.find, 0]))
  const targets = Object.keys(files).filter(name => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/i.test(name))
  for (const name of targets) {
    let xml = Buffer.from(files[name]).toString('utf8')
    xml = xml.replace(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g, paragraph => {
      for (const item of replacements) {
        const nodes = [...paragraph.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map(m => decodeXml(m[1]))
        let count = nodes.join('').split(item.find).length - 1
        while (count-- > 0) {
          const result = replaceParagraph(paragraph, item.find, item.replace)
          if (!result.count) break
          paragraph = result.xml
          changed.set(item.find, changed.get(item.find) + 1)
        }
      }
      return paragraph
    })
    files[name] = Buffer.from(xml, 'utf8')
  }
  const missing = [...changed].filter(([, count]) => !count).map(([find]) => find)
  if (requireEveryReplacement && missing.length) throw new Error(`Replacement text not found: ${missing.join(', ')}`)
  const output = zipSync(files, { level: 6 })
  const verifiedFiles = unzipSync(output)
  if (!verifiedFiles['word/document.xml'] || !verifiedFiles['[Content_Types].xml']) throw new Error('Updated DOCX failed package validation')
  const updatedXml = Buffer.from(verifiedFiles['word/document.xml']).toString('utf8')
  for (const item of replacements) if (updatedXml.includes(item.find)) throw new Error(`Updated DOCX still contains target text: ${item.find}`)
  const backup = path.join(path.dirname(abs), `${path.basename(abs)}.${Date.now()}.${randomUUID()}.bak`)
  const temp = path.join(path.dirname(abs), `.${path.basename(abs)}.${randomUUID()}.tmp`)
  const swap = path.join(path.dirname(abs), `.${path.basename(abs)}.${randomUUID()}.swap`)
  let swapped = false
  try {
    fs.writeFileSync(temp, output, { flag: 'wx' })
    fs.copyFileSync(abs, backup, fs.constants.COPYFILE_EXCL)
    if (fs.statSync(backup).size !== original.length) throw new Error('Backup verification failed; document was not changed')
    fs.renameSync(abs, swap); swapped = true
    fs.renameSync(temp, abs)
    const finalFiles = unzipSync(fs.readFileSync(abs))
    if (!finalFiles['word/document.xml']) throw new Error('Final DOCX verification failed')
    fs.unlinkSync(swap); swapped = false
    return { path: abs, backup, replacements: Object.fromEntries(changed), bytes: fs.statSync(abs).size, verified: true }
  } catch (error) {
    if (swapped && fs.existsSync(swap)) {
      try { if (fs.existsSync(abs)) fs.unlinkSync(abs); fs.renameSync(swap, abs); swapped = false } catch {}
    }
    throw error
  } finally {
    try { fs.unlinkSync(temp) } catch {}
    try { fs.unlinkSync(swap) } catch {}
  }
}

// Structural edits target whole body paragraphs/sections and retain every unrelated OOXML part.
// Operations are deliberately explicit: anchors must match exactly and each target must be unique.
function editDocxStructure(file, operations) {
  const abs = path.resolve(file)
  if (path.extname(abs).toLowerCase() !== '.docx') throw new Error('Only .docx documents are supported')
  const stat = fs.lstatSync(abs)
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('DOCX must be a regular file, not a symbolic link')
  if (!Array.isArray(operations) || !operations.length) throw new Error('At least one structural operation is required')
  const original = fs.readFileSync(abs), files = unzipSync(original)
  if (!files['[Content_Types].xml'] || !files['word/document.xml']) throw new Error('The file is not a valid Word DOCX package')
  let xml = Buffer.from(files['word/document.xml']).toString('utf8')
  const textOf = paragraph => [...paragraph.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map(m => decodeXml(m[1])).join('')
  const paragraphXml = (text, heading = 0) => `<w:p>${heading ? `<w:pPr><w:pStyle w:val="Heading${heading}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${encodeXml(text)}</w:t></w:r></w:p>`
  const tableXml = rows => `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>${rows.map(row => `<w:tr>${row.map(cell => `<w:tc><w:tcPr/><w:p><w:r><w:t xml:space="preserve">${encodeXml(cell)}</w:t></w:r></w:p></w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`
  for (const op of operations) {
    if (!op || !['insertParagraph', 'insertHeading', 'deleteParagraph', 'insertTable'].includes(op.type) || typeof op.anchor !== 'string' || !op.anchor) throw new Error('Each operation needs a supported type and exact nonempty anchor')
    const body = xml.match(/<w:body\b[^>]*>([\s\S]*?)<\/w:body>/)
    if (!body) throw new Error('Word document body is missing')
    const blocks = [...body[1].matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>|<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>/g)]
    const matches = blocks.filter(m => m[0].startsWith('<w:p') && textOf(m[0]) === op.anchor)
    if (matches.length !== 1) throw new Error(`Structural anchor must match exactly one paragraph: ${op.anchor} (matched ${matches.length})`)
    const target = matches[0], offset = body.index + body[0].indexOf(target[0])
    let insert = ''
    if (op.type === 'deleteParagraph') {
      xml = xml.slice(0, offset) + xml.slice(offset + target[0].length)
      continue
    }
    if (op.type === 'insertParagraph' || op.type === 'insertHeading') {
      if (typeof op.text !== 'string' || !op.text.trim()) throw new Error('Inserted paragraph text is required')
      const level = op.type === 'insertHeading' ? Number(op.level || 1) : 0
      if (op.type === 'insertHeading' && (!Number.isInteger(level) || level < 1 || level > 6)) throw new Error('Heading level must be between 1 and 6')
      insert = paragraphXml(op.text, level)
    } else {
      if (!Array.isArray(op.rows) || !op.rows.length || op.rows.some(row => !Array.isArray(row) || !row.length || row.some(cell => typeof cell !== 'string'))) throw new Error('Table rows must be a nonempty array of string cells')
      const width = op.rows[0].length
      if (op.rows.some(row => row.length !== width)) throw new Error('All table rows must have the same number of cells')
      insert = tableXml(op.rows)
    }
    const end = offset + target[0].length
    xml = xml.slice(0, end) + insert + xml.slice(end)
  }
  files['word/document.xml'] = Buffer.from(xml)
  const output = zipSync(files, { level: 6 }), verified = unzipSync(output)
  if (!verified['word/document.xml'] || !verified['[Content_Types].xml']) throw new Error('Updated DOCX failed package validation')
  const backup = path.join(path.dirname(abs), `${path.basename(abs)}.${Date.now()}.${randomUUID()}.bak`)
  const temp = path.join(path.dirname(abs), `.${path.basename(abs)}.${randomUUID()}.tmp`), swap = `${temp}.swap`
  let swapped = false
  try {
    fs.writeFileSync(temp, output, { flag: 'wx' }); fs.copyFileSync(abs, backup, fs.constants.COPYFILE_EXCL)
    if (fs.statSync(backup).size !== original.length) throw new Error('Backup verification failed; document was not changed')
    fs.renameSync(abs, swap); swapped = true; fs.renameSync(temp, abs)
    const final = unzipSync(fs.readFileSync(abs)); if (!final['word/document.xml']) throw new Error('Final DOCX verification failed')
    fs.unlinkSync(swap); swapped = false
    return { path: abs, backup, operations: operations.length, bytes: fs.statSync(abs).size, verified: true }
  } catch (error) {
    if (swapped && fs.existsSync(swap)) { try { if (fs.existsSync(abs)) fs.unlinkSync(abs); fs.renameSync(swap, abs); swapped = false } catch {} }
    throw error
  } finally { try { fs.unlinkSync(temp) } catch {}; try { fs.unlinkSync(swap) } catch {} }
}

const PLACEHOLDER_RE = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g

function extractDocxPlaceholders(file) {
  const abs = path.resolve(file)
  if (path.extname(abs).toLowerCase() !== '.docx') throw new Error('Only .docx documents are supported')
  const stat = fs.lstatSync(abs)
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('DOCX must be a regular file, not a symbolic link')
  const files = unzipSync(fs.readFileSync(abs))
  if (!files['[Content_Types].xml'] || !files['word/document.xml']) throw new Error('The file is not a valid Word DOCX package')
  const targets = Object.keys(files).filter(name => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/i.test(name))
  const found = new Map()
  for (const name of targets) {
    const xml = Buffer.from(files[name]).toString('utf8')
    for (const paraMatch of xml.matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)) {
      const text = [...paraMatch[0].matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map(m => decodeXml(m[1])).join('')
      for (const m of text.matchAll(PLACEHOLDER_RE)) {
        const token = m[0], key = m[1]
        const prev = found.get(token) || { token, key, count: 0, parts: [] }
        prev.count++
        if (!prev.parts.includes(name)) prev.parts.push(name)
        found.set(token, prev)
      }
    }
  }
  const items = [...found.values()]
  return {
    items,
    tokens: items.map(x => x.token),
    keys: [...new Set(items.map(x => x.key))],
  }
}

function verifyDocxPlaceholders(file) {
  const { items, tokens, keys } = extractDocxPlaceholders(file)
  return { clean: items.length === 0, remaining: tokens, remainingKeys: keys, items }
}

function nextXmlId(xmls) {
  let max = 0
  for (const x of xmls) {
    for (const m of String(x || '').matchAll(/\bw:id="(\d+)"/g)) {
      const n = Number(m[1])
      if (Number.isFinite(n) && n > max) max = n
    }
  }
  return max + 1
}

function atomicSwapDocx(abs, original, output) {
  const verified = unzipSync(output)
  if (!verified['word/document.xml'] || !verified['[Content_Types].xml']) throw new Error('Updated DOCX failed package validation')
  const backupDir = path.join(path.dirname(abs), '.quorum-backups')
  fs.mkdirSync(backupDir, { recursive: true })
  const backup = path.join(backupDir, `${path.basename(abs)}.${Date.now()}.${randomUUID()}.bak`)
  const temp = path.join(path.dirname(abs), `.${path.basename(abs)}.${randomUUID()}.tmp`)
  const swap = path.join(path.dirname(abs), `.${path.basename(abs)}.${randomUUID()}.swap`)
  let swapped = false
  try {
    fs.writeFileSync(temp, output, { flag: 'wx' })
    fs.copyFileSync(abs, backup, fs.constants.COPYFILE_EXCL)
    if (fs.statSync(backup).size !== original.length) throw new Error('Backup verification failed; document was not changed')
    fs.renameSync(abs, swap); swapped = true
    fs.renameSync(temp, abs)
    const finalFiles = unzipSync(fs.readFileSync(abs))
    if (!finalFiles['word/document.xml']) throw new Error('Final DOCX verification failed')
    fs.unlinkSync(swap); swapped = false
    return { path: abs, backup, bytes: fs.statSync(abs).size, verified: true }
  } catch (error) {
    if (swapped && fs.existsSync(swap)) {
      try { if (fs.existsSync(abs)) fs.unlinkSync(abs); fs.renameSync(swap, abs); swapped = false } catch {}
    }
    throw error
  } finally {
    try { fs.unlinkSync(temp) } catch {}
    try { fs.unlinkSync(swap) } catch {}
  }
}

// Native OOXML Track Changes (<w:del> + <w:ins>) preserving surrounding runs and formatting.
function redlineParagraph(paragraph, find, replacement, { author, date, nextId }) {
  const runs = [...paragraph.matchAll(/<w:r\b[^>]*>[\s\S]*?<\/w:r>/g)].map(m => {
    const raw = m[0]
    const rPr = (raw.match(/<w:rPr>[\s\S]*?<\/w:rPr>/) || [''])[0]
    const text = [...raw.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map(t => decodeXml(t[1])).join('')
    return { raw, rPr, text, start: m.index, end: m.index + raw.length }
  })
  const full = runs.map(r => r.text).join('')
  const at = full.indexOf(find)
  if (at < 0) return { xml: paragraph, changed: false }
  const end = at + find.length
  let offset = 0, first = -1, last = -1, firstOff = 0, lastOff = 0
  for (let i = 0; i < runs.length; i++) {
    const next = offset + runs[i].text.length
    if (first < 0 && at < next) { first = i; firstOff = at - offset }
    if (end <= next) { last = i; lastOff = end - offset; break }
    offset = next
  }
  if (first < 0 || last < 0) return { xml: paragraph, changed: false }
  const rPr = runs[first].rPr
  const prefix = runs[first].text.slice(0, firstOff)
  const suffix = runs[last].text.slice(lastOff)
  const safeAuthor = encodeXml(author)
  const safeDate = encodeXml(date)
  const parts = []
  if (prefix) parts.push(`<w:r>${rPr}<w:t xml:space="preserve">${encodeXml(prefix)}</w:t></w:r>`)
  parts.push(`<w:del w:id="${nextId()}" w:author="${safeAuthor}" w:date="${safeDate}"><w:r>${rPr}<w:delText xml:space="preserve">${encodeXml(find)}</w:delText></w:r></w:del>`)
  if (replacement) parts.push(`<w:ins w:id="${nextId()}" w:author="${safeAuthor}" w:date="${safeDate}"><w:r>${rPr}<w:t xml:space="preserve">${encodeXml(replacement)}</w:t></w:r></w:ins>`)
  if (suffix) parts.push(`<w:r>${rPr}<w:t xml:space="preserve">${encodeXml(suffix)}</w:t></w:r>`)
  const xml = paragraph.slice(0, runs[first].start) + parts.join('') + paragraph.slice(runs[last].end)
  return { xml, changed: true }
}

function applyDocxRedlines(file, edits, { author = 'Quorum', date = new Date().toISOString().replace(/\.\d+Z$/, 'Z') } = {}) {
  const abs = path.resolve(file)
  if (path.extname(abs).toLowerCase() !== '.docx') throw new Error('Only .docx documents are supported')
  const stat = fs.lstatSync(abs)
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('DOCX must be a regular file, not a symbolic link')
  if (!Array.isArray(edits) || !edits.length || edits.some(e => typeof e?.find !== 'string' || !e.find || typeof e?.replace !== 'string')) {
    throw new Error('Provide redline edits with nonempty find text and string replace text')
  }
  const original = fs.readFileSync(abs), files = unzipSync(original)
  if (!files['[Content_Types].xml'] || !files['word/document.xml']) throw new Error('The file is not a valid Word DOCX package')
  let docXml = Buffer.from(files['word/document.xml']).toString('utf8')
  const commentsXml = files['word/comments.xml'] ? Buffer.from(files['word/comments.xml']).toString('utf8') : ''
  let idCounter = nextXmlId([docXml, commentsXml])
  const nextId = () => idCounter++
  const applied = []
  for (const edit of edits) {
    let matched = false
    docXml = docXml.replace(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g, para => {
      if (matched) return para
      const r = redlineParagraph(para, edit.find, edit.replace, { author, date, nextId })
      if (!r.changed) return para
      matched = true
      return r.xml
    })
    if (!matched) throw new Error(`Redline target text not found: ${edit.find}`)
    applied.push({ find: edit.find, replace: edit.replace })
  }
  files['word/document.xml'] = Buffer.from(docXml, 'utf8')
  const output = zipSync(files, { level: 6 })
  const saved = atomicSwapDocx(abs, original, output)
  return { ...saved, author, date, redlines: applied.length }
}

// Native OOXML Word margin comments (word/comments.xml + document.xml.rels + [Content_Types].xml).
function addDocxComments(file, comments, { author = 'Quorum', initials = 'QR', date = new Date().toISOString().replace(/\.\d+Z$/, 'Z') } = {}) {
  const abs = path.resolve(file)
  if (path.extname(abs).toLowerCase() !== '.docx') throw new Error('Only .docx documents are supported')
  const stat = fs.lstatSync(abs)
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('DOCX must be a regular file, not a symbolic link')
  if (!Array.isArray(comments) || !comments.length || comments.some(c => typeof c?.anchor !== 'string' || !c.anchor.trim() || typeof c?.text !== 'string' || !c.text.trim())) {
    throw new Error('Provide comments with nonempty anchor text and comment text')
  }
  const original = fs.readFileSync(abs), files = unzipSync(original)
  if (!files['[Content_Types].xml'] || !files['word/document.xml']) throw new Error('The file is not a valid Word DOCX package')

  let docXml = Buffer.from(files['word/document.xml']).toString('utf8')
  let commentsXml = files['word/comments.xml']
    ? Buffer.from(files['word/comments.xml']).toString('utf8')
    : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"></w:comments>'
  let idCounter = nextXmlId([docXml, commentsXml])
  const safeAuthor = encodeXml(author)
  const safeInitials = encodeXml(initials)
  const safeDate = encodeXml(date)
  const added = []

  for (const c of comments) {
    const cid = idCounter++
    let matched = false
    docXml = docXml.replace(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g, para => {
      if (matched) return para
      const text = [...para.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map(m => decodeXml(m[1])).join('')
      if (!text.includes(c.anchor)) return para
      matched = true
      const pPrEnd = para.indexOf('</w:pPr>')
      const insertAt = pPrEnd >= 0 ? pPrEnd + '</w:pPr>'.length : para.indexOf('>') + 1
      const closeAt = para.lastIndexOf('</w:p>')
      return `${para.slice(0, insertAt)}<w:commentRangeStart w:id="${cid}"/>${para.slice(insertAt, closeAt)}<w:commentRangeEnd w:id="${cid}"/><w:r><w:commentReference w:id="${cid}"/></w:r></w:p>`
    })
    if (!matched) throw new Error(`Comment anchor text not found: ${c.anchor}`)
    const entry = `<w:comment w:id="${cid}" w:author="${safeAuthor}" w:date="${safeDate}" w:initials="${safeInitials}"><w:p><w:r><w:t xml:space="preserve">${encodeXml(c.text.trim())}</w:t></w:r></w:p></w:comment>`
    commentsXml = commentsXml.replace(/<\/w:comments>\s*$/, `${entry}</w:comments>`)
    added.push({ id: cid, anchor: c.anchor, text: c.text.trim() })
  }

  files['word/document.xml'] = Buffer.from(docXml, 'utf8')
  files['word/comments.xml'] = Buffer.from(commentsXml, 'utf8')

  let ctXml = Buffer.from(files['[Content_Types].xml']).toString('utf8')
  if (!ctXml.includes('/word/comments.xml')) {
    ctXml = ctXml.replace(/<\/Types>\s*$/, '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>')
    files['[Content_Types].xml'] = Buffer.from(ctXml, 'utf8')
  }

  let relsXml = files['word/_rels/document.xml.rels']
    ? Buffer.from(files['word/_rels/document.xml.rels']).toString('utf8')
    : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>'
  if (!relsXml.includes('relationships/comments')) {
    const relId = `rIdQuorumComments${Date.now().toString(36)}`
    relsXml = relsXml.replace(/<\/Relationships>\s*$/, `<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>`)
    files['word/_rels/document.xml.rels'] = Buffer.from(relsXml, 'utf8')
  }

  const output = zipSync(files, { level: 6 })
  const saved = atomicSwapDocx(abs, original, output)
  return { ...saved, author, date, comments: added }
}

function readDocxAnnotations(file) {
  const files = unzipSync(fs.readFileSync(path.resolve(file)))
  const docXml = files['word/document.xml'] ? Buffer.from(files['word/document.xml']).toString('utf8') : ''
  const commentsXml = files['word/comments.xml'] ? Buffer.from(files['word/comments.xml']).toString('utf8') : ''
  const insertions = [...docXml.matchAll(/<w:ins\b([^>]*)>([\s\S]*?)<\/w:ins>/g)].map(m => ({
    author: (m[1].match(/w:author="([^"]*)"/) || [])[1] || '',
    date: (m[1].match(/w:date="([^"]*)"/) || [])[1] || '',
    text: [...m[2].matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map(t => decodeXml(t[1])).join(''),
  }))
  const deletions = [...docXml.matchAll(/<w:del\b([^>]*)>([\s\S]*?)<\/w:del>/g)].map(m => ({
    author: (m[1].match(/w:author="([^"]*)"/) || [])[1] || '',
    date: (m[1].match(/w:date="([^"]*)"/) || [])[1] || '',
    text: [...m[2].matchAll(/<w:delText\b[^>]*>([\s\S]*?)<\/w:delText>/g)].map(t => decodeXml(t[1])).join(''),
  }))
  const comments = [...commentsXml.matchAll(/<w:comment\b([^>]*)>([\s\S]*?)<\/w:comment>/g)].map(m => ({
    id: (m[1].match(/w:id="([^"]*)"/) || [])[1] || '',
    author: (m[1].match(/w:author="([^"]*)"/) || [])[1] || '',
    date: (m[1].match(/w:date="([^"]*)"/) || [])[1] || '',
    text: [...m[2].matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map(t => decodeXml(t[1])).join(''),
  }))
  return { insertions, deletions, comments }
}

module.exports = {
  editDocx,
  editDocxStructure,
  replaceParagraph,
  extractDocxPlaceholders,
  verifyDocxPlaceholders,
  applyDocxRedlines,
  addDocxComments,
  readDocxAnnotations,
  PLACEHOLDER_RE,
}
