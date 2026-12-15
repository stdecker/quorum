const { test } = require('node:test')
const assert = require('node:assert/strict')
const { backendEnv, cooldown, classifyBackendError, fallbackTitle, shouldDisableHardwareAcceleration, normalizeWindowBounds } = require('../src/runtime')
test('Conda certificate isolation does not mutate parent or remove unrelated CA', () => {
  const env = { SSL_CERT_FILE: 'C:\\Users\\me\\anaconda3\\Library\\ssl\\cacert.pem', SSL_CERT_DIR: '/company/certs', PATH: 'test' }
  assert.deepEqual(backendEnv(env), { SSL_CERT_DIR: '/company/certs', PATH: 'test' })
  assert.ok(env.SSL_CERT_FILE)
})
test('provider cooldown and title fallback', () => {
  assert.equal(cooldown('weekly limit'), 1800000)
  assert.equal(cooldown('workspace routing discovery failed'), 300000)
  assert.equal(cooldown('Please retry after 42 seconds'), 42000)
  assert.equal(cooldown('reset in 1h 2m 3s'), 3723000)
  assert.equal(cooldown('invalid input'), 0)
  assert.equal(classifyBackendError('HTTP 401 authentication required'), 'authentication')
  assert.equal(classifyBackendError('HTTP 429 rate limit'), 'rate_limit')
  assert.equal(classifyBackendError('ECONNRESET'), 'connectivity')
  assert.equal(fallbackTitle('  Renal   physiology  '), 'Renal physiology')
})
test('Windows defaults to software rendering unless opted in, and normalizes legacy maximized bounds', () => {
  assert.equal(shouldDisableHardwareAcceleration({}, { platform: 'win32', env: {} }), true)
  assert.equal(shouldDisableHardwareAcceleration({ hardwareAcceleration: true }, { platform: 'win32', env: {} }), false)
  assert.equal(shouldDisableHardwareAcceleration({}, { platform: 'win32', env: { QUORUM_GPU: '1' } }), false)
  assert.equal(shouldDisableHardwareAcceleration({}, { platform: 'darwin', env: {} }), false)

  const displays = [{ workArea: { x: 0, y: 0, width: 1920, height: 1032 } }]
  const legacyMax = normalizeWindowBounds({ x: -8, y: -8, width: 1920, height: 1032 }, displays)
  assert.equal(legacyMax.maximized, true)
  assert.ok(legacyMax.width <= 1920 && legacyMax.height <= 1032)

  const offscreen = normalizeWindowBounds({ x: 4000, y: 200, width: 1200, height: 800 }, displays)
  assert.equal(offscreen.x, undefined)
  assert.equal(offscreen.width, 1200)
})
