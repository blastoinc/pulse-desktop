const { createHash, randomBytes } = require('node:crypto')
const { parse, origin, within, coreRoute } = require('./security')
const { callback, lifetime, startLoopbackAuth } = require('./auth')

const loginPath = '/api/auth/sso/login'
// Pulse answers /api/auth/me with a plain 401 while signed out, so the session path is checked as well.
const statusPaths = ['/api/auth/me', '/api/auth/session']
const random = () => randomBytes(32).toString('base64url')
const text = value => typeof value === 'string' && /^[!-~]{1,16384}$/.test(value)

/** Requests without cookies that report redirects instead of following them. Passing fields sends a form POST. */
function createRequest(net, timeout = 10000) {
  return (url, fields) => new Promise((resolve, reject) => {
    const request = net.request({
      url, method: fields ? 'POST' : 'GET', redirect: 'manual', credentials: 'omit', cache: 'no-store'
    })
    const timer = setTimeout(() => request.abort(), timeout)
    const settle = (done, value) => { clearTimeout(timer); done(value) }
    const fail = error => settle(reject, error || new Error('Request ended early'))
    request.on('error', fail)
    request.on('abort', () => fail())
    request.on('redirect', (status, method, location) => settle(resolve, { status, location, data: null }))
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
        settle(resolve, { status: response.statusCode, location: null, data })
      })
    })
    request.setHeader('Accept', 'application/json')
    if (!fields) return request.end()
    request.setHeader('Content-Type', 'application/x-www-form-urlencoded')
    request.end(new URLSearchParams(fields).toString())
  })
}

/** The Core behind a workspace, or null when it does not use Core. Throws when Core cannot be confirmed. */
async function discoverCore(workspace, request, pinned = null) {
  let status
  for (const path of statusPaths) {
    const response = await request(workspace + path)
    if (![200, 401, 404].includes(response.status)) throw new Error('Workspace unavailable')
    if (typeof response.data?.sso_enabled === 'boolean') {
      status = response.data
      break
    }
  }
  if (!status?.sso_enabled) return null
  if (status.sso_login_url !== loginPath) throw new Error('Unexpected Core sign-in URL')
  let issuer = pinned
  if (!issuer) {
    const target = parse((await request(workspace + loginPath)).location)
    issuer = target?.pathname === '/authorize' ? origin(target.origin) : null
    if (!issuer) throw new Error('Invalid Core redirect')
  }
  const { data } = await request(issuer + '/.well-known/openid-configuration')
  const methods = data?.code_challenge_methods_supported
  if (data?.issuer !== issuer || (methods && !methods.includes('S256')) ||
      !within(data.authorization_endpoint, issuer) || !within(data.token_endpoint, issuer)) {
    throw new Error('Invalid Core configuration')
  }
  return {
    issuer, authorizeUrl: data.authorization_endpoint, tokenUrl: data.token_endpoint,
    logoutUrl: within(data.end_session_endpoint, issuer) ? data.end_session_endpoint : null
  }
}

function pkce(verifier = random()) {
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

// The ID token comes straight from the token endpoint over TLS, which OpenID Connect Core 3.1.3.7 accepts
// in place of a signature check. The workspace verifies the access token with Core itself.
function idClaims(token, { issuer, clientId, nonce, sub }) {
  const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))
  if (claims.iss !== issuer || ![claims.aud].flat().includes(clientId) || (claims.azp && claims.azp !== clientId) ||
      !text(claims.sub) || (sub && claims.sub !== sub) || (nonce && claims.nonce !== nonce) ||
      !(claims.exp > Date.now() / 1000 - 300)) throw new Error('Invalid Core ID token')
  return claims
}

function profileFromClaims(claims = {}) {
  const email = typeof claims.email === 'string' ? claims.email.trim() : ''
  const displayName = typeof claims.name === 'string' ? claims.name.trim() : ''
  const avatarUrl = typeof claims.picture === 'string' ? claims.picture.trim() : ''
  const sub = typeof claims.sub === 'string' ? claims.sub.trim() : ''
  return { email, displayName, avatarUrl, sub }
}

