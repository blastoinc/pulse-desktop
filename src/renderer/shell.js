const api = window.blastoDesktop
const select = selector => document.querySelector(selector)
const submit = select('#login button[type=submit]')
const more = select('#more')
const moreToggle = select('#more-toggle')
const qrPanel = select('#qr')
const fields = ['workspace', 'vibe', 'theme', 'language']
const values = () => Object.fromEntries(fields.map(key => [key, select('#' + key).value.trim()]))
let strings
let failed = false
let qrTimer

function applyTheme(preference) {
  const value = ['light', 'dark'].includes(preference) ? preference : 'system'
  document.documentElement.setAttribute('data-theme', value)
  select('#theme').value = value
  for (const button of document.querySelectorAll('[data-theme-value]')) {
    const checked = button.dataset.themeValue === value
    button.setAttribute('aria-checked', checked)
    button.tabIndex = checked ? 0 : -1
  }
}

function status(text, kind) {
  const node = select('small')
  node.textContent = text || ''
  if (kind) node.dataset.kind = kind
  else delete node.dataset.kind
}

function setMore(open) {
  more.hidden = !open
  moreToggle.setAttribute('aria-expanded', open)
}

function paintQr(modules) {
  const host = select('#qr-code')
  host.replaceChildren()
  if (!modules?.length) return
  const size = modules.length
  const quiet = 4
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', [-quiet, -quiet, size + quiet * 2, size + quiet * 2].join(' '))
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', strings.qrSignIn)
  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
  bg.setAttribute('x', -quiet)
  bg.setAttribute('y', -quiet)
  bg.setAttribute('width', size + quiet * 2)
  bg.setAttribute('height', size + quiet * 2)
  bg.setAttribute('fill', '#fff')
  svg.append(bg)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!modules[y][x]) continue
      const cell = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
      cell.setAttribute('x', x)
      cell.setAttribute('y', y)
      cell.setAttribute('width', 1)
      cell.setAttribute('height', 1)
      cell.setAttribute('fill', '#111')
      svg.append(cell)
    }
  }
  host.append(svg)
}

function stopQrClock() {
  clearInterval(qrTimer)
  qrTimer = undefined
}

function showQr(challenge) {
  qrPanel.hidden = false
  paintQr(challenge.modules)
  const tick = () => {
    const left = Math.max(0, Math.ceil((challenge.expiresAt - Date.now()) / 1000))
    select('#qr-status').textContent = strings.qrCountdown.replace('{{seconds}}', String(left))
    if (!left) stopQrClock()
  }
  stopQrClock()
  tick()
  qrTimer = setInterval(tick, 1000)
}

function hideQr() {
  stopQrClock()
  qrPanel.hidden = true
  select('#qr-code').replaceChildren()
  select('#qr-status').textContent = ''
}

function render(state) {
  strings = state.strings
  document.documentElement.lang = state.lang
  applyTheme(state.theme_preference || state.theme)
  for (const node of document.querySelectorAll('[data-key]')) node.textContent = strings[node.dataset.key]
  select('h1').textContent = strings[state.addingAccount ? 'addAccount' : state.status] || strings.welcome
  select('aside').hidden = !state.safe
  select('#hint').textContent = strings.loginHint
  status(state.time && state.status !== 'welcome' ? strings.checked.replace('{{time}}', state.time) : '')
  submit.disabled = state.status === 'checking'
  submit.textContent = strings[submit.disabled ? 'checking' : failed || state.status === 'offline' ? 'retry' : 'ssoSignIn']
  if (state.status === 'settings') setMore(true)
}

api.state().then(state => {
  select('#workspace').value = state.lastUrl || state.workspace || ''
  select('#vibe').value = state.vibe || ''
  select('#language').value = state.language
  failed = state.status === 'offline'
  render(state)
})

select('#language').onchange = async () => render(await api.save(values()))

for (const button of document.querySelectorAll('[data-theme-value]')) {
  button.onclick = async () => {
    applyTheme(button.dataset.themeValue)
    status(strings.themeSaving, 'info')
    const state = await api.save(values())
    render(state)
    if (state.themeStatus === 'error') status(strings.themeError, 'error')
    else status(strings.themeSaved, 'success')
  }
}

moreToggle.onclick = () => setMore(more.hidden)
select('#reset').onclick = () => api.reset()

async function connect(core) {
  hideQr()
  submit.disabled = true
  submit.textContent = strings.checking
  status(strings.checking, 'info')
  const result = await api.connect({ ...values(), core })
  if (result?.error) {
    failed = true
    status(strings[result.error] || strings.ssoFailed, 'error')
    submit.disabled = false
    submit.textContent = strings.retry
  } else if (result) {
    failed = result.status === 'offline'
    render(result)
    if (failed) status(strings.offline, 'error')
  }
}

async function startQr() {
  submit.disabled = true
  status(strings.checking, 'info')
  const result = await api.startQr(values().workspace)
  // Another way to sign in replaced this code and now controls the button.
  if (result?.cancelled) return
  submit.disabled = false
  submit.textContent = strings[failed ? 'retry' : 'ssoSignIn']
  if (result?.error) {
    failed = true
    status(strings[result.error] || strings.qrFailed, 'error')
    return
  }
  status('')
  showQr(result)
}

select('#login').onsubmit = event => {
  event.preventDefault()
  connect(true)
}
select('#password-login').onsubmit = event => {
  event.preventDefault()
  hideQr()
  submit.disabled = true
  status(strings.checking, 'info')
  api.password({
    workspace: values().workspace,
    username: select('#username').value.trim(),
    password: select('#password').value
  }).then(result => {
    select('#password').value = ''
    // Another way to sign in replaced this attempt and now controls the button.
    if (result?.cancelled) return
    if (result?.error) {
      failed = true
      status(strings[result.error] || strings.ssoFailed, 'error')
      submit.disabled = false
      submit.textContent = strings.retry
    } else if (result) {
      failed = result.status === 'offline'
      render(result)
      if (failed) status(strings.offline, 'error')
    }
  })
}
select('#open-workspace').onclick = () => connect(false)
select('#qr-start').onclick = () => startQr()
select('#qr-refresh').onclick = () => startQr()
select('#qr-cancel').onclick = () => {
  hideQr()
  status('')
  submit.disabled = false
  api.cancelQr()
}

api.onQr(event => {
  if (event?.status === 'approved') hideQr()
  else if (event?.error) {
    failed = true
    hideQr()
    status(strings[event.error] || strings.qrFailed, 'error')
    submit.disabled = false
    submit.textContent = strings.retry
  } else if (event?.modules) showQr(event)
})

api.onLocaleChanged(async () => {
  const state = await api.state()
  select('#language').value = state.language
  render(state)
})
api.onThemeChanged(theme => applyTheme(theme.theme_preference || theme.source))
