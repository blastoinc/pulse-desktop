const { execFileSync } = require('node:child_process')
const { copyFileSync, rmSync } = require('node:fs')
const { join } = require('node:path')

const root = join(__dirname, '..')
const windows = process.platform === 'win32'

// esbuild writes no source maps unless asked, so --sourcemap must stay out of these arguments.
function esbuild(...args) {
  execFileSync(windows ? 'npx.cmd' : 'npx', [
    '--yes', 'esbuild@0.25.12', ...args, '--bundle', '--minify', '--legal-comments=none', '--log-level=warning'
  ], { cwd: root, stdio: 'inherit', shell: windows })
}

rmSync(join(root, 'dist-app'), { recursive: true, force: true })
esbuild('main=src/main/index.js', 'preload=src/preload/index.js', 'header-preload=src/preload/header.js', '--outdir=dist-app',
  '--platform=node', '--format=cjs', '--target=node22', '--external:electron')
esbuild('src/renderer/header.js', 'src/renderer/header.css', 'src/renderer/shell.js', 'src/renderer/shell.css', 'src/renderer/tokens.css', '--outdir=dist-app/renderer', '--format=iife')
copyFileSync(join(root, 'src/renderer/shell.html'), join(root, 'dist-app/renderer/shell.html'))
copyFileSync(join(root, 'src/renderer/header.html'), join(root, 'dist-app/renderer/header.html'))
