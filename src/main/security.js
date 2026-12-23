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

function external(value) {
  const url = parse(value)
  if (url && ['https:', 'mailto:'].includes(url.protocol)) return url.href
  if (url?.protocol === 'blasto-vibe:' && url.host === 'handoff' && !url.pathname) return url.href
}

/** True only for an HTTPS URL on exactly this origin. */
function within(value, base) {
  const url = parse(value)
  return url?.protocol === 'https:' && url.origin === base
}

function trusted(value, workspace, shellPage) {
  return value === shellPage || within(value, workspace)
}

/** The only Core pages that the workspace window may show: sign-in and sign-out. */
function coreRoute(value, core) {
  if (!core || !within(value, core)) return false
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

// Resource matching only. Navigation remains HTTPS-only.
function workspaceResource(value, workspace) {
  const url = parse(value)
  if (!url || !origin(workspace)) return false
  if (url.protocol === 'https:') return url.origin === workspace
  return ['ws:', 'wss:'].includes(url.protocol) && url.host === new URL(workspace).host
}

module.exports = { workspaceResource, preferences, parse, origin, external, within, trusted, coreRoute, guard }
