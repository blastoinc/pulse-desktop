const { workspaceResource } = require('./security')
const partition = 'persist:blasto-pulse'
const acceptLanguage = language => language === 'es' ? 'es-ES,es;q=0.9' : 'en-US,en;q=0.9'
const themePayload = theme => ({ source: theme.themeSource, dark: theme.shouldUseDarkColors })

function syncHeaders(session, workspace, language) {
  session.webRequest.onBeforeSendHeaders(({ url, requestHeaders }, done) => {
    if (workspaceResource(url, workspace())) {
      for (const name of Object.keys(requestHeaders)) {
        if (name.toLowerCase() === 'accept-language') delete requestHeaders[name]
      }
      requestHeaders['Accept-Language'] = acceptLanguage(language())
    }
    done({ requestHeaders })
  })
}

module.exports = { partition, acceptLanguage, themePayload, syncHeaders }
