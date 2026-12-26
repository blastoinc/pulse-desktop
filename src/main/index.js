const electron = require('electron')
const { app, BaseWindow, WebContentsView, Menu, Notification, ipcMain, nativeTheme, shell, session, screen } = electron
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { partition, themePayload, syncHeaders, acceptLanguage } = require('./session')
const { canvas, read: readProfileTheme, write: writeProfileTheme } = require('./theme')
const { authFlows, parseAuthCallback } = require('./auth')
const { downloads } = require('./downloads')
const { preferences, workspaceOrigin, external, within, guard, normalizeBlastoUrl, loginOrigin } = require('./security')
const { loginPath, createRequest, ssoManager, discoverCore, tokenClient } = require('./sso')
const { createQrClient, createCoreRequest, sessionFromApproval } = require('./qr')
const { createStore, createVault, languages, themes } = require('./store')
const { createAccountStore } = require('./accounts')
const { register, helpRoutes } = require('./deep-links')
const { createSwitcher, installed } = require('./switcher')
const { attachHeader } = require('./header')
const { discover } = require('./api')
const { notify, handoff } = require('./notifications')
const { i18n, systemLanguages } = require('../shared/i18n')
const { menu, contextMenu } = require('./menu')
const { createTray } = require('./tray')
const { updates } = require('./updater')

// Packages run dist-app/main.js. Development runs src/main/index.js.
const compiled = path.basename(__dirname) === 'dist-app'
const appRoot = path.join(__dirname, compiled ? '.' : '..')
const asset = name => path.join(appRoot, '../assets', name)
const page = pathToFileURL(path.join(appRoot, 'renderer/shell.html')).href
const preload = path.join(appRoot, compiled ? 'preload.js' : 'preload/index.js')
const headerPage = pathToFileURL(path.join(appRoot, 'renderer/header.html')).href
const headerPreload = path.join(appRoot, compiled ? 'header-preload.js' : 'preload/header.js')
let workspaceContents, header, pendingOrigin
let win, store, tray, update, safe, quitting, pending, checked, accounts
let status = 'offline'
let addingAccount = false
let restoring, restoreAgain
// A new session that the shared account file does not hold yet.
let unsaved = false
let signingOut = false
let attempt = 0
let qrFlow = 0
let loginFlow = 0
let qrChallenge
let qrTimer
const coreRequest = () => createCoreRequest(electron.net)
const config = () => store.get()
const locale = () => i18n(config().language, systemLanguages(app))
const open = link => external(link) ? shell.openExternal(external(link)) : Promise.reject(new Error('URL'))
let isolated, lastLanguage, sso, themeTicket = 0
const auth = authFlows(locale)
// Core sign-in is unavailable during setup and recovery.
const ssoWorkspace = () => safe || !config().configured ? null : config().workspace
async function probe(base) {
  const token = base === ssoWorkspace() ? await sso.token() : null
  return discover(base, (url, options) => isolated.fetch(url, {
    ...options, headers: {
      ...options.headers, 'Accept-Language': acceptLanguage(locale().language),
      ...(token && { Authorization: 'Bearer ' + token })
    }
  }))
}
const switcher = createSwitcher({
  async request(url, options) {
    const base = ssoWorkspace()
    if (!within(url, base)) throw new Error('Inactive workspace')
    const token = await sso.token()
    if (base !== ssoWorkspace()) throw new Error('Workspace changed')
    if (token) options.headers.Authorization = 'Bearer ' + token
    return isolated.fetch(url, options)
  },
  changed: () => header?.update(),
  probe: scheme => installed(scheme, app),
  open: url => shell.openExternal(url)
})
function refreshApps(reason) {
  if (isWorkspace(workspaceContents) || switcher.state().suspended) return switcher.refresh(ssoWorkspace(), reason)
}
function bindOrigin(base) {
  if (!win) {
    pendingOrigin = base
    return
  }
  visit()
  if (safe || switcher.state().suspended) return
  if (base === config().workspace && isWorkspace(workspaceContents)) return refreshApps('focus')
  pending = undefined
  connect(base, true)
}
const timestamp = () => locale().format(Date.now())
const isWorkspace = contents => contents && contents === workspaceContents && !contents.isDestroyed() &&
  !safe && config().configured && contents.getURL().startsWith(config().workspace + '/')

function send(channel, payload) {
  if (!win || win.isDestroyed()) return
  const contents = workspaceContents
  if (contents.getURL() === page || isWorkspace(contents)) contents.send(channel, payload)
}

function appearance() {
  return themePayload(nativeTheme)
}

