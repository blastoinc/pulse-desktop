const test = require('node:test')
const assert = require('node:assert/strict')
const { encode } = require('../src/shared/qrcode')
const { qrPayload, sessionFromApproval, createQrClient } = require('../src/main/qr')

test('QR payloads follow the canonical v=1 approve and link URLs', () => {
  assert.equal(
    qrPayload('https://core.team.example', 'approve', 'challenge-1'),
    'blasto://qr-login?v=1&core=https%3A%2F%2Fcore.team.example&mode=approve&challenge=challenge-1'
  )
  assert.equal(
    qrPayload('https://core.team.example', 'link', 'link-code-1'),
    'blasto://qr-login?v=1&core=https%3A%2F%2Fcore.team.example&mode=link&code=link-code-1'
  )
  assert.equal(qrPayload('http://core.team.example', 'approve', 'challenge-1'), undefined)
  assert.equal(qrPayload('https://core.team.example', 'approve', 'short'), undefined)
})

test('QR matrices keep finder patterns and encode the login payload', () => {
  const payload = qrPayload('https://core.team.example', 'approve', 'challenge-1')
  const modules = encode(payload)
  assert.equal(modules.length, modules[0].length)
  assert.ok(modules.length >= 21)
  for (const [x, y] of [[0, 0], [modules.length - 7, 0], [0, modules.length - 7]]) {
    assert.equal(modules[y][x], true)
    assert.equal(modules[y + 1][x + 1], false)
    assert.equal(modules[y + 3][x + 3], true)
  }
  const long = qrPayload('https://core.customer-self-hosted.example', 'approve', 'challenge-identifier-01')
  const large = encode(long)
  assert.ok(large.length >= 45)
  const bits = 0x07c94
  for (let i = 0; i < 18; i++) {
    const bit = ((bits >>> i) & 1) === 1
    const row = Math.floor(i / 3)
    const col = i % 3
    if (large.length === 45) {
      assert.equal(large[45 - 11 + col][row], bit)
      assert.equal(large[row][45 - 11 + col], bit)
    }
  }
})

test('QR format bits name the mask in the order that scanners read', () => {
  // Published format strings for error correction level M and masks 0 to 7, most significant bit first.
  const known = ['101010000010010', '101000100100101', '101111001111100', '101101101001011',
    '100010111111001', '100000011001110', '100111110010111', '100101010100000']
  for (const text of [qrPayload('https://core.team.example', 'approve', 'challenge-1'),
    qrPayload('https://core.customer-self-hosted.example', 'approve', 'challenge-identifier-01')]) {
    const modules = encode(text)
    const size = modules.length
    const bits = cells => cells.map(([row, col]) => modules[row][col] ? '1' : '0').join('')
    const first = bits([[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]])
    const second = bits([...Array.from({ length: 7 }, (_, i) => [size - 1 - i, 8]),
      ...Array.from({ length: 8 }, (_, i) => [8, size - 8 + i])])
    assert.ok(known.includes(first), first)
    assert.equal(second, first)
  }
})

test('approve mode creates a challenge, polls with the poll token and reads approved tokens', async () => {
  const calls = []
  const client = createQrClient({
    coreUrl: 'https://core.team.example',
    request: async (url, options) => {
      calls.push({ url, options })
      if (url.endsWith('/api/auth/qr/create')) {
        assert.deepEqual(options.body, { mode: 'approve' })
        return { status: 200, data: { challengeId: 'challenge-1', pollToken: 'poll-token-1', expiresIn: 90 } }
      }
      assert.match(url, /\/api\/auth\/qr\/status\?challengeId=challenge-1$/)
      assert.equal(options.headers['X-QR-Poll-Token'], 'poll-token-1')
      return {
        status: 200,
        data: {
          status: 'approved',
          access_token: 'access-token',
          refresh_token: 'refresh-token',
          expires_in: 300,
          email: 'chris@example.org',
          sub: 'user-1'
        }
      }
    }
  })
  const challenge = await client.create('approve')
  assert.equal(challenge.payload, qrPayload('https://core.team.example', 'approve', 'challenge-1'))
  assert.ok(challenge.modules.length >= 21)
  const approved = await client.status(challenge)
  const session = sessionFromApproval(approved, 'https://pulse.team.example', 'https://core.team.example')
  assert.equal(session.access, 'access-token')
  assert.equal(session.refresh, 'refresh-token')
  assert.equal(session.email, 'chris@example.org')
  assert.equal(session.sub, 'user-1')
  assert.equal(calls.length, 2)
})

