// Slides mode: gathers the material, plans the deck, builds and reviews it.
const path = require('node:path')
const fs = require('node:fs')
const B = require('./backends')
const S = require('./slides')
const T = require('./localtools')

module.exports = (host) => {
  const { modelInfo, getSettings, autoRouterId, findPdftotext, levelOf, USER, extractText, MAX_FILE_CHARS, failSlot, running, completedChatStatus,
    saveRun, send, notifyCompleted, webOK, effective, loadChat, models, saveChat, slot, finishSlot } = host

  // ---------- slides ----------
  // The model that writes storyboards and notes: Settings > Slides, else the chat's model.
  function deckModelId(fallback) {
    const ok = id => id && !['missing', 'auto'].includes(modelInfo(id).kind)
    const want = B.resolveModelId(getSettings().deckModel || '')
    if (ok(want)) return want
    const fb = B.resolveModelId(fallback || getSettings().defaultModel)
    return ok(fb) ? fb : (autoRouterId() || 'claude-sonnet')
  }
  function deckReviewId() {
    const want = B.resolveModelId(getSettings().deckReviewModel || '')
    if (want && modelInfo(want).vision) return want
    return host.modelCache.find(m => m.kind === 'ollama' && m.vision && !m.hidden)?.id || 'claude-sonnet'
  }
  const popplerDir = () => { const p = findPdftotext(); return p && path.isAbsolute(p) ? path.dirname(p) : '' }

  // Any model, one prompt, text back. Local models get the JSON schema enforced by Ollama.
  async function askModel(modelId, prompt, { schema, images = [], cwd, signal, onText = () => {} } = {}) {
    const info = modelInfo(modelId)
    if (info.kind === 'missing') throw new Error(`The model "${modelId}" isn't available. Pick another in Settings > Slides.`)
    if (info.kind === 'ollama') return B.runOllama({ model: info.model, turns: [{ role: 'user', content: prompt, images }], ctx: Math.max(info.ctx || 0, 32768), think: info.think, format: schema, onText, signal })
    const ask = schema ? `${prompt}\n\nJSON schema to follow:\n${JSON.stringify(schema)}` : prompt
    if (info.kind === 'claude') return B.runClaude({ model: info.model, prompt: images.length ? `${ask}\n\nImages (look at them with the Read tool):\n${images.join('\n')}` : ask, cwd, level: levelOf('safe'), connectors: [], onText, signal })
    return B.runCli({ kind: info.kind, turns: [{ role: 'user', content: ask }], images: info.kind === 'codex' ? images : [], onText, signal, userData: USER() })
  }

  function relevantExcerpt(text, query, maxChars = 28_000) {
    const terms = [...new Set(String(query || '').toLowerCase().match(/[a-z0-9]{3,}/g) || [])]
      .filter(t => !new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'about', 'make', 'build', 'slides', 'lecture', 'create']).has(t))
    const pages = String(text).split('\f')
    const ranked = pages.map((body, i) => {
      const lower = body.toLowerCase()
      const score = terms.reduce((n, term) => n + Math.min(5, lower.split(term).length - 1), 0)
      return { i, body: body.trim(), score }
    }).filter(p => p.body).sort((a, b) => b.score - a.score || a.i - b.i)
    const selected = []
    let chars = 0
    for (const p of ranked) {
      const body = p.body.slice(0, 3500)
      const row = `[Page ${p.i + 1}]\n${body}`
      if (chars + row.length > maxChars) continue
      selected.push({ i: p.i, row }); chars += row.length
      if (selected.length >= 10) break
    }
    return selected.sort((a, b) => a.i - b.i).map(p => p.row).join('\n\n')
  }

  async function deckMaterial(chat, upto, query = '') {
    // Every document and image the user attached in this chat so far.
    const users = chat.messages.slice(0, upto + 1).filter(m => m.role === 'user')
    const docs = users.flatMap(m => (m.files || []).filter(f => !f.image))
    const figures = [...new Set(users.flatMap(m => (m.files || []).filter(f => f.image).map(f => f.path)))]
    const material = (await Promise.all(docs.map(async f => {
      let text = f.text
      if (text == null && f.path) {
        try { text = await extractText(f.path) } catch (e) { text = `[Could not extract this source: ${e.message}]` }
      }
      if (text == null) text = `(source unavailable: ${f.path})`
      if (text.length > MAX_FILE_CHARS) text = relevantExcerpt(text, query)
      return `--- File: ${f.name} ---\n${text}\n--- End of ${f.name} ---`
    }))).join('\n\n')
    return { material, figures }
  }

  async function runDeck(chat, d, ac, job) {
    const started = Date.now()
    try { await job() } catch (e) { if (ac.signal.aborted) { d.stopped = true; if (ac.pauseRequested) d.paused = true } else failSlot(d, e) } finally {
      if (ac.signal.aborted && ac.pauseRequested) d.paused = true
      d.pending = false
      d.seconds = Math.round((Date.now() - started) / 1000)
      running.delete(chat.id)
      chat.status = completedChatStatus(chat)
      saveRun(chat)
      send('chat:changed', { chatId: chat.id })
      notifyCompleted()
    }
  }
  const deckPush = (chat, d) => send('chat:stream', { chatId: chat.id, msgId: d.id, text: d.text, activity: d.activity })

  async function planDeck(chat, d, user, prev, signal) {
    const s = getSettings()
    if (!S.status(s).skill) throw new Error(`The deck-prep skill wasn't found at ${S.status(s).dir}. Set its folder in Settings > Slides.`)
    const o = d.opts
    const arc = S.listArcs(s).find(a => a.id === o.arc) || null
    const tpl = S.listTemplates().find(t => t.slug === o.template)
    if (!tpl) throw new Error('Pick a slide template first (the Slides bar above the message box), or add one from a .pptx or .potx file.')
    const { material, figures } = await deckMaterial(chat, chat.messages.indexOf(user), user.text)
    let supplement = ''
    if (o.webEnrichment && webOK(chat)) {
      const tools = T.makeTools({ root: effective(chat).cwd, level: levelOf(effective(chat).permission), readDoc: extractText, web: true, signal })
      const results = await tools.call('web_search', { query: user.text.replace(/[\r\n]+/g, ' ').slice(0, 240) })
      const urls = [...new Set(results.match(/https?:\/\/[^\s)<>]+/g) || [])].slice(0, 3)
      const pages = []
      for (const url of urls) {
        if (signal.aborted) break
        const text = await tools.call('fetch_url', { url })
        if (!/^Error:/.test(text)) pages.push(`Source URL: ${url}\n${text.slice(0, 7000)}`)
      }
      if (pages.length) supplement = pages.join('\n\n---\n\n')
    }
    const { prompt, roles } = S.storyboardPrompt(s, { request: user.text, material, supplement, figures, template: o.template, arc, minutes: +o.minutes || 12, current: prev?.spec ? { title: prev.spec.deck.title, slides: prev.spec.slides.map(({ notes, ...x }) => x) } : null })
    d.activity.push(`${prev ? 'Revising' : 'Writing'} the storyboard with ${modelInfo(d.modelId).label}`); deckPush(chat, d)
    let chars = 0
    const r = await askModel(d.modelId, prompt, { schema: S.schema(roles), cwd: effective(chat).cwd, signal, onText: t => { if (t.length - chars > 400) { chars = t.length; d.activity[d.activity.length - 1] = `Writing the storyboard (${Math.round(t.length / 1000)}k characters)`; deckPush(chat, d) } } })
    if (r.aborted) { d.stopped = true; return }
    if (r.cost) d.cost = r.cost
    let spec = S.toSpec(S.parseJson(r.text), { template: o.template, arc, minutes: +o.minutes || 12, figures, previous: prev?.spec })
    const total = () => spec.slides.reduce((a, x) => a + (x.minutes || 0), 0)
    if (total() > spec.deck.minutes * 1.1) {
      d.activity.push(`Planned ${+total().toFixed(1)} min for a ${spec.deck.minutes}-min talk; fitting it to time`); deckPush(chat, d)
      const t = await askModel(d.modelId, S.timingPrompt(spec, spec.deck.minutes), { schema: S.schema(roles), cwd: effective(chat).cwd, signal })
      if (t.aborted) { d.stopped = true; return }
      try { spec = S.toSpec(S.parseJson(t.text), { template: o.template, arc, minutes: spec.deck.minutes, figures, previous: spec }) } catch {}
    }
    const dir = o.dir || path.join(effective(chat).cwd, 'Slides', `${S.slugify(spec.deck.title)}-${new Date().toISOString().slice(0, 10)}`)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'deck.yaml'), JSON.stringify(spec, null, 2), 'utf8')
    d.opts = { ...o, dir }
    d.spec = spec
    d.text = S.storyboardTable(spec, { templateName: tpl.name, arcId: arc?.id })
    d.outputs = [path.join(dir, 'deck.yaml')]
  }

  // After approval: notes, then deck-prep builds and renders.
  async function buildDeck({ chatId, msgId: id }) {
    const chat = loadChat(chatId)
    if (!chat) throw new Error('Chat not found')
    if (running.has(chatId)) throw new Error('This chat is still answering')
    await models()
    const d = chat.messages.find(m => m.id === id && m.role === 'deck')
    if (!d?.opts?.dir) throw new Error('That storyboard could not be found')
    // deck.yaml on disk wins, so edits made by hand are kept.
    try { d.spec = await S.readSpec(getSettings(), path.join(d.opts.dir, 'deck.yaml')) } catch (e) { throw new Error(`deck.yaml could not be read: ${e.message}`) }
    Object.assign(d, { pending: true, failed: false, error: undefined, stopped: false, paused: false, stage: 'building', activity: [] })
    chat.status = 'working'
    const ac = running.start(chatId)
    saveChat(chat); send('chat:changed', { chatId })
    const storyboard = d.text
    void runDeck(chat, d, ac, async () => {
      const s = getSettings()
      const user = [...chat.messages.slice(0, chat.messages.indexOf(d))].reverse().find(m => m.role === 'user')
      const { material } = await deckMaterial(chat, chat.messages.indexOf(user), user.text)
      const need = d.spec.slides.filter(sl => !sl.notes)
      if (need.length) {
        d.activity.push(`Writing speaker notes with ${modelInfo(d.modelId).label}`); deckPush(chat, d)
        const r = await askModel(d.modelId, S.notesPrompt({ slides: need }, material), {
          schema: { type: 'object', required: ['notes'], properties: { notes: { type: 'array', items: { type: 'object', required: ['id', 'notes'], properties: { id: { type: 'string' }, notes: { type: 'string' } } } } } },
          cwd: effective(chat).cwd, signal: ac.signal })
        if (r.aborted) { d.stopped = true; return }
        if (r.cost) d.cost = (d.cost || 0) + r.cost
        for (const n of S.parseJson(r.text).notes || []) { const sl = d.spec.slides.find(x => x.id === n.id); if (sl && n.notes) sl.notes = n.notes.trim() }
      }
      const out = await S.buildAndRender(s, d.opts.dir, d.spec, { envPath: popplerDir(), signal: ac.signal, onActivity: a => { d.activity.push(a); deckPush(chat, d) } })
      d.stage = 'built'
      d.thumbs = out.thumbs
      d.outputs = out.files
      d.check = out.check
      d.text = `${S.buildSummary(d.spec, d.opts.dir, out.check, out.build)}\n\n<details><summary>Storyboard</summary>\n\n${storyboard.replace(/^\*\*Storyboard[^\n]*\n\n/, '').replace(/\n\nCheck the order[\s\S]*$/, '')}\n\n</details>`
    })
    return true
  }

  // A local vision model looks at the slide images and lists problems only.
  async function reviewDeck({ chatId, msgId: id }) {
    const chat = loadChat(chatId)
    if (!chat) throw new Error('Chat not found')
    if (running.has(chatId)) throw new Error('This chat is still answering')
    await models()
    const d = chat.messages.find(m => m.id === id && m.role === 'deck')
    if (!d?.thumbs?.length) throw new Error('Build the deck first')
    const rev = slot(deckReviewId(), { role: 'check', checks: d.id })
    chat.messages.splice(chat.messages.indexOf(d) + 1, 0, rev)
    chat.status = 'working'
    const ac = running.start(chatId)
    saveChat(chat); send('chat:changed', { chatId })
    const started = Date.now()
    try {
      const titles = d.spec.slides.map((sl, i) => `${i + 1}. ${sl.title}`).join('\n')
      const prompt = `These are the slides of a research talk, in order (one image per slide). Look at each image and report only visible problems: text that overflows its box or runs into other text, text too small to read from the back of a room, crowded slides, figures that are unreadable or cut off, low contrast, and yellow-highlighted [placeholders] still to fill. Name the slide number for each problem. Don't comment on wording or style. If there are no problems, reply only "Looks good."\n\nSlide titles:\n${titles}`
      const r = await askModel(rev.modelId, prompt, { images: d.thumbs.slice(0, 30), cwd: effective(chat).cwd, signal: ac.signal,
        onText: t => { rev.text = t; send('chat:stream', { chatId, msgId: rev.id, text: t, activity: [] }) } })
      finishSlot(rev, r, started)
    } catch (e) { failSlot(rev, e) } finally {
      rev.pending = false
      rev.seconds = Math.round((Date.now() - started) / 1000)
      running.delete(chatId)
      chat.status = completedChatStatus(chat)
      saveRun(chat)
      send('chat:changed', { chatId })
      notifyCompleted()
    }
    return true
  }

  return { deckModelId, runDeck, planDeck, buildDeck, reviewDeck }
}
