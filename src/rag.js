// On-device Semantic Library (RAG) using local Ollama embeddings (embeddinggemma) + BM25 lexical boost.
// 100% local (loopback Ollama + disk storage); safe inside local-only projects with zero cloud egress.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { randomUUID } = require('node:crypto')
const { parseDocxBlocks, parsePptxSlides } = require('./workbench')

const OLLAMA_EMBED_URL = 'http://127.0.0.1:11434/api/embed'
const DEFAULT_EMBED_MODEL = 'embeddinggemma:latest'
const SKIP_DIRS = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv', 'dist', 'build', '.quorum-backups', '.obsidian', '.trash'])
const SUPPORTED_EXT = new Set(['.pdf', '.docx', '.pptx', '.md', '.markdown', '.txt', '.csv', '.tsv', '.py', '.r', '.js', '.ts', '.tex', '.rmd', '.qmd', '.json'])
const MAX_FILE_BYTES = 120 * 1024 * 1024

const sha256File = file => {
  const h = crypto.createHash('sha256')
  h.update(fs.readFileSync(file))
  return h.digest('hex')
}

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(t => t.length >= 2)
}

function chunkText(text, { maxChars = 1100, overlap = 160 } = {}) {
  const clean = String(text || '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  if (!clean) return []
  if (clean.length <= maxChars) return [clean]
  const out = []
  let pos = 0
  while (pos < clean.length) {
    let end = Math.min(clean.length, pos + maxChars)
    if (end < clean.length) {
      const paraBreak = clean.lastIndexOf('\n\n', end)
      const sentBreak = clean.lastIndexOf('. ', end)
      if (paraBreak > pos + maxChars * 0.45) end = paraBreak
      else if (sentBreak > pos + maxChars * 0.5) end = sentBreak + 1
    }
    const piece = clean.slice(pos, end).trim()
    if (piece) out.push(piece)
    if (end >= clean.length) break
    pos = Math.max(pos + 1, end - overlap)
  }
  return out
}

// Extract structured segments with page/slide/section provenance for accurate citations.
async function extractDocumentSegments(file, { extractPdf } = {}) {
  const ext = path.extname(file).toLowerCase()
  const segments = []
  if (ext === '.pdf') {
    if (typeof extractPdf !== 'function') return []
    const raw = String(await extractPdf(file) || '')
    const pages = raw.split('\f')
    for (let i = 0; i < pages.length; i++) {
      const text = pages[i].trim()
      if (!text) continue
      for (const piece of chunkText(text)) {
        segments.push({ locator: `p. ${i + 1}`, page: i + 1, text: piece })
      }
    }
    return segments
  }
  if (ext === '.docx') {
    const parsed = parseDocxBlocks(fs.readFileSync(file))
    const blocks = Array.isArray(parsed) ? parsed : (parsed?.blocks || [])
    let section = 'Document'
    let buf = []
    const flush = () => {
      const joined = buf.join('\n').trim()
      buf = []
      if (!joined) return
      for (const piece of chunkText(joined)) segments.push({ locator: section, text: piece })
    }
    for (const b of blocks) {
      if (b.type === 'heading' && b.text) { flush(); section = b.text.slice(0, 80); buf.push(b.text) }
      else if (b.type === 'paragraph' && b.text) buf.push(b.text)
      else if (b.type === 'table' && Array.isArray(b.rows)) buf.push(b.rows.map(r => r.join(' | ')).join('\n'))
    }
    flush()
    return segments
  }
  if (ext === '.pptx') {
    const slides = parsePptxSlides(fs.readFileSync(file))
    for (const s of slides) {
      const body = [s.title, ...(s.bullets || []), s.notes ? `Notes: ${s.notes}` : ''].filter(Boolean).join('\n')
      for (const piece of chunkText(body)) {
        segments.push({ locator: `Slide ${s.number}${s.title ? `: ${s.title.slice(0, 50)}` : ''}`, page: s.number, text: piece })
      }
    }
    return segments
  }
  const raw = fs.readFileSync(file, 'utf8')
  if (ext === '.md' || ext === '.markdown') {
    const lines = raw.split(/\r?\n/)
    let section = path.basename(file)
    let buf = []
    const flush = () => {
      const joined = buf.join('\n').trim()
      buf = []
      if (!joined) return
      for (const piece of chunkText(joined)) segments.push({ locator: section, text: piece })
    }
    for (const ln of lines) {
      const hm = ln.match(/^#{1,4}\s+(.+)/)
      if (hm) { flush(); section = hm[1].trim().slice(0, 80); buf.push(ln) }
      else buf.push(ln)
    }
    flush()
    return segments
  }
  for (const piece of chunkText(raw)) segments.push({ locator: path.basename(file), text: piece })
  return segments
}

async function embedTexts(texts, { model = DEFAULT_EMBED_MODEL, fetchFn = fetch, batchSize = 24, signal } = {}) {
  const vectors = []
  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize).map(t => String(t || '').slice(0, 3500))
    const res = await fetchFn(OLLAMA_EMBED_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, input: batch, keep_alive: '3m' }),
      signal: signal || AbortSignal.timeout(30_000),
    })
    if (!res.ok) throw new Error(`Ollama embed failed (${res.status}): ${await res.text().catch(() => '')}`)
    const data = await res.json()
    const list = Array.isArray(data.embeddings) ? data.embeddings : (Array.isArray(data.embedding) ? [data.embedding] : [])
    if (list.length !== batch.length) throw new Error(`Ollama embed returned ${list.length} vectors for ${batch.length} chunks`)
    for (const v of list) vectors.push(normalizeVector(v))
  }
  return vectors
}

