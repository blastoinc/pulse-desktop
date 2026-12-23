const { execFileSync } = require('node:child_process')
const { mkdtempSync, readdirSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const any = /\S/
const uuid = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i
const credentials = {
  darwin: {
    CSC_LINK: ['secret MAC_CSC_LINK', any],
    CSC_KEY_PASSWORD: ['secret MAC_CSC_PASSWORD', any],
    APPLE_ID: ['secret APPLE_ID', any],
    APPLE_APP_SPECIFIC_PASSWORD: ['secret APPLE_APP_SPECIFIC_PASSWORD', any],
    APPLE_TEAM_ID: ['secret APPLE_TEAM_ID', /^[A-Z\d]{10}$/]
  },
  linux: {
    LINUX_GPG_PRIVATE_KEY: ['secret LINUX_GPG_PRIVATE_KEY', /BEGIN PGP PRIVATE KEY BLOCK/],
    LINUX_GPG_PASSPHRASE: ['secret LINUX_GPG_PASSPHRASE', any],
    LINUX_GPG_FINGERPRINT: ['variable LINUX_GPG_FINGERPRINT', /^[\dA-F]{40}$/i]
  },
  win32: {
    AZURE_SIGNING_ENDPOINT: ['variable AZURE_SIGNING_ENDPOINT', /^https:\/\/[a-z\d-]+\.codesigning\.azure\.net\/?$/],
    AZURE_SIGNING_ACCOUNT: ['variable AZURE_SIGNING_ACCOUNT', any],
    AZURE_CERTIFICATE_PROFILE: ['variable AZURE_CERTIFICATE_PROFILE', any],
    AZURE_CLIENT_ID: ['variable AZURE_CLIENT_ID', uuid],
    AZURE_TENANT_ID: ['variable AZURE_TENANT_ID', uuid],
    AZURE_SUBSCRIPTION_ID: ['variable AZURE_SUBSCRIPTION_ID', uuid],
    AZURE_SIGNER_NAME: ['secret AZURE_SIGNER_NAME', any]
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

function powershell(...args) {
  execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', join(__dirname, 'sign-windows.ps1'), ...args], { stdio: 'inherit' })
}

function signWindows({ path }) {
  powershell('-Path', path)
}

function signLinux(files, env = process.env) {
  if (!files.length) throw Error('No Linux packages were found to sign.')
  const fingerprint = env.LINUX_GPG_FINGERPRINT.toUpperCase()
  const home = mkdtempSync(join(tmpdir(), 'blasto-gpg-'))
  const gpg = (args, input) => execFileSync('gpg', ['--batch', '--no-tty', '--homedir', home, ...args], {
    input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit']
  })
  try {
    gpg(['--import'], env.LINUX_GPG_PRIVATE_KEY)
    return files.map(file => {
      const signature = `${file}.asc`
      gpg(['--yes', '--pinentry-mode', 'loopback', '--passphrase-fd', '0', '--local-user', fingerprint,
        '--armor', '--output', signature, '--detach-sign', file], env.LINUX_GPG_PASSPHRASE)
      const status = gpg(['--status-fd', '1', '--verify', signature, file])
      const valid = status.split('\n').find(line => line.startsWith('[GNUPG:] VALIDSIG '))
      if (!valid?.split(' ').includes(fingerprint)) throw Error(`${signature} was not made by ${fingerprint}.`)
      return signature
    })
  } finally {
    try { execFileSync('gpgconf', ['--homedir', home, '--kill', 'gpg-agent']) } catch {}
    rmSync(home, { recursive: true, force: true })
  }
}

function verifyMac(outDir, env = process.env) {
  const apps = readdirSync(outDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^mac(-|$)/.test(entry.name))
    .flatMap(entry => readdirSync(join(outDir, entry.name)).filter(name => name.endsWith('.app')).map(name => join(outDir, entry.name, name)))
  if (!apps.length) throw Error('No macOS apps were found to verify.')
  // The certificate field is Apple's marker for Developer ID Application.
  const requirement = '=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists' +
    ` and certificate leaf[subject.OU] = "${env.APPLE_TEAM_ID}"`
  for (const app of apps) {
    execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', '-R', requirement, app], { stdio: 'inherit' })
    execFileSync('xcrun', ['stapler', 'validate', app], { stdio: 'inherit' })
  }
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
  if (process.platform === 'linux') return signLinux(artifactPaths.filter(file => /\.(AppImage|deb)$/.test(file)))
  return []
}

module.exports = { check, credentials, finish, signLinux, signWindows }

if (require.main === module) {
  try { check() } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