function paintWindow() {
  if (!win || win.isDestroyed()) return
  win.setBackgroundColor(canvas(nativeTheme.shouldUseDarkColors))
}

function applyPreference(preference) {
  store.save({ theme: preference, theme_preference: preference })
  if (nativeTheme.themeSource !== preference) nativeTheme.themeSource = preference
  paintWindow()
  syncTheme()
}

function syncTheme() {
  const payload = appearance()
  send('pulse:theme', payload)
  header?.update()
}

function workspaceRequest(url, options = {}) {
  return isolated.fetch(url, {
    credentials: 'include', redirect: 'error', cache: 'no-store', ...options,
    headers: { Accept: 'application/json', ...options.headers }
  })
}

async function pullProfileTheme() {
  const base = ssoWorkspace()
  if (!base) return
  const ticket = ++themeTicket
  const remote = await readProfileTheme(base, workspaceRequest)
  if (ticket !== themeTicket || base !== ssoWorkspace() || !remote) return
  if (remote.theme_preference !== config().theme) applyPreference(remote.theme_preference)
}

async function pushProfileTheme(preference) {
  const base = ssoWorkspace()
  if (!base) return { theme_preference: preference, synced: false }
  const ticket = ++themeTicket
  const remote = await writeProfileTheme(base, workspaceRequest, preference)
  if (ticket !== themeTicket || base !== ssoWorkspace()) return remote
  if (remote?.theme_preference && remote.theme_preference !== config().theme) applyPreference(remote.theme_preference)
  return remote
}

function findLabels() {
  const { t } = locale()
  return { find: t('find'), close: t('close') }
}

function syncLocale() {
  header.update()
  lastLanguage = locale().language
  send('pulse:find-labels', findLabels())
  send('pulse:locale', lastLanguage)
}

function refresh() {
  const { t, language } = locale()
  win.setTitle(t('title', { status: t(status) }))
  if (language !== lastLanguage) syncLocale()
  if (nativeTheme.themeSource !== config().theme) {
    nativeTheme.themeSource = config().theme
    paintWindow()
    syncTheme()
  }
  const actions = {
    ...config(), status, visit, update, t, sso: sso.enabled(), signIn, signOut: signOutCurrent,
    find: () => send('pulse:find', findLabels()),
    history(offset) {
      const history = workspaceContents.navigationHistory
      if (!safe && !switcher.state().suspended && status !== 'checking' && history.canGoToOffset(offset)) {
        const target = history.getEntryAtIndex(history.getActiveIndex() + offset).url
        if (target === page || target.startsWith(config().workspace + '/')) history.goToOffset(offset)
      }
    },
    settings() {
      visit()
      showShell(safe ? 'safe' : 'settings')
    },
    change(language) {
      store.save({ language })
      refresh()
    }
  }
  menu(Menu, actions)
  tray(actions)
}

function visit(route) {
  if (switcher.state().suspended) route = undefined
  if (route) pending = route
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  if (!route || safe || !config().configured || status === 'checking') return
  if (status !== 'online') return void connect(config().workspace, true)
  pending = undefined
  const contents = workspaceContents
  if (Object.values(helpRoutes).includes(route) && isWorkspace(contents) && !contents.isLoadingMainFrame()) {
    return send('pulse:help', route.slice(1))
  }
  load(config().workspace + route)
}

function ssoMessage(key) {
  const { t } = locale()
  visit()
  electron.dialog.showMessageBox(win, { type: 'warning', message: t(key), buttons: [t('ok')] }).catch(() => {})
}

/** Signs in through the system browser, whose Core session all Blasto apps share, or else in this window. */
async function signIn(transport) {
  const source = ssoWorkspace()
  const started = await sso.signIn(transport)
  if (started !== false || source !== ssoWorkspace()) return Boolean(started)
  if (!sso.enabled()) {
    ssoMessage('ssoFailed')
    return false
  }
  sso.forget()
  visit(loginPath)
  return true
}

/** Ends the current session and the Core sessions of these saved accounts. False means that one was not confirmed. */
async function signOut(saved) {
  const source = ssoWorkspace()
  const current = sso.snapshot()
  switcher.clear()
  // The first call drops the token at once, so the second ends a session made in this window.
  const results = await Promise.all([
    sso.signOut(),
    source ? isolated.fetch(source + '/api/auth/logout', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      redirect: 'error', credentials: 'include', signal: AbortSignal.timeout(10000)
    }).then(response => response.ok, () => false) : true,
    ...saved.filter(account => !sameAccount(current, account)).map(sso.endSession)
  ])
  return !results.includes(false)
}

