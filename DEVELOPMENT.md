# Quorum development record

## Mission

Build Quorum into a cost-optimized, multi-agent desktop research and productivity platform for clinical development, academic science, and physiology education, while preserving the existing Electron application and the uncommitted work present when this effort began. Product and engineering requirements are captured in [AGENTS.md](AGENTS.md).

## Product direction and priority

The principal user works in wearable-device clinical development, academic research/manuscript development, and university physiology education. Keep roles, workflows, templates, privacy policies, and project configuration extensible to new domains. Prefer deterministic tools and the lowest-cost capable resource; escalate only when warranted, explain routing choices, distinguish actual provider usage from estimates, and support project/task budgets. Keep human review for regulatory/clinical decisions and consequential grading. Never fabricate research data, citations, or calculations.

Implementation order follows the product guidance: (1) secure tools, (2) cost-aware orchestration, (3) provider-independent agents, (4) concurrent conversation status, (5) native documents, (6) templates, (7) reproducible analysis, (8) project workspaces, (9) autonomous collaboration, (10) domain workflows.

## Current architecture

- Electron main process owns chat/settings/project persistence, provider calls, dialogs, and notifications (`src/main.js`).
- A narrow context-isolated preload bridge exposes IPC to a vanilla JavaScript renderer (`src/preload.js`, `src/renderer`).
- Provider adapters support Ollama HTTP and Claude, Gemini, and Codex command-line tools (`src/backends.js`).
- Local models use `src/localtools.js` for filesystem, command, and optional web operations; Claude and CLI providers use their own native tool surfaces.
- Slides are delegated to an external `deck-prep` Python skill. Skill metadata is discovered from Claude's local skill directory and the Quorum-managed library; selected instructions are loaded on demand.
- Chats, settings, managed skills, and mission state are stored in Electron user data. Deterministic Node tests run through `npm test`.

## Plan and status

### Completed or already present at start; being validated

- [x] Conda certificate environment isolation helper for provider child processes.
- [x] Model cooldown helper, deterministic title fallback, background notifications, and local title generation.
- [x] Initial Mission Engine with named output substitution and model dispatch.
- [x] Native Markdown-to-DOCX generation for new documents.
- [x] Additional filesystem checks for symlink and junction escapes.
- [x] Validate these initial features with repeatable tests and address discovered gaps.

### In progress

- [x] Add deterministic `npm test` and regression tests for filesystem boundaries, missions, runtime helpers, and Word output.
- [x] Prevent recursive file search from following symlinks outside the authorized folder.
- [x] Review and tighten IPC frame checks, HTTP(S) URL opening, text backups/atomic writes, mission persistence, and provider cooldown state.
- [x] Update user documentation to distinguish available from incomplete features.
- [x] Inventory reusable public GitHub skill/workflow sources and local skill capabilities read-only.
- [x] Implement the initial provider-independent skill manager: local directory/ZIP/GitHub import, immutable version/source pins, preserved support files, risk/dependency inspection, disabled-by-default review, enable/disable, rollback, and bounded on-demand resource reads.
- [x] Load only skill metadata during discovery, inject selected instructions into provider prompts, automatically select a uniquely relevant skill, record skill/model/reason metadata on assistant turns, and expose a limited skill-resource read tool to Ollama.
- [ ] Add tests for recovery/rollback failure paths and exercise IPC security in an Electron integration harness.
- [x] Stage enabled skill resources into temporary provider-readable copies for Ollama, Claude Code, Gemini CLI, and Codex; inject bounded relevant instructions/references and clean up staged copies after runs. Local Ollama has an explicit bounded skill-resource tool; CLI provider use is implemented but live integration remains unverified.
- [x] Add a capability registry for provider workspace access, script runtimes, model tool support, and permission-aware skill routing. Local-first mission selection and per-step escalation are implemented; no subscription/cost-budget enforcement yet.
- [x] Add provider-independent initial agent definitions and agent-to-skill associations; mission steps can use multiple named agents and skills, with provenance persisted in execution history.
- [x] Persist conversation execution state, per-chat unread completion, multiple-agent/working indicators, interruption-to-paused recovery, and cancellation markers. Distinct chats have separate running controllers; GUI packaged-runtime behavior remains untested.

