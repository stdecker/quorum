// Isolate only Conda-owned certificate overrides, not custom enterprise CA settings.
function backendEnv(source = process.env, overrides = {}) {
  const env = { ...source, ...overrides }
  for (const key of Object.keys(env)) {
    if (/^SSL_CERT_(FILE|DIR)$/i.test(key) && /(?:anaconda|miniconda|miniforge|mambaforge)[^\\/]*[\\/]/i.test(env[key] || '')) delete env[key]
  }
  return env
}
function cooldown(message) {
  const text = String(message || '')
  const retry = text.match(/retry[- ]after\s*[:=]?\s*(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?/i)
  if (retry) return Math.max(1000, Math.ceil(Number(retry[1]) * 1000))
  const resetAt = text.match(/(?:reset|retry|try again)(?: at| after)?\s+(20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)/i)
  if (resetAt) return Math.max(0, Date.parse(resetAt[1]) - Date.now())
  const duration = text.match(/(?:reset|retry|try again)(?: in| after)?\s*(?:(\d+)\s*h(?:ours?)?\s*)?(?:(\d+)\s*m(?:in(?:utes?)?)?\s*)?(?:(\d+)\s*s(?:ec(?:onds?)?)?\s*)/i)
  if (duration && (duration[1] || duration[2] || duration[3])) return Math.max(1000, ((+duration[1] || 0) * 3600 + (+duration[2] || 0) * 60 + (+duration[3] || 0)) * 1000)
  if (/weekly limit|usage limit|rate.limit|too many requests|\b429\b/i.test(text)) return 30 * 60_000
  if (/routing discovery failed|connection failed|error sending request|ECONNRESET|ETIMEDOUT/i.test(text)) return 5 * 60_000
  return 0
}
function classifyBackendError(message) {
  const text = String(message || '')
  if (/401|403|unauthori[sz]ed|authentication|sign in|log in|credential/i.test(text)) return 'authentication'
  if (/429|rate.limit|too many requests|usage limit|weekly limit/i.test(text)) return 'rate_limit'
  if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|could not reach|connection failed|ENOTFOUND/i.test(text)) return 'connectivity'
  if (/context length|too many tokens|context window/i.test(text)) return 'context'
  return 'provider_error'
}
function fallbackTitle(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().split(' ').slice(0, 7).join(' ').slice(0, 60) || 'New chat'
}
function shouldDisableHardwareAcceleration(settings = {}, { platform = process.platform, env = process.env } = {}) {
  if (env?.QUORUM_GPU === '1') return false
  if (env?.QUORUM_GPU === '0') return true
  if (typeof settings?.hardwareAcceleration === 'boolean') return !settings.hardwareAcceleration
  return platform === 'win32'
}
function normalizeWindowBounds(saved, displays = []) {
  const fallback = { width: 1280, height: 860, maximized: false }
  if (!saved || typeof saved !== 'object') return fallback
  const width = Math.max(760, Math.round(Number(saved.width) || 1280))
  const height = Math.max(520, Math.round(Number(saved.height) || 860))
  const hasPos = Number.isFinite(saved.x) && Number.isFinite(saved.y)
  const areas = (displays || []).map(d => d?.workArea || d?.bounds).filter(a => a && a.width > 0 && a.height > 0)
  let maximized = !!saved.maximized
  if (!areas.length) {
    if (!hasPos || saved.x <= -4 || saved.y <= -4) return { width, height, maximized: maximized || (hasPos && saved.x <= -4 && saved.y <= -4) }
    return { x: Math.round(saved.x), y: Math.round(saved.y), width, height, maximized }
  }
  const primary = areas[0]
  const matching = hasPos
    ? areas.find(a => saved.x + width > a.x + 60 && saved.x < a.x + a.width - 60 && saved.y + height > a.y + 40 && saved.y < a.y + a.height - 40)
    : primary
  const target = matching || primary
  // Legacy maximized Windows bounds often had x=-8, y=-8 with full workArea dimensions.
  if (!maximized && hasPos && saved.x <= target.x - 4 && saved.y <= target.y - 4 && width >= target.width - 16 && height >= target.height - 16) {
    return { width: Math.min(1280, target.width), height: Math.min(860, target.height), maximized: true }
  }
  const clampedW = Math.min(width, target.width)
  const clampedH = Math.min(height, target.height)
  if (!hasPos || !matching) return { width: clampedW, height: clampedH, maximized }
  const x = Math.min(Math.max(Math.round(saved.x), target.x), target.x + Math.max(0, target.width - clampedW))
  const y = Math.min(Math.max(Math.round(saved.y), target.y), target.y + Math.max(0, target.height - clampedH))
  return { x, y, width: clampedW, height: clampedH, maximized }
}
module.exports = { backendEnv, cooldown, classifyBackendError, fallbackTitle, shouldDisableHardwareAcceleration, normalizeWindowBounds }
