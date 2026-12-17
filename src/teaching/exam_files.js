// Reading Word rubrics and Canvas quiz exports, and matching their questions.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { parseDelimited, parseDocxBlocks } = require('../workbench')
const { hashFile, stripHtmlToText } = require('./common')
const { slug } = require('./assignments')
const { splitFillBlankResponse, normalizeBlankToken, detectCommutativeBlanks, damerauLevenshtein, stemPhysiologyWord } = require('./answer_audit')

const MATCH_STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'how', 'what', 'why', 'are', 'does', 'into',
  'your', 'answer', 'include', 'describe', 'explain', 'discuss', 'briefly', 'broadly', 'each', 'both',
  'such', 'their', 'these', 'those', 'which', 'where', 'when', 'based', 'also', 'more', 'most', 'can',
  'will', 'may', 'about', 'they', 'them', 'then', 'than', 'between', 'through', 'under', 'body', 'cell',
  'cells', 'system', 'process', 'role', 'roles', 'function', 'functions', 'prompt', 'canvas', 'choose', 'one',
])

function normalizePromptText(text) {
  return stripHtmlToText(text)
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u207a]/g, '+').replace(/[\u207b]/g, '-')
    .replace(/[\u2080-\u2089]/g, ch => String(ch.charCodeAt(0) - 0x2080))
    .replace(/[\u2070\u00b9\u00b2\u00b3\u2074-\u2079]/g, ch => ({ '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9' })[ch] || '')
    .toLowerCase()
}

function promptTokens(text) {
  const norm = normalizePromptText(text)
  const words = norm.match(/[a-z0-9][a-z0-9+-]*/g) || []
  const set = new Set()
  for (const w of words) {
    if (w.length < 2) continue
    if (MATCH_STOPWORDS.has(w)) continue
    set.add(w)
  }
  return set
}

function promptSimilarity(aText, bText) {
  const aNorm = normalizePromptText(aText).replace(/\s+/g, ' ').trim()
  const bNorm = normalizePromptText(bText).replace(/\s+/g, ' ').trim()
  if (!aNorm || !bNorm) return 0
  if (aNorm === bNorm) return 1
  if (aNorm.length >= 24 && bNorm.length >= 24 && (aNorm.includes(bNorm) || bNorm.includes(aNorm))) return 0.95
  const aTok = promptTokens(aNorm)
  const bTok = promptTokens(bNorm)
  if (!aTok.size || !bTok.size) return 0
  let inter = 0
  for (const t of aTok) if (bTok.has(t)) inter++
  const dice = (2 * inter) / (aTok.size + bTok.size)
  const containment = inter / Math.min(aTok.size, bTok.size)
  return Math.round((0.65 * dice + 0.35 * containment) * 1000) / 1000
}

