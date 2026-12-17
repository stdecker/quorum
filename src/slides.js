'use strict'
// Slides: drives the deck-prep skill (deck.yaml -> build_deck.py -> render.py) with any model,
// local by default. Quorum writes the storyboard and notes with a model; the skill's scripts do
// the building, rendering and checking, so no model touches the .pptx itself.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const HOME = os.homedir()
const skillDir = s => s.deckPrepDir || path.join(HOME, '.claude', 'skills', 'deck-prep')
const templatesDir = () => process.env.DECK_TEMPLATES_DIR || path.join(HOME, '.claude', 'deck-templates')
const readText = f => { try { return fs.readFileSync(f, 'utf8') } catch { return '' } }
const slugify = t => String(t).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'deck'

function status(s) {
  const dir = skillDir(s)
  return { skill: fs.existsSync(path.join(dir, 'scripts', 'build_deck.py')), dir, templates: templatesDir() }
}

// Saved template profiles: <deck-templates>/<slug>/profile.json
function listTemplates() {
  const root = templatesDir()
  let names = []
  try { names = fs.readdirSync(root) } catch { return [] }
  return names.filter(n => fs.existsSync(path.join(root, n, 'profile.json'))).map(n => {
    let p = {}
    try { p = JSON.parse(fs.readFileSync(path.join(root, n, 'profile.json'), 'utf8')) } catch {}
    return { slug: n, name: p.name || n, mode: p.mode || 'layout', aspect: p.slide?.aspect, dir: path.join(root, n) }
  })
}

// Arcs: the skill's built-in ones plus the user's own in <deck-templates>/arcs.
function frontmatter(md) {
  const m = md.match(/^---\n([\s\S]*?)\n---/)
  const out = {}
  if (m) for (const line of m[1].split('\n')) { const i = line.indexOf(':'); if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim() }
  return out
}
function listArcs(s) {
  const dirs = [path.join(skillDir(s), 'references', 'arcs'), path.join(templatesDir(), 'arcs')]
  const out = []
  for (const d of dirs) {
    let files = []
    try { files = fs.readdirSync(d).filter(f => f.endsWith('.md') && !f.startsWith('_')) } catch {}
    for (const f of files) {
      const fm = frontmatter(readText(path.join(d, f)).replace(/\r/g, ''))
      out.push({ id: fm.name || f.replace(/\.md$/, ''), minutes: fm.minutes || '', audience: fm.audience || '', file: path.join(d, f) })
    }
  }
  return out
}

function runPy(s, args, { cwd, envPath, signal, onLine } = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, PYTHONIOENCODING: 'utf-8' }
    if (envPath) env.PATH = `${envPath};${env.PATH}`
    const p = spawn(s.pythonPath || 'python', args, { cwd, env, windowsHide: true })
    let out = '', err = ''
    const kill = () => { try { p.kill() } catch {} }
    signal?.addEventListener('abort', kill)
    p.stdout.on('data', d => { out += d; String(d).split(/\r?\n/).filter(Boolean).forEach(l => onLine?.(l)) })
    p.stderr.on('data', d => { err += d })
    p.on('error', e => reject(new Error(`Could not start Python (${s.pythonPath || 'python'}): ${e.message}`)))
    p.on('close', code => {
      signal?.removeEventListener('abort', kill)
      if (signal?.aborted) return reject(new Error('Stopped'))
      code === 0 ? resolve(out) : reject(new Error((err || out).trim().split('\n').slice(-6).join('\n') || `exited with ${code}`))
    })
  })
}

async function addTemplate(s, file, name) {
  const out = await runPy(s, [path.join(skillDir(s), 'scripts', 'template_profile.py'), file, '--name', name])
  const j = out.slice(out.indexOf('{'))
  try { return JSON.parse(j) } catch { return { out } }
}