### Pending

- [ ] Unified application-level tools across all compatible provider protocols, with structured results, permissions, cancellation, and independent verification.
- [ ] Expand durable provider health/rate-limit state, reset-time parsing, idempotency controls, and robust failover. Current cooldowns persist; nuanced provider status and reset messages remain incomplete.
- [ ] Cost-aware routing with per-task/project budgets, transparent routing records, historical quality and latency, and actual-vs-estimated usage.
- [ ] Expand agent collaboration into structured delegation, capability contracts, risk-based independent review, and task/project budgets.
- [x] Add explicit pause/resume controls in the chat UI and exercise concurrent provider processes in Electron integration tests. (Chat Pause/Resume UI and concurrent OS child-process cancellation tests are implemented; full live GUI Electron window E2E remains pending.)
- [x] Add targeted DOCX text replacement/template population as an application tool, preserving untouched OOXML parts and run properties, with verified backup, atomic replacement/rollback, artifact reporting, and synthetic tests.
- [ ] Extend Word editing to structured insert/delete, headings, tables, images, citations, headers/footers, style-aware placement, and richer rollback validation; add native XLSX/PDF authoring and artifact history/restore.
- [x] Central template library with import, versioning, validation, placeholders, and agent/skill/workflow associations. (DOCX and text/Markdown/CSV/JSON placeholder discovery, required fields, metadata editing, scoped tools, and formatting-preserving population with zero-unresolved-placeholder verification are implemented; XLSX/PPTX placeholder population remains pending.)
- [ ] Controlled Python/R analysis environments with dependency records, provenance, reproducible outputs, and actual computation verification. (Project `.venv` auto-detection, explicit venv selection, safe `.venv` creation, and package diagnostics are implemented; OS-level sandboxing and R execution remain pending.)
- [x] Project workspaces with isolated data, directories, privacy policies, budgets, agents, templates, skills, artifacts, and execution history. (Project-level `local-only` privacy enforcement blocking cloud models and web tools, cumulative project budgets, Python venv binding, and agent/skill/template scoping are implemented; per-project artifact browser remains pending.)
- [x] Mission artifact verification, mission UI, and recovery policy for partially completed external side effects. (Mission modal UI, live step streaming, human-approval checkpoints, SHA-256 artifact verification, pause/resume, and JSON mission editor are implemented; distributed/external side-effect rollback remains pending.)
- [x] Execute synthetic acceptance workflows from locally installed skills using local Ollama only. A reusable opt-in runner is `test/acceptance-synthetic.js`; artifacts and a provenance report are under `test-artifacts/`. Source skill folders/repositories were not modified. Reviewed scripts were executed only from temporary staged copies.
- [ ] Repeat skill acceptance against Quorum-managed pinned GitHub imports and exercise Claude, Gemini, and Codex adapters with synthetic content; no cloud provider was used in this run.
- [x] Add graphical skill manager for GitHub/local/ZIP import, inspection, review, enable/disable, and rollback. Update is implemented by importing a newer source revision; automatic update checks are pending.
- [ ] Diagnostics UI and automated validation of notifications, titles, provider health, and packaged Windows behavior.
- [x] Configurable clinical-development, academic-research, and education workflows with privacy and human-review policies; later, institution-authorized Canvas integration. (Guided clinical Protocol/ICF/IRB, clinical SAP/analysis/simulation, strictly local-only Syllabus Reviser, Course Content Builder, and local-only Rubric-Assisted Grader are implemented; Canvas integration remains a later authorized capability.)
- [ ] Dependency advisory mitigation and deeper Electron/IPC/command security review.

## Architectural decisions

