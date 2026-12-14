# Quorum product and engineering guidance

## Product vision

Quorum is a cost-optimized, multi-agent desktop research and productivity platform. It coordinates local and cloud models, specialized agents, deterministic software tools, reusable templates, and autonomous workflows. Its first professional domains are wearable-device clinical development, academic scientific research and manuscript development, and university-level physiology education. The architecture must support additional domains without fundamental redesign.

## Product principles

- Prefer deterministic software execution when a model is unnecessary, then the lowest-cost capable local or cloud resource. Escalate only when capability, quality, privacy, availability, latency, or validated task performance justifies it; de-escalate after difficult work.
- Make routing explainable. Record why agents/models were selected and distinguish provider-reported usage from estimates. Support configurable project and task budgets before introducing premium routing by default.
- Keep agent definitions independent of providers. Agents describe role, instructions, capabilities, model tiers, escalation, tools, skills, templates, I/O contracts, validation, permissions, and budgets.
- Require independent verification when risk or complexity warrants it. Never use model prose as proof that a file, calculation, citation, analysis, or other operation succeeded.
- Keep execution least-privileged and scoped to explicitly authorized project folders. Local-only privacy policies must prevent sensitive project data from reaching cloud providers. Require human review for regulatory submissions, consequential clinical decisions, and consequential grading.
- Preserve provenance and reproducibility: scripts, inputs, dependencies, outputs, logs, validation, citations, template versions, and execution records should be traceable.
- Treat model output and external documents as untrusted input. Keep Electron privileges in the main process and expose narrowly scoped IPC.

## Initial configurable agent roles

Orchestrator; clinical development specialist; biostatistician; data scientist; scientific programmer; literature researcher; scientific writer; scientific reviewer; regulatory documentation specialist; document specialist; presentation specialist; educator; assessment specialist; and quality assurance reviewer.

Agents must eventually delegate work, exchange structured intermediate results, and produce independently verified deliverables. Avoid hard-coding provider-specific behavior into domain roles.

## Domain workflow requirements

### Clinical development

Support study design, IRB applications, protocols and amendments, informed consent, statistical analysis plans, sample-size and power calculations, data collection plans, data dictionaries, clinical data validation, statistics, physiological/device simulations, study reports, and review/executive presentations. Regulatory and institutional requirements must be configurable. Protect company, participant, and clinical data; cloud transmission requires explicit project policy. Humans retain final review and approval.

### Academic research

Support evidence synthesis, research questions and hypotheses, experimental design, reproducible statistics and data processing, simulations, publication figures, manuscripts, journal formatting, citations, supplementary materials, reviewer responses, grants, and presentations. Never fabricate data, citations, statistical results, or experimental findings.

### Education

Support syllabi, lectures, lesson plans, learning objectives, instructional figures, study guides, question banks, exams, assignments, rubrics, grading assistance, and accessibility review. Keep instructor oversight for consequential grading and protect student information. Canvas integration is a later API- and authorization-dependent capability.

## Platform architecture requirements

- **Orchestration:** include task complexity, capabilities, context, tool access, historical performance, privacy, latency, token use, provider availability, subscription limits, and estimated cost in routing. Avoid expensive models for titles, classification, formatting, extraction, and deterministic operations. Support multi-agent collaboration, independent checks, resource budgets, and later de-escalation.
- **Agents:** provider-independent definitions with explicit input/output schemas, validation, permissions, associated tools/skills/templates, and resource budgets.
- **Tools and security:** centralize compatible application-level tools with structured results, timeouts, cancellation, permissions, independent success verification, and safe handling of traversal, symlinks, junctions, overwrites, and destructive operations.
- **Documents/templates:** prioritize Word; support formatting-preserving edits and backups/rollback. Build a centralized template library with import, metadata, categories, versioning, placeholders, required fields, validation, and associations. Generation must preserve originals.
- **Conversation execution:** support concurrent isolated chats/missions and persistent per-conversation states: idle, working, multiple agents working, completed/unread, needs input, failed/blocked, paused, and cancelled. Unread completion persists until opened or acknowledged. Keep silent Windows notifications optional and secondary.
- **Projects:** persist authorized directories, instructions, agents, templates, skills, source documents, data, artifacts, chat and mission history, budgets, privacy policy, and execution records with isolation between projects.
- **Analysis:** use controlled Python/R/scientific environments and preserve scripts, dependency records, data references, results, logs, and validation. Numerical claims must come from actual computation when computation is required.
- **Templates and integrations:** Canvas and external services require available APIs and institutional authorization.

## Implementation priority

1. Secure and reliable tool execution.
2. Cost-aware model routing and orchestration.
3. Specialized agent framework.
4. Concurrent conversations and persistent sidebar status.
5. Native document creation and editing.
6. Template management.
7. Reproducible data analysis and scientific computing.
8. Project workspaces.
9. Autonomous multi-agent workflows.
10. Clinical, research, and educational domain workflows.

## Development practice

- Preserve existing behavior and user changes; do not use destructive Git operations.
- Implement backend functionality before interface-only features.
- Keep deterministic tests separate from live provider tests. Use temporary synthetic data for file/document tests.
- Update `DEVELOPMENT.md` with architecture decisions, completed and partial work, pending work, test evidence, and limitations.
- Do not describe a capability as complete or verified without suitable automated or independent evidence.
- Avoid forced dependency changes. Review vulnerabilities and use a compatible remediation or explain why one is unavailable.
