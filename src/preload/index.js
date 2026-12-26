const { contextBridge, ipcRenderer } = require('electron')

/** @typedef {{id:string,title:string}} Idea
 * @typedef {{workspace:string,vibe:string,language:string,theme:string,theme_preference:string}} Preferences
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
  let appearance = { source: 'system', dark: false, theme_preference: 'system' }
  function applyAppearance(theme) {
    appearance = { ...appearance, ...theme }
    if (location.protocol === 'file:' && document.documentElement) {
      document.documentElement.setAttribute('data-theme', appearance.theme_preference || appearance.source || 'system')
    }
    paintFind()
  }
  subscribe('pulse:theme', theme => {
    applyAppearance(theme)
    window.dispatchEvent(new CustomEvent('blasto:theme-change', { detail: theme }))
  })
  subscribe('pulse:help', hash => {
    if (location.protocol === 'https:' && (hash === '#help/docs' || hash === '#help/assistant')) {
      location.hash = hash
    }
  })

  let findBar
  function paintFind() {
    if (!findBar) return
    const dark = appearance.dark === true
    const surface = dark ? '#262530' : '#FFFFFF'
    const ink = dark ? '#F6F5FA' : '#161529'
    const line = dark ? '#3F3C50' : '#CDC8E8'
    const accent = dark ? '#FF785A' : '#7C3AED'
    Object.assign(findBar.bar.style, {
      position: 'fixed', top: '12px', right: '12px', zIndex: '2147483647', margin: '0',
      display: 'flex', alignItems: 'center', gap: '8px', padding: '8px',
      background: surface, color: ink, border: '1px solid ' + line,
      borderRadius: '16px', boxShadow: dark ? '0 10px 20px rgba(0,0,0,.45)' : '0 8px 20px rgba(76,58,158,.10)'
    })
    Object.assign(findBar.input.style, {
      minWidth: '220px', padding: '8px 10px', border: '1px solid ' + line,
      borderRadius: '10px', background: dark ? '#1B1A22' : '#F0EEF9', color: ink, outline: 'none'
    })
    Object.assign(findBar.close.style, {
      padding: '8px 12px', border: '0', borderRadius: '11px', cursor: 'pointer',
      background: accent, color: dark ? '#141318' : '#FFFFFF', fontWeight: '650'
    })
    findBar.input.style.setProperty('caret-color', accent)
    findBar.close.style.color = dark ? '#141318' : '#FFFFFF'
    findBar.input.style.color = ink
  }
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
    findBar = { bar, input, close }
    localizeFind(labels)
    paintFind()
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
    startQr: workspace => ipcRenderer.invoke('desktop:qr-start', workspace),
    cancelQr: () => ipcRenderer.invoke('desktop:qr-cancel'),
    password: credentials => ipcRenderer.invoke('desktop:password', credentials),
    onQr: listener => subscribe('desktop:qr', listener),
    reset: () => ipcRenderer.invoke('desktop:reset'),
    /** @param {Idea & {score:number}} idea @returns {Promise<boolean>} */
    notifyPulseScore: idea => ipcRenderer.invoke('pulse:score', idea),
    /** @param {Idea} idea @returns {Promise<boolean>} */
    openInVibe: idea => ipcRenderer.invoke('pulse:vibe', idea),
    /** @returns {Promise<{online:boolean,authenticated:boolean,features:string[]}>} */
    discover: () => ipcRenderer.invoke('pulse:discover')
  })
}