- Keep Electron's isolated renderer and narrow preload bridge; privileged operations remain in the main process.
- Do not grant broad filesystem access by default. Provider tools remain scoped to explicit chat/project directories and permission levels.
- Keep live provider checks separate from deterministic tests because local services, credentials, and rate limits vary by machine.
- Do not apply `npm audit fix --force`; the current audit reports no compatible automatic fix for the Cheerio selector dependency chain.
- Preserve existing user changes and use synthetic temporary fixtures for tests.
- Keep professional domain workflows configurable and policy-driven rather than embedding regulatory or institutional assumptions in code.

## Verification log

- Initial `git status`: branch `main`, with pre-existing modifications and untracked files; no cleanup performed.
- `npm audit --json`: 4 moderate findings through `cheerio` → `cheerio-select` → `css-select` → `css-what`; no automatic fix available.
- `npm test`: 15 deterministic tests passed (2026-12-13), covering filesystem boundaries and symlink search, permission gating, backups, mission variables/skills, persistence/resume/cancellation, Conda environment isolation/cooldown helpers, DOCX output/non-overwrite, and local/ZIP/Git skill import, YAML frontmatter parsing, review, version rollback, and no-execution behavior.
- Local recursive skill discovery parsed 37 installed Claude skill definitions successfully, including folded/literal YAML descriptions; this includes nested synced skills in addition to the 16 account-specific skill directories listed in `SKILL_INVENTORY.md`.
- `node --check` passed for all JavaScript under `src`; `git diff --check` passed. Live providers, GUI, and packaged-Windows checks were not run.
- Imported the existing local `deck-prep` skill into isolated temporary storage, inspected its 25 files and 3 static warnings, enabled it only after review, and loaded its instructions plus a `references/` resource. No skill scripts were executed; the temporary installation was removed after the check.
- GitHub CLI authentication was used to inspect account repositories read-only. No source repository was modified.
- Authenticated private-source import was exercised through Quorum's importer in temporary storage and remained disabled/unreviewed. No scripts were executed; temporary storage was removed. Private repository identifiers, commit IDs, and skill contents are intentionally not recorded in this public-repository checkpoint.
- GitHub import reads blobs using Git without checkout or execution, pins the resolved commit, and uses `gh auth token` for authenticated GitHub clone requests when available.
- `npm test` names deterministic test files explicitly because `test/backends.test.js` is a live provider smoke script requiring provider services and credentials.

## Known limitations

Provider tool protocols remain partly provider-specific: Ollama uses Quorum's centralized file/command tools, while Claude/Gemini/Codex use their own CLI tool surfaces. Capability-aware selection and staged skill support files are implemented, but cloud adapters have not been validated end to end and runtime execution permissions differ by provider. Skill static scanning is advisory; import never runs scripts or installs dependencies. Skills installed directly in `~/.claude/skills` can lack a source commit/version, while Quorum-managed imports are version-pinned. Automatic update checks remain pending. Mission state records outputs, model/agent/skill selection, tool activity, usage, and basic artifact existence checks, but full clinical mission execution, semantic artifact validation, and robust exactly-once external side effects remain pending. Word replacement and basic structural editing are tested, while images, citations, advanced sections and Word-render fidelity remain pending. The `deck-prep` workflow builds and checks PPTX output; PDF rendering and thumbnail review are unavailable without LibreOffice. R is unavailable on the current machine. Cost limits and estimates are implemented for Auto routing/answer/review, but not every operation; model rates are estimates, and subscription limits/provider costs are not automatically discovered. The template library supports versioned import/restore, while template population and project data isolation remain pending.

## 2026-12-14 implementation and acceptance update

