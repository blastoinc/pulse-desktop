const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { sharedAccountsPath, accountId, createAccountStore } = require('../src/main/accounts')
const { normalizeBlastoUrl, loginOrigin } = require('../src/main/security')
const { migrate } = require('../src/main/store')

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blasto-accounts-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('shared account paths follow the OS and the test override', () => {
  assert.equal(
    sharedAccountsPath({}, 'darwin', '/Users/chris'),
    '/Users/chris/Library/Application Support/Blasto/shared-accounts.json'
  )
  assert.equal(
    sharedAccountsPath({ APPDATA: path.join('C:', 'Users', 'chris', 'AppData', 'Roaming') }, 'win32', path.join('C:', 'Users', 'chris')),
    path.join('C:', 'Users', 'chris', 'AppData', 'Roaming', 'Blasto', 'shared-accounts.json')
  )
  assert.equal(
    sharedAccountsPath({ XDG_CONFIG_HOME: '/tmp/xdg' }, 'linux', '/home/chris'),
    '/tmp/xdg/Blasto/shared-accounts.json'
  )
  assert.equal(
    sharedAccountsPath({}, 'linux', '/home/chris'),
    '/home/chris/.config/Blasto/shared-accounts.json'
  )
  assert.equal(
    sharedAccountsPath({ BLASTO_SHARED_ACCOUNTS_PATH: '/tmp/custom-accounts.json' }, 'linux', '/home/chris'),
    path.resolve('/tmp/custom-accounts.json')
  )
})

test('bare hostnames become HTTPS and explicit local HTTP is allowed', () => {
  assert.equal(normalizeBlastoUrl('pulse.team.example'), 'https://pulse.team.example')
  assert.equal(normalizeBlastoUrl('https://pulse.team.example/'), 'https://pulse.team.example')
  assert.equal(normalizeBlastoUrl('pulse.team.example:8443'), 'https://pulse.team.example:8443')
  assert.equal(normalizeBlastoUrl('pulse.team.example:8443/'), 'https://pulse.team.example:8443')
  assert.equal(normalizeBlastoUrl('localhost:8080'), 'https://localhost:8080')
  assert.equal(normalizeBlastoUrl('file:///etc/passwd'), undefined)
  assert.equal(normalizeBlastoUrl('http://localhost:8080'), 'http://localhost:8080')
  assert.equal(normalizeBlastoUrl('http://127.0.0.1'), 'http://127.0.0.1')
  assert.equal(normalizeBlastoUrl('http://pulse.team.example'), undefined)
  assert.equal(normalizeBlastoUrl('https://pulse.team.example/path'), undefined)
  assert.equal(loginOrigin('http://localhost'), 'http://localhost')
  assert.equal(migrate({}).workspace, '')
  assert.equal(migrate({}).lastUrl, '')
})

test('shared accounts encrypt tokens and restore the active account', t => {
  const dir = scratch(t)
  const file = path.join(dir, 'Blasto', 'shared-accounts.json')
  const store = createAccountStore(file)
  const saved = store.upsert({
    baseUrl: 'https://pulse.team.example',
    coreUrl: 'https://core.team.example',
    email: 'chris@example.org',
    displayName: 'Chris',
    subject: 'user-1',
    tokens: {
      accessToken: 'access-secret',
      refreshToken: 'refresh-secret',
      expiresAt: Date.now() + 60000,
      idToken: 'id-secret',
      sessionCookie: 'cookie-secret'
    }
  })
  assert.equal(saved.id, accountId('https://pulse.team.example', 'chris@example.org'))
  assert.equal(saved.subject, 'user-1')
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(disk.schemaVersion, 1)
  assert.equal(disk.activeAccountId, saved.id)
  assert.match(disk.accounts[0].tokens.accessToken, /^enc:v1:/)
  assert.match(disk.accounts[0].tokens.refreshToken, /^enc:v1:/)
  assert.match(disk.accounts[0].tokens.idToken, /^enc:v1:/)
  assert.match(disk.accounts[0].tokens.sessionCookie, /^enc:v1:/)
  assert.doesNotMatch(JSON.stringify(disk), /access-secret|refresh-secret|id-secret|cookie-secret/)
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.equal(fs.statSync(path.join(path.dirname(file), 'shared-accounts.key')).mode & 0o777, 0o600)
  assert.equal(fs.readFileSync(path.join(path.dirname(file), 'shared-accounts.key')).length, 32)

  const again = createAccountStore(file)
  const active = again.active()
  assert.equal(active.email, 'chris@example.org')
  assert.equal(active.subject, 'user-1')
  assert.equal(active.tokens.accessToken, 'access-secret')
  assert.equal(active.tokens.refreshToken, 'refresh-secret')
  assert.equal(again.list().accounts[0].tokens, undefined)

  again.upsert({
    baseUrl: 'https://other.team.example',
    email: 'other@example.org',
    displayName: 'Other',
    tokens: { accessToken: 'second', refreshToken: 'second-refresh', expiresAt: Date.now() + 60000 }
  })
  assert.equal(again.list().accounts.length, 2)
  again.setActive(saved.id)
  assert.equal(again.active().id, saved.id)
  again.remove(saved.id)
  assert.equal(again.active().email, 'other@example.org')
  again.clear()
  assert.equal(again.active(), null)
  store.close()
  again.close()
})

