// Shared by every screen: helpers, icons, app state, and turning model text into safe HTML. Loaded first.
'use strict'
/* global marked, DOMPurify */
window.__errors = []
window.addEventListener('error', e => window.__errors.push(String(e.message)))
window.addEventListener('unhandledrejection', e => window.__errors.push(String(e.reason?.message || e.reason)))
const $ = sel => document.querySelector(sel)
const el = (tag, cls, html) => { const n = document.createElement(tag); if (cls) n.className = cls; if (html !== undefined) n.innerHTML = html; return n }
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const errText = e => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const fileUrl = p => 'file:///' + p.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:')
const baseName = p => p.split(/[\\/]/).pop()
const IMG = /\.(png|jpe?g|gif|webp|bmp|svg)$/i
const ICON = {
  copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2.5"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/><path d="m9 12 2 2 4-4"/></svg>',
  retry: '<svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/></svg>',
  swap: '<svg viewBox="0 0 24 24"><path d="M7 7h13l-4-4M17 17H4l4 4"/></svg>',
  file: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
  image: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/></svg>',
  more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/></svg>',
  send: '<svg viewBox="0 0 24 24"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  stop: '<svg viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/></svg>',
  tick: '<svg viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  caret: '<svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  save: '<svg viewBox="0 0 24 24"><path d="M12 3v12M7 10l5 5 5-5"/><path d="M5 21h14"/></svg>',
  open: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  compare: '<svg viewBox="0 0 24 24"><circle cx="9" cy="10" r="5"/><circle cx="15" cy="10" r="5"/><circle cx="12" cy="15" r="5"/></svg>',
  skill: '<svg viewBox="0 0 24 24"><path d="m12 3 2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z"/></svg>',
  prompt: '<svg viewBox="0 0 24 24"><path d="M4 5h16v11H8l-4 4z"/></svg>',
}
const KIND_COLOR = { auto: 'linear-gradient(135deg, var(--c-local), var(--c-claude))', claude: 'var(--c-claude)', ollama: 'var(--c-local)', gemini: 'var(--c-gemini)', codex: 'var(--c-chatgpt)', missing: 'var(--faint)' }
const KIND_NOTE = { auto: 'Auto: starts on this PC and moves up only when needed. You approve before anything leaves this PC (Settings > Auto model).',
  claude: 'Uses your Claude plan. Your skills, plugins, CLAUDE.md and allowed connectors are on.',
  ollama: 'Free. Runs on this computer and nothing leaves it.',
  gemini: 'Sent to Google through your Gemini account. No Claude credits.',
  codex: 'Sent to OpenAI through your ChatGPT account. No Claude credits.',
}
// Permission levels come from Settings > Permissions as [id, label, description].
const perms = () => (state.settings.permissionLevels || []).map(l => [l.id, l.label, l.description || ''])
const ACCENTS = { teal: '#4fb3a6', blue: '#7da6f0', violet: '#b48ef0', copper: '#d59a6a', rose: '#e08a9b', green: '#8cc56a' }

const state = { models: [], allModels: [], settings: {}, projects: [], chats: [], chat: null, modelId: null, files: [], filter: '',
  status: {}, skills: [], quorumOn: false, quorumSel: [], skill: null, newProjectId: null, slash: null, slidesOn: false, deck: { templates: [], arcs: [] } }
const runningChats = new Set()
const modelById = id => state.allModels.find(m => m.id === id) || { id, label: id || 'Model', kind: 'missing', hint: 'Not available' }
const projectById = id => state.projects.find(p => p.id === id) || null
const permLabel = v => perms().find(p => p[0] === v)?.[1] || perms()[0]?.[1] || 'Safe'
const judgeId = () => state.settings.judgeModel || 'claude-sonnet'
const judgeLabel = () => modelById(judgeId()).label

