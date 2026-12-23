const electron = require('electron')
const { app, BrowserWindow, Menu, Notification, ipcMain, nativeTheme, shell, session, screen } = electron
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { partition, themePayload, syncHeaders, acceptLanguage } = require('./session')
const { authFlows } = require('./auth')
const { downloads } = require('./downloads')
const { preferences, origin, external, guard } = require('./security')
const { createStore, languages, themes } = require('./store')
const { register, helpRoutes } = require('./deep-links')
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
let win, store, tray, update, safe, quitting, pending, checked
let status = 'offline'
let attempt = 0
const config = () => store.get()
const locale = () => i18n(config().language, systemLanguages(app))
const open = link => external(link) ? shell.openExternal(external(link)) : Promise.reject(new Error('URL'))
let isolated, lastLanguage
const auth = authFlows(locale)
const probe = base => discover(base, (url, options) => isolated.fetch(url, {
  ...options, headers: { ...options.headers, 'Accept-Language': acceptLanguage(locale().language) }
}))
const timestamp = () => locale().format(Date.now())
const isWorkspace = contents => contents && contents === win.webContents && !contents.isDestroyed() &&
  !safe && config().configured && contents.getURL().startsWith(config().workspace + '/')

function send(channel, payload) {
  if (!win || win.isDestroyed()) return
  const contents = win.webContents
  if (contents.getURL() === page || isWorkspace(contents)) contents.send(channel, payload)
}

function syncTheme() {
  send('pulse:theme', themePayload(nativeTheme))
}

function findLabels() {
  const { t } = locale()
  return { find: t('find'), close: t('close') }
}

function syncLocale() {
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
    syncTheme()
  }
  const actions = {
    ...config(), status, visit, update, t,
    find: () => send('pulse:find', findLabels()),
    history(offset) {
      const history = win.webContents.navigationHistory
      if (!safe && status !== 'checking' && history.canGoToOffset(offset)) {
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
  if (route) pending = route
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  if (!route || safe || !config().configured || status === 'checking') return
  if (status !== 'online') return void connect(config().workspace, true)
  pending = undefined
  const contents = win.webContents
  if (Object.values(helpRoutes).includes(route) && isWorkspace(contents) && !contents.isLoadingMainFrame()) {
    return send('pulse:help', route.slice(1))
  }
  load(config().workspace + route)
}

function load(url) {
  const token = ++attempt
  win.loadURL(url).catch(error => {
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
  win = new BrowserWindow({
    ...(visible ? bounds : { width: 1180, height: 820 }),
    minWidth: 640, minHeight: 480, icon: asset('icon-256.png'),
    title: locale().t('appName'), backgroundColor: '#282725',
    webPreferences: { ...preferences, session: isolated, preload }
  })
  previous?.destroy()
  const contents = win.webContents
  win.on('page-title-updated', event => event.preventDefault())
  contents.on('did-navigate', auth.cancel)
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
  })
  contents.on('context-menu', (_, params) => {
    Menu.buildFromTemplate(contextMenu(locale().t, params, contents, electron.clipboard)).popup({ window: win })
  })
  guard(contents, () => config().workspace, page, url => open(url).catch(() => {}), load)
  contents.on('did-fail-load', (_, code, description, url, main) => {
    if (main && code !== -3 && url !== page && status === 'online') showShell('offline')
  })
  contents.on('render-process-gone', () => {
    if (!quitting && contents === win.webContents) {
      safe = true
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

async function connect(base, startup = false) {
  const token = ++attempt
  status = 'checking'
  refresh()
  const result = await probe(base)
  if (token !== attempt || quitting) return
  checked = Date.now()
  if (!result.online) {
    status = 'offline'
    refresh()
    if (startup) load(page)
    return state()
  }
  const changed = base !== config().workspace
  store.connect(base)
  safe = false
  if (changed) createWindow()
  status = 'online'
  refresh()
  const target = pending || '/'
  pending = undefined
  load(base + target)
}

function state() {
  const { strings, language: lang, format } = locale()
  const { workspace, vibe, language, theme, recent } = config()
  return { workspace, vibe, language, theme, recent, strings, lang, status, safe,
    time: checked && format(checked) }
}

function handle(channel, callback) {
  ipcMain.handle(channel, (event, payload) => {
    const frame = event.senderFrame
    const local = channel.startsWith('desktop:')
    if (!frame || event.sender !== win.webContents || frame !== event.sender.mainFrame ||
      (local ? frame.url !== page : safe || !config().configured ||
        !frame.url.startsWith(config().workspace + '/'))) throw new Error('Forbidden')
    return callback(payload)
  })
}

function bind() {
  handle('desktop:state', state)
  handle('desktop:save', payload => {
    const { theme, language } = payload || {}
    if (themes.includes(theme) && languages.includes(language)) store.save({ theme, language })
    refresh()
    return state()
  })
  handle('desktop:connect', payload => {
    const { workspace, vibe } = payload || {}
    if (!origin(workspace) || !origin(vibe)) return { error: 'invalid' }
    store.save({ vibe: origin(vibe) })
    return connect(origin(workspace))
  })
  handle('desktop:reset', () => {
    if (!safe) return
    store.reset()
    safe = false
    pending = checked = undefined
    createWindow()
    showShell('welcome')
  })
  handle('pulse:score', idea => {
    const base = config().workspace
    return notify(Notification, idea, locale().t, route => visit(base === config().workspace ? route : undefined), timestamp())
  })
  handle('pulse:vibe', idea => handoff(idea, config().vibe, open).catch(() => false))
  handle('pulse:oauth', mode => {
    const contents = win.webContents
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
      if (query) win.webContents.findInPage(query)
      else win.webContents.stopFindInPage('clearSelection')
    })
  }
  handle('pulse:discover', () => probe(config().workspace))
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.setAppUserModelId('dev.blasto.pulse.desktop')
  register(app, visit, auth.receive)
  app.on('activate', () => {
    if (win && tray && lastLanguage !== locale().language) refresh()
    visit()
  })
  function prepareQuit() {
    if (quitting) return
    quitting = true
    auth.cancel()
    if (win && !win.isDestroyed()) store.save({ bounds: win.getNormalBounds() })
    store?.stable()
  }
  app.on('before-quit', prepareQuit)
  electron.autoUpdater?.on('before-quit-for-update', prepareQuit)
  app.whenReady().then(() => {
    store = createStore(path.join(app.getPath('userData'), 'settings.json'))
    safe = store.start()
    isolated = session.fromPartition(partition)
    isolated.setPermissionRequestHandler((_, __, respond) => respond(false))
    isolated.setPermissionCheckHandler(() => false)
    syncHeaders(isolated, () => config().workspace, () => lastLanguage || locale().language)
    downloads(isolated, electron, locale, isWorkspace)
    nativeTheme.on('updated', syncTheme)
    setTimeout(() => store.stable(), 30000).unref()
    createWindow()
    bind()
    tray = createTray(electron, asset('tray-icon.png'), visit)
    if (!safe && app.isPackaged && (process.platform !== 'linux' || process.env.APPIMAGE)) {
      update = updates(require('electron-updater').autoUpdater, electron.dialog, key => locale().t(key), timestamp)
    }
    if (safe || !config().configured) showShell(safe ? 'safe' : 'welcome')
    else {
      showShell('checking')
      connect(config().workspace, true)
    }
  }).catch(error => {
    console.error(error)
    app.exit(1)
  })
}
