const { shortcuts, languageMenu } = require('./menu')
function createTray({ Tray, Menu }, icon, visit) {
  const tray = new Tray(icon)
  tray.on('click', () => visit())
  return actions => {
    const { t, workspace, status } = actions
    tray.setToolTip(t('title', { status: t(status) }))
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: t(status) + (workspace ? ' · ' + new URL(workspace).host : ''), enabled: false },
      ...shortcuts(actions), languageMenu(actions), { label: t('quit'), role: 'quit' }
    ]))
  }
}
module.exports = { createTray }
