// Checking fill-in-the-blank answers and answer keys.
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { csvCell, hashFile, stripHtmlToText } = require('./common')
const { slug } = require('./assignments')

// ---------------------------------------------------------------------------
// Fill-in-the-Blank, Order-Preserving LCS & Objective Key-Anomaly Auditing
// ---------------------------------------------------------------------------

function splitFillBlankResponse(rawText) {
  const s = String(rawText ?? '')
  if (!s.trim()) return []
  const fields = []
  let field = '', inQ = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (inQ) {
      if (ch === '"' && s[i + 1] === '"') { field += '"'; i++ }
      else if (ch === '"') inQ = false
      else field += ch
    } else {
      if (ch === '"') inQ = true
      else if (ch === ',') { fields.push(stripHtmlToText(field)); field = '' }
      else field += ch
    }
  }
  fields.push(stripHtmlToText(field))
  return fields
}

const NUMBER_WORD_MAP = {
  '0': 'zero', '1': 'one', '2': 'two', '3': 'three', '4': 'four', '5': 'five',
  '6': 'six', '7': 'seven', '8': 'eight', '9': 'nine', '10': 'ten',
  '11': 'eleven', '12': 'twelve', '13': 'thirteen', '14': 'fourteen', '15': 'fifteen',
  '16': 'sixteen', '17': 'seventeen', '18': 'eighteen', '19': 'nineteen', '20': 'twenty',
  '1st': 'first', '2nd': 'second', '3rd': 'third',
}

const WORD_TO_NUM = Object.fromEntries(Object.entries(NUMBER_WORD_MAP).map(([k, v]) => [v, k]))

function normalizeBlankToken(text, prefix = '') {
  let s = stripHtmlToText(text).toLowerCase()
  s = s.replace(/[?!.,;:()[\]{}]+$/g, '').replace(/^[?!.,;:()[\]{}]+/g, '')
  s = s.replace(/[-_/]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (prefix && s.startsWith(prefix.toLowerCase()) && s.length > prefix.length + 2) {
    s = s.slice(prefix.length).trim()
  }
  return s
}

function detectCommutativeBlanks(acceptedSequences) {
  if (!Array.isArray(acceptedSequences) || acceptedSequences.length < 2) return false
  const first = acceptedSequences[0].blanks.map(b => normalizeBlankToken(b))
  const sortedFirst = [...first].sort().join('|')
  for (let i = 1; i < acceptedSequences.length; i++) {
    const cur = acceptedSequences[i].blanks.map(b => normalizeBlankToken(b))
    if (cur.length !== first.length) continue
    if (cur.join('|') !== first.join('|') && [...cur].sort().join('|') === sortedFirst) return true
  }
  return false
}

function damerauLevenshtein(a, b) {
  const m = a.length, n = b.length
  if (!m) return n
  if (!n) return m
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0))
  for (let i = 0; i <= m; i++) dp[i][0] = i
  for (let j = 0; j <= n; j++) dp[0][j] = j
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let best = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, dp[i - 2][j - 2] + 1)
      }
      dp[i][j] = best
    }
  }
  return dp[m][n]
}

const PHYSIOLOGY_CONTRAST_GROUPS = [
  ['left', 'right'],
  ['atrium', 'atria', 'ventricle', 'ventricles'],
  ['artery', 'arteries', 'arteriole', 'arterioles', 'vein', 'veins', 'venule', 'venules', 'capillary', 'capillaries'],
  ['afferent', 'efferent'],
  ['sympathetic', 'parasympathetic'],
  ['hyper', 'hypo'],
  ['intra', 'extra'],
  ['pre', 'pro', 'post'],
  ['endo', 'exo'],
  ['acid', 'acidosis', 'acidic', 'alkal', 'alkalosis', 'alkaline', 'base', 'basic'],
  ['constrict', 'constriction', 'vasoconstriction', 'dilate', 'dilation', 'vasodilation'],
  ['isotonic', 'isometric', 'isokinetic'],
  ['primary', 'secondary', 'tertiary'],
  ['systolic', 'systole', 'diastolic', 'diastole'],
  ['superior', 'inferior'],
  ['anterior', 'posterior'],
  ['proximal', 'distal'],
  ['depolarization', 'depolarize', 'hyperpolarization', 'hyperpolarize', 'repolarization', 'repolarize'],
  ['ascending', 'descending'],
  ['vldl', 'ldl', 'hdl'],
  ['actin', 'myosin'],
  ['edv', 'esv', 'sv'],
  ['coenzyme', 'coenzymes', 'cofactor', 'cofactors'],
  ['prohormone', 'prohormones', 'prehormone', 'prehormones'],
  ['philic', 'hydrophilic', 'phobic', 'hydrophobic'],
  ['positive', 'negative'],
  ['increase', 'increases', 'increased', 'increasing', 'decrease', 'decreases', 'decreased', 'decreasing'],
  ['higher', 'high', 'lower', 'low'],
  ['more', 'less'],
  ['sensory', 'motor'],
  ['somatic', 'autonomic'],
  ['humoral', 'cellular'],
  ['excitatory', 'inhibitory'],
  ['onloading', 'loading', 'offloading', 'unloading'],
]