function normalizeVector(vec) {
  const arr = Float32Array.from(vec || [])
  let norm = 0
  for (let i = 0; i < arr.length; i++) norm += arr[i] * arr[i]
  norm = Math.sqrt(norm) || 1
  for (let i = 0; i < arr.length; i++) arr[i] /= norm
  return arr
}

function cosineSimilarity(a, b) {
  if (!a || !b || !a.length || a.length !== b.length) return 0
  let dot = 0
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i]
  return dot
}

function bm25Scores(queryTokens, chunks) {
  const N = chunks.length
  if (!N || !queryTokens.length) return new Float64Array(N)
  const k1 = 1.5, b = 0.75
  const docLens = new Float64Array(N)
  const docFreqs = new Map()
  const tfList = new Array(N)
  let totalLen = 0
  for (let i = 0; i < N; i++) {
    const toks = tokenize(`${chunks[i].fileName || ''} ${chunks[i].locator || ''} ${chunks[i].text || ''}`)
    docLens[i] = toks.length || 1
    totalLen += docLens[i]
    const tf = new Map()
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1)
    tfList[i] = tf
    for (const t of tf.keys()) docFreqs.set(t, (docFreqs.get(t) || 0) + 1)
  }
  const avgdl = totalLen / N
  const scores = new Float64Array(N)
  const uniqueQ = [...new Set(queryTokens)]
  for (let i = 0; i < N; i++) {
    let s = 0
    const tf = tfList[i], dl = docLens[i]
    for (const qt of uniqueQ) {
      const f = tf.get(qt) || 0
      if (!f) continue
      const df = docFreqs.get(qt) || 0
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5))
      s += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (dl / avgdl))))
    }
    scores[i] = s
  }
  return scores
}

function discoverIndexableFiles(root, { maxFiles = 600, maxDepth = 6 } = {}) {
  if (!root || !fs.existsSync(root)) return []
  const out = []
  const walk = (dir, depth) => {
    if (out.length >= maxFiles || depth < 0) return
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (out.length >= maxFiles) return
      if (e.isSymbolicLink() || SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) { walk(full, depth - 1); continue }
      if (!e.isFile()) continue
      if (!SUPPORTED_EXT.has(path.extname(e.name).toLowerCase())) continue
      try {
        const st = fs.statSync(full)
        if (st.size === 0 || st.size > MAX_FILE_BYTES) continue
        out.push({ path: full, rel: path.relative(root, full).split(path.sep).join('/'), name: e.name, size: st.size, mtimeMs: st.mtimeMs })
      } catch {}
    }
  }
  walk(path.resolve(root), maxDepth)
  return out
}

