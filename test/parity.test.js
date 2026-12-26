const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { i18n, systemLanguages } = require('../src/shared/i18n')
const { partition, acceptLanguage, syncHeaders, themePayload } = require('../src/main/session')
const { parseAuthCallback, startLoopbackAuth, authFlows } = require('../src/main/auth')
const { safeFilename, downloads } = require('../src/main/downloads')
const { contextMenu, shortcuts, menu } = require('../src/main/menu')
const { workspaceResource, trusted } = require('../src/main/security')
const service = JSON.parse(fs.readFileSync(path.join(__dirname, '../spec/service.blastospec'), 'utf8'))
const contract = JSON.parse(fs.readFileSync(path.join(__dirname, '../spec/i18n.blastospec'), 'utf8'))
const base = 'https://pulse.team.example'

test('system language fallback and live workspace headers', () => {
  for (const preferred of [undefined, () => [], () => ['fr'], () => { throw Error() }]) {
    const app = { getPreferredSystemLanguages: preferred, getLocale: () => 'es-MX' }
    assert.equal(i18n('auto', systemLanguages(app)).language, 'es')
  }
  assert.equal(i18n('auto', systemLanguages({})).language, 'en')
  assert.equal(partition, service.webParity.partition)
  let intercept, language
  syncHeaders({ webRequest: { onBeforeSendHeaders: fn => { intercept = fn } } }, () => base, () => language)
  for (language of ['en', 'es']) {
    const expected = contract.workspace['Accept-Language'][language]
    assert.equal(acceptLanguage(language), expected)
    const requestHeaders = { 'accept-language': 'fr', Accept: 'text/event-stream' }
    intercept({ url: base + '/events', requestHeaders }, result => {
      assert.deepEqual(result, { requestHeaders: { 'Accept-Language': expected, Accept: 'text/event-stream' } })
    })
  }
  intercept({ url: base + '.example/', requestHeaders: {} }, result => assert.deepEqual(result.requestHeaders, {}))
})

test('realtime resources do not expand navigation privileges', () => {
  for (const protocol of ['ws:', 'wss:']) {
    const socket = base.replace('https:', protocol) + '/stream'
    assert.ok(workspaceResource(socket, base))
    assert.equal(trusted(socket, base, 'file:///shell.html'), false)
    assert.equal(workspaceResource(socket.replace('/stream', ':8080/stream'), base), false)
  }
  assert.ok(workspaceResource(base + '/events', base))
  for (const source of ['system','light','dark']) {
    const dark = source !== 'light'
    assert.deepEqual(themePayload({ themeSource: source, shouldUseDarkColors: dark }), { source, dark, theme_preference: source })
  }
})

test('only the current protocol flow receives a single matching response', async () => {
  const prefix = 'blasto-pulse://auth/callback?'
  assert.deepEqual(parseAuthCallback(prefix + 'token=x'), { token: 'x' })
  for (const query of ['token=', 'code=x', 'code=x&state=a&token=y', 'token=a&token=b', 'token=a#b', 'state=a']) {
    assert.equal(parseAuthCallback(prefix + query), undefined)
  }
  assert.equal(parseAuthCallback('blasto-pulse://other/callback?token=abc'), undefined)
  const auth = authFlows()
  const results = []
  const { state } = await auth.start('protocol', value => results.push(value))
  assert.equal(auth.receive(prefix + 'code=x&state=wrong'), false)
  assert.equal(auth.receive(prefix + 'token=x'), false)
  assert.ok(auth.receive(prefix + 'code=x&state=' + state))
  assert.equal(auth.receive(prefix + 'code=x&state=' + state), false)
  await auth.start('token', value => results.push(value))
  assert.ok(auth.receive(prefix + 'token=y'))
  assert.deepEqual(results, [{ code: 'x', state }, { token: 'y' }])
})

for (const language of ['en','es']) {
  const locale = () => i18n(language)
  const { t } = locale()
  test(language + ' loopback rejects invalid state and closes after success', async context => {
    const results = []
    const flow = await startLoopbackAuth({ locale, onCallback: value => results.push(value) })
    context.after(flow.close)
    const { redirectUri, state } = flow
    assert.match(redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/)
    const invalid = await fetch(redirectUri + '?code=test&state=wrong')
    assert.equal(invalid.status, 400)
    assert.ok((await invalid.text()).includes(t('authError')))
    assert.deepEqual(results, [])
    const response = await fetch(redirectUri + '?code=test&state=' + state)
    assert.equal(response.status, 200)
    assert.ok((await response.text()).includes(t('complete')))
    assert.deepEqual(results, [{ code: 'test', state }])
    await assert.rejects(fetch(redirectUri))
  })

  test(language + ' native menu, tray routes and spelling actions', () => {
    let word, copied, template
    const actions = { t, visit: path => path, settings() {}, find() {} }
    menu({ buildFromTemplate: items => items, setApplicationMenu: items => { template = items } }, actions)
    const help = template.find(item => item.label === t('help')).submenu
    const targets = [...shortcuts(actions), ...help].filter(i => i.accelerator).map(i => i.click()).filter(Boolean)
    for (const path of Object.values(service.routes)) if (!path.includes('<')) assert.ok(targets.includes(path))
    const view = template.find(item => item.label === t('view')).submenu
    for (const key of ['back','forward','find','reload','forceReload','zoomIn','zoomOut','resetZoom','togglefullscreen']) {
      assert.ok(view.some(item => item.label === t(key)))
    }
    const items = contextMenu(t, { dictionarySuggestions: ['Pulse'], editFlags: { canPaste: true }, linkURL: base },
      { replaceMisspelling: value => { word = value } }, { writeText: value => { copied = value } })
    for (const key of service.webParity.contextMenu) assert.ok(items.some(item => item.label === t(key)))
    items.find(item => item.label === 'Pulse').click()
    items.find(item => item.label === t('copyLink')).click()
    assert.equal(word, 'Pulse')
    assert.equal(copied, base)
  })

  test(language + ' native save, completion and reveal', () => {
    const session = new EventEmitter()
    const notices = []
    let revealed, options
    class Notification extends EventEmitter {
      static isSupported() { return true }
      constructor(settings) { super(); Object.assign(this, settings) }
      show() { notices.push(this) }
      close() {}
    }
    downloads(session, { app: { getPath: () => '/downloads' }, Notification,
      shell: { showItemInFolder: path => { revealed = path } } }, locale, () => true)
    const item = Object.assign(new EventEmitter(), {
      getFilename: () => '../report.md', setSaveDialogOptions: value => { options = value },
      getSavePath: () => '/downloads/plan.md'
    })
    session.emit('will-download', {}, item)
    assert.equal(options.title, t('saveAs'))
    assert.equal(notices[0].title, t('downloading', { file: 'report.md' }))
    item.emit('done', {}, 'completed')
    assert.equal(notices[1].title, t('downloaded', { file: 'plan.md' }))
    notices[1].emit('click')
    assert.equal(revealed, item.getSavePath())
  })
}

test('portable download names', () => {
  assert.equal(safeFilename('..\\..\\a?.md'), 'a_.md')
  assert.equal(safeFilename('CON.md'), '_CON.md')
  assert.equal(safeFilename('..'), 'Pulse')
  assert.equal(safeFilename('a\u202eb.txt. '), 'a_b.txt')
  assert.ok(safeFilename('ñ'.repeat(300) + '.md').endsWith('.md'))
})

test('all repository JavaScript parses', () => {
  require('../scripts/syntax')
})
