const { preferences } = require('./security')

function attachHeader({ WebContentsView }, win, workspace, page, preload, locale, switcher, theme = () => ({}), accounts = () => ({})) {
  const view = new WebContentsView({ webPreferences: { ...preferences, preload } })
  view.setBackgroundColor('#00000000')
  win.contentView.addChildView(workspace)
  win.contentView.addChildView(view)
  const bar = view.webContents
  const body = workspace.webContents
  let expanded = false, previous, listening = false
  function layout() {
    const [width, height] = win.getContentSize()
    const suspended = switcher.state().suspended
    workspace.setBounds({ x: 0, y: 48, width, height: Math.max(0, height - 48) })
    workspace.setVisible(!suspended)
    view.setBounds({ x: 0, y: 0, width, height: expanded || suspended ? height : 48 })
  }
  function update() {
    if (win.isDestroyed() || bar.isDestroyed()) return
    const state = switcher.state()
    const { language, strings } = locale()
    const active = state.apps.length > 1
    if (active !== listening) {
      if (active) body.on('before-input-event', shortcut)
      else body.removeListener('before-input-event', shortcut)
      listening = active
    }
    const accountState = accounts()
    const key = JSON.stringify([language, state, theme(), accountState])
    if (previous === key) return
    expanded = false
    layout()
    if (bar.getURL() === page) {
      previous = key
      bar.send('header:state', {
        ...state, ...accountState, language, strings, mac: process.platform === 'darwin', theme: theme()
      })
      if (state.suspended) bar.focus()
    }
  }
  function expand(value) {
    if (typeof value !== 'boolean') return
    expanded = value
    layout()
    if (value) bar.focus()
  }
  function shortcut(event, input) {
    if (input.type !== 'keyDown' || input.alt || input.shift || !(input.control || input.meta) ||
        input.key.toLowerCase() !== 'k' || switcher.state().apps.length <= 1) return
    event.preventDefault()
    bar.send('header:jump')
  }
  win.on('resize', layout)
  win.on('closed', () => {
    if (!body.isDestroyed()) body.close()
    if (!bar.isDestroyed()) bar.close()
  })
  layout()
  bar.on('will-navigate', event => event.preventDefault())
  bar.setWindowOpenHandler(() => ({ action: 'deny' }))
  bar.on('did-finish-load', () => {
    previous = undefined
    update()
  })
  bar.loadURL(page)
  return { bar, update, expand }
}

module.exports = { attachHeader }
