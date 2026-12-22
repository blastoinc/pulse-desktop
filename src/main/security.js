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

function trusted(value, workspace, shellPage) {
  const url = parse(value)
  return value === shellPage || (url?.protocol === 'https:' && url.origin === workspace)
}

function guard(contents, workspace, shellPage, open, navigate) {
  function intercept(event, value) {
    if (trusted(value, workspace(), shellPage)) return
    event.preventDefault()
    const link = external(value)
    if (link) open(link)
  }
  contents.on('will-navigate', intercept)
  contents.on('will-redirect', (event, value, inPlace, main) => {
    if (main !== false) intercept(event, value)
  })
  contents.setWindowOpenHandler(({ url }) => {
    if (trusted(url, workspace(), shellPage)) navigate(url)
    else if (external(url)) open(external(url))
    return { action: 'deny' }
  })
}

module.exports = { preferences, parse, origin, external, trusted, guard }
