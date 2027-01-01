const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const vm = require('node:vm')
const { parseSwitcher, createSwitcher, installed, handoff } = require('../src/main/switcher')
const { incoming, register } = require('../src/main/deep-links')
const { switchOrigin, coreRoute, trusted, workspaceResource } = require('../src/main/security')
const { messages } = require('../src/shared/i18n')

const base = 'https://pulse.team.example'
const row = id => ({
  id, icon_key: id, name: id === 'command-center' ? 'Command Center' : 'Blasto ' + id[0].toUpperCase() + id.slice(1),
  uri_scheme: ['core', 'admin'].includes(id) ? null : 'blasto-' + id + '://',
  web_url: 'https://' + id + '.team.example', sso_handoff: true
})
const apps = ['command-center', 'core', 'vibe', 'pulse', 'bots'].map(row)
const payload = (entitled_apps = apps, revision = 3) => ({
  api_version: '1', switcher: { current_app: 'pulse', revision, entitled_apps }
})
const response = (data, status = 200) => Response.json(data, { status })
const setup = options => createSwitcher({ changed() {}, probe: () => true, open() {}, ...options })

test('v1 preserves server order and only permits exact catalog records', () => {
  const data = payload([apps[4], apps[3]])
  assert.deepEqual(parseSwitcher({ ...data, extra: true }), data.switcher)
  // An older workspace still lists Blasto Admin. The other apps have to stay.
  assert.deepEqual(parseSwitcher(payload([apps[4], row('admin'), apps[3]])), data.switcher)
  for (const invalid of [null, {}, { ...data, api_version: 1 }, payload(apps, -1), payload(apps, 1.2),
    payload([apps[0], apps[0]]), payload([null]), payload([row('unknown')]),
    { ...data, switcher: { ...data.switcher, current_app: 'core' } },
    { ...data, switcher: { ...data.switcher, extra: true } }]) assert.equal(parseSwitcher(invalid), undefined)
  for (const patch of [{ name: 'Wrong' }, { icon_key: '../vibe' }, { locked: true }, { sso_handoff: 1 },
    { uri_scheme: 'file://' }, { web_url: 'https://user@host' }]) {
    assert.equal(parseSwitcher(payload([{ ...row('vibe'), ...patch }])), undefined)
  }
})

test('bare tenant origins only, explicit local mode never relaxes Core', t => {
  for (const bad of ['file:///x', 'https://', 'https://example.com', 'https://placeholder.dev', 'https://a.invalid',
    'https://bad..host', 'https://host:99999', 'https://host:0', 'https://host?token=x', 'https://host/#x',
    'https://@host', 'https://host/path/..', 'https://host\\evil', 'https://%68ost', 'http://localhost.evil',
    'http://127.1', 'http://[::1]', 'http://0.0.0.0', null]) assert.equal(switchOrigin(bad, true), undefined, bad)
  assert.equal(switchOrigin('https://[::1]:8443/'), 'https://[::1]:8443')
  const previous = process.env.BLASTO_LOCAL_MODE
  t.after(() => {
    if (previous === undefined) delete process.env.BLASTO_LOCAL_MODE
    else process.env.BLASTO_LOCAL_MODE = previous
  })
  process.env.BLASTO_LOCAL_MODE = 'true'
  for (const local of ['http://localhost:8080', 'http://127.0.0.1']) {
    assert.equal(switchOrigin(local, false), undefined)
    assert.equal(switchOrigin(local), local)
    assert.ok(trusted(local + '/', local))
    assert.ok(workspaceResource(local + '/api/entitlements', local))
    assert.equal(coreRoute(local + '/authorize', local), false)
  }
})

test('open-url and second-instance consume exactly one origin, ignoring outer secrets', () => {
  const prefix = 'blasto-pulse://open?origin='
  const link = prefix + encodeURIComponent(base + '/') + '&token=discard&secret=discard'
  for (const invalid of [prefix, prefix + 'javascript:alert(1)', prefix + encodeURIComponent(base + '?token=x'),
    link + '&origin=' + base, link + '#token', link.replace('open?', 'open/?'), link.replace('pulse', 'bots')]) {
    assert.equal(incoming(invalid), undefined)
  }
  const app = new EventEmitter()
  app.setAsDefaultProtocolClient = value => assert.equal(value, 'blasto-pulse')
  const received = []
  register(app, () => {}, undefined, origin => received.push(origin))
  app.emit('open-url', { preventDefault() {} }, link)
  app.emit('second-instance', {}, ['app', '--flag', link])
  assert.deepEqual(received, [base, base])
})

