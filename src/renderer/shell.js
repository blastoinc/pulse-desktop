const api = window.blastoDesktop
const select = selector => document.querySelector(selector)
const submit = select('button[type=submit]')
const fields = ['workspace', 'vibe', 'theme', 'language']
const values = () => Object.fromEntries(fields.map(key => [key, select('#' + key).value.trim()]))
let strings

function render(state) {
  strings = state.strings
  document.documentElement.lang = state.lang
  for (const node of document.querySelectorAll('[data-key]')) node.textContent = strings[node.dataset.key]
  select('h1').textContent = strings[state.status]
  select('aside').hidden = !state.safe
  select('small').textContent = state.time ? strings.checked.replace('{{time}}', state.time) : ''
  submit.disabled = state.status === 'checking'
  submit.textContent = strings[submit.disabled ? 'checking' : state.status === 'offline' ? 'retry' : 'connect']
}
api.state().then(state => {
  for (const key of fields) select('#' + key).value = state[key]
  for (const url of state.recent) select('#recent').append(new Option(url, url))
  render(state)
})
for (const node of document.querySelectorAll('select')) {
  node.onchange = async () => render(await api.save(values()))
}
select('#reset').onclick = () => api.reset()
select('form').onsubmit = async event => {
  event.preventDefault()
  submit.disabled = true
  submit.textContent = strings.checking
  const result = await api.connect(values())
  if (result?.error) {
    select('small').textContent = strings[result.error]
    submit.disabled = false
    submit.textContent = strings.retry
  } else if (result) render(result)
}
api.onLocaleChanged(async () => {
  const state = await api.state()
  select('#language').value = state.language
  render(state)
})
