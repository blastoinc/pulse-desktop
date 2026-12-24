const { themes } = require('./store')
const path = '/api/profile/theme'

function preference(value) {
  return themes.includes(value) ? value : undefined
}

function canvas(dark) {
  return dark ? '#141318' : '#F8F7FC'
}

async function read(base, request) {
  try {
    const response = await request(base + path, {
      credentials: 'include', redirect: 'error', cache: 'no-store',
      headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(2500)
    })
    if (!response.ok) return null
    const data = await response.json()
    const theme_preference = preference(data?.theme_preference)
    return theme_preference ? { theme_preference, synced: data.synced === true } : null
  } catch { return null }
}

async function write(base, request, theme_preference) {
  if (!preference(theme_preference)) return null
  try {
    const response = await request(base + path, {
      method: 'PUT', credentials: 'include', redirect: 'error', cache: 'no-store',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme_preference }),
      signal: AbortSignal.timeout(2500)
    })
    if (!response.ok) return { theme_preference, synced: false, error: true }
    const data = await response.json().catch(() => ({}))
    return { theme_preference: preference(data?.theme_preference) || theme_preference, synced: data.synced === true }
  } catch {
    return { theme_preference, synced: false, error: true }
  }
}

module.exports = { path, preference, canvas, read, write }
