const fs = require('node:fs')
const crypto = require('node:crypto')

// Built-in guided workflow kits for Clinical Development, Research Analysis, and University Teaching.
// Every kit starts local-first; ONLY student-record / FERPA grading workflows hard-lock local-only privacy.
const BUILTIN_WORKFLOWS = Object.freeze([
  {
    id: 'clinical-protocol-icf-guided',
    name: 'Write a protocol, consent form or IRB packet',
    domain: 'clinical',
    supportsTemplate: true,
    description: 'Asks you for what is missing, drafts from your study facts, fills in your Word template if you pick one, then reviews the draft against what you supplied.',
    steps: [
      {
        name: 'Read the Word template',
        type: 'template_inspect',
        agent: 'clinical-development',
        confirmFields: true,
        outputKey: 'template_info',
      },
      {
        name: 'List the facts and ask what is missing',
        agent: 'clinical-development',
        model: 'auto',
        pauseForFeedbackAfter: true,
        feedbackKey: 'intake_feedback',
        feedbackPrompt: 'Answer the clarifying questions or adjust the proposed section outline below.',
        prompt: 'You are preparing a clinical document (protocol, informed consent, or IRB packet) strictly from supplied facts.\n\nTemplate info: {{template_info}}\nRequest: {{input}}\n\n1) List the confirmed study facts provided so far.\n2) Propose a concise section-by-section outline.\n3) Ask 3 to 6 concrete, high-value clarifying questions about missing parameters (population, endpoints, risks, visit schedule, device details, or institutional requirements).\nDo NOT fabricate study facts or regulatory citations.',
        outputKey: 'intake_plan',
      },
      {
        name: 'Write the draft',
        agent: 'clinical-development',
        model: 'auto',
        prompt: 'Draft the complete clinical document content strictly following the approved outline and user answers.\n\nOriginal request: {{input}}\nOutline & questions: {{intake_plan}}\nUser feedback & answers: {{intake_feedback}}\nTemplate info: {{template_info}}\n\nRules: Never invent data, citations, or institutional approvals. Clearly mark any remaining human-input items. If a Word template with placeholder fields is being populated next, include a fenced ```json block mapping each placeholder key to its complete final text.',
        outputKey: 'draft',
      },
      {
        name: 'Fill in the Word template',
        type: 'template_populate',
        agent: 'clinical-development',
        valuesFromOutput: 'draft',
        allowPartial: true,
        outputKey: 'populated_document',
      },
      {
        name: 'Review the draft for gaps and readability',
        agent: 'regulatory-documentation',
        model: 'auto',
        requireApproval: true,
        approvalReason: 'Review the drafted content and generated document before running the final independent regulatory QA pass.',
        prompt: 'Independently audit this clinical draft against the supplied facts and feedback. Identify unsupported claims, missing required IRB/protocol elements, readability issues, and every item requiring formal human regulatory sign-off. Do not claim IRB or legal approval.\n\nDraft:\n{{draft}}\n\nTemplate output:\n{{populated_document}}',
        outputKey: 'qa_report',
      },
    ],
  },
  {
    id: 'clinical-sap-analysis-simulation',
    name: 'Plan and run a statistical analysis',
    domain: 'clinical',
    description: 'Proposes a statistical analysis plan, power calculation or simulation for you to adjust, then runs it in Python and checks the reported numbers against the output.',
    steps: [
      {
        name: 'Look at the data and propose a plan',
        agent: 'biostatistician',
        model: 'auto',
        pauseForFeedbackAfter: true,
        feedbackKey: 'sap_feedback',
        feedbackPrompt: 'Review the proposed endpoints, statistical tests, power/simulation assumptions, and confirm or modify before Quorum runs Python code.',
        prompt: 'Inspect any CSV/data files in the working folder using your tools (list_files / read_file) and propose a concise Statistical Analysis Plan or physiological/device simulation design for: {{input}}\n\nSpecify: primary/secondary endpoints, statistical tests and assumption checks, sample size/power parameters, planned publication figures, and any clarifying questions for the investigator.',
        outputKey: 'sap_plan',
      },
      {
        name: 'Write and run the analysis in Python',
        agent: 'biostatistician',
        model: 'auto',
        permission: 'figures',
        prompt: 'Write a clean, reproducible Python script in the working folder and execute it with run_scientific_script to compute all statistics, power/simulation results, and 300-dpi figures.\n\nApproved plan: {{sap_plan}}\nInvestigator feedback: {{sap_feedback}}\n\nRules: Every numerical result you report MUST come from actual script execution output, never mental calculation. Save outputs inside the working folder.',
        outputKey: 'analysis_results',
      },
      {
        name: 'Check the numbers against the output',
        agent: 'scientific-reviewer',
        model: 'auto',
        prompt: 'Independently check the analysis summary against the executed script and output files in the working folder. Confirm that every reported statistic, p-value, sample size, and figure matches actual computed outputs and note any violated assumptions or limitations.\n\nAnalysis report:\n{{analysis_results}}',
        outputKey: 'verification_report',
      },
    ],
  },
  {
    id: 'teaching-syllabus-reviser',
    name: 'Syllabus revision from instructions',
    domain: 'education',
    description: 'Reads a Word syllabus in the project folder, proposes edits from your instructions, then applies the ones you accept.',
    steps: [
      {
        name: 'Read the syllabus and propose edits',
        agent: 'course-developer',
        model: 'auto',
        pauseForFeedbackAfter: true,
        feedbackKey: 'syllabus_feedback',
        feedbackPrompt: 'Review the proposed targeted syllabus changes below. Confirm, adjust dates/policies, or add changes before Quorum edits your Word document.',
        prompt: 'Inspect the syllabus file in the working folder (use list_files and read_file) and analyze these revision instructions: {{input}}\n\nPropose an exact table of old text → new text replacements (term, dates, office hours, schedule rows, and policy updates) plus any new headings/paragraphs needed. Do NOT edit the file yet.',
        outputKey: 'revision_plan',
      },
      {
        name: 'Edit the Word file',
        agent: 'course-developer',
        model: 'auto',
        prompt: 'Apply the approved syllabus revisions to the Word .docx file using edit_word_document (and edit_word_structure if structural insertions were approved). Preserve existing styles and formatting, and report the verified backup path and every applied change.\n\nProposed plan: {{revision_plan}}\nInstructor feedback: {{syllabus_feedback}}',
        outputKey: 'revision_result',
      },
    ],
  },
  {
    id: 'teaching-student-grading-qa',
    name: 'Review a graded packet',
    domain: 'education',
    privacyLock: 'local-only',
    description: 'Summarizes a grading packet or calibration report in the project folder and drafts notes for your TAs. Runs only on this computer.',
    steps: [
      {
        name: 'Read the grading packet',
        agent: 'grader',
        model: 'auto',
        pauseForFeedbackAfter: true,
        feedbackKey: 'grading_feedback',
        feedbackPrompt: 'Review the flagged student responses, calibration disagreements, and rubric edge cases below before drafting final TA/instructor adjudication notes.',
        prompt: 'Inspect the local grading review packet or calibration report in the working folder (use list_files and read_file) for: {{input}}\n\nSummarize score distribution, recurring misconceptions, flagged borderline answers, and any rubric criteria causing inconsistent partial credit. Never suggest sending student records off this computer.',
        outputKey: 'grading_triage',
      },
      {
        name: 'Draft notes for your TAs',
        agent: 'grader',
        model: 'auto',
        prompt: 'Draft concise TA norming notes and instructor review recommendations strictly from the verified local triage and instructor feedback.\n\nTriage: {{grading_triage}}\nInstructor feedback: {{grading_feedback}}',
        outputKey: 'grading_summary',
      },
    ],
  },
  {
    id: 'teaching-course-content-builder',
    name: 'Other course material',
    domain: 'education',
    supportsTemplate: true,
    description: 'Outlines learning objectives for you to adjust, then writes the lecture outline, handout, assessment or rubric as a Word file.',
    steps: [
      {
        name: 'Outline the objectives and content',
        agent: 'course-developer',
        model: 'auto',
        pauseForFeedbackAfter: true,
        feedbackKey: 'teaching_feedback',
        feedbackPrompt: 'Review the learning objectives, physiology depth, and outline below, then tell Quorum any adjustments before drafting the full material.',
        prompt: 'Plan university-level physiology instructional content or assessment for: {{input}}\n\nPropose: (1) measurable learning objectives, (2) structured outline / question blueprint, (3) key physiological mechanisms and misconceptions to address, and (4) 2-4 brief clarifying questions on level, length, or format.',
        outputKey: 'content_outline',
      },
      {
        name: 'Write the material',
        agent: 'course-developer',
        model: 'auto',
        prompt: 'Create the complete, accessible instructional material (or assessment + grading rubric) aligned to the approved outline and instructor feedback. Save as a Word .docx with create_word_document (or populate_template if a template was chosen) when appropriate.\n\nOutline: {{content_outline}}\nInstructor feedback: {{teaching_feedback}}',
        outputKey: 'final_content',
      },
    ],
  },
  {
    id: 'teaching-case-sprint-session',
    name: 'Plan an in-class case session',
    domain: 'education',
    description: 'Plans a lecture-hall session with a short synthesis, case puzzles for live polls and a TA sheet, then builds the Word kit and the poll import file.',
    steps: [
      {
        name: 'Plan the session',
        agent: 'course-developer',
        model: 'auto',
        pauseForFeedbackAfter: true,
        feedbackKey: 'sprint_feedback',
        feedbackPrompt: 'Review the <25-min Mini-Synthesis outline, Pre-Break Cliffhanger, Case Sprint poll puzzles, and TA Zone misconceptions below. Adjust clinical scenarios or difficulty before Quorum builds the session kit and poll CSV.',
        prompt: 'Inspect any existing discussion .pptx, prompt .docx, or syllabus module in the working folder (use list_files / read_file / search_library) and design an active lecture-hall session for: {{input}}\n\nStructure for the 6:30–8:30 PM rhythm:\n1) 6:25–6:35 Doorbell Poll: 1 diagnostic retrieval/confusion check from the pre-class video (launched by an in-room TA).\n2) 6:35–7:00 Mini-Synthesis (<25 min, 6–9 visual slides): physics-first, anti-teleological synthesis of the hardest mechanisms, ending on a 1-slide Pre-Break Clinical Cliffhanger (no reveal before the 7:00–7:10 break).\n3) 7:10–7:35 Case Sprints (<25 min): Sprint 1 = clinical/pharmacology prediction MCQ poll with 3 plausible physiological distractors for row-neighbor debate; Sprint 2 = a clinical "Step 2 twist" short-answer prompt for live anonymous rubric calibration (mirroring Exam FRQ style).\n4) Companion Packback Study-Guide Prompt (broad foundational mechanism, AI-friendly) distinct from the in-class Step 2 twist.\n5) 7:35–8:30 Physiology Clinic & TA Zone Patrol: top 3–4 misconceptions for 2–3 in-room TAs roaming lecture-hall zones + likely Anonymous Help Desk questions.\n6) Ask 2–3 brief clarifying questions (clinical disease/drug focus, exam FRQ link, difficulty). Do NOT write output files yet.',
        outputKey: 'sprint_plan',
      },
      {
        name: 'Build the Word kit and poll file',
        agent: 'course-developer',
        model: 'auto',
        prompt: 'Build the complete, ready-to-teach Case Sprint Session Kit strictly following the approved blueprint and instructor feedback.\n\nBlueprint: {{sprint_plan}}\nInstructor feedback: {{sprint_feedback}}\n\nCreate two verified files in the working folder:\n1) A clean Word document via create_word_document (e.g. CaseSprint_<Topic>_SessionKit.docx) containing: 6:25 TA Launch Doorbell Poll, slide-by-slide Mini-Synthesis talking points with Stylus Prompts, the Pre-Break Clinical Cliffhanger, both Case Sprint puzzles with full physiological distractor debriefs and live 0/0.5/1.0 rubric calibration bullets, the Packback prompt, and a half-page TA Zone Patrol & Clinic Cheat Sheet.\n2) A Poll Everywhere / Slido-ready CSV via write_file (e.g. CaseSprint_<Topic>_Polls.csv) with columns: Stage,Question_Type,Prompt,Option_A,Option_B,Option_C,Option_D,Correct_Option,Debrief_Note.',
        outputKey: 'sprint_deliverables',
      },
      {
        name: 'Check wording and accuracy',
        agent: 'course-developer',
        model: 'auto',
        requireApproval: true,
        approvalReason: 'Inspect the generated Session Kit .docx and Polls .csv before running the final physics-first and clinical accuracy audit.',
        prompt: 'Independently audit the generated Case Sprint Session Kit and Polls CSV for: (1) any teleological phrasing ("wants", "tries", "designed to"), (2) physiological/pharmacological accuracy and Silverthorn 9e alignment, (3) clear distinction between the Packback prompt and the in-class Step 2 twist, and (4) crisp timing that fits cleanly inside <25 min Mini-Synthesis + <25 min Case Sprints.\n\nBlueprint: {{sprint_plan}}\nDeliverables: {{sprint_deliverables}}',
        outputKey: 'qa_report',
      },
    ],
  },
  {
    id: 'teaching-physiology-lecture-deck',
    name: 'Build a physiology lecture deck',
    domain: 'education',
    description: 'Proposes a slide-by-slide storyboard for you to adjust, makes the figures, then assembles the PowerPoint with speaker notes on the University of Utah master.',
    steps: [
      {
        name: 'Propose a storyboard',
        agent: 'presentation-specialist',
        model: 'auto',
        pauseForFeedbackAfter: true,
        feedbackKey: 'storyboard_feedback',
        feedbackPrompt: 'Answer the clarifying questions below, adjust slide order/depth, and note which slides should get slow interactive HTML companions.',
        prompt: 'Inspect any existing lecture .pptx, syllabus, or study guide in the working folder (use list_files / read_file) and follow the physiology-physics-first and anima-slide-craft skills for: {{input}}\n\n1) Propose a concise 10–20 minute slide-by-slide storyboard grounded in physics-first, anti-teleological framing (no "wants/tries/designed to" language; anchor in physical gradients, 310 K thermal motion, and energy coupling).\n2) Flag which slides need unified light-theme anima-pub figures and which 1–2 flagship mechanisms deserve slow, pauseable interactive HTML student companions.\n3) Ask 3 to 5 concrete clarifying questions (quantitative equation depth, textbook chapter alignment, slide order, canonical .pptx master path, and figure priorities).\nDo NOT generate figures or modify .pptx files yet.',
        outputKey: 'storyboard_plan',
      },
      {
        name: 'Make the figures',
        agent: 'presentation-specialist',
        model: 'auto',
        permission: 'figures',
        prompt: 'Using C:\\dev\\anima-pub and the anima-slide-craft palette/layout specification, author the approved unified light-theme (1280x720, #ffffff canvas) anima-pub figures and export 300-DPI PNG + vector SVG via scripts/export-pub.mjs (plus slow, pauseable interactive HTML companions for approved flagship slides).\n\nApproved storyboard: {{storyboard_plan}}\nInstructor answers & adjustments: {{storyboard_feedback}}\n\nRules: Scope icon SVG IDs per instance, render proper SVG sub/superscripts, avoid horizontal objectBoundingBox gradient lines, and visually inspect/verify every exported 300-DPI PNG for text clipping, curve collisions, or border overflow before finishing.',
        outputKey: 'figures_report',
      },
      {
        name: 'Assemble the slides and notes',
        agent: 'presentation-specialist',
        model: 'auto',
        permission: 'figures',
        prompt: 'Assemble the finished .pptx by cloning the canonical official U of U slide master (utah-physiology-u-of-u-master / 1.1.2_Feedback Loops.pptx — never a stripped 2-layout shell). Strip leftover template shapes/media while preserving all master layouts and backgrounds. Place one verified 300-DPI figure cleanly between the title placeholder and U of U footer with minimal on-slide text so the instructor has generous white space for live stylus annotation. Write complete conversational Speaker Notes (~100–130 words/min) with explicit "Stylus Prompt:" cues on every slide and verify OpenXML integrity (0 XML errors, 0 broken rels).\n\nApproved storyboard: {{storyboard_plan}}\nInstructor feedback: {{storyboard_feedback}}\nExported figures: {{figures_report}}',
        outputKey: 'deck_build',
      },
      {
        name: 'Check wording and accuracy of the deck',
        agent: 'course-developer',
        model: 'auto',
        requireApproval: true,
        approvalReason: 'Inspect the built .pptx and exported figures before running the final local anti-teleological, Silverthorn alignment, and equation QA audit.',
        prompt: 'Independently audit the built lecture deck, Speaker Notes, and figure summary against the physiology-physics-first and anima-slide-craft standards. Flag any teleological language ("wants", "tries", "designed to", "knows"), equation/unit inaccuracies, Silverthorn 9e terminology mismatches, missing Stylus Prompts, or unresolved placeholders.\n\nStoryboard: {{storyboard_plan}}\nDeck build report: {{deck_build}}',
        outputKey: 'qa_report',
      },
    ],
  },
  {
    id: 'research-horizon-brief',
    name: 'See what is new on a topic',
    domain: 'research',
    supportsHorizon: true,
    description: 'Finds papers, preprints and trial updates from the last week to the last year and writes a short brief on what changed, with checked references.',
    steps: [
      {
        name: 'Search the databases',
        type: 'horizon_fetch',
        agent: 'research-horizon',
        outputKey: 'horizon_corpus',
      },
      {
        name: 'Sort the results into themes',
        agent: 'research-horizon',
        model: 'auto',
        pauseForFeedbackAfter: true,
        feedbackKey: 'triage_feedback',
        feedbackPrompt: 'Review the clustered themes and candidate advances below. Tell Quorum which threads to emphasize, drop, or compare against your notes.',
        prompt: 'You are triaging a freshly retrieved multi-source literature corpus for a direct Research Advances Brief (NOT a traditional literature review).\n\nTopic: {{input}}\nTimeframe: {{horizon_window}}\n\nRetrieved corpus:\n{{horizon_corpus}}\n\n1) Group the highest-signal items into 3 to 5 crisp themes (separating genuinely novel findings, methodological shifts, trial updates/results, and preprints from incremental work).\n2) If search_library is available, optionally check whether any key themes overlap with or update the user’s existing local notes/library.\n3) Flag any source gaps, missing abstracts, or noisy hits.\n4) Ask 2 to 4 concise focusing questions (e.g. clinical vs. mechanistic emphasis, specific sub-topics to drop or deepen) before writing the final brief.\nCite exact PMID/DOI/NCT IDs only from the corpus above. Do NOT invent results or citations.',
        outputKey: 'triage_plan',
      },
      {
        name: 'Write the brief',
        agent: 'research-horizon',
        model: 'auto',
        prompt: 'Write a crisp, high-signal Research Advances Brief (not an exhaustive narrative literature review) strictly grounded in the retrieved corpus and user focus below.\n\nTopic: {{input}}\nTimeframe: {{horizon_window}}\nTriage & clusters: {{triage_plan}}\nUser focus & feedback: {{triage_feedback}}\n\nRetrieved corpus:\n{{horizon_corpus}}\n\nUse this exact structure:\n## Executive Snapshot (3–5 bullet takeaways on what genuinely moved the needle)\n## Key Novel Findings & Peer-Reviewed Advances (design, sample size, and quantitative outcomes strictly from retrieved abstracts, citing exact PMID/DOI inline)\n## Clinical Trial & Translational Signals (newly registered, updated, or results-posted studies citing exact NCT IDs)\n## Methodological, Sensor & Analytical Shifts\n## Null, Replicated, or Contradictory Findings (state explicitly if none appeared in this window)\n## Preprint Watchlist (Not Yet Peer-Reviewed) (clearly separated from peer-reviewed work, citing exact DOIs)\n## Top 3–5 Must-Read Picks & Implications\n\nStrict rules: Never fabricate citations, sample sizes, or findings. If an item lacks an abstract, state only its verified title/metadata without inferring methods or outcomes. Include exact PMID, DOI, or NCT IDs for every referenced item.',
        outputKey: 'advances_brief',
      },
      {
        name: 'Check every reference',
        type: 'citation_verify',
        agent: 'research-horizon',
        sourceOutput: 'advances_brief',
        outputKey: 'citation_audit',
      },
    ],
  },
  {
    id: 'literature-search',
    name: 'Search the literature',
    domain: 'research',
    supportsHorizon: true,
    description: 'Finds the papers that best answer a question in PubMed, OpenAlex and ClinicalTrials.gov, then writes a cited summary with a table of the studies.',
    steps: [
      {
        name: 'Work out the search terms',
        agent: 'literature-researcher',
        model: 'auto',
        textOnly: true,
        pauseForFeedbackAfter: true,
        editableOutput: true,
        feedbackKey: 'search_feedback',
        feedbackPrompt: 'These words will be sent to PubMed, OpenAlex and ClinicalTrials.gov. Take out anything confidential, and edit or add searches (one per line).',
        prompt: 'Turn this research question into 2 to 4 short literature database searches.\n\nQuestion: {{input}}\n\nRules: one search per line, 2 to 5 keywords each, no quotation marks, no AND/OR, no numbering. Make each search approach the question differently (a synonym, the measurement, the population). Leave out company names, product code names and unpublished details. Reply with the searches only.',
        outputKey: 'search_terms',
      },
      {
        name: 'Search the databases',
        type: 'horizon_fetch',
        agent: 'literature-researcher',
        queriesFrom: 'search_terms',
        sort: 'relevance',
        timeframe: '10y',
        maxPerSource: 10,
        sources: ['pubmed', 'openalex', 'clinicaltrials'],
        outputKey: 'horizon_corpus',
      },
      {
        name: 'Pick the relevant studies and compare them',
        agent: 'literature-researcher',
        model: 'auto',
        tier: 'strong',
        textOnly: true,
        prompt: 'Choose the studies below that help answer the question and leave out the rest.\n\nQuestion: {{input}}\n\nSearch results:\n{{horizon_corpus}}\n\nWrite a Markdown table with one row per chosen study, most useful first, at most 12 rows: Study (first author, year) | Design and sample | Main result with numbers | Limits | ID (PMID, DOI or NCT exactly as shown above). Results are usually in the last sentences of the abstract: read it to the end and give the actual numbers (error, agreement, effect size, p value). Use only what the abstract says. Write "not in abstract" where a detail is missing, and mark preprints and retracted papers. Under the table, say in one line how many results you left out and why.',
        outputKey: 'evidence_table',
      },
      {
        name: 'Write the summary',
        agent: 'literature-researcher',
        model: 'auto',
        tier: 'strong',
        textOnly: true,
        prompt: 'Write a literature summary that answers the question, using only the studies in this table.\n\nQuestion: {{input}}\n\nStudies:\n{{evidence_table}}\n\nSearches used:\n{{search_terms}}\nDates covered: {{horizon_window}}\n\nUse these headings:\n## Short answer (2 to 4 sentences, with how sure the evidence lets you be)\n## What the studies show (group studies that agree; give numbers; put the PMID or DOI after each claim)\n## Where they disagree\n## Gaps and limits\n## Studies (copy the table as it is)\n## How this was searched (databases, searches and dates; say that only abstracts were read)\n\nNever add a study, number or ID that is not in the table.',
        outputKey: 'literature_summary',
      },
      {
        name: 'Check every reference',
        type: 'citation_verify',
        agent: 'literature-researcher',
        sourceOutput: 'literature_summary',
        outputKey: 'citation_audit',
      },
    ],
  },
  {
    id: 'manuscript-section-draft',
    name: 'Draft a manuscript section',
    domain: 'writing',
    description: 'Turns your results and notes into an introduction, methods, results or discussion section, after showing you the outline and asking what is missing.',
    steps: [
      {
        name: 'List the facts and outline the section',
        agent: 'scientific-writer',
        model: 'auto',
        tier: 'strong',
        pauseForFeedbackAfter: true,
        feedbackKey: 'outline_feedback',
        feedbackPrompt: 'Adjust the outline and answer the questions before the section is written.',
        prompt: 'Plan a manuscript section from the supplied material only.\n\nRequest and material:\n{{input}}\n\n1) List the facts and numbers you will use, exactly as given.\n2) Outline the section, one line per paragraph.\n3) Ask up to 5 questions about anything missing (journal, word limit, statistics, sample sizes).\nDo not write the section yet and do not invent results or references.',
        outputKey: 'section_plan',
      },
      {
        name: 'Write the section',
        agent: 'scientific-writer',
        model: 'auto',
        tier: 'strong',
        prompt: 'Write the manuscript section from the outline and the author\'s answers.\n\nRequest and material:\n{{input}}\n\nOutline:\n{{section_plan}}\n\nAuthor\'s answers:\n{{outline_feedback}}\n\nRules: copy every number exactly; write [CITATION NEEDED] where a reference is needed but none was supplied; write [AUTHOR TO CONFIRM: ...] for anything missing. Reply with the section only.',
        outputKey: 'section_draft',
      },
      {
        name: 'Check numbers and claims',
        agent: 'scientific-reviewer',
        model: 'auto',
        tier: 'strong',
        prompt: 'Compare this draft with the author\'s material. List every number that does not match, every claim the material does not support, and every open placeholder, quoting the draft each time. If there are none, say so.\n\nMaterial:\n{{input}}\n\nAuthor\'s answers:\n{{outline_feedback}}\n\nDraft:\n{{section_draft}}',
        outputKey: 'section_check',
      },
    ],
  },
  {
    id: 'reviewer-response-letter',
    name: 'Answer peer reviewers',
    domain: 'writing',
    description: 'Splits the decision letter into numbered comments, proposes how to answer each one for you to adjust, then writes the point-by-point response.',
    steps: [
      {
        name: 'Split the comments and propose answers',
        agent: 'scientific-writer',
        model: 'auto',
        tier: 'strong',
        pauseForFeedbackAfter: true,
        feedbackKey: 'response_feedback',
        feedbackPrompt: 'Say where you agree, disagree or have new results, by comment number.',
        prompt: 'Break these peer-review comments into a numbered list (R1.1, R1.2, R2.1 ...).\n\n{{input}}\n\nFor each one give: the reviewer\'s point in one line, whether it asks for a text change, a new analysis or only an explanation, and a one-line proposed answer. Do not skip any comment. Do not promise analyses or invent results; ask the author where a decision is needed.',
        outputKey: 'comment_list',
      },
      {
        name: 'Write the response letter',
        agent: 'scientific-writer',
        model: 'auto',
        tier: 'strong',
        prompt: 'Write the point-by-point response to reviewers.\n\nReviewer comments and material:\n{{input}}\n\nNumbered comments and proposed answers:\n{{comment_list}}\n\nAuthor\'s decisions (these come first):\n{{response_feedback}}\n\nFor each comment quote it in full, then give the response and the exact text change with its location, or [LOCATION] if unknown. Keep the author\'s positions as stated. Write [AUTHOR TO CONFIRM: ...] for anything not supplied. Reply with the letter only.',
        outputKey: 'response_letter',
      },
      {
        name: 'Check that every comment is answered',
        agent: 'scientific-reviewer',
        model: 'auto',
        tier: 'strong',
        prompt: 'Compare the response letter with the original comments. List any comment that was missed or only partly answered, any claim of a change or result the author did not supply, and every open placeholder. If there are none, say so.\n\nOriginal comments:\n{{input}}\n\nAuthor\'s decisions:\n{{response_feedback}}\n\nLetter:\n{{response_letter}}',
        outputKey: 'response_check',
      },
    ],
  },
])

