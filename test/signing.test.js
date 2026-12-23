const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')
const yaml = require('yaml')
const { check, credentials, signLinux } = require('../scripts/signing')
const signed = require('../electron-builder.signed')

const id = '00000000-0000-0000-0000-000000000000'
const valid = {
  darwin: { CSC_LINK: 'p12', CSC_KEY_PASSWORD: 'x', APPLE_ID: 'x', APPLE_APP_SPECIFIC_PASSWORD: 'x', APPLE_TEAM_ID: 'ABCDE12345' },
  linux: { LINUX_GPG_PRIVATE_KEY: '-----BEGIN PGP PRIVATE KEY BLOCK-----', LINUX_GPG_PASSPHRASE: 'x', LINUX_GPG_FINGERPRINT: 'A'.repeat(40) },
  win32: {
    AZURE_SIGNING_ENDPOINT: 'https://eus.codesigning.azure.net', AZURE_SIGNING_ACCOUNT: 'x', AZURE_CERTIFICATE_PROFILE: 'x',
    AZURE_CLIENT_ID: id, AZURE_TENANT_ID: id, AZURE_SUBSCRIPTION_ID: id, AZURE_SIGNER_NAME: 'Blasto Inc'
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
})

test('signed packaging refuses unsigned output', () => {
  for (const [platform, env] of Object.entries(valid)) {
    const config = signed(null, env, platform)
    assert.equal(config.forceCodeSigning, true)
    assert.equal(typeof config.afterAllArtifactBuild, 'function')
    assert.equal(config.appId, 'dev.blasto.pulse.desktop')
  }
  assert.equal(signed(null, valid.darwin, 'darwin').mac.notarize, true)
  const { signtoolOptions } = signed(null, valid.win32, 'win32').win
  assert.equal(typeof signtoolOptions.sign, 'function')
  assert.equal(signtoolOptions.publisherName, 'Blasto Inc')
})

test('the release workflow signs only on request and supplies every credential', () => {
  const { on, jobs } = yaml.parse(fs.readFileSync('.github/workflows/release.yml', 'utf8'))
  assert.equal(on.workflow_dispatch.inputs.sign.default, false)
  const steps = jobs.package.steps
  const { env } = steps.find(step => step.name === 'Require signing credentials')
  for (const [name, [source]] of Object.values(credentials).flatMap(Object.entries)) {
    const [kind, key] = source.split(' ')
    assert.ok(env[name].includes(`${kind === 'secret' ? 'secrets' : 'vars'}.${key} `), name)
  }
  for (const step of steps.filter(step => step.run?.includes('build:signed'))) {
    assert.match(step.if, /env\.SIGN == 'true'/)
    assert.deepEqual(step.env, env)
  }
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
  } finally {
    spawnSync('gpgconf', ['--homedir', home, '--kill', 'gpg-agent'])
    fs.rmSync(home, { recursive: true, force: true })
  }
})