/** The client that owns these tokens. Core refuses to renew them for any other Blasto app. */
function tokenClient(saved, fallback) {
  if (text(saved?.clientId)) return saved.clientId
  for (const token of [saved?.tokens?.idToken, saved?.tokens?.accessToken]) {
    try {
      const { azp, aud } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))
      const client = azp ?? [aud].flat()[0]
      if (text(client)) return client
    } catch {}
  }
  return fallback
}

/** Trades a code or refresh token for a session. An error with refused set means that Core ended the grant. */
async function exchange(request, grant, fields) {
  const { status, data } = await request(grant.tokenUrl, { client_id: grant.clientId, ...fields })
  if (status !== 200) {
    throw Object.assign(new Error('Core refused the token request'), { refused: data?.error === 'invalid_grant' })
  }
  if (!text(data?.access_token) || !text(data.id_token) || !/^bearer$/i.test(data.token_type)) {
    throw new Error('Invalid Core token response')
  }
  const claims = idClaims(data.id_token, grant)
  const { workspace, issuer, clientId, tokenUrl, logoutUrl } = grant
  const profile = profileFromClaims(claims)
  // A renewed ID token may leave out details that sign-in already returned.
  for (const name of ['email', 'displayName', 'avatarUrl']) profile[name] ||= grant[name] || ''
  return {
    workspace, issuer, clientId, tokenUrl, logoutUrl, sub: claims.sub,
    access: data.access_token, idToken: data.id_token,
    refresh: text(data.refresh_token) ? data.refresh_token : grant.refresh ?? null,
    expires: Date.now() + (data.expires_in > 0 ? data.expires_in : 300) * 1000,
    ...profile
  }
}