test('QR sign-in reads the replies that Core sends and asks for tokens of this app', async () => {
  const jwt = claims => ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'x'].join('.')
  const access = jwt({ sub: 'user-1', email: 'chris@example.org', azp: 'pulse-desktop' })
  const expiresAt = '2030-01-01T00:00:00Z'
  const asked = []
  const client = createQrClient({
    coreUrl: 'https://core.team.example', clientId: 'pulse-desktop', accessToken: 'access-token',
    request: async (url, options) => {
      asked.push(url)
      if (options.method === 'GET') {
        return { status: 200, data: { status: 'approved', email: 'chris@example.org', displayName: 'Chris',
          tokens: { accessToken: access, refreshToken: 'refresh-token', expiresAt } } }
      }
      return { status: 200, data: options.body.mode === 'link'
        ? { challengeId: 'challenge-2', expiresAt, qrUri: 'blasto://qr-login?v=1&core=https%3A%2F%2Fcore.team.example&mode=link&code=link-code-2' }
        : { challengeId: 'challenge-1', pollToken: 'poll-token-1', expiresAt } }
    }
  })
  assert.equal((await client.create('link')).payload, qrPayload('https://core.team.example', 'link', 'link-code-2'))
  const challenge = await client.create('approve')
  assert.equal(challenge.expiresAt, Date.parse(expiresAt))
  const session = sessionFromApproval(await client.status(challenge), 'https://pulse.team.example', 'https://core.team.example')
  assert.equal(new URL(asked.at(-1)).searchParams.get('clientId'), 'pulse-desktop')
  assert.deepEqual([session.access, session.refresh, session.sub, session.displayName, session.expires],
    [access, 'refresh-token', 'user-1', 'Chris', Date.parse(expiresAt)])
})

test('another way to sign in cancels a QR code that is still loading', () => {
  const main = require('node:fs').readFileSync('src/main/index.js', 'utf8')
  const body = name => main.slice(main.indexOf('async function ' + name), main.indexOf('\n}\n', main.indexOf('async function ' + name)))
  for (const name of ['passwordLogin', 'switchAccount', 'leave']) assert.match(body(name), /stopQr\(\)/, name)
  assert.match(main.slice(main.indexOf("handle('desktop:connect'"), main.indexOf("handle('desktop:qr-start'")), /stopQr\(\)/)
  const start = body('startApproveQr')
  assert.ok(start.indexOf('const ticket = qrFlow') < start.indexOf('await probe'))
  assert.match(start, /await probe\(base\)\n  if \(ticket !== qrFlow\) return \{ cancelled: true \}/)
})

test('a password sign-in that was replaced never opens its workspace', () => {
  const main = require('node:fs').readFileSync('src/main/index.js', 'utf8')
  const start = main.indexOf('async function passwordLogin')
  const body = main.slice(start, main.indexOf('\n}\n', start))
  assert.ok(body.indexOf('const ticket = loginFlow') < body.indexOf('await probe'))
  assert.equal(body.match(/ticket !== loginFlow\) return \{ cancelled: true \}/g).length, 2)
  // Settings follow the new workspace only once its sign-in has worked.
  assert.ok(body.indexOf('store.connect(base)') > body.indexOf('if (!response.ok)'))
})