test('authenticated fallback, revision updates, throttle, offline cache, origin and logout invalidation', async () => {
  const paths = []
  let result = response(payload())
  const service = setup({ request: async (url, options) => {
    paths.push(url)
    assert.equal(options.credentials, 'include')
    assert.equal(options.redirect, 'manual')
    if (url.endsWith('/entitlements')) return response({}, 404)
    if (!result) throw Error('offline')
    return result
  } })
  await service.refresh(base)
  await service.refresh(base, 'focus')
  await service.refresh(base, 3)
  assert.deepEqual(paths, [base + '/api/entitlements', base + '/api/app-switcher'])
  assert.deepEqual(service.state().apps, apps.map(({ id, name }) => ({ id, name })))
  for (result of [response({}, 503), null]) {
    await service.refresh(base)
    assert.equal(service.state().apps.length, 5)
  }
  result = response(payload([row('vibe')], 4))
  await service.refresh(base, 4)
  assert.equal(service.state().apps.length, 1)
  assert.equal(await service.launch('vibe', false), false)
  result = null
  await service.refresh('https://another.team.example')
  assert.deepEqual(service.state().apps, [])
  result = response(payload())
  await service.refresh(base)
  service.clear()
  assert.deepEqual(service.state().apps, [])
  result = response(payload())
  await service.refresh(base)
  result = response({}, 401)
  await service.refresh(base)
  assert.deepEqual(service.state().apps, [])
})

test('logout discards late reads and a refusal blocks pending handoff, cache and fallback', async () => {
  let finish, result = new Promise(resolve => { finish = resolve })
  const opened = []
  const service = setup({ request: () => result, open: url => opened.push(url), probe: async () => {
    service.clear()
    throw Error('unavailable')
  } })
  const pending = service.refresh(base)
  service.clear()
  finish(response(payload()))
  await pending
  assert.deepEqual(service.state().apps, [])
  result = response(payload())
  await service.refresh(base)
  assert.equal(await service.launch('vibe', false), false)
  result = response(payload())
  await service.refresh(base)
  // An older workspace can still answer 402. It is an ordinary refusal.
  result = response({ renewUrl: 'https://billing.team.example/renew' }, 402)
  await service.refresh(base)
  assert.deepEqual(service.state(), { apps: [] })
  assert.equal(await service.launch('core', true), false)
  assert.deepEqual(opened, [])
  result = response(payload())
  await service.refresh(base)
  assert.equal(service.state().apps.length, 5)
})

test('platform probes only query known native handlers', async () => {
  const uri = 'blasto-vibe://'
  for (const os of ['win32', 'darwin']) {
    assert.equal(await installed(uri, { getApplicationNameForProtocol: scheme => scheme === uri ? 'Vibe' : '' }, os), true)
    assert.equal(await installed(uri, { getApplicationNameForProtocol: () => '' }, os), false)
  }
  assert.equal(await installed('file://', {}, 'linux'), false)
  assert.equal(await installed(uri, {}, 'linux', async (command, args) => {
    assert.equal(command, 'xdg-mime')
    assert.deepEqual(args, ['query', 'default', 'x-scheme-handler/blasto-vibe'])
    return { stdout: 'vibe.desktop\n' }
  }), true)
  assert.equal(await installed(uri, {}, 'linux', async () => ({ stdout: '' })), false)
})

test('launch sends only origin and uses validated browser fallback', async () => {
  const vibe = row('vibe')
  const uri = 'blasto-vibe://open?origin=' + encodeURIComponent(vibe.web_url)
  for (const mode of ['installed', 'missing', 'failed probe', 'failed launch', 'browser', 'core']) {
    const target = mode === 'core' ? row(mode) : vibe
    const calls = []
    const ok = await handoff(target, {
      allowed: () => true,
      probe() {
        if (mode === 'failed probe') throw Error()
        return mode !== 'missing'
      },
      async open(link) {
        calls.push(link)
        if (link === uri && mode === 'failed launch') throw Error()
      }
    }, mode === 'browser')
    assert.ok(ok)
    assert.deepEqual(calls, mode === 'installed' ? [uri] : mode === 'failed launch' ? [uri, vibe.web_url] : [target.web_url])
  }
  assert.equal(await handoff({ ...vibe, web_url: base + '?token=x' }, {}), false)
})