function receive(url) {
  return Boolean(sso?.receive(parseAuthCallback(url))) || auth.receive(url)
}

function load(url) {
  const token = ++attempt
  workspaceContents.loadURL(url).catch(error => {
    if (token === attempt && url !== page && error.code !== 'ERR_ABORTED') showShell('offline')
  })
}

function showShell(reason) {
  status = reason
  refresh()
  load(page)
}

function createWindow() {
  const previous = win
  auth.cancel()
  const bounds = config().bounds
  const visible = bounds && screen.getAllDisplays().some(({ workArea: a }) =>
    bounds.x + bounds.width > a.x + 64 && bounds.x < a.x + a.width - 64 &&
    bounds.y >= a.y && bounds.y < a.y + a.height - 48)
  win = new BaseWindow({
    ...(visible ? bounds : { width: 1180, height: 820 }),
    minWidth: 640, minHeight: 480, icon: asset('icon-256.png'),
    title: locale().t('appName'), backgroundColor: canvas(nativeTheme.shouldUseDarkColors)
  })
  const workspace = new WebContentsView({ webPreferences: { ...preferences, session: isolated, preload } })
  const contents = workspaceContents = workspace.webContents
  header = attachHeader(electron, win, workspace, headerPage, headerPreload, locale, switcher, appearance, accountState)
  previous?.destroy()
  win.on('focus', () => {
    refreshApps('focus')
    restoreSharedAccount().catch(() => {})
  })
  contents.on('did-navigate', auth.cancel)
  contents.on('did-start-navigation', ({ url, isMainFrame, isSameDocument }) => {
    // The web app opens this page after its own sign-out, so end the desktop session with it.
    if (isMainFrame && !isSameDocument && (sso.allows(url) || within(url, config().workspace)) &&
        new URL(url).pathname === '/logout') {
      switcher.clear()
      sso.signOut()
    }
  })
  contents.on('did-finish-load', () => {
    if (isWorkspace(contents) && status !== 'online') {
      status = 'online'
      refresh()
    } else if (contents.getURL() === page && status === 'online') {
      status = 'settings'
      refresh()
    }
    syncLocale()
    syncTheme()
    if (isWorkspace(contents)) {
      refreshApps()
      sso.find().catch(() => {})
      pullProfileTheme().catch(() => {})
    }
    if (!switcher.state().suspended) contents.focus()
  })
  contents.on('context-menu', (_, params) => {
    Menu.buildFromTemplate(contextMenu(locale().t, params, contents, electron.clipboard)).popup({ window: win })
  })
  guard(contents, () => config().workspace, page, url => open(url).catch(() => {}), load, {
    core: sso.allows,
    signIn(url) {
      if (!isWorkspace(contents) || !within(url, config().workspace) || new URL(url).pathname !== loginPath) return false
      signIn()
      return true
    }
  })
  contents.on('did-fail-load', (_, code, description, url, main) => {
    if (main && code !== -3 && url !== page && status === 'online') showShell('offline')
  })
  contents.on('render-process-gone', () => {
    if (!quitting && contents === workspaceContents) {
      safe = true
      switcher.clear(null)
      showShell('safe')
    }
  })
  win.on('close', event => {
    if (!quitting) {
      event.preventDefault()
      store.save({ bounds: win.getNormalBounds() })
      win.hide()
    }
  })
}

async function connect(base, startup = false, core = false) {
  const token = ++attempt
  status = 'checking'
  refresh()
  const result = await probe(base)
  if (token !== attempt || quitting || (switcher.state().suspended && base !== config().workspace)) return
  checked = Date.now()
  if (!result.online) {
    status = 'offline'
    refresh()
    if (startup) load(page)
    return state()
  }
  const changed = base !== config().workspace
  if (changed) {
    sso.forget()
    switcher.clear(base)
  }
  store.connect(base)
  safe = false
  if (changed) createWindow()
  status = 'online'
  refresh()
  const target = pending || '/'
  pending = undefined
  load(base + target)
  if (core) {
    const found = await sso.find().catch(() => {})
    if (sso.enabled()) await signIn()
    else if (found === null && base === config().workspace) keepWorkspace()
  } else if (!startup) {
    keepWorkspace()
    persistAccount().catch(() => {})
  }
}

/** True while the person uses a workspace that they opened without a Core session. */
const usesLocalWorkspace = () => config().configured && config().localWorkspace === config().workspace && !sso?.snapshot()

/** True while a saved account must not open by itself. */
const keepsAccountsClosed = () => usesLocalWorkspace() || config().accountsPaused

