const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto')
const { loginOrigin, origin } = require('./security')

const secrets = ['accessToken', 'refreshToken', 'idToken', 'sessionCookie']
const prefix = 'enc:v1:'

function sharedAccountsPath(env = process.env, platform = process.platform, home = os.homedir()) {
  if (typeof env.BLASTO_SHARED_ACCOUNTS_PATH === 'string' && env.BLASTO_SHARED_ACCOUNTS_PATH.trim()) {
    return path.resolve(env.BLASTO_SHARED_ACCOUNTS_PATH.trim())
  }
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Blasto', 'shared-accounts.json')
  if (platform === 'win32') {
    const root = env.APPDATA || path.join(home, 'AppData', 'Roaming')
    return path.join(root, 'Blasto', 'shared-accounts.json')
  }
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Blasto', 'shared-accounts.json')
}

function accountId(baseUrl, emailOrSubject) {
  const base = loginOrigin(baseUrl)
  const subject = typeof emailOrSubject === 'string' ? emailOrSubject.trim() : ''
  if (!base || !subject || subject.length > 320 || /[|\x00-\x1f]/.test(subject)) return
  return base + '|' + subject
}

function emptyStore() {
  return { schemaVersion: 1, activeAccountId: null, accounts: [] }
}

function text(value, max = 2048) {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f]/.test(value) ? value : ''
}

function stamp(value) {
  if (Number.isFinite(value) && value > 0) return value
  if (typeof value === 'string' && value) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  try { fs.chmodSync(dir, 0o700) } catch {}
}

function atomicWrite(file, data, mode = 0o600) {
  const tmp = file + '.' + randomBytes(8).toString('hex') + '.tmp'
  fs.writeFileSync(tmp, data, { mode })
  fs.renameSync(tmp, file)
  try { fs.chmodSync(file, mode) } catch {}
}

function loadKey(dir) {
  const file = path.join(dir, 'shared-accounts.key')
  try {
    fs.writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  const key = fs.readFileSync(file)
  if (key.length !== 32) throw new Error('Shared account key is invalid')
  try { fs.chmodSync(file, 0o600) } catch {}
  return key
}

function encrypt(value, key) {
  if (typeof value !== 'string' || !value) return ''
  if (value.startsWith(prefix)) return value
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return prefix + iv.toString('base64') + ':' + cipher.getAuthTag().toString('base64') + ':' + ciphertext.toString('base64')
}

function decrypt(value, key) {
  if (typeof value !== 'string' || !value) return ''
  if (!value.startsWith(prefix)) return value
  const parts = value.slice(prefix.length).split(':')
  if (parts.length !== 3) return ''
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[0], 'base64'))
    decipher.setAuthTag(Buffer.from(parts[1], 'base64'))
    return Buffer.concat([decipher.update(Buffer.from(parts[2], 'base64')), decipher.final()]).toString('utf8')
  } catch { return '' }
}

function protectTokens(tokens, key, hide) {
  const next = { accessToken: '', refreshToken: '', expiresAt: stamp(tokens?.expiresAt) || 0 }
  for (const name of secrets) {
    const value = text(tokens?.[name], 16384)
    if (value) next[name] = hide ? encrypt(value, key) : decrypt(value, key)
    else if (name === 'idToken' || name === 'sessionCookie') next[name] = ''
  }
  return next
}

function publicAccount(account) {
  return {
    id: account.id,
    baseUrl: account.baseUrl,
    coreUrl: account.coreUrl,
    email: account.email,
    displayName: account.displayName,
    avatarUrl: account.avatarUrl,
    addedAt: account.addedAt,
    lastUsedAt: account.lastUsedAt
  }
}

function subjectFromIdToken(token) {
  try {
    const claims = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'))
    return text(claims?.sub, 320)
  } catch { return '' }
}

function readAccount(raw, key) {
  if (!raw || typeof raw !== 'object') return
  const baseUrl = loginOrigin(raw.baseUrl)
  const email = text(raw.email, 320)
  const subject = text(raw.subject, 320) || subjectFromIdToken(raw.tokens?.idToken) || email ||
    text(raw.id, 400).split('|')[1] || ''
  const id = accountId(baseUrl, email || subject)
  if (!id) return
  const tokens = protectTokens(raw.tokens || {}, key, false)
  if (!tokens.accessToken && !tokens.refreshToken) return
  return {
    id, baseUrl,
    coreUrl: origin(raw.coreUrl) || '',
    email, subject,
    displayName: text(raw.displayName, 200),
    avatarUrl: text(raw.avatarUrl, 2048),
    tokens,
    addedAt: stamp(raw.addedAt) || Date.now(),
    lastUsedAt: stamp(raw.lastUsedAt) || stamp(raw.addedAt) || Date.now()
  }
}