test('header has a static collapsed state, searchable modal, wrapping selection and focus return', async () => {
  let state, jump, keydown, focused, restored, launched
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.value = '' }
    setAttribute(key, value) { this[key] = String(value) }
    removeAttribute(key) { delete this[key] }
    append(...children) { this.children.push(...children) }
    replaceChildren(...children) { this.children = children }
    focus() { focused = this }
    remove() { this.removed = true }
    showModal() {}
    scrollIntoView() {}
  }
  const header = new Element(), body = new Element()
  const document = {
    body, documentElement: { setAttribute(key, value) { this[key] = String(value) } },
    querySelector: tag => tag === 'header' ? header : new Element(),
    createElement: tag => new Element(tag),
    addEventListener(type, fn) { if (type === 'keydown') keydown = fn },
    removeEventListener() { keydown = undefined }
  }
  const pulseHeader = {
    onState(fn) { state = fn }, onJump(fn) { jump = fn }, expand() {},
    restore() { restored = true }, async launch(id) { launched = id; return true },
    switchAccount() {}, addAccount() {}, signOutAccount() {}, signOutAll() {},
    startLinkQr() {}, cancelLinkQr() {}
  }
  vm.runInNewContext(fs.readFileSync('src/renderer/header.js', 'utf8'), { document, window: { pulseHeader } })
  const accounts = [{ id: 'https://pulse.team.example|chris@example.org', baseUrl: 'https://pulse.team.example', email: 'chris@example.org', displayName: 'Chris' }]
  const render = rows => state({ apps: rows, strings: messages.en, language: 'en', theme: { theme_preference: 'dark', source: 'dark' }, accounts, activeAccountId: accounts[0].id })
  const key = key => keydown({ key, preventDefault() {} })
  for (const rows of [[], [row('pulse')]]) {
    render(rows)
    assert.equal(document.documentElement['data-theme'], 'dark')
    assert.equal(header.children[0].tag, 'div')
    assert.equal(header.children[0].onclick, undefined)
    assert.equal(header.children[1].class, 'account-trigger')
    jump()
    assert.equal(body.children.length, 0)
  }
  render(apps)
  const trigger = header.children[0]
  await trigger.onclick()
  assert.equal(focused.id, 'command-center')
  key('ArrowUp')
  assert.equal(focused.id, 'bots')
  key('Home')
  key('ArrowDown')
  assert.equal(focused.id, 'core')
  key('Escape')
  assert.equal(focused, trigger)
  jump()
  await Promise.resolve()
  const input = focused
  assert.equal(input.role, 'combobox')
  input.value = 'BLASTO'
  input.oninput()
  key('End')
  assert.equal(input['aria-activedescendant'], 'bots')
  key('Tab')
  assert.equal(focused, input)
  input.value = 'unknown'
  input.oninput()
  assert.equal(input['aria-activedescendant'], undefined)
  input.value = 'ViBe'
  input.oninput()
  key('Enter')
  assert.ok(restored)
  assert.equal(launched, 'vibe')
  const open = body.children.length
  render([])
  jump()
  assert.equal(header.children[0].onclick, undefined)
  assert.equal(body.children.length, open)
})

test('the keyboard moves through the account menu and leaves a single app alone', async () => {
  let state, keydown, expanded
  const added = []
  class Element {
    constructor(tag) { this.tag = tag; this.children = [] }
    setAttribute(key, value) { this[key] = String(value) }
    append(...children) { this.children.push(...children) }
    replaceChildren(...children) { this.children = children }
    focus() { document.activeElement = this }
    remove() { body.children = body.children.filter(child => child !== this) }
  }
  const header = new Element(), body = new Element()
  const document = {
    body, documentElement: new Element(), createElement: tag => new Element(tag),
    querySelector: tag => tag === 'header' ? header : new Element(),
    addEventListener(type, fn) { if (type === 'keydown') keydown = fn }, removeEventListener() {}
  }
  const pulseHeader = { onState(fn) { state = fn }, onJump() {}, async expand(value) { expanded = value }, restore() {}, cancelLinkQr() {},
    async addAccount() { added.push([expanded, body.children.length]) } }
  vm.runInNewContext(fs.readFileSync('src/renderer/header.js', 'utf8'), { document, window: { pulseHeader }, clearInterval })
  const press = async (key, ctrlKey = false) => {
    keydown({ key, ctrlKey, preventDefault() {} })
    await new Promise(resolve => setImmediate(resolve))
  }
  const accounts = ['one', 'two'].map(name => ({ id: name, baseUrl: 'https://' + name + '.example', email: name + '@example.org' }))
  for (const rows of [[], [row('pulse')], [row('pulse'), row('vibe')]]) {
    state({ apps: rows, strings: messages.en, language: 'en', accounts, activeAccountId: 'one' })
    const trigger = header.children[1]
    trigger.focus()
    await press('ArrowDown')
    assert.deepEqual(body.children.map(child => child.id), ['accounts'])
    const choices = body.children[0].children.slice(1)
    assert.equal(document.activeElement, choices[0])
    await press('ArrowDown')
    assert.equal(document.activeElement, choices[1])
    await press('End')
    assert.equal(document.activeElement, choices.at(-1))
    await press('ArrowDown')
    assert.equal(document.activeElement, choices[0])
    assert.equal(body.children.length, 1)
    await press('Escape')
    assert.equal(body.children.length, 0)
    assert.equal(document.activeElement, trigger)
    await press('ArrowDown')
    await body.children[0].children.find(child => child.textContent === messages.en.addAccount).onclick()
    // The menu is gone before the sign-in page opens behind it.
    assert.deepEqual(added.pop(), [false, 0])
    if (rows.length > 1) continue
    document.activeElement = undefined
    for (const key of ['ArrowDown', 'ArrowUp', 'Enter']) await press(key)
    await press('k', true)
    assert.equal(body.children.length, 0)
  }
})

