// Deterministic literature lookup, multi-source timeline horizon retrieval, and citation verification
// via PubMed E-utilities, OpenAlex, bioRxiv/medRxiv, Crossref, and ClinicalTrials.gov API v2.
// Strictly blocks network lookups when project privacyPolicy === 'local-only'.
const cheerio = require('cheerio')

const USER_AGENT = 'QuorumResearchDesktop/1.0 (mailto:local-user@quorum.app)'
const VALID_CT_DATE_FIELDS = new Set(['LastUpdatePostDate', 'StartDate', 'ResultsFirstPostDate', 'StudyFirstPostDate'])
const PREPRINT_VENUES = /\b(biorxiv|medrxiv|arxiv|chemrxiv|ssrn|research square|preprints\.org|osf preprints)\b/i
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'over', 'under', 'about', 'past', 'last',
  'recent', 'novel', 'new', 'updates', 'findings', 'advances', 'research', 'study', 'studies', 'paper',
  'papers', 'literature', 'review', 'synthesis', 'month', 'months', 'year', 'years', 'week', 'weeks',
  'day', 'days', 'using', 'used', 'between', 'across', 'during', 'after', 'before', 'what', 'how',
])

function assertNetworkAllowed(privacyPolicy) {
  if (privacyPolicy === 'local-only') {
    throw new Error('External literature/citation lookup is blocked because this project is locked to local-only privacy.')
  }
}

function normalizeDoi(raw) {
  return String(raw || '').trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/[.,;)\]]+$/, '')
}

function formatIsoDate(date) {
  const d = date instanceof Date ? date : new Date(date)
  if (Number.isNaN(d.getTime())) return null
  return d.toISOString().slice(0, 10)
}

function parseIsoDate(raw) {
  const s = String(raw || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null
  const d = new Date(`${s}T00:00:00.000Z`)
  return Number.isNaN(d.getTime()) ? null : d
}

function resolveDateRange({ timeframe = '30d', fromDate = null, toDate = null, now = new Date() } = {}) {
  const anchor = now instanceof Date && !Number.isNaN(now.getTime()) ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) : new Date()
  let start = parseIsoDate(fromDate)
  let end = parseIsoDate(toDate)
  let label = ''

  if (!start && typeof timeframe === 'string') {
    const tf = timeframe.trim()
    const explicit = tf.match(/^(\d{4}-\d{2}-\d{2})\s*(?:\.\.|to|–|-)\s*(\d{4}-\d{2}-\d{2})$/i)
    if (explicit) {
      start = parseIsoDate(explicit[1])
      end = end || parseIsoDate(explicit[2])
      label = `${explicit[1]} to ${explicit[2]}`
    } else {
      const m = tf.toLowerCase().match(/^(\d+)?\s*(d|day|days|w|wk|week|weeks|m|mo|month|months|q|quarter|quarters|y|yr|year|years)$/)
      let days = null
      if (m) {
        const n = Math.max(1, Number(m[1] || 1))
        const unit = m[2]
        if (/^d/.test(unit)) days = n
        else if (/^w/.test(unit)) days = n * 7
        else if (/^m/.test(unit)) days = n * 30
        else if (/^q/.test(unit)) days = n * 90
        else if (/^y/.test(unit)) days = n * 365
        label = `past ${n} ${unit.length === 1 ? ({ d: 'day', w: 'week', m: 'month', q: 'quarter', y: 'year' }[unit] + (n === 1 ? '' : 's')) : unit}`
      } else if (/^\d+$/.test(tf)) {
        days = Math.max(1, Number(tf))
        label = `past ${days} days`
      }
      if (days) {
        end = end || anchor
        start = new Date(end.getTime() - days * 86_400_000)
      }
    }
  } else if (!start && Number.isFinite(Number(timeframe)) && Number(timeframe) > 0) {
    const days = Math.round(Number(timeframe))
    end = end || anchor
    start = new Date(end.getTime() - days * 86_400_000)
    label = `past ${days} days`
  }

  end = end || anchor
  if (!start) {
    start = new Date(end.getTime() - 30 * 86_400_000)
    label = 'past 30 days'
  }
  if (start > end) {
    const tmp = start
    start = end
    end = tmp
  }
  const fromIso = formatIsoDate(start)
  const toIso = formatIsoDate(end)
  const days = Math.max(1, Math.round((end.getTime() - start.getTime()) / 86_400_000))
  return { fromDate: fromIso, toDate: toIso, days, label: label || `${fromIso} to ${toIso}` }
}

function inferTimeframeFromText(text) {
  const s = String(text || '')
  const explicit = s.match(/\b(\d{4}-\d{2}-\d{2})\s*(?:\.\.|to|–|-)\s*(\d{4}-\d{2}-\d{2})\b/i)
  if (explicit) return `${explicit[1]}..${explicit[2]}`
  const rel = s.match(/\b(?:past|last|over the past|over the last|in the past|in the last)\s+(\d+)?\s*(days?|weeks?|months?|quarters?|years?)\b/i)
  if (rel) return `${rel[1] || 1}${rel[2][0].toLowerCase()}`
  return null
}

