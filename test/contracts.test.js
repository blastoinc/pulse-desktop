const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const yaml = require('yaml')
const { i18n, negotiate, locales, messages } = require('../src/shared/i18n')
const service = JSON.parse(fs.readFileSync(path.join(__dirname, '../spec/service.blastospec'), 'utf8'))
const contract = JSON.parse(fs.readFileSync(path.join(__dirname, '../spec/i18n.blastospec'), 'utf8'))

test('BCP-47 preferences and localized timestamps', () => {
  assert.equal(negotiate('es', ['en-US']), 'es')
  assert.equal(negotiate('auto', ['bad_tag','fr','es-MX','en']), 'es')
  assert.equal(negotiate('auto', ['en-GB','es']), 'en')
  assert.equal(negotiate(null, ['de']), 'en')
  assert.deepEqual(locales, contract.locales)
  const date = new Date(2025, 5, 19, 17, 25)
  for (const [language, tag] of Object.entries(locales)) {
    const format = new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'short' })
    assert.equal(i18n(language).format(date), format.format(date))
    assert.ok(i18n(language).t('checked', { time: 'XYZ' }).includes('XYZ'))
  }
  assert.notEqual(i18n('es').format(date), i18n('en').format(date))
})

test('translations have identical keys and tokens', () => {
  const { en, es } = messages
  const tokens = value => (value.match(/{{\w+}}/g) || []).sort()
  assert.deepEqual(Object.keys(en).sort(), Object.keys(es).sort())
  for (const key of Object.keys(en)) {
    assert.equal(typeof en[key], 'string', key)
    assert.equal(typeof es[key], 'string', key)
    assert.ok(en[key].trim() && es[key].trim(), key)
    assert.deepEqual(tokens(en[key]), tokens(es[key]), key)
  }
})

test('Spanish desktop copy uses formal usted and avoids em dashes', () => {
  const informal = [
    'tú|tu|tus|ti|contigo|tuy[oa]s?|te',
    'puedes|quieres|tienes|decides|necesitas|debes|sabes|haces|eliges|cambias|cambiáis',
    'digas|puedas|quieras|tengas|hagas|necesites|inténtalo|pruébalo|conectarte'
  ].join('|')
  const commands = [
    'empieza|comienza|crea|elige|configura|contacta|instala|abre|selecciona|escribe',
    'haz|pon|revisa|guarda|pulsa|usa|vuelve|lee|descubre|conoce|conecta|activa|cambia',
    'añade|agrega|envía|ejecuta|conserva|toma|observa|espera|termina|ahorra|inicia',
    'introduce|ingresa|restablece|intenta',
    // Require a command cue for words also used as nouns, e.g. "Prueba de estrés".
    '(?:prueba|descarga|consulta)\\s+(?:el|la|los|las|un|una|su|sus|este|esta|esto|Blasto|Pulse|ahora|aquí)'
  ].join('|')
  const informalWord = new RegExp('(?<![\\p{L}\\p{N}_])(?:' + informal + ')(?![\\p{L}\\p{N}_])', 'iu')
  const command = new RegExp('(?:^|[.!?¡:·])\\s*(?:' + commands + ')(?![\\p{L}\\p{N}_])', 'imu')

  // All bundled Spanish UI, including native menus and loopback pages, uses this catalog.
  for (const [key, value] of Object.entries(messages.es)) {
    const copy = value.normalize('NFC').replace(/{{\w+}}/g, '{}')
    const label = `es.${key}: ${value}`
    assert.doesNotMatch(copy, informalWord, label)
    assert.doesNotMatch(copy, command, label)
    if (copy.includes('\u2014')) {
      assert.match(copy.trim(), /^(?:[^\u2014]+·\s*)?\u2014$/u, label)
    }
  }
})

test('shell labels and status titles exist in every language', () => {
  const html = fs.readFileSync('src/renderer/shell.html', 'utf8')
  const keys = [...html.matchAll(/data-key="(\w+)"/g)].map(match => match[1])
  for (const lang of Object.keys(messages)) {
    const { t } = i18n(lang)
    for (const key of keys) assert.ok(t(key).trim(), key)
    for (const key of ['online','offline','welcome','checking','safe','settings']) {
      assert.ok(t('title', { status: t(key) }).includes(t(key)))
    }
  }
})

test('service and packaging agree', () => {
  const config = yaml.parse(fs.readFileSync('electron-builder.yml','utf8'))
  assert.equal(service.id, 'pulse-desktop')
  assert.equal(service.version, 5)
  assert.equal(contract.version, 5)
  assert.equal(contract.service, service.id)
  assert.equal(service.pairsWith, 'blastoinc/pulse')
  assert.equal(config.appId, service.appId)
  assert.equal(config.productName, service.name)
  assert.deepEqual(config.publish, { provider: 'generic', url: 'https://downloads.blasto.dev/pulse-desktop' })
  assert.equal(config.protocols[0].schemes[0] + '://', service.protocol)
  assert.equal(config.mac.hardenedRuntime, true)
  for (const [platform, expected] of Object.entries({mac:['dmg','zip'],win:['nsis'],linux:['AppImage','deb']})) {
    assert.deepEqual(config[platform].target.map(item => item.target), expected)
  }
})

test('PNG dimensions and signature', () => {
  for (const [file, size] of [['build/icon.png',512],['assets/icon-256.png',256],['assets/tray-icon.png',32]]) {
    const data = fs.readFileSync(file)
    assert.equal(data.toString('hex', 0, 8), '89504e470d0a1a0a')
    assert.equal(data.toString('ascii', 12, 16), 'IHDR')
    assert.equal(data.readUInt32BE(16), size)
    assert.equal(data.readUInt32BE(20), size)
  }
})

test('packaged Pulse icons stay wired without changing signing', () => {
  const config = yaml.parse(fs.readFileSync('electron-builder.yml', 'utf8'))
  const signed = fs.readFileSync('electron-builder.signed.js', 'utf8')
  for (const platform of ['mac', 'win', 'linux']) assert.equal(config[platform].icon, 'build/icon.png')
  assert.equal(config.mac.hardenedRuntime, true)
  assert.equal(config.mac.entitlements, 'build/entitlements.mac.plist')
  assert.match(signed, /electron-builder\.yml/)
  const pulse = fs.readFileSync('assets/icon.svg', 'utf8')
  const vibe = fs.readFileSync('assets/repo-icons/vibe.svg', 'utf8')
  assert.match(pulse, /#ad4828/)
  assert.match(pulse, /M70 270H158L222 110L290 400L352 270H442/)
  assert.notEqual(pulse, vibe)
  assert.ok(fs.statSync('assets/tray-icon.png').size > 0)
  assert.ok(fs.statSync('assets/icon-256.png').size > 0)
})

test('repository branding', () => {
  const forbidden = new RegExp([['blasto','333'],['fore','man']].map(parts => parts.join('')).join('|'), 'i')
  function scan(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['.git','node_modules','dist','dist-app','package-lock.json'].includes(entry.name)) continue
      const name = path.join(dir, entry.name)
      assert.doesNotMatch(name, forbidden)
      if (entry.isDirectory()) scan(name)
      if (entry.isFile() && !name.endsWith('.png')) assert.doesNotMatch(fs.readFileSync(name,'utf8'), forbidden, name)
    }
  }
  scan('.')
})