// ---------- markdown, images, files ----------
marked.setOptions({ gfm: true, breaks: false })
// Models often write symbols as LaTeX ($\rightarrow$, $\pm$, $p < 0.05$). Turn the common ones into plain characters;
// code blocks and inline code are left alone, and $ amounts without LaTeX stay as they are.
const TEX = { rightarrow: '→', Rightarrow: '⇒', leftarrow: '←', Leftarrow: '⇐', leftrightarrow: '↔', to: '→', uparrow: '↑', downarrow: '↓', mapsto: '↦',
  longrightarrow: '⟶', implies: '⇒', iff: '⇔', pm: '±', mp: '∓', times: '×', div: '÷', cdot: '·', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠',
  approx: '≈', sim: '∼', equiv: '≡', propto: '∝', infty: '∞', degree: '°', circ: '°', sqrt: '√', sum: '∑', prod: '∏', int: '∫', partial: '∂', nabla: '∇',
  in: '∈', notin: '∉', subset: '⊂', cup: '∪', cap: '∩', forall: '∀', exists: '∃', neg: '¬', land: '∧', lor: '∨', ldots: '…', dots: '…', cdots: '⋯',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν',
  xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ',
  Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω', checkmark: '✓', star: '★', bullet: '•', prime: '′', '%': '%', '&': '&', '$': '$', ',': ' ', ';': ' ', quad: '  ', ' ': ' ' }
const SUP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '−': '⁻', n: 'ⁿ', i: 'ⁱ', '(': '⁽', ')': '⁾', '=': '⁼' }
const SUB = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', '+': '₊', '-': '₋', '(': '₍', ')': '₎', '=': '₌' }
function texToText(t) {
  let s = t
  for (let i = 0; i < 3; i++) s = s.replace(/\\(?:text|mathrm|mathbf|textbf|mathit|textit|operatorname|mathsf|mbox)\{([^{}]*)\}/g, '$1')
  s = s.replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, (_, a, b) => `${/^\w+$/.test(a) ? a : `(${a})`}/${/^\w+$/.test(b) ? b : `(${b})`}`)
  s = s.replace(/\\sqrt\{([^{}]*)\}/g, '√($1)')
  s = s.replace(/\\([A-Za-z]+|[%&$,; ])/g, (m, c) => TEX[c] ?? m)
  const conv = (body, map, mark) => [...body].every(ch => map[ch]) ? [...body].map(ch => map[ch]).join('') : `${mark}(${body})`
  s = s.replace(/\^\{([^{}]*)\}|\^(\w)/g, (_, a, b) => conv(a ?? b, SUP, '^'))
  s = s.replace(/_\{([^{}]*)\}|_(\d)/g, (_, a, b) => conv(a ?? b, SUB, '_'))
  return s.replace(/[{}]/g, '').replace(/\\left|\\right/g, '')
}
function fixMath(text) {
  return String(text || '').split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/).map((part, i) => {
    if (i % 2) return part
    return part
      .replace(/\$\$([\s\S]+?)\$\$/g, (m, body) => (/[\\^_{}]/.test(body) ? texToText(body.trim()) : m))
      .replace(/\\\(([\s\S]+?)\\\)/g, (_, body) => texToText(body))
      .replace(/\$([^$\n]{1,200}?)\$/g, (m, body) => (/\\[A-Za-z]|[\^_]\{?|^[A-Za-z]$|[<>=]/.test(body) && !/^\s|\s$/.test(body) ? texToText(body) : m))
      .replace(/\\(rightarrow|leftarrow|Rightarrow|leftrightarrow|to|pm|times|leq|geq|le|ge|approx|neq|mu|alpha|beta|degree)\b/g, (m, c) => TEX[c] ?? m)
  }).join('')
}
function md(text) {
  const html = DOMPurify.sanitize(marked.parse(fixMath(text)), { USE_PROFILES: { html: true }, ALLOWED_URI_REGEXP: /^(?:https?|file|data|mailto):|^[A-Za-z]:[\\/]/i })
  const box = el('div', 'body', html)
  box.querySelectorAll('pre').forEach(pre => {
    const b = el('button', 'copy-code', 'Copy')
    b.onclick = () => { navigator.clipboard.writeText(pre.querySelector('code')?.innerText ?? pre.innerText); b.textContent = 'Copied'; setTimeout(() => (b.textContent = 'Copy'), 1200) }
    pre.appendChild(b)
  })
  box.querySelectorAll('img').forEach(img => {
    const src = img.getAttribute('src') || ''
    if (/^[A-Za-z]:[\\/]/.test(src)) img.src = fileUrl(src)
    img.onerror = () => img.remove()
    img.onclick = () => lightbox(img.src)
  })
  box.querySelectorAll('a[href]').forEach(a => a.addEventListener('click', e => {
    e.preventDefault()
    const h = a.getAttribute('href')
    if (/^[A-Za-z]:[\\/]/.test(h)) window.hub.openFile(h)
    else if (/^file:/.test(h)) window.hub.openFile(decodeURIComponent(h.replace(/^file:\/\/\/?/, '')).replace(/\//g, '\\'))
    else window.hub.openExternal(a.href)
  }))
  return box
}
// Files an answer produced: ones Claude wrote, plus image paths it mentions. Images get a preview.
function outputsBlock(slot) {
  const mentioned = [...(slot.text || '').matchAll(/[A-Za-z]:\\[^\s"'`<>|*?]+?\.(?:png|jpe?g|gif|webp|svg)/gi)].map(m => m[0])
  const files = [...new Set([...(slot.outputs || []), ...mentioned])]
  if (!files.length) return null
  const wrap = el('div', 'outputs')
  const imgs = files.filter(f => IMG.test(f))
  if (imgs.length) {
    const g = el('div', 'gallery')
    for (const f of imgs) {
      const fig = el('figure', '')
      const img = el('img'); img.src = fileUrl(f); img.alt = baseName(f); img.loading = 'lazy'
      img.onerror = () => fig.remove(); img.onclick = () => lightbox(img.src)
      fig.append(img, el('figcaption', '', esc(baseName(f))))
      g.appendChild(fig)
    }
    wrap.appendChild(g)
  }
  const chips = el('div', 'out-files')
  for (const f of files.filter(f => !IMG.test(f) || (slot.outputs || []).includes(f))) {
    const c = el('span', 'file-chip out', `${IMG.test(f) ? ICON.image : ICON.file}<span title="${esc(f)}">${esc(baseName(f))}</span>`)
    const wb = el('button', '', ICON.edit); wb.title = 'Open in Split-Pane Workbench'; wb.onclick = () => openInWorkbench(f)
    const o = el('button', '', ICON.open); o.title = 'Open'; o.onclick = () => window.hub.openFile(f)
    const r = el('button', '', ICON.folder); r.title = 'Show in folder'; r.onclick = () => window.hub.revealFile(f)
    c.append(wb, o, r); chips.appendChild(c)
  }
  if (chips.children.length) wrap.appendChild(chips)
  return wrap
}
function lightbox(src) { $('#lightboxImg').src = src; $('#lightbox').classList.add('on') }
function toast(text, ms = 2600) { const t = $('#toast'); t.textContent = text; t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), ms) }
function when(ts) {
  const d = new Date(ts), now = new Date()
  const days = Math.floor((new Date(now.toDateString()) - new Date(d.toDateString())) / 864e5)
  return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? 'Previous 7 days' : days < 30 ? 'Previous 30 days' : 'Older'
}
const money = v => (v >= 1 ? `$${v.toFixed(2)}` : `$${v.toFixed(3)}`)
