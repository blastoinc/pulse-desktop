const { contextBridge, ipcRenderer } = require('electron')

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('pulseHeader', {
    onState: listener => ipcRenderer.on('header:state', (_, state) => listener(state)),
    onJump: listener => ipcRenderer.on('header:jump', () => listener()),
    expand: value => ipcRenderer.invoke('header:expand', value),
    launch: (id, browser) => ipcRenderer.invoke('header:launch', { id, browser }),
    restore: () => ipcRenderer.invoke('header:restore'),
    retry: () => ipcRenderer.invoke('header:retry'),
    renew: () => ipcRenderer.invoke('header:renew'),
    switchAccount: id => ipcRenderer.invoke('header:switch-account', id),
    addAccount: () => ipcRenderer.invoke('header:add-account'),
    signOutAccount: () => ipcRenderer.invoke('header:sign-out'),
    signOutAll: () => ipcRenderer.invoke('header:sign-out-all'),
    startLinkQr: () => ipcRenderer.invoke('header:link-qr'),
    cancelLinkQr: () => ipcRenderer.invoke('header:link-qr-cancel')
  })
}