function stripTimeframePhrases(text) {
  return String(text || '')
    .replace(/\b(\d{4}-\d{2}-\d{2})\s*(?:\.\.|to|–|-)\s*(\d{4}-\d{2}-\d{2})\b/gi, ' ')
    .replace(/\b(?:over the |in the )?(?:past|last)\s+(?:\d+\s+)?(?:days?|weeks?|months?|quarters?|years?)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function reconstructOpenAlexAbstract(invertedIndex) {
  if (!invertedIndex || typeof invertedIndex !== 'object') return ''
  const words = []
  for (const [token, positions] of Object.entries(invertedIndex)) {
    if (!Array.isArray(positions)) continue
    for (const pos of positions) {
      if (Number.isInteger(pos) && pos >= 0 && pos < 10_000) words[pos] = token
    }
  }
  return words.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim()
}

// Abstracts put their results at the end, so a long one loses its middle (background, methods detail), never its end.
function cleanAbstractText(raw, maxLen = 4000) {
  const s = String(raw || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  if (s.length <= maxLen) return s
  const head = Math.floor(maxLen * 0.3)
  return `${s.slice(0, head).replace(/\s+\S*$/, '')} […] ${s.slice(s.length - (maxLen - head - 5)).replace(/^\S*\s+/, '')}`
}

function extractQueryTerms(query) {
  const cleaned = String(query || '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ')
  const tokens = cleaned.split(/\s+/).map(t => t.replace(/^-+|-+$/g, '')).filter(t => t.length >= 3 && !STOP_WORDS.has(t))
  return [...new Set(tokens)]
}

function scorePreprintMatch(record, terms) {
  if (!terms.length) return 1
  const title = String(record.title || '').toLowerCase()
  const abstract = String(record.abstract || '').toLowerCase()
  const category = String(record.category || '').toLowerCase()
  let score = 0
  let matchedTerms = 0
  for (const term of terms) {
    const inTitle = title.includes(term)
    const inAbstract = abstract.includes(term)
    const inCategory = category.includes(term)
    if (inTitle || inAbstract || inCategory) matchedTerms++
    if (inTitle) score += 3
    if (inAbstract) score += 1.5
    if (inCategory) score += 1
  }
  const minRequired = terms.length <= 2 ? terms.length : Math.max(2, Math.ceil(terms.length * 0.5))
  if (matchedTerms < minRequired) return 0
  return score
}

function parsePubMedXmlAbstracts(xmlText) {
  const map = new Map()
  if (!xmlText || typeof xmlText !== 'string') return map
  const $ = cheerio.load(xmlText, { xmlMode: true })
  const monthMap = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' }
  $('PubmedArticle').each((_, el) => {
    const node = $(el)
    const pmid = node.find('MedlineCitation > PMID').first().text().trim()
    if (!pmid) return
    const parts = []
    node.find('Abstract > AbstractText').each((__, absEl) => {
      const a = $(absEl)
      const label = (a.attr('Label') || '').trim()
      const text = a.text().replace(/\s+/g, ' ').trim()
      if (!text) return
      parts.push(label && label.toUpperCase() !== 'UNASSIGNED' ? `${label}: ${text}` : text)
    })
    const artDate = node.find('ArticleDate').first()
    const pubDateNode = node.find('JournalIssue > PubDate').first()
    const y = (artDate.find('Year').text() || pubDateNode.find('Year').text() || '').trim()
    const mRaw = (artDate.find('Month').text() || pubDateNode.find('Month').text() || '').trim()
    const dRaw = (artDate.find('Day').text() || pubDateNode.find('Day').text() || '').trim()
    const m = /^\d{1,2}$/.test(mRaw) ? mRaw.padStart(2, '0') : (monthMap[mRaw.slice(0, 3).toLowerCase()] || '')
    const d = /^\d{1,2}$/.test(dRaw) ? dRaw.padStart(2, '0') : ''
    const pubDate = y ? [y, m, d].filter(Boolean).join('-') : ''
    map.set(pmid, { abstract: cleanAbstractText(parts.join(' ')), pubDate })
  })
  return map
}

function extractCitations(text) {
  const s = String(text || '')
  const found = []
  const seen = new Map()
  const add = (kind, id, matchIndex) => {
    // In a table each row is its own reference: don't read the year from the row above.
    const rowStart = s.lastIndexOf('\n', matchIndex) + 1
    const rowEnd = s.indexOf('\n', matchIndex) < 0 ? s.length : s.indexOf('\n', matchIndex)
    const inRow = s[rowStart] === '|'
    const start = Math.max(inRow ? rowStart : 0, matchIndex - (inRow ? 400 : 140))
    const end = Math.min(inRow ? rowEnd : s.length, matchIndex + id.length + 140)
    const context = s.slice(start, end).replace(/\s+/g, ' ').trim()
    // Years near the identifier, wherever it is cited. Its own digits (10.3390/engproc2021...) are not a claim.
    const years = [...context.split(id).join(' ').matchAll(/\b(19\d{2}|20\d{2})\b/g)].map(y => Number(y[1]))
    const key = `${kind}:${id.toLowerCase()}`
    if (seen.has(key)) { seen.get(key).claimedYears.push(...years); return }
    const item = { kind, id, context, claimedYear: years[0] ?? null, claimedYears: years }
    seen.set(key, item)
    found.push(item)
  }

  // DOIs (e.g., 10.1056/NEJMoa2034577)
  const doiRe = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)/g
  let m
  while ((m = doiRe.exec(s)) !== null) add('doi', normalizeDoi(m[1]), m.index)

  // PMIDs (e.g., PMID: 33301246 or PMID 33301246)
  const pmidRe = /\bPMID\s*[:#]?\s*(\d{5,9})\b/gi
  while ((m = pmidRe.exec(s)) !== null) add('pmid', m[1], m.index)

  // ClinicalTrials.gov NCT IDs (e.g., NCT04368728)
  const nctRe = /\b(NCT\d{8})\b/gi
  while ((m = nctRe.exec(s)) !== null) add('nct', m[1].toUpperCase(), m.index)

  return found
}

// PubMed allows three requests a second without a key and answers 429 beyond that: space requests out and retry when told to slow down.
const nextSlot = new Map()
const pause = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason); return }
  const stop = () => { clearTimeout(t); reject(signal.reason) }
  const t = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve() }, ms)
  signal?.addEventListener('abort', stop, { once: true })
})
async function politeFetch(fetchFn, url, options = {}) {
  const real = fetchFn === fetch
  for (let attempt = 0; ; attempt++) {
    if (real && url.includes('eutils.ncbi.nlm.nih.gov')) {
      const at = Math.max(Date.now(), nextSlot.get('ncbi') || 0)
      nextSlot.set('ncbi', at + 400)
      if (at > Date.now()) await pause(at - Date.now(), options.signal)
    }
    const res = await fetchFn(url, options)
    if (res.status !== 429 || attempt >= 3 || !real) return res
    await pause(1200 * (attempt + 1), options.signal)
  }
}

async function fetchJson(url, { fetchFn = fetch, timeoutMs = 15_000, signal = null } = {}) {
  const sig = signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs)
  const res = await politeFetch(fetchFn, url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: sig,
  })
  if (res.status === 404) return { notFound: true, data: null }
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`)
  return { notFound: false, data: await res.json() }
}

async function fetchText(url, { fetchFn = fetch, timeoutMs = 15_000, signal = null, accept = 'application/xml,text/xml,text/plain' } = {}) {
  const sig = signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs)
  const res = await politeFetch(fetchFn, url, {
    headers: { 'User-Agent': USER_AGENT, Accept: accept },
    signal: sig,
  })
  if (res.status === 404) return { notFound: true, text: '' }
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`)
  const text = typeof res.text === 'function' ? await res.text() : ''
  return { notFound: false, text }
}