/** Stays on a workspace that has no Core session to save, so a saved account does not replace it. */
function keepWorkspace() {
  if (sso.snapshot()) return
  store.save({ localWorkspace: config().workspace, accountsPaused: false })
  addingAccount = false
  header?.update()
}

function accountState() {
  const { accounts: saved } = accounts?.list() || { accounts: [] }
  return { accounts: saved, activeAccountId: keepsAccountsClosed() ? null : accounts?.active()?.id || null }
}

function state() {
  const { strings, language: lang, format } = locale()
  const { workspace, vibe, language, theme, theme_preference, recent, lastUrl } = config()
  return { workspace, vibe, language, theme, theme_preference, recent, lastUrl, strings, lang, status, safe,
    addingAccount, time: checked && format(checked), ...accountState() }
}

async function sessionCookie(base) {
  if (!isolated || !base) return ''
  try {
    const cookies = await isolated.cookies.get({ url: base + '/' })
    return cookies.find(cookie => cookie.name === 'pulse')?.value || ''
  } catch { return '' }
}

/** Ends the open QR code. Linking a device passes false, because it does not replace a sign-in. */
function stopQr(replacesSignIn = true) {
  if (replacesSignIn) loginFlow++
  qrFlow++
  qrChallenge = undefined
  clearTimeout(qrTimer)
  qrTimer = undefined
}

function sendQr(payload) {
  send('desktop:qr', payload)
  header?.bar?.send('header:qr', payload)
}

async function coreFor(base) {
  const core = await discoverCore(base, createRequest(electron.net), store.coreFor(base))
  if (!core?.issuer) throw new Error('core')
  return core.issuer
}

async function startApproveQr(workspace) {
  const base = normalizeBlastoUrl(workspace)
  if (!base) return { error: 'invalid' }
  // Taken before the first wait, so another way to sign in also cancels a code that is still loading.
  stopQr()
  const ticket = qrFlow
  store.remember(workspace)
  const probeResult = await probe(base)
  if (ticket !== qrFlow) return { cancelled: true }
  if (!probeResult.online) return { error: 'offline' }
  try {
    const issuer = await coreFor(base)
    const client = createQrClient({ request: coreRequest(), coreUrl: issuer, clientId: store.clientFor(base) })
    const challenge = await client.create('approve')
    if (ticket !== qrFlow) return { cancelled: true }
    qrChallenge = { ...challenge, client, workspace: base }
    pollApproveQr(ticket)
    return { modules: challenge.modules, expiresAt: challenge.expiresAt, payload: challenge.payload }
  } catch {
    return ticket === qrFlow ? { error: 'qrFailed' } : { cancelled: true }
  }
}

async function pollApproveQr(ticket) {
  if (ticket !== qrFlow || !qrChallenge) return
  try {
    const data = await qrChallenge.client.status(qrChallenge)
    if (ticket !== qrFlow) return
    if (data.status === 'approved') {
      const session = sessionFromApproval(data, qrChallenge.workspace, qrChallenge.coreUrl)
      stopQr()
      const attempt = loginFlow
      const opened = Boolean(session) && await finishQrLogin(session, () => attempt === loginFlow)
      // Another choice replaced this sign-in, so its result no longer belongs on screen.
      if (attempt === loginFlow) sendQr(opened ? { status: 'approved' } : { error: 'qrFailed' })
      return
    }
    if (['denied', 'declined', 'expired', 'cancelled'].includes(data.status)) {
      stopQr()
      sendQr({ error: data.status === 'expired' ? 'qrExpired' : 'qrFailed' })
      return
    }
  } catch {
    if (ticket !== qrFlow) return
  }
  if (Date.now() >= qrChallenge.expiresAt) {
    stopQr()
    sendQr({ error: 'qrExpired' })
    return
  }
  qrTimer = setTimeout(() => pollApproveQr(ticket), 1500)
  qrTimer.unref?.()
}

/** Opens an approved QR sign-in. wanted turns false once the person switches, signs out or signs in another way. */
async function finishQrLogin(session, wanted) {
  store.connect(session.workspace)
  safe = false
  status = 'online'
  refresh()
  await sso.find(true).catch(() => {})
  if (!wanted() || !await sso.accept(session, wanted) || !wanted()) return false
  addingAccount = false
  if (session.sessionCookie) await restoreCookie({ baseUrl: session.workspace, tokens: { sessionCookie: session.sessionCookie } })
  if (!wanted()) return false
  await persistAccount()
  if (!wanted()) return false
  load(session.workspace + '/')
  header?.update()
  return true
}

