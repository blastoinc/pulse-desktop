const fs = require('node:fs')
const { origin, workspaceOrigin } = require('./security')
const home = 'https://pulse.blasto.dev'
const vibe = 'https://vibe.blasto.dev'
const clientId = 'pulse-desktop'
const languages = ['auto', 'en', 'es']
const themes = ['system', 'light', 'dark']

function migrate(data = {}) {
  if (!data || typeof data !== 'object') data = {}
  if (data.version > 2) throw new Error('Unsupported settings version')
  const workspace = workspaceOrigin(data.workspace) || (data.version < 2 && origin(data.serverUrl)) || home
  const bounds = data.bounds
  const valid = bounds && ['x','y','width','height'].every(k => Number.isSafeInteger(bounds[k])) &&
    bounds.width >= 640 && bounds.height >= 480 && bounds.width <= 20000 && bounds.height <= 20000
  return {
    version: 2, workspace, vibe: origin(data.vibe) || vibe,
    // Optional Core sign-in settings. Without coreOrigin the workspace names its Core.
    coreOrigin: origin(data.coreOrigin) || null,
    ssoClientId: typeof data.ssoClientId === 'string' && /^[A-Za-z0-9][\w.-]{0,99}$/.test(data.ssoClientId)
      ? data.ssoClientId : clientId,
    language: languages.includes(data.language) ? data.language : 'auto',
    theme: themes.includes(data.theme_preference) ? data.theme_preference : themes.includes(data.theme) ? data.theme : 'system',
    theme_preference: themes.includes(data.theme_preference) ? data.theme_preference : themes.includes(data.theme) ? data.theme : 'system',
    bounds: valid ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } : null,
    configured: data.configured === true || Boolean(data.version === 1 && origin(data.serverUrl)),
    recent: [...new Set((Array.isArray(data.recent) ? data.recent : []).map(workspaceOrigin).filter(Boolean))].slice(0, 6),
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
    connect(workspace) {
      if (!workspaceOrigin(workspace)) throw new TypeError('workspace')
      const other = workspace !== state.workspace && { coreOrigin: null, ssoClientId: null }
      save({ workspace, configured: true, ...other, recent: [workspace, ...state.recent] })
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
