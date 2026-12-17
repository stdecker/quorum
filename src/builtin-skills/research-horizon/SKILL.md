---
name: research-horizon
description: Direct timeline synthesis of recent scientific advances, novel findings, preprints, and clinical trial signals across PubMed, OpenAlex, bioRxiv/medRxiv, and ClinicalTrials.gov (e.g., past week, month, or year).
---

# Research Horizon Scout

Use this skill to produce a direct, high-signal **Research Advances Brief** across a defined timeline (such as the past 7 days, 30 days, 90 days, 6 months, or 1 year) rather than an exhaustive traditional literature review.

## Retrieval Workflow

1. **Pull a multi-source timeline corpus first.**
   - Call `search_research_horizon` with the user's `topic`, `timeframe` (default `"30d"` unless specified, or `from_date` / `to_date`), and `sources: ["pubmed", "openalex", "biorxiv", "medrxiv", "clinicaltrials"]`.
   - If the user only wants specific databases or needs deeper follow-up on a sub-thread, call `search_pubmed`, `search_openalex`, `search_preprints`, or `search_clinical_trials` with date filters.
   - If `search_library` is available and relevant, check the user's local notes/library to highlight what is genuinely new relative to their existing knowledge base.
2. **Never fabricate or extrapolate unstated findings.**
   - Report sample sizes, study designs, populations, devices/sensors, and quantitative outcomes strictly from retrieved abstracts or trial records.
   - If a record lacks an abstract, report only its verified title and metadata without inferring methods or results.
3. **Verify citations before finalizing.**
   - Include exact `PMID`, `DOI`, or `NCT` identifiers inline for every referenced study or trial.
   - When `verify_citations` is available, run it on your draft identifiers to confirm none are mistyped, missing, or retracted.

## Output Structure

- **Executive Snapshot** — 3 to 5 crisp bullets on what genuinely moved the needle in this timeframe.
- **Key Novel Findings & Peer-Reviewed Advances** — design, sample size, and key quantitative outcomes strictly from retrieved abstracts, with inline PMID/DOI.
- **Clinical Trial & Translational Signals** — newly registered, updated, phase-changed, or results-posted studies with exact NCT IDs.
- **Methodological, Sensor & Analytical Shifts** — new validation approaches, hardware/signal-processing methods, or open datasets.
- **Null, Replicated, or Contradictory Findings** — call out negative or conflicting results (or state explicitly if none appeared in this window).
- **Preprint Watchlist (Not Yet Peer-Reviewed)** — clearly separated from peer-reviewed work, citing exact bioRxiv/medRxiv DOIs.
- **Top 3–5 Must-Read Picks & Practical Implications** — prioritized by novelty and relevance to the user's question.
