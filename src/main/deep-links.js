const { parse } = require('./security')
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)

function route(value) {
  const url = parse(value)
  if (url?.protocol !== 'blasto-pulse:' || url.search || url.hash || value.includes('..')) return
  if (url.host === 'research' && url.pathname === '/new') return '/research/new'
  if (url.host === 'settings' && ['', '/'].includes(url.pathname)) return '/settings'
  const id = url.pathname.slice(1)
  if (!validId(id)) return
  if (url.host === 'opportunity') return '/opportunities/' + id
  if (url.host === 'stress-test') return '/stress-test/' + id
}

function register(app, visit) {
  const fromArgs = args => args.map(route).find(Boolean)
  app.on('open-url', (event, url) => {
    event.preventDefault()
    if (route(url)) visit(route(url))
  })
  app.on('second-instance', (_, args) => visit(fromArgs(args)))
  const initial = fromArgs(process.argv)
  if (initial) visit(initial)
  app.setAsDefaultProtocolClient('blasto-pulse')
}
module.exports = { validId, route, register }
