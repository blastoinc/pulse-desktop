const { origin } = require('./security')
const { encode } = require('../shared/qrcode')

const createPath = '/api/auth/qr/create'
const statusPath = '/api/auth/qr/status'
const token = value => typeof value === 'string' && /^[A-Za-z0-9._~-]{8,256}$/.test(value) ? value : ''

function qrPayload(coreUrl, mode, value) {
  const core = origin(coreUrl)
  if (!core || !['approve', 'link'].includes(mode) || !token(value)) return
  const query = new URLSearchParams({ v: '1', core, mode, [mode === 'approve' ? 'challenge' : 'code']: value })
  return 'blasto://qr-login?' + query.toString()
}

function stamp(value) {
  if (Number.isFinite(value) && value > 1e12) return value
  if (Number.isFinite(value) && value > 0 && value < 1e10) return Date.now() + value * 1000
  if (typeof value === 'string' && value) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return Date.now() + 120000
}

/** Core returns a link code inside its QR address, not as a field of its own. */
function linkCode(data) {
  try {
    const url = new URL(pick(data, ['qrUri', 'qr_uri']))
    if (url.protocol === 'blasto:') return url.searchParams.get('code') || ''
  } catch {}
  return ''
}

function pick(data, names) {
  for (const name of names) {
    if (typeof data?.[name] === 'string' && data[name]) return data[name]
  }
  return ''
}

function sessionFromApproval(data, workspace, coreUrl) {
  const tokens = data?.tokens && typeof data.tokens === 'object' ? data.tokens : data
  const user = data?.user && typeof data.user === 'object' ? data.user : data
  const access = pick(tokens, ['accessToken', 'access_token', 'access'])
  const refresh = pick(tokens, ['refreshToken', 'refresh_token', 'refresh'])
  const idToken = pick(tokens, ['idToken', 'id_token'])
  if (!access && !refresh) return
  let profile = { email: '', displayName: '', avatarUrl: '', sub: '' }
  if (idToken) {
    try {
      const claims = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString('utf8'))
      profile = {
        email: typeof claims.email === 'string' ? claims.email.trim() : '',
        displayName: typeof claims.name === 'string' ? claims.name.trim() : '',
        avatarUrl: typeof claims.picture === 'string' ? claims.picture.trim() : '',
        sub: typeof claims.sub === 'string' ? claims.sub.trim() : ''
      }
    } catch {}
  }
  if (!profile.sub && access.split('.').length === 3) {
    try {
      const claims = JSON.parse(Buffer.from(access.split('.')[1], 'base64url').toString('utf8'))
      profile = {
        email: profile.email || (typeof claims.email === 'string' ? claims.email.trim() : ''),
        displayName: profile.displayName || (typeof claims.name === 'string' ? claims.name.trim() : ''),
        avatarUrl: profile.avatarUrl || (typeof claims.picture === 'string' ? claims.picture.trim() : ''),
        sub: typeof claims.sub === 'string' ? claims.sub.trim() : ''
      }
    } catch {}
  }
  const expiresIn = Number(tokens.expires_in ?? tokens.expiresIn)
  const email = pick(user, ['email']) || profile.email
  const sub = pick(user, ['sub', 'subject', 'id']) || profile.sub || email
  return {
    workspace, issuer: origin(coreUrl),
    access, refresh: refresh || null, idToken,
    expires: expiresIn > 0 ? Date.now() + expiresIn * 1000 : stamp(tokens.expiresAt ?? tokens.expires_at ?? tokens.expires),
    email,
    displayName: pick(user, ['displayName', 'name']) || profile.displayName,
    avatarUrl: pick(user, ['avatarUrl', 'picture']) || profile.avatarUrl,
    sub,
    sessionCookie: pick(data, ['sessionCookie', 'session_cookie']) || pick(tokens, ['sessionCookie', 'session_cookie'])
  }
}

function createQrClient({ request, coreUrl, accessToken, clientId }) {
  const core = origin(coreUrl)
  if (!core) throw new TypeError('core')

  async function create(mode) {
    if (!['approve', 'link'].includes(mode)) throw new TypeError('mode')
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json' }
    if (mode === 'link' && accessToken) headers.Authorization = 'Bearer ' + accessToken
    const response = await request(core + createPath, { method: 'POST', body: { mode }, headers })
    if (response.status < 200 || response.status >= 300 || !response.data) throw new Error('QR create failed')
    const challengeId = token(pick(response.data, ['challengeId', 'challenge_id', 'challenge']))
    const pollToken = token(pick(response.data, ['pollToken', 'poll_token']))
    const code = token(pick(response.data, ['code', 'linkCode', 'link_code']) || linkCode(response.data))
    const value = mode === 'approve' ? challengeId : code
    const payload = qrPayload(core, mode, value)
    if (!payload || (mode === 'approve' && !pollToken)) throw new Error('QR create failed')
    return {
      mode, coreUrl: core, challengeId, pollToken, code, payload,
      modules: encode(payload),
      expiresAt: stamp(response.data.expiresAt ?? response.data.expires_at ?? response.data.expiresIn ?? response.data.expires_in)
    }
  }

  async function status(challenge) {
    if (!challenge?.challengeId || !challenge.pollToken) throw new TypeError('challenge')
    const url = core + statusPath + '?challengeId=' + encodeURIComponent(challenge.challengeId) +
      // Without its own client, Core issues tokens for another Blasto app, which Pulse then refuses.
      (clientId ? '&clientId=' + encodeURIComponent(clientId) : '')
    const response = await request(url, {
      method: 'GET',
      headers: { Accept: 'application/json', 'X-QR-Poll-Token': challenge.pollToken }
    })
    if (response.status < 200 || response.status >= 300 || !response.data) throw new Error('QR status failed')
    return response.data
  }

  return { create, status, core }
}

function createCoreRequest(net, timeout = 10000) {
  return (url, { method = 'GET', body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const request = net.request({ url, method, redirect: 'manual', credentials: 'omit', cache: 'no-store' })
    const timer = setTimeout(() => request.abort(), timeout)
    const settle = (done, value) => { clearTimeout(timer); done(value) }
    const fail = error => settle(reject, error || new Error('Request ended early'))
    request.on('error', fail)
    request.on('abort', () => fail())
    request.on('redirect', () => fail(new Error('Redirect')))
    request.on('response', response => {
      const chunks = []
      let size = 0
      response.on('error', fail)
      response.on('aborted', () => fail())
      response.on('data', chunk => {
        size += chunk.length
        if (size > 262144) request.abort()
        else chunks.push(chunk)
      })
      response.on('end', () => {
        let data = null
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {}
        settle(resolve, { status: response.statusCode, data })
      })
    })
    for (const [name, value] of Object.entries(headers)) request.setHeader(name, value)
    if (!body) return request.end()
    request.end(JSON.stringify(body))
  })
}

module.exports = { qrPayload, sessionFromApproval, createQrClient, createCoreRequest, createPath, statusPath }
