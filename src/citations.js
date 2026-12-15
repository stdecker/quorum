// Deterministic literature lookup and citation verification via PubMed E-utilities, Crossref, and ClinicalTrials.gov API v2.
// Strictly blocks network lookups when project privacyPolicy === 'local-only'.

const USER_AGENT = 'QuorumResearchDesktop/1.0 (mailto:local-user@quorum.app)'

function assertNetworkAllowed(privacyPolicy) {
  if (privacyPolicy === 'local-only') {
    throw new Error('External literature/citation lookup is blocked because this project is locked to local-only privacy.')
  }
}

function normalizeDoi(raw) {
  return String(raw || '').trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/[.,;)\]]+$/, '')
}

function extractCitations(text) {
  const s = String(text || '')
  const found = []
  const seen = new Set()
  const add = (kind, id, matchIndex) => {
    const key = `${kind}:${id.toLowerCase()}`
    if (seen.has(key)) return
    seen.add(key)
    const start = Math.max(0, matchIndex - 140)
    const end = Math.min(s.length, matchIndex + id.length + 140)
    const context = s.slice(start, end).replace(/\s+/g, ' ').trim()
    const yearMatch = context.match(/\b(19\d{2}|20\d{2})\b/)
    found.push({ kind, id, context, claimedYear: yearMatch ? Number(yearMatch[1]) : null })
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

async function fetchJson(url, { fetchFn = fetch, timeoutMs = 12_000 } = {}) {
  const res = await fetchFn(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (res.status === 404) return { notFound: true, data: null }
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`)
  return { notFound: false, data: await res.json() }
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

async function searchPubMed(query, { maxResults = 8, fetchFn = fetch, privacyPolicy } = {}) {
  assertNetworkAllowed(privacyPolicy)
  const q = String(query || '').trim()
  if (!q) return []
  const limit = Math.max(1, Math.min(20, Number(maxResults) || 8))
  const searchUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=${encodeURIComponent(q)}&retmax=${limit}&retmode=json&sort=relevance`
  const { data } = await fetchJson(searchUrl, { fetchFn })
  const ids = data?.esearchresult?.idlist || []
  if (!ids.length) return []
  const sumUrl = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=${ids.join(',')}&retmode=json`
  const sum = await fetchJson(sumUrl, { fetchFn })
  const out = []
  for (const id of ids) {
    const rec = sum.data?.result?.[id]
    if (!rec || rec.error) continue
    const yearMatch = String(rec.pubdate || '').match(/\b(19\d{2}|20\d{2})\b/)
    const doiObj = (rec.articleids || []).find(a => a.idtype === 'doi')
    out.push({
      kind: 'pmid',
      id,
      pmid: id,
      doi: doiObj?.value || '',
      title: String(rec.title || '').replace(/\.$/, '').trim(),
      authors: (rec.authors || []).map(a => a.name).filter(Boolean),
      year: yearMatch ? Number(yearMatch[1]) : null,
      journal: rec.fulljournalname || rec.source || '',
      volume: rec.volume || '',
      issue: rec.issue || '',
      pages: rec.pages || '',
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

async function searchClinicalTrials(query, { maxResults = 8, fetchFn = fetch, privacyPolicy } = {}) {
  assertNetworkAllowed(privacyPolicy)
  const q = String(query || '').trim()
  if (!q) return []
  const limit = Math.max(1, Math.min(20, Number(maxResults) || 8))
  const url = `https://clinicaltrials.gov/api/v2/studies?query.term=${encodeURIComponent(q)}&pageSize=${limit}`
  const { data } = await fetchJson(url, { fetchFn })
  const studies = data?.studies || []
  return studies.map(st => {
    const ps = st.protocolSection || {}
    const idMod = ps.identificationModule || {}
    const stMod = ps.statusModule || {}
    const dMod = ps.designModule || {}
    const sMod = ps.sponsorCollaboratorsModule || {}
    const cMod = ps.conditionsModule || {}
    return {
      kind: 'nct',
      id: idMod.nctId || '',
      nctId: idMod.nctId || '',
      title: idMod.briefTitle || idMod.officialTitle || '',
      status: stMod.overallStatus || '',
      phases: dMod.phases || [],
      enrollment: dMod.enrollmentInfo?.count ?? null,
      sponsor: sMod.leadSponsor?.name || '',
      conditions: cMod.conditions || [],
      url: `https://clinicaltrials.gov/study/${idMod.nctId || ''}`,
      source: 'ClinicalTrials.gov',
    }
  }).filter(x => x.nctId)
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
      if (item.claimedYear && record.year && Math.abs(item.claimedYear - record.year) > 1) {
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
  fetchCrossrefByDoi,
  fetchPubMedByPmid,
  searchPubMed,
  fetchClinicalTrialByNct,
  searchClinicalTrials,
  verifyCitationsInText,
  toBibTeX,
  toRIS,
}