async function startLinkQr() {
  const session = sso?.snapshot()
  const issuer = session?.issuer || accounts?.active()?.coreUrl
  if (!issuer) return { error: 'qrFailed' }
  stopQr(false)
  const ticket = qrFlow
  try {
    const client = createQrClient({ request: coreRequest(), coreUrl: issuer, accessToken: await sso.token() })
    const challenge = await client.create('link')
    if (ticket !== qrFlow) return { cancelled: true }
    qrChallenge = { ...challenge, client }
    return { modules: challenge.modules, expiresAt: challenge.expiresAt, payload: challenge.payload }
  } catch {
    return ticket === qrFlow ? { error: 'qrFailed' } : { cancelled: true }
  }
}

async function passwordLogin(payload) {
  const base = normalizeBlastoUrl(payload?.workspace)
  const username = typeof payload?.username === 'string' ? payload.username.trim() : ''
  const password = typeof payload?.password === 'string' ? payload.password : ''
  if (!base || !username || !password || username.length > 320 || password.length > 1024) return { error: 'invalid' }
  // Every other way to sign in, switch or sign out moves loginFlow on, which also ends this attempt.
  stopQr()
  const ticket = loginFlow
  sso.cancel()
  store.remember(payload.workspace)
  const result = await probe(base)
  if (ticket !== loginFlow) return { cancelled: true }
  if (!result.online) return { error: 'offline' }
  try {
    const response = await isolated.fetch(base + '/api/auth/login', {
      method: 'POST', credentials: 'include', redirect: 'error', cache: 'no-store',
      headers: {
        Accept: 'application/json', 'Content-Type': 'application/json',
        'Accept-Language': acceptLanguage(locale().language)
      },
      body: JSON.stringify({ email: username, username, password })
    })
    if (ticket !== loginFlow) return { cancelled: true }
    if (!response.ok) return { error: 'ssoFailed' }
  } catch {
    return ticket === loginFlow ? { error: 'offline' } : { cancelled: true }
  }
  // Requests must not carry the previous person's Core token. That account stays saved.
  sso.forget()
  if (base !== config().workspace) switcher.clear(base)
  store.connect(base)
  safe = false
  status = 'online'
  keepWorkspace()
  refresh()
  load(base + '/')
  return state()
}

async function persistAccount(options) {
  const workspace = sso?.snapshot()?.workspace
  if (!workspace || !accounts) return
  const attempt = loginFlow
  const cookie = await sessionCookie(workspace)
  // The person may have signed out or switched while the cookie was read.
  const session = sso.snapshot()
  if (session?.workspace !== workspace) return
  // Saving this account must not undo a choice made meanwhile.
  const activate = options?.activate !== false && attempt === loginFlow
  accounts.upsert({
    baseUrl: session.workspace,
    coreUrl: session.issuer,
    clientId: session.clientId,
    email: session.email,
    subject: session.sub,
    displayName: session.displayName,
    avatarUrl: session.avatarUrl,
    tokens: {
      accessToken: session.access,
      refreshToken: session.refresh,
      expiresAt: session.expires,
      idToken: session.idToken,
      sessionCookie: cookie
    }
  }, { ...options, activate })
  unsaved = false
  // Until the new account is saved, returning to the window must not reopen the previous one.
  if (activate) {
    addingAccount = false
    store.save({ localWorkspace: null, accountsPaused: false })
  }
  if (!config().accountsImported) store.save({ accountsImported: true })
  header?.update()
}

/** Saves a session from before shared accounts once, so an empty account file is not taken for a sign-out. */
async function importSession() {
  if (safe || config().accountsImported) return
  try {
    const session = sso.snapshot()
    if (session && !accounts.all().some(item => sameAccount(session, item))) {
      await persistAccount({ activate: !accounts.active() })
    } else store.save({ accountsImported: true })
  } catch (error) { console.error('Core session not shared', error.code) }
}

/** Keeps the saved account in step with the session, so every Blasto app can use its newest tokens. */
function sessionChanged(next, reason, previous) {
  if (reason !== 'renewed') unsaved = reason === 'signedIn'
  if (reason === 'signedIn') persistAccount().catch(() => {})
  else if (reason === 'renewed') persistAccount({ activate: false }).catch(() => {})
  else if (reason === 'ended' && previous && accounts) {
    try {
      const account = accounts.all().find(item => sameAccount(previous, item))
      // Another app may already have a new session for this account. Only the ended one goes.
      if (account) accounts.remove(account.id, previous.refresh)
    } catch {}
    header?.update()
  }
}