function stemPhysiologyWord(w) {
  let s = String(w || '').toLowerCase()
  if (s === 'atria') return 'atrium'
  if (s.length <= 3) return s
  if (s.endsWith('ies') && s.length > 4) return s.slice(0, -3) + 'y'
  if (s.endsWith('ization') && s.length > 8) return s.slice(0, -7) + 'iz'
  if (s.endsWith('izing') && s.length > 6) return s.slice(0, -5) + 'iz'
  if (s.endsWith('tion') && s.length > 6) return s.slice(0, -4)
  if (s.endsWith('ing') && s.length > 5) return s.slice(0, -3)
  if (s.endsWith('es') && s.length > 4 && /(ch|sh|s|x|z)es$/.test(s)) s = s.slice(0, -2)
  else if (s.endsWith('s') && !s.endsWith('ss') && !s.endsWith('us') && !s.endsWith('is') && s.length > 3) s = s.slice(0, -1)
  if (s.endsWith('e') && s.length > 4) s = s.slice(0, -1)
  return s
}

function arePhysiologyConfusables(aNorm, bNorm) {
  if (!aNorm || !bNorm || aNorm === bNorm) return false
  // Never fuzzy-match short abbreviations/symbols (e.g., SV/ESV, EDV/ESV, LDL/HDL, Na/Ca)
  if (aNorm.length <= 3 || bNorm.length <= 3) return true
  // Distinct named physiology mechanisms that must never cross-match
  const distinctPairs = [
    [/sliding\s+filament/, /cross[\s-]+bridge/],
    [/\bconstrict/, /\bcontract/],
  ]
  for (const [reA, reB] of distinctPairs) {
    if ((reA.test(aNorm) && reB.test(bNorm)) || (reB.test(aNorm) && reA.test(bNorm))) return true
  }
  const aTokens = aNorm.split(' ')
  const bTokens = bNorm.split(' ')
  for (const grp of PHYSIOLOGY_CONTRAST_GROUPS) {
    const findSub = (str, toks) => {
      for (let i = 0; i < grp.length; i++) {
        const g = grp[i]
        if (toks.includes(g)) return g
        if (g.length >= 4 && (str.startsWith(g) || toks.some(t => t.startsWith(g)))) return g
      }
      return null
    }
    const subA = findSub(aNorm, aTokens)
    const subB = findSub(bNorm, bTokens)
    if (subA && subB && subA !== subB) {
      if (stemPhysiologyWord(subA) !== stemPhysiologyWord(subB)) return true
    }
  }
  // Explicitly block artery/arteries vs arteriole/arterioles and vein/veins vs venule/venules even with typos
  const hasArteriole = s => /arteriol|artierol/.test(s)
  const hasArtery = s => /arter(y|ies)|artier(y|ies)/.test(s) && !hasArteriole(s)
  if ((hasArteriole(aNorm) && hasArtery(bNorm)) || (hasArtery(aNorm) && hasArteriole(bNorm))) return true
  const hasVenule = s => /venul|venol|veinol/.test(s)
  const hasVein = s => /\bveins?\b/.test(s) && !hasVenule(s)
  if ((hasVenule(aNorm) && hasVein(bNorm)) || (hasVein(aNorm) && hasVenule(bNorm))) return true
  return false
}

