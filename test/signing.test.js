const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { gunzipSync } = require('node:zlib')
const yaml = require('yaml')
const { check, credentials, pinUpdatePublisher, rebuildBlockmap, refreshMacMetadata, signLinux, writeChecksums } = require('../scripts/signing')
const signed = require('../electron-builder.signed')

const id = '00000000-0000-0000-0000-000000000000'
const valid = {
  darwin: {
    MACOS_CERTIFICATE_P12: 'cDEy',
    MACOS_CERTIFICATE_PASSWORD: 'x',
    APPLE_API_KEY_P8: '-----BEGIN PRIVATE KEY-----\nMHc=\n-----END PRIVATE KEY-----',
    APPLE_API_KEY_ID: 'ABCDE12345',
    APPLE_API_ISSUER_ID: id,
    APPLE_TEAM_ID: 'ABCD123456'
  },
  linux: { LINUX_GPG_PRIVATE_KEY: '-----BEGIN PGP PRIVATE KEY BLOCK-----', LINUX_GPG_PASSPHRASE: 'x', LINUX_GPG_FINGERPRINT: 'A'.repeat(40) },
  win32: {
    AZURE_SIGNING_ENDPOINT: 'https://eus.codesigning.azure.net', AZURE_SIGNING_ACCOUNT: 'x', AZURE_CERTIFICATE_PROFILE: 'x',
    AZURE_CLIENT_ID: id, AZURE_TENANT_ID: id, AZURE_SUBSCRIPTION_ID: id
  }
}

test('signing stops when any credential is missing or malformed', () => {
  for (const [platform, env] of Object.entries(valid)) {
    assert.doesNotThrow(() => check(env, platform))
    for (const name of Object.keys(credentials[platform])) {
      assert.throws(() => check({ ...env, [name]: '' }, platform), new RegExp(`${name} .* is missing`))
      assert.throws(() => signed(null, { ...env, [name]: undefined }, platform), new RegExp(`${name} .* is missing`))
    }
  }
  assert.throws(() => check({ ...valid.win32, AZURE_SIGNING_ENDPOINT: 'http://example.org' }, 'win32'), /malformed/)
  assert.throws(() => check({ ...valid.linux, LINUX_GPG_FINGERPRINT: 'ABCD' }, 'linux'), /malformed/)
  assert.throws(() => check({ ...valid.darwin, APPLE_API_KEY_P8: 'not-a-key' }, 'darwin'), /malformed/)
  assert.throws(() => check({ ...valid.darwin, APPLE_TEAM_ID: 'short' }, 'darwin'), /malformed/)
  assert.doesNotThrow(() => check({ ...valid.win32, AZURE_SIGNER_NAME: 'Blasto Inc' }, 'win32'))
  assert.doesNotThrow(() => check(valid.win32, 'win32'))
})

test('signed packaging refuses unsigned output', () => {
  for (const [platform, env] of Object.entries(valid)) {
    const config = signed(null, env, platform)
    assert.equal(config.forceCodeSigning, true)
    assert.equal(typeof config.afterAllArtifactBuild, 'function')
    assert.equal(config.appId, 'dev.blasto.pulse.desktop')
  }
  assert.equal(signed(null, valid.darwin, 'darwin').mac.notarize, true)
  assert.equal(signed(null, valid.darwin, 'darwin').mac.hardenedRuntime, true)
  assert.equal(typeof signed(null, valid.darwin, 'darwin').afterSign, 'function')
  const { signtoolOptions } = signed(null, { ...valid.win32, AZURE_SIGNER_NAME: 'Blasto Inc' }, 'win32').win
  assert.equal(typeof signtoolOptions.sign, 'function')
  assert.equal(signtoolOptions.publisherName, 'Blasto Inc')
})

test('macOS disk image blockmaps rebuild after the signed file changes', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blasto-blockmap-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'Blasto-Pulse-Desktop-1.0.0-mac-arm64.dmg')
  fs.writeFileSync(file, 'unsigned-disk-image')
  await rebuildBlockmap(file)
  assert.equal(fs.existsSync(`${file}.blockmap`), false)

  fs.writeFileSync(`${file}.blockmap`, 'stale-blockmap')
  await rebuildBlockmap(file)
  const first = fs.readFileSync(`${file}.blockmap`)
  assert.notEqual(first.toString(), 'stale-blockmap')
  assert.equal(first[0], 0x1f)
  assert.equal(first[1], 0x8b)
  const decoded = JSON.parse(gunzipSync(first).toString())
  assert.equal(decoded.version, '2')
  assert.equal(decoded.files[0].sizes.reduce((sum, size) => sum + size, 0), fs.statSync(file).size)

  fs.writeFileSync(file, 'stapled-disk-image-bytes')
  await rebuildBlockmap(file)
  const second = fs.readFileSync(`${file}.blockmap`)
  assert.notDeepEqual(first, second)
  const rebuilt = JSON.parse(gunzipSync(second).toString())
  assert.equal(rebuilt.files[0].sizes.reduce((sum, size) => sum + size, 0), fs.statSync(file).size)
})

