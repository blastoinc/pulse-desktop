const { execFileSync, spawnSync } = require('node:child_process')
const { createHash, randomBytes } = require('node:crypto')
const { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } = require('node:fs')
const { parse, stringify } = require('yaml')
const { tmpdir } = require('node:os')
const { basename, dirname, join } = require('node:path')

const any = /\S/
const uuid = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i
const base64 = /^[A-Za-z\d+/=\s]+$/
const teamId = /^[A-Z\d]{10}$/
const packages = /\.(?:dmg|zip|exe|AppImage|deb)$/
const credentials = {
  darwin: {
    MACOS_CERTIFICATE_P12: ['secret MACOS_CERTIFICATE_P12', base64],
    MACOS_CERTIFICATE_PASSWORD: ['secret MACOS_CERTIFICATE_PASSWORD', any],
    APPLE_API_KEY_P8: ['secret APPLE_API_KEY_P8', /BEGIN PRIVATE KEY/],
    APPLE_API_KEY_ID: ['variable APPLE_API_KEY_ID', /^[A-Z\d]{10}$/i],
    APPLE_API_ISSUER_ID: ['variable APPLE_API_ISSUER_ID', uuid],
    APPLE_TEAM_ID: ['variable APPLE_TEAM_ID', teamId]
  },
  linux: {
    LINUX_GPG_PRIVATE_KEY: ['secret LINUX_GPG_PRIVATE_KEY', /BEGIN PGP PRIVATE KEY BLOCK/],
    LINUX_GPG_PASSPHRASE: ['secret LINUX_GPG_PASSPHRASE', any],
    LINUX_GPG_FINGERPRINT: ['secret LINUX_GPG_FINGERPRINT', /^[\dA-F]{40}$/i]
  },
  win32: {
    AZURE_SIGNING_ENDPOINT: ['variable AZURE_SIGNING_ENDPOINT', /^https:\/\/[a-z\d-]+\.codesigning\.azure\.net\/?$/],
    AZURE_SIGNING_ACCOUNT: ['variable AZURE_SIGNING_ACCOUNT', any],
    AZURE_CERTIFICATE_PROFILE: ['variable AZURE_CERTIFICATE_PROFILE', any],
    AZURE_CLIENT_ID: ['variable AZURE_CLIENT_ID', uuid],
    AZURE_TENANT_ID: ['variable AZURE_TENANT_ID', uuid],
    AZURE_SUBSCRIPTION_ID: ['variable AZURE_SUBSCRIPTION_ID', uuid]
  }
}

function check(env = process.env, platform = process.platform) {
  const required = credentials[platform]
  if (!required) throw Error(`Signing is not supported on ${platform}.`)
  const problems = Object.entries(required)
    .filter(([name, [, pattern]]) => !pattern.test(env[name] || ''))
    .map(([name, [source]]) => `${name} (GitHub ${source}) is ${any.test(env[name] || '') ? 'malformed' : 'missing'}`)
  if (problems.length) throw Error(`Signing is on, but credentials are incomplete. See docs/CODE_SIGNING.md.\n${problems.join('\n')}`)
}