test('local header CSP, dimensions, branded assets, compiled packaging and locale parity', () => {
  const read = path => fs.readFileSync(path, 'utf8')
  assert.match(read('src/renderer/header.html'), /img-src 'self'/)
  const css = read('src/renderer/header.css')
  for (const value of ['height: 48px', 'height: 32px', 'width: 240px', 'width: 480px', 'width: 20px', 'var(--blasto-line-strong)']) assert.ok(css.includes(value))
  assert.match(read('src/renderer/tokens.css'), /#F8F7FC/)
  assert.match(read('src/renderer/tokens.css'), /#141318/)
  assert.match(read('src/renderer/header.html'), /tokens\.css/)
  assert.doesNotMatch(css, /#f44d18|#ad4828|#fffefa|#f7f6f2/i)
  for (const { id } of apps) assert.match(read('assets/repo-icons/' + id + '.svg'), /viewBox="0 0 512 512"/)
  assert.match(read('electron-builder.yml'), /assets\/\*\*\/\*/)
  const spec = JSON.parse(read('spec/i18n.blastospec'))
  assert.equal(spec.appSwitcher.length, 12)
  for (const strings of Object.values(messages)) {
    assert.deepEqual(Object.keys(strings).filter(key => key.startsWith('switcher_')).sort(), [...spec.appSwitcher].sort())
    for (const key of spec.appSwitcher) {
      assert.ok(strings[key].trim())
      assert.doesNotMatch(strings[key], /\u2014/)
    }
  }
  assert.equal(messages.es.switcher_menu_label, 'Sus aplicaciones de Blasto')
})

test('isolated header installs shortcuts only while interactive and grows only while expanded', () => {
  const { attachHeader } = require('../src/main/header')
  const win = Object.assign(new EventEmitter(), {
    contentView: { addChildView() {} }, getContentSize: () => [800, 600], isDestroyed: () => false
  })
  const calls = [], views = []
  class WebContentsView {
    constructor(options) {
      views.push(this)
      this.options = options
      this.webContents = Object.assign(new EventEmitter(), {
        isDestroyed: () => false, getURL: () => 'file:///header.html',
        loadURL() {}, setWindowOpenHandler() {}, focus() {}, send(channel) { calls.push(channel) }
      })
    }
    setBackgroundColor() {}
    setBounds(bounds) { this.bounds = bounds }
  }
  let state = { apps: [] }
  const body = new WebContentsView()
  const bar = attachHeader({ WebContentsView }, win, body, 'file:///header.html', 'preload',
    () => ({ language: 'en', strings: messages.en }), { state: () => state })
  bar.bar.emit('did-finish-load')
  assert.deepEqual(body.bounds, { x: 0, y: 48, width: 800, height: 552 })
  const count = () => body.webContents.listenerCount('before-input-event')
  assert.equal(count(), 0)
  state = { apps }
  bar.update()
  bar.update()
  assert.equal(count(), 1)
  body.webContents.emit('before-input-event', { preventDefault() {} }, { key: 'k', type: 'keyDown', control: true })
  assert.equal(calls.at(-1), 'header:jump')
  state = { apps: [row('pulse')] }
  bar.update()
  assert.equal(count(), 0)
  bar.expand(true)
  assert.equal(views.at(-1).bounds.height, 600)
  bar.expand(false)
  assert.equal(views.at(-1).bounds.height, 48)
  assert.deepEqual(body.bounds, { x: 0, y: 48, width: 800, height: 552 })
})
