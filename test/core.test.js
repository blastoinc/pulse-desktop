const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { preferences, origin, trusted, external, guard, normalizeBlastoUrl } = require('../src/main/security')
const { route, register } = require('../src/main/deep-links')
const { migrate, createStore } = require('../src/main/store')
const base = 'https://pulse.blasto.dev'
const page = 'file:///shell.html'

test('sandbox and exact origins', () => {
  assert.deepEqual(preferences, {
    contextIsolation: true, nodeIntegration: false, sandbox: true,
    webSecurity: true, spellcheck: true, webviewTag: false
  })
  assert.equal(origin(base + '/'), base)
  assert.equal(trusted(base + '/research', base, page), true)
  assert.equal(trusted(page, base, page), true)
  for (const url of ['http://pulse.blasto.dev','https://user@pulse.blasto.dev','file:///other','javascript:1','data:,1','blasto-other://run']) {
    assert.equal(origin(url), undefined)
    assert.equal(external(url), undefined)
    assert.equal(trusted(url, base, page), false)
  }
  assert.equal(trusted(base + '.example', base, page), false)
  assert.equal(origin(base + '/path'), undefined)
  assert.equal(normalizeBlastoUrl('team.example'), 'https://team.example')
  assert.equal(normalizeBlastoUrl('http://127.0.0.1:9'), 'http://127.0.0.1:9')
  assert.equal(external('mailto:a@example.org'), 'mailto:a@example.org')
  assert.equal(external('blasto-vibe://run'), undefined)
})

test('guards intercept redirects and deny popups', () => {
  const contents = new EventEmitter()
  contents.setWindowOpenHandler = callback => { contents.popup = callback }
  const opened = [], visited = []
  guard(contents, () => base, page, url => opened.push(url), url => visited.push(url))
  let blocked = 0
  const event = { preventDefault() { blocked++ } }
  contents.emit('will-navigate', event, base)
  contents.emit('will-navigate', event, 'javascript:alert(1)')
  contents.emit('will-redirect', event, 'https://example.org')
  assert.equal(blocked, 2)
  assert.equal(contents.popup({ url: base + '/a' }).action, 'deny')
  contents.popup({ url: 'file:///secret' })
  assert.deepEqual(visited, [base + '/a'])
  assert.deepEqual(opened, ['https://example.org/'])
})

test('protocol routes and OS delivery', () => {
  const prefix = 'blasto-pulse://'
  for (const [key, target] of Object.entries(JSON.parse(fs.readFileSync(path.join(__dirname, '../spec/service.blastospec'), 'utf8')).routes)) {
    assert.equal(route(prefix + key.replace('<id>', 'a-1')), target.replace('<id>', 'a-1'))
  }
  for (const bad of ['opportunity/','opportunity/a/b','opportunity/%2F','settings?to=evil','user@settings','stress-test/..','unknown']) {
    assert.equal(route(prefix + bad), undefined)
  }
  const app = new EventEmitter()
  app.setAsDefaultProtocolClient = scheme => assert.equal(scheme, 'blasto-pulse')
  const visits = []
  register(app, url => visits.push(url))
  app.emit('second-instance', {}, ['app', prefix + 'settings'])
  app.emit('open-url', { preventDefault() {} }, prefix + 'research/new')
  assert.deepEqual(visits, ['/settings','/research/new'])
})

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'settings.json')
}

test('migration, validation, persistence and reset', t => {
  const file = temporary(t)
  fs.writeFileSync(file, JSON.stringify({ version: 1, serverUrl: 'https://team.example', theme: 'wrong' }))
  const store = createStore(file)
  assert.equal(store.get().workspace, 'https://team.example')
  assert.equal(store.get().theme, 'system')
  assert.equal(store.get().theme_preference, 'system')
  assert.equal(store.get().version, 2)
  store.save({ theme_preference: 'dark' })
  assert.equal(createStore(file).get().theme, 'dark')
  store.save({ theme: 'light' })
  assert.equal(store.get().theme_preference, 'light')
  assert.throws(() => migrate({version: 3}))
  assert.throws(() => store.connect('file:///tmp'))
  store.save({ language: 'es', bounds: { width: -1 } })
  store.connect(base)
  store.connect(base)
  assert.deepEqual(createStore(file).get().recent, [base])
  assert.equal(createStore(file).get().language, 'es')
  assert.equal(store.get().bounds, null)
  assert.deepEqual(store.reset(), migrate())
  assert.equal(migrate().workspace, '')
  assert.equal(migrate().vibe, '')
  assert.equal(migrate().lastUrl, '')
  fs.writeFileSync(file, '{')
  assert.deepEqual(createStore(file).get(), migrate())
})

test('another workspace does not inherit a custom Core client, and a reset can keep accounts closed', t => {
  const file = temporary(t)
  const store = createStore(file)
  store.save({ ssoClientId: 'custom-client' })
  assert.equal(store.clientFor(base), 'custom-client')
  store.connect(base)
  assert.equal(store.clientFor(base), 'custom-client')
  assert.equal(store.clientFor('https://other.example'), 'pulse-desktop')
  store.save({ coreOrigin: 'https://core.example' })
  assert.equal(store.coreFor(base), 'https://core.example')
  assert.equal(store.coreFor('https://other.example'), null)
  store.connect('https://other.example')
  assert.equal(store.get().ssoClientId, 'pulse-desktop')
  store.reset()
  assert.equal(store.get().accountsPaused, false)
  store.save({ accountsPaused: true })
  assert.equal(createStore(file).get().accountsPaused, true)
})

test('a workspace without a Core session is remembered until it is cleared', t => {
  const file = temporary(t)
  const store = createStore(file)
  assert.deepEqual([store.get().localWorkspace, store.get().accountsImported], [null, false])
  store.connect(base)
  store.save({ localWorkspace: base, accountsImported: true })
  store.connect(base)
  assert.deepEqual([createStore(file).get().localWorkspace, createStore(file).get().accountsImported], [base, true])
  store.save({ localWorkspace: null })
  assert.equal(createStore(file).get().localWorkspace, null)
  assert.equal(migrate({ localWorkspace: 'file:///tmp' }).localWorkspace, null)
})

test('three rapid unclean starts trigger recovery, stable exits clear it', t => {
  const file = temporary(t)
  const start = time => createStore(file).start(time)
  assert.deepEqual([start(0),start(100),start(200),start(300)], [false,false,false,true])
  assert.equal(start(30300), false)
  createStore(file).stable()
  assert.equal(start(30301), false)
  assert.equal(createStore(file).get().crashes, 0)
})