- Added a bounded skill context builder that loads selected instructions and relevant references, stages safe copies of skill files for provider access, and reports when long instructions are clipped to the context budget. Added a regression test for total context size and reference loading.
- Added runtime/provider capability ranking for Python, R, Node, shell and PowerShell scripts, plus provider permission constraints. Mission auto-routing remains local-first unless a step explicitly permits cloud use; unsupported tool/runtime steps are rejected with a reason.
- Added initial configurable domain agent definitions. Skill-triggered and mission execution records now associate agents, models, routing reasons, resources, tools, usage and artifacts. Missions accept multiple skills and can assign a different agent/model per step.
- Added persistent chat status helpers and renderer sidebar states for multiple agents, unread completion, input-required, failed, paused and cancelled work. Startup recovers interrupted work as paused. Unit tests cover unread acknowledgement semantics and recovery state transitions.
- Added `edit_word_document` to Quorum's tool interface. Targeted replacement preserves untouched package parts and run formatting, refuses missing targets, writes a verified backup, publishes the updated DOCX with rollback, and reports both original/backup paths as artifacts. Synthetic tests verify retained bold run properties, tables, style XML, backup contents, and scoped-tool invocation. This is a first targeted editing capability, not complete Word authoring parity.
- Added `test/acceptance-synthetic.js`, an opt-in end-to-end synthetic runner. Final successful run is under `test-artifacts/`: three workflows passed local independent checks. Consent generated a DOCX and ran its readability checker (heuristic grade 9.1); grant review was limited to a synthetic mock checklist; the public deck-prep workflow used its reference and build/check scripts to produce a 3-slide PPTX with 0 placeholders and 0 checker findings. Provider-reported token use and estimated input tokens are recorded per step. No cloud model was called. Local Ollama cost is estimated as $0, while actual monetary cost is unavailable/not metered.
- The acceptance run revealed two defects and the gates were tightened: an earlier grant response invented consequences not supported by the supplied checklist, and an earlier deck draft added placeholders/overflow. The final checked grant output excludes unsupported consequence claims and states it is not current NIH policy review. The final deck checker is clean; model narrative is retained separately as a review-only intermediate.
- Available environment: Python 3 and required deck-prep packages are installed. LibreOffice/`soffice` and `Rscript` are unavailable; therefore PDF/thumbnail rendering and R execution are not verified. Cloud CLI adapters, GUI notifications, real concurrent provider calls, and packaged Windows behavior remain unverified.
- `npm test`: 27 deterministic tests passed, 0 failed (2026-12-14). `node --check src/main.js`, `node --check src/docx_edit.js`, `node --check test/acceptance-synthetic.js`, and `git diff --check` passed. Warnings are Git line-ending notices and Git's ignored local-clone depth warning in importer fixtures.

## 2026-12-14 cost-aware execution and professional workflow increment

### Verified in this increment

