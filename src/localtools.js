// File and command tools for local models, kept inside the chat's folder and held to its permission level
// the same way Claude's are: reading always, editing files at every level (like Claude's acceptEdits),
// commands only when the level lists the program or allows everything.
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const cheerio = require('cheerio')
const { createExecutionLedger } = require('./orchestration')
const { formatLibraryResultsForPrompt } = require('./rag')
const Citations = require('./citations')
const { applyDocxRedlines, addDocxComments } = require('./docx_edit')

const SKIP = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv', 'dist', 'build', '.next', '.cache', '.quorum-backups'])
const TEXTISH = /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|r|R|rmd|qmd|ipynb|tex|bib|sh|ps1|bat|ini|toml|cfg|log|sql|java|c|cpp|h|hpp|cs|go|rs|rb|php|m|jl|swift|kt)$/i
const MAX_READ = 60_000

function toolDefs({ edit, commands, web, writeDoc, editWord, editWordStructure, runScience, templateLibrary, localLibrary, skillReader, skillId, skillReaders = [] }) {
  const fn = (name, description, properties, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } })
  const p = { type: 'string', description: 'Path relative to the working folder' }
  const defs = [
    fn('list_files', 'List files and folders in the working folder or a subfolder.', { path: { ...p, description: 'Folder, relative to the working folder. Default "."' }, depth: { type: 'integer', description: 'How many levels down, 1 to 4. Default 2' } }),
    fn('read_file', 'Read a file (text, code, PDF or Word), with line numbers. Long files come back in parts; ask for the next part with start_line. In a long file, find the place first with search_files, then read from a little before that line.', { path: p, start_line: { type: 'integer', description: 'First line to read, from 1' } }, ['path']),
    fn('search_files', 'Search text files in the working folder for a regular expression. Returns matching lines with file and line number.', { pattern: { type: 'string' }, path: { ...p, description: 'Folder to search. Default "."' } }, ['pattern']),
  ]
  if (edit) defs.push(
    fn('write_file', 'Create a new file, or replace a whole file with complete new content. Replacing an existing file requires overwrite=true and creates a backup. Never use partial content or placeholders; use edit_file for a targeted change.', { path: p, content: { type: 'string' }, overwrite: { type: 'boolean', description: 'Required to replace an existing file; a backup is made first' } }, ['path', 'content']),
    fn('edit_file', 'Change part of an existing file: replace one exact piece of text (old_text, copied exactly from the file, must appear once) with new_text. This saves the change to the file on disk.', { path: p, old_text: { type: 'string' }, new_text: { type: 'string' } }, ['path', 'old_text', 'new_text']),
  )
  if (writeDoc) defs.push(fn('create_word_document', 'Create a real Word DOCX from complete Markdown content. Existing files are never overwritten.', { path: p, markdown: { type: 'string' } }, ['path', 'markdown']))
  if (editWord) defs.push(
    fn('edit_word_document', 'Populate or edit exact text in an existing Word DOCX while retaining unaffected document XML and run formatting. Creates a verified backup first. Each find string must exist in the document.', { path: p, replacements: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', properties: { find: { type: 'string' }, replace: { type: 'string' } }, required: ['find', 'replace'] } } }, ['path', 'replacements']),
    fn('redline_word_document', 'Apply native Microsoft Word Track Changes (<w:del>/<w:ins> redlines) to an existing DOCX while preserving formatting and creating a verified backup.', { path: p, edits: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'object', properties: { find: { type: 'string' }, replace: { type: 'string' } }, required: ['find', 'replace'] } }, author: { type: 'string', description: 'Optional reviewer name, default Quorum' } }, ['path', 'edits']),
    fn('comment_word_document', 'Add native Microsoft Word margin comments attached to exact anchor text in an existing DOCX while preserving formatting and creating a verified backup.', { path: p, comments: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'object', properties: { anchor: { type: 'string' }, text: { type: 'string' } }, required: ['anchor', 'text'] } }, author: { type: 'string', description: 'Optional reviewer name, default Quorum' } }, ['path', 'comments']),
  )
  if (editWordStructure) defs.push(fn('edit_word_structure', 'Insert/delete exact paragraphs, add headings, or insert a table after one uniquely matching paragraph in an existing DOCX. Unchanged document package parts are preserved, a backup is created, and the result is verified.', { path: p, operations: { type: 'array', minItems: 1, maxItems: 30, items: { type: 'object', properties: { type: { type: 'string', enum: ['insertParagraph', 'insertHeading', 'deleteParagraph', 'insertTable'] }, anchor: { type: 'string' }, text: { type: 'string' }, level: { type: 'integer', minimum: 1, maximum: 6 }, rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } } }, required: ['type', 'anchor'] } } }, ['path', 'operations']))
  if (templateLibrary) defs.push(
    fn('list_templates', 'List imported document templates in the Quorum template library along with their discovered {{PLACEHOLDER}} fields and required fields.', {}),
    fn('populate_template', 'Create a new document from an immutable template in the Quorum library by populating {{PLACEHOLDER}} fields while preserving Word formatting. Never overwrites an existing file and verifies zero unresolved placeholders remain.', { template_id: { type: 'string', description: 'Template id or exact name from list_templates' }, path: { ...p, description: 'New output file path inside the working folder' }, values: { type: 'object', description: 'Key-value map of placeholder names to replacement text' }, version: { type: 'integer', description: 'Optional specific template version' }, allow_partial: { type: 'boolean', description: 'Default false; require all discovered placeholders to be populated' } }, ['template_id', 'path', 'values']),
  )
  if (runScience) defs.push(fn('run_scientific_script', 'Run a Python or R scientific analysis script in the authorized project folder. Execution is local, uses no shell, enforces a timeout, and saves a provenance record with script/input hashes, logs, changed outputs, and validation status.', { path: { ...p, description: 'Python .py or R .R script inside the authorized workspace' }, inputs: { type: 'array', items: { type: 'string' }, description: 'Workspace-relative input data files to hash into the run record' }, timeoutMs: { type: 'integer', minimum: 1000, maximum: 3600000 } }, ['path']))
  const readers = skillReaders.length ? skillReaders : (skillReader && skillId ? [{ id: skillId, name: skillId }] : [])
  if (readers.length) defs.push(fn('read_skill_resource', `Read a supporting reference or template from an enabled skill only when needed. Available skills: ${readers.map(s => `${s.name} (${s.id})`).join(', ')}.`, readers.length === 1
    ? { path: { type: 'string', description: 'Path relative to the active skill folder, such as references/guide.md' } }
    : { skill: { type: 'string', description: 'Skill name or id from the available skill list' }, path: { type: 'string', description: 'Path relative to that skill folder' } }, readers.length === 1 ? ['path'] : ['skill', 'path']))
  if (localLibrary) defs.push(
    fn('search_library', 'Semantically search the user\'s indexed local library (textbooks, slides, SOPs, protocols, notes) on-device using local embeddings + keyword matching. Returns exact file, page/slide, and verbatim excerpts. 100% private and offline.', { query: { type: 'string' }, top_k: { type: 'integer', minimum: 1, maximum: 12, description: 'Default 5' } }, ['query']),
  )
  if (web) defs.push(
    fn('web_search', 'Search the web. Returns titles, links and snippets. Use plain search terms only, never private data.', { query: { type: 'string' } }, ['query']),
    fn('fetch_url', 'Read a web page (http or https) as text.', { url: { type: 'string' } }, ['url']),
    fn('search_pubmed', 'Search PubMed for peer-reviewed biomedical literature with optional publication date filters and abstracts. Returns verified PMIDs, DOIs, titles, authors, journals, dates, and abstracts.', { query: { type: 'string' }, max_results: { type: 'integer', minimum: 1, maximum: 20 }, from_date: { type: 'string', description: 'Optional earliest publication date (YYYY-MM-DD)' }, to_date: { type: 'string', description: 'Optional latest publication date (YYYY-MM-DD)' }, sort: { type: 'string', enum: ['relevance', 'date'], description: 'Sort order (default relevance)' }, include_abstracts: { type: 'boolean', description: 'Fetch full abstracts via PubMed efetch XML (default true)' } }, ['query']),
    fn('search_openalex', 'Search OpenAlex across biomedical, physiology, engineering, and wearable-sensor literature with optional date range, citation counts, open-access status, and reconstructed abstracts.', { query: { type: 'string' }, max_results: { type: 'integer', minimum: 1, maximum: 20 }, from_date: { type: 'string', description: 'Optional earliest publication date (YYYY-MM-DD)' }, to_date: { type: 'string', description: 'Optional latest publication date (YYYY-MM-DD)' }, sort: { type: 'string', description: 'OpenAlex sort, e.g. publication_date:desc, cited_by_count:desc, relevance_score:desc' } }, ['query']),
    fn('search_preprints', 'Search recent bioRxiv and medRxiv preprints within a date window, returning titles, dates, DOIs, categories, and abstracts clearly marked as NOT peer-reviewed.', { query: { type: 'string' }, servers: { type: 'array', items: { type: 'string', enum: ['biorxiv', 'medrxiv'] }, description: 'Default ["biorxiv", "medrxiv"]' }, from_date: { type: 'string', description: 'Start date (YYYY-MM-DD)' }, to_date: { type: 'string', description: 'End date (YYYY-MM-DD)' }, max_results: { type: 'integer', minimum: 1, maximum: 20 } }, ['query']),
    fn('search_clinical_trials', 'Search ClinicalTrials.gov API v2 for clinical trials with optional date-range filters and outcome summaries. Returns verified NCT IDs, titles, statuses, phases, sponsors, enrollment, results flags, and summaries.', { query: { type: 'string' }, max_results: { type: 'integer', minimum: 1, maximum: 20 }, from_date: { type: 'string', description: 'Optional earliest date (YYYY-MM-DD)' }, to_date: { type: 'string', description: 'Optional latest date (YYYY-MM-DD)' }, date_field: { type: 'string', enum: ['LastUpdatePostDate', 'StartDate', 'ResultsFirstPostDate', 'StudyFirstPostDate'], description: 'Date field to filter on (default LastUpdatePostDate)' }, include_details: { type: 'boolean', description: 'Include brief summary, interventions, and primary outcomes (default true)' } }, ['query']),
    fn('search_research_horizon', 'Run a deterministic multi-source timeline scan across PubMed (with abstracts), OpenAlex, bioRxiv/medRxiv preprints, and ClinicalTrials.gov for a topic and timeframe (e.g. "7d", "30d", "90d", "6m", "1y", or YYYY-MM-DD..YYYY-MM-DD). Deduplicates by DOI/title and separates peer-reviewed papers, preprints, and trials.', { topic: { type: 'string' }, timeframe: { type: 'string', description: 'Lookback window such as "7d", "30d", "90d", "6m", "1y", or "YYYY-MM-DD..YYYY-MM-DD" (default "30d")' }, from_date: { type: 'string', description: 'Optional explicit start date (YYYY-MM-DD)' }, to_date: { type: 'string', description: 'Optional explicit end date (YYYY-MM-DD)' }, sources: { type: 'array', items: { type: 'string', enum: ['pubmed', 'openalex', 'biorxiv', 'medrxiv', 'clinicaltrials'] }, description: 'Default all five sources' }, max_per_source: { type: 'integer', minimum: 1, maximum: 15, description: 'Default 8' } }, ['topic']),
    fn('verify_citations', 'Deterministically verify DOIs, PMIDs, and NCT trial IDs mentioned in text against Crossref, PubMed, and ClinicalTrials.gov. Reports verified, mismatched, retracted, or not-found references and generates BibTeX.', { text: { type: 'string' } }, ['text']),
    fn('github', 'Read from GitHub (repositories, files, issues, pull requests, releases, code search), including the user\'s private repositories. Give the GitHub REST API path, for example "/repos/OWNER/REPO", "/repos/OWNER/REPO/contents/PATH", "/repos/OWNER/REPO/readme", "/repos/OWNER/REPO/issues", "/users/NAME/repos", "/user/repos", "/search/repositories?q=TERMS". Read-only.', { path: { type: 'string' } }, ['path']),
    fn('zenodo_search', 'Search Zenodo for datasets, software and papers. Returns titles, DOIs, record ids and file links.', { query: { type: 'string' } }, ['query']),
    fn('git_clone', 'Copy a git repository (GitHub, GitLab, Bitbucket, Codeberg or any git URL) into a new folder inside the working folder, then work with its files.', { url: { type: 'string' }, folder: { type: 'string', description: 'New folder, relative to the working folder. Default: the repository name' }, full_history: { type: 'boolean', description: 'Default false (latest version only)' } }, ['url']),
    fn('git_pull', 'Bring a cloned repository in the working folder up to date.', { path: { type: 'string', description: 'The repository folder' } }, ['path']),
    fn('download_file', 'Download a file from the web (for example a Zenodo, GitHub release, OSF or figshare file) into the working folder. Up to 2 GB.', { url: { type: 'string' }, path: { ...p, description: 'Where to save it, relative to the working folder' } }, ['url', 'path']),
  )
  if (commands) defs.push(fn('run_command', `Run a command in the working folder and get its output. ${commands === 'all' ? 'Any command is allowed.' : `Only these programs are allowed: ${commands.join(', ')}. One command at a time; no pipes, redirects or chaining.`}`, { command: { type: 'string' } }, ['command']))
  return defs
}

