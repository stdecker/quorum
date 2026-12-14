const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell } = require('docx')
async function createWord(file, markdown) {
  const { marked } = await import('marked')
  const plain = s => String(s || '')
  const runs = tokens => (tokens || []).flatMap(t => {
    if (t.type === 'strong' || t.type === 'em') return [new TextRun({ text: plain(t.text), bold: t.type === 'strong', italics: t.type === 'em' })]
    return [new TextRun({ text: plain(t.text ?? t.raw) })]
  })
  const para = (t, opts = {}) => new Paragraph({ ...opts, children: runs(t.tokens || [{ text: t.text ?? t.raw }]) })
  const children = []
  for (const t of marked.lexer(markdown)) {
    if (t.type === 'space') continue
    if (t.type === 'heading') children.push(para(t, { heading: HeadingLevel['HEADING_' + Math.min(t.depth, 6)] }))
    else if (t.type === 'table') children.push(new Table({ rows: [t.header, ...t.rows].map(row => new TableRow({ children: row.map(cell => new TableCell({ children: [para(cell)] })) })) }))
    else if (t.type === 'list') for (const [i, item] of t.items.entries()) children.push(new Paragraph({ text: `${t.ordered ? (Number(t.start) + i) + '.' : '\u2022'} ${item.text}` }))
    else children.push(para(t))
  }
  const data = await Packer.toBuffer(new Document({ sections: [{ children }] }))
  if (data.subarray(0, 2).toString() !== 'PK' || !data.includes(Buffer.from('word/document.xml'))) throw new Error('Invalid DOCX output')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`)
  try {
    fs.writeFileSync(temp, data, { flag: 'wx' })
    if (fs.statSync(temp).size !== data.length) throw new Error('Word file verification failed')
    // Linking publishes a complete file atomically and fails if the destination already exists.
    // Fall back to exclusive copy on filesystems/environments where hardlinks are restricted.
    try {
      fs.linkSync(temp, file)
    } catch (e) {
      if (e.code === 'EEXIST') throw e
      if (['EPERM', 'EXDEV', 'ENOTSUP', 'EACCES'].includes(e.code)) {
        fs.copyFileSync(temp, file, fs.constants.COPYFILE_EXCL)
        if (fs.statSync(file).size !== data.length) { try { fs.unlinkSync(file) } catch {}; throw new Error('Word file copy verification failed') }
      } else throw e
    }
  } finally {
    try { fs.unlinkSync(temp) } catch (e) { if (e.code !== 'ENOENT') throw e }
  }
}
module.exports = { createWord }