test('a password sign-in drops the previous Core session only once it worked', () => {
  const main = require('node:fs').readFileSync('src/main/index.js', 'utf8')
  const start = main.indexOf('async function passwordLogin')
  const body = main.slice(start, main.indexOf('\n}\n', start))
  const forget = body.indexOf('sso.forget()')
  assert.ok(forget > body.indexOf('if (!response.ok)') && forget < body.indexOf('keepWorkspace()'))
  assert.doesNotMatch(body, /persistAccount/)
  assert.match(main, /if \(webContentsId !== undefined\) \{\n        keepWorkspace\(\)/)
})

test('an approved QR sign-in stops at every step once it was replaced', async () => {
  const main = require('node:fs').readFileSync('src/main/index.js', 'utf8')
  const start = main.indexOf('async function finishQrLogin(')
  const source = main.slice(start, main.indexOf('\n}\n', start) + 3)
  const run = async stop => {
    const steps = []
    let wanted = true
    const step = name => async () => {
      steps.push(name)
      if (name === stop) wanted = false
      return true
    }
    const finish = new Function('store', 'sso', 'restoreCookie', 'persistAccount', 'load', 'header', 'refresh',
      'let safe, status, addingAccount\n' + source + '\nreturn finishQrLogin')(
      { connect() {} }, { find: step('find'), accept: step('accept') }, step('cookie'), step('save'), step('load'), null, () => {})
    const opened = await finish({ workspace: 'https://pulse.team.example', sessionCookie: 'cookie' }, () => wanted)
    return [opened, ...steps]
  }
  assert.deepEqual(await run(), [true, 'find', 'accept', 'cookie', 'save', 'load'])
  assert.deepEqual(await run('find'), [false, 'find'])
  assert.deepEqual(await run('accept'), [false, 'find', 'accept'])
  assert.deepEqual(await run('cookie'), [false, 'find', 'accept', 'cookie'])
  assert.deepEqual(await run('save'), [false, 'find', 'accept', 'cookie', 'save'])
})

test('a recovery reset keeps saved accounts closed until the person chooses one', () => {
  const main = require('node:fs').readFileSync('src/main/index.js', 'utf8')
  const reset = main.slice(main.indexOf("handle('desktop:reset'"), main.indexOf("handle('pulse:score'"))
  assert.ok(reset.indexOf('store.reset()') < reset.indexOf('accountsPaused: true'))
  assert.match(main, /const keepsAccountsClosed = \(\) => usesLocalWorkspace\(\) \|\| config\(\)\.accountsPaused/)
  for (const name of ['switchAccount', 'persistAccount', 'keepWorkspace']) {
    const start = main.indexOf('function ' + name + '(')
    assert.match(main.slice(start, main.indexOf('\n}\n', start)), /accountsPaused: false/, name)
  }
})

test('link mode creates a device code and sends the current access token', async () => {
  const client = createQrClient({
    coreUrl: 'https://core.team.example',
    accessToken: 'access-token',
    request: async (url, options) => {
      assert.equal(url, 'https://core.team.example/api/auth/qr/create')
      assert.deepEqual(options.body, { mode: 'link' })
      assert.equal(options.headers.Authorization, 'Bearer access-token')
      return { status: 200, data: { code: 'link-code-1', expiresAt: Date.now() + 60000 } }
    }
  })
  const challenge = await client.create('link')
  assert.equal(challenge.payload, qrPayload('https://core.team.example', 'link', 'link-code-1'))
})

test('larger codes draw the alignment patterns that cross the timing lines', () => {
  const modules = encode('x'.repeat(150))
  const centers = { 45: 22, 49: 24, 53: 26, 57: 28 }
  const middle = centers[modules.length]
  assert.ok(middle, 'size ' + modules.length)
  for (const [x, y] of [[middle, 6], [6, middle]]) {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        assert.equal(modules[y + dy][x + dx], Math.max(Math.abs(dx), Math.abs(dy)) !== 1, [x + dx, y + dy].join())
      }
    }
  }
})