test('macOS update metadata hashes follow the stapled packages', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blasto-mac-feed-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const zip = 'Blasto-Pulse-Desktop-1.0.0-mac-arm64.zip'
  const dmg = 'Blasto-Pulse-Desktop-1.0.0-mac-arm64.dmg'
  fs.writeFileSync(path.join(dir, zip), 'zip-bytes')
  fs.writeFileSync(path.join(dir, dmg), 'dmg-bytes')
  fs.writeFileSync(path.join(dir, 'latest-mac.yml'), [
    'version: 1.0.0',
    'files:',
    `  - url: ${zip}`,
    '    sha512: stale',
    '    size: 1',
    `  - url: ${dmg}`,
    '    sha512: stale',
    '    size: 1',
    `path: ${zip}`,
    'sha512: stale',
    ''
  ].join('\n'))
  refreshMacMetadata(dir)
  const feed = yaml.parse(fs.readFileSync(path.join(dir, 'latest-mac.yml'), 'utf8'))
  const digest = name => createHash('sha512').update(fs.readFileSync(path.join(dir, name))).digest('base64')
  assert.equal(feed.files[0].sha512, digest(zip))
  assert.equal(feed.files[0].size, fs.statSync(path.join(dir, zip)).size)
  assert.equal(feed.files[1].sha512, digest(dmg))
  assert.equal(feed.files[1].size, fs.statSync(path.join(dir, dmg)).size)
  assert.equal(feed.sha512, digest(zip))
})

test('Windows update metadata pins the signed publisher', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blasto-publisher-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'app-update.yml')
  fs.writeFileSync(file, 'provider: github\nowner: blastoinc\nrepo: pulse-desktop\n')
  pinUpdatePublisher(file, 'Blasto Inc')
  assert.match(fs.readFileSync(file, 'utf8'), /Blasto Inc/)
  assert.throws(() => pinUpdatePublisher(file, ''), /publisher name is missing/)
})