function matchBlankToAccepted(studentVal, acceptedVariants, { prefix = '' } = {}) {
  const sNorm = normalizeBlankToken(studentVal, prefix)
  if (!sNorm) return { matched: false, kind: 'blank', matchedKey: null }
  const variants = (acceptedVariants || []).map(v => ({ raw: v, norm: normalizeBlankToken(v, prefix) })).filter(v => v.norm)
  if (!variants.length) return { matched: false, kind: 'no_key', matchedKey: null }

  // 1. Exact normalized (case, whitespace, hyphen, trailing punctuation, prefix strip)
  for (const v of variants) {
    if (sNorm === v.norm) return { matched: true, kind: 'exact_normalized', matchedKey: v.raw, distance: 0 }
  }
  // 2. Number <-> word equivalence (e.g. "six" <-> "6")
  const sNum = WORD_TO_NUM[sNorm] || NUMBER_WORD_MAP[sNorm]
  if (sNum) {
    for (const v of variants) {
      if (v.norm === sNum || NUMBER_WORD_MAP[v.norm] === sNorm || WORD_TO_NUM[v.norm] === sNorm) {
        return { matched: true, kind: 'word_form', matchedKey: v.raw, distance: 0 }
      }
    }
  }
  // 3. Morphological word-form match (singular/plural, atria/atrium, -ing/-tion, etc.)
  const sStem = sNorm.split(' ').map(stemPhysiologyWord).join(' ')
  for (const v of variants) {
    if (arePhysiologyConfusables(sNorm, v.norm)) continue
    const vStem = v.norm.split(' ').map(stemPhysiologyWord).join(' ')
    if (sStem === vStem) return { matched: true, kind: 'word_form', matchedKey: v.raw, distance: 0 }
  }
  // 3b. Anatomical qualifier match (e.g., "inferior vena cava" / "superior vena cava" -> "vena cava")
  for (const v of variants) {
    if (arePhysiologyConfusables(sNorm, v.norm)) continue
    if (v.norm.includes(' ') && sNorm.endsWith(` ${v.norm}`)) {
      const mod = sNorm.slice(0, sNorm.length - v.norm.length).trim()
      if (/^(inferior|superior|systemic|body|major|main|the)$/.test(mod)) {
        return { matched: true, kind: 'word_form', matchedKey: v.raw, distance: 0 }
      }
    }
  }
  // 4. Word-aware Damerau-Levenshtein typo tolerance (strictly guarded against physiology confusables)
  let bestTypo = null
  const sWords = sNorm.split(' ')
  for (const v of variants) {
    if (arePhysiologyConfusables(sNorm, v.norm)) continue
    const vWords = v.norm.split(' ')
    if (sWords.length !== vWords.length) continue
    let totalDist = 0
    let ok = true
    for (let wi = 0; wi < sWords.length; wi++) {
      const sw = sWords[wi], vw = vWords[wi]
      if (sw === vw || stemPhysiologyWord(sw) === stemPhysiologyWord(vw)) continue
      if (Math.min(sw.length, vw.length) < 4) { ok = false; break }
      const wd = damerauLevenshtein(sw, vw)
      const wMax = Math.max(sw.length, vw.length)
      const wAllowed = wMax >= 6 ? 2 : 1
      if (wd > wAllowed || wd / wMax > 0.34) { ok = false; break }
      totalDist += wd
    }
    if (ok && totalDist > 0 && totalDist <= 3) {
      if (!bestTypo || totalDist < bestTypo.distance) bestTypo = { matched: true, kind: 'typo', matchedKey: v.raw, distance: totalDist }
    }
  }
  if (bestTypo) return bestTypo
  return { matched: false, kind: 'miss', matchedKey: null }
}

// Order-preserving Longest Common Subsequence (LCS) for ordered-sequence questions (e.g., Path of Blood).
// Gives credit for every step in the correct relative order even if an earlier item is omitted or mistyped.
function computeOrderedSequenceLcs(studentBlanks, canonicalKeyBlanks, { acceptedPerBlank = null, blankPrefixes = [] } = {}) {
  const sArr = (studentBlanks || []).map(x => String(x || '').trim())
  const kArr = (canonicalKeyBlanks || []).map(x => String(x || '').trim())
  const m = sArr.length, n = kArr.length
  if (!m || !n) {
    return { lcsCount: 0, totalBlanks: n, matchedSteps: [], missingSteps: kArr, typoCount: 0, exactSlotCount: 0 }
  }

  const slotVariants = j => {
    const base = [kArr[j]]
    if (Array.isArray(acceptedPerBlank?.[j])) {
      for (const alt of acceptedPerBlank[j]) {
        if (alt && !base.includes(alt)) base.push(alt)
      }
    }
    return base
  }

  // Precompute match matrix
  const matchMat = Array.from({ length: m }, (_, i) =>
    Array.from({ length: n }, (_, j) => matchBlankToAccepted(sArr[i], slotVariants(j), { prefix: blankPrefixes[j] || '' })),
  )
  let exactSlotCount = 0
  for (let j = 0; j < Math.min(m, n); j++) {
    if (matchMat[j][j].matched && matchMat[j][j].kind === 'exact_normalized') exactSlotCount++
  }

  // DP table for LCS
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0))
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (matchMat[i][j].matched) dp[i][j] = 1 + dp[i + 1][j + 1]
      else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }

  // Backtrack to recover aligned steps
  const matchedSteps = []
  const matchedKeyIdxs = new Set()
  let i = 0, j = 0, typoCount = 0
  while (i < m && j < n) {
    if (matchMat[i][j].matched && dp[i][j] === 1 + dp[i + 1][j + 1]) {
      const info = matchMat[i][j]
      if (info.kind === 'typo') typoCount++
      matchedSteps.push({ studentSlot: i + 1, keySlot: j + 1, studentVal: sArr[i], keyVal: kArr[j], kind: info.kind })
      matchedKeyIdxs.add(j)
      i++; j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++
    } else {
      j++
    }
  }
  const missingSteps = kArr.filter((_, idx) => !matchedKeyIdxs.has(idx))
  return {
    lcsCount: matchedSteps.length,
    totalBlanks: n,
    matchedSteps,
    missingSteps,
    typoCount,
    exactSlotCount,
  }
}

