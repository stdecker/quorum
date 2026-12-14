// Built-in guided workflow kits for Clinical Development, Research Analysis, and University Teaching.
// Every kit starts local-first; teaching kits hard-lock local-only privacy.
const BUILTIN_WORKFLOWS = Object.freeze([
  {
    id: 'clinical-protocol-icf-guided',
    name: 'Clinical Protocol / ICF / IRB Guided Builder',
    domain: 'clinical',
    supportsTemplate: true,
    description: 'Inspects your Word template (0 tokens), runs a local intake/outline with clarifying questions for your feedback, drafts from supplied facts (optional single-step cloud escalation), populates the template, and runs an independent QA check.',
    steps: [
      {
        name: 'Inspect Document Template',
        type: 'template_inspect',
        agent: 'document-specialist',
        confirmFields: true,
        outputKey: 'template_info',
      },
      {
        name: 'Local Intake & Clarifying Questions',
        agent: 'clinical-development',
        model: 'auto',
        pauseForFeedbackAfter: true,
        feedbackKey: 'intake_feedback',
        feedbackPrompt: 'Answer the clarifying questions or adjust the proposed section outline below. You can optionally escalate ONLY the next drafting step to a cloud model if this project allows cloud.',
        prompt: 'You are preparing a clinical document (protocol, informed consent, or IRB packet) strictly from supplied facts.\n\nTemplate info: {{template_info}}\nRequest: {{input}}\n\n1) List the confirmed study facts provided so far.\n2) Propose a concise section-by-section outline.\n3) Ask 3 to 6 concrete, high-value clarifying questions about missing parameters (population, endpoints, risks, visit schedule, device details, or institutional requirements).\nDo NOT fabricate study facts or regulatory citations.',
        outputKey: 'intake_plan',
      },
      {
        name: 'Draft Document Content',
        agent: 'clinical-development',
        model: 'auto',
        prompt: 'Draft the complete clinical document content strictly following the approved outline and user answers.\n\nOriginal request: {{input}}\nOutline & questions: {{intake_plan}}\nUser feedback & answers: {{intake_feedback}}\nTemplate info: {{template_info}}\n\nRules: Never invent data, citations, or institutional approvals. Clearly mark any remaining human-input items. If a Word template with placeholder fields is being populated next, include a fenced ```json block mapping each placeholder key to its complete final text.',
        outputKey: 'draft',
      },
      {
        name: 'Populate Word Template (Deterministic)',
        type: 'template_populate',
        agent: 'document-specialist',
        valuesFromOutput: 'draft',
        allowPartial: true,
        outputKey: 'populated_document',
      },
      {
        name: 'Independent Regulatory & Readability QA',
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
    name: 'Clinical SAP, Data Analysis & Simulation',
    domain: 'clinical',
    description: 'Local biostatistician proposes the SAP/simulation plan and pauses for your feedback, then runs a reproducible Python script in your project .venv to produce verified statistics and figures, followed by an independent local audit.',
    steps: [
      {
        name: 'Inspect Data & Propose Statistical / Simulation Plan',
        agent: 'biostatistician',
        model: 'auto',
        pauseForFeedbackAfter: true,
        feedbackKey: 'sap_feedback',
        feedbackPrompt: 'Review the proposed endpoints, statistical tests, power/simulation assumptions, and confirm or modify before Quorum runs Python code.',
        prompt: 'Inspect any CSV/data files in the working folder using your tools (list_files / read_file) and propose a concise Statistical Analysis Plan or physiological/device simulation design for: {{input}}\n\nSpecify: primary/secondary endpoints, statistical tests and assumption checks, sample size/power parameters, planned publication figures, and any clarifying questions for the investigator.',
        outputKey: 'sap_plan',
      },
      {
        name: 'Write & Run Reproducible Python Analysis',
        agent: 'scientific-programmer',
        model: 'auto',
        permission: 'figures',
        prompt: 'Write a clean, reproducible Python script in the working folder and execute it with run_scientific_script to compute all statistics, power/simulation results, and 300-dpi figures.\n\nApproved plan: {{sap_plan}}\nInvestigator feedback: {{sap_feedback}}\n\nRules: Every numerical result you report MUST come from actual script execution output, never mental calculation. Save outputs inside the working folder.',
        outputKey: 'analysis_results',
      },
      {
        name: 'Independent Verification of Computed Results',
        agent: 'quality-reviewer',
        model: 'auto',
        prompt: 'Independently check the analysis summary against the executed script and output files in the working folder. Confirm that every reported statistic, p-value, sample size, and figure matches actual computed outputs and note any violated assumptions or limitations.\n\nAnalysis report:\n{{analysis_results}}',
        outputKey: 'verification_report',
      },
    ],
  },
  {
    id: 'teaching-syllabus-reviser',
    name: 'Teaching: Syllabus Reviser (Local Only)',
    domain: 'education',
    privacyLock: 'local-only',
    description: 'Strictly local-only workflow that reads an existing Word syllabus, proposes targeted date/term/policy updates for your approval, and edits the DOCX while preserving formatting and keeping a verified backup.',
    steps: [
      {
        name: 'Analyze Existing Syllabus & Propose Revisions',
        agent: 'educator',
        model: 'auto',
        pauseForFeedbackAfter: true,
        feedbackKey: 'syllabus_feedback',
        feedbackPrompt: 'Review the proposed targeted syllabus changes below. Confirm, adjust dates/policies, or add changes before Quorum edits your Word document.',
        prompt: 'Inspect the syllabus file in the working folder (use list_files and read_file) and analyze these revision instructions: {{input}}\n\nPropose an exact table of old text → new text replacements (term, dates, office hours, schedule rows, and policy updates) plus any new headings/paragraphs needed. Do NOT edit the file yet.',
        outputKey: 'revision_plan',
      },
      {
        name: 'Apply Formatting-Preserving Word Edits',
        agent: 'document-specialist',
        model: 'auto',
        prompt: 'Apply the approved syllabus revisions to the Word .docx file using edit_word_document (and edit_word_structure if structural insertions were approved). Preserve existing styles and formatting, and report the verified backup path and every applied change.\n\nProposed plan: {{revision_plan}}\nInstructor feedback: {{syllabus_feedback}}',
        outputKey: 'revision_result',
      },
    ],
  },
  {
    id: 'teaching-course-content-builder',
    name: 'Teaching: Lecture, Study Guide & Exam Builder (Local Only)',
    domain: 'education',
    privacyLock: 'local-only',
    supportsTemplate: true,
    description: 'Strictly local-only workflow for university physiology teaching materials: aligns learning objectives and outline with your feedback before drafting accessible Word/Markdown course content or assessments.',
    steps: [
      {
        name: 'Draft Learning Objectives & Content Outline',
        agent: 'educator',
        model: 'auto',
        pauseForFeedbackAfter: true,
        feedbackKey: 'teaching_feedback',
        feedbackPrompt: 'Review the learning objectives, physiology depth, and outline below, then tell Quorum any adjustments before drafting the full material.',
        prompt: 'Plan university-level physiology instructional content or assessment for: {{input}}\n\nPropose: (1) measurable learning objectives, (2) structured outline / question blueprint, (3) key physiological mechanisms and misconceptions to address, and (4) 2-4 brief clarifying questions on level, length, or format.',
        outputKey: 'content_outline',
      },
      {
        name: 'Build Final Instructional Deliverable',
        agent: 'educator',
        model: 'auto',
        prompt: 'Create the complete, accessible instructional material (or assessment + grading rubric) aligned to the approved outline and instructor feedback. Save as a Word .docx with create_word_document (or populate_template if a template was chosen) when appropriate.\n\nOutline: {{content_outline}}\nInstructor feedback: {{teaching_feedback}}',
        outputKey: 'final_content',
      },
    ],
  },
])

function seedBuiltinWorkflows(missionEngine) {
  const seeded = []
  for (const wf of BUILTIN_WORKFLOWS) {
    if (!missionEngine.getMission(wf.id)) {
      missionEngine.saveMission(wf.id, wf)
      seeded.push(wf.id)
    }
  }
  return seeded
}

module.exports = { BUILTIN_WORKFLOWS, seedBuiltinWorkflows }