function parseRubricDocx(fileOrBuf) {
  let buf, filePath = null
  if (Buffer.isBuffer(fileOrBuf)) {
    buf = fileOrBuf
  } else {
    filePath = path.resolve(String(fileOrBuf || ''))
    if (path.extname(filePath).toLowerCase() !== '.docx') throw new Error('Rubric file must be a .docx Word document')
    const st = fs.lstatSync(filePath)
    if (!st.isFile() || st.isSymbolicLink()) throw new Error('Rubric must be a regular file, not a symbolic link')
    buf = fs.readFileSync(filePath)
  }
  const blocks = parseDocxBlocks(buf)
  let title = filePath ? path.basename(filePath, '.docx') : 'Exam Rubric'
  const introLines = []
  const questions = []
  let current = null

  const parseCriteriaTable = rows => {
    if (!Array.isArray(rows) || rows.length < 2) return []
    const hdr = rows[0].map(h => String(h || '').trim().toLowerCase())
    const nameCol = Math.max(0, hdr.findIndex(h => /criterion|criteria|category|item/i.test(h)))
    const descCol = hdr.findIndex(h => /full\s*credit|description|expect|requirement/i.test(h))
    let ptsCol = hdr.findIndex(h => /point|pts?|weight|max|score/i.test(h))
    const keyCol = hdr.findIndex(h => /key\s*term|keyword|concept|example/i.test(h))
    if (ptsCol < 0) ptsCol = hdr.length >= 3 ? 2 : 1

    const criteria = []
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i].map(c => String(c || '').trim())
      const name = r[nameCol] || ''
      if (!name || /^total\b/i.test(name)) continue
      const ptsStr = r[ptsCol] || ''
      const ptsMatch = ptsStr.match(/(\d+(?:\.\d+)?)/)
      const maxPoints = ptsMatch ? Number(ptsMatch[1]) : 0
      if (!Number.isFinite(maxPoints) || maxPoints <= 0) continue
      const fullCredit = descCol >= 0 ? (r[descCol] || '') : ''
      const keyTerms = keyCol >= 0 ? (r[keyCol] || '') : ''
      const descParts = [fullCredit, keyTerms ? `Key terms (examples, not checklist): ${keyTerms}` : ''].filter(Boolean)
      criteria.push({
        id: slug(name, criteria.length + 1),
        name,
        maxPoints: Math.round(maxPoints * 1000) / 1000,
        fullCredit,
        keyTerms,
        description: descParts.join(' | ') || name,
      })
    }
    return criteria
  }

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    if (b.type === 'table') {
      const criteria = parseCriteriaTable(b.rows)
      if (!criteria.length) continue
      if (!current) {
        current = { number: questions.length + 1, title: `Question ${questions.length + 1}`, prompt: '', notes: [], criteria: [] }
        questions.push(current)
      }
      current.criteria.push(...criteria)
      continue
    }
    const text = String(b.text || '').trim()
    if (!text) continue
    const numHeading = text.match(/^(\d+)[.)]\s+(.+)$/)
    const isQuestionHeader = (b.type === 'heading' && b.level >= 2) || (numHeading && (b.type === 'heading' || text.length < 120))
    if (isQuestionHeader) {
      const qNum = numHeading ? Number(numHeading[1]) : questions.length + 1
      const qTitle = numHeading ? numHeading[2].trim() : text
      current = { number: qNum, title: qTitle, prompt: '', notes: [], criteria: [] }
      questions.push(current)
      continue
    }
    if (!current) {
      if (i === 0 && !introLines.length && text.length < 120) title = text
      else introLines.push(text)
    } else if (/^prompt(?:\s*\([^)]*\))?\s*:/i.test(text)) {
      current.prompt = text.replace(/^prompt(?:\s*\([^)]*\))?\s*:\s*/i, '').trim()
    } else {
      current.notes.push(text)
    }
  }

  const cleanQuestions = questions
    .filter(q => q.criteria.length > 0)
    .map((q, idx) => {
      const totalMaxPoints = Math.round(q.criteria.reduce((sum, c) => sum + c.maxPoints, 0) * 1000) / 1000
      return {
        id: `q${q.number || idx + 1}_${slug(q.title, idx + 1)}`,
        number: q.number || idx + 1,
        title: q.title,
        prompt: q.prompt || q.title,
        notes: q.notes.join('\n'),
        criteria: q.criteria,
        totalMaxPoints,
      }
    })

  if (!cleanQuestions.length) {
    throw new Error('Could not find any rubric question tables in the Word document (expected tables with Criterion / Points columns).')
  }
  const globalInstructions = introLines.join('\n')
  const halfCreditOnly = /\bhalf\s+credit\b/i.test(globalInstructions)
  return {
    title,
    filePath,
    sha256: filePath ? hashFile(filePath) : crypto.createHash('sha256').update(buf).digest('hex'),
    globalInstructions,
    halfCreditOnly,
    questions: cleanQuestions,
  }
}