function createAccountStore(file = sharedAccountsPath()) {
  const dir = path.dirname(file)
  let cache = emptyStore()
  let key
  let watcher
  const listeners = new Set()

  function ready() {
    ensureDir(dir)
    key ??= loadKey(dir)
    return key
  }

  function read() {
    ready()
    let raw
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')) }
    catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
      cache = emptyStore()
      return cache
    }
    if (raw?.schemaVersion !== 1 || !Array.isArray(raw.accounts)) {
      cache = emptyStore()
      return cache
    }
    const accounts = raw.accounts.map(account => readAccount(account, key)).filter(Boolean)
    const active = accounts.some(account => account.id === raw.activeAccountId) ? raw.activeAccountId : null
    cache = { schemaVersion: 1, activeAccountId: active, accounts }
    return cache
  }

  function write(next) {
    ready()
    const payload = {
      schemaVersion: 1,
      activeAccountId: next.activeAccountId && next.accounts.some(account => account.id === next.activeAccountId)
        ? next.activeAccountId : null,
      accounts: next.accounts.map(account => ({
        id: account.id,
        baseUrl: account.baseUrl,
        coreUrl: account.coreUrl || '',
        email: account.email || '',
        subject: account.subject || '',
        displayName: account.displayName || '',
        avatarUrl: account.avatarUrl || '',
        tokens: protectTokens(account.tokens, key, true),
        addedAt: account.addedAt,
        lastUsedAt: account.lastUsedAt
      }))
    }
    atomicWrite(file, JSON.stringify(payload))
    cache = {
      schemaVersion: 1,
      activeAccountId: payload.activeAccountId,
      accounts: payload.accounts.map(account => readAccount(account, key)).filter(Boolean)
    }
    return cache
  }

  function notify() {
    const snapshot = list()
    for (const listener of listeners) listener(snapshot)
  }

  function list() {
    const state = read()
    return {
      schemaVersion: 1,
      activeAccountId: state.activeAccountId,
      accounts: state.accounts.map(publicAccount)
    }
  }

  function active() {
    const state = read()
    return state.accounts.find(account => account.id === state.activeAccountId) ||
      [...state.accounts].sort((a, b) => b.lastUsedAt - a.lastUsedAt)[0] || null
  }

  function upsert(input, { activate = true } = {}) {
    const state = read()
    const now = Date.now()
    const email = text(input.email, 320)
    const subject = text(input.subject, 320) || subjectFromIdToken(input.tokens?.idToken) || email ||
      text(input.id, 400).split('|')[1]
    const id = accountId(input.baseUrl, email || subject)
    if (!id) throw new TypeError('account')
    const previous = state.accounts.find(account => account.id === id)
    const account = {
      id,
      baseUrl: loginOrigin(input.baseUrl),
      coreUrl: origin(input.coreUrl) || previous?.coreUrl || '',
      email: email || previous?.email || '',
      subject: subject || previous?.subject || '',
      displayName: text(input.displayName, 200) || previous?.displayName || email || subject,
      avatarUrl: text(input.avatarUrl, 2048) || previous?.avatarUrl || '',
      tokens: {
        accessToken: text(input.tokens?.accessToken, 16384) || previous?.tokens.accessToken || '',
        refreshToken: text(input.tokens?.refreshToken, 16384) || previous?.tokens.refreshToken || '',
        expiresAt: stamp(input.tokens?.expiresAt) || previous?.tokens.expiresAt || 0,
        idToken: text(input.tokens?.idToken, 16384) || previous?.tokens.idToken || '',
        sessionCookie: text(input.tokens?.sessionCookie, 16384) || previous?.tokens.sessionCookie || ''
      },
      addedAt: previous?.addedAt || now,
      lastUsedAt: now
    }
    if (!account.tokens.accessToken && !account.tokens.refreshToken) throw new TypeError('tokens')
    const accounts = [...state.accounts.filter(item => item.id !== id), account]
    write({ schemaVersion: 1, activeAccountId: activate ? id : state.activeAccountId, accounts })
    return account
  }

  function setActive(id) {
    const state = read()
    const account = state.accounts.find(item => item.id === id)
    if (!account) return null
    account.lastUsedAt = Date.now()
    write({ ...state, activeAccountId: id, accounts: state.accounts })
    return account
  }

  function remove(id) {
    const state = read()
    const accounts = state.accounts.filter(account => account.id !== id)
    const activeAccountId = state.activeAccountId === id
      ? ([...accounts].sort((a, b) => b.lastUsedAt - a.lastUsedAt)[0]?.id || null)
      : state.activeAccountId
    write({ schemaVersion: 1, activeAccountId, accounts })
    return active()
  }

  function clear() {
    write(emptyStore())
  }

  function watch(listener) {
    if (typeof listener === 'function') listeners.add(listener)
    if (watcher) return () => listeners.delete(listener)
    ready()
    try {
      watcher = fs.watch(dir, (_, name) => {
        if (!name || name === path.basename(file) || name === 'shared-accounts.key') {
          try { read(); notify() } catch {}
        }
      })
      watcher.unref?.()
    } catch {}
    return () => listeners.delete(listener)
  }

  function close() {
    watcher?.close()
    watcher = undefined
    listeners.clear()
  }

  read()
  return { path: file, list, active, upsert, setActive, remove, clear, watch, close, reload: read }
}

module.exports = {
  sharedAccountsPath, accountId, createAccountStore, encrypt, decrypt, secrets
}
