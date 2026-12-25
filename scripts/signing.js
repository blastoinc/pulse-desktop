const { execFileSync, spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { basename, join } = require('node:path')

const any = /\S/
const uuid = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i
const keyId = /^[A-Z\d]{10}$/i
const credentials = {
  darwin: {
    MACOS_CERTIFICATE_P12: ['secret MACOS_CERTIFICATE_P12', any],
    MACOS_CERTIFICATE_PASSWORD: ['secret MACOS_CERTIFICATE_PASSWORD', any],
    APPLE_API_KEY_P8: ['secret APPLE_API_KEY_P8', /BEGIN PRIVATE KEY/],
    APPLE_API_KEY_ID: ['secret APPLE_API_KEY_ID', keyId],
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

// Map the uniform secret names onto the variables electron-builder and notarytool expect.
function prepare(env = process.env, platform = process.platform) {
  check(env, platform)
  if (platform !== 'darwin') return env
  env.CSC_LINK = env.MACOS_CERTIFICATE_P12
  env.CSC_KEY_PASSWORD = env.MACOS_CERTIFICATE_PASSWORD
  env.APPLE_API_KEY_ID = env.APPLE_API_KEY_ID.trim()
  env.APPLE_API_ISSUER = env.APPLE_API_ISSUER_ID.trim()
  if (!env.APPLE_API_KEY || !/\.p8$/i.test(env.APPLE_API_KEY)) {
    const dir = mkdtempSync(join(tmpdir(), 'blasto-notarize-'))
    const key = join(dir, `AuthKey_${env.APPLE_API_KEY_ID}.p8`)
    writeFileSync(key, env.APPLE_API_KEY_P8, { mode: 0o600 })
    env.APPLE_API_KEY = key
  }
  return env
}

function powershell(...args) {
  execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', join(__dirname, 'sign-windows.ps1'), ...args], { stdio: 'inherit' })
}

function signWindows({ path }) {
  powershell('-Path', path)
}

function fingerprintOf(value) {
  return String(value || '').replace(/\s+/g, '').toUpperCase()
}

function signLinux(files, env = process.env, outDir) {
  if (!files.length) throw Error('No Linux packages were found to sign.')
  const fingerprint = fingerprintOf(env.LINUX_GPG_FINGERPRINT)
  const home = mkdtempSync(join(tmpdir(), 'blasto-gpg-'))
  const gpg = (args, input) => execFileSync('gpg', ['--batch', '--no-tty', '--homedir', home, ...args], {
    input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit']
  })
  try {
    gpg(['--import'], env.LINUX_GPG_PRIVATE_KEY)
    let listed = ''
    try { listed = gpg(['--with-colons', '--list-keys', fingerprint]) } catch {}
    if (!listed.split('\n').some(line => line.startsWith('fpr:') && line.split(':').includes(fingerprint))) {
      throw Error(`The private key does not match LINUX_GPG_FINGERPRINT ${fingerprint}.`)
    }
    const signatures = files.map(file => {
      const signature = `${file}.asc`
      gpg(['--yes', '--pinentry-mode', 'loopback', '--passphrase-fd', '0', '--local-user', fingerprint,
        '--armor', '--output', signature, '--detach-sign', file], env.LINUX_GPG_PASSPHRASE)
      const status = gpg(['--status-fd', '1', '--verify', signature, file])
      const valid = status.split('\n').find(line => line.startsWith('[GNUPG:] VALIDSIG '))
      if (!valid?.split(' ').includes(fingerprint)) throw Error(`${signature} was not made by ${fingerprint}.`)
      return signature
    })
    if (!outDir) return signatures
    const sums = join(outDir, 'SHA256SUMS')
    writeFileSync(sums, files.map(file => `${createHash('sha256').update(readFileSync(file)).digest('hex')}  ${basename(file)}`).join('\n') + '\n')
    const sumsSignature = `${sums}.asc`
    gpg(['--yes', '--pinentry-mode', 'loopback', '--passphrase-fd', '0', '--local-user', fingerprint,
      '--armor', '--output', sumsSignature, '--detach-sign', sums], env.LINUX_GPG_PASSPHRASE)
    const sumsStatus = gpg(['--status-fd', '1', '--verify', sumsSignature, sums])
    const sumsValid = sumsStatus.split('\n').find(line => line.startsWith('[GNUPG:] VALIDSIG '))
    if (!sumsValid?.split(' ').includes(fingerprint)) throw Error('SHA256SUMS.asc was not made by the pinned fingerprint.')
    const publicKey = join(outDir, 'blasto-release-key.asc')
    writeFileSync(publicKey, gpg(['--armor', '--export', fingerprint]))
    if (!/BEGIN PGP PUBLIC KEY BLOCK/.test(readFileSync(publicKey, 'utf8'))) {
      throw Error('The shared public key blasto-release-key.asc is missing.')
    }
    return [...signatures, sums, sumsSignature, publicKey]
  } finally {
    try { execFileSync('gpgconf', ['--homedir', home, '--kill', 'gpg-agent']) } catch {}
    rmSync(home, { recursive: true, force: true })
  }
}

function codesignDetails(app) {
  const result = spawnSync('codesign', ['--display', '--verbose=2', app], { encoding: 'utf8' })
  return `${result.stdout || ''}${result.stderr || ''}`
}

function verifyMac(outDir) {
  const apps = readdirSync(outDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^mac(-|$)/.test(entry.name))
    .flatMap(entry => readdirSync(join(outDir, entry.name)).filter(name => name.endsWith('.app')).map(name => join(outDir, entry.name, name)))
  if (!apps.length) throw Error('No macOS apps were found to verify.')
  for (const app of apps) {
    const details = codesignDetails(app)
    const team = details.match(/^TeamIdentifier=([A-Z\d]{10})$/m)
    if (!/Authority=Developer ID Application: /.test(details) || !team) {
      throw Error(`${app} is not signed with Developer ID.`)
    }
    if (!/flags=.*runtime/.test(details)) throw Error(`${app} is missing the hardened runtime.`)
    // The certificate field is Apple's marker for Developer ID Application.
    const requirement = '=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' +
      ` and certificate leaf[subject.OU] = "${team[1]}"`
    execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', '-R', requirement, app], { stdio: 'inherit' })
    execFileSync('xcrun', ['stapler', 'validate', app], { stdio: 'inherit' })
  }
}

function pinWindowsPublisher(appOutDir, publisherName = process.env.AZURE_SIGNER_NAME) {
  const name = String(publisherName || '').trim()
  if (!name) throw Error('AZURE_SIGNER_NAME is missing. Pin the publisher from the signed app first.')
  const file = join(appOutDir, 'resources', 'app-update.yml')
  if (!existsSync(file)) throw Error(`${file} is missing.`)
  // Load yaml only when pinning. Credential checks run before npm install.
  const { parse, stringify } = require('yaml')
  const config = parse(readFileSync(file, 'utf8')) || {}
  config.publisherName = name
  writeFileSync(file, stringify(config))
  const written = parse(readFileSync(file, 'utf8'))
  if (written?.publisherName !== name) throw Error('The packaged app does not pin its update publisher.')
  return file
}

function verifyWindows(outDir, artifacts) {
  const unpacked = join(outDir, 'win-unpacked')
  const files = readdirSync(unpacked, { recursive: true }).map(name => join(unpacked, name))
  const executables = [...files, ...artifacts].filter(file => file.endsWith('.exe'))
  if (!artifacts.some(file => file.endsWith('.exe'))) throw Error('No Windows installer was found to verify.')
  for (const file of executables) powershell('-Path', file, '-VerifyOnly')
  const update = join(unpacked, 'resources', 'app-update.yml')
  const publisher = String(process.env.AZURE_SIGNER_NAME || '').trim()
  if (!publisher) throw Error('AZURE_SIGNER_NAME is missing. Pin the publisher from the signed app first.')
  const { parse } = require('yaml')
  if (!existsSync(update) || parse(readFileSync(update, 'utf8'))?.publisherName !== publisher) {
    throw Error('The packaged app does not pin its update publisher.')
  }
}

// electron-builder skips signing with only a warning in some cases, so check the output before it is used.
function finish({ outDir, artifactPaths }) {
  if (process.platform === 'darwin') verifyMac(outDir)
  if (process.platform === 'win32') verifyWindows(outDir, artifactPaths)
  if (process.platform === 'linux') {
    return signLinux(artifactPaths.filter(file => /\.(AppImage|deb)$/.test(file)), process.env, outDir)
  }
  return []
}

module.exports = { check, credentials, finish, pinWindowsPublisher, prepare, signLinux, signWindows }

if (require.main === module) {
  try {
    if (process.argv[2] === 'pin-windows') pinWindowsPublisher(process.argv[3] || 'dist/win-unpacked')
    else check()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
