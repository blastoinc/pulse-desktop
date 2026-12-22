const fs = require('node:fs')
const { origin } = require('./security')
const home = 'https://pulse.blasto.dev'
const vibe = 'https://vibe.blasto.dev'
const languages = ['auto', 'en', 'es']
const themes = ['system', 'light', 'dark']

function migrate(data = {}) {
  if (!data || typeof data !== 'object') data = {}
  if (data.version > 2) throw new Error('Unsupported settings version')
  const workspace = origin(data.workspace) || (data.version < 2 && origin(data.serverUrl)) || home
  const bounds = data.bounds
  const valid = bounds && ['x','y','width','height'].every(k => Number.isSafeInteger(bounds[k])) &&
    bounds.width >= 640 && bounds.height >= 480 && bounds.width <= 20000 && bounds.height <= 20000
  return {
    version: 2, workspace, vibe: origin(data.vibe) || vibe,
    language: languages.includes(data.language) ? data.language : 'auto',
    theme: themes.includes(data.theme) ? data.theme : 'system',
    bounds: valid ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } : null,
    configured: data.configured === true || Boolean(data.version === 1 && origin(data.serverUrl)),
    recent: [...new Set((Array.isArray(data.recent) ? data.recent : []).map(origin).filter(Boolean))].slice(0, 6),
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
    const next = migrate({ ...base, ...patch })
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
      if (!origin(workspace)) throw new TypeError('workspace')
      save({ workspace, configured: true, recent: [workspace, ...state.recent] })
    }
  }
}
module.exports = { migrate, createStore, languages, themes }
