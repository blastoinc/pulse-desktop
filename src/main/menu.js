const { languages } = require('./store')
const { helpRoutes } = require('./deep-links')
function shortcuts({ t, visit, settings }) {
  return [
    { label: t('show'), click: () => visit() },
    { label: t('research'), accelerator: 'CmdOrCtrl+Shift+R', click: () => visit('/research/new') },
    ...['dashboard','opportunities','stress-test','worksheets','shared','webSettings'].map((key, i) => ({
      label: t(key), accelerator: 'CmdOrCtrl+' + (i + 1),
      click: () => visit(key === 'dashboard' ? '/' : key === 'webSettings' ? '/settings' : '/' + key)
    })),
    { label: t('settings'), accelerator: 'CmdOrCtrl+,', click: settings }
  ]
}
function languageMenu({ t, language, change }) {
  return { label: t('language'), submenu: languages.map(code => ({
    label: t(code), type: 'radio', checked: language === code, click: () => change(code)
  })) }
}
function menu(Menu, actions) {
  const { t, update, sso, signIn, signOut } = actions
  const roles = (...names) => names.map(role => ({ role, label: t(role) }))
  const mac = process.platform === 'darwin'
  const appItems = [...roles('about'), ...(update ? [{ label: t('update'), click: update }] : []),
    ...roles(...(mac ? ['hide','quit'] : ['quit']))]
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ label: t('appName'), submenu: appItems }] : []),
    { label: t('file'), submenu: [...shortcuts(actions),
      ...(sso ? [{ label: t('ssoSignIn'), click: () => signIn() }, { label: t('ssoSignOut'), click: () => signOut() }] : []),
      languageMenu(actions), ...(mac ? [] : appItems)] },
    { label: t('edit'), submenu: roles('undo','redo','cut','copy','paste','pasteAndMatchStyle','selectAll') },
    { label: t('view'), submenu: [
      { label: t('back'), accelerator: 'CmdOrCtrl+[', click: () => actions.history(-1) },
      { label: t('forward'), accelerator: 'CmdOrCtrl+]', click: () => actions.history(1) },
      ...roles('reload'),
      { role: 'forceReload', label: t('forceReload'), accelerator: 'CmdOrCtrl+Alt+R' },
      { label: t('find'), accelerator: 'CmdOrCtrl+F', click: actions.find },
      ...roles('zoomIn','zoomOut','resetZoom','togglefullscreen')
    ] },
    { label: t('window'), submenu: roles('minimize','close') },
    { role: 'help', label: t('help'), submenu: [
      { label: t('documentation'), accelerator: 'F1', click: () => actions.visit(helpRoutes.docs) },
      { label: t('helpAssistant'), accelerator: 'CmdOrCtrl+Shift+H', click: () => actions.visit(helpRoutes.assistant) }
    ] }
  ]))
}
function contextMenu(t, params, contents, clipboard) {
  const items = []
  if (params.dictionarySuggestions?.length) {
    items.push({ label: t('suggestions'), enabled: false })
    for (const word of params.dictionarySuggestions.slice(0, 6)) {
      items.push({ label: word.replaceAll('&', '&&'), click: () => contents.replaceMisspelling(word) })
    }
    items.push({ type: 'separator' })
  }
  for (const role of ['cut','copy','paste','pasteAndMatchStyle','selectAll']) {
    const flag = role === 'pasteAndMatchStyle' ? 'canPaste' : 'can' + role[0].toUpperCase() + role.slice(1)
    items.push({ role, label: t(role), enabled: Boolean(params.editFlags[flag]) })
  }
  if (params.linkURL) items.push({ label: t('copyLink'), click: () => clipboard.writeText(params.linkURL) })
  return items
}

module.exports = { contextMenu, menu, shortcuts, languageMenu }
