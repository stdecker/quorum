# Quorum

A Windows desktop app for local models (Ollama), Claude, Gemini and ChatGPT, all in one window. You can ask one model, or send the same question to several and have one of them compare the answers.

Claude runs through Claude Code, so skills installed in its native skill directory, plugins, `CLAUDE.md` and connectors remain available there. Quorum also discovers local Claude Skills and can import skills into its own versioned library for compatible prompt-based use. Local models run fully offline.

## Features

- **Auto model.** The default. A local model sorts each request by difficulty and whether it needs tools, then the cheapest suitable model answers: small local, then strong local, then Gemini or ChatGPT, then Claude. A local check reviews answers from free models and passes the request up when one falls short or runs past a time limit. It asks before anything leaves your PC (always, once per chat, every time, or never), and the order is yours to change.
- **Slides.** Describe a talk and attach your material. A local model writes a storyboard for your approval, then speaker notes, and a deck-building skill makes the .pptx, PDF and review sheet from your own template.
- **Chats and projects.** Each project can have its own folder, default model, permission level, **privacy policy** (`Local only` blocks all cloud models and web tools), cumulative resource budget, isolated Python `.venv`, scoped agents/skills/templates, and instructions. Active chats can be paused and resumed cleanly, and interrupted tasks recover as paused on restart.
- **Missions & Guided Workflows.** Open **Guided tasks** or **Teaching** from the sidebar to run interactive, local-first workflows for Clinical Development (**Protocol / ICF / IRB Guided Builder**, **Clinical SAP, Data Analysis & Simulation**) and Teaching (**Syllabus Reviser**, **Course Content Builder**, and **Local-Only Rubric Grader**). Guided workflows inspect Word templates at 0 tokens, pause to ask clarifying questions or collect missing fields, optionally escalate *only* a single complex step to a cloud model (when privacy permits) and automatically return to local models afterward, verify generated artifacts with SHA-256 hashes, and pause at human approval gates.
- **Split-Pane Workbench (`Ctrl+\`).** Toggle **Workbench** in the chat header to open a resizable panel beside Chat for any file or folder on your PC — click **Open...** or **Folder...**, drag-and-drop any file onto the pane, or click any attached document in the chat. Edit and run `.py`/`.R` scripts in your project `.venv` (with inline stdout and Matplotlib figure previews), edit `.csv`/`.tsv` tables, inspect multi-sheet Excel `.xlsx` workbooks, preview and make formatting-preserving edits to Word `.docx` files, browse `.pptx` slide cards and speaker notes, view `.pdf` papers (native viewer + extracted text), and inspect figures. Agent file edits live-reload automatically (with conflict protection if you have unsaved edits), and the chat automatically knows which file you have open.
- **Specialized agents.** Open **Settings → Agents** to configure the 10 provider-independent agent contracts (including **Research software engineer**, **Clinical development lead**, **Biostatistician & simulation analyst**, and **Physiology educator & grader**).
- **Ask the quorum.** Send one message to several models, see the answers side by side, then have a model of your choice list where they agree, where they disagree and which claims to verify.
- **Check.** Have a second model check an answer against your question and files.
- **Folder access.** Claude can use its built-in file tools in the chat's working folder. Local models can use Quorum's file tools when enabled. Gemini and Codex can use their CLI file tools when cloud file access is enabled; their write and command permissions differ by provider. Paths for Quorum's local tools are restricted to the selected working folders, and commands are off by default.
- **Local model management and skills.** Download and remove Ollama models, rename or hide them, and set context size and thinking. Quorum discovers skills from `~/.claude/skills` and imports skills from GitHub, local folders, or ZIP files. Imports preserve support files, show static dependency/script warnings, pin a source version, and stay disabled until reviewed. Updates are manual reimports; imports never execute scripts or install dependencies automatically. At execution time Quorum loads bounded instructions/references and stages temporary copies of support files for Ollama, Claude Code, Gemini CLI, and Codex. Script execution still requires appropriate folder/command permissions and provider capability; cloud-provider execution has not yet been independently validated.
- **Files and images.** Attach supported documents and images, see files reported by provider tool streams, and export a chat or one answer to Markdown or Word. Quorum can create Word documents and make exact formatting-preserving replacements in an existing DOCX. It can also insert/delete uniquely anchored paragraphs, add headings and insert simple tables, preserving untouched package parts and creating a verified backup. Images, references, headers/footers and complete style-aware population are still pending; native XLSX/PDF authoring is not available.
- **Customizable.** Write your own permission levels (which commands Claude may run), choose which connectors it may use, edit the comparison and check instructions, and set your start-screen cards and saved prompts. Settings has a search box.
- **Cost-aware Auto & unified budgets.** Auto starts with a capable local model where available, can independently check risky or complex work, and only moves to another provider when capability, review, or provider availability justifies it and privacy/approval/budget rules allow it. Settings and Projects support per-task and cumulative per-project call, token, cloud-call and estimated-cost limits plus user-entered model rates across Auto, direct chats, Quorum, checks, titles, and Missions. Actual provider-reported tokens and estimates are labeled separately; subscription limits and unmetered local cost are not inferred.

## Requirements

Install whichever of these you plan to use. Quorum shows which ones it finds.

- [Node.js](https://nodejs.org) 20 or later
- [Ollama](https://ollama.com) for local models
- [Claude Code](https://docs.claude.com/en/docs/claude-code), signed in
- [Gemini CLI](https://github.com/google-gemini/gemini-cli) and/or [Codex CLI](https://github.com/openai/codex), signed in
- [pandoc](https://pandoc.org), only for Word export
- For Slides: Python 3 and a `deck-prep` skill in `~/.claude/skills/deck-prep` (with `build_deck.py` and `render.py`), plus LibreOffice and Poppler for the PDF and slide images

## Run it

```
npm install
npm start
```

Run deterministic tests with `npm test`. The live provider smoke checks in `test/backends.test.js` are separate and require Ollama and signed-in provider CLIs; run them manually with `node test/backends.test.js` when those services are available.

To build a standalone `Quorum.exe` in `dist/Quorum-win32-x64`:

```
npm run package
```

Chats and settings are stored in `%APPDATA%\Quorum` and never leave your computer, except what you send to a cloud model.

### Scientific computing

Quorum can run a reviewed Python `.py` or R `.R` script only inside the explicitly authorized chat/project folder and only when that permission level allows `python`, `python3`, or `Rscript` (or the full command permission). Runs use no shell, have a timeout and cancellation signal, and record script/input hashes, dependency-manifest hashes, logs and changed files under `.quorum/analysis`. Python plotting uses the noninteractive Matplotlib Agg backend. This is not an operating-system sandbox: a script running as your Windows account may be able to access other files available to that account. Review scripts before running them.

The current machine has Python, NumPy, pandas, SciPy, matplotlib and the deck-prep dependencies. `statsmodels.formula.api` is not importable because the installed statsmodels/SciPy versions disagree about `_lazywhere`; Quorum reports this dependency failure. Rscript is not installed. Until those dependencies are repaired in a controlled project environment, mixed-effects analysis and R workflows cannot be verified here. The deterministic suite runs a synthetic paired analysis, regression, assumption checks, noncentral-t power calculation and 300 dpi figure, then independently recomputes summaries from the input CSV.

### Document templates

Open **Settings → Skills → Document templates** to import DOCX, XLSX, PPTX, Markdown, text, CSV or JSON templates into Quorum's local versioned library. Office packages and JSON are checked on import, and `{{PLACEHOLDER}}` fields are discovered automatically (even across split Word runs). Stored versions are immutable and content-hashed; you can restore an earlier active version, configure required fields, and populate `.docx` or text/Markdown/CSV/JSON templates into a new verified file (either from Settings or via the scoped `populate_template` tool) without ever modifying the original. Formatting-preserving Excel/PowerPoint population is not implemented yet.

## Configuration and troubleshooting

Choose the default working folder and permission level in Settings. A chat or project can use its own folder and permission level. Cloud use in Auto mode can be allowed once per chat, every time, always, or never. Keep command permissions disabled unless the selected folder and scripts are trusted.

Open **Settings → Skills** to browse your GitHub repositories for `SKILL.md` skills, check installed GitHub skills for remote commit updates, or import a skill from GitHub (`owner/repository`, optional branch/tag/commit and skill folder), a local skill folder, or a ZIP. Inspect the instructions, dependencies, and static warnings before marking an imported version reviewed and enabling it. Imports and update checks never run scripts or install dependencies automatically. During a requested workflow, enabled skill files are copied to a temporary staging directory; Quorum passes that directory to the selected provider, subject to provider and project permissions, and removes it afterward. GitHub authentication uses the signed-in GitHub CLI account when available, including for private repositories.

An opt-in synthetic end-to-end acceptance runner exercises the installed `irb-consent`, `nih-grant-check`, and `deck-prep` skills with local Ollama only:

```
node test/acceptance-synthetic.js
```

It writes generated DOCX, Markdown, PPTX, validation outputs, and per-agent/model/resource/token provenance beneath `test-artifacts/`. It invokes the consent readability script and deck-prep template/build/check scripts from temporary staged copies. No real clinical, unpublished research, participant, or student information is used. The grant example is checked only against its included synthetic checklist, not current NIH policy. A local Ollama run reports token counts but not monetary cost.

Install only the providers you plan to use: Ollama for local models, Claude Code, Gemini CLI, and/or Codex CLI. Quorum checks their availability in the sidebar. For Codex connectivity failures, launch Quorum outside an Anaconda environment or remove Anaconda's `SSL_CERT_FILE` and `SSL_CERT_DIR` overrides; Quorum also filters those Conda-owned certificate overrides from provider child processes.

PDF and existing Word text extraction require `pdftotext` and `pandoc`, respectively. PPTX creation and static checks require the `deck-prep` skill, Python, `python-pptx`, PyYAML, and Pillow. PDF/thumbnail rendering additionally requires LibreOffice and Poppler. DOCX exact replacement and basic paragraph/heading/table structural operations are available, with images and richer reference/section editing pending. Rscript, LibreOffice, mixed-effects execution due to the local statsmodels/SciPy incompatibility, live cloud-provider skill execution, and packaged Windows behavior were unavailable or unverified in this acceptance environment.

`npm test` is deterministic and network-free; it currently runs 67 tests. `node test/acceptance-synthetic.js` is an opt-in live local Ollama acceptance test. It uses only synthetic information and exercises `irb-consent`, `nih-grant-check` and `deck-prep`; it may take several minutes and records artifacts/resource provenance under `test-artifacts/`. The deck case deliberately demonstrates a local-model validation failure followed by subtask-only escalation to another local model. No cloud provider is used by this runner.

`npm audit` currently reports four moderate advisories in the Cheerio selector dependency chain. The lockfile reports no compatible automatic fix; do not use `npm audit fix --force` as a workaround.

## Privacy

Local models never send anything off your computer. Messages to Claude, Gemini or ChatGPT go to Anthropic, Google or OpenAI through your own accounts. Gemini and ChatGPT run read-only. What Claude may do is set by the permission level you pick for each chat.

## License

AGPL-3.0. This repo includes [marked](https://github.com/markedjs/marked) (MIT) and [DOMPurify](https://github.com/cure53/DOMPurify) (Apache-2.0 or MPL-2.0). Their licenses are in `src/renderer/vendor`.