function mergeRubricDocs(docs) {
  const valid = (docs || []).filter(d => d && Array.isArray(d.questions) && d.questions.length > 0)
  if (!valid.length) throw new Error('No valid Word rubric (.docx) files provided')
  if (valid.length === 1) {
    const d = valid[0]
    return {
      ...d,
      sourceFiles: d.filePath ? [d.filePath] : [],
      sourceCount: 1,
      questions: d.questions.map(q => ({ ...q, sourceRubricTitle: q.sourceRubricTitle || d.title })),
    }
  }
  const usedIds = new Set()
  const mergedQuestions = []
  const seenInstructions = new Set()
  const mergedInstructions = []
  let halfCreditOnly = false
  const titles = []
  const sourceFiles = []
  const hashes = []
  for (let di = 0; di < valid.length; di++) {
    const d = valid[di]
    titles.push(d.title || `Rubric ${di + 1}`)
    if (d.filePath) sourceFiles.push(d.filePath)
    if (d.sha256) hashes.push(d.sha256)
    if (d.halfCreditOnly) halfCreditOnly = true
    for (const line of String(d.globalInstructions || '').split('\n')) {
      const clean = line.trim()
      if (!clean) continue
      const key = clean.toLowerCase()
      if (!seenInstructions.has(key)) { seenInstructions.add(key); mergedInstructions.push(clean) }
    }
    const shortTag = String(d.title || `R${di + 1}`).replace(/\s*(?:Free Response|FRQ)?\s*Rubric(?:\s*\([^)]*\))?/i, '').trim() || `Rubric ${di + 1}`
    for (const q of d.questions) {
      let qid = q.id
      if (usedIds.has(qid)) qid = `r${di + 1}_${q.id}`
      while (usedIds.has(qid)) qid = `${qid}_${mergedQuestions.length + 1}`
      usedIds.add(qid)
      mergedQuestions.push({
        ...q,
        id: qid,
        sourceRubricTitle: shortTag,
        sourceFile: d.filePath || '',
      })
    }
  }
  const combinedHash = crypto.createHash('sha256').update(hashes.sort().join('|')).digest('hex')
  return {
    title: `${valid.length} Rubrics Combined (${titles.map(t => t.replace(/\s*(?:Free Response|FRQ)?\s*Rubric(?:\s*\([^)]*\))?/i, '').trim() || t).join(' + ')})`,
    filePath: sourceFiles[0] || '',
    sourceFiles,
    sourceCount: valid.length,
    sha256: combinedHash,
    globalInstructions: mergedInstructions.join('\n'),
    halfCreditOnly,
    questions: mergedQuestions,
  }
}

function parseRubricDocxFiles(files) {
  const paths = [...new Set((Array.isArray(files) ? files : [files]).filter(f => f && fs.existsSync(f)))]
  if (!paths.length) throw new Error('Choose at least one Word rubric (.docx) first')
  return mergeRubricDocs(paths.map(f => parseRubricDocx(f)))
}