// What each role holds on this template, so the model can pick slides by content.
function templateGuide(slug) {
  const t = listTemplates().find(x => x.slug === slug)
  if (!t) return { roles: BASE_ROLES, text: '' }
  let p = {}
  try { p = JSON.parse(fs.readFileSync(path.join(t.dir, 'profile.json'), 'utf8')) } catch {}
  const roles = Object.keys(p.roles || {})
  const pats = Array.isArray(p.patterns) ? p.patterns : Object.values(p.patterns || {})
  const lines = []
  for (const r of roles) {
    const pat = pats.find(x => x.key === p.roles[r])
    const it = pat?.items?.[0]
    const holds = it ? `repeated items, each with ${it.names.join(', ')} (designed for ${pat.items.length} item${pat.items.length > 1 ? 's' : ''})` : (pat ? `slots: ${Object.keys(pat.slots || {}).filter(k => !['footer', 'page'].includes(k)).join(', ')}` : '')
    lines.push(`- ${r}${holds ? `: ${holds}` : ''}`)
  }
  const all = [...new Set([...roles, ...BASE_ROLES])]
  return { roles: all, mode: p.mode || 'layout', text: `Template "${p.name || slug}" (${p.mode === 'library' ? 'built from example slides' : 'layout based'}). Roles it has:\n${lines.join('\n')}` }
}
const BASE_ROLES = ['title', 'section', 'content', 'figure', 'two-content', 'comparison', 'title-only', 'agenda', 'question', 'acknowledgments', 'disclosure', 'closing', 'backup']

function schema(roles) {
  const str = { type: 'string' }, strs = { type: 'array', items: str }
  return {
    type: 'object', required: ['title', 'slides'],
    properties: {
      title: str,
      audience: str,
      slides: { type: 'array', items: { type: 'object', required: ['id', 'role', 'title', 'subtitle', 'body', 'items', 'figure', 'evidence', 'minutes', 'review'], properties: {
        id: str, role: { type: 'string', enum: roles }, title: str, subtitle: strs, body: strs,
        items: { type: 'array', items: { type: 'object', properties: { heading: str, body: str, value: str, detail: str, date: str, tag: str } } },
        figure: str, figure_caption: str, sources: strs, evidence: str, minutes: { type: 'number' }, review: str,
      } } },
    },
  }
}

