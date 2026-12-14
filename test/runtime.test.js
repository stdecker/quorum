const { test } = require('node:test')
const assert = require('node:assert/strict')
const { backendEnv, cooldown, classifyBackendError, fallbackTitle } = require('../src/runtime')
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
