const { languages } = require('./store')
function shortcuts({ t, visit, settings }) {
  return [
    { label: t('show'), click: () => visit() },
    { label: t('research'), accelerator: 'CmdOrCtrl+Shift+R', click: () => visit('/research/new') },
    { label: t('settings'), accelerator: 'CmdOrCtrl+,', click: settings }
  ]
}
function languageMenu({ t, language, change }) {
  return { label: t('language'), submenu: languages.map(code => ({
    label: t(code), type: 'radio', checked: language === code, click: () => change(code)
  })) }
}
function menu(Menu, actions) {
  const { t, update } = actions
  const roles = (...names) => names.map(role => ({ role, label: t(role) }))
  const mac = process.platform === 'darwin'
  const appItems = [...roles('about'), ...(update ? [{ label: t('update'), click: update }] : []),
    ...roles(...(mac ? ['hide','quit'] : ['quit']))]
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ label: 'Blasto Pulse Desktop', submenu: appItems }] : []),
    { label: t('file'), submenu: [...shortcuts(actions), languageMenu(actions), ...(mac ? [] : appItems)] },
    { label: t('edit'), submenu: roles('undo','redo','cut','copy','paste','selectAll') },
    { label: t('view'), submenu: roles('reload','zoomIn','zoomOut','resetZoom','togglefullscreen') },
    { label: t('window'), submenu: roles('minimize','close') }
  ]))
}
module.exports = { menu, shortcuts, languageMenu }
