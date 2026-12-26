const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { canvas, preference, read, write, path } = require('../src/main/theme')
const { themes } = require('../src/main/store')

test('theme_preference accepts system, light and dark only', () => {
  assert.deepEqual(themes, ['system', 'light', 'dark'])
  assert.equal(preference('dark'), 'dark')
  assert.equal(preference('sepia'), undefined)
  assert.equal(canvas(false), '#F8F7FC')
  assert.equal(canvas(true), '#141318')
})

test('profile theme reads and writes the workspace contract', async () => {
  const calls = []
  const request = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET', body: options.body })
    if (url.endsWith(path) && (options.method || 'GET') === 'GET') {
      return Response.json({ theme_preference: 'light', synced: true })
    }
    if (url.endsWith(path) && options.method === 'PUT') {
      return Response.json({ theme_preference: JSON.parse(options.body).theme_preference, synced: true })
    }
    return new Response('no', { status: 404 })
  }
  assert.deepEqual(await read('https://pulse.blasto.dev', request), { theme_preference: 'light', synced: true })
  assert.deepEqual(await write('https://pulse.blasto.dev', request, 'dark'), { theme_preference: 'dark', synced: true })
  assert.equal(await write('https://pulse.blasto.dev', request, 'sepia'), null)
  assert.equal(calls[1].body, JSON.stringify({ theme_preference: 'dark' }))
})

test('desktop chrome uses the locked 06 and 03 tokens', () => {
  const tokens = fs.readFileSync('src/renderer/tokens.css', 'utf8')
  const shell = fs.readFileSync('src/renderer/shell.css', 'utf8')
  const header = fs.readFileSync('src/renderer/header.css', 'utf8')
  // Sections are grids, so hidden ones need a rule that wins over that.
  assert.match(shell, /\[hidden\] \{ display: none !important \}/)
  for (const value of ['#F8F7FC', '#7C3AED', '#FF785A', '#141318', '--blasto-radius-md: 11px',
    '--blasto-radius-input: 10px', '--blasto-radius-card: 16px', '--blasto-radius-lg: 20px',
    '--blasto-radius-pill: 999px', 'Outfit', 'Geist']) {
    assert.ok(tokens.includes(value), value)
  }
  assert.match(fs.readFileSync('src/renderer/shell.html', 'utf8'), /data-theme-value="system"/)
  assert.match(fs.readFileSync('src/renderer/shell.html', 'utf8'), /data-theme="system"/)
  for (const css of [shell, header]) {
    assert.doesNotMatch(css, /#ad4828|#f29a75|#f7f6f2|#fffefa|#282725|#1f1e1d/i)
  }
  const spec = JSON.parse(fs.readFileSync('spec/service.blastospec', 'utf8'))
  assert.deepEqual(spec.webParity.theme.values, themes)
  assert.equal(spec.webParity.theme.field, 'theme_preference')
})
