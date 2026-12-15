const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { LocalLibrary, formatLibraryResultsForPrompt } = require('../src/rag')
const { createWord } = require('../src/word')

test('LocalLibrary indexes markdown, DOCX, and PDF incrementally with hybrid semantic + BM25 search', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quorum-rag-'))
  const docsDir = path.join(tmp, 'corpus')
  const indexDir = path.join(tmp, 'rag-index')
  fs.mkdirSync(docsDir, { recursive: true })
  fs.writeFileSync(path.join(docsDir, 'renal.md'), '# Renal Autoregulation\n\nTubuloglomerular feedback stabilizes GFR via macula densa NaCl sensing.\n\n# Starling Forces\n\nNet filtration pressure depends on glomerular capillary hydrostatic pressure.\n', 'utf8')
  await createWord(path.join(docsDir, 'protocol.docx'), '# Wearable PPG Study\n\nPrimary endpoint is mean absolute error of nocturnal SpO2 against arterial blood gas.\n')
  fs.writeFileSync(path.join(docsDir, 'chapter.pdf'), '%PDF-1.4 mock', 'utf8')

  // Deterministic fake embedding function mapping domain keywords to orthogonal axes.
  const fakeEmbed = async texts => texts.map(t => {
    const s = t.toLowerCase()
    return [
      s.includes('macula') || s.includes('gfr') || s.includes('renal') ? 1 : 0.05,
      s.includes('spo2') || s.includes('wearable') || s.includes('ppg') ? 1 : 0.05,
      s.includes('frank-starling') || s.includes('preload') || s.includes('cardiac') ? 1 : 0.05,
    ]
  })
  const fakePdf = async () => 'Page one intro\fPage two Frank-Starling mechanism increases stroke volume with preload.'

  const lib = new LocalLibrary(indexDir)
  const col = lib.addCollection({ name: 'Physiology & Clinical', folder: docsDir })
  const first = await lib.indexCollection(col.id, { embedFn: fakeEmbed, extractPdf: fakePdf })
  assert.equal(first.indexedFiles, 3)
  assert.equal(first.skippedFiles, 0)
  assert.equal(first.mode, 'hybrid')
  assert.ok(first.totalChunks >= 3)

  // Second run skips unchanged files.
  const second = await lib.indexCollection(col.id, { embedFn: fakeEmbed, extractPdf: fakePdf })
  assert.equal(second.indexedFiles, 0)
  assert.equal(second.skippedFiles, 3)

  // Hybrid search finds exact PDF page citation and DOCX clinical endpoint.
  const cardiacRes = await lib.search('Frank-Starling stroke volume preload', { embedFn: fakeEmbed })
  assert.equal(cardiacRes.mode, 'hybrid')
  assert.equal(cardiacRes.results[0].fileName, 'chapter.pdf')
  assert.equal(cardiacRes.results[0].locator, 'p. 2')

  const clinicalRes = await lib.search('nocturnal SpO2 wearable primary endpoint', { embedFn: fakeEmbed })
  assert.equal(clinicalRes.results[0].fileName, 'protocol.docx')

  // Lexical fallback when embedFn throws (e.g., Ollama offline).
  const lexRes = await lib.search('macula densa GFR', { embedFn: async () => { throw new Error('Ollama offline') } })
  assert.equal(lexRes.mode, 'lexical')
  assert.equal(lexRes.results[0].fileName, 'renal.md')
  assert.match(formatLibraryResultsForPrompt(lexRes), /renal\.md/)

  fs.rmSync(tmp, { recursive: true, force: true })
})