function auditFillBlankQuestion(fbQuestion, { allowOrderPreservingLcs = true, includeDropdownSequences = false } = {}) {
  const maxPts = Number(fbQuestion.maxPoints) > 0 ? Number(fbQuestion.maxPoints) : 1
  const totalBlanks = Math.max(1, Number(fbQuestion.blankCount) || 1)
  const acceptedPerBlank = fbQuestion.acceptedPerBlank || []
  const acceptedSequences = fbQuestion.acceptedSequences || []
  const primaryKey = acceptedSequences[0]?.blanks || acceptedPerBlank.map(a => a[0] || '')
  const blankPrefixes = fbQuestion.blankPrefixes || []
  const useLcsHere = allowOrderPreservingLcs && (fbQuestion.isTypedSequence || (fbQuestion.isDropdownSequence && includeDropdownSequences))

  // Group missed/partial non-blank responses by exact student answer signature + canvas earnedPoints
  const groups = new Map()
  for (const r of fbQuestion.responses || []) {
    if (r.isBlank) continue
    if (r.earnedPoints >= maxPts - 0.001) continue
    const sig = `${r.blanks.join(' | ')}@@${Math.round(r.earnedPoints * 1000) / 1000}`
    if (!groups.has(sig)) {
      groups.set(sig, {
        id: `m_${groups.size + 1}`,
        blanks: r.blanks,
        displayAnswer: r.blanks.join(', '),
        canvasScore: Math.round(r.earnedPoints * 1000) / 1000,
        students: [],
      })
    }
    groups.get(sig).students.push({
      rowIndex: r.rowIndex,
      studentName: r.studentName,
      canvasId: r.canvasId,
      sisId: r.sisId,
      section: r.section,
    })
  }

  const findings = []
  const pendingLlm = []
  const keyAdditions = new Set()

  for (const g of groups.values()) {
    if (!primaryKey.some(Boolean)) {
      pendingLlm.push({ ...g, reason: 'No full-credit baseline in CSV' })
      continue
    }

    if (fbQuestion.isDropdownSequence && !includeDropdownSequences) {
      // Closed-vocabulary dropdown ordering questions are auto-graded by Canvas; skip unless explicitly opted in.
      continue
    }

    if (useLcsHere) {
      let bestLcs = null
      const candidateSeqs = acceptedSequences.length ? acceptedSequences.slice(0, 3).map(s => s.blanks) : [primaryKey]
      for (const seq of candidateSeqs) {
        const res = computeOrderedSequenceLcs(g.blanks, seq, { acceptedPerBlank, blankPrefixes })
        if (!bestLcs || res.lcsCount > bestLcs.lcsCount) bestLcs = res
      }
      const lcsPts = Math.round((bestLcs.lcsCount / bestLcs.totalBlanks) * maxPts * 1000) / 1000
      const suggestedScore = Math.max(g.canvasScore, Math.min(maxPts, lcsPts))
      const delta = Math.round((suggestedScore - g.canvasScore) * 1000) / 1000
      const allInSlot = bestLcs.matchedSteps.every(st => st.studentSlot === st.keySlot)
      const category = delta > 0.005
        ? (allInSlot && bestLcs.typoCount > 0 ? 'typo' : 'sequence_order')
        : 'wrong'
      const missingNote = bestLcs.missingSteps.length ? ` Missing/out-of-order: ${bestLcs.missingSteps.slice(0, 4).join(', ')}${bestLcs.missingSteps.length > 4 ? '…' : ''}.` : ''
      const typoNote = bestLcs.typoCount > 0 ? ` Forgave ${bestLcs.typoCount} spelling typo(s).` : ''
      findings.push({
        id: g.id,
        questionKey: fbQuestion.key,
        questionPrompt: fbQuestion.prompt,
        isOrderedSequence: true,
        displayAnswer: g.displayAnswer,
        acceptedKey: primaryKey.join(', '),
        canvasScore: g.canvasScore,
        suggestedScore,
        delta,
        maxPoints: maxPts,
        category,
        recommendedAction: delta > 0.005 ? 'credit_back' : 'keep_canvas',
        rationale: `Order-preserving LCS matched ${bestLcs.lcsCount}/${bestLcs.totalBlanks} steps in sequence.${typoNote}${missingNote}`,
        studentCount: g.students.length,
        students: g.students,
        source: 'deterministic-lcs',
      })
      continue
    }

    // Standard 1-3 blank (or non-ordered multi-blank): match slot-by-slot
    const slotMatches = Array.from({ length: totalBlanks }, (_, bi) =>
      matchBlankToAccepted(g.blanks[bi] || '', acceptedPerBlank[bi] || [primaryKey[bi]], { prefix: blankPrefixes[bi] || '' }),
    )
    let matchedCount = slotMatches.filter(m => m.matched).length
    let swapped = false

    // Check swapped blank order on commutative (or 2-blank) questions
    if (matchedCount < totalBlanks && totalBlanks >= 2 && totalBlanks <= 3 && (fbQuestion.isCommutative || totalBlanks === 2)) {
      // Try swapping slots 0 and 1
      const m01 = matchBlankToAccepted(g.blanks[0] || '', acceptedPerBlank[1] || [primaryKey[1]], { prefix: blankPrefixes[1] || '' })
      const m10 = matchBlankToAccepted(g.blanks[1] || '', acceptedPerBlank[0] || [primaryKey[0]], { prefix: blankPrefixes[0] || '' })
      const swapCount = (m01.matched ? 1 : 0) + (m10.matched ? 1 : 0) + slotMatches.slice(2).filter(m => m.matched).length
      if (swapCount > matchedCount && fbQuestion.isCommutative) {
        matchedCount = swapCount
        swapped = true
      }
    }

    const detPts = Math.round((matchedCount / totalBlanks) * maxPts * 1000) / 1000
    const suggestedScore = Math.max(g.canvasScore, Math.min(maxPts, detPts))
    const delta = Math.round((suggestedScore - g.canvasScore) * 1000) / 1000
    const nonExactKinds = slotMatches.filter(m => m.matched && m.kind !== 'exact_normalized').map(m => m.kind)
    const unresolvedNonEmpty = slotMatches.some((m, bi) => !m.matched && String(g.blanks[bi] || '').trim().length >= 2)

    if (delta > 0.005) {
      const category = swapped ? 'swapped_order' : (nonExactKinds.includes('typo') ? 'typo' : (nonExactKinds.includes('word_form') ? 'word_form' : 'exact_normalized'))
      const details = slotMatches.map((m, bi) => {
        if (!m.matched) return `blank ${bi + 1} ("${g.blanks[bi] || ''}") missed`
        if (m.kind === 'exact_normalized') return `blank ${bi + 1} matched`
        return `blank ${bi + 1} "${g.blanks[bi]}" ≈ "${m.matchedKey}" (${m.kind})`
      })
      if (category === 'word_form' || category === 'exact_normalized' || category === 'swapped_order') {
        if (matchedCount === totalBlanks) keyAdditions.add(g.displayAnswer)
      }
      findings.push({
        id: g.id,
        questionKey: fbQuestion.key,
        questionPrompt: fbQuestion.prompt,
        isOrderedSequence: false,
        displayAnswer: g.displayAnswer,
        acceptedKey: primaryKey.join(', '),
        canvasScore: g.canvasScore,
        suggestedScore,
        delta,
        maxPoints: maxPts,
        category,
        recommendedAction: 'credit_back',
        rationale: swapped
          ? `Valid swapped blank order (${g.displayAnswer}) on commutative prompt.`
          : `Deterministic match (${matchedCount}/${totalBlanks}): ${details.join('; ')}.`,
        studentCount: g.students.length,
        students: g.students,
        source: 'deterministic',
      })
      // If still partially unresolved (e.g., 1 blank fixed by typo, another blank might be a synonym), also queue for LLM
      if (unresolvedNonEmpty && suggestedScore < maxPts - 0.005) {
        pendingLlm.push({ ...g, currentSuggested: suggestedScore, slotMatches })
      }
    } else if (unresolvedNonEmpty) {
      pendingLlm.push({ ...g, currentSuggested: g.canvasScore, slotMatches })
    } else {
      findings.push({
        id: g.id,
        questionKey: fbQuestion.key,
        questionPrompt: fbQuestion.prompt,
        isOrderedSequence: false,
        displayAnswer: g.displayAnswer,
        acceptedKey: primaryKey.join(', '),
        canvasScore: g.canvasScore,
        suggestedScore: g.canvasScore,
        delta: 0,
        maxPoints: maxPts,
        category: 'wrong',
        recommendedAction: 'keep_canvas',
        rationale: 'Blank(s) empty or clearly incorrect.',
        studentCount: g.students.length,
        students: g.students,
        source: 'deterministic',
      })
    }
  }

  return {
    questionKey: fbQuestion.key,
    prompt: fbQuestion.prompt,
    maxPoints: maxPts,
    blankCount: totalBlanks,
    isOrderedSequence: !!fbQuestion.isOrderedSequence,
    isCommutative: !!fbQuestion.isCommutative,
    acceptedKey: primaryKey.join(', '),
    acceptedPerBlank,
    totalMissedResponses: [...groups.values()].reduce((s, g) => s + g.students.length, 0),
    uniqueMissedCount: groups.size,
    findings,
    pendingLlm,
    keyAdditions: [...keyAdditions],
  }
}

