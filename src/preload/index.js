const { contextBridge, ipcRenderer } = require('electron')

/** @typedef {{id:string,title:string}} Idea
 * @typedef {{workspace:string,vibe:string,language:string,theme:string}} Preferences
 * Shell methods require the bundled page. Product methods require the active workspace.
 */
if (process.isMainFrame) {
  function subscribe(channel, listener) {
    if (typeof listener !== 'function') throw new TypeError('listener')
    const handler = (_, value) => listener(value)
    ipcRenderer.on(channel, handler)
    return () => ipcRenderer.removeListener(channel, handler)
  }

  subscribe('pulse:locale', language => {
    if (document.documentElement) document.documentElement.lang = language
    window.dispatchEvent(new CustomEvent('blasto:locale-change', { detail: language }))
  })
  subscribe('pulse:theme', theme => {
    window.dispatchEvent(new CustomEvent('blasto:theme-change', { detail: theme }))
  })
  subscribe('pulse:help', hash => {
    if (location.protocol === 'https:' && (hash === '#help/docs' || hash === '#help/assistant')) {
      location.hash = hash
    }
  })

  let findBar
  function localizeFind(labels) {
    if (!findBar) return
    findBar.input.placeholder = labels.find
    findBar.input.setAttribute('aria-label', labels.find)
    findBar.close.textContent = labels.close
  }
  subscribe('pulse:find-labels', localizeFind)
  subscribe('pulse:find', labels => {
    if (findBar?.input.isConnected) return findBar.input.select()
    const bar = document.createElement('dialog')
    const input = document.createElement('input')
    const close = document.createElement('button')
    const channel = location.protocol === 'file:' ? 'desktop:find' : 'pulse:search'
    input.type = 'search'
    input.maxLength = 512
    findBar = { input, close }
    localizeFind(labels)
    close.onclick = () => bar.close()
    bar.onclose = () => {
      ipcRenderer.invoke(channel, '')
      findBar = undefined
      bar.remove()
    }
    input.oninput = () => ipcRenderer.invoke(channel, input.value)
    input.onkeydown = event => {
      if (event.key === 'Enter') ipcRenderer.invoke(channel, input.value)
      if (event.key === 'Escape') bar.close()
    }
    bar.append(input, close)
    document.body.append(bar)
    bar.style.position = 'fixed'
    bar.style.top = '0'
    bar.style.zIndex = '2147483647'
    bar.show()
    input.focus()
  })

  contextBridge.exposeInMainWorld('blastoDesktop', {
    entitlementRevisionChanged: revision => ipcRenderer.invoke('pulse:revision', revision),
    platform: 'desktop',
    onLocaleChanged: listener => subscribe('pulse:locale', listener),
    onThemeChanged: listener => subscribe('pulse:theme', listener),
    startOAuthFlow: mode => ipcRenderer.invoke('pulse:oauth', mode),
    onAuthCallback: listener => subscribe('pulse:auth', listener),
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
