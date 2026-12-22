const { parse } = require('./security')
const helpRoutes = { docs: '/#help/docs', assistant: '/#help/assistant' }
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)

function route(value) {
  const url = parse(value)
  if (url?.protocol !== 'blasto-pulse:' || url.search || url.hash || value.includes('..')) return
  if (value === 'blasto-pulse://help/docs') return helpRoutes.docs
  if (value === 'blasto-pulse://help/assistant') return helpRoutes.assistant
  if (url.host === 'research' && url.pathname === '/new') return '/research/new'
  if (['', '/'].includes(url.pathname)) {
    if (url.host === 'dashboard') return '/'
    if (['opportunities','stress-test','worksheets','shared','settings'].includes(url.host)) return '/' + url.host
  }
  const id = url.pathname.slice(1)
  if (!validId(id)) return
  if (url.host === 'opportunity') return '/opportunities/' + id
  if (url.host === 'stress-test') return '/stress-test/' + id
}

function register(app, visit, receive = () => false) {
  function dispatch(args, restore = false) {
    for (const value of args) {
      if (receive(value)) return visit()
      const target = route(value)
      if (target) return visit(target)
    }
    if (restore) visit()
  }
  app.on('open-url', (event, url) => {
    event.preventDefault()
    dispatch([url])
  })
  app.on('second-instance', (_, args) => dispatch(args, true))
  dispatch(process.argv)
  app.setAsDefaultProtocolClient('blasto-pulse')
}
module.exports = { validId, route, register, helpRoutes }
