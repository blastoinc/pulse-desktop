const api = window.pulseHeader
const header = document.querySelector('header')
const billing = document.querySelector('main')
let strings, apps, mac, trigger, panel, search, list, results, selected, restoreBody
let accountTrigger, accountPanel, accounts = [], activeAccountId = null
let qrTimer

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

function initials(account) {
  const source = (account?.displayName || account?.email || '?').trim()
  const parts = source.split(/\s+/).filter(Boolean)
  return ((parts[0]?.[0] || '') + (parts[1]?.[0] || parts[0]?.[1] || '')).toUpperCase() || '?'
}

function hostOf(account) {
  try { return new URL(account.baseUrl).host } catch { return account.baseUrl || '' }
}

function closeAccounts() {
  if (!accountPanel) return
  clearInterval(qrTimer)
  qrTimer = undefined
  api.cancelLinkQr?.()
  accountPanel.remove()
  accountPanel = undefined
  accountTrigger?.setAttribute('aria-expanded', 'false')
  if (!panel) api.expand(false)
}

function paintQr(host, modules) {
  host.replaceChildren()
  if (!modules?.length) return
  const size = modules.length
  const quiet = 4
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', [-quiet, -quiet, size + quiet * 2, size + quiet * 2].join(' '))
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', strings.linkQr)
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

async function showLinkQr() {
  if (!accountPanel) return
  const result = await api.startLinkQr().catch(() => ({ error: 'qrFailed' }))
  if (result?.cancelled || !accountPanel) return
  accountPanel.replaceChildren()
  const title = element('h2', {}, strings.linkQr)
  const hint = element('p', {}, strings.linkQrHint)
  const code = element('div', { id: 'link-qr' })
  const countdown = element('p', { id: 'link-qr-status' })
  const refresh = element('button', { type: 'button' }, strings.qrRefresh)
  const back = element('button', { type: 'button' }, strings.qrCancel)
  refresh.onclick = () => showLinkQr()
  back.onclick = () => {
    closeAccounts()
    accountTrigger?.click()
  }
  accountPanel.append(title, hint, code, countdown, refresh, back)
  if (result?.error) {
    countdown.textContent = strings[result.error] || strings.qrFailed
    return
  }
  paintQr(code, result.modules)
  const tick = () => {
    const left = Math.max(0, Math.ceil((result.expiresAt - Date.now()) / 1000))
    countdown.textContent = strings.qrCountdown.replace('{{seconds}}', String(left))
    if (!left) clearInterval(qrTimer)
  }
  clearInterval(qrTimer)
  tick()
  qrTimer = setInterval(tick, 1000)
}

function close() {
  closeAccounts()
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

function accountRow(account, current) {
  const row = element('button', { role: 'menuitem', class: current ? 'account current' : 'account' })
  row.append(element('i', { 'aria-hidden': true }, initials(account)))
  const copy = element('span')
  copy.append(element('strong', {}, account.displayName || account.email || hostOf(account)))
  copy.append(element('small', {}, [account.email, hostOf(account)].filter(Boolean).join(' · ')))
  row.append(copy)
  if (!current) row.onclick = () => act(() => api.switchAccount(account.id))
  return row
}

/** Closes the menu first, because it covers the page that an account action opens. */
function act(action) {
  closeAccounts()
  return action().catch(() => {})
}

async function showAccounts() {
  if (accountPanel) return closeAccounts()
  close()
  const anchor = accountTrigger
  await api.expand(true)
  if (anchor !== accountTrigger || accountPanel) return
  accountTrigger.setAttribute('aria-expanded', 'true')
  accountPanel = element('section', { id: 'accounts', role: 'menu', 'aria-label': strings.accountMenu })
  // None is current while a workspace without a Core session is open, so each one can be chosen.
  const active = accounts.find(account => account.id === activeAccountId)
  if (active) accountPanel.append(accountRow(active, true))
  for (const account of accounts.filter(item => item.id !== active?.id)) {
    accountPanel.append(accountRow(account, false))
  }
  const add = element('button', { role: 'menuitem' }, strings.addAccount)
  add.onclick = () => act(api.addAccount)
  accountPanel.append(add)
  if (active) {
    const link = element('button', { role: 'menuitem' }, strings.linkQr)
    link.onclick = () => showLinkQr()
    accountPanel.append(link)
  }
  if (active) {
    const out = element('button', { role: 'menuitem' }, strings.signOut)
    out.onclick = () => act(api.signOutAccount)
    accountPanel.append(out)
  }
  if (accounts.length > 1) {
    const all = element('button', { role: 'menuitem' }, strings.signOutAll)
    all.onclick = () => act(api.signOutAll)
    accountPanel.append(all)
  }
  document.body.append(accountPanel)
}

function moveAccount(key) {
  const rows = [...accountPanel.children].filter(row => row.onclick)
  const at = rows.indexOf(document.activeElement)
  const next = { ArrowDown: at + 1, ArrowUp: at < 0 ? -1 : at - 1, Home: 0, End: -1 }[key]
  rows[(next + rows.length) % rows.length].focus()
}

function keydown(event) {
  const { key, ctrlKey, metaKey } = event
  const several = apps.length > 1
  if ((ctrlKey || metaKey) && key.toLowerCase() === 'k') {
    if (!several) return
    event.preventDefault()
    if (!search) show(true)
    return
  }
  // The account menu handles its own keys, with any number of apps.
  if (accountPanel) {
    if (key === 'Escape') {
      closeAccounts()
      accountTrigger.focus()
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) moveAccount(key)
    else return
    event.preventDefault()
    return
  }
  const arrow = key === 'ArrowDown' || key === 'ArrowUp'
  if (!panel && arrow && accountTrigger && document.activeElement === accountTrigger) {
    event.preventDefault()
    showAccounts().then(() => { if (accountPanel) moveAccount(key) })
    return
  }
  if (!several) return
  if (!panel) {
    if (arrow) {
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
  if (accountPanel && !accountTrigger.contains(event.target)) {
    const rect = accountPanel.getBoundingClientRect()
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
      event.preventDefault()
      closeAccounts()
    }
  }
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
  accounts = state.accounts || []
  activeAccountId = state.activeAccountId || null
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
  }
  document.addEventListener('keydown', keydown)
  const current = accounts.find(account => account.id === activeAccountId)
  if (accounts.length) {
    accountTrigger = element('button', {
      class: 'account-trigger', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
      'aria-label': strings.accountMenu
    }, initials(current))
    accountTrigger.onclick = () => showAccounts()
    header.replaceChildren(trigger, accountTrigger)
  } else {
    accountTrigger = undefined
    header.replaceChildren(trigger)
  }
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
