const { workspaceOrigin: origin } = require('./security')
const features = ['pain_mining', 'pulse_score', 'stress_test', 'planning_worksheets', 'vibe_handoff', 'markdown_export', 'project_import', 'project_sharing', 'email_notifications', 'offline_research', 'willingness_to_pay', 'incumbent_weakness', 'workflow_bottlenecks', 'regulatory_shifts', 'clarifying_prompts']

async function discover(base, request = fetch) {
  if (!origin(base)) throw new TypeError('workspace')
  async function probe(path) {
    try {
      const response = await request(origin(base) + '/api/' + path, {
        credentials: 'include', redirect: 'error', signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json' }
      })
      if (!response.ok) return null
      const data = await response.json()
      return data && typeof data === 'object' ? data : null
    } catch { return null }
  }
  const [cap, health, me] = await Promise.all(['capabilities', 'health', 'auth/me'].map(probe))
  const flags = cap?.capabilities ?? cap?.features ?? cap ?? {}
  return {
    online: Boolean(health || cap) && health?.ok !== false && !['down','error','unhealthy'].includes(health?.status),
    authenticated: Boolean(me && me.authenticated !== false && me.user !== null),
    features: features.filter(key => Array.isArray(flags) ? flags.includes(key) : flags?.[key] === true)
  }
}
module.exports = { discover, features }
