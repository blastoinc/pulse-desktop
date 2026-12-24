const http = require('node:http')
const { randomBytes } = require('node:crypto')
const { i18n } = require('../shared/i18n')
const callback = 'blasto-pulse://auth/callback'
const lifetime = 5 * 60 * 1000
const newState = () => randomBytes(32).toString('hex')

function parseAuthCallback(value, expected, base = callback) {
  if (typeof value !== 'string' || value.length > 8192 || !value.startsWith(base + '?') ||
      /[#\s\\]/.test(value)) return
  const params = new URLSearchParams(value.slice(base.length + 1))
  for (const [key, entry] of params) {
    if (!['token','code','state'].includes(key) || params.getAll(key).length !== 1 ||
        /[\s\x00-\x1f\x7f]/.test(entry) || !entry) return
  }
  const result = Object.fromEntries(params)
  const { token, code, state } = result
  if (Boolean(token) === Boolean(code) || (code && !state) || (expected && state !== expected)) return
  return result
}

async function startLoopbackAuth({ state = newState(), locale = () => i18n('en'), onCallback, timeout = lifetime, codeOnly = false }) {
  if (typeof state !== 'string' || !state || typeof onCallback !== 'function') throw new TypeError('callback')
  let redirectUri, timer, closed = false
  function close() {
    if (closed) return
    closed = true
    clearTimeout(timer)
    server.close()
    server.closeIdleConnections()
  }
  const server = http.createServer({ requestTimeout: 10000, headersTimeout: 5000 }, (req, res) => {
    const base = 'http://' + req.headers.host
    const data = !closed && req.method === 'GET' && redirectUri === base + '/auth/callback' &&
      parseAuthCallback(base + req.url, state, redirectUri)
    const result = data && (data.code || !codeOnly) ? data : undefined
    const { t, language } = locale()
    res.writeHead(result ? 200 : 400, {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      'Referrer-Policy': 'no-referrer', Connection: 'close'
    })
    const message = t(result ? 'complete' : 'authError')
    const kind = result ? 'ok' : 'bad'
    res.end('<!doctype html><html lang="' + language + '" data-module="pulse"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>' +
      t('appName') + '</title><style>' +
      ':root{color-scheme:light dark;--bg:#F8F7FC;--surface:#FFFFFF;--ink:#161529;--line:#E3E0F2;--ok:#E6FAF8;--ok-ink:#0B7D72;--bad:#FFEBEF;--bad-ink:#D11B43}' +
      '@media (prefers-color-scheme:dark){:root{--bg:#141318;--surface:#1E1D24;--ink:#F6F5FA;--line:#2E2C3A;--ok:rgba(52,211,153,.15);--ok-ink:#34D399;--bad:rgba(251,113,133,.16);--bad-ink:#FB7185}}' +
      'body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:15px/1.5 Geist,Inter,system-ui,sans-serif}' +
      'main{width:min(100% - 32px,420px);background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:28px}' +
      'h1{margin:0 0 12px;font:700 22px/1.25 Outfit,"Inter Tight",system-ui,sans-serif;letter-spacing:-.025em}' +
      'p{margin:0;padding:12px 14px;border-radius:16px;background:var(--' + kind + ');color:var(--' + kind + '-ink)}' +
      '</style></head><body><main><h1>' + t('appName') + '</h1><p>' + message + '</p></main></body></html>')
    if (result) {
      close()
      onCallback(result)
    }
  })
  server.setTimeout(10000)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  redirectUri = 'http://127.0.0.1:' + server.address().port + '/auth/callback'
  timer = setTimeout(close, timeout).unref()
  return { redirectUri, state, close }
}

// Bind a one-shot response to the initiating document. The workspace owns PKCE and exchange.
function authFlows(locale) {
  let current
  function cancel() {
    current?.listener?.close()
    clearTimeout(current?.timer)
    current = undefined
  }
  function finish(flow, result) {
    if (flow !== current || !result) return false
    cancel()
    flow.deliver(result)
    return true
  }
  async function start(mode = 'loopback', deliver) {
    if (!['loopback','protocol','token'].includes(mode)) throw new TypeError('mode')
    cancel()
    const flow = current = { mode, deliver, state: newState() }
    flow.timer = setTimeout(cancel, lifetime).unref()
    if (mode === 'loopback') {
      const listener = await startLoopbackAuth({ state: flow.state, locale, onCallback: data => finish(flow, data) })
      if (flow !== current) return listener.close()
      flow.listener = listener
    }
    return { redirectUri: flow.listener?.redirectUri || callback, state: flow.state }
  }
  function receive(url) {
    if (!current || current.mode === 'loopback') return false
    const data = parseAuthCallback(url)
    if (!data || (current.mode === 'token' ? !data.token : !data.state) ||
        (data.state && data.state !== current.state)) return false
    return finish(current, data)
  }
  return { start, receive, cancel }
}

module.exports = { callback, lifetime, parseAuthCallback, startLoopbackAuth, authFlows }