function security(...args) {
  return execFileSync('security', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
}

function installMacKeychain(env) {
  const dir = mkdtempSync(join(tmpdir(), 'blasto-mac-sign-'))
  const certificate = join(dir, 'certificate.p12')
  writeFileSync(certificate, Buffer.from((env.MACOS_CERTIFICATE_P12 || '').replace(/\s+/g, ''), 'base64'), { mode: 0o600 })
  const keychain = join(dir, 'signing.keychain-db')
  const password = randomBytes(32).toString('hex')
  security('create-keychain', '-p', password, keychain)
  security('unlock-keychain', '-p', password, keychain)
  security('set-keychain-settings', keychain)
  const listed = security('list-keychains', '-d', 'user').split('\n').map(line => line.trim().replace(/^"|"$/g, '')).filter(Boolean)
  security('list-keychains', '-d', 'user', '-s', keychain, ...listed)
  try {
    security('import', certificate, '-k', keychain, '-P', env.MACOS_CERTIFICATE_PASSWORD, '-T', '/usr/bin/codesign')
    security('set-key-partition-list', '-S', 'apple-tool:,apple:', '-s', '-k', password, keychain)
  } catch (error) {
    try { execFileSync('security', ['delete-keychain', keychain], { stdio: 'ignore' }) } catch {}
    throw error
  }
  process.env.BLASTO_MAC_KEYCHAIN = keychain
}

function removeMacKeychain() {
  const keychain = process.env.BLASTO_MAC_KEYCHAIN
  if (!keychain) return
  try { execFileSync('security', ['delete-keychain', keychain], { stdio: 'ignore' }) } catch {}
  delete process.env.BLASTO_MAC_KEYCHAIN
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
    APPLE_API_ISSUER: env.APPLE_API_ISSUER_ID,
    APPLE_TEAM_ID: env.APPLE_TEAM_ID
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

function macApps(outDir) {
  return readdirSync(outDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^mac(-|$)/.test(entry.name))
    .flatMap(entry => readdirSync(join(outDir, entry.name)).filter(name => name.endsWith('.app')).map(name => join(outDir, entry.name, name)))
}

function macDmgs(outDir) {
  return readdirSync(outDir).filter(name => name.endsWith('.dmg')).map(name => join(outDir, name)).sort()
}

function inspectMac(target) {
  const displayed = spawnSync('codesign', ['--display', '--verbose=2', target], { encoding: 'utf8' })
  const details = `${displayed.stdout || ''}${displayed.stderr || ''}`
  if (displayed.status !== 0) throw Error(`${basename(target)} could not be inspected.`)
  return details
}

function macIdentity(app) {
  const details = inspectMac(app)
  const authority = details.match(/^Authority=(Developer ID Application: .+)$/m)
  if (!authority) throw Error(`${basename(app)} is not signed with Developer ID Application.`)
  return authority[1]
}

function stapleSignedMacApps({ appOutDir, electronPlatformName }) {
  if (electronPlatformName !== 'darwin') return
  const apps = readdirSync(appOutDir).filter(name => name.endsWith('.app')).map(name => join(appOutDir, name))
  if (!apps.length) throw Error('No macOS app was found to staple.')
  for (const app of apps) execFileSync('xcrun', ['stapler', 'staple', app], { stdio: 'inherit' })
}

function notarizeMac(file) {
  const key = process.env.APPLE_API_KEY
  const keyId = process.env.APPLE_API_KEY_ID
  const issuer = process.env.APPLE_API_ISSUER || process.env.APPLE_API_ISSUER_ID
  if (!key || !keyId || !issuer) throw Error('Apple notarization credentials are missing.')
  execFileSync('xcrun', [
    'notarytool', 'submit', file, '--key', key, '--key-id', keyId, '--issuer', issuer, '--wait', '--timeout', '30m'
  ], { stdio: 'inherit' })
}

function resolveBuilderPackage(name) {
  return dirname(require.resolve(`${name}/package.json`, {
    paths: [__dirname, dirname(require.resolve('electron-builder/package.json'))]
  }))
}

function loadBuildBlockMap() {
  const executeAppBuilder = require(resolveBuilderPackage('builder-util')).executeAppBuilder
  if (typeof executeAppBuilder === 'function') {
    return file => executeAppBuilder(['blockmap', '--input', file, '--output', `${file}.blockmap`])
  }
  // Newer electron-builder builds block maps in TypeScript and no longer exports executeAppBuilder.
  const { buildBlockMap } = require(join(resolveBuilderPackage('app-builder-lib'), 'out/targets/blockmap/blockmap.js'))
  if (typeof buildBlockMap !== 'function') throw Error('Block map generation is unavailable in the installed electron-builder.')
  return file => buildBlockMap(file, 'gzip', `${file}.blockmap`)
}

async function rebuildBlockmap(file) {
  const blockmap = `${file}.blockmap`
  if (!existsSync(blockmap)) return
  await loadBuildBlockMap()(file)
}

function refreshMacMetadata(outDir) {
  const feed = join(outDir, 'latest-mac.yml')
  if (!existsSync(feed)) return
  const data = parse(readFileSync(feed, 'utf8')) || {}
  const digest = file => createHash('sha512').update(readFileSync(file)).digest('base64')
  for (const item of data.files || []) {
    const file = join(outDir, item.url)
    if (!existsSync(file)) continue
    item.sha512 = digest(file)
    item.size = statSync(file).size
  }
  if (data.path) {
    const file = join(outDir, data.path)
    if (existsSync(file)) data.sha512 = digest(file)
  }
  writeFileSync(feed, stringify(data))
}

function verifyMacTarget(target, { app }) {
  const requirement = '=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', '-R', requirement, target], { stdio: 'inherit' })
  const details = inspectMac(target)
  if (!/Authority=Developer ID Application:/.test(details)) throw Error(`${basename(target)} is not signed with Developer ID Application.`)
  if (app && !/flags=.*runtime/.test(details)) throw Error(`${basename(target)} is missing the hardened runtime.`)
  if (!/^Timestamp=/m.test(details)) throw Error(`${basename(target)} is missing a secure timestamp.`)
  const team = details.match(/^TeamIdentifier=([A-Z\d]{10})$/m)
  if (!team || team[1] !== process.env.APPLE_TEAM_ID) {
    throw Error(`${basename(target)} is not signed with APPLE_TEAM_ID.`)
  }
  execFileSync('xcrun', ['stapler', 'validate', target], { stdio: 'inherit' })
  if (app) execFileSync('spctl', ['--assess', '--type', 'execute', '--verbose=4', target], { stdio: 'inherit' })
  else execFileSync('spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', '--verbose=4', target], { stdio: 'inherit' })
}