function newerTokens(active) {
  try {
    const account = accounts?.all().find(item => sameAccount(active, item))
    if (!account) return null
    const { accessToken, refreshToken, idToken, expiresAt } = account.tokens
    if (!refreshToken || refreshToken === active.refresh || !(expiresAt > active.expires)) return
    return {
      access: accessToken, refresh: refreshToken, idToken: idToken || '', expires: expiresAt,
      clientId: tokenClient(account, active.clientId)
    }
  } catch {}
}

function sameAccount(session, account) {
  if (!session || !account || session.workspace !== account.baseUrl) return false
  if (account.subject && session.sub === account.subject) return true
  return Boolean(account.email && session.email === account.email)
}

async function restoreCookie(account) {
  const value = account?.tokens?.sessionCookie
  if (!isolated || !account?.baseUrl || !value) return
  try {
    await isolated.cookies.set({
      url: account.baseUrl + '/', name: 'pulse', value, path: '/', secure: account.baseUrl.startsWith('https:')
    })
  } catch {}
}

/** Opens the active saved account. A change that arrives meanwhile runs right after, so the last choice wins. */
function restoreSharedAccount(force = false) {
  if (restoring) {
    restoreAgain = { force: force || Boolean(restoreAgain?.force) }
    return restoring
  }
  restoring = (async () => {
    for (let next = { force }; next; next = restoreAgain) {
      restoreAgain = undefined
      // Lets restoring be set before the first step can cause another change.
      await null
      await restoreOnce(next.force)
    }
  })().finally(() => {
    restoring = restoreAgain = undefined
    // Another Blasto app may have changed the saved accounts without changing the active one.
    header?.update()
  })
  return restoring
}

async function restoreOnce(force) {
  if (!accounts || signingOut || addingAccount || safe || (!force && keepsAccountsClosed())) return
  // Saving a new sign-in takes a moment. Until then its missing account does not mean a sign-out.
  if (!force && unsaved && sso?.snapshot()) return
  const account = accounts.active()
  if (!account) {
    if (config().accountsImported && sso?.snapshot()) {
      sso.forget()
      store.save({ configured: false })
      showShell('welcome')
      header?.update()
    }
    return
  }
  const current = sso?.snapshot()
  if (!force && sameAccount(current, account) && config().workspace === account.baseUrl && status === 'online') return
  // The person may switch, add or sign out of an account while this one loads.
  const wanted = () => !restoreAgain?.force && !signingOut && !addingAccount && accounts.active()?.id === account.id
  store.connect(account.baseUrl)
  await connect(account.baseUrl, true)
  await sso.find().catch(() => {})
  if (!wanted()) return
  await restoreCookie(account)
  if (sso.enabled()) await sso.adopt(account, wanted)
  if (wanted() && sso.snapshot()) load(account.baseUrl + (pending || '/'))
  header?.update()
}

async function switchAccount(id) {
  if (typeof id !== 'string' || !accounts.setActive(id)) return false
  stopQr()
  // A browser sign-in that is still open must not replace the account chosen here.
  sso.cancel()
  addingAccount = false
  store.save({ localWorkspace: null, accountsPaused: false })
  await restoreSharedAccount(true)
  return true
}

function addAccount() {
  stopQr()
  sso.cancel()
  addingAccount = true
  visit()
  showShell('welcome')
}

function signOutCurrent() {
  return leave(() => {
    // A workspace without a Core session is not the active saved account, so that account stays.
    const active = keepsAccountsClosed() ? null : accounts?.active()
    if (active) accounts.remove(active.id)
    return active ? [active] : []
  })
}

function signOutEveryAccount() {
  return leave(() => accounts?.clear() || [])
}

/** Removes saved accounts, ends their sessions, then opens the next account or the sign-in page. */
async function leave(removeSaved) {
  if (signingOut) return
  signingOut = true
  let confirmed
  addingAccount = false
  stopQr()
  try { confirmed = await signOut(removeSaved()) }
  finally { signingOut = false }
  store.save({ localWorkspace: null })
  if (accounts?.active() && !config().accountsPaused) await restoreSharedAccount(true)
  else {
    store.save({ configured: false })
    showShell('welcome')
  }
  if (!confirmed) ssoMessage('ssoSignOutFailed')
}

function handle(channel, callback) {
  ipcMain.handle(channel, (event, payload) => {
    const frame = event.senderFrame
    if (channel.startsWith('header:')) {
      if (!frame || event.sender !== header.bar || frame !== header.bar.mainFrame || frame.url !== headerPage) throw new Error('Forbidden')
      return callback(payload)
    }
    const local = channel.startsWith('desktop:')
    if (!frame || event.sender !== workspaceContents || frame !== event.sender.mainFrame ||
      (local ? frame.url !== page : safe || !config().configured ||
        !frame.url.startsWith(config().workspace + '/'))) throw new Error('Forbidden')
    return callback(payload)
  })
}