// workspace returns null while the app must not use it. sessionChanged reports each new session with a reason:
// signedIn, renewed, restored, ended (Core or the person ended it) or left (this app moved on without ending it).
// newer returns tokens that another Blasto app saved for this session after the current ones, undefined while there are
// none, or null once the account is no longer saved. patience is how long a refused renewal waits for them.
// keep saves tokens that Core renewed for a session after the person switched away from it.
function ssoManager({
  workspace, settings, locale, request, open, vault, changed, done,
  accountChanged = () => {}, sessionChanged = () => {}, newer = () => null, keep = () => {}, patience = 4000
}) {
  let found, flow
  let session = vault.read()
  if (!validSession(session)) session = null

  const known = () => found && found.workspace === workspace() ? found : null
  // A workspace that stopped using Core must see its own sign-in, not a Core token.
  const current = () => session && session.workspace === workspace() && known()?.core !== null ? session : null

  // Core accepts each refresh token once, so its renewal is shared even when the person leaves the account and returns.
  const renewals = new Map()
  const grantOf = value => value.refresh || value
  const isOpen = value => !!session && grantOf(session) === grantOf(value)

  function save(next, reason) {
    const previous = session
    if (previous?.sub !== next?.sub) accountChanged()
    session = next
    vault.save(next)
    sessionChanged(next, reason, previous)
  }
  function cancel() {
    flow?.close()
    flow = null
  }
  function forget() {
    cancel()
    if (session) save(null, 'left')
  }

  /** Looks up Core once per workspace, or again for a new sign-in. A failed lookup throws and keeps the last result. */
  async function find(again = false) {
    const target = workspace()
    if (!target) return null
    if (!again && known()) return found.core
    const core = await discoverCore(target, request, settings().coreOrigin)
    if (workspace() !== target) return null
    found = { workspace: target, core }
    changed()
    return core
  }

  async function finish(grant, fields) {
    // Holds the place of the finished flow, so a sign-out or a new sign-in discards the result.
    const pending = flow = { close() {} }
    let next = null
    try { next = await exchange(request, grant, fields) } catch {}
    if (flow !== pending) return
    flow = null
    if (grant.workspace !== workspace()) return
    if (next) save(next, 'signedIn')
    done(!!next)
  }

  /** True once the browser opened, false if Core cannot be used this way, null if replaced or not valid. */
  async function signIn(transport = 'loopback') {
    const target = workspace()
    if (!target || !['loopback', 'protocol'].includes(transport)) return null
    cancel()
    const attempt = flow = { transport, close() {} }
    const state = random(), nonce = random()
    const { verifier, challenge } = pkce()
    try {
      const core = await find(true)
      if (flow !== attempt) return null
      if (!core) throw new Error('Core sign-in is not available')
      const grant = { ...core, workspace: target, clientId: settings().ssoClientId, nonce }
      let redirectUri = callback, close = () => {}
      attempt.complete = data => {
        if (flow !== attempt || !data.code || data.state !== state || workspace() !== target) return false
        clearTimeout(attempt.timer)
        finish(grant, {
          grant_type: 'authorization_code', code: data.code, redirect_uri: redirectUri, code_verifier: verifier
        })
        return true
      }
      if (transport === 'loopback') {
        const listener = await startLoopbackAuth({ state, locale, onCallback: attempt.complete, codeOnly: true })
        redirectUri = listener.redirectUri
        close = listener.close
      }
      attempt.close = () => { clearTimeout(attempt.timer); close() }
      if (flow !== attempt) {
        attempt.close()
        return null
      }
      const url = new URL(core.authorizeUrl)
      for (const [name, value] of Object.entries({
        response_type: 'code', client_id: grant.clientId, redirect_uri: redirectUri,
        scope: 'openid profile email offline_access', state, nonce,
        code_challenge: challenge, code_challenge_method: 'S256', surface: 'desktop'
      })) url.searchParams.set(name, value)
      // Core only redirects back to a registered client. Without one the browser would stop at an error page.
      const probe = await request(url.href + '&prompt=none')
      if (flow !== attempt) return null
      if (!probe.location?.startsWith(redirectUri + '?')) throw new Error('Core does not know this client')
      attempt.timer = setTimeout(() => { if (flow === attempt) cancel() }, lifetime)
      attempt.timer.unref()
      await open(url.href)
      return true
    } catch {
      if (flow !== attempt) return null
      cancel()
      return false
    }
  }

  /** Uses tokens that another Blasto app already renewed. Core accepts each refresh token only once. */
  function takeNewer(active) {
    const tokens = newer(active)
    if (!tokens) return
    session = { ...active, ...tokens }
    // A renewal that is already running continues with these tokens, so callers must keep sharing it.
    if (renewals.has(grantOf(active))) renewals.set(grantOf(session), renewals.get(grantOf(active)))
    vault.save(session)
    return session
  }

  /**
   * Core refuses a refresh token that another Blasto app used a moment earlier. That app may still be saving its new
   * tokens, so wait for them before treating the session as ended.
   */
  async function awaitNewer(active) {
    for (let left = patience; isOpen(active); left -= 200) {
      const renewed = takeNewer(active)
      if (renewed) return renewed
      if (left <= 0 || newer(active) === null) return
      await new Promise(resolve => setTimeout(resolve, 200))
    }
  }

  async function refresh(active) {
    active = takeNewer(active) || active
    if (text(active.access) && Date.now() < active.expires - 30000) return active.access
    let next
    try {
      if (!active.refresh) throw Object.assign(new Error('No refresh token'), { refused: true })
      next = await exchange(request, active, { grant_type: 'refresh_token', refresh_token: active.refresh })
    } catch (error) {
      if (!isOpen(active)) return null
      const renewed = error.refused && await awaitNewer(active)
      if (!renewed && !isOpen(active)) return null
      if (renewed) return Date.now() < renewed.expires ? renewed.access : refresh(renewed)
      // Core ended the session, for example because the person signed out in another Blasto app.
      if (error.refused) save(null, 'ended')
      return !error.refused && Date.now() < active.expires ? active.access : null
    }
    if (!isOpen(active)) {
      // Core has already replaced the old tokens, so the account that was open keeps the new ones.
      keep(next, active.refresh)
      return null
    }
    save(next, 'renewed')
    return next.access
  }
  /** The access token for the current workspace, or a promise of it while Core renews it. */
  function token() {
    const active = current()
    if (!active) return null
    if (Date.now() < active.expires - 30000) return active.access
    // Core accepts each refresh token once, so requests share one renewal.
    const key = grantOf(active)
    if (!renewals.has(key)) {
      const renewal = {}
      renewals.set(key, renewal)
      renewal.promise = refresh(active).finally(() => {
        for (const [name, running] of renewals) if (running === renewal) renewals.delete(name)
      })
    }
    return renewals.get(key).promise
  }

  /** Ends a Core session with one of its own tokens. False means that Core did not confirm it. */
  async function revoke(coreUrl, token) {
    if (!origin(coreUrl) || !text(token)) return false
    try {
      const { status } = await request(origin(coreUrl) + '/revoke', { token })
      return status >= 200 && status < 300
    } catch { return false }
  }

  /** Ends the Core session of a saved account that is not signed in here. */
  const endSession = account => revoke(account?.coreUrl, account?.tokens?.accessToken || account?.tokens?.refreshToken)

  /** Ends the Core session for every Blasto app. False means that Core did not confirm it. */
  async function signOut() {
    const active = session && session.workspace === workspace() ? session : null
    cancel()
    if (session) save(null, active ? 'ended' : 'left')
    if (!active) return true
    // QR sign-in returns no ID token, and Core ignores a sign-out page visit that does not name the session.
    if (!text(active.idToken)) return revoke(active.issuer, active.access || active.refresh)
    if (!active.logoutUrl) return false
    try {
      const { status } = await request(active.logoutUrl, { client_id: active.clientId, id_token_hint: active.idToken })
      return status >= 200 && status < 400
    } catch { return false }
  }

  function snapshot() {
    return current() ? { ...session } : null
  }

  /** Accepts tokens from an approved QR challenge, unless wanted turns false while Core answers. */
  async function accept(input, wanted = () => true) {
    if (!input || input.workspace !== workspace()) return false
    const core = await find(true)
    if (!core || !wanted()) return false
    const next = {
      workspace: input.workspace,
      issuer: core.issuer,
      clientId: settings().ssoClientId,
      tokenUrl: core.tokenUrl,
      logoutUrl: core.logoutUrl,
      sub: input.sub || input.email || '',
      access: input.access || '',
      refresh: input.refresh || null,
      idToken: input.idToken || '',
      expires: Number(input.expires) || 0,
      email: input.email || '',
      displayName: input.displayName || '',
      avatarUrl: input.avatarUrl || ''
    }
    if (!validSession(next)) return false
    // A browser sign-in that is still open must not replace this one later.
    cancel()
    save(next, 'signedIn')
    if (!text(next.access) || Date.now() >= next.expires - 30000) await token()
    return !!current()
  }

  /** Restores a shared-account session for the current workspace, unless wanted turns false while Core answers. */
  async function adopt(account, wanted = () => true) {
    if (!account || account.baseUrl !== workspace()) return false
    const core = await find(true)
    if (!core || !wanted()) return false
    const next = {
      workspace: account.baseUrl,
      issuer: core.issuer,
      clientId: tokenClient(account, settings().ssoClientId),
      tokenUrl: core.tokenUrl,
      logoutUrl: core.logoutUrl,
      sub: account.subject || account.email || '',
      access: account.tokens?.accessToken || '',
      refresh: account.tokens?.refreshToken || null,
      idToken: account.tokens?.idToken || '',
      expires: Number(account.tokens?.expiresAt) || 0,
      email: account.email || '',
      displayName: account.displayName || '',
      avatarUrl: account.avatarUrl || ''
    }
    if (!text(next.access) && !text(next.refresh)) return false
    if (!text(next.sub)) next.sub = account.email || 'shared'
    save(next, 'restored')
    if (!text(next.access) || Date.now() >= next.expires - 30000) await token()
    return !!current()
  }

  return {
    find, signIn, signOut, endSession, token, forget, cancel, snapshot, adopt, accept,
    enabled: () => !!known()?.core,
    allows: url => coreRoute(url, known()?.core?.issuer),
    receive: data => !!data && flow?.transport === 'protocol' && !!flow.complete?.(data)
  }
}

function validSession(session) {
  return ['workspace', 'issuer', 'clientId', 'tokenUrl', 'sub'].every(key => text(session?.[key])) &&
    (text(session.access) || text(session.refresh)) && Number.isFinite(session.expires)
}

module.exports = { loginPath, createRequest, discoverCore, pkce, idClaims, profileFromClaims, tokenClient, ssoManager }
