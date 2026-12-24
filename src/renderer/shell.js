const api = window.blastoDesktop
const select = selector => document.querySelector(selector)
const submit = select('button[type=submit]')
const fields = ['workspace', 'vibe', 'theme', 'language']
const values = () => Object.fromEntries(fields.map(key => [key, select('#' + key).value.trim()]))
let strings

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

function render(state) {
  strings = state.strings
  document.documentElement.lang = state.lang
  applyTheme(state.theme_preference || state.theme)
  for (const node of document.querySelectorAll('[data-key]')) node.textContent = strings[node.dataset.key]
  select('h1').textContent = strings[state.status]
  select('aside').hidden = !state.safe
  status(state.time ? strings.checked.replace('{{time}}', state.time) : '')
  submit.disabled = state.status === 'checking'
  submit.textContent = strings[submit.disabled ? 'checking' : state.status === 'offline' ? 'retry' : 'connect']
}

api.state().then(state => {
  for (const key of fields) select('#' + key).value = state[key]
  for (const url of state.recent) select('#recent').append(new Option(url, url))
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

select('#reset').onclick = () => api.reset()
select('form').onsubmit = async event => {
  event.preventDefault()
  submit.disabled = true
  submit.textContent = strings.checking
  status(strings.checking, 'info')
  const result = await api.connect(values())
  if (result?.error) {
    status(strings[result.error], 'error')
    submit.disabled = false
    submit.textContent = strings.retry
  } else if (result) render(result)
}
api.onLocaleChanged(async () => {
  const state = await api.state()
  select('#language').value = state.language
  render(state)
})
api.onThemeChanged(theme => applyTheme(theme.theme_preference || theme.source))
