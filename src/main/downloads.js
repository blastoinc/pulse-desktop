const path = require('node:path')

function safeFilename(name) {
  let file = path.win32.basename(String(name || '')).normalize('NFC')
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '_')
    .replace(/^[. ]+|[. ]+$/g, '') || 'Pulse'
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(\.|$)/i.test(file)) file = '_' + file
  const ext = path.extname(file)
  if (Buffer.byteLength(file) > 220) {
    file = Array.from(file).slice(0, 45).join('') + (Buffer.byteLength(ext) <= 32 ? ext : '')
  }
  return file.trimEnd().replace(/[. ]+$/, '')
}

function downloads(session, { app, Notification, shell }, locale, active) {
  session.on('will-download', (event, item, contents) => {
    if (!active(contents)) return event.preventDefault()
    const file = safeFilename(item.getFilename())
    const { t } = locale()
    item.setSaveDialogOptions({
      title: t('saveAs'), buttonLabel: t('save'), defaultPath: path.join(app.getPath('downloads'), file)
    })
    function announce(key, saved) {
      if (!Notification.isSupported()) return
      const { t, format } = locale()
      const notice = new Notification({
        title: t(key, { file: saved ? path.basename(saved) : file }), body: format(Date.now())
      })
      if (saved) notice.on('click', () => shell.showItemInFolder(saved))
      notice.show()
      return notice
    }
    const progress = announce('downloading')
    let milestone = 0
    item.on('updated', () => {
      const total = item.getTotalBytes()
      if (!progress || total <= 0) return
      const fraction = item.getReceivedBytes() / total
      const next = Math.floor(fraction * 4)
      if (next <= milestone || next >= 4) return
      milestone = next
      const { language, t } = locale()
      progress.title = t('downloading', { file })
      progress.body = new Intl.NumberFormat(language, { style: 'percent' }).format(fraction)
      progress.silent = true
      progress.show()
    })
    item.once('done', (_, state) => {
      progress?.close()
      if (state === 'completed') announce('downloaded', item.getSavePath())
      if (state === 'interrupted') announce('interrupted')
    })
  })
}

module.exports = { downloads, safeFilename }