const FIB_AUDIT_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          verdict: { type: 'string', enum: ['credit_typo', 'credit_word_form', 'credit_synonym', 'partial_credit', 'wrong'] },
          blanksCorrect: { type: 'number' },
          addToCanvasKey: { type: 'boolean' },
          rationale: { type: 'string' },
        },
        required: ['id', 'verdict', 'blanksCorrect', 'addToCanvasKey', 'rationale'],
      },
    },
  },
  required: ['items'],
}

function buildFillBlankAuditPrompt(fbAuditItem) {
  const blanksSpec = (fbAuditItem.acceptedPerBlank || [])
    .map((alts, i) => `  - blank${i + 1}: ${alts.slice(0, 5).join(' | ') || '(infer from prompt)'}`)
    .join('\n')
  const candidates = (fbAuditItem.pendingLlm || [])
    .map(p => `  - id="${p.id}" | student_blanks=${JSON.stringify(p.blanks)} | canvas_score=${p.canvasScore}/${fbAuditItem.maxPoints}`)
    .join('\n')
  return [
    'You are auditing Canvas fill-in-the-blank exam responses for a university human physiology instructor.',
    'Goal: Identify ONLY responses that deserve credit back because of spelling typos, plural/word-form variants, accepted physiological synonyms, or standard abbreviations—NOT wrong concepts.',
    'STRICT PHYSIOLOGY GUARDRAILS:',
    '- NEVER give credit for reversed/wrong physiological concepts or distinct named mechanisms (e.g., ESV vs EDV, primary vs secondary active transport, afferent vs efferent, arteries vs arterioles, veins vs venules, left vs right heart, hyper- vs hypo-, sliding filament theory vs cross-bridge cycling, platelets vs formed elements).',
    `- ${fbAuditItem.isCommutative ? 'Blanks 1 and 2 ARE commutative (either order accepted).' : 'BLANK ORDER MATTERS: NEVER give credit if the student reversed blank1 and blank2 (e.g., answering dilate/constrict when the key is constrict/dilate).'}`,
    '- DO credit minor spelling typos (e.g., "erythropoetin", "fiber sliding thoery"), valid word forms (e.g., "coenzyme" vs "coenzymes", "cross bridge cycle" vs "cross bridge cycling"), valid scientific synonyms/abbreviations (e.g., "relax" for "dilate" if physiologically accurate, "ADH" for "antidiuretic hormone"), and multi-blank partial matches where some blanks are valid.',
    '- Set addToCanvasKey=true ONLY for clean, correctly spelled valid variants/synonyms (NEVER for misspellings or reversed blanks).',
    `QUESTION PROMPT (${fbAuditItem.blankCount} blank(s), total ${fbAuditItem.maxPoints} pts):\n${fbAuditItem.prompt}`,
    `ACCEPTED KEY PER BLANK:\n${blanksSpec}`,
    `UNIQUE MISSED RESPONSES TO AUDIT:\n${candidates}`,
    'Return JSON matching the schema with one entry per id. blanksCorrect must be an integer from 0 to ' + fbAuditItem.blankCount + '.',
  ].join('\n\n')
}

