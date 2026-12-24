const { contextBridge, ipcRenderer } = require('electron')

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('pulseHeader', {
    onState: listener => ipcRenderer.on('header:state', (_, state) => listener(state)),
    onJump: listener => ipcRenderer.on('header:jump', () => listener()),
    expand: value => ipcRenderer.invoke('header:expand', value),
    launch: (id, browser) => ipcRenderer.invoke('header:launch', { id, browser }),
    restore: () => ipcRenderer.invoke('header:restore'),
    retry: () => ipcRenderer.invoke('header:retry'),
    renew: () => ipcRenderer.invoke('header:renew')
  })
}
