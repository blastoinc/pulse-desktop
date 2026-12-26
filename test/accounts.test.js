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