// root: the chat's folder. level: { full, commands[] }. readDoc(file): text of PDF/Word/other docs.
function makeTools({ root, extraRoots = [], level, readDoc, writeDoc, editWord, editWordStructure, runScience, templateLibrary = null, allowedTemplateIds = null, localLibrary = null, skillReader, skillId, skillReaders = [], onFile, onActivity, signal, web = false, privacyPolicy = null, readChars = MAX_READ }) {
  const executionLedger = createExecutionLedger()
  root = path.resolve(root)
  const roots = [root, ...extraRoots.map(r => path.resolve(r))]
  const READ = Math.max(8000, Math.min(MAX_READ, readChars))
  const commands = level?.full ? 'all' : (level?.commands?.length ? level.commands : null)
  const readers = skillReaders.length ? skillReaders : (skillReader && skillId ? [{ id: skillId, name: skillId, read: rel => skillReader(skillId, rel) }] : [])
  const within = (base, abs) => { const r = path.relative(base, abs); return !r.startsWith('..') && !path.isAbsolute(r) }
  const inside = rel => {
    let abs = path.resolve(root, rel || '.')
    // A relative path that isn't in the main folder but is in one of the others means that one.
    if (!path.isAbsolute(rel || '.') && !fs.existsSync(abs)) { const alt = roots.slice(1).map(b => path.resolve(b, rel)).find(a => fs.existsSync(a)); if (alt) abs = alt }
    if (!roots.some(b => within(b, abs))) throw new Error(`${rel} is outside the folders you can use (${roots.join('; ')}).`)
    // Resolve existing ancestors too, including junctions and dangling symlinks.
    let ancestor = abs
    while (!fs.existsSync(ancestor)) {
      try { if (fs.lstatSync(ancestor).isSymbolicLink()) throw new Error('Dangling symbolic link is not allowed') } catch (e) { if (e.code !== 'ENOENT') throw e }
      const parent = path.dirname(ancestor); if (parent === ancestor) throw new Error('No existing ancestor'); ancestor = parent
    }
    const actual = path.resolve(fs.realpathSync(ancestor), path.relative(ancestor, abs))
    if (!roots.some(b => fs.existsSync(b) && within(fs.realpathSync(b), actual))) throw new Error('Path resolves outside the allowed folders')
    return abs
  }
  const show = abs => (within(root, abs) ? path.relative(root, abs) || '.' : abs)
  const backup = abs => {
    const dir = path.join(path.dirname(abs), '.quorum-backups')
    fs.mkdirSync(dir, { recursive: true })
    const dest = path.join(dir, `${path.basename(abs)}.${Date.now()}.${randomUUID()}.bak`)
    fs.copyFileSync(abs, dest, fs.constants.COPYFILE_EXCL)
    if (fs.statSync(dest).size !== fs.statSync(abs).size) { fs.unlinkSync(dest); throw new Error('Backup verification failed; original file was not changed') }
    return dest
  }
  const atomicWrite = (abs, content) => {
    const temp = path.join(path.dirname(abs), `.${path.basename(abs)}.${randomUUID()}.tmp`)
    let fd
    try {
      fd = fs.openSync(temp, 'wx')
      fs.writeFileSync(fd, content, 'utf8')
      fs.fsyncSync(fd)
      fs.closeSync(fd); fd = undefined
      fs.renameSync(temp, abs)
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
      try { fs.unlinkSync(temp) } catch (e) { if (e.code !== 'ENOENT') throw e }
    }
  }

  const clean = s => String(s || '').replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  // Page text: the main content when the page marks it, with headings, list items and table rows on their own lines.
  const pageText = html => {
    const $ = cheerio.load(html)
    $('script, style, noscript, svg, iframe, form, nav, footer, header, aside, [role=navigation], [aria-hidden=true]').remove()
    const main = ['main', 'article', '[role=main]', '#content', '.content'].map(s => $(s).first()).find(n => n.length && n.text().trim().length > 200) || $('body')
    main.find('h1, h2, h3, h4').each((_, e) => { $(e).prepend('\n\n## ').append('\n') })
    main.find('li').each((_, e) => { $(e).prepend('\n- ') })
    main.find('p, div, tr, br, section, pre, blockquote').each((_, e) => { $(e).append('\n') })
    main.find('a[href^="http"]').each((_, e) => { const t = $(e).text().trim(); if (t && t.length < 80) $(e).append(` (${$(e).attr('href')})`) })
    return clean(main.text())
  }
  // Search engines without an API key, tried in turn: any one can change its page or turn requests away.
  const ENGINES = [
    { name: 'DuckDuckGo', url: q => `https://html.duckduckgo.com/html/?q=${q}`, parse: $ => $('.result').map((_, r) => ({ title: $(r).find('.result__a').text(), href: $(r).find('.result__a').attr('href'), snip: $(r).find('.result__snippet').text() })).get() },
    { name: 'DuckDuckGo Lite', url: q => `https://lite.duckduckgo.com/lite/?q=${q}`, parse: $ => $('a.result-link').map((_, a) => ({ title: $(a).text(), href: $(a).attr('href'), snip: $(a).closest('tr').nextAll('tr').first().find('.result-snippet').text() })).get() },
    { name: 'Bing', url: q => `https://www.bing.com/search?q=${q}&setlang=en`, parse: $ => $('li.b_algo').map((_, r) => ({ title: $(r).find('h2').text(), href: $(r).find('h2 a').attr('href'), snip: $(r).find('.b_caption p, .b_lineclamp2, .b_lineclamp3').first().text() })).get() },
  ]
  const get = async url => {
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Quorum', Accept: 'text/html,application/json,text/plain;q=0.9,*/*;q=0.5' }, signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(signal ? [signal] : [])]), redirect: 'follow' })
    if (!r.ok) throw new Error(`${url} answered ${r.status}`)
    return { type: r.headers.get('content-type') || '', body: await r.text() }
  }
  // GitHub: the token from the GitHub CLI's sign-in, if any, sent only to api.github.com.
  let ghToken
  const githubToken = () => ghToken ??= new Promise(res => {
    try {
      const c = spawn('gh', ['auth', 'token'], { windowsHide: true }); let out = ''
      c.stdout.on('data', d => (out += d)); c.on('error', () => res('')); c.on('close', code => res(code === 0 ? out.trim() : ''))
    } catch { res('') }
  })
  const git = (args, cwd) => new Promise((res, rej) => {
    const c = spawn('git', args, { cwd, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }); let out = ''
    const t = setTimeout(() => { try { spawn('taskkill', ['/pid', String(c.pid), '/t', '/f'], { windowsHide: true }) } catch {} }, 10 * 60_000)
    signal?.addEventListener('abort', () => { try { spawn('taskkill', ['/pid', String(c.pid), '/t', '/f'], { windowsHide: true }) } catch {} }, { once: true })
    c.stdout.on('data', d => (out += d)); c.stderr.on('data', d => (out += d))
    c.on('error', e => { clearTimeout(t); rej(e) })
    c.on('close', code => { clearTimeout(t); code === 0 ? res(out.trim()) : rej(new Error(`git ${args[0]} failed: ${out.trim().slice(-800)}`)) })
  })
  const slim = (v, depth = 0) => {
    // GitHub answers are long; drop the URL fields and nested owner records the model doesn't need.
    if (Array.isArray(v)) return v.slice(0, 50).map(x => slim(x, depth + 1))
    if (v && typeof v === 'object') {
      const o = {}
      for (const [k, x] of Object.entries(v)) {
        if (/_url$|^node_id$|^gravatar_id$|^permissions$|^_links$|^reactions$|^performed_via_github_app$/.test(k) && k !== 'html_url' && k !== 'download_url' && k !== 'clone_url') continue
        if ((k === 'owner' || k === 'user') && x && typeof x === 'object') { o[k] = x.login; continue }
        o[k] = depth > 4 ? '…' : slim(x, depth + 1)
      }
      return o
    }
    return v
  }
  const run = {
    async github({ path: p }) {
      p = String(p || '').trim().replace(/^https?:\/\/api\.github\.com/i, '')
      if (!p.startsWith('/')) p = '/' + p
      const token = await githubToken()
      const r = await fetch('https://api.github.com' + p, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Quorum', 'X-GitHub-Api-Version': '2022-11-28', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(signal ? [signal] : [])]) })
      const body = await r.text()
      if (!r.ok) throw new Error(`GitHub answered ${r.status}: ${body.slice(0, 300)}${!token && r.status === 404 ? ' (not signed in to GitHub, so private repositories are hidden; run "gh auth login" once)' : ''}`)
      let data; try { data = JSON.parse(body) } catch { return body.slice(0, MAX_READ) }
      if (data && data.type === 'file' && data.encoding === 'base64') return `${data.path} (${data.size} bytes)\n\n${Buffer.from(data.content, 'base64').toString('utf8').slice(0, MAX_READ)}`
      if (Array.isArray(data) && data[0]?.type && data[0]?.path) return data.map(f => `${f.type === 'dir' ? 'folder' : 'file'}  ${f.path}${f.size ? `  (${f.size} bytes)` : ''}`).join('\n')
      const text = JSON.stringify(slim(data), null, 1)
      return text.slice(0, MAX_READ) + (text.length > MAX_READ ? '\n(cut off here)' : '')
    },
    async zenodo_search({ query }) {
      const { body } = await get(`https://zenodo.org/api/records?size=8&q=${encodeURIComponent(String(query || '').slice(0, 300))}`)
      const hits = JSON.parse(body).hits?.hits || []
      if (!hits.length) return 'No Zenodo records found.'
      return hits.map(h => [`${h.metadata?.title} (${h.metadata?.publication_date || ''}, ${h.metadata?.resource_type?.title || ''})`, `DOI ${h.doi || h.metadata?.doi || ''} · record ${h.id} · ${h.links?.self_html || ''}`,
        ...(h.files || []).slice(0, 10).map(f => `  file ${f.key} (${Math.round((f.size || 0) / 1024)} KB): ${f.links?.self || ''}`)].join('\n')).join('\n\n')
    },
    async git_clone({ url, folder, full_history = false }) {
      if (!/^(https?:\/\/|git@)[^\s]+$/i.test(url || '')) throw new Error('Give an https:// or git@ repository address.')
      const name = folder || String(url).replace(/\.git$/, '').split(/[\/:]/).filter(Boolean).pop()
      const dest = inside(name)
      if (fs.existsSync(dest)) throw new Error(`${show(dest)} already exists. Use git_pull to update it, or pick another folder.`)
      await git(['clone', ...(full_history ? [] : ['--depth', '1']), '--', url, dest], root)
      onFile?.(dest)
      return `Cloned into ${show(dest)}. Use list_files and read_file on it.`
    },
    async git_pull({ path: rel }) {
      const dir = inside(rel)
      if (!fs.existsSync(path.join(dir, '.git'))) throw new Error(`${show(dir)} isn't a git repository.`)
      return (await git(['pull', '--ff-only'], dir)) || 'Up to date.'
    },
    async download_file({ url, path: rel }) {
      if (!/^https?:\/\//i.test(url || '')) throw new Error('Only http and https addresses can be downloaded.')
      const dest = inside(rel)
      const r = await fetch(url, { headers: { 'User-Agent': 'Quorum' }, redirect: 'follow', signal: AbortSignal.any([AbortSignal.timeout(30 * 60_000), ...(signal ? [signal] : [])]) })
      if (!r.ok) throw new Error(`${url} answered ${r.status}`)
      const size = Number(r.headers.get('content-length') || 0)
      if (size > 2 * 1024 ** 3) throw new Error(`The file is ${Math.round(size / 1024 ** 2)} MB, over the 2 GB limit.`)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      const out = fs.createWriteStream(dest); let got = 0
      try {
        for await (const chunk of r.body) { got += chunk.length; if (got > 2 * 1024 ** 3) throw new Error('Over the 2 GB limit; stopped.'); if (!out.write(chunk)) await new Promise(res => out.once('drain', res)) }
      } catch (e) { out.destroy(); fs.rmSync(dest, { force: true }); throw e }
      await new Promise(res => out.end(res))
      onFile?.(dest)
      return `Saved ${show(dest)} (${Math.round(got / 1024)} KB).`
    },
    async web_search({ query }) {
      const q = encodeURIComponent(String(query || '').slice(0, 300)), tried = []
      for (const e of ENGINES) {
        try {
          const { body } = await get(e.url(q))
          const hits = e.parse(cheerio.load(body)).map(h => {
            let href = h.href || ''; const u = href.match(/[?&]uddg=([^&]+)/); if (u) href = decodeURIComponent(u[1])
            if (href.startsWith('//')) href = 'https:' + href
            const bing = href.match(/bing\.com\/ck\/a\?.*[?&]u=a1([^&]+)/)
            if (bing) { try { href = Buffer.from(bing[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8') } catch {} }
            return { title: clean(h.title), href, snip: clean(h.snip) }
          }).filter(h => h.title && /^https?:/.test(h.href) && !/duckduckgo\.com\/y\.js|bing\.com\/aclick/.test(h.href)).slice(0, 8)
          if (hits.length) return `Results from ${e.name}:\n\n` + hits.map(h => `${h.title}\n${h.href}${h.snip ? `\n${h.snip}` : ''}`).join('\n\n')
          tried.push(`${e.name}: no results`)
        } catch (err) { tried.push(`${e.name}: ${err.message}`) }
        if (signal?.aborted) break
      }
      return `No search results (${tried.join('; ')}). Try fetch_url on a site you know, such as pubmed.ncbi.nlm.nih.gov or the organization's own site.`
    },
    async fetch_url({ url }) {
      if (!/^https?:\/\//i.test(url || '')) throw new Error('Only http and https addresses can be read.')
      const { type, body } = await get(url)
      const text = /html/i.test(type) ? pageText(body) : body
      return text.slice(0, READ) + (text.length > READ ? '\n(page cut off here)' : '')
    },
    list_files({ path: rel = '.', depth = 2 }) {
      const base = inside(rel), out = []
      const walk = (dir, d) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          if (out.length >= 300) return
          if (SKIP.has(e.name)) continue
          const abs = path.join(dir, e.name)
          if (e.isDirectory()) { out.push(show(abs) + '/'); if (d > 1) walk(abs, d - 1) }
          else { let size = ''; try { size = ` (${Math.round(fs.statSync(abs).size / 1024)} KB)` } catch {} out.push(show(abs) + size) }
        }
      }
      walk(base, Math.min(Math.max(+depth || 2, 1), 4))
      return out.length ? out.join('\n') + (out.length >= 300 ? '\n(more not shown)' : '') : '(empty)'
    },
    async read_file({ path: rel, start_line = 1 }) {
      const abs = inside(rel)
      const text = TEXTISH.test(abs) || !/\.(pdf|docx?|pptx|xlsx)$/i.test(abs) ? fs.readFileSync(abs, 'utf8') : await readDoc(abs)
      const lines = text.split(/\r?\n/), from = Math.min(Math.max(1, +start_line || 1), lines.length)
      let out = '', i = from - 1
      for (; i < lines.length && out.length < READ; i++) out += `${i + 1}\t${lines[i]}\n`
      const whole = from === 1 && i >= lines.length
      return `${show(abs)}: ${lines.length} lines${whole ? '' : `; showing lines ${from}-${i}`}.\n` + out +
        (i < lines.length ? `\n(${lines.length - i} more lines. To see more, call read_file with start_line ${i + 1}, or find a spot with search_files first.)` : '')
    },
    search_files({ pattern, path: rel = '.' }) {
      let re; try { re = new RegExp(pattern, 'i') } catch { re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }
      const hits = [], base = inside(rel)
      const walk = dir => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          if (hits.length >= 60 || SKIP.has(e.name)) continue
          // Do not follow symlinks (including Windows junctions) during recursive search.
          // The user may have linked a private folder into an otherwise authorized workspace.
          if (e.isSymbolicLink()) continue
          const abs = path.join(dir, e.name)
          if (e.isDirectory()) walk(abs)
          else if (TEXTISH.test(e.name)) {
            let t; try { if (fs.statSync(abs).size > 2e6) continue; t = fs.readFileSync(abs, 'utf8') } catch { continue }
            t.split(/\r?\n/).forEach((l, n) => { if (hits.length < 60 && re.test(l)) hits.push(`${show(abs)}:${n + 1}: ${l.trim().slice(0, 200)}`) })
          }
        }
      }
      fs.statSync(base).isDirectory() ? walk(base) : walk(path.dirname(base))
      return hits.length ? hits.join('\n') : 'No matches.'
    },
    async create_word_document({ path: rel, markdown }) {
      if (!writeDoc) throw new Error('Word creation is unavailable')
      const abs = inside(rel)
      if (!/\.docx$/i.test(abs) || typeof markdown !== 'string' || !markdown.trim()) throw new Error('A .docx path and nonempty Markdown are required')
      if (fs.existsSync(abs)) throw new Error('Choose a new filename; existing documents are protected')
      await writeDoc(abs, markdown)
      onFile?.(abs)
      return `Created ${show(abs)} (${fs.statSync(abs).size} bytes).`
    },
    edit_word_document({ path: rel, replacements }) {
      if (!editWord) throw new Error('Formatting-preserving Word editing is unavailable')
      const abs = inside(rel)
      if (!/\.docx$/i.test(abs)) throw new Error('Choose an existing .docx document')
      const result = editWord(abs, replacements)
      if (!result.verified) throw new Error('The updated Word document did not pass verification')
      onFile?.(result.backup); onFile?.(abs)
      return `Updated ${show(abs)}; verified backup: ${result.backup}; ${Object.values(result.replacements).reduce((n, x) => n + x, 0)} targeted replacement(s) verified.`
    },
    redline_word_document({ path: rel, edits, author = 'Quorum' }) {
      if (!editWord) throw new Error('Word redlining is unavailable')
      const abs = inside(rel)
      if (!/\.docx$/i.test(abs)) throw new Error('Choose an existing .docx document')
      const result = applyDocxRedlines(abs, edits, { author })
      if (!result.verified) throw new Error('The redlined Word document did not pass verification')
      onFile?.(result.backup); onFile?.(abs)
      return `Applied ${result.redlines} Word Track Changes redline(s) to ${show(abs)} by ${result.author}; verified backup: ${result.backup}.`
    },
    comment_word_document({ path: rel, comments, author = 'Quorum' }) {
      if (!editWord) throw new Error('Word commenting is unavailable')
      const abs = inside(rel)
      if (!/\.docx$/i.test(abs)) throw new Error('Choose an existing .docx document')
      const result = addDocxComments(abs, comments, { author, initials: String(author || 'QR').slice(0, 2).toUpperCase() })
      if (!result.verified) throw new Error('The commented Word document did not pass verification')
      onFile?.(result.backup); onFile?.(abs)
      return `Added ${result.comments.length} Word margin comment(s) to ${show(abs)} by ${result.author}; verified backup: ${result.backup}.`
    },
    edit_word_structure({ path: rel, operations }) {
      if (!editWordStructure) throw new Error('Structural Word editing is unavailable')
      const abs = inside(rel)
      if (!/\.docx$/i.test(abs)) throw new Error('Choose an existing .docx document')
      const result = editWordStructure(abs, operations)
      if (!result.verified) throw new Error('The updated Word document did not pass verification')
      onFile?.(result.backup); onFile?.(abs)
      return `Updated ${show(abs)}; verified backup: ${result.backup}; ${result.operations} structural operation(s) verified.`
    },
    list_templates() {
      if (!templateLibrary) throw new Error('Template library is unavailable')
      const all = templateLibrary.list()
      const scoped = Array.isArray(allowedTemplateIds) && allowedTemplateIds.length
        ? all.filter(t => allowedTemplateIds.includes(t.id) || allowedTemplateIds.includes(t.name))
        : all
      if (!scoped.length) return 'No templates available.'
      return JSON.stringify(scoped.map(t => ({
        id: t.id, name: t.name, category: t.category, format: t.format, version: t.activeVersion || t.version,
        description: t.description || '', placeholders: t.metadata?.placeholders || [], requiredFields: t.metadata?.requiredFields || [],
      })), null, 2)
    },
    populate_template({ template_id, path: rel, values, version, allow_partial = false }) {
      if (!templateLibrary) throw new Error('Template library is unavailable')
      const all = templateLibrary.list()
      const found = all.find(t => t.id === template_id || t.name === template_id)
      if (!found) throw new Error(`Template not found: ${template_id}`)
      if (Array.isArray(allowedTemplateIds) && allowedTemplateIds.length && !allowedTemplateIds.includes(found.id) && !allowedTemplateIds.includes(found.name)) {
        throw new Error(`Template "${found.name}" is not authorized for this project`)
      }
      const abs = inside(rel)
      if (path.extname(abs).toLowerCase() !== found.format.toLowerCase()) {
        throw new Error(`Output path must use the template extension ${found.format}`)
      }
      const result = templateLibrary.populate(found.id, abs, values, { version, allowPartial: !!allow_partial })
      onFile?.(result.outputPath)
      return JSON.stringify(result)
    },
    async run_scientific_script({ path: rel, inputs = [], timeoutMs = 600_000 }) {
      if (!runScience) throw new Error('Scientific execution is unavailable')
      const abs = inside(rel)
      if (!/\.(py|r)$/i.test(abs)) throw new Error('Choose a Python .py or R .R script')
      if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 3_600_000) throw new Error('Timeout must be between 1 second and 1 hour')
      onActivity?.(`Starting scientific analysis: ${show(abs)}`)
      const result = await runScience({ scriptPath: abs, inputs, timeoutMs })
      for (const artifact of result.artifacts || []) onFile?.(artifact.path)
      onFile?.(result.recordPath)
      return JSON.stringify({ status: result.status, exitCode: result.exitCode, runtime: result.runtime, inputs: result.inputs, artifacts: result.artifacts, recordPath: result.recordPath, verified: result.verified, stdout: result.stdout, stderr: result.stderr })
    },
    async search_library({ query, top_k = 5 }) {
      if (!localLibrary) throw new Error('Local semantic library is not configured')
      const res = await localLibrary.search(String(query || ''), { topK: Math.max(1, Math.min(12, Number(top_k) || 5)) })
      return formatLibraryResultsForPrompt(res).slice(0, READ)
    },
    async search_pubmed({ query, max_results = 6, from_date = null, to_date = null, sort = 'relevance', include_abstracts = true }) {
      const items = await Citations.searchPubMed(query, { maxResults: max_results, fromDate: from_date, toDate: to_date, sort, includeAbstracts: include_abstracts !== false, privacyPolicy, signal })
      if (!items.length) return 'No PubMed articles found.'
      return items.map((r, i) => `${i + 1}. ${r.title} (${r.pubDate || r.year || 'n.d.'}) — ${r.authors.slice(0, 3).join(', ')}${r.authors.length > 3 ? ' et al.' : ''}. ${r.journal}. PMID: ${r.pmid}${r.doi ? ` | DOI: ${r.doi}` : ''}\n   ${r.url}${r.abstract ? `\n   Abstract: ${r.abstract.slice(0, 600)}${r.abstract.length > 600 ? '…' : ''}` : ''}`).join('\n').slice(0, READ)
    },
    async search_openalex({ query, max_results = 8, from_date = null, to_date = null, sort = 'relevance_score:desc' }) {
      const items = await Citations.searchOpenAlex(query, { maxResults: max_results, fromDate: from_date, toDate: to_date, sort, privacyPolicy, signal })
      if (!items.length) return 'No OpenAlex works found.'
      return items.map((r, i) => `${i + 1}. ${r.title} (${r.pubDate || r.year || 'n.d.'}${r.peerReviewed === false ? ' · PREPRINT' : ''}) — ${r.authors.slice(0, 3).join(', ')}${r.authors.length > 3 ? ' et al.' : ''}. ${r.journal || 'Unknown venue'}. Cited: ${r.citedByCount}${r.doi ? ` | DOI: ${r.doi}` : ''}\n   ${r.url}${r.abstract ? `\n   Abstract: ${r.abstract.slice(0, 600)}${r.abstract.length > 600 ? '…' : ''}` : ''}`).join('\n').slice(0, READ)
    },
    async search_preprints({ query, servers = ['biorxiv', 'medrxiv'], from_date = null, to_date = null, max_results = 8 }) {
      const res = await Citations.searchPreprints(query, { servers, fromDate: from_date, toDate: to_date, maxResults: max_results, privacyPolicy, signal })
      if (!res.items.length) return `No matching bioRxiv/medRxiv preprints found (${res.scannedRange?.fromDate || ''}..${res.scannedRange?.toDate || ''}).`
      const head = `Preprints (NOT peer-reviewed · scanned ${res.scannedRange.fromDate}..${res.scannedRange.toDate}${res.scannedRange.windowCapped ? ' [recent window capped]' : ''}):\n`
      return (head + res.items.map((r, i) => `${i + 1}. [PREPRINT · ${r.source}] ${r.title} (${r.pubDate || r.year || 'n.d.'}) — ${r.authors.slice(0, 3).join(', ')}${r.authors.length > 3 ? ' et al.' : ''}.${r.category ? ` [${r.category}]` : ''}${r.doi ? ` DOI: ${r.doi}` : ''}\n   ${r.url}${r.abstract ? `\n   Abstract: ${r.abstract.slice(0, 600)}${r.abstract.length > 600 ? '…' : ''}` : ''}`).join('\n')).slice(0, READ)
    },
    async search_clinical_trials({ query, max_results = 6, from_date = null, to_date = null, date_field = 'LastUpdatePostDate', include_details = true }) {
      const items = await Citations.searchClinicalTrials(query, { maxResults: max_results, fromDate: from_date, toDate: to_date, dateField: date_field, includeDetails: include_details !== false, privacyPolicy, signal })
      if (!items.length) return 'No ClinicalTrials.gov studies found.'
      return items.map((r, i) => `${i + 1}. ${r.nctId}: ${r.title} [${r.status || 'Unknown'}${r.phases?.length ? ` · ${r.phases.join('/')}` : ''}${r.hasResults ? ' · RESULTS POSTED' : ''}] — Sponsor: ${r.sponsor || 'N/A'}${r.enrollment != null ? ` (n=${r.enrollment})` : ''}${r.lastUpdateDate ? ` · updated ${r.lastUpdateDate}` : ''}\n   ${r.url}${r.briefSummary ? `\n   Summary: ${r.briefSummary.slice(0, 450)}${r.briefSummary.length > 450 ? '…' : ''}` : ''}`).join('\n').slice(0, READ)
    },
    async search_research_horizon({ topic, timeframe = '30d', from_date = null, to_date = null, sources = ['pubmed', 'openalex', 'biorxiv', 'medrxiv', 'clinicaltrials'], max_per_source = 8 }) {
      onActivity?.(`Scanning research horizon for "${topic}" (${timeframe || `${from_date}..${to_date}`})`)
      const horizon = await Citations.searchResearchHorizon({ topic, timeframe, fromDate: from_date, toDate: to_date, sources, maxPerSource: max_per_source, privacyPolicy, signal })
      return Citations.formatHorizonCorpusForPrompt(horizon, { maxChars: READ })
    },
    async verify_citations({ text }) {
      const audit = await Citations.verifyCitationsInText(text, { privacyPolicy })
      return JSON.stringify(audit, null, 2).slice(0, READ)
    },
    async read_skill_resource({ skill, path: rel }) {
      const selected = readers.find(s => s.id === skill || s.name === skill) || (readers.length === 1 ? readers[0] : null)
      if (!selected) throw new Error('Choose an available enabled skill by its name or id')
      const read = selected.read || (skillReader ? file => skillReader(selected.id, file) : null)
      if (!read) throw new Error('No active skill resource is available')
      return String(await read(rel)).slice(0, READ)
    },
    write_file({ path: rel, content, overwrite = false }) {
      const abs = inside(rel)
      if (/\.(docx|xlsx|pptx|pdf|zip)$/i.test(abs)) throw new Error("Binary format: use a dedicated document tool, not write_file")
      // Guard against replacing a whole file with a fragment ("// ... keep the rest ..."), which loses the file.
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
        const next = String(content ?? '')
        if (/^\s*(\/\/|#|\/\*|<!--)\s*\.{3}|\.\.\.\s*(keep|existing|rest of|unchanged|other)|(keep|rest of) (all )?(the |your )?(other |existing )?(code|file|functions)/im.test(next))
          throw new Error(`Not written: the new content has placeholders like "... existing code ...", so it would wipe out the rest of ${show(abs)}. Use edit_file to change just the part that needs changing.`)
        if (!overwrite) throw new Error(`Not written: ${show(abs)} already exists. To replace it, call write_file again with overwrite true; a backup will be created first.`)
      }
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      const previous = fs.existsSync(abs) ? backup(abs) : null
      atomicWrite(abs, String(content ?? ''))
      if (previous) onFile?.(previous)
      onFile?.(abs)
      return `Wrote ${show(abs)} (${String(content ?? '').length} characters)${previous ? `; backup: ${previous}` : ''}.`
    },
    edit_file({ path: rel, old_text, new_text }) {
      const abs = inside(rel)
      if (/\.(docx|xlsx|pptx|pdf|zip)$/i.test(abs)) throw new Error('Binary format: text editing is not supported')
      if (!old_text) throw new Error('old_text must not be empty')
      const t = fs.readFileSync(abs, 'utf8')
      const n = t.split(old_text).length - 1
      if (n !== 1) throw new Error(n ? `old_text appears ${n} times; include more surrounding text so it appears once.` : 'old_text was not found in the file.')
      const previous = backup(abs)
      atomicWrite(abs, t.replace(old_text, () => new_text))
      onFile?.(previous)
      onFile?.(abs)
      return `Edited ${show(abs)}; backup: ${previous}.`
    },
    run_command({ command }) {
      if (!commands) throw new Error('Running commands is off at this chat\'s permission level.')
      const cmd = String(command || '').trim()
      if (commands !== 'all') {
        if (/[;&|<>`$\n]/.test(cmd)) throw new Error('Only one plain command is allowed at this permission level: no pipes, redirects, chaining or variables.')
        const prog = path.basename(cmd.split(/\s+/)[0].replace(/^["']|["']$/g, '')).replace(/\.(exe|cmd|bat)$/i, '').toLowerCase()
        if (!commands.map(c => c.toLowerCase()).includes(prog)) throw new Error(`${prog} isn't allowed at this permission level. Allowed: ${commands.join(', ')}.`)
      }
      return new Promise(resolve => {
        const child = spawn(cmd, { cwd: root, shell: true, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })
        let out = ''
        const add = d => { out += d.toString(); if (out.length > 40_000) out = out.slice(-40_000) }
        child.stdout.on('data', add); child.stderr.on('data', add)
        const kill = () => { try { spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }) } catch {} }
        const timer = setTimeout(() => { out += '\n(stopped after 2 minutes)'; kill() }, 120_000)
        signal?.addEventListener('abort', kill, { once: true })
        child.on('close', code => { clearTimeout(timer); resolve(`Exit code ${code}\n${out.slice(-20_000)}`) })
        child.on('error', e => { clearTimeout(timer); resolve(`Could not start: ${e.message}`) })
      })
    },
  }
  const describe = (name, a) => ({
    list_files: `Listed ${a.path || '.'}`, read_file: `Read ${a.path}`, search_files: `Searched for "${a.pattern}"`,
    web_search: `Searched the web for "${a.query}"`, fetch_url: `Read ${a.url}`, github: `Read GitHub ${a.path}`,
    zenodo_search: `Searched Zenodo for "${a.query}"`, git_clone: `Cloned ${a.url}`, git_pull: `Pulled ${a.path}`, download_file: `Downloaded ${a.url}`,
    write_file: `Wrote ${a.path}`, edit_file: `Edited ${a.path}`, edit_word_document: `Edited Word document ${a.path}`, redline_word_document: `Redlined Word document ${a.path}`, comment_word_document: `Commented on Word document ${a.path}`, edit_word_structure: `Updated Word document structure ${a.path}`, create_word_document: `Created Word document ${a.path}`, list_templates: 'Listed document templates', populate_template: `Populated template into ${a.path}`, run_scientific_script: `Ran scientific script ${a.path}`, read_skill_resource: `Read skill resource ${a.path}`, search_library: `Searched local library for "${a.query}"`, search_pubmed: `Searched PubMed for "${a.query}"`, search_openalex: `Searched OpenAlex for "${a.query}"`, search_preprints: `Searched bioRxiv/medRxiv for "${a.query}"`, search_clinical_trials: `Searched ClinicalTrials.gov for "${a.query}"`, search_research_horizon: `Scanned research horizon for "${a.topic}" (${a.timeframe || '30d'})`, verify_citations: 'Verified citations via PubMed/Crossref/ClinicalTrials.gov', run_command: `Ran ${String(a.command).slice(0, 80)}`,
  }[name] || name)
  return {
    defs: toolDefs({ edit: true, commands, web, writeDoc, editWord, editWordStructure, runScience, templateLibrary, localLibrary, skillReader, skillId, skillReaders: readers }),
    describe,
    async call(name, args) {
      if (!Object.hasOwn(run, name) || !toolDefs({ edit: true, commands, web, writeDoc, editWord, editWordStructure, runScience, templateLibrary, localLibrary, skillReader, skillId, skillReaders: readers }).some(d => d.function.name === name)) return `Unknown tool ${name}.`
      const input = args || {}
      const sideEffecting = new Set(['write_file', 'edit_file', 'create_word_document', 'edit_word_document', 'redline_word_document', 'comment_word_document', 'edit_word_structure', 'populate_template', 'run_command', 'git_clone', 'git_pull', 'download_file'])
      const stable = value => Array.isArray(value) ? `[${value.map(stable).join(',')}]` : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}` : JSON.stringify(value)
      try {
        const action = () => run[name](input)
        const result = sideEffecting.has(name) ? await executionLedger.execute(`${name}:${stable(input)}`, action) : await action()
        return String(result)
      } catch (e) { return `Error: ${e.message}` }
    },
  }
}

module.exports = { makeTools }