- The prior 27-test suite remains green; it has grown to **40 deterministic tests passing**. `npm test` covers resource budgets and route choices, tool-call de-duplication, conversation isolation/status recovery, skill import/capability checks, scientific execution, Word structure edits, and template versioning.
- Added `src/orchestration.js` budget intersection and accounting for call/token/cloud-call/cost/time limits, provider-reported vs estimated token use, model price estimates, local-first model ranking, independent reviewer selection, and a shared idempotency ledger. Auto routing keeps premium/cloud escalation subject to privacy, approval, capability and configured budget. Unit tests prove a capable local path is retained for routine work and that capability/validation pressure is the only reason in the synthetic escalated example.
- Side-effecting Quorum tools share in-flight and completed results for identical calls within a conversation tool session, avoiding the same operation being replayed during failover. This is process/session-scoped de-duplication, not a distributed exactly-once guarantee.
- Added an authorized-workspace Python/R script runner with shell-free process launch, realpath confinement for the selected script/input files, timeout and cancellation, bounded logs, SHA-256 provenance, dependency-manifest hashes, and changed-file artifacts. The tool is exposed only when workspace access and the Python/Rscript command permission are present. Python uses Matplotlib's noninteractive Agg backend.
- The synthetic clinical statistics test generated data in a temporary workspace and ran actual pandas/SciPy/matplotlib computations: data checks, descriptive statistics, paired t-test, regression, Shapiro residual and Levene checks, exact two-sided noncentral-t power calculation, and 300 dpi figure. A separate Node implementation recomputed group means/difference from the CSV and checked the figure's PNG signature/dimensions and artifact manifest. No model-generated numerical result was substituted for computation.
- Runtime discovery now tests package imports and reports versions/errors and setup guidance. This Windows Python 3.13/Anaconda has NumPy 2.3.4, pandas 3.1.2, SciPy 1.16.3, matplotlib 3.10.0 and the deck dependencies. It has statsmodels metadata, but `statsmodels.formula.api` currently fails against the installed SciPy (`ImportError: cannot import name _lazywhere`). Mixed-effects fitting therefore reported unavailable in this environment rather than producing a result. Rscript is not installed. The mixed-effects integration is exercised only where that import succeeds.
- Added `editDocxStructure` and the `edit_word_structure` scoped tool for uniquely anchored paragraph insertion/deletion, Heading 1–6 insertion, and table insertion. It preserves unrelated DOCX parts, refuses ambiguous/missing anchors, makes and verifies a backup, validates the final package and rolls back a failed publication. Synthetic tests check preserved styles/tables/content and backup source bytes. Images, reference-field editing, header/footer targeting, arbitrary section operations, and fidelity in Word itself are still pending.
- Added persistent `TemplateLibrary`: immutable content-addressed imports for DOCX/XLSX/PPTX/Markdown/text/CSV/JSON, Office package/JSON validation, metadata and associations, hash/version history, active-version restore, and non-overwriting verified copies. It is exposed in Settings with import/version restoration. It currently imports and tracks templates; placeholder-driven population, project association, rich preview and output validation rules are not yet implemented. Deck-specific templates remain a separate existing system.
- Synthetic live acceptance rerun passed at `test-artifacts/synthetic-skills-2026-12-14T16-55-51-271Z/acceptance-report.json`. `irb-consent` produced a DOCX, passed package checks and ran the skill's readability script (grade heuristic 9.1); `nih-grant-check` used its `nih-rules.md` reference and passed the mock-checklist assertions; `deck-prep` used `deck-spec.md`, its design/build/check scripts and produced a PPTX with 3 slides, 0 open placeholders and 0 checker findings. All use synthetic content and Ollama. `gemma4:e4b` handled routine consent/grant work. Deck validation failed at the first local model and escalated only that draft to `qwen4`; no premium or cloud models were called. Provider token use was reported by Ollama, local cost is estimated at $0 (not billed/metered), and actual monetary cost is unavailable. This acceptance runner is three representative skill workflows, not yet one unified clinical protocol+consent+SAP+analysis+presentation mission.
- Ollama currently exposes several tool-capable local models. Gemini and Codex executables are installed, Claude CLI was not found on PATH. Cloud-provider execution against existing private skill content was not attempted in this increment; synthetic cross-provider compatibility remains unverified. Existing skill text is staged provider-readably, with provider-specific file/command permission boundaries retained.

### Remaining work and cautions

- The synthetic scientific pipeline did not validate a mixed-effects model due to the broken statsmodels/SciPy combination; install compatible package versions in a project-specific environment before relying on this method. R analysis has not been run.
- Python/R execution is project-folder and command-permission gated, but it is **not an operating-system sandbox**. An authorized Python/R script can potentially access other files available to the current Windows account; only run reviewed scripts on trusted inputs. Strong process/container isolation is pending.
- Resource budgets cover Auto's routing/answer/review calls; titles, explicit one-off checks/comparisons, CLI usage reporting, and every mission subtask are not uniformly included yet. Model prices are user-supplied estimates; subscriptions and provider limits are not automatically queried. Current call estimates use prompt/output token approximations.
- Conversation state helpers and sidebar indicators exist and registry isolation is unit-tested. Full Electron end-to-end tests for simultaneous provider processes, unread persistence over real restart, notifications, and cancellation of actual OS child-process trees remain pending.
- Settings shows the persistent template library and active version metadata, but complete template population, formatting-preserving Excel/PowerPoint document editing, image insertion, end-to-end Word rendering comparison, and preview/open actions are not implemented.
- No actual company, participant, unpublished research, or student data was used. The consent readability score is a heuristic, not legal or IRB approval. The grant workflow checks only its synthetic mock checklist and is not a current NIH policy review. Human approval remains required for clinical/regulatory decisions.