test('the release workflow signs every non-PR build and supplies every credential', () => {
  const workflow = fs.readFileSync('.github/workflows/release.yml', 'utf8')
  const signing = fs.readFileSync('scripts/signing.js', 'utf8')
  const docs = fs.readFileSync('docs/CODE_SIGNING.md', 'utf8')
  const { on, jobs } = yaml.parse(workflow)
  assert.ok('workflow_dispatch' in on)
  assert.equal(on.workflow_dispatch?.inputs, undefined)
  assert.equal(jobs.package.env.SIGN, "${{ github.event_name != 'pull_request' }}")
  assert.doesNotMatch(workflow, /SIGN_PACKAGES|MAC_CSC_LINK|MAC_CSC_PASSWORD|APPLE_APP_SPECIFIC_PASSWORD|environment:/)
  assert.doesNotMatch(workflow, /vars\.MACOS_CERTIFICATE_P12|vars\.MACOS_CERTIFICATE_PASSWORD|vars\.APPLE_API_KEY_P8/)
  assert.doesNotMatch(workflow, /secrets\.AZURE_CLIENT_ID|secrets\.AZURE_TENANT_ID|secrets\.AZURE_SUBSCRIPTION_ID|secrets\.AZURE_SIGNING_ENDPOINT|secrets\.AZURE_SIGNING_ACCOUNT|secrets\.AZURE_CERTIFICATE_PROFILE/)
  assert.doesNotMatch(workflow, /secrets\.APPLE_API_KEY_ID|secrets\.APPLE_API_ISSUER_ID|secrets\.APPLE_TEAM_ID/)
  const steps = jobs.package.steps
  const install = steps.find(step => step.run === 'npm install --no-audit --no-fund')
  const requireSigning = steps.find(step => step.name === 'Require signing credentials')
  assert.ok(steps.indexOf(install) < steps.indexOf(requireSigning))
  const { env } = requireSigning
  for (const [name, [source]] of Object.values(credentials).flatMap(Object.entries)) {
    const [kind, key] = source.split(' ')
    const expected = kind === 'variable' ? `vars.${key}` : `secrets.${key}`
    assert.ok(env[name].includes(expected), name)
  }
  assert.match(workflow, /secrets\.AZURE_SIGNER_NAME/)
  assert.match(workflow, /azure\/login@/)
  assert.match(workflow, /azure\/artifact-signing-action@/)
  assert.match(workflow, /file-digest: SHA256/)
  assert.match(workflow, /timestamp-rfc3161: http:\/\/timestamp\.acs\.microsoft\.com/)
  assert.match(workflow, /timestamp-digest: SHA256/)
  for (const step of steps.filter(step => step.run?.includes('build:signed'))) {
    assert.match(step.if, /env\.SIGN == 'true'/)
    assert.deepEqual(step.env, env)
  }
  assert.equal(jobs.checksums.if, "github.event_name != 'pull_request'")
  const checksumSteps = jobs.checksums.steps
  const checksumInstall = checksumSteps.find(step => step.run === 'npm install --no-audit --no-fund')
  const writeChecksums = checksumSteps.find(step => step.name === 'Write and sign SHA256SUMS')
  assert.ok(checksumSteps.indexOf(checksumInstall) < checksumSteps.indexOf(writeChecksums))
  assert.match(writeChecksums.run, /signing\.js checksums/)
  const uploaded = steps.find(step => step.uses === 'actions/upload-artifact@v4').with.path
  const pin = steps.find(step => step.name === 'Pin the Windows update publisher')
  const installer = steps.find(step => step.name === 'Package, sign and verify the Windows installer')
  assert.ok(steps.indexOf(pin) < steps.indexOf(installer))
  assert.match(pin.run, /pin-publisher dist\/win-unpacked\/resources\/app-update\.yml/)
  assert.match(pin.run, /Get-AuthenticodeSignature/)
  assert.match(uploaded, /blasto-release-key\.asc/)
  assert.match(jobs.checksums.steps.find(step => step.uses === 'actions/upload-artifact@v4').with.path, /SHA256SUMS\.asc/)
  assert.match(signing, /codesign', \['--verify', '--deep', '--strict'/)
  assert.match(signing, /stapler', 'staple'/)
  assert.match(signing, /stapler', 'validate'/)
  assert.match(signing, /spctl', \['--assess'/)
  assert.match(signing, /notarytool/)
  assert.match(signing, /BLASTO_MAC_KEYCHAIN/)
  assert.match(signing, /refresh-mac/)
  assert.match(signing, /buildBlockMap/)
  assert.match(signing, /executeAppBuilder/)
  assert.match(require('../package.json').scripts['build:signed'], /signing\.js refresh-mac dist/)
  assert.match(docs, /MACOS_CERTIFICATE_P12/)
  assert.match(docs, /APPLE_TEAM_ID/)
  assert.match(docs, /AZURE_SIGNER_NAME/)
  assert.doesNotMatch(docs, /\u2014/)
})

test('Linux packages get verifiable GPG signatures', { skip: process.platform !== 'linux' || spawnSync('gpg', ['--version']).error }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'blasto-key-'))
  const passphrase = 'test only'
  const gpg = (...args) => execFileSync('gpg', ['--batch', '--homedir', home, '--pinentry-mode', 'loopback', '--passphrase', passphrase, ...args], { encoding: 'utf8' })
  try {
    gpg('--quick-generate-key', 'Blasto test <test@blasto.dev>', 'ed25519', 'sign', '1d')
    const env = {
      LINUX_GPG_PRIVATE_KEY: gpg('--armor', '--export-secret-keys'),
      LINUX_GPG_PASSPHRASE: passphrase,
      LINUX_GPG_FINGERPRINT: gpg('--with-colons', '--list-keys').match(/^fpr:+([\dA-F]{40}):/m)[1]
    }
    const file = path.join(home, 'Blasto.AppImage')
    fs.writeFileSync(file, 'package')
    assert.deepEqual(signLinux([file], env), [`${file}.asc`])
    gpg('--verify', `${file}.asc`, file)
    fs.writeFileSync(file, 'changed')
    assert.throws(() => gpg('--verify', `${file}.asc`, file))
    assert.throws(() => signLinux([], env), /No Linux packages/)
    assert.throws(() => signLinux([file], { ...env, LINUX_GPG_PASSPHRASE: 'wrong' }))

    const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'blasto-sums-'))
    try {
      const appImage = path.join(dist, 'Blasto-Pulse-Desktop-1.0.0-linux-x86_64.AppImage')
      const deb = path.join(dist, 'Blasto-Pulse-Desktop-1.0.0-linux-amd64.deb')
      fs.writeFileSync(appImage, 'appimage')
      fs.writeFileSync(deb, 'deb')
      signLinux([appImage, deb], env)
      const written = writeChecksums(dist, env)
      assert.deepEqual(written.map(name => path.basename(name)), ['SHA256SUMS', 'SHA256SUMS.asc', 'blasto-release-key.asc'])
      const sums = fs.readFileSync(path.join(dist, 'SHA256SUMS'), 'utf8')
      assert.match(sums, /Blasto-Pulse-Desktop-1\.0\.0-linux-x86_64\.AppImage/)
      assert.match(sums, /Blasto-Pulse-Desktop-1\.0\.0-linux-amd64\.deb/)
      const publicKey = fs.readFileSync(path.join(dist, 'blasto-release-key.asc'), 'utf8')
      assert.match(publicKey, /BEGIN PGP PUBLIC KEY BLOCK/)
      assert.doesNotMatch(publicKey, /PRIVATE KEY/)
      gpg('--verify', path.join(dist, 'SHA256SUMS.asc'), path.join(dist, 'SHA256SUMS'))
      fs.writeFileSync(path.join(dist, 'SHA256SUMS'), 'tampered')
      assert.throws(() => gpg('--verify', path.join(dist, 'SHA256SUMS.asc'), path.join(dist, 'SHA256SUMS')))
    } finally {
      fs.rmSync(dist, { recursive: true, force: true })
    }
  } finally {
    spawnSync('gpgconf', ['--homedir', home, '--kill', 'gpg-agent'])
    fs.rmSync(home, { recursive: true, force: true })
  }
})