function parseCanvasQuizAnalysis(csvText, { fileName = '', rubricQuestions = null } = {}) {
  const rows = parseDelimited(String(csvText || ''), ',')
  if (rows.length < 2) throw new Error('Canvas Quiz Student Analysis CSV needs a header row and at least one student row')
  const headers = rows[0].map(h => String(h || '').trim())
  const lowerHeaders = headers.map(h => h.toLowerCase())

  const isNewQuizzes = lowerHeaders.includes('itemid') && lowerHeaders.includes('itemtype') && lowerHeaders.includes('earnedpoints')
  const isClassicQuizzes = !isNewQuizzes && lowerHeaders[0] === 'name' && lowerHeaders.includes('id') && lowerHeaders.includes('attempt')
  if (!isNewQuizzes && !isClassicQuizzes) {
    throw new Error('CSV does not look like a Canvas Quiz Student Analysis Report (Classic or New Quizzes)')
  }

  const colOf = (...names) => {
    for (const n of names) {
      const idx = lowerHeaders.indexOf(n.toLowerCase())
      if (idx >= 0) return idx
    }
    return -1
  }

  const nameCol = colOf('name')
  const idCol = colOf('id')
  const sisCol = colOf('sisid', 'sis_id')
  const secCol = colOf('sectionnames', 'section')
  const subCol = colOf('submitted')
  const attCol = colOf('attempt')
  const ptsPossCol = colOf('pointspossible')
  const overallCol = colOf('overallscore', 'score')

  const dataRows = rows.slice(1).filter(r => r.some(c => String(c || '').trim() !== ''))
  const students = dataRows.map((r, idx) => ({
    rowIndex: idx,
    name: nameCol >= 0 ? String(r[nameCol] || '').trim() : `Student ${idx + 1}`,
    canvasId: idCol >= 0 ? String(r[idCol] || '').trim() : String(idx + 1),
    sisId: sisCol >= 0 ? String(r[sisCol] || '').trim() : '',
    section: secCol >= 0 ? String(r[secCol] || '').trim() : '',
    submitted: subCol >= 0 ? String(r[subCol] || '').trim() : '',
    attempt: attCol >= 0 ? String(r[attCol] || '').trim() : '1',
    pointsPossible: ptsPossCol >= 0 && r[ptsPossCol] !== '' && Number.isFinite(Number(r[ptsPossCol])) ? Number(r[ptsPossCol]) : null,
    overallScore: overallCol >= 0 && r[overallCol] !== '' && Number.isFinite(Number(r[overallCol])) ? Number(r[overallCol]) : null,
    autoGradedOtherPoints: 0,
  }))

  const essayQuestions = []
  const fillBlankQuestions = []
  const objectiveQuestions = []

  if (isNewQuizzes) {
    const groups = []
    for (let c = 0; c + 4 < headers.length; c++) {
      if (lowerHeaders[c] === 'itemid' && lowerHeaders[c + 1] === 'itemtype' && lowerHeaders[c + 3] === 'earnedpoints' && lowerHeaders[c + 4] === 'status') {
        const rawHeader = String(headers[c + 2] || '')
        const prompt = stripHtmlToText(rawHeader)
        let itemId = ''
        let itemType = ''
        let maxObserved = 0
        for (const r of dataRows) {
          if (!itemId && r[c]) itemId = String(r[c]).trim()
          if (!itemType && r[c + 1]) itemType = String(r[c + 1]).trim().toLowerCase()
          const ep = Number(r[c + 3])
          if (Number.isFinite(ep) && ep > maxObserved) maxObserved = ep
        }
        groups.push({ itemIdCol: c, itemTypeCol: c + 1, promptCol: c + 2, pointsCol: c + 3, statusCol: c + 4, itemId, itemType, rawHeader, prompt, maxObserved })
        c += 4
      }
    }

    for (const g of groups) {
      if (g.itemType !== 'essay') {
        for (let ri = 0; ri < dataRows.length; ri++) {
          const ep = Number(dataRows[ri][g.pointsCol])
          if (Number.isFinite(ep)) students[ri].autoGradedOtherPoints = Math.round((students[ri].autoGradedOtherPoints + ep) * 10000) / 10000
        }
        const key = `item_${g.itemId || g.promptCol}`
        const maxPts = g.maxObserved > 0 ? Math.round(g.maxObserved * 1000) / 1000 : 1
        if (/fill|blank|short/i.test(g.itemType)) {
          const fbResponses = []
          const fullCreditCounts = new Map()
          const fullBlankArrays = []
          let fullCount = 0, missCount = 0, blankCount = 0
          for (let ri = 0; ri < dataRows.length; ri++) {
            const r = dataRows[ri]
            const rawAns = String(r[g.promptCol] ?? '')
            const statusRaw = String(r[g.statusCol] || '').trim()
            const statusLow = statusRaw.toLowerCase()
            const epRaw = String(r[g.pointsCol] ?? '').trim()
            const earnedPoints = epRaw !== '' && Number.isFinite(Number(epRaw)) ? Number(epRaw) : null
            if ((statusLow === 'not attempted' || statusLow === 'unassigned') && !stripHtmlToText(rawAns)) continue
            const blanks = splitFillBlankResponse(rawAns)
            const hasAnyText = blanks.some(b => b.length > 0)
            const isBlank = statusLow === 'no answer' || !hasAnyText
            if (isBlank) blankCount++
            else if (earnedPoints !== null && earnedPoints >= maxPts - 0.001 && maxPts > 0) {
              fullCount++
              const sig = blanks.join(' | ')
              fullCreditCounts.set(sig, (fullCreditCounts.get(sig) || 0) + 1)
              fullBlankArrays.push(blanks)
            } else {
              missCount++
            }
            fbResponses.push({
              rowIndex: ri,
              studentName: students[ri].name,
              canvasId: students[ri].canvasId,
              sisId: students[ri].sisId,
              section: students[ri].section,
              rawText: rawAns,
              blanks,
              isBlank,
              status: statusRaw || (isBlank ? 'No Answer' : 'Graded'),
              earnedPoints: earnedPoints ?? 0,
            })
          }
          const promptBlankMatches = g.prompt.match(/`blank\d+`/gi) || []
          const modalLen = fullBlankArrays.length
            ? fullBlankArrays.reduce((m, a) => { m.set(a.length, (m.get(a.length) || 0) + 1); return m }, new Map())
            : null
          const inferredLen = modalLen ? [...modalLen.entries()].sort((a, b) => b[1] - a[1])[0][0] : 0
          const blankCountSlots = Math.max(1, promptBlankMatches.length || inferredLen || (fbResponses[0]?.blanks?.length || 1))
          const acceptedSequences = [...fullCreditCounts.entries()]
            .sort((a, b) => b[1] - a[1])
            .map(([sig, count]) => ({ blanks: fullBlankArrays.find(arr => arr.join(' | ') === sig) || sig.split(' | '), count }))
          const acceptedPerBlank = Array.from({ length: blankCountSlots }, (_, bi) => {
            const seen = new Map()
            for (const seq of acceptedSequences) {
              const v = String(seq.blanks[bi] || '').trim()
              if (v) seen.set(v, (seen.get(v) || 0) + seq.count)
            }
            const ranked = [...seen.entries()].sort((a, b) => b[1] - a[1])
            // Filter out 1-off manually-forgiven typos (count === 1) that are edit-distance 1-2 from a dominant canonical key (count >= 3)
            const canonical = []
            for (const [val, cnt] of ranked) {
              if (cnt === 1 && canonical.length > 0 && ranked[0][1] >= 3) {
                const vNorm = normalizeBlankToken(val)
                const isLikelyForgivenTypo = canonical.some(c => {
                  const cNorm = normalizeBlankToken(c)
                  return vNorm !== cNorm && vNorm.length >= 5 && damerauLevenshtein(vNorm, cNorm) <= 2 && stemPhysiologyWord(vNorm) !== stemPhysiologyWord(cNorm)
                })
                if (isLikelyForgivenTypo) continue
              }
              canonical.push(val)
            }
            return canonical
          })
          const isOrderedSequence = blankCountSlots >= 4 && /\b(path\s+of|in\s+order|correct\s+order|order\s+of|steps\s+of|rank\s+the\s+order|sequence)\b/i.test(g.prompt)
          const canonicalKeyBlanks = acceptedSequences[0]?.blanks || acceptedPerBlank.map(a => a[0] || '')
          const avgKeyBlankLen = canonicalKeyBlanks.length
            ? canonicalKeyBlanks.reduce((s, b) => s + String(b || '').trim().length, 0) / canonicalKeyBlanks.length
            : 0
          // Distinguish fixed-option Canvas dropdown ordering (long phrases or 100% closed vocabulary) from free-typed paths (like Path of Blood)
          const canonicalVocab = new Set(canonicalKeyBlanks.map(b => normalizeBlankToken(b)).filter(Boolean))
          const nonBlankMisses = fbResponses.filter(r => !r.isBlank && r.earnedPoints < maxPts - 0.001)
          const allMissesFromClosedVocab = nonBlankMisses.length >= 2 && canonicalVocab.size >= 4 &&
            nonBlankMisses.every(r => r.blanks.every(b => !b || canonicalVocab.has(normalizeBlankToken(b))))
          const isDropdownSequence = isOrderedSequence && (avgKeyBlankLen > 22 || allMissesFromClosedVocab)
          const isTypedSequence = isOrderedSequence && !isDropdownSequence
          const isCommutative = !isOrderedSequence && blankCountSlots >= 2 && blankCountSlots <= 3 && (
            detectCommutativeBlanks(acceptedSequences) ||
            /\b(between|made\s+up\s+of|consists?\s+of|composed\s+of)\s+`blank1`\s+and\s+`blank2`/i.test(g.prompt)
          )
          // Capture any word stem immediately preceding each `blankN` (e.g. "hydro`blank3`")
          const blankPrefixes = []
          const prefixRe = /([A-Za-z]+)`blank(\d+)`/g
          let pm
          while ((pm = prefixRe.exec(g.prompt)) !== null) {
            blankPrefixes[Number(pm[2]) - 1] = pm[1].toLowerCase()
          }
          fillBlankQuestions.push({
            key,
            itemId: g.itemId || String(g.promptCol),
            itemType: g.itemType,
            prompt: g.prompt,
            maxPoints: maxPts,
            blankCount: blankCountSlots,
            blankPrefixes,
            isOrderedSequence,
            isTypedSequence,
            isDropdownSequence,
            isCommutative,
            assignedCount: fbResponses.length,
            fullCreditCount: fullCount,
            missedCount: missCount,
            blankCountResponses: blankCount,
            acceptedSequences,
            acceptedPerBlank,
            responses: fbResponses,
          })
        } else {
          // Track objective item statistics (choice, multi-answer, matching, etc.) for key-anomaly detection
          let attemptedCount = 0, fullCreditCount = 0, partialCount = 0, zeroCount = 0
          const respFreq = new Map()
          const fullRespFreq = new Map()
          for (let ri = 0; ri < dataRows.length; ri++) {
            const r = dataRows[ri]
            const statusLow = String(r[g.statusCol] || '').trim().toLowerCase()
            const ans = stripHtmlToText(r[g.promptCol])
            const epRaw = String(r[g.pointsCol] ?? '').trim()
            const ep = epRaw !== '' && Number.isFinite(Number(epRaw)) ? Number(epRaw) : null
            if ((statusLow === 'not attempted' || statusLow === 'unassigned') && !ans) continue
            if (statusLow === 'no answer' || !ans) continue
            attemptedCount++
            const isFull = ep !== null && ep >= maxPts - 0.001 && maxPts > 0
            if (isFull) {
              fullCreditCount++
              fullRespFreq.set(ans, (fullRespFreq.get(ans) || 0) + 1)
            } else if (ep !== null && ep > 0) {
              partialCount++
            } else {
              zeroCount++
            }
            respFreq.set(ans, { count: (respFreq.get(ans)?.count || 0) + 1, isFull: (respFreq.get(ans)?.isFull || isFull) })
          }
          if (attemptedCount > 0) {
            const topResponses = [...respFreq.entries()]
              .sort((a, b) => b[1].count - a[1].count)
              .slice(0, 5)
              .map(([text, meta]) => ({ text: text.slice(0, 220), count: meta.count, pct: Math.round((meta.count / attemptedCount) * 1000) / 10, isFull: meta.isFull }))
            objectiveQuestions.push({
              key,
              itemId: g.itemId || String(g.promptCol),
              itemType: g.itemType || 'objective',
              prompt: g.prompt,
              maxPoints: maxPts,
              attemptedCount,
              fullCreditCount,
              partialCount,
              zeroCount,
              fullCreditPct: Math.round((fullCreditCount / attemptedCount) * 1000) / 10,
              topKeyedAnswer: [...fullRespFreq.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]?.slice(0, 220) || '',
              topResponses,
            })
          }
        }
        continue
      }
      const key = `item_${g.itemId || g.promptCol}`
      const responses = []
      let gradedCount = 0, ungradedCount = 0, blankCount = 0
      for (let ri = 0; ri < dataRows.length; ri++) {
        const r = dataRows[ri]
        const rawResp = String(r[g.promptCol] ?? '')
        const cleanText = stripHtmlToText(rawResp)
        const statusRaw = String(r[g.statusCol] || '').trim()
        const statusLow = statusRaw.toLowerCase()
        const epRaw = String(r[g.pointsCol] ?? '').trim()
        const earnedPoints = epRaw !== '' && Number.isFinite(Number(epRaw)) ? Number(epRaw) : null

        // Randomized exam pool: student never received this question.
        if ((statusLow === 'not attempted' || statusLow === 'unassigned') && !cleanText) continue

        const isBlank = statusLow === 'no answer' || !cleanText
        const isExplicitUngraded = /not\s*graded|ungraded|pending|needs\s*grading/i.test(statusLow)
        const isGraded = !isBlank && !isExplicitUngraded && (statusLow === 'graded' || earnedPoints !== null)
        if (isBlank) blankCount++
        else if (isGraded) gradedCount++
        else ungradedCount++

        responses.push({
          rowIndex: ri,
          studentName: students[ri].name,
          canvasId: students[ri].canvasId,
          sisId: students[ri].sisId,
          section: students[ri].section,
          text: cleanText,
          isBlank,
          status: statusRaw || (isBlank ? 'No Answer' : (isGraded ? 'Graded' : 'Ungraded')),
          earnedPoints,
          isGraded,
        })
      }
      essayQuestions.push({
        key,
        itemId: g.itemId || String(g.promptCol),
        prompt: g.prompt,
        maxPoints: g.maxObserved > 1 ? Math.ceil(g.maxObserved) : 1,
        assignedCount: responses.length,
        gradedCount,
        ungradedCount,
        blankCount,
        responses,
      })
    }
  } else {
    // Canvas Classic Quizzes: alternating "<qid>: <stem>", "<points_possible>"
    const startCol = Math.max(attCol, subCol, secCol, idCol) + 1
    const pairs = []
    for (let c = startCol; c + 1 < headers.length; c++) {
      const h = headers[c]
      const nextH = headers[c + 1]
      const qMatch = h.match(/^(\d+)\s*:\s*([\s\S]+)$/)
      const ptsPoss = Number(nextH)
      if (qMatch && Number.isFinite(ptsPoss) && ptsPoss > 0) {
        pairs.push({ respCol: c, ptsCol: c + 1, itemId: qMatch[1], prompt: stripHtmlToText(qMatch[2]), maxPoints: ptsPoss })
        c++
      }
    }

    const rubricPrompts = Array.isArray(rubricQuestions) ? rubricQuestions.map(q => `${q.title} ${q.prompt}`) : []
    for (const p of pairs) {
      const nonEmpty = dataRows.map(r => stripHtmlToText(r[p.respCol])).filter(Boolean)
      const avgLen = nonEmpty.length ? nonEmpty.reduce((s, t) => s + t.length, 0) / nonEmpty.length : 0
      const hasHtmlP = dataRows.some(r => /<p\b/i.test(String(r[p.respCol] || '')))
      const looksAutoGraded = /class=['"]question_input['"]|`blank\d+`|^match the following/i.test(p.prompt) ||
        nonEmpty.slice(0, 10).some(t => /=>/.test(t))
      const matchesRubric = rubricPrompts.some(rp => promptSimilarity(p.prompt, rp) >= 0.45)
      const isEssay = !looksAutoGraded && (
        (p.maxPoints >= 1 && (hasHtmlP || (avgLen >= 100 && p.maxPoints <= 1.5))) ||
        (matchesRubric && (hasHtmlP || avgLen >= 60))
      )

      if (!isEssay) {
        for (let ri = 0; ri < dataRows.length; ri++) {
          const ep = Number(dataRows[ri][p.ptsCol])
          if (Number.isFinite(ep)) students[ri].autoGradedOtherPoints = Math.round((students[ri].autoGradedOtherPoints + ep) * 10000) / 10000
        }
        continue
      }

      const key = `item_${p.itemId}`
      const responses = []
      let gradedCount = 0, ungradedCount = 0, blankCount = 0
      for (let ri = 0; ri < dataRows.length; ri++) {
        const cleanText = stripHtmlToText(dataRows[ri][p.respCol])
        const epRaw = String(dataRows[ri][p.ptsCol] ?? '').trim()
        const earnedPoints = epRaw !== '' && Number.isFinite(Number(epRaw)) ? Number(epRaw) : null
        // Classic Quizzes leaves randomized unassigned questions blank in both columns.
        if (!cleanText && earnedPoints === null) continue
        const isBlank = !cleanText
        const isGraded = earnedPoints !== null && !isBlank
        if (isBlank) blankCount++
        else if (isGraded) gradedCount++
        else ungradedCount++
        responses.push({
          rowIndex: ri,
          studentName: students[ri].name,
          canvasId: students[ri].canvasId,
          sisId: students[ri].sisId,
          section: students[ri].section,
          text: cleanText,
          isBlank,
          status: isBlank ? 'No Answer' : (isGraded ? 'Graded' : 'Ungraded'),
          earnedPoints,
          isGraded,
        })
      }
      essayQuestions.push({
        key,
        itemId: p.itemId,
        prompt: p.prompt,
        maxPoints: p.maxPoints,
        assignedCount: responses.length,
        gradedCount,
        ungradedCount,
        blankCount,
        responses,
      })
    }
  }

  return {
    format: isNewQuizzes ? 'new-quizzes' : 'classic-quizzes',
    fileName,
    studentCount: students.length,
    students,
    essayQuestions,
    fillBlankQuestions,
    objectiveQuestions,
    totalAssignedResponses: essayQuestions.reduce((s, q) => s + q.assignedCount, 0),
    gradedResponseCount: essayQuestions.reduce((s, q) => s + q.gradedCount, 0),
    ungradedResponseCount: essayQuestions.reduce((s, q) => s + q.ungradedCount, 0),
  }
}

function matchQuizQuestionsToRubric(quizQuestions, rubricQuestions, { minSimilarity = 0.25 } = {}) {
  const candidates = []
  for (const qq of quizQuestions || []) {
    for (const rq of rubricQuestions || []) {
      const simPrompt = promptSimilarity(qq.prompt, rq.prompt)
      const simTitle = promptSimilarity(qq.prompt, `${rq.title} ${rq.prompt}`)
      const similarity = Math.max(simPrompt, simTitle)
      if (similarity >= minSimilarity) candidates.push({ quizKey: qq.key, rubricId: rq.id, rubricTitle: rq.title, similarity })
    }
  }
  candidates.sort((a, b) => b.similarity - a.similarity)
  const usedQuiz = new Set()
  const usedRubric = new Set()
  const matchByQuiz = new Map()
  for (const c of candidates) {
    if (usedQuiz.has(c.quizKey) || usedRubric.has(c.rubricId)) continue
    usedQuiz.add(c.quizKey)
    usedRubric.add(c.rubricId)
    matchByQuiz.set(c.quizKey, c)
  }
  return (quizQuestions || []).map(qq => {
    const m = matchByQuiz.get(qq.key) || null
    return {
      quizKey: qq.key,
      itemId: qq.itemId,
      quizPrompt: qq.prompt,
      assignedCount: qq.assignedCount,
      gradedCount: qq.gradedCount,
      ungradedCount: qq.ungradedCount,
      blankCount: qq.blankCount,
      rubricId: m?.rubricId || null,
      rubricTitle: m?.rubricTitle || null,
      similarity: m?.similarity || 0,
      matched: !!m,
    }
  })
}

module.exports = {
  promptSimilarity,
  parseRubricDocx,
  mergeRubricDocs,
  parseRubricDocxFiles,
  parseCanvasQuizAnalysis,
  matchQuizQuestionsToRubric,
}