## 2026-12-14 end-to-end workspace, template population, agent contracts, Mission UI, and stabilization increment

### Verified in this increment

- **Full deterministic suite (`npm test`):** **56 tests passed, 0 failed, 0 skipped** (including symlink search, synthetic Python clinical statistics + matplotlib figure generation, and local Git skill import). All JS files under `src/` and `missions/` passed `node --check`; `git diff --check` passed.
- **Template placeholder discovery & DOCX population ([docx_edit.js](src/docx_edit.js), [templates.js](src/templates.js), [localtools.js](src/localtools.js)):** Added `extractDocxPlaceholders` and `verifyDocxPlaceholders` (handling placeholders split across Word XML `<w:t>` runs), auto-discovery on template import, `updateMetadata`, and `populate()` for `.docx` and text formats (`.md`, `.markdown`, `.txt`, `.csv`, `.json`). Population validates required fields, copies from immutable blobs without overwriting, preserves formatting, verifies zero unresolved `{{...}}` placeholders (and JSON syntax for `.json`), and removes partial files on failure. Exposed `list_templates` and `populate_template` as workspace-confined tools and added Settings → Skills → Document templates inspection and population UI. Added hardlink fallback (`EPERM`/`EXDEV`/`ENOTSUP`) in [word.js](src/word.js) and [templates.js](src/templates.js) for restricted Windows filesystems.
- **Provider-independent agent contracts ([agents.js](src/agents.js)):** Consolidated the initial 15 overlapping roles into a streamlined **10-agent roster** (`orchestrator`, `clinical-development`, `biostatistician`, `software-engineer`, `regulatory-documentation`, `literature-researcher`, `scientific-writer`, `scientific-reviewer`, `presentation-specialist`, `educator`) with backwards-compatible `AGENT_ALIASES` for all 6 merged legacy IDs. Each contract defines abstract `preferredTier`, `escalationPolicy`, `capabilities`, `allowedTools`, `ioContract`, `permissions`, `reviewPolicy` (`riskLevel`, `independentReview`, `humanApprovalRequired`), and `defaultBudget`. Added `AgentRegistry` (`agents.json` persistence + project overrides), `buildAgentSystemPrompt`, `validateAgentOutput` (checking empty output, unresolved placeholders, and uncomputed statistical claims), and a Settings → Agents management tab.
- **Project workspace privacy policies & unified budgets ([orchestration.js](src/orchestration.js), [main.js](src/main.js)):** Added `effectivePrivacyPolicy` and `enforcePrivacyPolicy` enforcing `local-only` projects across direct chats, Auto routing, Quorum, Check/Compare, Slides, Missions, and web tools (blocking cloud models and disabling web access even if global settings permit cloud). Separated per-task limits from cumulative per-project `budgetUsage` tracking so both enforce cleanly without colliding, and extended budget checks across Auto, direct answers, Quorum, Check/Compare, local title generation, and Missions.
- **Mission UI & Chat Pause/Resume ([mission_engine.js](missions/mission_engine.js), [conversation_state.js](src/conversation_state.js), [src/renderer/app.js](src/renderer/app.js)):** Added a Missions modal (sidebar launcher, mission definition editor, project selector, live streaming output, per-step provenance/contract validation cards, SHA-256 verified artifact chips, human-approval `requireApproval` checkpoint gates, pause/resume). Added explicit Pause button and Paused-task Resume banner for chats, and upgraded `runProcess` in [backends.js](src/backends.js) and `execute` in [scientific.js](src/scientific.js) to terminate full Windows process trees via `taskkill /t /f` with `child.kill()` fallback.
- **Isolated Python `.venv` support & stabilization tests ([scientific.js](src/scientific.js), `test/provider_contracts.test.js`, `test/runtime_concurrency.test.js`):** Added `resolvePythonExecutable` (explicit project venv → workspace `.venv`/`venv` → configured Python), `createProjectVenv`, and Python/R environment diagnostics in Project Settings and Settings → Slides. Added deterministic tests for Gemini/Codex CLI permission & staged-skill specs, real concurrent OS child-process isolation & abort cleanup, simulated restart unread/paused recovery, Mission human approval gates, and venv resolution.

