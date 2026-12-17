// Small helpers shared by the teaching tools.
const fs = require('node:fs')
const crypto = require('node:crypto')

const encodeXml = text => String(text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

const SUBMISSION_EXT = /\.(txt|md|markdown|docx|pdf)$/i

const MAX_SUBMISSION_FILES = 150

const MAX_SUBMISSION_BYTES = 10 * 1024 * 1024

const decodeXml = text => text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
  return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e.toLowerCase()]
})

function csvCell(value) {
  const s = String(value ?? '')
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function hashFile(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

// ---------- Canvas Quiz Exam FRQ Grader & Prior-Exam Calibration (Local-Only) ----------

const HTML_NAMED_ENTITIES = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  ndash: '-', mdash: '-', minus: '-', plusmn: '+/-', times: 'x',
  alpha: 'alpha', beta: 'beta', gamma: 'gamma', delta: 'delta', mu: 'u',
  deg: ' deg', lsquo: "'", rsquo: "'", ldquo: '"', rdquo: '"', hellip: '...',
}

function stripHtmlToText(html) {
  let s = String(html ?? '')
  if (!s) return ''
  s = s
    .replace(/<\s*img\b[^>]*\balt\s*=\s*["']([^"']+)["'][^>]*>/gi, ' $1 ')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|li|tr|h[1-6]|blockquote)\s*>/gi, '\n')
    .replace(/<\s*li\b[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, ent) => {
      if (ent[0] === '#') {
        const code = ent[1].toLowerCase() === 'x' ? parseInt(ent.slice(2), 16) : Number(ent.slice(1))
        return Number.isFinite(code) ? String.fromCodePoint(code) : ' '
      }
      return HTML_NAMED_ENTITIES[ent.toLowerCase()] ?? m
    })
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
  return s
}

module.exports = {
  encodeXml,
  SUBMISSION_EXT,
  MAX_SUBMISSION_FILES,
  MAX_SUBMISSION_BYTES,
  decodeXml,
  csvCell,
  hashFile,
  stripHtmlToText,
}
