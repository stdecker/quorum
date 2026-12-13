// File and command tools for local models, kept inside the chat's folder and held to its permission level
// the same way Claude's are: reading always, editing files at every level (like Claude's acceptEdits),
// commands only when the level lists the program or allows everything.
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')

const SKIP = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv', 'dist', 'build', '.next', '.cache'])
const TEXTISH = /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|r|R|rmd|qmd|ipynb|tex|bib|sh|ps1|bat|ini|toml|cfg|log|sql|java|c|cpp|h|hpp|cs|go|rs|rb|php|m|jl|swift|kt)$/i
const MAX_READ = 60_000

function toolDefs({ edit, commands, web }) {
  const fn = (name, description, properties, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } })
  const p = { type: 'string', description: 'Path relative to the working folder' }
  const defs = [
    fn('list_files', 'List files and folders in the working folder or a subfolder.', { path: { ...p, description: 'Folder, relative to the working folder. Default "."' }, depth: { type: 'integer', description: 'How many levels down, 1 to 4. Default 2' } }),
    fn('read_file', 'Read a file (text, code, PDF or Word). Long files come back in parts; ask for the next part with start_line.', { path: p, start_line: { type: 'integer', description: 'First line to read, from 1' } }, ['path']),
    fn('search_files', 'Search text files in the working folder for a regular expression. Returns matching lines with file and line number.', { pattern: { type: 'string' }, path: { ...p, description: 'Folder to search. Default "."' } }, ['pattern']),
  ]
  if (edit) defs.push(
    fn('write_file', 'Create a file or replace its whole content.', { path: p, content: { type: 'string' } }, ['path', 'content']),
    fn('edit_file', 'Replace one exact piece of text in a file. old_text must appear exactly once.', { path: p, old_text: { type: 'string' }, new_text: { type: 'string' } }, ['path', 'old_text', 'new_text']),
  )
  if (web) defs.push(
    fn('web_search', 'Search the web. Returns titles, links and snippets. Use plain search terms only, never private data.', { query: { type: 'string' } }, ['query']),
    fn('fetch_url', 'Read a web page (http or https) as text.', { url: { type: 'string' } }, ['url']),
  )
  if (commands) defs.push(fn('run_command', `Run a command in the working folder and get its output. ${commands === 'all' ? 'Any command is allowed.' : `Only these programs are allowed: ${commands.join(', ')}. One command at a time; no pipes, redirects or chaining.`}`, { command: { type: 'string' } }, ['command']))
  return defs
}

// root: the chat's folder. level: { full, commands[] }. readDoc(file): text of PDF/Word/other docs.
function makeTools({ root, extraRoots = [], level, readDoc, onFile, signal, web = false }) {
  root = path.resolve(root)
  const roots = [root, ...extraRoots.map(r => path.resolve(r))]
  const commands = level?.full ? 'all' : (level?.commands?.length ? level.commands : null)
  const within = (base, abs) => { const r = path.relative(base, abs); return !r.startsWith('..') && !path.isAbsolute(r) }
  const inside = rel => {
    const abs = path.resolve(root, rel || '.')
    if (!roots.some(b => within(b, abs))) throw new Error(`${rel} is outside the folders you can use (${roots.join('; ')}).`)
    return abs
  }
  const show = abs => (within(root, abs) ? path.relative(root, abs) || '.' : abs)

  const pageText = html => html
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|br|section|article)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim()
  const get = async url => {
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Quorum', Accept: 'text/html,application/json,text/plain;q=0.9,*/*;q=0.5' }, signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(signal ? [signal] : [])]), redirect: 'follow' })
    if (!r.ok) throw new Error(`${url} answered ${r.status}`)
    return { type: r.headers.get('content-type') || '', body: await r.text() }
  }
  const run = {
    async web_search({ query }) {
      const { body } = await get(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(String(query || '').slice(0, 300))}`)
      const out = []
      for (const m of body.matchAll(/<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g)) {
        let href = m[1]; const u = href.match(/[?&]uddg=([^&]+)/); if (u) href = decodeURIComponent(u[1])
        out.push(`${pageText(m[2])}\n${href}\n${pageText(m[3])}`)
        if (out.length >= 8) break
      }
      return out.length ? out.join('\n\n') : 'No results (the search service may have blocked the request). Try fetch_url on a known site instead.'
    },
    async fetch_url({ url }) {
      if (!/^https?:\/\//i.test(url || '')) throw new Error('Only http and https addresses can be read.')
      const { type, body } = await get(url)
      const text = /html/i.test(type) ? pageText(body) : body
      return text.slice(0, MAX_READ) + (text.length > MAX_READ ? '\n(page cut off here)' : '')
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
      const lines = text.split(/\r?\n/), from = Math.max(1, +start_line || 1)
      let out = '', i = from - 1
      for (; i < lines.length && out.length < MAX_READ; i++) out += `${i + 1}\t${lines[i]}\n`
      return out + (i < lines.length ? `\n(${lines.length - i} more lines; continue with start_line ${i + 1})` : '')
    },
    search_files({ pattern, path: rel = '.' }) {
      let re; try { re = new RegExp(pattern, 'i') } catch { re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }
      const hits = [], base = inside(rel)
      const walk = dir => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          if (hits.length >= 60 || SKIP.has(e.name)) continue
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
    write_file({ path: rel, content }) {
      const abs = inside(rel)
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, content ?? '')
      onFile?.(abs)
      return `Wrote ${show(abs)} (${(content ?? '').length} characters).`
    },
    edit_file({ path: rel, old_text, new_text }) {
      const abs = inside(rel), t = fs.readFileSync(abs, 'utf8')
      const n = t.split(old_text).length - 1
      if (n !== 1) throw new Error(n ? `old_text appears ${n} times; include more surrounding text so it appears once.` : 'old_text was not found in the file.')
      fs.writeFileSync(abs, t.replace(old_text, () => new_text))
      onFile?.(abs)
      return `Edited ${show(abs)}.`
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
    web_search: `Searched the web for "${a.query}"`, fetch_url: `Read ${a.url}`,
    write_file: `Wrote ${a.path}`, edit_file: `Edited ${a.path}`, run_command: `Ran ${String(a.command).slice(0, 80)}`,
  }[name] || name)
  return {
    defs: toolDefs({ edit: true, commands, web }),
    describe,
    async call(name, args) {
      if (!run[name]) return `Unknown tool ${name}.`
      try { return String(await run[name](args || {})) } catch (e) { return `Error: ${e.message}` }
    },
  }
}

module.exports = { makeTools }