function applyFillBlankLlmJudgments(fbAuditItem, llmParsed) {
  const byId = new Map((Array.isArray(llmParsed?.items) ? llmParsed.items : []).map(it => [String(it?.id || ''), it]))
  const findingById = new Map(fbAuditItem.findings.map(f => [f.id, f]))
  const keyAdditions = new Set(fbAuditItem.keyAdditions || [])
  const maxPts = fbAuditItem.maxPoints
  const totalBlanks = fbAuditItem.blankCount

  const unanswered = []
  for (const p of fbAuditItem.pendingLlm || []) {
    const j = byId.get(p.id)
    if (!j) { unanswered.push(p); continue } // no verdict is not a wrong answer
    let blanksOk = j && Number.isFinite(Number(j.blanksCorrect))
      ? Math.max(0, Math.min(totalBlanks, Math.round(Number(j.blanksCorrect))))
      : 0
    // Deterministic safety guard: never let the LLM credit a reversed non-commutative 2-blank answer OR a blocked distinct concept
    let blockedReason = ''
    if (!fbAuditItem.isCommutative && totalBlanks === 2 && blanksOk > 0) {
      const m01 = matchBlankToAccepted(p.blanks[0] || '', fbAuditItem.acceptedPerBlank?.[1] || [])
      const m10 = matchBlankToAccepted(p.blanks[1] || '', fbAuditItem.acceptedPerBlank?.[0] || [])
      const m00 = matchBlankToAccepted(p.blanks[0] || '', fbAuditItem.acceptedPerBlank?.[0] || [])
      const m11 = matchBlankToAccepted(p.blanks[1] || '', fbAuditItem.acceptedPerBlank?.[1] || [])
      if (m01.matched && m10.matched && !m00.matched && !m11.matched) {
        blanksOk = 0
        blockedReason = 'Reversed blank order on non-commutative question (rejected by guardrail).'
      }
    }
    if (blanksOk > 0 && totalBlanks === 1) {
      const sNorm = normalizeBlankToken(p.blanks[0] || '')
      const kNorm = normalizeBlankToken(fbAuditItem.acceptedKey || '')
      if (arePhysiologyConfusables(sNorm, kNorm)) {
        blanksOk = 0
        blockedReason = 'Distinct/confusable physiology concept (rejected by guardrail).'
      }
    }
    const llmPts = Math.round((blanksOk / totalBlanks) * maxPts * 1000) / 1000
    const baseline = Number.isFinite(p.currentSuggested) ? p.currentSuggested : p.canvasScore
    const suggestedScore = Math.max(baseline, Math.min(maxPts, llmPts))
    const delta = Math.round((suggestedScore - p.canvasScore) * 1000) / 1000
    const verdict = blockedReason ? 'wrong' : String(j?.verdict || 'wrong')
    const category = delta > 0.005
      ? (verdict === 'credit_typo' ? 'typo' : (verdict === 'credit_word_form' ? 'word_form' : (verdict === 'credit_synonym' ? 'synonym' : 'partial_credit')))
      : 'wrong'
    if (j?.addToCanvasKey && delta > 0.005 && blanksOk === totalBlanks && category !== 'typo') {
      keyAdditions.add(p.displayAnswer)
    }
    const updated = {
      id: p.id,
      questionKey: fbAuditItem.questionKey,
      questionPrompt: fbAuditItem.prompt,
      isOrderedSequence: fbAuditItem.isOrderedSequence,
      displayAnswer: p.displayAnswer,
      acceptedKey: fbAuditItem.acceptedKey,
      canvasScore: p.canvasScore,
      suggestedScore,
      delta,
      maxPoints: maxPts,
      category,
      recommendedAction: delta > 0.005 ? 'credit_back' : 'keep_canvas',
      rationale: blockedReason || String(j?.rationale || (delta > 0.005 ? 'Local model recommended credit back.' : 'Confirmed incorrect by local model.')).trim(),
      studentCount: p.students.length,
      students: p.students,
      source: 'local-llm',
    }
    if (findingById.has(p.id)) {
      if (suggestedScore > findingById.get(p.id).suggestedScore) {
        const idx = fbAuditItem.findings.findIndex(f => f.id === p.id)
        if (idx >= 0) fbAuditItem.findings[idx] = updated
      }
    } else {
      fbAuditItem.findings.push(updated)
    }
  }
  fbAuditItem.pendingLlm = unanswered
  fbAuditItem.keyAdditions = [...keyAdditions]
  return fbAuditItem
}