const account = (name, patch = {}) => ({
  baseUrl: 'https://' + name + '.example', coreUrl: 'https://core.example', email: name + '@example.org',
  tokens: { accessToken: name + '-access', refreshToken: name + '-refresh', expiresAt: 2000000000000 }, ...patch
})

test('a change waits for the lock of another app and clears an abandoned one', t => {
  const file = path.join(scratch(t), 'Blasto', 'shared-accounts.json')
  const store = createAccountStore(file)
  const lock = file + '.lock'
  fs.writeFileSync(lock, '')
  const old = new Date(Date.now() - 6000)
  fs.utimesSync(lock, old, old)
  store.upsert(account('one'))
  assert.equal(store.list().accounts.length, 1)
  assert.equal(fs.existsSync(lock), false)

  // Another process holds the lock, adds an account, then lets go. Both accounts must remain.
  const script = `
    const fs = require('node:fs')
    const [file] = process.argv.slice(1)
    const handle = fs.openSync(file + '.lock', 'wx')
    process.stdout.write('held')
    setTimeout(() => {
      const state = JSON.parse(fs.readFileSync(file, 'utf8'))
      state.accounts.push({ ...state.accounts[0], id: 'https://other.example|other@example.org',
        baseUrl: 'https://other.example', email: 'other@example.org' })
      fs.writeFileSync(file, JSON.stringify(state))
      fs.closeSync(handle)
      fs.unlinkSync(file + '.lock')
    }, 300)`
  const child = require('node:child_process').spawn(process.execPath, ['-e', script, file])
  const done = new Promise(resolve => child.on('close', resolve))
  return new Promise(resolve => child.stdout.once('data', resolve)).then(() => {
    store.upsert(account('two'))
    assert.deepEqual(store.list().accounts.map(item => item.email).sort(),
      ['one@example.org', 'other@example.org', 'two@example.org'])
    return done
  }).finally(() => store.close())
})

test('details from other Blasto apps stay, and new tokens replace the old set', t => {
  const file = path.join(scratch(t), 'shared-accounts.json')
  const store = createAccountStore(file)
  const saved = store.upsert(account('one', { clientId: 'vibe-desktop' }))
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'))
  disk.accounts[0].team = 'blue'
  disk.accounts[0].tokens.scope = 'openid'
  disk.accounts[0].addedAt = '2026-01-02T03:04:05.000Z'
  fs.writeFileSync(file, JSON.stringify(disk))
  store.setActive(saved.id)
  const kept = JSON.parse(fs.readFileSync(file, 'utf8')).accounts[0]
  assert.equal(kept.team, 'blue')
  assert.equal(kept.tokens.scope, 'openid')
  assert.equal(kept.clientId, 'vibe-desktop')
  assert.equal(kept.addedAt, Date.parse('2026-01-02T03:04:05.000Z'))
  assert.equal(store.list().accounts[0].clientId, undefined)

  store.upsert(account('one', { clientId: 'pulse-desktop', tokens: { accessToken: 'a', refreshToken: 'b', idToken: 'id', expiresAt: 1 } }))
  store.upsert(account('one', { clientId: 'pulse-desktop', tokens: { accessToken: 'c', refreshToken: 'd', expiresAt: 2 } }))
  const [next] = store.all()
  assert.deepEqual([next.clientId, next.team, next.tokens.accessToken, next.tokens.refreshToken, next.tokens.idToken],
    ['pulse-desktop', 'blue', 'c', 'd', ''])
  store.close()
})

test('renewals leave the active account alone and an ended session removes only its own tokens', t => {
  const store = createAccountStore(path.join(scratch(t), 'shared-accounts.json'))
  const one = store.upsert(account('one'))
  const two = store.upsert(account('two'))
  store.upsert(account('one', { tokens: { accessToken: 'new', refreshToken: 'newer', expiresAt: 1 } }), { activate: false })
  assert.equal(store.active().id, two.id)
  store.remove(one.id, 'one-refresh')
  assert.equal(store.list().accounts.length, 2)
  store.remove(one.id, 'newer')
  assert.deepEqual(store.list().accounts.map(item => item.id), [two.id])
  assert.deepEqual(store.clear().map(item => item.tokens.accessToken), ['two-access'])
  assert.equal(store.active(), null)
  store.close()
})

