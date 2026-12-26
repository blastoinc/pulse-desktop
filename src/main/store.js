const fs = require('node:fs')
const { origin, workspaceOrigin, loginOrigin, normalizeBlastoUrl } = require('./security')
const clientId = 'pulse-desktop'
const languages = ['auto', 'en', 'es']
const themes = ['system', 'light', 'dark']

function migrate(data = {}) {
  if (!data || typeof data !== 'object') data = {}
  if (data.version > 2) throw new Error('Unsupported settings version')
  const workspace = workspaceOrigin(data.workspace) || (data.version < 2 && origin(data.serverUrl)) || ''
  const bounds = data.bounds
  const valid = bounds && ['x','y','width','height'].every(k => Number.isSafeInteger(bounds[k])) &&
    bounds.width >= 640 && bounds.height >= 480 && bounds.width <= 20000 && bounds.height <= 20000
  const lastUrl = normalizeBlastoUrl(data.lastUrl) || workspace || ''
  return {
    version: 2, workspace, vibe: loginOrigin(data.vibe) || workspaceOrigin(data.vibe) || '',
    lastUrl,
    // Optional Core sign-in settings. Without coreOrigin the workspace names its Core.
    coreOrigin: origin(data.coreOrigin) || null,
    ssoClientId: typeof data.ssoClientId === 'string' && /^[A-Za-z0-9][\w.-]{0,99}$/.test(data.ssoClientId)
      ? data.ssoClientId : clientId,
    language: languages.includes(data.language) ? data.language : 'auto',
    theme: themes.includes(data.theme_preference) ? data.theme_preference : themes.includes(data.theme) ? data.theme : 'system',
    theme_preference: themes.includes(data.theme_preference) ? data.theme_preference : themes.includes(data.theme) ? data.theme : 'system',
    bounds: valid ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } : null,
    // A workspace opened without a Core session. Saved accounts stay available but do not replace it.
    localWorkspace: workspaceOrigin(data.localWorkspace) || loginOrigin(data.localWorkspace) || null,
    // Set by a recovery reset. Saved accounts stay closed until the person chooses one or signs in.
    accountsPaused: data.accountsPaused === true,
    accountsImported: data.accountsImported === true,
    configured: data.configured === true || Boolean(data.version === 1 && origin(data.serverUrl)),
    recent: [...new Set((Array.isArray(data.recent) ? data.recent : []).map(value => workspaceOrigin(value) || loginOrigin(value)).filter(Boolean))].slice(0, 6),
    started: Number.isFinite(data.started) ? data.started : null,
    crashes: Number.isInteger(data.crashes) && data.crashes > 0 ? data.crashes : 0
  }
}

function createStore(file) {
  let raw
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')) }
  catch (error) {
    if (error instanceof SyntaxError) fs.renameSync(file, file + '.corrupt-' + Date.now())
    else if (error.code !== 'ENOENT') throw error
  }
  let state = migrate(raw)
  function save(patch, base = state) {
    const merged = { ...base, ...patch }
    if (themes.includes(patch?.theme_preference)) merged.theme = merged.theme_preference = patch.theme_preference
    else if (themes.includes(patch?.theme)) merged.theme = merged.theme_preference = patch.theme
    const next = migrate(merged)
    fs.writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 })
    fs.renameSync(file + '.tmp', file)
    state = next
    return state
  }
  return {
    get: () => state, save,
    reset: () => save({}, {}),
    start(now = Date.now()) {
      const rapid = state.started !== null && now >= state.started && now - state.started < 30000
      return save({ started: now, crashes: rapid ? state.crashes + 1 : 0 }).crashes >= 3
    },
    stable: () => save({ started: null, crashes: 0 }),
    remember(url) {
      const lastUrl = normalizeBlastoUrl(url)
      if (lastUrl) save({ lastUrl })
      return lastUrl
    },
    /** The client that a workspace uses once connected. Another workspace never inherits custom Core settings. */
    clientFor: workspace => state.workspace && workspace !== state.workspace ? clientId : state.ssoClientId,
    /** The Core address set for a workspace, or null when the workspace names its own Core. */
    coreFor: workspace => state.workspace && workspace !== state.workspace ? null : state.coreOrigin,
    connect(workspace) {
      const base = workspaceOrigin(workspace) || loginOrigin(workspace)
      if (!base) throw new TypeError('workspace')
      const other = state.workspace && base !== state.workspace && { coreOrigin: null, ssoClientId: null }
      save({ workspace: base, lastUrl: base, configured: true, ...other, recent: [base, ...state.recent] })
    }
  }
}

/** Keeps the Core session encrypted by the OS. Without OS encryption it lasts until the app quits. */
function createVault(file, safeStorage, platform = process.platform) {
  const secure = () => safeStorage.isEncryptionAvailable() &&
    (platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
  function read() {
    try {
      const data = fs.readFileSync(file)
      return secure() ? JSON.parse(safeStorage.decryptString(data)) : null
    } catch { return null }
  }
  function save(value) {
    try {
      if (!value || !secure()) return fs.rmSync(file, { force: true })
      fs.writeFileSync(file + '.tmp', safeStorage.encryptString(JSON.stringify(value)), { mode: 0o600 })
      fs.renameSync(file + '.tmp', file)
    } catch (error) { console.error('Core session not saved', error.code) }
  }
  return { read, save }
}
module.exports = { migrate, createStore, createVault, languages, themes }
