const { contextBridge, ipcRenderer } = require('electron')

/** @typedef {{id:string,title:string}} Idea
 * @typedef {{workspace:string,vibe:string,language:string,theme:string}} Preferences
 * Shell methods require the bundled page. Product methods require the active workspace.
 */
if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('blastoDesktop', {
    /** @returns {Promise<object>} Desktop settings and localized shell strings */
    state: () => ipcRenderer.invoke('desktop:state'),
    /** @param {Preferences} preferences */
    save: preferences => ipcRenderer.invoke('desktop:save', preferences),
    /** @param {Preferences} preferences */
    connect: preferences => ipcRenderer.invoke('desktop:connect', preferences),
    reset: () => ipcRenderer.invoke('desktop:reset'),
    /** @param {Idea & {score:number}} idea @returns {Promise<boolean>} */
    notifyPulseScore: idea => ipcRenderer.invoke('pulse:score', idea),
    /** @param {Idea} idea @returns {Promise<boolean>} */
    openInVibe: idea => ipcRenderer.invoke('pulse:vibe', idea),
    /** @returns {Promise<{online:boolean,authenticated:boolean,features:string[]}>} */
    discover: () => ipcRenderer.invoke('pulse:discover')
  })
}
