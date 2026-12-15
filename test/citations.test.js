const { test } = require('node:test')
const assert = require('node:assert/strict')
const { extractCitations, verifyCitationsInText, searchPubMed, searchClinicalTrials } = require('../src/citations')

test('extractCitations finds DOIs, PMIDs, and NCT trial identifiers with year context', () => {
  const sample = 'See Smith et al. (2023) DOI: 10.1056/NEJMoa2034577, PMID: 33301246, and ClinicalTrials.gov NCT04368728 (2020).'
  const found = extractCitations(sample)
  assert.equal(found.length, 3)
  assert.deepEqual(found.map(f => `${f.kind}:${f.id}`), [
    'doi:10.1056/NEJMoa2034577',
    'pmid:33301246',
    'nct:NCT04368728',
  ])
})

test('verifyCitationsInText validates DOI/PMID/NCT, flags year mismatches & missing IDs, exports BibTeX/RIS, and blocks local-only', async () => {
  await assert.rejects(
    () => verifyCitationsInText('PMID: 12345678', { privacyPolicy: 'local-only' }),
    /local-only privacy/i,
  )

  const mockFetch = async url => {
    const u = String(url)
    if (u.includes('api.crossref.org/works/10.1000%2Fgood.doi')) {
      return { ok: true, status: 200, json: async () => ({ message: { title: ['Wearable SpO2 Validation'], author: [{ family: 'Decker', given: 'Stephen' }], published: { 'date-parts': [[2024]] }, 'container-title': ['J Clin Monit'], URL: 'https://doi.org/10.1000/good.doi' } }) }
    }
    if (u.includes('api.crossref.org/works/10.1000%2Ffake.doi')) {
      return { ok: false, status: 404, json: async () => ({}) }
    }
    if (u.includes('esummary.fcgi') && u.includes('99887766')) {
      return { ok: true, status: 200, json: async () => ({ result: { '99887766': { title: 'Renal Physiology Review.', authors: [{ name: 'Smith J' }], pubdate: '2018 May', fulljournalname: 'Physiol Rev', articleids: [{ idtype: 'doi', value: '10.1152/pr.2018' }] } } }) }
    }
    if (u.includes('clinicaltrials.gov/api/v2/studies/NCT01234567')) {
      return { ok: true, status: 200, json: async () => ({ protocolSection: { identificationModule: { nctId: 'NCT01234567', briefTitle: 'Nocturnal Pulse Oximetry Accuracy' }, statusModule: { overallStatus: 'COMPLETED', startDateStruct: { date: '2023-01-10' } }, designModule: { phases: ['NA'], enrollmentInfo: { count: 120 } }, sponsorCollaboratorsModule: { leadSponsor: { name: 'Academic Medical Center' } }, conditionsModule: { conditions: ['Hypoxemia'] } } }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }

  const draft = [
    'Decker et al. (2024) validated wearable SpO2 (10.1000/good.doi).',
    'A fabricated paper claims 10.1000/fake.doi.',
    'Wrong year cited: Smith (2024) PMID: 99887766.',
    'Registered trial NCT01234567 (2023).',
  ].join('\n')

  const audit = await verifyCitationsInText(draft, { fetchFn: mockFetch, privacyPolicy: 'allow-cloud' })
  assert.equal(audit.summary.total, 4)
  assert.equal(audit.summary.verified, 2)
  assert.equal(audit.summary.notFound, 1)
  assert.equal(audit.summary.mismatch, 1)
  assert.match(audit.bibtex, /@article\{/)
  assert.match(audit.bibtex, /@misc\{/)
  assert.match(audit.ris, /TY  - JOUR/)
  assert.match(audit.ris, /AN  - NCT01234567/)
})

test('searchPubMed and searchClinicalTrials enforce local-only privacy and parse responses', async () => {
  await assert.rejects(() => searchPubMed('renal', { privacyPolicy: 'local-only' }), /local-only/i)
  await assert.rejects(() => searchClinicalTrials('wearable', { privacyPolicy: 'local-only' }), /local-only/i)

  const mockFetch = async url => {
    const u = String(url)
    if (u.includes('esearch.fcgi')) return { ok: true, status: 200, json: async () => ({ esearchresult: { idlist: ['123456'] } }) }
    if (u.includes('esummary.fcgi')) return { ok: true, status: 200, json: async () => ({ result: { '123456': { title: 'Test Study', authors: [{ name: 'Doe J' }], pubdate: '2025', fulljournalname: 'Lancet', articleids: [] } } }) }
    if (u.includes('clinicaltrials.gov/api/v2/studies?')) return { ok: true, status: 200, json: async () => ({ studies: [{ protocolSection: { identificationModule: { nctId: 'NCT09999999', briefTitle: 'Wearable HRV' }, statusModule: { overallStatus: 'RECRUITING' }, designModule: { phases: ['PHASE2'], enrollmentInfo: { count: 80 } }, sponsorCollaboratorsModule: { leadSponsor: { name: 'Sponsor X' } }, conditionsModule: { conditions: ['Arrhythmia'] } } }] }) }
    return { ok: false, status: 404, json: async () => ({}) }
  }

  const pm = await searchPubMed('wearable', { fetchFn: mockFetch })
  assert.equal(pm.length, 1)
  assert.equal(pm[0].pmid, '123456')

  const ct = await searchClinicalTrials('wearable', { fetchFn: mockFetch })
  assert.equal(ct.length, 1)
  assert.equal(ct[0].nctId, 'NCT09999999')
})