class LocalLibrary {
  constructor(baseDir) {
    this.baseDir = path.resolve(baseDir)
    this.metaFile = path.join(this.baseDir, 'collections.json')
    fs.mkdirSync(this.baseDir, { recursive: true })
  }

  _readMeta() {
    try { return JSON.parse(fs.readFileSync(this.metaFile, 'utf8')) } catch { return [] }
  }

  _writeMeta(list) {
    fs.mkdirSync(this.baseDir, { recursive: true })
    const tmp = `${this.metaFile}.${randomUUID()}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8')
    fs.renameSync(tmp, this.metaFile)
  }

  _colDir(id) { return path.join(this.baseDir, id) }

  listCollections() {
    return this._readMeta().map(c => ({ ...c, exists: fs.existsSync(c.folder) }))
  }

  addCollection({ name, folder, embedModel = DEFAULT_EMBED_MODEL } = {}) {
    if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) {
      throw new Error('Select an existing folder to add to your local library')
    }
    const resolved = path.resolve(folder)
    const list = this._readMeta()
    const existing = list.find(c => c.folder.toLowerCase() === resolved.toLowerCase())
    if (existing) return existing
    const item = {
      id: `lib_${randomUUID().slice(0, 8)}`,
      name: String(name || path.basename(resolved)).trim() || path.basename(resolved),
      folder: resolved,
      embedModel,
      createdAt: Date.now(),
      lastIndexedAt: null,
      fileCount: 0,
      chunkCount: 0,
      vectorDim: 0,
      mode: 'unindexed',
    }
    list.push(item)
    this._writeMeta(list)
    return item
  }

  removeCollection(id) {
    const list = this._readMeta().filter(c => c.id !== id)
    this._writeMeta(list)
    try { fs.rmSync(this._colDir(id), { recursive: true, force: true }) } catch {}
    return true
  }

  _loadCollectionData(id) {
    const dir = this._colDir(id)
    const manifestPath = path.join(dir, 'index.json')
    const vecPath = path.join(dir, 'vectors.bin')
    let manifest
    try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) } catch { return { files: {}, chunks: [], vectorDim: 0, vectors: new Float32Array(0) } }
    let vectors = new Float32Array(0)
    if (manifest.vectorDim > 0 && fs.existsSync(vecPath)) {
      const buf = fs.readFileSync(vecPath)
      vectors = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4))
    }
    return { files: manifest.files || {}, chunks: manifest.chunks || [], vectorDim: manifest.vectorDim || 0, vectors }
  }

  _saveCollectionData(id, { files, chunks, vectorDim, vectors }) {
    const dir = this._colDir(id)
    fs.mkdirSync(dir, { recursive: true })
    const manifestPath = path.join(dir, 'index.json')
    const vecPath = path.join(dir, 'vectors.bin')
    const tmpM = `${manifestPath}.${randomUUID()}.tmp`
    fs.writeFileSync(tmpM, JSON.stringify({ files, chunks, vectorDim }, null, 1), 'utf8')
    fs.renameSync(tmpM, manifestPath)
    if (vectorDim > 0 && vectors && vectors.length) {
      const tmpV = `${vecPath}.${randomUUID()}.tmp`
      fs.writeFileSync(tmpV, Buffer.from(vectors.buffer, vectors.byteOffset, vectors.byteLength))
      fs.renameSync(tmpV, vecPath)
    } else if (fs.existsSync(vecPath)) {
      try { fs.unlinkSync(vecPath) } catch {}
    }
  }

  async indexCollection(id, { extractPdf, embedFn = null, fetchFn = fetch, onProgress = () => {}, signal } = {}) {
    const list = this._readMeta()
    const col = list.find(c => c.id === id)
    if (!col) throw new Error('Collection not found')
    if (!fs.existsSync(col.folder)) throw new Error(`Folder no longer exists: ${col.folder}`)

    const prev = this._loadCollectionData(id)
    const discovered = discoverIndexableFiles(col.folder)
    const prevChunksByFile = new Map()
    for (let i = 0; i < prev.chunks.length; i++) {
      const ch = prev.chunks[i]
      if (!prevChunksByFile.has(ch.file)) prevChunksByFile.set(ch.file, [])
      const vec = prev.vectorDim > 0 ? prev.vectors.subarray(i * prev.vectorDim, (i + 1) * prev.vectorDim) : null
      prevChunksByFile.get(ch.file).push({ chunk: ch, vec })
    }

    const nextFiles = {}
    const keptRecords = []
    const newChunks = []
    let skipped = 0, indexed = 0, failed = 0

    for (let fi = 0; fi < discovered.length; fi++) {
      if (signal?.aborted) throw new Error('Indexing cancelled')
      const f = discovered[fi]
      onProgress({ collectionId: id, current: fi + 1, total: discovered.length, file: f.rel, stage: 'extract' })
      const prevMeta = prev.files[f.path]
      if (prevMeta && prevMeta.size === f.size && prevMeta.mtimeMs === f.mtimeMs && prevChunksByFile.has(f.path)) {
        nextFiles[f.path] = prevMeta
        for (const rec of prevChunksByFile.get(f.path)) keptRecords.push(rec)
        skipped++
        continue
      }
      try {
        const segs = await extractDocumentSegments(f.path, { extractPdf })
        const hash = sha256File(f.path)
        nextFiles[f.path] = { rel: f.rel, size: f.size, mtimeMs: f.mtimeMs, sha256: hash, chunks: segs.length }
        for (const seg of segs) {
          newChunks.push({
            id: `${id}:${f.rel}:${seg.locator}:${newChunks.length}`,
            collectionId: id,
            collectionName: col.name,
            file: f.path,
            rel: f.rel,
            fileName: f.name,
            locator: seg.locator,
            page: seg.page || null,
            text: seg.text,
          })
        }
        indexed++
      } catch {
        failed++
      }
    }

    let vectorDim = prev.vectorDim || 0
    let usedEmbeddings = false
    let embedWarning = null
    let newVecs = []

    const runEmbed = embedFn || ((texts) => embedTexts(texts, { model: col.embedModel || DEFAULT_EMBED_MODEL, fetchFn, signal }))
    if (newChunks.length) {
      onProgress({ collectionId: id, current: discovered.length, total: discovered.length, file: `Embedding ${newChunks.length} chunks...`, stage: 'embed' })
      try {
        newVecs = await runEmbed(newChunks.map(c => `${c.fileName} (${c.locator})\n${c.text}`))
        if (newVecs.length && newVecs[0]?.length) {
          vectorDim = newVecs[0].length
          usedEmbeddings = true
        }
      } catch (e) {
        embedWarning = `Embedded search unavailable (${e.message}); indexed for fast local keyword search.`
      }
    } else if (vectorDim > 0 && keptRecords.every(r => r.vec && r.vec.length === vectorDim)) {
      usedEmbeddings = true
    }

    // If embeddings became available for new chunks but old chunks lacked vectors (or dim changed), re-embed kept chunks too.
    const allChunks = [...keptRecords.map(r => r.chunk), ...newChunks]
    let packed = new Float32Array(0)
    if (vectorDim > 0) {
      const needsKeptEmbed = keptRecords.some(r => !r.vec || r.vec.length !== vectorDim)
      let keptVecs = keptRecords.map(r => r.vec)
      if (needsKeptEmbed && keptRecords.length) {
        try {
          keptVecs = await runEmbed(keptRecords.map(r => `${r.chunk.fileName} (${r.chunk.locator})\n${r.chunk.text}`))
          usedEmbeddings = true
        } catch (e) {
          vectorDim = 0
          embedWarning = `Partial embedding mismatch (${e.message}); using lexical index.`
        }
      }
      if (vectorDim > 0 && (!newChunks.length || newVecs.length === newChunks.length)) {
        packed = new Float32Array(allChunks.length * vectorDim)
        let offset = 0
        for (const v of keptVecs) { packed.set(v, offset); offset += vectorDim }
        for (const v of newVecs) { packed.set(v, offset); offset += vectorDim }
        usedEmbeddings = true
      } else {
        vectorDim = 0
      }
    }

    this._saveCollectionData(id, { files: nextFiles, chunks: allChunks, vectorDim, vectors: packed })

    col.lastIndexedAt = Date.now()
    col.fileCount = Object.keys(nextFiles).length
    col.chunkCount = allChunks.length
    col.vectorDim = vectorDim
    col.mode = vectorDim > 0 ? 'hybrid' : 'lexical'
    this._writeMeta(list)

    return {
      collection: col,
      indexedFiles: indexed,
      skippedFiles: skipped,
      failedFiles: failed,
      totalFiles: col.fileCount,
      totalChunks: col.chunkCount,
      mode: col.mode,
      warning: embedWarning,
    }
  }

  async search(query, { collectionIds = null, topK = 6, embedFn = null, fetchFn = fetch } = {}) {
    const q = String(query || '').trim()
    if (!q) return { mode: 'empty', query: q, results: [] }
    const cols = this._readMeta().filter(c => !collectionIds?.length || collectionIds.includes(c.id))
    if (!cols.length) return { mode: 'empty', query: q, results: [] }

    const allChunks = []
    const allVecs = []
    let sharedDim = 0
    for (const c of cols) {
      const data = this._loadCollectionData(c.id)
      if (!data.chunks.length) continue
      if (data.vectorDim > 0 && (sharedDim === 0 || sharedDim === data.vectorDim)) {
        sharedDim = data.vectorDim
        for (let i = 0; i < data.chunks.length; i++) {
          allChunks.push(data.chunks[i])
          allVecs.push(data.vectors.subarray(i * data.vectorDim, (i + 1) * data.vectorDim))
        }
      } else {
        for (const ch of data.chunks) { allChunks.push(ch); allVecs.push(null) }
      }
    }
    if (!allChunks.length) return { mode: 'empty', query: q, results: [] }

    const lexScores = bm25Scores(tokenize(q), allChunks)
    let maxLex = 0
    for (let i = 0; i < lexScores.length; i++) if (lexScores[i] > maxLex) maxLex = lexScores[i]

    let qVec = null
    let mode = 'lexical'
    if (sharedDim > 0) {
      try {
        const model = cols.find(c => c.embedModel)?.embedModel || DEFAULT_EMBED_MODEL
        const vecs = embedFn ? await embedFn([q]) : await embedTexts([q], { model, fetchFn })
        if (vecs[0]?.length === sharedDim) {
          qVec = normalizeVector(vecs[0])
          mode = 'hybrid'
        }
      } catch {
        mode = 'lexical'
      }
    }

    const scored = []
    for (let i = 0; i < allChunks.length; i++) {
      const lexNorm = maxLex > 0 ? lexScores[i] / maxLex : 0
      const sem = (qVec && allVecs[i]) ? Math.max(0, cosineSimilarity(qVec, allVecs[i])) : 0
      const score = mode === 'hybrid' ? (0.68 * sem + 0.32 * lexNorm) : lexNorm
      if (score <= 0.01) continue
      scored.push({ ...allChunks[i], score: Number(score.toFixed(4)), semanticScore: Number(sem.toFixed(4)), lexicalScore: Number(lexNorm.toFixed(4)) })
    }
    scored.sort((a, b) => b.score - a.score)
    return { mode, query: q, totalChunksSearched: allChunks.length, results: scored.slice(0, topK) }
  }
}

function formatLibraryResultsForPrompt(searchRes) {
  if (!searchRes?.results?.length) return 'No matching passages found in the local library.'
  const lines = [`Local library search (${searchRes.mode}, searched ${searchRes.totalChunksSearched} chunks):`]
  for (let i = 0; i < searchRes.results.length; i++) {
    const r = searchRes.results[i]
    lines.push(`\n[${i + 1}] ${r.collectionName} — ${r.rel} (${r.locator}, score ${r.score})\n${r.text}`)
  }
  return lines.join('\n')
}

module.exports = {
  DEFAULT_EMBED_MODEL,
  LocalLibrary,
  chunkText,
  tokenize,
  extractDocumentSegments,
  embedTexts,
  normalizeVector,
  cosineSimilarity,
  bm25Scores,
  discoverIndexableFiles,
  formatLibraryResultsForPrompt,
}
