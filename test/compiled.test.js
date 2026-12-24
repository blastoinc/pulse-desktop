const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const yaml = require('yaml')
const { verify } = require('../scripts/verify-compiled')

const bundle = Object.fromEntries(['main.js', 'preload.js', 'renderer/shell.html', 'renderer/shell.js', 'renderer/shell.css',
  'renderer/tokens.css', 'header-preload.js', 'renderer/header.html', 'renderer/header.js', 'renderer/header.css']
  .map(name => [`dist-app/${name}`, 'x']))
const icons = Object.fromEntries(['command-center', 'core', 'vibe', 'pulse', 'bots', 'admin']
  .map(id => [`assets/repo-icons/${id}.svg`, '<svg/>']))
const app = { ...bundle, ...icons, 'package.json': '{"main":"dist-app/main.js"}', 'assets/icon.svg': '<svg/>' }

function asar(files) {
  const tree = { files: {} }
  let offset = 0
  for (const [name, data] of Object.entries(files)) {
    const parts = name.split('/')
    const file = parts.pop()
    let node = tree
    for (const part of parts) node = node.files[part] ??= { files: {} }
    node.files[file] = { size: data.length, offset: String(offset) }
    offset += data.length
  }
  const json = Buffer.from(JSON.stringify(tree))
  const padded = Math.ceil(json.length / 4) * 4
  const header = Buffer.alloc(16 + padded)
  ;[4, padded + 8, padded + 4, json.length].forEach((value, index) => header.writeUInt32LE(value, index * 4))
  json.copy(header, 16)
  return Buffer.concat([header, Buffer.from(Object.values(files).join(''))])
}

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blasto-compiled-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('packages with raw source, maps or missing entry points are rejected', t => {
  const dir = scratch(t)
  const nested = path.join(dir, 'linux-unpacked', 'resources')
  const file = path.join(nested, 'app.asar')
  assert.throws(() => verify('--asar', dir), /No app\.asar/)
  fs.mkdirSync(nested, { recursive: true })
  const check = (files, target = file) => {
    fs.writeFileSync(file, asar(files))
    verify('--asar', target)
  }
  check(app)
  check(app, dir)
  for (const name of ['src/main/index.js', 'test/core.test.js', 'spec/service.blastospec', 'scripts/syntax.js', 'README.md',
    'node_modules/semver/index.js', 'dist-app/main.js.map', 'dist-app/main.ts', 'dist-app/view.tsx', 'dist-app/tool.py', 'dist-app/src/a.js']) {
    assert.throws(() => check({ ...app, [name]: 'x' }), /must not ship/, name)
  }
  assert.throws(() => check({ ...app, 'dist-app/main.js': '//# sourceMappingURL=main.js.map' }), /source map/)
  assert.throws(() => check({ ...app, 'package.json': '{"main":"src/main/index.js"}' }), /must start/)
  for (const name of Object.keys({ ...bundle, ...icons })) assert.throws(() => check({ ...app, [name]: '' }), /missing or empty/, name)
})

test('the bundle directory is checked before packaging', t => {
  const dir = scratch(t)
  fs.mkdirSync(path.join(dir, 'renderer'))
  for (const name of Object.keys(bundle)) fs.writeFileSync(path.join(dir, name.replace('dist-app/', '')), 'x')
  verify('--dir', dir)
  fs.writeFileSync(path.join(dir, 'main.js.map'), '{}')
  assert.throws(() => verify('--dir', dir), /must not ship/)
  assert.throws(() => verify('--other', dir), /Usage/)
})

test('every package build bundles first and ships no source or node_modules', () => {
  const { scripts, main } = require('../package.json')
  const { files, extraMetadata } = yaml.parse(fs.readFileSync('electron-builder.yml', 'utf8'))
  assert.equal(main, 'src/main/index.js')
  assert.equal(extraMetadata.main, 'dist-app/main.js')
  for (const name of ['build', 'build:signed', 'release']) assert.ok(scripts[name].startsWith('npm run bundle && electron-builder'), name)
  assert.deepEqual(files.filter(pattern => !pattern.startsWith('!')), ['dist-app/**/*', 'assets/**/*', 'LICENSE', 'package.json'])
  assert.ok(files.includes('!node_modules/**/*'))
})