async function fetchCrossrefByDoi(doi, { fetchFn = fetch } = {}) {
  const clean = normalizeDoi(doi)
  const url = `https://api.crossref.org/works/${encodeURIComponent(clean)}`
  const { notFound, data } = await fetchJson(url, { fetchFn })
  if (notFound || !data?.message) return null
  const msg = data.message
  const authors = (msg.author || []).map(a => [a.family, a.given].filter(Boolean).join(', ')).filter(Boolean)
  const dateParts = msg.published?.['date-parts']?.[0] || msg['published-print']?.['date-parts']?.[0] || msg['published-online']?.['date-parts']?.[0] || msg.issued?.['date-parts']?.[0] || []
  const year = dateParts[0] || null
  const title = Array.isArray(msg.title) ? msg.title[0] : (msg.title || '')
  const journal = Array.isArray(msg['container-title']) ? msg['container-title'][0] : (msg['container-title'] || '')
  const retracted = (msg['update-to'] || []).some(u => /retract/i.test(u.type || '')) || (msg.relation && JSON.stringify(msg.relation).toLowerCase().includes('retract'))
  return {
    kind: 'doi',
    id: clean,
    doi: clean,
    title: String(title || '').replace(/<[^>]+>/g, '').trim(),
    authors,
    year,
    journal,
    volume: msg.volume || '',
    issue: msg.issue || '',
    pages: msg.page || '',
    url: msg.URL || `https://doi.org/${clean}`,
    retracted: !!retracted,
    source: 'Crossref',
  }
}

async function fetchPubMedByPmid(pmid, { fetchFn = fetch } = {}) {
  const id = String(pmid || '').replace(/\D+/g, '')
  if (!id) return null
  const url = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=${encodeURIComponent(id)}&retmode=json`
  const { notFound, data } = await fetchJson(url, { fetchFn })
  const rec = data?.result?.[id]
  if (notFound || !rec || rec.error) return null
  const authors = (rec.authors || []).map(a => a.name).filter(Boolean)
  const yearMatch = String(rec.pubdate || '').match(/\b(19\d{2}|20\d{2})\b/)
  const doiObj = (rec.articleids || []).find(a => a.idtype === 'doi')
  return {
    kind: 'pmid',
    id,
    pmid: id,
    doi: doiObj?.value || '',
    title: String(rec.title || '').replace(/\.$/, '').trim(),
    authors,
    year: yearMatch ? Number(yearMatch[1]) : null,
    journal: rec.fulljournalname || rec.source || '',
    volume: rec.volume || '',
    issue: rec.issue || '',
    pages: rec.pages || '',
    url: `https://pubmed.ncbi.nlm.nih.gov/${id}/`,
    retracted: (rec.pubtype || []).some(t => /retract/i.test(t)),
    source: 'PubMed',
  }
}

async function searchPubMed(query, { maxResults = 8, fromDate = null, toDate = null, sort = 'relevance', includeAbstracts = false, fetchFn = fetch, privacyPolicy, signal = null } = {}) {
  assertNetworkAllowed(privacyPolicy)
  const q = String(query || '').trim()
  if (!q) return []
  const limit = Math.max(1, Math.min(25, Number(maxResults) || 8))
  const sortParam = (sort === 'date' || sort === 'pub_date') ? 'pub_date' : 'relevance'
  const params = new URLSearchParams({ db: 'pubmed', term: q, retmax: String(limit), retmode: 'json', sort: sortParam })
  const minD = parseIsoDate(fromDate)
  const maxD = parseIsoDate(toDate)
  if (minD || maxD) {
    params.set('datetype', 'pdat')
    if (minD) params.set('mindate', formatIsoDate(minD).replace(/-/g, '/'))
    if (maxD) params.set('maxdate', formatIsoDate(maxD).replace(/-/g, '/'))
  }
  const searchUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?${params.toString()}`
  const { data } = await fetchJson(searchUrl, { fetchFn, signal })
  const ids = data?.esearchresult?.idlist || []
  if (!ids.length) return []
  const sumUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=${ids.join(',')}&retmode=json`
  const sum = await fetchJson(sumUrl, { fetchFn, signal })
  let abstractMap = new Map()
  if (includeAbstracts) {
    try {
      const fetchUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=${ids.join(',')}&retmode=xml`
      const xmlRes = await fetchText(fetchUrl, { fetchFn, signal })
      if (!xmlRes.notFound && xmlRes.text) abstractMap = parsePubMedXmlAbstracts(xmlRes.text)
    } catch {
      // Keep summary metadata even if XML abstract fetch fails transiently.
    }
  }
  const out = []
  for (const id of ids) {
    const rec = sum.data?.result?.[id]
    if (!rec || rec.error) continue
    const yearMatch = String(rec.pubdate || '').match(/\b(19\d{2}|20\d{2})\b/)
    const doiObj = (rec.articleids || []).find(a => a.idtype === 'doi')
    const enriched = abstractMap.get(id)
    const pubTypes = rec.pubtype || []
    const isPreprint = pubTypes.some(t => /preprint/i.test(t)) || PREPRINT_VENUES.test(rec.fulljournalname || rec.source || '')
    out.push({
      kind: 'pmid',
      id,
      pmid: id,
      doi: doiObj?.value ? normalizeDoi(doiObj.value) : '',
      title: String(rec.title || '').replace(/\.$/, '').trim(),
      authors: (rec.authors || []).map(a => a.name).filter(Boolean),
      year: yearMatch ? Number(yearMatch[1]) : null,
      pubDate: enriched?.pubDate || String(rec.sortpubdate || rec.pubdate || '').slice(0, 10).replace(/\//g, '-'),
      journal: rec.fulljournalname || rec.source || '',
      volume: rec.volume || '',
      issue: rec.issue || '',
      pages: rec.pages || '',
      abstract: enriched?.abstract || '',
      peerReviewed: !isPreprint,
      evidenceType: isPreprint ? 'preprint' : 'peer-reviewed',
      retracted: pubTypes.some(t => /retract/i.test(t)),
      url: `https://pubmed.ncbi.nlm.nih.gov/${id}/`,
      source: 'PubMed',
    })
  }
  return out
}