### Remaining limitations

- Live cloud CLI execution (Claude Code, Gemini CLI, Codex CLI) against synthetic skills and full interactive Electron BrowserWindow GUI / packaged Windows `.exe` runtime tests have not been run in this increment; provider CLI behavior is verified deterministically via spec/process tests.
- Template population supports `.docx` and text/Markdown/CSV/JSON formats; formatting-preserving `.xlsx` and `.pptx` placeholder population and Word image/header-footer structural authoring remain pending.
- Python/R execution supports isolated project `.venv` environments but is still not an OS container/sandbox; review scripts before running them. Base Anaconda's `statsmodels`/`SciPy` mismatch still requires installing compatible versions inside a project `.venv` before running mixed-effects models.

## 2026-12-14 guided clinical/teaching workflows, GitHub skill sync, and subtask de-escalation increment

### Verified in this increment

- **Full deterministic suite (`npm test`):** **65 tests passed, 0 failed, 0 skipped** (up from 56). All JS files under `src/`, `missions/`, and `test/` passed `node --check`; `git diff --check` passed.
- **Interactive Guided Workflows & 0-token Template Steps ([mission_engine.js](missions/mission_engine.js), [workflows.js](src/workflows.js)):** Added `needs-feedback` interactive pauses (`pauseForFeedbackAfter` + `submitFeedback`), deterministic `template_inspect` (0-token placeholder discovery + missing-field form) and `template_populate` (formatting-preserving DOCX/text population + SHA-256 verification) mission steps, mission-level `privacyLock: 'local-only'`, and four seeded starter kits:
  - `clinical-protocol-icf-guided` (Template inspect → Local intake & clarifying questions → Draft → Deterministic DOCX population → Human-approved Regulatory QA)
  - `clinical-sap-analysis-simulation` (Local data inspection & SAP/simulation plan + feedback → Python execution in project `.venv` → Independent local verification)
  - `teaching-syllabus-reviser` (`local-only` locked)
  - `teaching-course-content-builder` (`local-only` locked)
- **Subtask-only escalation with automatic return to local ([mission_engine.js](missions/mission_engine.js), [main.js](src/main.js), [app.js](src/renderer/app.js)):** Added one-step `escalateNextStep` toggle on feedback/approval checkpoints (disabled/blocked when project or mission is `local-only`); escalates strictly that single step and automatically de-escalates back to local Ollama on the next step (`deescalatedFromCloud: true`), plus a **Return to Auto** header chip for chats manually switched to cloud models.
- **GitHub Skill Browser & Update Checker ([skills.js](src/skills.js), [main.js](src/main.js), [app.js](src/renderer/app.js)):** Added read-only `discoverGitHubSkills` (lists repos containing `SKILL.md` via GitHub Trees API using `gh auth token`, including private repos, with zero cloning/execution) and `checkGitHubUpdates` (compares installed pinned commits against remote HEAD), surfaced under **Settings → Skills**. Updates still import disabled and require review before enabling.
- **Teaching Suite ([teaching.js](src/teaching.js), [main.js](src/main.js), [app.js](src/renderer/app.js)):**
  - **Syllabus Reviser (`.docx`):** Scans existing Word syllabi for term names, dates, and policy headings (0 tokens) and applies formatting-preserving replacements with verified backups.
  - **Local-Only Rubric-Assisted Grader:** Hard-blocks cloud models (`assertLocalGradingModel`), parses Markdown table/bullet/JSON rubrics, discovers local student submissions, validates & clamps per-criterion scores and computes totals deterministically in JS (never trusting LLM arithmetic), and exports non-overwriting `grading-review-*.csv` (with blank `Instructor_Final_Score` and `PENDING_REVIEW` columns) + `grading-feedback-*.md` for instructor sign-off.
