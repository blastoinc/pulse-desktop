function updates(updater, dialog, translate, timestamp = () => undefined) {
  updater.autoInstallOnAppQuit = false
  updater.allowDowngrade = false
  updater.allowPrerelease = false
  let manual = false
  function report(key) {
    if (manual) dialog.showMessageBox({ message: translate(key), detail: timestamp(), buttons: [translate('ok')] })
    manual = false
  }
  updater.on('error', () => report('failed'))
  updater.on('update-not-available', () => report('current'))
  updater.on('update-downloaded', async () => {
    const { response } = await dialog.showMessageBox({
      message: translate('ready'), detail: timestamp(), buttons: [translate('restart'), translate('later')], cancelId: 1
    })
    if (response === 0) updater.quitAndInstall()
  })
  async function check(interactive) {
    manual = interactive
    try { await updater.checkForUpdates() } catch { report('failed') }
  }
  check(false)
  return () => check(true)
}
module.exports = { updates }
