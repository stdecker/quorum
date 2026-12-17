const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  extractCitations,
  resolveDateRange,
  inferTimeframeFromText,
  reconstructOpenAlexAbstract,
  verifyCitationsInText,
  searchPubMed,
  searchOpenAlex,
  searchPreprints,
  searchClinicalTrials,
  searchResearchHorizon,
  formatHorizonCorpusForPrompt,
} = require('../src/citations')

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

test('resolveDateRange and inferTimeframeFromText parse relative windows and explicit ISO ranges', () => {
  const now = new Date('2026-12-15T12:00:00Z')
  const r30 = resolveDateRange({ timeframe: '30d', now })
  assert.equal(r30.fromDate, '2026-11-15')
  assert.equal(r30.toDate, '2026-12-15')
  assert.equal(r30.days, 30)

  const r1y = resolveDateRange({ timeframe: '1y', now })
  assert.equal(r1y.fromDate, '2025-12-15')
  assert.equal(r1y.toDate, '2026-12-15')

  const rExp = resolveDateRange({ timeframe: '2026-06-01..2026-09-01', now })
  assert.equal(rExp.fromDate, '2026-06-01')
  assert.equal(rExp.toDate, '2026-09-01')

  assert.equal(inferTimeframeFromText('wearable SpO2 advances over the past year'), '1y')
  assert.equal(inferTimeframeFromText('cuffless BP updates in the last 3 months'), '3m')
  assert.equal(inferTimeframeFromText('papers 2026-01-01..2026-06-30'), '2026-01-01..2026-06-30')

  assert.equal(reconstructOpenAlexAbstract({ Wearable: [0], SpO2: [1], improved: [2], accuracy: [3] }), 'Wearable SpO2 improved accuracy')
})