- **New deterministic tests:** [guided_workflows.test.js](test/guided_workflows.test.js), [teaching.test.js](test/teaching.test.js), and [workbench.test.js](test/workbench.test.js).
- **Split-Pane Collaborative Workbench ([workbench.js](src/workbench.js), [main.js](src/main.js), [app.js](src/renderer/app.js)):** Added a resizable split-pane Workbench toggle (`Ctrl+\`) right beside Chat supporting:
  - **Code & Scripts (`.py`, `.R`, `.js`, `.md`, `.sql`, `.json`, etc.):** Collaborative editor with atomic backup, optimistic SHA-256 conflict detection when an agent edits the file simultaneously, live reload on `workbench:fileChanged`, one-click Run in project `.venv` (via `runScientificScript`) with inline stdout/stderr/PNG figure gallery, and "Send output/error to chat".
  - **Data & Excel (`.csv`, `.tsv`, `.xlsx`):** Editable CSV/TSV table + raw toggle, native multi-sheet `.xlsx` OOXML workbook viewer with sheet tabs, and "Analyze in chat".
  - **Word Documents (`.docx`):** Native OOXML structured preview (headings, paragraphs, tables, highlighted `{{PLACEHOLDER}}` badges) + inline formatting-preserving Find & Replace (`editDocx`) with verified backup.
  - **Slide Decks (`.pptx`), PDFs (`.pdf`) & Figures (`.png`, `.svg`, etc.):** Native slide card viewer with speaker notes and sibling PNG thumbnail preview, embedded PDF viewer + `pdftotext` text toggle, and zoomable figure preview. Supports **Open...** (any file), **Folder...** (any directory with optional "Use for chat" sync), drag-and-drop onto the pane, and direct access to all chat attachments/outputs across folders while keeping non-authorized paths blocked. Active Workbench file path is injected into chat context automatically.
- **Performance optimizations:**
  - Adaptive Ollama `num_ctx` bucketing (`4k` → `8k` → `16k` → `32k`+) in [backends.js](src/backends.js) to reduce VRAM KV-cache overhead on short prompts, `keep_alive: '2m'` on helper calls, smallest-local-model selection (`fastLocalModelId`) for chat retitling to avoid VRAM swaps, and a 0ms fast-path local route for obvious short routine prompts.
  - Metadata-first (`size` + `mtimeMs`) workspace snapshotting in [scientific.js](src/scientific.js) so unchanged large datasets aren't re-hashed on every script run, plus concurrent Python/R probes via `Promise.all`.
  - In-memory caches in [main.js](src/main.js) for chat sidebar index (`chatIndex`), settings, projects, and discovered skills (invalidated on mutation).
  - `requestAnimationFrame` + adaptive throttling for streaming Markdown renders in [app.js](src/renderer/app.js), and bounded parallel concurrency (6 workers) for GitHub skill discovery and update checks in [skills.js](src/skills.js).

### Remaining limitations

- Live end-to-end GitHub API browsing/update checking against the user's live GitHub account, live local Ollama rubric grading across real student files, and Electron BrowserWindow GUI tests remain manual/unverified in this deterministic run (mocked/synthetic fixtures verify all logic).
- Canvas LMS integration remains a later institution-authorized capability; instructors manually review and upload finalized CSV grades.
