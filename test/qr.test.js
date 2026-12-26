const test = require('node:test')
const assert = require('node:assert/strict')
const { encode } = require('../src/shared/qrcode')
const { qrPayload, sessionFromApproval, createQrClient } = require('../src/main/qr')

test('QR payloads follow the canonical v=1 approve and link URLs', () => {
  assert.equal(
    qrPayload('https://core.team.example', 'approve', 'challenge-1'),
    'blasto://qr-login?v=1&core=https%3A%2F%2Fcore.team.example&mode=approve&challenge=challenge-1'
  )
  assert.equal(
    qrPayload('https://core.team.example', 'link', 'link-code-1'),
    'blasto://qr-login?v=1&core=https%3A%2F%2Fcore.team.example&mode=link&code=link-code-1'
  )
  assert.equal(qrPayload('http://core.team.example', 'approve', 'challenge-1'), undefined)
  assert.equal(qrPayload('https://core.team.example', 'approve', 'short'), undefined)
})

test('QR matrices keep finder patterns and encode the login payload', () => {
  const payload = qrPayload('https://core.team.example', 'approve', 'challenge-1')
  const modules = encode(payload)
  assert.equal(modules.length, modules[0].length)
  assert.ok(modules.length >= 21)
  for (const [x, y] of [[0, 0], [modules.length - 7, 0], [0, modules.length - 7]]) {
    assert.equal(modules[y][x], true)
    assert.equal(modules[y + 1][x + 1], false)
    assert.equal(modules[y + 3][x + 3], true)
  }
  const long = qrPayload('https://core.customer-self-hosted.example', 'approve', 'challenge-identifier-01')
  const large = encode(long)
  assert.ok(large.length >= 45)
  const bits = 0x07c94
  for (let i = 0; i < 18; i++) {
    const bit = ((bits >>> i) & 1) === 1
    const row = Math.floor(i / 3)
    const col = i % 3
    if (large.length === 45) {
      assert.equal(large[45 - 11 + col][row], bit)
      assert.equal(large[row][45 - 11 + col], bit)
    }
  }
})

test('approve mode creates a challenge, polls with the poll token and reads approved tokens', async () => {
  const calls = []
  const client = createQrClient({
    coreUrl: 'https://core.team.example',
    request: async (url, options) => {
      calls.push({ url, options })
      if (url.endsWith('/api/auth/qr/create')) {
        assert.deepEqual(options.body, { mode: 'approve' })
        return { status: 200, data: { challengeId: 'challenge-1', pollToken: 'poll-token-1', expiresIn: 90 } }
      }
      assert.match(url, /\/api\/auth\/qr\/status\?challengeId=challenge-1$/)
      assert.equal(options.headers['X-QR-Poll-Token'], 'poll-token-1')
      return {
        status: 200,
        data: {
          status: 'approved',
          access_token: 'access-token',
          refresh_token: 'refresh-token',
          expires_in: 300,
          email: 'chris@example.org',
          sub: 'user-1'
        }
      }
    }
  })
  const challenge = await client.create('approve')
  assert.equal(challenge.payload, qrPayload('https://core.team.example', 'approve', 'challenge-1'))
  assert.ok(challenge.modules.length >= 21)
  const approved = await client.status(challenge)
  const session = sessionFromApproval(approved, 'https://pulse.team.example', 'https://core.team.example')
  assert.equal(session.access, 'access-token')
  assert.equal(session.refresh, 'refresh-token')
  assert.equal(session.email, 'chris@example.org')
  assert.equal(session.sub, 'user-1')
  assert.equal(calls.length, 2)
})

test('link mode creates a device code and sends the current access token', async () => {
  const client = createQrClient({
    coreUrl: 'https://core.team.example',
    accessToken: 'access-token',
    request: async (url, options) => {
      assert.equal(url, 'https://core.team.example/api/auth/qr/create')
      assert.deepEqual(options.body, { mode: 'link' })
      assert.equal(options.headers.Authorization, 'Bearer access-token')
      return { status: 200, data: { code: 'link-code-1', expiresAt: Date.now() + 60000 } }
    }
  })
  const challenge = await client.create('link')
  assert.equal(challenge.payload, qrPayload('https://core.team.example', 'link', 'link-code-1'))
})