// How the app presents each built-in task: where it is listed, what to ask for, and which output is the finished result.
// `older` tasks overlap with a teaching tool; they still work but are tucked away.
const MISSION_GUIDE = Object.freeze({
  'literature-search': { screen: 'work', group: 'Research', ask: 'What do you want to know?', placeholder: 'e.g. How accurate are wrist-worn optical sensors for SpO2 in people with darker skin?', resultKey: 'literature_summary',
    timeframes: [['2y', 'Last 2 years'], ['5y', 'Last 5 years'], ['10y', 'Last 10 years'], ['any', 'Any date']], timeframe: '10y', sources: ['pubmed', 'openalex', 'clinicaltrials'], perSource: 10 },
  'research-horizon-brief': { screen: 'work', group: 'Research', ask: 'Which topic?', placeholder: 'e.g. cuffless blood pressure validation', resultKey: 'advances_brief',
    timeframes: [['7d', 'Last week'], ['30d', 'Last month'], ['90d', 'Last 3 months'], ['6m', 'Last 6 months'], ['1y', 'Last year']], timeframe: '30d', sources: ['pubmed', 'openalex', 'biorxiv', 'medrxiv', 'clinicaltrials'], perSource: 8 },
  'manuscript-section-draft': { screen: 'work', group: 'Writing', files: true, ask: 'Which section, and what should it say?', placeholder: 'e.g. Results section for J Physiol, about 600 words. Attach your results and notes, or paste them here.', resultKey: 'section_draft' },
  'reviewer-response-letter': { screen: 'work', group: 'Writing', files: true, ask: 'Paste the reviewer comments, or attach the decision letter', placeholder: 'You can also attach the manuscript so changes can be quoted.', resultKey: 'response_letter' },
  'clinical-protocol-icf-guided': { screen: 'work', group: 'Clinical studies', files: true, ask: 'What are you writing, and what do you know so far?', placeholder: 'e.g. Consent form for a 40-person wearable SpO2 validation study. Include population, visits, devices and risks.', resultKey: 'draft' },
  'clinical-sap-analysis-simulation': { screen: 'work', group: 'Clinical studies', ask: 'What should be analyzed or simulated?', placeholder: 'e.g. Bland-Altman agreement of device vs. reference in readings.csv. Choose the project whose folder has the data.', resultKey: 'analysis_results' },
  'teaching-case-sprint-session': { screen: 'teaching', group: 'Sessions and slides', files: true, ask: 'Which topic and class?', placeholder: 'e.g. Renal handling of sodium, 90 students', resultKey: 'sprint_deliverables' },
  'teaching-physiology-lecture-deck': { screen: 'teaching', group: 'Sessions and slides', files: true, ask: 'Which topic, and how long?', placeholder: 'e.g. Baroreceptor reflex, 15 minutes', resultKey: 'deck_build' },
  'teaching-course-content-builder': { screen: 'teaching', group: 'Make material', files: true, ask: 'What do you need?', placeholder: 'e.g. A grading rubric for the cardiac output case study', resultKey: 'final_content' },
  'teaching-syllabus-reviser': { screen: 'teaching', older: true, ask: 'What should change?', placeholder: 'e.g. Move to Spring 2027, office hours Tuesday 2 to 3', resultKey: 'revision_result' },
  'teaching-student-grading-qa': { screen: 'teaching', older: true, ask: 'Which packet, and what should be looked at?', placeholder: 'e.g. Exam 2 calibration report, question 4', resultKey: 'grading_summary' },
})