async function fetchClinicalTrialByNct(nctId, { fetchFn = fetch } = {}) {
  const id = String(nctId || '').trim().toUpperCase()
  const url = `https://clinicaltrials.gov/api/v2/studies/${encodeURIComponent(id)}`
  const { notFound, data } = await fetchJson(url, { fetchFn })
  if (notFound || !data?.protocolSection) return null
  const ps = data.protocolSection
  const idMod = ps.identificationModule || {}
  const stMod = ps.statusModule || {}
  const dMod = ps.designModule || {}
  const sMod = ps.sponsorCollaboratorsModule || {}
  const cMod = ps.conditionsModule || {}
  const startYear = String(stMod.startDateStruct?.date || '').match(/\b(19\d{2}|20\d{2})\b/)
  return {
    kind: 'nct',
    id: idMod.nctId || id,
    nctId: idMod.nctId || id,
    title: idMod.briefTitle || idMod.officialTitle || '',
    status: stMod.overallStatus || '',
    phases: dMod.phases || [],
    studyType: dMod.studyType || '',
    enrollment: dMod.enrollmentInfo?.count ?? null,
    sponsor: sMod.leadSponsor?.name || '',
    conditions: cMod.conditions || [],
    year: startYear ? Number(startYear[1]) : null,
    url: `https://clinicaltrials.gov/study/${idMod.nctId || id}`,
    source: 'ClinicalTrials.gov',
  }
}

async function searchClinicalTrials(query, { maxResults = 8, fromDate = null, toDate = null, dateField = 'LastUpdatePostDate', includeDetails = false, fetchFn = fetch, privacyPolicy, signal = null } = {}) {
  assertNetworkAllowed(privacyPolicy)
  const q = String(query || '').trim()
  if (!q) return []
  const limit = Math.max(1, Math.min(25, Number(maxResults) || 8))
  const params = new URLSearchParams({ 'query.term': q, pageSize: String(limit) })
  const minD = parseIsoDate(fromDate)
  const maxD = parseIsoDate(toDate)
  if (minD || maxD) {
    const field = VALID_CT_DATE_FIELDS.has(dateField) ? dateField : 'LastUpdatePostDate'
    params.set('filter.advanced', `AREA[${field}]RANGE[${minD ? formatIsoDate(minD) : 'MIN'},${maxD ? formatIsoDate(maxD) : 'MAX'}]`)
    params.set('sort', `${field}:desc`)
  }
  const url = `https://clinicaltrials.gov/api/v2/studies?${params.toString()}`
  const { data } = await fetchJson(url, { fetchFn, signal })
  const studies = data?.studies || []
  return studies.map(st => {
    const ps = st.protocolSection || {}
    const idMod = ps.identificationModule || {}
    const stMod = ps.statusModule || {}
    const dMod = ps.designModule || {}
    const sMod = ps.sponsorCollaboratorsModule || {}
    const cMod = ps.conditionsModule || {}
    const descMod = ps.descriptionModule || {}
    const outMod = ps.outcomesModule || {}
    const armMod = ps.armsInterventionsModule || {}
    const startDate = stMod.startDateStruct?.date || ''
    const lastUpdateDate = stMod.lastUpdatePostDateStruct?.date || stMod.lastUpdateSubmitDate || ''
    const yearMatch = String(startDate || lastUpdateDate).match(/\b(19\d{2}|20\d{2})\b/)
    return {
      kind: 'nct',
      id: idMod.nctId || '',
      nctId: idMod.nctId || '',
      title: idMod.briefTitle || idMod.officialTitle || '',
      status: stMod.overallStatus || '',
      phases: dMod.phases || [],
      studyType: dMod.studyType || '',
      enrollment: dMod.enrollmentInfo?.count ?? null,
      sponsor: sMod.leadSponsor?.name || '',
      conditions: cMod.conditions || [],
      startDate,
      lastUpdateDate,
      year: yearMatch ? Number(yearMatch[1]) : null,
      hasResults: !!st.hasResults,
      ...(includeDetails || descMod.briefSummary ? { briefSummary: cleanAbstractText(descMod.briefSummary, 900) } : {}),
      ...(includeDetails || outMod.primaryOutcomes?.length ? { primaryOutcomes: (outMod.primaryOutcomes || []).map(o => o.measure).filter(Boolean).slice(0, 4) } : {}),
      ...(includeDetails || armMod.interventions?.length ? { interventions: (armMod.interventions || []).map(i => i.name).filter(Boolean).slice(0, 5) } : {}),
      evidenceType: 'clinical-trial',
      url: `https://clinicaltrials.gov/study/${idMod.nctId || ''}`,
      source: 'ClinicalTrials.gov',
    }
  }).filter(x => x.nctId)
}

