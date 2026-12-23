const { readdirSync } = require('node:fs')
const { join } = require('node:path')
const { execFileSync } = require('node:child_process')

function check(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name)
    if (entry.isDirectory() && !['.git', 'dist', 'dist-app', 'node_modules'].includes(entry.name)) check(file)
    if (entry.isFile() && file.endsWith('.js')) execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' })
  }
}
check('.')
