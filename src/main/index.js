const electron = require('electron')
const { app, BrowserWindow, Menu, Notification, ipcMain, nativeTheme, shell, session, screen } = electron
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { createHash } = require('node:crypto')
const { preferences, origin, external, guard } = require('./security')
const { createStore, languages, themes } = require('./store')
const { register } = require('./deep-links')
const { discover } = require('./api')
const { notify, handoff } = require('./notifications')
const { i18n } = require('../shared/i18n')
const { menu } = require('./menu')
const { createTray } = require('./tray')
const { updates } = require('./updater')

const asset = name => path.join(__dirname, '../../assets', name)
const page = pathToFileURL(path.join(__dirname, '../renderer/shell.html')).href
let win, store, tray, update, safe, quitting, pending, checked
let status = 'offline'
let attempt = 0
const config = () => store.get()
const locale = () => i18n(config().language, app.getPreferredSystemLanguages())
const open = link => external(link) ? shell.openExternal(external(link)) : Promise.reject(new Error('URL'))
const workspaceSession = base => session.fromPartition('persist:' + createHash('sha256').update(base).digest('hex'))
const probe = base => discover(base, (url, options) => workspaceSession(base).fetch(url, options))

function refresh() {
  nativeTheme.themeSource = config().theme
  const actions = {
    ...config(), status, visit, update, t: locale().t,
    settings() {
      visit()
      showShell(safe ? 'safe' : 'settings')
    },
    change(language) {
      store.save({ language })
      refresh()
      if (win.webContents.getURL() === page) win.reload()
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

function createWindow(base) {
  const previous = win
  const isolated = workspaceSession(base)
  isolated.setPermissionRequestHandler((_, __, respond) => respond(false))
  isolated.setPermissionCheckHandler(() => false)
  const bounds = config().bounds
  const visible = bounds && screen.getAllDisplays().some(({ workArea: a }) =>
    bounds.x + bounds.width > a.x + 64 && bounds.x < a.x + a.width - 64 &&
    bounds.y >= a.y && bounds.y < a.y + a.height - 48)
  win = new BrowserWindow({
    ...(visible ? bounds : { width: 1180, height: 820 }),
    minWidth: 640, minHeight: 480, icon: asset('icon-256.png'),
    title: 'Blasto Pulse Desktop', backgroundColor: '#282725',
    webPreferences: { ...preferences, session: isolated, preload: path.join(__dirname, '../preload/index.js') }
  })
  previous?.destroy()
  const contents = win.webContents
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
  if (changed) createWindow(base)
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
  handle('desktop:save', ({ theme, language }) => {
    if (themes.includes(theme) && languages.includes(language)) store.save({ theme, language })
    refresh()
    return state()
  })
  handle('desktop:connect', ({ workspace, vibe }) => {
    if (!origin(workspace) || !origin(vibe)) return { error: 'invalid' }
    store.save({ vibe: origin(vibe) })
    return connect(origin(workspace))
  })
  handle('desktop:reset', () => {
    if (!safe) return
    store.reset()
    safe = false
    pending = checked = undefined
    createWindow(config().workspace)
    showShell('welcome')
  })
  handle('pulse:score', idea => {
    const base = config().workspace
    return notify(Notification, idea, locale().t, route => visit(base === config().workspace ? route : undefined))
  })
  handle('pulse:vibe', idea => handoff(idea, config().vibe, open).catch(() => false))
  handle('pulse:discover', () => probe(config().workspace))
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.setAppUserModelId('dev.blasto.pulse.desktop')
  register(app, visit)
  app.on('activate', () => visit())
  function prepareQuit() {
    if (quitting) return
    quitting = true
    if (win && !win.isDestroyed()) store.save({ bounds: win.getNormalBounds() })
    store?.stable()
  }
  app.on('before-quit', prepareQuit)
  electron.autoUpdater?.on('before-quit-for-update', prepareQuit)
  app.whenReady().then(() => {
    store = createStore(path.join(app.getPath('userData'), 'settings.json'))
    safe = store.start()
    setTimeout(() => store.stable(), 30000).unref()
    createWindow(config().workspace)
    bind()
    tray = createTray(electron, asset('tray-icon.png'), visit)
    if (!safe && app.isPackaged && (process.platform !== 'linux' || process.env.APPIMAGE)) {
      update = updates(require('electron-updater').autoUpdater, electron.dialog, key => locale().t(key))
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
