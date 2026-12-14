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
module.exports = { backendEnv, cooldown, classifyBackendError, fallbackTitle }
