const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { EventEmitter } = require('node:events')
const { menu } = require('../src/main/menu')
const { route, register } = require('../src/main/deep-links')
const { i18n } = require('../src/shared/i18n')
const service = JSON.parse(fs.readFileSync(path.join(__dirname, '../spec/service.blastospec'), 'utf8'))

for (const [language, title, docs, assistant] of [
  ['en', 'Help', 'Documentation', 'Help Assistant'],
  ['es', 'Ayuda', 'Documentación', 'Asistente de ayuda']
]) {
  test(language + ' Help menu shortcuts visit the workspace help routes', () => {
    let template
    const visits = []
    menu({
      buildFromTemplate: items => items,
      setApplicationMenu: items => { template = items }
    }, { t: i18n(language).t, visit: target => visits.push(target) })
    const items = template.find(item => item.label === title).submenu
    for (const [label, accelerator] of [[docs, 'F1'], [assistant, 'CmdOrCtrl+Shift+H']]) {
      const item = items.find(entry => entry.label === label)
      assert.equal(item.accelerator, accelerator)
      item.click()
    }
    assert.deepEqual(visits, ['/#help/docs', '/#help/assistant'])
  })
}

test('OS help links select only the two supported views', () => {
  const app = new EventEmitter()
  app.setAsDefaultProtocolClient = () => {}
  const visits = []
  register(app, target => visits.push(target))
  app.emit('open-url', { preventDefault() {} }, 'blasto-pulse://help/docs')
  app.emit('second-instance', {}, ['app', 'blasto-pulse://help/assistant'])
  assert.deepEqual(visits, ['/#help/docs', '/#help/assistant'])
  for (const suffix of ['docs/', 'docs?url=x', 'assistant#x', '../docs', 'unknown', '%2Fdocs']) {
    assert.equal(route('blasto-pulse://help/' + suffix), undefined)
  }
})

test('main-frame preload changes only the workspace hash and ignores unexpected targets', () => {
  const source = fs.readFileSync('src/preload/index.js', 'utf8')
  const ipcRenderer = new EventEmitter()
  const contextBridge = { exposeInMainWorld(name, api) {
    assert.equal(name, 'blastoDesktop')
    assert.equal(api.platform, 'desktop')
  } }
  const base = 'https://team.example:8443/projects/7?tab=ideas'
  const location = new URL(base + '#old')
  const context = { process: { isMainFrame: true }, location, require: () => ({ ipcRenderer, contextBridge }) }
  vm.runInNewContext(source, context)
  for (const hash of ['#help/docs', '#help/assistant']) {
    ipcRenderer.emit(service.webParity.help.channel, {}, hash)
    assert.equal(location.href, base + hash)
  }
  for (const value of ['#other', 'https://example.org', null, { hash: '#help/docs' }]) {
    ipcRenderer.emit('pulse:help', {}, value)
    assert.equal(location.href, base + '#help/assistant')
  }
  location.href = 'file:///shell.html'
  ipcRenderer.emit('pulse:help', {}, '#help/docs')
  assert.equal(location.hash, '')
})

test('desktop sources and specs contain no external documentation links', () => {
  for (const dir of ['src', 'spec']) {
    for (const file of fs.readdirSync(dir, { recursive: true })) {
      if (!/\.(js|json|blastospec|html|css)$/.test(file)) continue
      assert.doesNotMatch(fs.readFileSync(path.join(dir, file), 'utf8'), /blasto\.dev\/docs/i, file)
    }
  }
})
