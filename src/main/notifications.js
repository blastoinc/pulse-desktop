const { validId, route } = require('./deep-links')
const { origin } = require('./security')

function validIdea(idea) {
  return validId(idea?.id) && typeof idea.title === 'string' &&
    idea.title.trim().length > 0 && idea.title.length <= 180 && !/[\x00-\x1f]/.test(idea.title)
}

function notify(Notification, idea, t, visit, timestamp = '') {
  if (!validIdea(idea) || !Number.isFinite(idea.score) || idea.score < 0 ||
      idea.score > 100 || !Notification.isSupported()) return false
  const badge = t(idea.score >= 80 ? 'high' : idea.score >= 60 ? 'medium' : 'low')
  const notice = new Notification({
    title: idea.title, body: t('score', { score: idea.score, badge }) + (timestamp ? ' · ' + timestamp : '')
  })
  notice.on('click', () => visit(route('blasto-pulse://opportunity/' + idea.id)))
  notice.show()
  return true
}

async function handoff(idea, base, open) {
  if (!validIdea(idea) || !origin(base)) return false
  const query = new URLSearchParams({ id: idea.id, title: idea.title })
  try { await open('blasto-vibe://handoff?' + query) }
  catch { await open(origin(base) + '/ideas?' + query) }
  return true
}
module.exports = { notify, handoff }
