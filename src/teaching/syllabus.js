// Finding and replacing terms, dates and policies in a Word syllabus.
const fs = require('node:fs')
const path = require('node:path')
const { unzipSync } = require('fflate')
const { editDocx, editDocxStructure } = require('../docx_edit')
const { decodeXml, hashFile } = require('./common')

// ---------- Syllabus Reviser ----------

function scanSyllabusDocx(file) {
  const abs = path.resolve(file)
  if (path.extname(abs).toLowerCase() !== '.docx') throw new Error('Syllabus must be a .docx Word document')
  const st = fs.lstatSync(abs)
  if (!st.isFile() || st.isSymbolicLink()) throw new Error('Syllabus must be a regular file, not a symbolic link')
  const zip = unzipSync(fs.readFileSync(abs))
  if (!zip['[Content_Types].xml'] || !zip['word/document.xml']) throw new Error('The file is not a valid Word DOCX package')
  const targets = Object.keys(zip).filter(name => /^word\/(document|header\d*|footer\d*)\.xml$/i.test(name))
  const paragraphs = []
  const detectedTerms = new Set()
  const detectedDates = new Set()
  const detectedPolicies = []

  const termRe = /\b(?:Spring|Summer|Fall|Autumn|Winter)\s+20\d{2}\b/gi
  const dateRe = /\b(?:(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:,\s*20\d{2})?|\d{1,2}\/\d{1,2}\/\d{2,4})\b/gi
  const policyRe = /\b(grading|attendance|late\s+work|academic\s+integrity|accommodation|disability|office\s+hours|exam|final\s+exam|ai\s+policy|generative\s+ai)\b/i

  for (const part of targets) {
    const xml = Buffer.from(zip[part]).toString('utf8')
    for (const m of xml.matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)) {
      const text = [...m[0].matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map(t => decodeXml(t[1])).join('').trim()
      if (!text) continue
      paragraphs.push({ part, text })
      for (const tm of text.matchAll(termRe)) detectedTerms.add(tm[0])
      for (const dm of text.matchAll(dateRe)) detectedDates.add(dm[0])
      if (policyRe.test(text) && text.length < 300) detectedPolicies.push(text)
    }
  }
  return {
    path: abs,
    sha256: hashFile(abs),
    paragraphCount: paragraphs.length,
    detectedTerms: [...detectedTerms],
    detectedDates: [...detectedDates].slice(0, 60),
    detectedPolicyHeadings: detectedPolicies.slice(0, 30),
    preview: paragraphs.slice(0, 40).map(p => p.text),
  }
}

function applySyllabusRevisions(file, { replacements = [], structuralOperations = [] } = {}) {
  const abs = path.resolve(file)
  if (!replacements.length && !structuralOperations.length) {
    throw new Error('Provide at least one targeted replacement or structural operation to revise the syllabus')
  }
  const results = { path: abs, backups: [], replacements: null, structuralOperations: 0, verified: false }
  if (replacements.length) {
    const r = editDocx(abs, replacements, { requireEveryReplacement: true })
    results.replacements = r.replacements
    results.backups.push(r.backup)
  }
  if (structuralOperations.length) {
    const s = editDocxStructure(abs, structuralOperations)
    results.structuralOperations = s.operations
    results.backups.push(s.backup)
  }
  results.verified = true
  results.outputSha256 = hashFile(abs)
  return results
}

module.exports = {
  scanSyllabusDocx,
  applySyllabusRevisions,
}