function observeSession() {
  isolated.cookies.on('changed', (_, cookie, cause, removed) => {
    const base = ssoWorkspace()
    if (!base || cookie.name !== 'pulse' || !cookie.domain) return
    const host = new URL(base).hostname
    if (host !== cookie.domain && !(cookie.domain.startsWith('.') &&
        (host.endsWith(cookie.domain) || host === cookie.domain.slice(1)))) return
    switcher.clear()
    if (!removed) refreshApps()
  })
  isolated.webRequest.onBeforeRequest(({ url }, done) => {
    if (within(url, ssoWorkspace()) && new URL(url).pathname === '/api/auth/logout') {
      switcher.clear()
    }
    done({})
  })
  isolated.webRequest.onSendHeaders(({ url }) => {
    if (within(url, ssoWorkspace()) && new URL(url).pathname === '/api/auth/logout') sso.signOut()
  })
  isolated.webRequest.onHeadersReceived(({ url, statusCode }, done) => {
    // Revoke access before a slow response body or pending desktop probe can finish.
    if (statusCode === 402 && within(url, ssoWorkspace())) switcher.suspend()
    done({})
  })
  isolated.webRequest.onCompleted(({ url, statusCode, responseHeaders, method, webContentsId }) => {
    if (!within(url, ssoWorkspace())) return
    const path = new URL(url).pathname
    if (statusCode === 402) return
    if (path === '/api/auth/logout' || (statusCode === 401 && path.startsWith('/api/'))) return switcher.clear()
    if (['/api/entitlements', '/api/app-switcher'].includes(path)) return
    if (path === '/api/profile/theme' && method === 'PUT' && statusCode >= 200 && statusCode < 300) {
      pullProfileTheme().catch(() => {})
      return
    }
    if (statusCode >= 200 && statusCode < 300 && /^\/api\/auth\/(login|register|setup|sso\/callback)$/.test(path)) {
      switcher.clear()
      refreshApps()
      // Only a page has an ID here. passwordLogin applies its own result, unless another choice replaced it.
      if (webContentsId !== undefined) {
        keepWorkspace()
        persistAccount().catch(() => {})
      }
      pullProfileTheme().catch(() => {})
    } else if (path === '/api/entitlements/sync') refreshApps()
    else {
      const revision = Object.entries(responseHeaders || {}).find(([name]) => name.toLowerCase() === 'x-entitlements-revision')
      if (revision && /^\d+$/.test(revision[1][0])) refreshApps(Number(revision[1][0]))
    }
  })
}