test('searchResearchHorizon queries PubMed (with XML abstracts), OpenAlex, bioRxiv/medRxiv, and ClinicalTrials.gov, deduplicates, and enforces local-only privacy', async () => {
  await assert.rejects(() => searchOpenAlex('wearable', { privacyPolicy: 'local-only' }), /local-only/i)
  await assert.rejects(() => searchPreprints('wearable', { privacyPolicy: 'local-only' }), /local-only/i)
  await assert.rejects(() => searchResearchHorizon({ topic: 'wearable', privacyPolicy: 'local-only' }), /local-only/i)

  const seenUrls = []
  const mockFetch = async url => {
    const u = String(url)
    seenUrls.push(u)
    if (u.includes('esearch.fcgi')) {
      return { ok: true, status: 200, json: async () => ({ esearchresult: { idlist: ['40112233'] } }) }
    }
    if (u.includes('esummary.fcgi')) {
      return {
        ok: true, status: 200, json: async () => ({
          result: {
            '40112233': {
              title: 'Multi-wavelength PPG SpO2 accuracy across skin tones.',
              authors: [{ name: 'Rivera J' }, { name: 'Patel K' }],
              pubdate: '2026 Dec 02',
              sortpubdate: '2026/12/02 00:00',
              fulljournalname: 'NPJ Digital Medicine',
              articleids: [{ idtype: 'doi', value: '10.1038/s41746-026-0001' }],
            },
          },
        }),
      }
    }
    if (u.includes('efetch.fcgi')) {
      return {
        ok: true, status: 200, text: async () => `
          <PubmedArticleSet><PubmedArticle>
            <MedlineCitation><PMID>40112233</PMID>
              <Article>
                <ArticleDate><Year>2026</Year><Month>12</Month><Day>02</Day></ArticleDate>
                <Abstract>
                  <AbstractText Label="METHODS">Prospective validation in n=210 adults across Fitzpatrick I-VI.</AbstractText>
                  <AbstractText Label="RESULTS">ARMS error fell from 3.4% to 1.6%.</AbstractText>
                </Abstract>
              </Article>
            </MedlineCitation>
          </PubmedArticle></PubmedArticleSet>`,
      }
    }
    if (u.includes('api.openalex.org/works')) {
      return {
        ok: true, status: 200, json: async () => ({
          results: [
            // Same DOI as PubMed → should merge into 1 peer-reviewed record with citation count + OA URL + XML abstract.
            {
              id: 'https://openalex.org/W111',
              doi: 'https://doi.org/10.1038/s41746-026-0001',
              title: 'Multi-wavelength PPG SpO2 accuracy across skin tones',
              publication_year: 2026,
              publication_date: '2026-12-02',
              cited_by_count: 14,
              type: 'article',
              open_access: { is_oa: true, oa_url: 'https://example.org/oa.pdf' },
              primary_location: { source: { display_name: 'NPJ Digital Medicine', type: 'journal' } },
              authorships: [{ author: { display_name: 'Jordan Rivera' } }],
              abstract_inverted_index: { Short: [0], summary: [1] },
            },
            // Distinct engineering paper from OpenAlex.
            {
              id: 'https://openalex.org/W222',
              doi: 'https://doi.org/10.1109/TBME.2026.9999',
              title: 'Motion-robust PPG sensor fusion for ambulatory SpO2',
              publication_year: 2026,
              publication_date: '2026-11-28',
              cited_by_count: 6,
              type: 'article',
              open_access: { is_oa: false },
              primary_location: { source: { display_name: 'IEEE TBME', type: 'journal' } },
              authorships: [{ author: { display_name: 'A. Chen' } }],
              abstract_inverted_index: { Sensor: [0], fusion: [1], cut: [2], motion: [3], artifact: [4], by: [5], '42%': [6] },
            },
          ],
        }),
      }
    }
    if (u.includes('api.biorxiv.org/details/biorxiv/')) {
      return {
        ok: true, status: 200, json: async () => ({
          messages: [{ status: 'ok', count: 2, total: 2 }],
          collection: [
            {
              doi: '10.1101/2026.12.01.123456',
              title: 'Zero-calibration wearable PPG SpO2 model in hypoxia',
              authors: 'Kim, S.; Lee, H.',
              date: '2026-12-05',
              category: 'Bioengineering',
              version: '1',
              abstract: 'In n=48 healthy volunteers exposed to graded hypoxia, PPG SpO2 error remained below 1.8%.',
            },
            {
              doi: '10.1101/2026.12.01.999999',
              title: 'Unrelated plant genomics study',
              authors: 'Botanist, A.',
              date: '2026-12-04',
              category: 'Plant Biology',
              version: '1',
              abstract: 'Arabidopsis chloroplast assembly.',
            },
          ],
        }),
      }
    }
    if (u.includes('api.biorxiv.org/details/medrxiv/')) {
      return { ok: false, status: 503, json: async () => ({}) } // Simulate transient error on one source!
    }
    if (u.includes('clinicaltrials.gov/api/v2/studies')) {
      return {
        ok: true, status: 200, json: async () => ({
          studies: [{
            hasResults: true,
            protocolSection: {
              identificationModule: { nctId: 'NCT06543210', briefTitle: 'Wearable PPG SpO2 Clinical Validation' },
              statusModule: { overallStatus: 'COMPLETED', startDateStruct: { date: '2025-05-01' }, lastUpdatePostDateStruct: { date: '2026-12-08' } },
              designModule: { phases: ['NA'], studyType: 'INTERVENTIONAL', enrollmentInfo: { count: 160 } },
              sponsorCollaboratorsModule: { leadSponsor: { name: 'Wearable Clinical Lab' } },
              conditionsModule: { conditions: ['Hypoxemia'] },
              descriptionModule: { briefSummary: 'Bland-Altman agreement of wrist PPG SpO2 versus arterial SaO2.' },
              outcomesModule: { primaryOutcomes: [{ measure: 'SpO2 ARMS accuracy' }] },
              armsInterventionsModule: { interventions: [{ name: 'Wrist Optical Sensor' }] },
            },
          }],
        }),
      }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }

  const horizon = await searchResearchHorizon({
    topic: 'wearable PPG SpO2',
    timeframe: '30d',
    now: new Date('2026-12-15T12:00:00Z'),
    fetchFn: mockFetch,
    privacyPolicy: 'allow-cloud',
  })

  // Verify date-range parameters were passed to PubMed, OpenAlex, and ClinicalTrials.gov.
  assert.ok(seenUrls.some(u => u.includes('esearch.fcgi') && u.includes('mindate=2026%2F11%2F15') && u.includes('maxdate=2026%2F12%2F15')))
  assert.ok(seenUrls.some(u => u.includes('api.openalex.org/works') && u.includes('from_publication_date%3A2026-11-15')))
  assert.ok(seenUrls.some(u => u.includes('clinicaltrials.gov/api/v2/studies') && u.includes('LastUpdatePostDate')))

  // Deduplication merged PubMed + OpenAlex overlap into 1 rich peer-reviewed record, plus the IEEE TBME paper.
  assert.equal(horizon.counts.peerReviewed, 2)
  assert.equal(horizon.counts.deduplicatedMerged, 1)
  const merged = horizon.peerReviewed.find(r => r.pmid === '40112233')
  assert.equal(merged.citedByCount, 14)
  assert.equal(merged.openAccess, true)
  assert.match(merged.abstract, /ARMS error fell from 3\.4% to 1\.6%/)
  assert.deepEqual(merged.sources.sort(), ['OpenAlex', 'PubMed'])

  // Preprint filtering kept the matching wearable PPG SpO2 preprint and excluded unrelated plant genomics.
  assert.equal(horizon.counts.preprints, 1)
  assert.equal(horizon.preprints[0].peerReviewed, false)
  assert.equal(horizon.preprints[0].doi, '10.1101/2026.12.01.123456')

  // Partial failure on medRxiv was recorded cleanly without failing the scan.
  assert.equal(horizon.sourceStatus.medrxiv.ok, false)
  assert.match(horizon.sourceStatus.medrxiv.error, /503/)

  // Clinical trial details & results flag preserved.
  assert.equal(horizon.counts.clinicalTrials, 1)
  assert.equal(horizon.clinicalTrials[0].hasResults, true)
  assert.match(horizon.clinicalTrials[0].briefSummary, /Bland-Altman/)

  // Formatted prompt corpus and BibTeX include verified identifiers and separate preprints cleanly.
  const promptText = formatHorizonCorpusForPrompt(horizon)
  assert.match(promptText, /Peer-Reviewed Literature \(2\)/)
  assert.match(promptText, /Preprints \(Not Yet Peer-Reviewed\) \(1\)/)
  assert.match(promptText, /PMID: 40112233/)
  assert.match(promptText, /NCT06543210/)
  assert.match(horizon.bibtex, /10\.1038\/s41746-026-0001/)
})