async function searchOpenAlex(query, { maxResults = 10, fromDate = null, toDate = null, sort = 'relevance_score:desc', fetchFn = fetch, privacyPolicy, signal = null } = {}) {
  assertNetworkAllowed(privacyPolicy)
  const q = String(query || '').trim()
  if (!q) return []
  const limit = Math.max(1, Math.min(25, Number(maxResults) || 10))
  const params = new URLSearchParams({
    search: q,
    'per-page': String(limit),
    select: 'id,doi,title,publication_year,publication_date,cited_by_count,type,open_access,primary_location,authorships,abstract_inverted_index,is_retracted',
  })
  const filters = []
  const minD = parseIsoDate(fromDate)
  const maxD = parseIsoDate(toDate)
  if (minD) filters.push(`from_publication_date:${formatIsoDate(minD)}`)
  if (maxD) filters.push(`to_publication_date:${formatIsoDate(maxD)}`)
  if (filters.length) params.set('filter', filters.join(','))
  if (sort) params.set('sort', sort)
  const url = `https://api.openalex.org/works?${params.toString()}`
  const { data } = await fetchJson(url, { fetchFn, signal })
  const works = data?.results || []
  return works.map(w => {
    const doi = w.doi ? normalizeDoi(w.doi) : ''
    const openalexId = String(w.id || '').replace(/^https?:\/\/openalex\.org\//i, '')
    const journal = w.primary_location?.source?.display_name || ''
    const srcType = w.primary_location?.source?.type || ''
    const isPreprint = w.type === 'preprint' || (srcType === 'repository' && PREPRINT_VENUES.test(journal)) || PREPRINT_VENUES.test(journal)
    const authors = (w.authorships || []).map(a => a.author?.display_name).filter(Boolean)
    const abstract = cleanAbstractText(reconstructOpenAlexAbstract(w.abstract_inverted_index))
    return {
      kind: doi ? 'doi' : 'openalex',
      id: doi || openalexId,
      openalexId,
      doi,
      title: String(w.title || '').replace(/<[^>]+>/g, '').trim(),
      authors,
      year: w.publication_year || null,
      pubDate: w.publication_date || (w.publication_year ? String(w.publication_year) : ''),
      journal,
      citedByCount: Number.isFinite(Number(w.cited_by_count)) ? Number(w.cited_by_count) : 0,
      openAccess: !!w.open_access?.is_oa,
      oaUrl: w.open_access?.oa_url || '',
      abstract,
      peerReviewed: !isPreprint,
      evidenceType: isPreprint ? 'preprint' : 'peer-reviewed',
      retracted: !!w.is_retracted,
      url: doi ? `https://doi.org/${doi}` : (w.primary_location?.landing_page_url || w.id || ''),
      source: 'OpenAlex',
    }
  }).filter(x => x.title)
}

async function searchPreprints(query, { servers = ['biorxiv', 'medrxiv'], fromDate = null, toDate = null, maxResults = 8, maxPages = 3, maxWindowDays = 45, fetchFn = fetch, privacyPolicy, signal = null } = {}) {
  assertNetworkAllowed(privacyPolicy)
  const q = String(query || '').trim()
  if (!q) return { items: [], scannedRange: null, truncated: false, serverStatus: {} }
  const range = resolveDateRange({ fromDate, toDate })
  // bioRxiv/medRxiv API returns chronological pages without server-side keyword search;
  // cap scan window to the most recent maxWindowDays so long ranges stay fast and fresh.
  let scanFrom = range.fromDate
  let windowCapped = false
  if (range.days > maxWindowDays) {
    const endD = parseIsoDate(range.toDate)
    scanFrom = formatIsoDate(new Date(endD.getTime() - maxWindowDays * 86_400_000))
    windowCapped = true
  }
  const terms = extractQueryTerms(q)
  const validServers = (Array.isArray(servers) ? servers : [servers]).map(s => String(s || '').toLowerCase()).filter(s => s === 'biorxiv' || s === 'medrxiv')
  const limit = Math.max(1, Math.min(25, Number(maxResults) || 8))
  const pagesCap = Math.max(1, Math.min(5, Number(maxPages) || 3))
  const matches = []
  const serverStatus = {}
  let truncated = windowCapped

  for (const server of validServers) {
    let cursor = 0
    let scanned = 0
    let totalAvailable = null
    let matchedCount = 0
    try {
      for (let page = 0; page < pagesCap; page++) {
        const url = `https://api.biorxiv.org/details/${server}/${scanFrom}/${range.toDate}/${cursor}/json`
        const { notFound, data } = await fetchJson(url, { fetchFn, signal, timeoutMs: 18_000 })
        if (notFound || !data) break
        const msg = Array.isArray(data.messages) ? data.messages[0] : null
        if (msg && msg.total != null) totalAvailable = Number(msg.total)
        const batch = Array.isArray(data.collection) ? data.collection : []
        if (!batch.length) break
        scanned += batch.length
        for (const rec of batch) {
          const score = scorePreprintMatch(rec, terms)
          if (score <= 0) continue
          matchedCount++
          const doi = normalizeDoi(rec.doi || '')
          const authors = String(rec.authors || '').split(/\s*;\s*/).map(s => s.trim()).filter(Boolean)
          const pubDate = String(rec.date || '').slice(0, 10)
          const yearMatch = pubDate.match(/\b(19\d{2}|20\d{2})\b/)
          matches.push({
            kind: 'doi',
            id: doi || `${server}:${rec.title}`,
            doi,
            title: String(rec.title || '').replace(/\s+/g, ' ').trim(),
            authors,
            year: yearMatch ? Number(yearMatch[1]) : null,
            pubDate,
            journal: server === 'medrxiv' ? 'medRxiv' : 'bioRxiv',
            category: rec.category || '',
            version: rec.version || '',
            publishedJournalDoi: rec.published && rec.published !== 'NA' ? normalizeDoi(rec.published) : '',
            abstract: cleanAbstractText(rec.abstract),
            peerReviewed: false,
            evidenceType: 'preprint',
            retracted: false,
            url: doi ? `https://doi.org/${doi}` : `https://www.${server}.org/`,
            source: server === 'medrxiv' ? 'medRxiv' : 'bioRxiv',
            _score: score,
          })
        }
        if (batch.length < 100) break
        cursor += batch.length
        if (totalAvailable && cursor >= totalAvailable) break
      }
      if (totalAvailable && scanned < totalAvailable) truncated = true
      serverStatus[server] = { ok: true, scanned, totalAvailable, matched: matchedCount, scannedFrom: scanFrom, scannedTo: range.toDate, windowCapped }
    } catch (e) {
      serverStatus[server] = { ok: false, error: e.message, scanned, matched: matchedCount }
    }
  }

  // Keep highest-scoring and freshest preprints, deduplicating versions of the same DOI.
  const byDoi = new Map()
  for (const m of matches) {
    const key = m.doi ? m.doi.toLowerCase() : m.title.toLowerCase()
    const prev = byDoi.get(key)
    if (!prev || Number(m.version || 0) > Number(prev.version || 0) || m._score > prev._score) {
      byDoi.set(key, m)
    }
  }
  const items = [...byDoi.values()]
    .sort((a, b) => (b._score - a._score) || String(b.pubDate || '').localeCompare(String(a.pubDate || '')))
    .slice(0, limit)
    .map(({ _score, ...rest }) => rest)

  return { items, scannedRange: { fromDate: scanFrom, toDate: range.toDate, windowCapped }, truncated, serverStatus }
}

function normalizeTitleKey(title) {
  return String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

function mergeArticleRecords(a, b) {
  // Prefer peer-reviewed record metadata when merging a preprint + published version or PubMed + OpenAlex overlap.
  const primary = (a.peerReviewed && !b.peerReviewed) ? a : (!a.peerReviewed && b.peerReviewed) ? b : (a.source === 'PubMed' ? a : b)
  const secondary = primary === a ? b : a
  const sources = [...new Set([...(a.sources || [a.source]), ...(b.sources || [b.source])].filter(Boolean))]
  return {
    ...secondary,
    ...primary,
    pmid: primary.pmid || secondary.pmid || '',
    doi: primary.doi || secondary.doi || '',
    openalexId: primary.openalexId || secondary.openalexId || '',
    journal: primary.journal || secondary.journal || '',
    year: primary.year || secondary.year || null,
    pubDate: (primary.pubDate && primary.pubDate.length >= (secondary.pubDate || '').length) ? primary.pubDate : (secondary.pubDate || primary.pubDate || ''),
    authors: primary.authors?.length >= (secondary.authors?.length || 0) ? primary.authors : secondary.authors,
    abstract: (primary.abstract || '').length >= (secondary.abstract || '').length ? (primary.abstract || '') : (secondary.abstract || ''),
    citedByCount: Math.max(Number(primary.citedByCount || 0), Number(secondary.citedByCount || 0)),
    openAccess: !!(primary.openAccess || secondary.openAccess),
    oaUrl: primary.oaUrl || secondary.oaUrl || '',
    peerReviewed: !!(primary.peerReviewed || secondary.peerReviewed),
    evidenceType: (primary.peerReviewed || secondary.peerReviewed) ? 'peer-reviewed' : 'preprint',
    retracted: !!(primary.retracted || secondary.retracted),
    sources,
  }
}

async function searchResearchHorizon({
  topic,
  queries = null,
  sort = 'date',
  timeframe = '30d',
  fromDate = null,
  toDate = null,
  sources = ['pubmed', 'openalex', 'biorxiv', 'medrxiv', 'clinicaltrials'],
  maxPerSource = 8,
  fetchFn = fetch,
  privacyPolicy,
  signal = null,
  now = new Date(),
} = {}) {
  assertNetworkAllowed(privacyPolicy)
  const rawTopic = String(topic || '').trim()
  if (!rawTopic) throw new Error('A research topic is required for horizon scanning.')
  const inferredTf = (!fromDate && !toDate && timeframe === '30d') ? inferTimeframeFromText(rawTopic) : null
  const cleanTopic = stripTimeframePhrases(rawTopic) || rawTopic
  const dateRange = resolveDateRange({ timeframe: inferredTf || timeframe, fromDate, toDate, now })
  // A literature search sends several short queries and keeps the best matches first; a recent-advances scan keeps the newest first.
  const byRelevance = sort === 'relevance'
  const terms = (Array.isArray(queries) ? queries : []).map(q => String(q || '').trim()).filter(Boolean)
  const topics = terms.length ? terms : [cleanTopic]
  const overTopics = async search => {
    const found = []
    for (const t of topics) found.push(...(await search(t)).map((item, rank) => ({ ...item, rank })))
    return found
  }
  const enabled = new Set((Array.isArray(sources) ? sources : String(sources || '').split(/[,\s]+/)).map(s => String(s || '').trim().toLowerCase()).filter(Boolean))
  if (!enabled.size) ['pubmed', 'openalex', 'biorxiv', 'medrxiv', 'clinicaltrials'].forEach(s => enabled.add(s))
  const limit = Math.max(1, Math.min(20, Number(maxPerSource) || 8))

  const sourceStatus = {}
  const jobs = []

  if (enabled.has('pubmed')) {
    jobs.push((async () => {
      try {
        const items = await overTopics(t => searchPubMed(t, { maxResults: limit, fromDate: dateRange.fromDate, toDate: dateRange.toDate, sort: byRelevance ? 'relevance' : 'pub_date', includeAbstracts: true, fetchFn, privacyPolicy, signal }))
        sourceStatus.pubmed = { ok: true, count: items.length }
        return { bucket: 'articles', items }
      } catch (e) {
        sourceStatus.pubmed = { ok: false, count: 0, error: e.message }
        return { bucket: 'articles', items: [] }
      }
    })())
  }

  if (enabled.has('openalex')) {
    jobs.push((async () => {
      try {
        const order = byRelevance ? 'relevance_score:desc' : dateRange.days >= 120 ? 'cited_by_count:desc' : 'publication_date:desc'
        const items = await overTopics(t => searchOpenAlex(t, { maxResults: limit, fromDate: dateRange.fromDate, toDate: dateRange.toDate, sort: order, fetchFn, privacyPolicy, signal }))
        sourceStatus.openalex = { ok: true, count: items.length }
        return { bucket: 'articles', items }
      } catch (e) {
        sourceStatus.openalex = { ok: false, count: 0, error: e.message }
        return { bucket: 'articles', items: [] }
      }
    })())
  }

  const preprintServers = ['biorxiv', 'medrxiv'].filter(s => enabled.has(s))
  if (preprintServers.length) {
    jobs.push((async () => {
      try {
        const res = await searchPreprints(cleanTopic, { servers: preprintServers, fromDate: dateRange.fromDate, toDate: dateRange.toDate, maxResults: limit, fetchFn, privacyPolicy, signal })
        for (const [srv, st] of Object.entries(res.serverStatus || {})) sourceStatus[srv] = { ...st, count: st.matched || 0 }
        return { bucket: 'articles', items: res.items || [] }
      } catch (e) {
        for (const srv of preprintServers) sourceStatus[srv] = { ok: false, count: 0, error: e.message }
        return { bucket: 'articles', items: [] }
      }
    })())
  }

  if (enabled.has('clinicaltrials')) {
    jobs.push((async () => {
      try {
        const items = await overTopics(t => searchClinicalTrials(t, { maxResults: limit, fromDate: dateRange.fromDate, toDate: dateRange.toDate, dateField: 'LastUpdatePostDate', includeDetails: true, fetchFn, privacyPolicy, signal }))
        sourceStatus.clinicaltrials = { ok: true, count: items.length }
        return { bucket: 'trials', items }
      } catch (e) {
        sourceStatus.clinicaltrials = { ok: false, count: 0, error: e.message }
        return { bucket: 'trials', items: [] }
      }
    })())
  }

  const settled = await Promise.all(jobs)
  const rawArticles = []
  const clinicalTrials = []
  for (const res of settled) {
    if (res.bucket === 'trials') clinicalTrials.push(...res.items)
    else rawArticles.push(...res.items)
  }

  // Deduplicate articles by DOI first, then normalized title.
  const deduped = []
  const byDoi = new Map()
  const byTitle = new Map()
  for (const rec of rawArticles) {
    const doiKey = rec.doi ? normalizeDoi(rec.doi).toLowerCase() : ''
    const titleKey = normalizeTitleKey(rec.title)
    const existingIdx = (doiKey && byDoi.has(doiKey)) ? byDoi.get(doiKey) : (titleKey && byTitle.has(titleKey) ? byTitle.get(titleKey) : -1)
    if (existingIdx >= 0) {
      const merged = { ...mergeArticleRecords(deduped[existingIdx], rec), rank: Math.min(deduped[existingIdx].rank ?? 99, rec.rank ?? 99) }
      deduped[existingIdx] = merged
      if (merged.doi) byDoi.set(normalizeDoi(merged.doi).toLowerCase(), existingIdx)
      if (titleKey) byTitle.set(titleKey, existingIdx)
    } else {
      const idx = deduped.length
      const normalized = { ...rec, sources: rec.sources || [rec.source].filter(Boolean) }
      deduped.push(normalized)
      if (doiKey) byDoi.set(doiKey, idx)
      if (titleKey) byTitle.set(titleKey, idx)
    }
  }

  const peerReviewed = deduped
    .filter(r => r.peerReviewed !== false)
    .sort((a, b) => (byRelevance ? (a.rank ?? 99) - (b.rank ?? 99) : 0) || String(b.pubDate || b.year || '').localeCompare(String(a.pubDate || a.year || '')) || ((b.citedByCount || 0) - (a.citedByCount || 0)))
  const preprints = deduped
    .filter(r => r.peerReviewed === false)
    .sort((a, b) => String(b.pubDate || b.year || '').localeCompare(String(a.pubDate || a.year || '')))

  // Deduplicate trials by NCT ID.
  const trialsSeen = new Set()
  const uniqueTrials = clinicalTrials.filter(t => {
    if (!t.nctId || trialsSeen.has(t.nctId)) return false
    trialsSeen.add(t.nctId)
    return true
  })

  const allRecords = [...peerReviewed, ...preprints, ...uniqueTrials]
  return {
    topic: topics.join('; '),
    originalTopic: rawTopic,
    dateRange,
    retrievedAt: new Date(now).toISOString(),
    sourceStatus,
    counts: {
      total: allRecords.length,
      peerReviewed: peerReviewed.length,
      preprints: preprints.length,
      clinicalTrials: uniqueTrials.length,
      deduplicatedMerged: Math.max(0, rawArticles.length - deduped.length),
    },
    peerReviewed,
    preprints,
    clinicalTrials: uniqueTrials,
    bibtex: toBibTeX(allRecords),
    ris: toRIS(allRecords),
  }
}

function formatHorizonCorpusForPrompt(horizon, { maxChars = 32_000, abstractChars = 800, maxArticles = Infinity, maxTrials = Infinity } = {}) {
  if (!horizon) return 'No horizon scan data available.'
  const lines = [
    `# Research Horizon Corpus: ${horizon.topic}`,
    `Window: ${horizon.dateRange.fromDate} to ${horizon.dateRange.toDate} (${horizon.dateRange.label})`,
    `Retrieved: ${horizon.counts.peerReviewed} peer-reviewed articles, ${horizon.counts.preprints} preprints (NOT peer-reviewed), ${horizon.counts.clinicalTrials} clinical trials (${horizon.counts.deduplicatedMerged} duplicates merged).`,
    `Source status: ${Object.entries(horizon.sourceStatus || {}).map(([k, v]) => v.ok ? `${k}=${v.count}${v.windowCapped ? ` (recent ${v.scannedFrom}..${v.scannedTo})` : ''}` : `${k}=ERROR(${v.error})`).join('; ')}`,
    '',
  ]

  const addArticleSection = (heading, items) => {
    lines.push(`## ${heading} (${items.length})`)
    if (!items.length) { lines.push('(none found in this window)\n'); return }
    items.forEach((r, i) => {
      const authors = (r.authors || []).slice(0, 4).join(', ') + ((r.authors || []).length > 4 ? ' et al.' : '')
      const ids = [r.pmid ? `PMID: ${r.pmid}` : '', r.doi ? `DOI: ${r.doi}` : ''].filter(Boolean).join(' | ')
      const meta = [r.pubDate || r.year || 'n.d.', r.journal || '', r.citedByCount ? `cited: ${r.citedByCount}` : '', r.retracted ? 'RETRACTED' : '', r.peerReviewed === false ? 'PREPRINT' : ''].filter(Boolean).join(' · ')
      lines.push(`${i + 1}. **${r.title}**`)
      lines.push(`   - ${authors || 'Unknown authors'} | ${meta}${ids ? ` | ${ids}` : ''} | Sources: ${(r.sources || [r.source]).join(', ')}`)
      if (r.abstract) lines.push(`   - Abstract: ${cleanAbstractText(r.abstract, abstractChars)}`)
      else lines.push('   - Abstract: (unavailable — title/metadata only; do not infer methods or numbers)')
    })
    lines.push('')
  }

  const articles = horizon.peerReviewed || []
  addArticleSection('Peer-Reviewed Literature', articles.slice(0, maxArticles))
  if (articles.length > maxArticles) lines.push(`(${articles.length - maxArticles} lower-ranked articles are not listed here; the saved search file has all of them.)\n`)
  addArticleSection('Preprints (Not Yet Peer-Reviewed)', horizon.preprints || [])

  lines.push(`## Clinical Trials (${(horizon.clinicalTrials || []).length})`)
  if (!(horizon.clinicalTrials || []).length) {
    lines.push('(none updated in this window)\n')
  } else {
    horizon.clinicalTrials.slice(0, maxTrials).forEach((t, i) => {
      const meta = [t.status || 'Unknown', t.phases?.length ? t.phases.join('/') : '', t.enrollment != null ? `n=${t.enrollment}` : '', t.hasResults ? 'RESULTS POSTED' : '', t.lastUpdateDate ? `updated ${t.lastUpdateDate}` : ''].filter(Boolean).join(' · ')
      lines.push(`${i + 1}. **${t.nctId}: ${t.title}**`)
      lines.push(`   - Sponsor: ${t.sponsor || 'N/A'} | ${meta}${t.conditions?.length ? ` | Conditions: ${t.conditions.slice(0, 3).join(', ')}` : ''}`)
      if (t.interventions?.length) lines.push(`   - Interventions: ${t.interventions.join(', ')}`)
      if (t.primaryOutcomes?.length) lines.push(`   - Primary outcomes: ${t.primaryOutcomes.join('; ')}`)
      if (t.briefSummary) lines.push(`   - Summary: ${cleanAbstractText(t.briefSummary, 500)}`)
    })
    lines.push('')
  }

  const full = lines.join('\n')
  return full.length > maxChars ? `${full.slice(0, maxChars)}\n\n[Corpus truncated at ${maxChars} chars; full JSON & BibTeX saved in mission artifacts.]` : full
}

function toBibTeX(records) {
  const entries = []
  for (const r of records || []) {
    if (!r || !r.title) continue
    const firstSurname = String(r.authors?.[0] || r.sponsor || 'ref').split(/[,\s]+/)[0].replace(/[^A-Za-z0-9]/g, '') || 'ref'
    const key = `${firstSurname.toLowerCase()}${r.year || ''}${String(r.id || '').replace(/[^A-Za-z0-9]/g, '').slice(-4)}`
    if (r.kind === 'nct') {
      entries.push(`@misc{${key},\n  title = {${r.title}},\n  author = {${r.sponsor || 'ClinicalTrials.gov'}},\n  howpublished = {ClinicalTrials.gov Identifier: ${r.nctId}},\n  year = {${r.year || ''}},\n  url = {${r.url || ''}}\n}`)
    } else {
      const fields = [
        `  title = {${r.title}}`,
        r.authors?.length ? `  author = {${r.authors.join(' and ')}}` : null,
        r.journal ? `  journal = {${r.journal}}` : null,
        r.year ? `  year = {${r.year}}` : null,
        r.volume ? `  volume = {${r.volume}}` : null,
        r.issue ? `  number = {${r.issue}}` : null,
        r.pages ? `  pages = {${r.pages}}` : null,
        r.doi ? `  doi = {${r.doi}}` : null,
        r.pmid ? `  pmid = {${r.pmid}}` : null,
        r.url ? `  url = {${r.url}}` : null,
      ].filter(Boolean)
      entries.push(`@article{${key},\n${fields.join(',\n')}\n}`)
    }
  }
  return entries.join('\n\n')
}

function toRIS(records) {
  const blocks = []
  for (const r of records || []) {
    if (!r || !r.title) continue
    const lines = [r.kind === 'nct' ? 'TY  - DATA' : 'TY  - JOUR', `TI  - ${r.title}`]
    for (const a of r.authors || []) lines.push(`AU  - ${a}`)
    if (r.journal) lines.push(`JO  - ${r.journal}`)
    if (r.year) lines.push(`PY  - ${r.year}`)
    if (r.volume) lines.push(`VL  - ${r.volume}`)
    if (r.issue) lines.push(`IS  - ${r.issue}`)
    if (r.doi) lines.push(`DO  - ${r.doi}`)
    if (r.pmid) lines.push(`AN  - PMID:${r.pmid}`)
    if (r.nctId) lines.push(`AN  - ${r.nctId}`)
    if (r.url) lines.push(`UR  - ${r.url}`)
    lines.push('ER  -')
    blocks.push(lines.join('\n'))
  }
  return blocks.join('\n\n')
}

async function verifyCitationsInText(text, { fetchFn = fetch, privacyPolicy } = {}) {
  assertNetworkAllowed(privacyPolicy)
  const extracted = extractCitations(text)
  const results = []
  for (const item of extracted) {
    try {
      let record = null
      if (item.kind === 'doi') record = await fetchCrossrefByDoi(item.id, { fetchFn })
      else if (item.kind === 'pmid') record = await fetchPubMedByPmid(item.id, { fetchFn })
      else if (item.kind === 'nct') record = await fetchClinicalTrialByNct(item.id, { fetchFn })

      if (!record) {
        results.push({ ...item, status: 'not_found', issues: [`${item.kind.toUpperCase()} "${item.id}" was not found in ${item.kind === 'doi' ? 'Crossref' : item.kind === 'pmid' ? 'PubMed' : 'ClinicalTrials.gov'}. Possible hallucinated or mistyped identifier.`], record: null })
        continue
      }
      const issues = []
      if (record.retracted) issues.push('Record is flagged as RETRACTED.')
      if (item.claimedYear && record.year && item.claimedYears.every(y => Math.abs(y - record.year) > 1)) {
        issues.push(`Context mentions year ${item.claimedYear}, but authoritative record year is ${record.year}.`)
      }
      const status = issues.length ? 'mismatch' : 'verified'
      results.push({ ...item, status, issues, record })
    } catch (e) {
      results.push({ ...item, status: 'error', issues: [`Lookup error: ${e.message}`], record: null })
    }
  }
  const verifiedRecords = results.map(r => r.record).filter(Boolean)
  const summary = {
    total: results.length,
    verified: results.filter(r => r.status === 'verified').length,
    mismatch: results.filter(r => r.status === 'mismatch').length,
    notFound: results.filter(r => r.status === 'not_found').length,
    errors: results.filter(r => r.status === 'error').length,
  }
  return {
    summary,
    results,
    bibtex: toBibTeX(verifiedRecords),
    ris: toRIS(verifiedRecords),
  }
}

module.exports = {
  extractCitations,
  normalizeDoi,
  resolveDateRange,
  inferTimeframeFromText,
  reconstructOpenAlexAbstract,
  parsePubMedXmlAbstracts,
  fetchCrossrefByDoi,
  fetchPubMedByPmid,
  searchPubMed,
  searchOpenAlex,
  searchPreprints,
  fetchClinicalTrialByNct,
  searchClinicalTrials,
  searchResearchHorizon,
  formatHorizonCorpusForPrompt,
  verifyCitationsInText,
  toBibTeX,
  toRIS,
}