function detectExamItemAnomalies(objectiveQuestions, { minAttempts = 8, lowAccuracyPct = 35 } = {}) {
  const anomalies = []
  for (const q of objectiveQuestions || []) {
    if (q.attemptedCount < minAttempts) continue
    const reasons = []
    if (q.fullCreditCount === 0) {
      reasons.push(`0/${q.attemptedCount} students earned full credit — verify Canvas answer key`)
    } else if (q.fullCreditPct < lowAccuracyPct) {
      reasons.push(`Low full-credit rate (${q.fullCreditPct}%, ${q.fullCreditCount}/${q.attemptedCount})`)
    }
    const topWrong = (q.topResponses || []).find(r => !r.isFull)
    const topRight = (q.topResponses || []).find(r => r.isFull)
    if (topWrong && (!topRight || topWrong.count > topRight.count) && topWrong.pct >= 30) {
      reasons.push(`Wrong option chosen more often than key ("${topWrong.text.slice(0, 80)}" ${topWrong.pct}% vs key ${topRight ? topRight.pct + '%' : '0%'})`)
    }
    if (reasons.length) {
      anomalies.push({
        key: q.key,
        itemType: q.itemType,
        prompt: q.prompt,
        maxPoints: q.maxPoints,
        attemptedCount: q.attemptedCount,
        fullCreditCount: q.fullCreditCount,
        fullCreditPct: q.fullCreditPct,
        topKeyedAnswer: q.topKeyedAnswer,
        topWrongAnswer: topWrong ? `${topWrong.text} (${topWrong.pct}%)` : '',
        reasons,
      })
    }
  }
  return anomalies.sort((a, b) => a.fullCreditPct - b.fullCreditPct)
}