test('adding an account keeps the previous one closed until the new one is saved', () => {
  const main = require('node:fs').readFileSync('src/main/index.js', 'utf8')
  const body = name => main.slice(main.indexOf('async function ' + name), main.indexOf('\n}\n', main.indexOf('async function ' + name)))
  assert.doesNotMatch(body('connect'), /addingAccount = false/)
  assert.match(body('persistAccount'), /accounts\.upsert\([\s\S]*if \(activate\) \{\n    addingAccount = false/)
  assert.match(body('leave'), /addingAccount = false/)
})

test('saved accounts do not replace a workspace that was opened without Core', () => {
  const main = require('node:fs').readFileSync('src/main/index.js', 'utf8')
  const body = name => main.slice(main.indexOf('function ' + name + '('), main.indexOf('\n}\n', main.indexOf('function ' + name + '(')))
  assert.match(body('passwordLogin'), /keepWorkspace\(\)/)
  assert.match(body('restoreOnce'), /!force && keepsAccountsClosed\(\)/)
  assert.match(main, /accounts\.active\(\) && !keepsAccountsClosed\(\)/)
  for (const name of ['passwordLogin', 'switchAccount', 'addAccount']) assert.match(body(name), /sso\.cancel\(\)/, name)
  // An older session is saved before the first window can treat an empty account file as a sign-out.
  assert.ok(main.indexOf('await importSession()') < main.indexOf('createWindow()\n    bind()'))
  assert.match(body('restoreOnce'), /config\(\)\.accountsImported && sso\?\.snapshot\(\)/)
})

test('an account change during a restoration runs right after it', async () => {
  const main = require('node:fs').readFileSync('src/main/index.js', 'utf8')
  const start = main.indexOf('function restoreSharedAccount(')
  const source = main.slice(start, main.indexOf('\n}\n', start) + 3)
  const runs = []
  const waiting = []
  const restore = new Function('restoreOnce', 'header', 'let restoring, restoreAgain\n' + source + '\nreturn restoreSharedAccount')(force => {
    runs.push(force)
    return new Promise(resolve => waiting.push(resolve))
  }, { update: () => { updates++ } })
  let updates = 0
  const turn = () => new Promise(resolve => setImmediate(resolve))
  const first = restore()
  await turn()
  restore(true)
  restore()
  waiting[0]()
  await turn()
  assert.deepEqual(runs, [false, true])
  assert.equal(updates, 0)
  waiting[1]()
  await first
  // The account list is refreshed even when nothing had to be restored.
  assert.equal(updates, 1)
  restore()
  await turn()
  assert.deepEqual(runs, [false, true, false])
})

test('returning to the window keeps a sign-in that is still being saved', async () => {
  const main = require('node:fs').readFileSync('src/main/index.js', 'utf8')
  const part = name => {
    const start = main.indexOf(name)
    return main.slice(start, main.indexOf('\n}\n', start) + 3)
  }
  const saved = [], events = []
  let session = null, cookieRead
  const accounts = {
    active: () => saved[0], all: () => saved, remove() {},
    upsert(entry) { saved.push({ ...entry, id: 'one' }) }
  }
  const sso = { snapshot: () => session, forget() { session = null; events.push('forgotten') } }
  const settings = { accountsImported: true, configured: true, workspace: 'https://pulse.team.example' }
  const app = new Function('accounts', 'sso', 'config', 'store', 'sessionCookie', 'showShell', 'keepsAccountsClosed',
    'let signingOut, addingAccount, safe, header, restoreAgain, pending, unsaved = false, loginFlow = 0, status = "online"\n' +
    ['async function persistAccount(', 'function sessionChanged(', 'function sameAccount(', 'async function restoreOnce('].map(part).join('\n') +
    '\nreturn { sessionChanged, restoreOnce }')(
    accounts, sso, () => settings, { save: values => Object.assign(settings, values) },
    () => new Promise(resolve => { cookieRead = resolve }), name => events.push(name), () => false)
  session = { workspace: 'https://pulse.team.example', sub: 'user-1', email: 'chris@example.org' }
  app.sessionChanged(session, 'signedIn')
  await app.restoreOnce(false)
  assert.deepEqual(events, [])
  cookieRead('')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(saved.length, 1)
  await app.restoreOnce(false)
  assert.deepEqual(events, [])
  // Once it was saved, a missing account is a sign-out from another Blasto app.
  saved.length = 0
  await app.restoreOnce(false)
  assert.deepEqual(events, ['forgotten', 'welcome'])
})

test('an expired QR code stops asking Core, also while Core does not answer', async () => {
  const main = require('node:fs').readFileSync('src/main/index.js', 'utf8')
  const start = main.indexOf('async function pollApproveQr(')
  const source = main.slice(start, main.indexOf('\n}\n', start) + 3)
  const run = async (expiresAt, status) => {
    const sent = [], timers = []
    const poll = new Function('qrChallenge', 'stopQr', 'sendQr', 'setTimeout',
      'let qrFlow = 1, qrTimer, loginFlow = 0\n' + source + '\nreturn pollApproveQr')(
      { client: { status }, expiresAt }, () => sent.push('stopped'), value => sent.push(value), next => { timers.push(next); return {} })
    await poll(1)
    return [sent, timers.length]
  }
  const offline = async () => { throw new Error('offline') }
  const pending = async () => ({ status: 'pending' })
  for (const status of [offline, pending]) {
    assert.deepEqual(await run(Date.now() + 60000, status), [[], 1])
    assert.deepEqual(await run(Date.now() - 1, status), [['stopped', { error: 'qrExpired' }], 0])
  }
})