test('reading accounts does not change file permissions again', { skip: process.platform === 'win32' }, t => {
  const store = createAccountStore(path.join(scratch(t), 'shared-accounts.json'))
  store.upsert(account('one'))
  const original = fs.chmodSync
  let changes = 0
  fs.chmodSync = (...values) => { changes++; return original(...values) }
  t.after(() => { fs.chmodSync = original })
  store.list()
  store.active()
  assert.equal(changes, 0)
  store.close()
})

test('login shell keeps one Blasto URL field and hides retry until an error', () => {
  const html = fs.readFileSync('src/renderer/shell.html', 'utf8')
  const js = fs.readFileSync('src/renderer/shell.js', 'utf8')
  assert.match(html, /data-key="blastoUrl"/)
  assert.match(html, /data-key="moreOptions"/)
  assert.match(html, /data-key="qrSignIn"/)
  assert.match(html, /id="login"[^>]*method="post"/)
  assert.match(html, /id="password-login"[^>]*method="post"/)
  assert.match(html, /name="username"[^>]*autocomplete="username"/)
  assert.match(html, /name="password"[^>]*autocomplete="current-password"/)
  assert.match(html, /id="password-submit"[^>]*type="submit"|type="submit"[^>]*id="password-submit"/)
  assert.doesNotMatch(html, /autocomplete="off"/)
  assert.match(html, /id="more"[^>]*hidden/)
  assert.doesNotMatch(html, /pulse\.blasto\.dev|core\.blasto\.dev|vibe\.blasto\.dev/)
  assert.match(js, /strings.retry/)
  assert.match(js, /failed \|\| state.status === 'offline' \? 'retry' : 'ssoSignIn'/)
})

test('a key file that another app is still writing is waited for, but not one it abandoned', t => {
  const dir = scratch(t)
  const file = path.join(dir, 'shared-accounts.json'), keyFile = path.join(dir, 'shared-accounts.key')
  const account = {
    baseUrl: 'https://one.example.test', coreUrl: 'https://core.example.test', email: 'ada@example.test', sub: 'ada',
    subject: 'ada', id: 'https://one.example.test|ada@example.test', tokens: { accessToken: 'one', refreshToken: 'two', expiresAt: Date.now() }
  }
  const key = require('node:crypto').randomBytes(32)
  fs.writeFileSync(keyFile, '')
  const writer = require('node:child_process').spawn(process.execPath,
    ['-e', "setTimeout(() => require('node:fs').writeFileSync(process.argv[1], Buffer.from(process.argv[2], 'hex')), 100)",
      keyFile, key.toString('hex')])
  t.after(() => writer.kill())
  createAccountStore(file).upsert(account)
  assert.deepEqual(fs.readFileSync(keyFile), key)
  assert.equal(createAccountStore(file).active().tokens.accessToken, 'one')
  fs.writeFileSync(keyFile, '')
  const old = new Date(Date.now() - 60000)
  fs.utimesSync(keyFile, old, old)
  const started = Date.now()
  assert.throws(() => createAccountStore(file).upsert(account))
  assert.ok(Date.now() - started < 4000)
})

test('tokens renewed for an account that is no longer open are saved without opening it', t => {
  const file = path.join(scratch(t), 'shared-accounts.json')
  const store = createAccountStore(file)
  const make = name => ({
    id: 'https://one.example.test|' + name, baseUrl: 'https://one.example.test', coreUrl: 'https://core.example.test', email: name,
    displayName: name, avatarUrl: '', sub: name, subject: name, clientId: 'first-app',
    tokens: { accessToken: name + '-access', refreshToken: name + '-refresh', expiresAt: 1000 }
  })
  store.upsert(make('ada@example.test'))
  store.upsert(make('bob@example.test'))
  const read = () => {
    const fresh = createAccountStore(file)
    return [fresh.active().email, fresh.all().find(account => account.email === 'ada@example.test')]
  }
  const renewed = { access: 'new', refresh: 'next', idToken: 'id', expires: Date.now() + 300000, clientId: 'second-app' }
  store.renew('unknown', renewed)
  store.renew(null, renewed)
  assert.equal(read()[1].tokens.accessToken, 'ada@example.test-access')
  store.renew('ada@example.test-refresh', renewed)
  const [active, ada] = read()
  assert.equal(active, 'bob@example.test')
  assert.deepEqual([ada.tokens.accessToken, ada.tokens.refreshToken, ada.tokens.idToken, ada.clientId], ['new', 'next', 'id', 'second-app'])
  // Newer tokens and a removed account both stay as they are.
  store.renew('ada@example.test-refresh', { ...renewed, access: 'late' })
  assert.equal(read()[1].tokens.accessToken, 'new')
  store.remove(ada.id)
  store.renew('next', renewed)
  assert.equal(read()[1], undefined)
})