function exportExamAuditReport(outputDir, { examName = 'Exam', modelId = 'deterministic', fibAudit = [], itemAnomalies = [] }) {
  const dir = path.resolve(outputDir)
  fs.mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const slugName = slug(examName, 1)
  const csvPath = path.join(dir, `${slugName}-fill-blank-regrade-audit-${stamp}.csv`)
  const mdPath = path.join(dir, `${slugName}-fill-blank-and-key-audit-${stamp}.md`)

  const creditBackFindings = []
  const allFindings = []
  const allKeyAdditions = []
  const unreviewed = []
  for (const q of fibAudit || []) {
    const judged = new Set((q.findings || []).map(f => f.id))
    for (const p of q.pendingLlm || []) {
      if (judged.has(p.id)) continue
      unreviewed.push({ recommendedAction: 'review_by_hand', category: 'not_reviewed', questionPrompt: q.prompt, displayAnswer: p.displayAnswer, acceptedKey: q.acceptedKey,
        canvasScore: p.canvasScore, suggestedScore: p.canvasScore, delta: 0, maxPoints: q.maxPoints, rationale: 'No verdict from a model. Check this one by hand.', students: p.students })
    }
    for (const f of q.findings || []) {
      allFindings.push(f)
      if (f.recommendedAction === 'credit_back') creditBackFindings.push(f)
    }
    for (const k of q.keyAdditions || []) {
      allKeyAdditions.push({ prompt: q.prompt, acceptedKey: q.acceptedKey, addVariant: k })
    }
  }

  const csvHeaders = [
    'Action', 'Category', 'Question', 'Student_Name', 'Canvas_ID', 'SIS_ID', 'Section',
    'Student_Answer', 'Accepted_Key', 'Canvas_Score', 'Suggested_Score', 'Delta', 'Max_Points', 'Reason',
  ]
  const csvRows = [csvHeaders.map(csvCell).join(',')]
  const ordered = [...creditBackFindings, ...unreviewed, ...allFindings.filter(f => f.recommendedAction !== 'credit_back')]
  for (const f of ordered) {
    for (const st of f.students || []) {
      csvRows.push([
        f.recommendedAction,
        f.category,
        f.questionPrompt.slice(0, 160),
        st.studentName,
        st.canvasId,
        st.sisId,
        st.section,
        f.displayAnswer,
        f.acceptedKey,
        f.canvasScore,
        f.suggestedScore,
        f.delta > 0 ? `+${f.delta}` : f.delta,
        f.maxPoints,
        f.rationale,
      ].map(csvCell).join(','))
    }
  }

  const affectedStudentKeys = new Set()
  for (const f of creditBackFindings) {
    for (const st of f.students || []) affectedStudentKeys.add(st.canvasId || st.studentName || st.rowIndex)
  }

  const md = [
    `# ${examName} — Fill-in-the-Blank & Answer Key Audit`,
    `- **Audited:** ${new Date().toISOString()}`,
    `- **Engine:** ${modelId} (local-only)`,
    `- **Fill-in-the-blank questions scanned:** ${(fibAudit || []).length}`,
    `- **Recommended credit-back groups:** ${creditBackFindings.length} (${creditBackFindings.reduce((s, f) => s + f.studentCount, 0)} response(s) across ${affectedStudentKeys.size} student(s))`,
    ...(unreviewed.length ? [`- **Not reviewed, check by hand:** ${unreviewed.length} answer(s), marked \`review_by_hand\` in the CSV`] : []),
    `- **Suggested Canvas New Quizzes key additions:** ${allKeyAdditions.length}`,
    `- **Objective item anomalies (MCQ/multi-answer/matching):** ${(itemAnomalies || []).length}`,
    '',
    '## Recommended Fill-in-the-Blank Credit-Backs',
    '',
  ]
  if (!creditBackFindings.length) {
    md.push('_No credit-back candidates detected._', '')
  } else {
    md.push('| Question | Student Answer | Accepted Key | Category | Students | Canvas → Suggested | Reason |')
    md.push('|---|---|---|---|---:|---|---|')
    for (const f of creditBackFindings) {
      const esc = s => String(s || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
      md.push(`| ${esc(f.questionPrompt.slice(0, 75))} | ${esc(f.displayAnswer)} | ${esc(f.acceptedKey)} | \`${f.category}\` | ${f.studentCount} | ${f.canvasScore} → **${f.suggestedScore}** / ${f.maxPoints} | ${esc(f.rationale)} |`)
    }
    md.push('')
  }

  if (allKeyAdditions.length) {
    md.push('## Suggested Canvas New Quizzes Key Additions (For Future Semesters)', '')
    for (const a of allKeyAdditions) {
      md.push(`- **${a.prompt.slice(0, 90)}** — Add: \`${a.addVariant}\` *(current key: \`${a.acceptedKey}\`)*`)
    }
    md.push('')
  }

  if ((itemAnomalies || []).length) {
    md.push('## Objective Item Anomalies (Verify Canvas Answer Keys)', '')
    md.push('| Type | Question | Full Credit | Flag |')
    md.push('|---|---|---:|---|')
    for (const a of itemAnomalies) {
      const esc = s => String(s || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
      md.push(`| ${a.itemType} | ${esc(a.prompt.slice(0, 85))} | ${a.fullCreditPct}% (${a.fullCreditCount}/${a.attemptedCount}) | ${esc(a.reasons.join('; '))} |`)
    }
    md.push('')
  }

  const writeAtomic = (file, content) => {
    const tmp = `${file}.${randomUUID()}.tmp`
    fs.writeFileSync(tmp, content, { encoding: 'utf8', flag: 'wx' })
    try { fs.renameSync(tmp, file) } finally { try { fs.unlinkSync(tmp) } catch {} }
  }
  writeAtomic(csvPath, csvRows.join('\r\n') + '\r\n')
  writeAtomic(mdPath, md.join('\n'))

  return {
    csvPath,
    csvSha256: hashFile(csvPath),
    mdPath,
    mdSha256: hashFile(mdPath),
    creditBackGroupCount: creditBackFindings.length,
    creditBackResponseCount: creditBackFindings.reduce((s, f) => s + f.studentCount, 0),
    affectedStudentCount: affectedStudentKeys.size,
    keyAdditionCount: allKeyAdditions.length,
    unreviewedCount: unreviewed.length,
    anomalyCount: (itemAnomalies || []).length,
    verified: fs.existsSync(csvPath) && fs.existsSync(mdPath),
  }
}

module.exports = {
  splitFillBlankResponse,
  normalizeBlankToken,
  detectCommutativeBlanks,
  damerauLevenshtein,
  stemPhysiologyWord,
  arePhysiologyConfusables,
  matchBlankToAccepted,
  computeOrderedSequenceLcs,
  auditFillBlankQuestion,
  FIB_AUDIT_SCHEMA,
  buildFillBlankAuditPrompt,
  applyFillBlankLlmJudgments,
  detectExamItemAnomalies,
  exportExamAuditReport,
}