function craftRules(s) {
  const md = readText(path.join(skillDir(s), 'references', 'slide-craft.md'))
  const keep = md.split(/\n(?=## )/).filter(sec => /^## (Headlines|Body text)/.test(sec)).join('\n')
  return keep || md.slice(0, 2500)
}

function storyboardPrompt(s, { request, material, supplement, figures, template, arc, minutes, current }) {
  const guide = templateGuide(template)
  const arcMd = arc ? readText(arc.file) : ''
  const isLecture = /lecture|physiology/i.test(arc?.id || '')
  const isPhysicsFirst = /physiology/i.test(arc?.id || '')
  return {
    roles: guide.roles,
    prompt: `You are planning a slide deck for ${isLecture ? 'a university lecture' : 'a research talk'}. This is the storyboard stage: headlines, planned content and timing. No speaker notes yet.
Reply with JSON only, matching the schema you were given.

Rules you must follow:
- Source hierarchy: attached textbooks and course resources are primary and control terminology and course framing; attached lecture notes are secondary. Supplemental web sources below may add context but never override local sources. Cite any web-derived claim with its URL in evidence. If the sources do not support a claim, use a bracketed placeholder rather than memory.
- No invented content. Every number, n, p value, species, reagent and citation comes from the attached material or supplemental web sources below. So do decisions, earlier meetings, plans, dates, future experiments, problems, open questions and interpretations: if the sources don't state them, write a bracketed placeholder saying what belongs there, such as [Decision from last meeting], [Next experiment and date], [Question for the group] or [n per group]. Never fill a slot with your own idea.${isPhysicsFirst ? '\n- Physics-first, anti-teleological framing: explain every physiological mechanism through physical gradients, 310 K thermal motion, coupled free-energy drops (ΔG < 0), and local physical stimuli. Never use teleological phrasing ("the cell wants", "ions try", "the body is designed to").\n- Stylus-ready minimalism: keep figure slides uncluttered (empty or minimal body text) so one unified light-theme anima-pub diagram carries the visual with generous white space for live stylus annotation; full prose belongs in speaker notes.' : ''}
- Results slides: the body gives the n, the statistical test and the p value for the comparison shown, exactly as written in the material.
- Results slides: the title is a full-sentence claim taken from the material, at most two lines. Read in order, the results titles should tell the story.
- "body" holds the slide's text: ${isPhysicsFirst ? '0 to 3 ultra-short phrases (use an empty list on diagram-led figure slides so the visual and stylus space stay clean)' : '2 to 5 short phrases (at most 40 words in all), taken from the material. Every content, figure and backup slide needs a body'}. When the material doesn't have what a slot needs (for example last meeting's decisions or the questions for the group), write bracketed placeholders saying what goes there, such as [Decision from last meeting] or [Question about sample size]. Use an empty list ${isPhysicsFirst ? 'for title, section, closing, and diagram-led figure slides' : 'only for title, section and closing slides'}.
- "subtitle": lines under the title on title, section and closing slides (presenter, meeting, date); otherwise an empty list.
- "evidence" says where each number on the slide comes from (file and section or figure). Use "none" for slides with no data.
- "figure": use one of the exact paths listed under Figures, only on the slide whose claim that figure shows. Don't reuse a figure for a different claim. If a slide needs a figure that isn't listed, write a short description of it instead (it becomes a placeholder to fill later). Leave it empty when there is no figure.
- "items" only for roles that hold repeated items (cards, stats, timeline, next steps, agenda); give the fields that role lists.
- "minutes" per slide; the total must not exceed ${minutes} minutes.
- "review": anything the presenter must check or decide for that slide, or empty.
- Ids are short and unique (title, bg1, r1, r2, q, next...).

${guide.text}

${arcMd ? `Storyboard shape to follow (scale its minutes to ${minutes} minutes; cut repeats before shrinking slots):\n${arcMd}` : `Talk length: ${minutes} minutes.`}

Slide-writing guidance:
${craftRules(s)}

Figures you can use (exact paths):
${figures.length ? figures.map(f => `- ${f}`).join('\n') : '(none attached)'}

${current ? `Current storyboard (JSON). Apply the requested change and keep everything else exactly as it is:\n${JSON.stringify(current)}\n\nRequested change:\n${request}` : `Request:\n${request}`}

Material:
${material || '(no files attached; use only what the request says)'}

Supplemental web sources (secondary to local material):
${supplement || '(web enrichment not requested or no usable pages found)'}`,
  }
}

// When the plan runs over time, ask once for a version that fits, keeping the wording.
function timingPrompt(spec, limit) {
  const total = spec.slides.reduce((a, x) => a + (x.minutes || 0), 0)
  return `This storyboard plans ${+total.toFixed(1)} minutes but the talk is ${limit} minutes. Make it fit: first drop or merge repeated or optional slots (extra results, backup-style content in the main talk), then shorten the remaining slides' minutes. Mark slides you move out of the main talk as role "backup" with minutes 0 instead of deleting them. Keep every slide's id, title, body, items, figure and evidence exactly as they are. Reply with the full storyboard as JSON, same schema.

${JSON.stringify({ title: spec.deck.title, slides: spec.slides.map(({ notes, ...x }) => x) })}`
}

function notesPrompt(spec, material) {
  const isPhysicsFirst = /physiology/i.test(spec?.deck?.arc || '')
  return `Write speaker notes for each slide of this ${isPhysicsFirst ? 'lecture' : 'talk'}, as the presenter would say them out loud: short sentences, contractions, plain words, signposting ("So the question was..."). About ${isPhysicsFirst ? '110 to 130' : '130'} words per planned minute of each slide.${isPhysicsFirst ? '\nUse physics-first, anti-teleological reasoning (no "wants/tries/designed to" framing). On diagram slides, end the notes with a concise "Stylus Prompt: ..." cue naming what to circle, trace, or annotate live.' : ''}
Use only facts on the slides and in the material. Keep bracketed placeholders as they are; don't fill them in. If an obvious audience question has an answer in the material, add it at the end as "If asked about ...: ...".
Reply with JSON only: {"notes": [{"id": "<slide id>", "notes": "..."}]} with one entry per slide id.

Slides:
${JSON.stringify(spec.slides.map(({ id, role, title, subtitle, body, items, minutes }) => ({ id, role, title, subtitle, body, items, minutes })))}

Material:
${material || '(none)'}`
}

function parseJson(text) {
  const t = String(text || '').replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, '')
  const a = t.indexOf('{'), b = t.lastIndexOf('}')
  if (a < 0 || b < a) throw new Error('The model did not return a storyboard. Try again, or pick a different model.')
  return JSON.parse(t.slice(a, b + 1))
}

// Roles whose template pattern holds repeated items, with the item field names.
function itemRoles(slug) {
  const t = listTemplates().find(x => x.slug === slug)
  const out = {}
  try {
    const p = JSON.parse(fs.readFileSync(path.join(t.dir, 'profile.json'), 'utf8'))
    const pats = Array.isArray(p.patterns) ? p.patterns : Object.values(p.patterns || {})
    for (const [role, key] of Object.entries(p.roles || {})) {
      const pat = pats.find(x => x.key === key)
      if (pat) out[role] = { items: pat.items?.length ? pat.items[0].names : null, body: 'body' in (pat.slots || {}), lede: 'lede' in (pat.slots || {}) }
    }
  } catch {}
  return out
}

// Turn the model's storyboard into a deck.yaml spec (JSON is valid YAML).
function toSpec(plan, { template, arc, minutes, figures, previous }) {
  const itemMap = itemRoles(template)
  const ids = new Set()
  const slides = (plan.slides || []).map((sl, i) => {
    let id = slugify(sl.id || `s${i + 1}`); while (ids.has(id)) id += 'x'; ids.add(id)
    const out = { id, role: sl.role || 'content', title: String(sl.title || '').trim() }
    for (const k of ['subtitle', 'body', 'sources']) if (Array.isArray(sl[k]) && sl[k].filter(Boolean).length) out[k] = sl[k].filter(Boolean)
    if (Array.isArray(sl.items) && sl.items.length) out.items = sl.items.map(it => Object.fromEntries(Object.entries(it).filter(([, v]) => v))).filter(it => Object.keys(it).length)
    if (!out.items?.length) delete out.items
    // A pattern built from repeated items has no body box: carry the body lines over as items.
    // Library templates: put body text where the pattern has room for it, so nothing is dropped.
    const pat = itemMap[out.role]
    if (pat && out.body && !pat.body) {
      if (pat.items && !out.items) out.items = out.body.map(b => ({ [pat.items[0]]: b }))
      else if (pat.lede && !out.subtitle && !pat.items) out.subtitle = [out.body.join(' · ')]
      else if (out.items) out.review = [out.review, `Body text not shown (no room on this layout): ${out.body.join('; ')}`].filter(Boolean).join('. ')
      if (!pat.items || out.items) delete out.body
    }
    const prev = previous?.slides?.find(p => p.id === id)
    const fig = String(sl.figure || '').trim()
    // Revisions: local models sometimes drop a figure they weren't asked to touch. Keep it.
    if (!fig && prev?.figure) out.figure = prev.figure
    if (fig) {
      const known = figures.find(f => f === fig || path.basename(f) === path.basename(fig))
      if (known) out.figure = sl.figure_caption ? { path: known, caption: sl.figure_caption } : known
      else { out.figure = `figs/${slugify(fig.replace(/^\[?FIGURE:?\s*/i, '').replace(/\]$/, '').replace(/^.*[\\/]/, '').replace(/\.(png|jpe?g|svg|tiff?|pdf)$/i, ''))}.png`; out.review = [sl.review, `Figure to make: ${fig}`].filter(Boolean).join('. ') }
    }
    if (sl.evidence) out.evidence = sl.evidence
    if (sl.review && !out.review) out.review = sl.review
    out.minutes = Math.max(0, Number(sl.minutes) || 0)
    if (prev?.notes) out.notes = prev.notes
    return out
  })
  if (!slides.length) throw new Error('The storyboard came back empty. Try again with more detail about the talk.')
  return { deck: { title: slides.find(x => x.role === 'title')?.title || plan.title || slides[0].title, template, arc: arc?.id || null, minutes, audience: plan.audience || undefined }, slides }
}

function storyboardTable(spec, { templateName, arcId }) {
  const total = spec.slides.reduce((a, s) => a + (s.minutes || 0), 0)
  const cell = v => String(v ?? '').replace(/\|/g, '/').replace(/\n/g, ' ')
  const rows = spec.slides.map((s, i) => `| ${i + 1} | ${cell(s.role)} | ${cell(s.title)} | ${cell(s.evidence || '')} | ${s.minutes} |`)
  const figs = spec.slides.filter(s => s.review?.includes('Figure to make')).map(s => `- **${s.id}**: ${s.review.match(/Figure to make: (.*)/)[1]}`)
  const ph = spec.slides.flatMap(s => JSON.stringify(s).match(/\[[^\]\[]{2,60}\]/g) || []).filter(x => !x.startsWith('[FIGURE'))
  return `**Storyboard: ${spec.deck.title}**\n\n${templateName ? `Template: ${templateName}. ` : ''}${arcId ? `Shape: ${arcId}. ` : ''}Planned **${+total.toFixed(1)} of ${spec.deck.minutes} minutes**${total > spec.deck.minutes ? ' (over the limit)' : ''}.\n\n| # | Role | Headline | Evidence | Min |\n|---|---|---|---|---|\n${rows.join('\n')}\n\n${figs.length ? `**Figures to make**\n${figs.join('\n')}\n\n` : ''}${ph.length ? `**Placeholders to fill**: ${[...new Set(ph)].join(', ')}\n\n` : ''}Check the order of the results before building: it is the talk's argument. To change anything, describe it in a message (slides mode stays on), or edit deck.yaml and press Build.`
}

function buildSummary(spec, dir, check, build) {
  const d = check?.deck || {}
  const issues = (check?.slides || []).flatMap(s => (s.issues || []).map(i => `- Slide ${s.slide} (${s.id}): ${i}`))
  const warn = (build?.slides || []).flatMap(s => (s.warnings || []).filter(w => !/figure missing/.test(w)).map(w => `- Slide ${s.slide} (${s.id}): ${w}`))
  const ph = (check?.slides || []).filter(s => s.placeholders?.length).map(s => `- Slide ${s.slide}: ${[...new Set(s.placeholders)].join(', ')}`)
  return `**Deck built: ${spec.deck.title}**\n\n${d.slides ?? spec.slides.length} slides, ${d.planned_minutes ?? '?'} of ${d.limit_minutes ?? spec.deck.minutes} planned minutes. Files are in \`${dir}\`.\n\n${ph.length ? `**Open placeholders**\n${ph.join('\n')}\n\n` : ''}${issues.length || warn.length ? `**Checker findings** (estimates; confirm on the slides)\n${[...issues, ...warn].join('\n')}\n\n` : 'The checker found no layout problems.\n\n'}Open review.html for the slide-by-slide review sheet. Changes go into deck.yaml (describe them here, or edit the file) and get rebuilt.`
}

async function buildAndRender(s, dir, spec, { envPath, signal, onActivity }) {
  const specPath = path.join(dir, 'deck.yaml')
  fs.writeFileSync(specPath, JSON.stringify(spec, null, 2), 'utf8')
  const name = slugify(spec.deck.title)
  const pptx = path.join(dir, 'build', `${name}.pptx`)
  onActivity('Building the .pptx with deck-prep')
  await runPy(s, [path.join(skillDir(s), 'scripts', 'build_deck.py'), specPath, '--out', pptx], { cwd: dir, signal })
  onActivity('Rendering the PDF, slide images and review sheet')
  const tdir = listTemplates().find(t => t.slug === spec.deck.template)?.dir
  await runPy(s, [path.join(skillDir(s), 'scripts', 'render.py'), pptx, '--spec', specPath, ...(tdir ? ['--profile', tdir] : [])], { cwd: dir, envPath, signal })
  const b = path.join(dir, 'build')
  const read = f => { try { return JSON.parse(fs.readFileSync(path.join(b, f), 'utf8')) } catch { return null } }
  let thumbs = []
  try { thumbs = fs.readdirSync(path.join(b, 'thumbs')).filter(f => f.endsWith('.png')).sort((x, y) => parseInt(x.match(/\d+/)) - parseInt(y.match(/\d+/))).map(f => path.join(b, 'thumbs', f)) } catch {}
  const files = [pptx, pptx.replace(/\.pptx$/, '.pdf'), path.join(b, 'review.html'), specPath].filter(f => fs.existsSync(f))
  return { pptx, thumbs, files, check: read('check.json'), build: read(`${name}.build.json`) }
}

// deck.yaml may have been edited by hand in YAML, so read it with Python's yaml.
async function readSpec(s, file) {
  const out = await runPy(s, ['-c', 'import json,sys,yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1], encoding="utf-8"))))', file])
  return JSON.parse(out)
}

module.exports = { readSpec, timingPrompt, status, listTemplates, listArcs, addTemplate, storyboardPrompt, notesPrompt, schema, parseJson, toSpec, storyboardTable, buildSummary, buildAndRender, slugify, templatesDir }
