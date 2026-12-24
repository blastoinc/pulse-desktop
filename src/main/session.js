const { workspaceResource } = require('./security')
const partition = 'persist:blasto-pulse'
const acceptLanguage = language => language === 'es' ? 'es-ES,es;q=0.9' : 'en-US,en;q=0.9'
const themePayload = theme => ({
  source: theme.themeSource, dark: theme.shouldUseDarkColors, theme_preference: theme.themeSource
})

// Pages of other sites, including Core, must not act with the Core token.
function workspaceFrame({ resourceType, frame }, workspace) {
  if (resourceType === 'mainFrame' || !frame) return true
  try { return frame.origin === workspace } catch { return false }
}

function syncHeaders(session, workspace, language, token = () => null) {
  let sent
  session.webRequest.onBeforeSendHeaders((details, done) => {
    const { url, requestHeaders } = details
    const authorization = Object.keys(requestHeaders).find(name => name.toLowerCase() === 'authorization')
    if (!workspaceResource(url, workspace())) {
      // A redirect must not carry the Core token to another origin.
      if (sent && requestHeaders[authorization] === sent) delete requestHeaders[authorization]
      return done({ requestHeaders })
    }
    for (const name of Object.keys(requestHeaders)) {
      if (name.toLowerCase() === 'accept-language') delete requestHeaders[name]
    }
    requestHeaders['Accept-Language'] = acceptLanguage(language())
    function finish(value) {
      if (value) requestHeaders.Authorization = sent = 'Bearer ' + value
      done({ requestHeaders })
    }
    const value = authorization || !workspaceFrame(details, workspace()) ? null : token()
    if (value instanceof Promise) value.then(finish, () => finish(null))
    else finish(value)
  })
}

module.exports = { partition, acceptLanguage, themePayload, syncHeaders }
