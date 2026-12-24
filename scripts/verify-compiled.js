const { closeSync, openSync, readFileSync, readSync, readdirSync, statSync } = require('node:fs')
const { basename, join, relative, sep } = require('node:path')

const compiled = ['main.js', 'preload.js', 'renderer/shell.html', 'renderer/shell.js', 'renderer/shell.css',
  'renderer/tokens.css', 'header-preload.js', 'renderer/header.html', 'renderer/header.js', 'renderer/header.css'].map(name => `dist-app/${name}`)
const icons = ['command-center', 'core', 'vibe', 'pulse', 'bots', 'admin'].map(id => `assets/repo-icons/${id}.svg`)
const shipped = /^(?:(?:dist-app|assets)\/|package\.json$|LICENSE(?:\.\w+)?$)/
const raw = /(?:^|\/)(?:src|tests?|spec|scripts|node_modules)\/|\.(?:[cm]?tsx?|jsx|py|map)$/i

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = join(dir, entry.name)
    return entry.isDirectory() ? walk(file) : [file]
  })
}

function readBundle(dir) {
  return walk(dir).map(file => ({
    name: `dist-app/${relative(dir, file).split(sep).join('/')}`, data: readFileSync(file)
  }))
}

// ASAR layout: four little-endian uint32 values, a JSON file tree, then the file contents.
function readAsar(path) {
  const archive = openSync(path, 'r')
  const read = (position, size) => {
    const data = Buffer.alloc(size)
    if (readSync(archive, data, 0, size, position) !== size) throw Error(`${path} is truncated.`)
    return data
  }
  try {
    const sizes = read(0, 16)
    const start = 8 + sizes.readUInt32LE(4)
    const list = (node, parent) => Object.entries(node.files).flatMap(([key, entry]) => {
      const name = parent + key
      if (entry.files) return list(entry, `${name}/`)
      if (entry.link) return [{ name, data: Buffer.alloc(0) }]
      return [{ name, data: entry.unpacked ? readFileSync(join(`${path}.unpacked`, name)) : read(start + Number(entry.offset), entry.size) }]
    })
    return list(JSON.parse(read(16, sizes.readUInt32LE(12)).toString('utf8')), '')
  } finally {
    closeSync(archive)
  }
}

function inspect(files, packaged) {
  const contents = new Map(files.map(({ name, data }) => [name, data]))
  const problems = []
  for (const [name, data] of contents) {
    if (!shipped.test(name) || raw.test(name)) problems.push(`${name} must not ship`)
    if (data.includes('sourceMappingURL')) problems.push(`${name} refers to a source map`)
  }
  for (const name of packaged ? [...compiled, ...icons] : compiled) if (!contents.get(name)?.length) problems.push(`${name} is missing or empty`)
  if (packaged && JSON.parse(contents.get('package.json') || '{}').main !== compiled[0]) {
    problems.push(`package.json must start ${compiled[0]}`)
  }
  return problems
}

function verify(option, path) {
  if (!path || !['--dir', '--asar'].includes(option)) {
    throw Error('Usage: node scripts/verify-compiled.js --dir <dist-app> | --asar <app.asar or dist>')
  }
  const packaged = option === '--asar'
  const targets = packaged && statSync(path).isDirectory() ? walk(path).filter(file => basename(file) === 'app.asar') : [path]
  if (!targets.length) throw Error(`No app.asar was found in ${path}.`)
  for (const target of targets) {
    const files = packaged ? readAsar(target) : readBundle(target)
    const problems = inspect(files, packaged)
    if (problems.length) throw Error(`${target} is not compiled-only.\n${problems.join('\n')}`)
    console.log(`${target} contains only compiled output (${files.length} files)`)
  }
}

module.exports = { verify }

if (require.main === module) {
  try { verify(...process.argv.slice(2)) } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
