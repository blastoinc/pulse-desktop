const preferences = {
  contextIsolation: true, nodeIntegration: false, sandbox: true,
  webSecurity: true, spellcheck: true, webviewTag: false
}

function parse(value) {
  if (typeof value !== 'string' || /[\x00-\x20\\]/.test(value)) return
  try {
    const url = new URL(value)
    if (!url.username && !url.password) return url
  } catch {}
}

function origin(value) {
  const url = parse(value)
  if (url?.protocol === 'https:' && url.href === url.origin + '/') return url.origin
}

/** HTTPS origins, plus explicit HTTP localhost and 127.0.0.1 for self-hosted login. */
function loginOrigin(value) {
  const https = origin(value)
  if (https) return https
  const url = parse(value)
  if (url?.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname) &&
      url.href === url.origin + '/' && url.port !== '0') return url.origin
}

/** Bare hostnames become HTTPS. Explicit schemes are kept and then validated. */
function normalizeBlastoUrl(value) {
  if (typeof value !== 'string') return
  let text = value.trim()
  if (!text || text.length > 2048) return
  // A name followed by digits is a host and its port, such as team.example:8443.
  if (!/^[a-z][a-z0-9+.-]*:(?!\d+(?:\/|$))/i.test(text)) text = 'https://' + text.replace(/^\/\//, '')
  try {
    const url = new URL(text)
    if (url.username || url.password || url.search || url.hash) return
    if (url.pathname && url.pathname !== '/') return
    return loginOrigin(url.origin)
  } catch {}
}

function switchOrigin(value, local = process.env.BLASTO_LOCAL_MODE === 'true') {
  if (typeof value !== 'string' || value.length > 2048 ||
      !/^(?:https:\/\/(?:[a-zA-Z0-9.-]+|\[[\da-fA-F:.]+\])|http:\/\/(?:localhost|127\.0\.0\.1))(?::\d+)?\/?$/.test(value)) return
  const url = parse(value)
  if (!url || url.port === '0' || (url.protocol === 'http:' && !local)) return
  const host = url.hostname
  if (!host.startsWith('[') && host.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return
  if (/(^|\.)(?:example\.(?:com|org|net)|invalid|placeholder|changeme|your-domain|yourdomain|undefined|null)(\.|$)/.test(host) ||
      ['example', '0.0.0.0', '[::]'].includes(host)) return
  return url.origin
}

function workspaceOrigin(value) {
  return loginOrigin(value) || switchOrigin(value)
}

function external(value) {
  const url = parse(value)
  if (url && ['https:', 'mailto:'].includes(url.protocol)) return url.href
  if (url?.protocol === 'blasto-vibe:' && url.host === 'handoff' && !url.pathname) return url.href
}

/** True only for a permitted workspace URL on exactly this origin. */
function within(value, base) {
  const url = parse(value)
  return !!url && ['https:', 'http:'].includes(url.protocol) && url.origin === base && !!workspaceOrigin(base)
}

function trusted(value, workspace, shellPage) {
  return value === shellPage || within(value, workspace)
}

/** The only Core pages that the workspace window may show: sign-in and sign-out. */
function coreRoute(value, core) {
  if (!origin(core) || !within(value, core)) return false
  const { pathname } = new URL(value)
  return ['/authorize', '/logout'].includes(pathname) || pathname.startsWith('/api/auth/sso/')
}

// signIn takes over a sign-in link. core allows the sign-in and sign-out pages of the trusted Core.
function guard(contents, workspace, shellPage, open, navigate, { signIn = () => false, core = () => false } = {}) {
  function intercept(event, value) {
    if (trusted(value, workspace(), shellPage) || core(value)) return
    event.preventDefault()
    const link = external(value)
    if (link) open(link)
  }
  contents.on('will-navigate', (event, value) => {
    if (signIn(value)) event.preventDefault()
    else intercept(event, value)
  })
  contents.on('will-redirect', (event, value, inPlace, main) => {
    if (main !== false) intercept(event, value)
  })
  contents.setWindowOpenHandler(({ url }) => {
    if (signIn(url)) return { action: 'deny' }
    if (trusted(url, workspace(), shellPage)) navigate(url)
    else if (external(url)) open(external(url))
    return { action: 'deny' }
  })
}

// Resource matching only. Local HTTP requires explicit local mode.
function workspaceResource(value, workspace) {
  const url = parse(value)
  if (!url || !workspaceOrigin(workspace)) return false
  if (['https:', 'http:'].includes(url.protocol)) return url.origin === workspace
  return ['ws:', 'wss:'].includes(url.protocol) && url.host === new URL(workspace).host
}

module.exports = {
  switchOrigin, workspaceOrigin, workspaceResource, preferences, parse, origin, loginOrigin,
  normalizeBlastoUrl, external, within, trusted, coreRoute, guard
}
