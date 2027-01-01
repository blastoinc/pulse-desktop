const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { discover, features } = require('../src/main/api')
const { notify, handoff } = require('../src/main/notifications')
const { updates } = require('../src/main/updater')
const { i18n } = require('../src/shared/i18n')
const { shortcuts } = require('../src/main/menu')
const { t } = i18n('en')
const idea = { id: 'abc_1', title: 'Apps & tools? #1' }

test('discovery tolerates anonymous users and additive API changes', async () => {
  const paths = []
  const result = await discover('https://example.org', async (url, options) => {
    assert.equal(options.redirect, 'error')
    paths.push(new URL(url).pathname)
    if (url.endsWith('me')) return { ok: false }
    return Response.json(url.endsWith('health') ? { ok: true } : { capabilities: [...features, 'future'] })
  })
  const spec = JSON.parse(fs.readFileSync(path.join(__dirname, '../spec/service.blastospec'), 'utf8'))
  assert.deepEqual(paths, spec.api.probes)
  assert.deepEqual(result, { online: true, authenticated: false, features: spec.api.features })
  const offline = await discover('https://example.org', async () => { throw Error() })
  assert.equal(offline.online, false)
  await assert.rejects(discover('http://example.org'))
})

test('Pulse Score badges and notification activation', () => {
  let target, current
  class Notice extends EventEmitter {
    static isSupported() { return true }
    constructor(options) { super(); current = options }
    show() { this.emit('click') }
  }
  for (const [score, badge] of [[80,'high'],[79,'medium'],[60,'medium'],[59,'low']]) {
    assert.ok(notify(Notice, { ...idea, score }, t, path => { target = path }))
    assert.equal(current.title, idea.title)
    assert.ok(current.body.includes(t(badge)))
    assert.equal(target, '/opportunities/abc_1')
  }
  for (const score of [-1,101,NaN,'80']) assert.equal(notify(Notice, { ...idea, score }), false)
})

test('Vibe encodes user content and falls back to the configured origin', async () => {
  const links = []
  const open = async url => {
    links.push(new URL(url))
    if (links.length === 1) throw Error()
  }
  assert.ok(await handoff(idea, 'https://team.example', open))
  assert.equal(links[0].host, 'handoff')
  assert.equal(links[0].protocol, 'blasto-vibe:')
  assert.equal(links[1].origin + links[1].pathname, 'https://team.example/ideas')
  for (const link of links) assert.deepEqual(Object.fromEntries(link.searchParams), idea)
  assert.equal(await handoff({ ...idea, id: '../' }, 'https://team.example', open), false)
})

test('research accelerator opens the composer', () => {
  let path
  const item = shortcuts({ t, visit: value => { path = value } }).find(i => i.accelerator === 'CmdOrCtrl+Shift+R')
  item.click()
  assert.equal(path, '/research/new')
})

test('updates wait for explicit restart', async () => {
  const updater = new EventEmitter()
  let installed = false, response = 1
  updater.checkForUpdates = async () => {}
  updater.quitAndInstall = () => { installed = true }
  updates(updater, { showMessageBox: async () => ({ response }) }, t)
  assert.equal(updater.autoInstallOnAppQuit, false)
  assert.equal(updater.allowDowngrade, false)
  const ready = updater.listeners('update-downloaded')[0]
  await ready()
  assert.equal(installed, false)
  response = 0
  await ready()
  assert.equal(installed, true)
})

test('every installation sends the same update ID, starting with the first check', () => {
  let sent
  const updater = Object.assign(new EventEmitter(), { async checkForUpdates() { sent = this.requestHeaders } })
  updates(updater, {}, key => key)
  // electron-updater writes these over the random ID that it makes up.
  assert.deepEqual(sent, { 'x-user-staging-id': '00000000-0000-0000-0000-000000000000' })
})
