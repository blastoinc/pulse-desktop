const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { parse } = require('yaml')
const { check, finish, prepare, signWindows, stapleSignedMacApps } = require('./scripts/signing')

module.exports = (_request, env = process.env, platform = process.platform) => {
  check(env, platform)
  prepare(env, platform)
  const config = parse(readFileSync(join(__dirname, 'electron-builder.yml'), 'utf8'))
  // Windows packages twice. The first pass prepares the app for azure/artifact-signing-action.
  // The second signs the uninstaller and installer before electron-builder writes update checksums.
  const appOnly = platform === 'win32' && env.SIGN_STAGE === 'app'
  return {
    ...config,
    forceCodeSigning: !appOnly,
    afterSign: platform === 'darwin' ? stapleSignedMacApps : undefined,
    afterAllArtifactBuild: appOnly ? undefined : finish,
    mac: { ...config.mac, type: 'distribution', hardenedRuntime: true, notarize: true },
    win: {
      ...config.win,
      signtoolOptions: {
        ...(env.AZURE_SIGNER_NAME ? { publisherName: env.AZURE_SIGNER_NAME } : {}),
        signingHashAlgorithms: ['sha256'],
        ...(appOnly ? {} : { sign: signWindows })
      }
    }
  }
}
