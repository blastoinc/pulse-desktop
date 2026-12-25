const { execFileSync, spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { parse, stringify } = require('yaml')
const { tmpdir } = require('node:os')
const { basename, join } = require('node:path')

const any = /\S/
const uuid = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i
const base64 = /^[A-Za-z\d+/=\s]+$/
const packages = /\.(?:dmg|zip|exe|AppImage|deb)$/
const credentials = {
  darwin: {
    MACOS_CERTIFICATE_P12: ['secret MACOS_CERTIFICATE_P12', base64],
    MACOS_CERTIFICATE_PASSWORD: ['secret MACOS_CERTIFICATE_PASSWORD', any],
    APPLE_API_KEY_P8: ['secret APPLE_API_KEY_P8', /BEGIN PRIVATE KEY/],
    APPLE_API_KEY_ID: ['secret APPLE_API_KEY_ID', /^[A-Z\d]{10}$/i],
    APPLE_API_ISSUER_ID: ['secret APPLE_API_ISSUER_ID', uuid]
  },
  linux: {
    LINUX_GPG_PRIVATE_KEY: ['secret LINUX_GPG_PRIVATE_KEY', /BEGIN PGP PRIVATE KEY BLOCK/],
    LINUX_GPG_PASSPHRASE: ['secret LINUX_GPG_PASSPHRASE', any],
    LINUX_GPG_FINGERPRINT: ['secret LINUX_GPG_FINGERPRINT', /^[\dA-F]{40}$/i]
  },
  win32: {
    AZURE_SIGNING_ENDPOINT: ['secret AZURE_SIGNING_ENDPOINT', /^https:\/\/[a-z\d-]+\.codesigning\.azure\.net\/?$/],
    AZURE_SIGNING_ACCOUNT: ['secret AZURE_SIGNING_ACCOUNT', any],
    AZURE_CERTIFICATE_PROFILE: ['secret AZURE_CERTIFICATE_PROFILE', any],
    AZURE_CLIENT_ID: ['secret AZURE_CLIENT_ID', uuid],
    AZURE_TENANT_ID: ['secret AZURE_TENANT_ID', uuid],
    AZURE_SUBSCRIPTION_ID: ['secret AZURE_SUBSCRIPTION_ID', uuid]
  }
}

function check(env = process.env, platform = process.platform) {
  const required = credentials[platform]
  if (!required) throw Error(`Signing is not supported on ${platform}.`)
  const problems = Object.entries(required)
    .filter(([name, [, pattern]]) => !pattern.test(env[name] || ''))
    .map(([name, [source]]) => `${name} (GitHub ${source}) is ${any.test(env[name] || '') ? 'malformed' : 'missing'}`)
  if (problems.length) throw Error(`Signing is on, but credentials are incomplete. See docs/SIGNING.md.\n${problems.join('\n')}`)
}

function prepare(env = process.env, platform = process.platform) {
  if (platform !== 'darwin') return env
  const key = env.APPLE_API_KEY_P8 || ''
  const dir = mkdtempSync(join(tmpdir(), 'blasto-notarize-'))
  const path = join(dir, 'AuthKey.p8')
  writeFileSync(path, key.endsWith('\n') ? key : `${key}\n`, { mode: 0o600 })
  chmodSync(path, 0o600)
  Object.assign(process.env, {
    CSC_LINK: env.MACOS_CERTIFICATE_P12,
    CSC_KEY_PASSWORD: env.MACOS_CERTIFICATE_PASSWORD,
    APPLE_API_KEY: path,
    APPLE_API_KEY_ID: env.APPLE_API_KEY_ID,
    APPLE_API_ISSUER: env.APPLE_API_ISSUER_ID
  })
  return env
}

function powershell(...args) {
  execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', join(__dirname, 'sign-windows.ps1'), ...args], { stdio: 'inherit' })
}

function signWindows({ path }) {
  powershell('-Path', path)
}

function fingerprintOf(env) {
  return env.LINUX_GPG_FINGERPRINT.toUpperCase()
}

function withGpg(env, run) {
  const home = mkdtempSync(join(tmpdir(), 'blasto-gpg-'))
  const gpg = (args, input) => execFileSync('gpg', ['--batch', '--no-tty', '--homedir', home, ...args], {
    input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit']
  })
  try {
    gpg(['--import'], env.LINUX_GPG_PRIVATE_KEY)
    return run(gpg, home)
  } finally {
    try { execFileSync('gpgconf', ['--homedir', home, '--kill', 'gpg-agent']) } catch {}
    rmSync(home, { recursive: true, force: true })
  }
}

function verifySignature(gpg, signature, file, fingerprint) {
  const status = gpg(['--status-fd', '1', '--verify', signature, file])
  const valid = status.split('\n').find(line => line.startsWith('[GNUPG:] VALIDSIG '))
  if (!valid?.split(' ').includes(fingerprint)) throw Error(`${signature} was not made by ${fingerprint}.`)
}

function exportPublicKey(gpg, dest, fingerprint) {
  gpg(['--yes', '--armor', '--output', dest, '--export', fingerprint])
  const exported = readFileSync(dest, 'utf8')
  if (!exported.includes('BEGIN PGP PUBLIC KEY BLOCK')) throw Error('The Linux public key export is empty.')
  if (exported.includes('PRIVATE KEY')) throw Error('The Linux public key export must not include a private key.')
  const listed = gpg(['--with-colons', '--show-keys', dest])
  const found = listed.match(/^fpr:+([\dA-F]{40}):/m)
  if (found?.[1] !== fingerprint) throw Error(`blasto-release-key.asc does not match ${fingerprint}.`)
  return dest
}

function signLinux(files, env = process.env) {
  if (!files.length) throw Error('No Linux packages were found to sign.')
  const fingerprint = fingerprintOf(env)
  return withGpg(env, gpg => files.map(file => {
    const signature = `${file}.asc`
    gpg(['--yes', '--pinentry-mode', 'loopback', '--passphrase-fd', '0', '--local-user', fingerprint,
      '--armor', '--output', signature, '--detach-sign', file], env.LINUX_GPG_PASSPHRASE)
    verifySignature(gpg, signature, file, fingerprint)
    return signature
  }))
}

function writePublicKey(outDir, env = process.env) {
  const fingerprint = fingerprintOf(env)
  const dest = join(outDir, 'blasto-release-key.asc')
  return withGpg(env, gpg => exportPublicKey(gpg, dest, fingerprint))
}

function packageFiles(dir) {
  return readdirSync(dir).filter(name => packages.test(name)).sort()
}

function writeChecksums(dir, env = process.env) {
  const files = packageFiles(dir)
  if (!files.length) throw Error('No packages were found for SHA256SUMS.')
  const sums = files.map(name => `${createHash('sha256').update(readFileSync(join(dir, name))).digest('hex')}  ${name}`).join('\n') + '\n'
  const path = join(dir, 'SHA256SUMS')
  writeFileSync(path, sums)
  const signature = signLinux([path], env)[0]
  writePublicKey(dir, env)
  const fingerprint = fingerprintOf(env)
  withGpg(env, gpg => {
    verifySignature(gpg, signature, path, fingerprint)
    for (const name of files.filter(file => /\.(?:AppImage|deb)$/.test(file))) {
      const detached = join(dir, `${name}.asc`)
      if (!existsSync(detached)) throw Error(`${name}.asc is missing.`)
      verifySignature(gpg, detached, join(dir, name), fingerprint)
    }
  })
  return [path, signature, join(dir, 'blasto-release-key.asc')]
}

function verifyMac(outDir) {
  const apps = readdirSync(outDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^mac(-|$)/.test(entry.name))
    .flatMap(entry => readdirSync(join(outDir, entry.name)).filter(name => name.endsWith('.app')).map(name => join(outDir, entry.name, name)))
  if (!apps.length) throw Error('No macOS apps were found to verify.')
  const requirement = '=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
  for (const app of apps) {
    execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', '-R', requirement, app], { stdio: 'inherit' })
    const displayed = spawnSync('codesign', ['--display', '--verbose=2', app], { encoding: 'utf8' })
    const details = `${displayed.stdout || ''}${displayed.stderr || ''}`
    if (displayed.status !== 0) throw Error(`${basename(app)} could not be inspected.`)
    if (!/Authority=Developer ID Application:/.test(details)) throw Error(`${basename(app)} is not signed with Developer ID Application.`)
    if (!/flags=.*runtime/.test(details)) throw Error(`${basename(app)} is missing the hardened runtime.`)
    execFileSync('xcrun', ['stapler', 'validate', app], { stdio: 'inherit' })
  }
}

function pinUpdatePublisher(file, name) {
  if (!/\S/.test(name || '')) throw Error('The Windows publisher name is missing.')
  const data = parse(readFileSync(file, 'utf8')) || {}
  data.publisherName = [name]
  writeFileSync(file, stringify(data))
  if (!readFileSync(file, 'utf8').includes(name)) throw Error(`${file} does not pin ${name}.`)
}

function verifyWindows(outDir, artifacts) {
  const unpacked = join(outDir, 'win-unpacked')
  const files = readdirSync(unpacked, { recursive: true }).map(name => join(unpacked, name))
  const executables = [...files, ...artifacts].filter(file => file.endsWith('.exe'))
  if (!artifacts.some(file => file.endsWith('.exe'))) throw Error('No Windows installer was found to verify.')
  for (const file of executables) powershell('-Path', file, '-VerifyOnly')
}

// electron-builder skips signing with only a warning in some cases, so check the output before it is used.
function finish({ outDir, artifactPaths }) {
  if (process.platform === 'darwin') verifyMac(outDir)
  if (process.platform === 'win32') verifyWindows(outDir, artifactPaths)
  if (process.platform === 'linux') {
    const signed = signLinux(artifactPaths.filter(file => /\.(AppImage|deb)$/.test(file)))
    return [...signed, writePublicKey(outDir)]
  }
  return []
}

module.exports = { check, credentials, finish, pinUpdatePublisher, prepare, signLinux, signWindows, writeChecksums, writePublicKey }

if (require.main === module) {
  try {
    if (process.argv[2] === 'checksums') {
      check(process.env, 'linux')
      writeChecksums(process.argv[3] || 'dist')
    } else if (process.argv[2] === 'pin-publisher') {
      pinUpdatePublisher(process.argv[3], process.argv[4] || process.env.AZURE_SIGNER_NAME)
    } else check()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