const missionHash = d => crypto.createHash('sha256').update(JSON.stringify([d.name, d.description, d.domain, d.privacyLock, d.supportsTemplate, d.supportsHorizon, d.steps])).digest('hex')
// Defaults that earlier versions saved, before the app kept track of them itself.
const EARLIER_DEFAULTS = new Set([
  '8408f8f6331c4e28268376b783f274e0a898df2db5594e371cac15a1c961c322',
  '0ba336928dced18290d594b77d2426b9ac9d85480fb002ee42a6e288f2097c96',
  '091b8ed4b0600e4ca0b82c2c7e4394bb271139a255250b9d45d7cff81006c378',
  'f628b7da1d59737c34a827c60adba5014f5652a34c64646afd80cffc38eafc60',
  '6b1bfdaf06c924b1a0d0e288d6e2c1c21fa9c54fbc08d9e2b6cabc756b6df0ec',
  'ca42a7de2ee261a70b6f8346f1b6e76cfc137b37a77dc9e6587bffeead29a17a',
  '45445ec77a717a463b1b8b78ca24848736358567b9222f4cd1960df32dcb6ad0',
  'b9c20494bf2060640fe534c74be3e98605ffb966c85ef642f8f105f55c3ed2e2',
  '23a5998199fe78808881d08a8018de1f65d66933345f565e3d9cb086ea0697d7',
  '86fd9b49f9bf4005b85fd9aee808bba6a2abfc8d0ba240de19b36428a4e95561',
  '9e93d0cabae3434259558744160ee9c1f53fcd5cf5f620818ffee2881600c466',
  'a5dae78e243b7a54065805c029414cb2c0a944a27fc5854ac79cb9c97c91d31e',
  '0eaa00712d9e8b2f1156e67b59e8adfa4a52bc9bc8e331020a16965669bdc1d3',
  '388dba0ba14fe0fd1451fbcb3ccba0707d5a3a0219ea2694d23346d3951aa4f3',
])

// Saves the built-in tasks. A copy that is still exactly what an earlier version saved is brought up to date; an edited one is left alone.
function seedBuiltinWorkflows(missionEngine, recordFile = null) {
  let saved = {}
  try { saved = JSON.parse(fs.readFileSync(recordFile, 'utf8')) } catch {}
  const seeded = []
  const record = {}
  for (const wf of BUILTIN_WORKFLOWS) {
    let current = null
    try { current = missionEngine.getMission(wf.id) } catch { continue } // an unreadable file is the user's to fix
    const was = current && missionHash(current)
    if (!current || was === saved[wf.id] || EARLIER_DEFAULTS.has(was)) {
      const now = missionHash(missionEngine.saveMission(wf.id, wf))
      record[wf.id] = now
      if (now !== was) seeded.push(wf.id)
    }
  }
  if (recordFile) fs.writeFileSync(recordFile, JSON.stringify(record, null, 2))
  return seeded
}

module.exports = { BUILTIN_WORKFLOWS, MISSION_GUIDE, seedBuiltinWorkflows, missionHash }