async function finishMac(outDir) {
  const apps = macApps(outDir)
  if (!apps.length) throw Error('No macOS apps were found to verify.')
  const dmgs = macDmgs(outDir)
  if (!dmgs.length) throw Error('No macOS disk images were found to verify.')
  const identity = macIdentity(apps[0])
  // electron-builder deletes its temporary keychain before this hook runs.
  installMacKeychain(process.env)
  const keychain = process.env.BLASTO_MAC_KEYCHAIN
  try {
    for (const app of apps) {
      execFileSync('xcrun', ['stapler', 'staple', app], { stdio: 'inherit' })
    }
    for (const dmg of dmgs) {
      execFileSync('codesign', ['--force', '--timestamp', '--keychain', keychain, '--sign', identity, dmg], { stdio: 'inherit' })
      notarizeMac(dmg)
      execFileSync('xcrun', ['stapler', 'staple', dmg], { stdio: 'inherit' })
      await rebuildBlockmap(dmg)
    }
    for (const app of apps) verifyMacTarget(app, { app: true })
    for (const dmg of dmgs) verifyMacTarget(dmg, { app: false })
  } finally {
    removeMacKeychain()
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
async function finish({ outDir, artifactPaths }) {
  if (process.platform === 'darwin') await finishMac(outDir)
  if (process.platform === 'win32') verifyWindows(outDir, artifactPaths)
  if (process.platform === 'linux') {
    const signed = signLinux(artifactPaths.filter(file => /\.(AppImage|deb)$/.test(file)))
    return [...signed, writePublicKey(outDir)]
  }
  return []
}

module.exports = { check, credentials, finish, pinUpdatePublisher, prepare, rebuildBlockmap, refreshMacMetadata, signLinux, signWindows, stapleSignedMacApps, writeChecksums, writePublicKey }

if (require.main === module) {
  try {
    if (process.argv[2] === 'checksums') {
      check(process.env, 'linux')
      writeChecksums(process.argv[3] || 'dist')
    } else if (process.argv[2] === 'pin-publisher') {
      pinUpdatePublisher(process.argv[3], process.argv[4] || process.env.AZURE_SIGNER_NAME)
    } else if (process.argv[2] === 'refresh-mac') {
      refreshMacMetadata(process.argv[3] || 'dist')
    } else check()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
