const api = window.pulseHeader
const header = document.querySelector('header')
const billing = document.querySelector('main')
let strings, apps, mac, trigger, panel, search, list, results, selected, restoreBody

function element(tag, attributes = {}, text = '') {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value)
  node.textContent = text
  return node
}

function label(node, { id, name }) {
  node.append(element('img', { src: '../../assets/repo-icons/' + id + '.svg', alt: '', 'aria-hidden': true }),
    element('span', {}, name))
}

function close() {
  if (!panel) return
  panel.remove()
  panel = search = undefined
  trigger.setAttribute('aria-expanded', 'false')
  api.expand(false)
  if (restoreBody) api.restore()
  else trigger.focus()
  restoreBody = false
}

async function choose(app, event) {
  if (!app) return
  close()
  if (app.id === 'pulse') return
  const browser = event.ctrlKey || event.metaKey || event.button === 1
  if (!await api.launch(app.id, browser).catch(() => false)) {
    const message = element('span', { role: 'alert' }, strings.switcher_error)
    header.append(message)
    setTimeout(() => message.remove(), 5000)
  }
}

function select(index) {
  if (!results.length) return
  selected = (index + results.length) % results.length
  const row = list.children[selected]
  if (search) {
    for (const item of list.children) item.setAttribute('aria-selected', item === row)
    search.setAttribute('aria-activedescendant', row.id)
    row.scrollIntoView({ block: 'nearest' })
  } else row.focus()
}

function renderRows() {
  list.replaceChildren()
  results = apps.filter(app => app.name.toLowerCase().includes(search?.value.trim().toLowerCase() || ''))
  for (const app of results) {
    const row = element('button', { id: app.id, role: search ? 'option' : 'menuitem', tabindex: -1 })
    label(row, app)
    if (app.id === 'pulse') {
      row.setAttribute('aria-current', 'page')
      row.append(element('b', { 'aria-label': strings.switcher_current_badge }, '✓'))
    }
    row.onclick = event => choose(app, event)
    row.onauxclick = event => { if (event.button === 1) choose(app, event) }
    row.onmousedown = event => event.preventDefault()
    list.append(row)
  }
  if (!results.length) {
    search.removeAttribute('aria-activedescendant')
    list.append(element('div', { role: 'status' }, strings.switcher_no_results))
  }
  select(0)
}

async function show(quick, fromBody = false) {
  close()
  const anchor = trigger
  await api.expand(true)
  if (anchor !== trigger || panel) return
  restoreBody = fromBody
  panel = element(quick ? 'dialog' : 'section', {
    'aria-label': quick ? strings.switcher_sheet_title : strings.switcher_menu_label
  })
  list = element('div', {
    id: 'apps', role: quick ? 'listbox' : 'menu', 'aria-label': strings.switcher_menu_label
  })
  if (quick) {
    panel.setAttribute('aria-modal', 'true')
    panel.setAttribute('role', 'dialog')
    search = element('input', {
      role: 'combobox', 'aria-expanded': true, 'aria-controls': 'apps', 'aria-autocomplete': 'list',
      'aria-label': strings.switcher_search_placeholder, placeholder: strings.switcher_search_placeholder,
      spellcheck: false, autocomplete: 'off'
    })
    search.oninput = renderRows
    const field = element('label')
    field.append(element('i', { 'aria-hidden': true }), search, element('kbd', {}, 'Esc'))
    panel.append(field, list)
    panel.oncancel = event => { event.preventDefault(); close() }
  } else {
    trigger.setAttribute('aria-expanded', 'true')
    const footer = element('footer', {}, strings.switcher_shortcut_hint)
    footer.append(element('kbd', {}, mac ? '⌘K' : 'Ctrl+K'))
    panel.append(element('h2', {}, strings.switcher_menu_label), list, footer)
  }
  document.body.append(panel)
  if (quick) {
    panel.showModal()
    search.focus()
  }
  renderRows()
}

function keydown(event) {
  const { key, ctrlKey, metaKey } = event
  if ((ctrlKey || metaKey) && key.toLowerCase() === 'k') {
    event.preventDefault()
    if (!search) show(true)
    return
  }
  if (!panel) {
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault()
      show(false).then(() => { if (panel && key === 'ArrowUp') select(-1) })
    }
    return
  }
  const moves = { ArrowDown: selected + 1, ArrowUp: selected - 1, Home: 0, End: -1 }
  if (Object.hasOwn(moves, key)) select(moves[key])
  else if (key === 'Escape') close()
  else if (key === 'Tab') search ? search.focus() : close()
  else if (key === 'Enter' || (!search && key === ' ')) choose(results[selected], event)
  else return
  event.preventDefault()
}

document.addEventListener('pointerdown', event => {
  if (!panel || trigger.contains(event.target)) return
  const rect = panel.getBoundingClientRect()
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
    event.preventDefault()
    close()
  }
})

api.onJump(() => { if (apps?.length > 1) show(true, true) })
api.onState(state => {
  close()
  document.removeEventListener('keydown', keydown)
  document.documentElement.lang = state.language
  document.documentElement.setAttribute('data-theme', state.theme?.theme_preference || state.theme?.source || 'system')
  strings = state.strings
  apps = state.apps
  mac = state.mac
  const active = apps.length > 1
  trigger = element(active ? 'button' : 'div', { class: 'brand' })
  label(trigger, { id: 'pulse', name: 'Blasto Pulse' })
  if (active) {
    trigger.setAttribute('aria-haspopup', 'menu')
    trigger.setAttribute('aria-controls', 'apps')
    trigger.setAttribute('aria-expanded', 'false')
    trigger.setAttribute('aria-label', strings.switcher_aria_label)
    trigger.append(element('i', { 'aria-hidden': true }))
    trigger.onclick = () => panel ? close() : show(false)
    document.addEventListener('keydown', keydown)
  }
  header.replaceChildren(trigger)
  billing.hidden = !state.suspended
  billing.replaceChildren()
  if (state.suspended) {
    billing.append(element('h1', {}, strings.billingTitle), element('p', {}, strings.billingBody))
    if (state.renewable) {
      const renew = element('button', {}, strings.billingRenew)
      renew.onclick = () => api.renew().catch(() => {})
      billing.append(renew)
    }
    const retry = element('button', {}, strings.switcher_retry)
    retry.onclick = () => api.retry()
    billing.append(retry)
  }
})
