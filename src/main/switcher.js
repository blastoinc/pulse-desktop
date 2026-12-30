const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { switchOrigin } = require('./security')

const catalog = {
  'command-center': ['Command Center', 'blasto-command-center://'],
  core: ['Blasto Core', null],
  vibe: ['Blasto Vibe', 'blasto-vibe://'],
  pulse: ['Blasto Pulse', 'blasto-pulse://'],
  bots: ['Blasto Bots', 'blasto-bots://']
}

function validApp(row) {
  if (!row || typeof row.id !== 'string' || !Object.hasOwn(catalog, row.id)) return false
  const [name, scheme] = catalog[row.id]
  return Object.keys(row).length === 6 && row.name === name && row.icon_key === row.id &&
    row.uri_scheme === scheme && typeof row.sso_handoff === 'boolean' && !!switchOrigin(row.web_url)
}

function parseSwitcher(data) {
  const block = data?.switcher
  if (data?.api_version !== '1' || block?.current_app !== 'pulse' || Object.keys(block).length !== 3) return
  const { revision, entitled_apps: listed } = block
  if (!Number.isSafeInteger(revision) || revision < 0 || !Array.isArray(listed)) return
  // Older workspaces still list Blasto Admin, which no longer exists.
  const apps = listed.filter(row => row?.id !== 'admin')
  if (!apps.every(validApp) || new Set(apps.map(row => row.id)).size !== apps.length) return
  return { ...block, entitled_apps: apps }
}

async function installed(scheme, app, platform = process.platform, run = promisify(execFile)) {
  if (!scheme || !Object.values(catalog).some(([, uri]) => uri === scheme)) return false
  if (platform === 'linux') {
    const mime = 'x-scheme-handler/' + scheme.slice(0, -3)
    const { stdout } = await run('xdg-mime', ['query', 'default', mime], { timeout: 2000 })
    return /\.desktop$/.test(stdout.trim())
  }
  if (platform === 'win32' || platform === 'darwin') return !!app.getApplicationNameForProtocol(scheme).trim()
  return false
}

async function handoff(row, { probe, open, allowed }, browser = false) {
  if (!validApp(row) || row.id === 'pulse') return false
  const { web_url, uri_scheme } = row
  if (!browser && uri_scheme) {
    try {
      if (await probe(uri_scheme) && allowed()) {
        await open(uri_scheme + 'open?origin=' + encodeURIComponent(web_url))
        return true
      }
    } catch { /* Missing desktop handler or failed launch. */ }
  }
  if (!allowed()) return false
  try { await open(web_url); return true } catch { return false }
}

async function readSwitcher(base, request) {
  for (const path of ['/api/entitlements', '/api/app-switcher']) {
    const response = await request(base + path, {
      credentials: 'include', redirect: 'manual', cache: 'no-store',
      headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000)
    })
    if ([404, 405].includes(response.status)) continue
    if (response.status >= 500) throw new Error('Unavailable')
    if (!response.ok) return {}
    const data = await response.json().catch(() => null)
    if (data?.switcher !== undefined) return { block: parseSwitcher(data) }
  }
  return {}
}

// One in-memory entry per active workspace session. Account changes invalidate outstanding reads and launches.
function createSwitcher({ request, changed, probe, open }) {
  let base, block, generation = 0, last = -Infinity, account = 0
  const rows = () => block?.entitled_apps || []
  const state = () => ({ apps: rows().map(({ id, name }) => ({ id, name })) })
  function clear(origin = base) {
    generation++
    account++
    base = origin
    block = undefined
    last = -Infinity
    changed(state())
  }
  async function refresh(origin, reason) {
    if (!origin) return
    if (base !== origin) clear(origin)
    if (reason === 'focus' && Date.now() - last < 60000) return
    if (typeof reason === 'number' && reason <= block?.revision) return
    last = Date.now()
    const current = ++generation
    let result
    try { result = await readSwitcher(origin, request) } catch { return }
    if (base !== origin || current !== generation) return
    block = result.block
    changed(state())
  }
  async function launch(id, browser) {
    if (typeof browser !== 'boolean' || rows().length <= 1) return false
    const session = account
    const row = rows().find(item => item.id === id)
    const allowed = () => session === account && rows().length > 1 &&
      rows().some(item => item.id === id && item.web_url === row.web_url)
    return handoff(row, { probe, open, allowed }, browser)
  }
  return { state, clear, refresh, launch }
}

module.exports = { parseSwitcher, installed, handoff, createSwitcher }