function bind() {
  handle('header:expand', value => header.expand(value))
  handle('header:restore', () => { if (!switcher.state().suspended) workspaceContents.focus() })
  handle('header:launch', data => switcher.launch(data?.id, data?.browser))
  handle('header:retry', () => switcher.refresh(ssoWorkspace()))
  handle('header:renew', () => switcher.renew())
  handle('header:switch-account', id => switchAccount(id))
  handle('header:add-account', addAccount)
  handle('header:sign-out', () => signOutCurrent())
  handle('header:sign-out-all', () => signOutEveryAccount())
  handle('header:link-qr', () => startLinkQr())
  handle('header:link-qr-cancel', () => { stopQr(false) })
  handle('pulse:revision', revision => {
    if (Number.isSafeInteger(revision) && revision >= 0) return refreshApps(revision)
  })
  handle('desktop:state', state)
  handle('desktop:save', async payload => {
    const { theme, theme_preference, language } = payload || {}
    const preference = themes.includes(theme_preference) ? theme_preference : theme
    if (languages.includes(language)) store.save({ language })
    if (themes.includes(preference)) applyPreference(preference)
    refresh()
    if (!themes.includes(preference)) return state()
    const remote = await pushProfileTheme(preference)
    return { ...state(), themeStatus: remote?.error ? 'error' : 'saved' }
  })
  handle('desktop:connect', payload => {
    if (switcher.state().suspended) return state()
    const { workspace, vibe, core } = payload || {}
    const base = normalizeBlastoUrl(workspace)
    if (!base) return { error: 'invalid' }
    stopQr()
    store.remember(workspace)
    const vibeOrigin = vibe ? (normalizeBlastoUrl(vibe) || loginOrigin(vibe) || workspaceOrigin(vibe)) : ''
    if (vibe && !vibeOrigin) return { error: 'invalid' }
    if (vibeOrigin) store.save({ vibe: vibeOrigin })
    return connect(base, false, core !== false)
  })
  handle('desktop:qr-start', workspace => startApproveQr(workspace))
  handle('desktop:qr-cancel', () => { stopQr() })
  handle('desktop:password', payload => passwordLogin(payload))
  handle('desktop:reset', () => {
    if (!safe) return
    sso.forget()
    switcher.clear(null)
    store.reset()
    // The shared accounts belong to every Blasto app, so they stay saved but closed here.
    if (accounts?.active()) store.save({ accountsPaused: true })
    safe = false
    pending = checked = undefined
    createWindow()
    showShell('welcome')
  })
  handle('pulse:score', idea => {
    const base = config().workspace
    return notify(Notification, idea, locale().t, route => visit(base === config().workspace ? route : undefined), timestamp())
  })
  handle('pulse:vibe', idea => !switcher.state().suspended && handoff(idea, config().vibe, open).catch(() => false))
  handle('pulse:oauth', mode => {
    if (mode === 'core') return signIn('loopback')
    if (mode === 'core-protocol') return signIn('protocol')
    const contents = workspaceContents
    const frame = contents.mainFrame
    return auth.start(mode, data => {
      if (isWorkspace(contents) && frame === contents.mainFrame) {
        frame.send('pulse:auth', data)
        visit()
      }
    })
  })
  for (const channel of ['desktop:find','pulse:search']) {
    handle(channel, query => {
      if (typeof query !== 'string' || query.length > 512) return
      if (query) workspaceContents.findInPage(query)
      else workspaceContents.stopFindInPage('clearSelection')
    })
  }
  handle('pulse:discover', () => probe(config().workspace))
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.setAppUserModelId('dev.blasto.pulse.desktop')
  register(app, visit, receive, bindOrigin)
  app.on('activate', () => {
    if (win) refreshApps('focus')
    if (win && tray && lastLanguage !== locale().language) refresh()
    visit()
  })
  function prepareQuit() {
    if (quitting) return
    quitting = true
    auth.cancel()
    sso?.cancel()
    if (win && !win.isDestroyed()) store.save({ bounds: win.getNormalBounds() })
    store?.stable()
  }
  app.on('before-quit', prepareQuit)
  electron.autoUpdater?.on('before-quit-for-update', prepareQuit)
  app.whenReady().then(async () => {
    store = createStore(path.join(app.getPath('userData'), 'settings.json'))
    accounts = createAccountStore()
    nativeTheme.themeSource = config().theme
    safe = store.start()
    isolated = session.fromPartition(partition)
    isolated.setPermissionRequestHandler((_, __, respond) => respond(false))
    isolated.setPermissionCheckHandler(() => false)
    sso = ssoManager({
      workspace: ssoWorkspace, settings: config, locale, open, request: createRequest(electron.net), changed: refresh,
      vault: createVault(path.join(app.getPath('userData'), 'core-session'), electron.safeStorage),
      accountChanged: () => switcher.clear(), sessionChanged, newer: newerTokens,
      keep(next, spent) { try { accounts?.renew(spent, next) } catch {} },
      done(ok) {
        if (ok) visit('/')
        else ssoMessage('ssoFailed')
      }
    })
    syncHeaders(isolated, () => config().workspace, () => lastLanguage || locale().language, sso.token)
    switcher.clear(ssoWorkspace())
    observeSession()
    electron.powerMonitor.on('resume', () => refreshApps('focus'))
    downloads(isolated, electron, locale, isWorkspace)
    nativeTheme.on('updated', () => { paintWindow(); syncTheme() })
    setTimeout(() => store.stable(), 30000).unref()
    await importSession()
    createWindow()
    bind()
    accounts.watch(() => restoreSharedAccount().catch(() => {}))
    tray = createTray(electron, asset('tray-icon.png'), visit)
    if (!safe && app.isPackaged && (process.platform !== 'linux' || process.env.APPIMAGE)) {
      update = updates(require('electron-updater').autoUpdater, electron.dialog, key => locale().t(key), timestamp)
    }
    if (!safe && pendingOrigin) {
      showShell('checking')
      bindOrigin(pendingOrigin)
      pendingOrigin = undefined
    } else if (safe) showShell('safe')
    else if (accounts.active() && !keepsAccountsClosed()) {
      showShell('checking')
      restoreSharedAccount(true).catch(() => showShell('welcome'))
    } else if (!config().configured) showShell('welcome')
    else {
      showShell('checking')
      connect(config().workspace, true)
    }
  }).catch(error => {
    console.error(error)
    app.exit(1)
  })
}
