const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')
const yaml = require('yaml')
const { check, credentials, pinWindowsPublisher, prepare, signLinux } = require('../scripts/signing')
const signed = require('../electron-builder.signed')

const id = '00000000-0000-0000-0000-000000000000'
const valid = {
  darwin: {
    MACOS_CERTIFICATE_P12: 'p12', MACOS_CERTIFICATE_PASSWORD: 'x',
    APPLE_API_KEY_P8: '-----BEGIN PRIVATE KEY-----\nMHc=\n-----END PRIVATE KEY-----',
    APPLE_API_KEY_ID: 'ABCDE12345', APPLE_API_ISSUER_ID: id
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
  assert.throws(() => check({ ...valid.darwin, APPLE_API_ISSUER_ID: 'issuer' }, 'darwin'), /malformed/)
})

test('macOS signing maps the uniform secrets onto electron-builder and notarytool', t => {
  const env = { ...valid.darwin }
  prepare(env, 'darwin')
  t.after(() => fs.rmSync(path.dirname(env.APPLE_API_KEY), { recursive: true, force: true }))
  assert.equal(env.CSC_LINK, env.MACOS_CERTIFICATE_P12)
  assert.equal(env.CSC_KEY_PASSWORD, env.MACOS_CERTIFICATE_PASSWORD)
  assert.equal(env.APPLE_API_ISSUER, env.APPLE_API_ISSUER_ID)
  assert.match(env.APPLE_API_KEY, /AuthKey_ABCDE12345\.p8$/)
  assert.match(fs.readFileSync(env.APPLE_API_KEY, 'utf8'), /BEGIN PRIVATE KEY/)
})

test('signed packaging refuses unsigned output', () => {
  for (const [platform, env] of Object.entries(valid)) {
    const config = signed(null, { ...env }, platform)
    assert.equal(config.forceCodeSigning, true)
    assert.equal(typeof config.afterAllArtifactBuild, 'function')
    assert.equal(config.appId, 'dev.blasto.pulse.desktop')
  }
  assert.equal(signed(null, { ...valid.darwin }, 'darwin').mac.notarize, true)
  assert.equal(signed(null, { ...valid.darwin }, 'darwin').mac.hardenedRuntime, true)
  const { signtoolOptions } = signed(null, { ...valid.win32 }, 'win32').win
  assert.equal(typeof signtoolOptions.sign, 'function')
})

test('the release workflow signs tag builds, stays unsigned on pull requests, and supplies every credential', () => {
  const workflow = fs.readFileSync('.github/workflows/release.yml', 'utf8')
  const { on, jobs } = yaml.parse(workflow)
  assert.equal(on.workflow_dispatch.inputs.sign.default, false)
  assert.match(jobs.package.env.SIGN, /github\.event_name == 'pull_request'/)
  assert.match(jobs.package.env.SIGN, /github\.event_name == 'push'/)
  assert.doesNotMatch(workflow, /SIGN_PACKAGES|MAC_CSC_LINK|MAC_CSC_PASSWORD|APPLE_APP_SPECIFIC_PASSWORD|secrets\.APPLE_ID|vars\.APPLE_ID/)
  assert.doesNotMatch(workflow, /secrets\.AZURE_SIGNER_NAME|vars\.AZURE_SIGNER_NAME/)
  const steps = jobs.package.steps
  const { env } = steps.find(step => step.name === 'Require signing credentials')
  for (const name of Object.values(credentials).flatMap(group => Object.keys(group))) {
    assert.match(env[name], new RegExp(`secrets\\.${name}`), name)
  }
  for (const step of steps.filter(step => step.run?.includes('build:signed'))) {
    assert.match(step.if, /env\.SIGN == 'true'/)
    for (const [name, value] of Object.entries(env)) assert.equal(step.env[name], value, `${step.name} ${name}`)
  }
  const pin = steps.find(step => step.name === 'Pin the Windows publisher from the signed app')
  assert.match(pin.run, /pin-windows dist\/win-unpacked/)
  const installer = steps.find(step => step.name === 'Package, sign and verify the Windows installer')
  assert.match(installer.env.AZURE_SIGNER_NAME, /env\.AZURE_SIGNER_NAME/)
  const upload = steps.find(step => step.uses === 'actions/upload-artifact@v4')
  const paths = upload.with.path.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  for (const name of ['dist/*.asc', 'dist/SHA256SUMS', 'dist/SHA256SUMS.asc', 'dist/blasto-release-key.asc']) {
    assert.ok(paths.includes(name), name)
  }
})

test('the signed Windows app pins its update publisher after the first pack', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blasto-pin-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'resources'))
  const file = path.join(dir, 'resources', 'app-update.yml')
  fs.writeFileSync(file, 'provider: github\nowner: blastoinc\nrepo: pulse-desktop\n')
  assert.throws(() => pinWindowsPublisher(dir, ''), /AZURE_SIGNER_NAME is missing/)
  pinWindowsPublisher(dir, 'Blasto Inc')
  assert.equal(yaml.parse(fs.readFileSync(file, 'utf8')).publisherName, 'Blasto Inc')
  assert.equal(yaml.parse(fs.readFileSync(file, 'utf8')).owner, 'blastoinc')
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
    const deb = path.join(home, 'Blasto.deb')
    fs.writeFileSync(file, 'package')
    fs.writeFileSync(deb, 'debian')
    const signedFiles = signLinux([file, deb], env, home)
    assert.deepEqual(signedFiles.slice(0, 2), [`${file}.asc`, `${deb}.asc`])
    assert.ok(signedFiles.includes(path.join(home, 'SHA256SUMS')))
    assert.ok(signedFiles.includes(path.join(home, 'SHA256SUMS.asc')))
    assert.ok(signedFiles.includes(path.join(home, 'blasto-release-key.asc')))
    gpg('--verify', `${file}.asc`, file)
    gpg('--verify', path.join(home, 'SHA256SUMS.asc'), path.join(home, 'SHA256SUMS'))
    assert.match(fs.readFileSync(path.join(home, 'blasto-release-key.asc'), 'utf8'), /BEGIN PGP PUBLIC KEY BLOCK/)
    assert.match(fs.readFileSync(path.join(home, 'SHA256SUMS'), 'utf8'), /Blasto\.AppImage/)
    fs.writeFileSync(file, 'changed')
    assert.throws(() => gpg('--verify', `${file}.asc`, file))
    assert.throws(() => signLinux([], env), /No Linux packages/)
    assert.throws(() => signLinux([file], { ...env, LINUX_GPG_PASSPHRASE: 'wrong' }))
    assert.throws(() => signLinux([file], { ...env, LINUX_GPG_FINGERPRINT: 'B'.repeat(40) }), /does not match LINUX_GPG_FINGERPRINT/)
  } finally {
    spawnSync('gpgconf', ['--homedir', home, '--kill', 'gpg-agent'])
    fs.rmSync(home, { recursive: true, force: true })
  }
})
