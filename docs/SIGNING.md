# Signing and distributing Blasto Pulse Desktop

Release builds always sign. Missing or malformed credentials fail the job and name the setting to fix. Pull request packaging stays unsigned so CI can pass without secrets.

| Run | Signing |
| --- | --- |
| Version tag | Always signs. The job fails if any credential is missing. |
| Manual | Open **Actions → Release → Run workflow** on `main` and check **Sign the packages**. The job fails if any credential is missing. |
| Pull request | Never signs. The Windows job rehearses signing with a temporary certificate. |

The workflow runs `npm run build` for unsigned packages and `npm run build:signed` for signed ones. [electron-builder.signed.js](../electron-builder.signed.js) adds signing to the normal configuration. Finished packages must pass signature checks before they upload. Artifacts are named `pulse-<system>-signed` or `pulse-<system>-unsigned`.

## Where to put the settings

Open **pulse-desktop → Settings → Secrets and variables → Actions**. Store these names as **repository secrets**. The workflow also reads a repository variable with the same name when the secret is empty, so existing Azure and fingerprint variables keep working. Use **repository** settings. On GitHub Free, private repositories cannot use organization secrets, organization variables or protected environments.

Anyone who can push a workflow to this repository can use its secrets. Limit write access to people you trust to release.

| Platform | Secrets |
| --- | --- |
| Mac | `MACOS_CERTIFICATE_P12`, `MACOS_CERTIFICATE_PASSWORD`, `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER_ID` |
| Linux | `LINUX_GPG_PRIVATE_KEY`, `LINUX_GPG_PASSPHRASE`, `LINUX_GPG_FINGERPRINT` |
| Windows | `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_CERTIFICATE_PROFILE` |

The three jobs are independent. A signed run fails if any platform is missing credentials.

The old names `MAC_CSC_LINK`, `MAC_CSC_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`, `AZURE_SIGNER_NAME`, `WIN_CSC_LINK` and `WIN_CSC_PASSWORD` are no longer used. Delete them if they exist.

## Mac: Developer ID, hardened runtime and notarytool

You need a paid [Apple Developer Program](https://developer.apple.com/programs/) membership. Only the Account Holder can create a Developer ID certificate.

1. On a Mac, open **Keychain Access → Certificate Assistant → Request a Certificate From a Certificate Authority**. Enter your email, choose **Saved to disk** and save the request.
2. In [Certificates, Identifiers & Profiles](https://developer.apple.com/account/resources/certificates/list), add a certificate of type **Developer ID Application**. Upload the request, then download the certificate and open it to install it.
3. In Keychain Access, under **My Certificates**, find **Developer ID Application: …**. Expand it and confirm that a private key is listed. Export the certificate as a `.p12` file with a strong password.
4. Copy the file as base64 with `base64 -i DeveloperID.p12 | pbcopy`. Paste it into `MACOS_CERTIFICATE_P12` and put the export password in `MACOS_CERTIFICATE_PASSWORD`.
5. As an admin, open [App Store Connect → Users and Access → Integrations](https://appstoreconnect.apple.com/access/integrations/api) and choose **Team Keys**. Individual keys do not work for notarization.
6. Create a key with the **Developer** role. Download the `.p8` file. Apple lets you download it only once. Paste the full file into `APPLE_API_KEY_P8`. Copy the **Key ID** into `APPLE_API_KEY_ID` and the **Issuer ID** into `APPLE_API_ISSUER_ID`.
7. Keep an offline backup of the `.p12` and `.p8` files and delete other copies.

The build signs the arm64 and x64 apps with Developer ID and the hardened runtime, submits each to Apple with `notarytool`, and attaches the notarization ticket. It then checks the Developer ID certificate, team, hardened runtime and ticket. The DMG and ZIP contain those apps. The DMG file itself is not separately signed.

## Linux: GPG

Use a key made only for Blasto packages.

1. On a trusted computer, create the key. Enter a strong passphrase when asked.

```sh
gpg --quick-generate-key "Blasto Inc Linux packages <support@blasto.dev>" rsa4096 sign 2y
gpg --list-keys --with-colons support@blasto.dev | awk -F: '/^fpr/ {print $10; exit}'
```

2. Save the printed 40-character fingerprint as `LINUX_GPG_FINGERPRINT`. Replace `FINGERPRINT` with it in the next commands.
3. Export the private key. Paste the whole file, including its first and last lines, into `LINUX_GPG_PRIVATE_KEY`. Put the passphrase in `LINUX_GPG_PASSPHRASE`.

```sh
gpg --armor --export-secret-keys FINGERPRINT > blasto-private.asc
gpg --armor --export FINGERPRINT > blasto-release-key.asc
```

4. Move `blasto-private.asc` and the revocation certificate from `~/.gnupg/openpgp-revocs.d` to an offline backup. Do not leave copies on the computer.
5. Publish `blasto-release-key.asc`, the public key, on blasto.dev together with the fingerprint. Before the key expires, extend it with `gpg --quick-set-expire`, then update the secret and the public copy.

Each AppImage and Debian package gets a separate `.asc` signature file. The signed build also writes `SHA256SUMS`, `SHA256SUMS.asc` and `blasto-release-key.asc`. The build verifies every signature against the pinned `LINUX_GPG_FINGERPRINT` and fails if the imported key does not match. Customers check a download with:

```sh
gpg --import blasto-release-key.asc
gpg --fingerprint
gpg --verify SHA256SUMS.asc SHA256SUMS
sha256sum --check --ignore-missing SHA256SUMS
gpg --verify Blasto-Pulse-Desktop-VERSION-linux-x86_64.AppImage.asc Blasto-Pulse-Desktop-VERSION-linux-x86_64.AppImage
```

Compare the fingerprint with the value published on blasto.dev. Linux does not check these files automatically when someone opens the AppImage or installs the Debian package.

## Windows: Azure Artifact Signing

This uses the same Azure setup as [blastoinc/blasto](https://github.com/blastoinc/blasto/blob/main/packaging/windows/SIGNING.md). That guide covers identity validation, finding the endpoint and fixing login errors. No certificate file or client secret is stored in GitHub.

1. In [Azure](https://portal.azure.com/), open **Artifact Signing Accounts → your account → Certificate profiles**. Use an **Active** profile of type **Public Trust**. If none exists, complete identity validation and create one.
2. In **Microsoft Entra ID → App registrations**, choose the app that signs Blasto releases or register a new single-tenant app for this repository.
3. On the certificate profile, open **Access control (IAM) → Add role assignment**. Give that app the role **Artifact Signing Certificate Profile Signer**.
4. In the app, open **Certificates & secrets → Federated credentials → Add credential → Other issuer** and enter:

| Field | Value |
| --- | --- |
| Issuer | `https://token.actions.githubusercontent.com` |
| Subject | `repo:blastoinc@372207722/pulse-desktop@1507285155:ref:refs/heads/main` |
| Audience | `api://AzureADTokenExchange` |

5. To sign tag builds too, add a second credential. An exact subject covers one tag, for example `repo:blastoinc@372207722/pulse-desktop@1507285155:ref:refs/tags/v1.0.0`. Azure's [flexible credentials](https://learn.microsoft.com/entra/workload-id/workload-identities-flexible-federated-identity-credentials), a preview feature, can cover every version tag with one expression:

```text
claims['sub'] matches 'repo:blastoinc@372207722/pulse-desktop@1507285155:ref:refs/tags/v*'
```

6. Add the GitHub settings:

| Name | Value |
| --- | --- |
| `AZURE_CLIENT_ID` | Entra app **Overview → Application (client) ID** |
| `AZURE_TENANT_ID` | Entra app **Overview → Directory (tenant) ID** |
| `AZURE_SUBSCRIPTION_ID` | Signing account **Overview → Subscription ID** |
| `AZURE_SIGNING_ENDPOINT` | Signing account **Overview → Account URI**, such as `https://eus.codesigning.azure.net` |
| `AZURE_SIGNING_ACCOUNT` | Signing account name |
| `AZURE_CERTIFICATE_PROFILE` | Certificate profile name |

The Azure action signs the app exe, then the build signs the uninstaller and NSIS installer with the same profile. Every signature must be trusted and timestamped. The publisher name comes from the signed app certificate. The app stores that name and rejects updates from any other publisher, so keep the certificate identity stable between releases. The name is visible to anyone who downloads the installer.

## Distribute the signed installers

**There is no public download location yet.** This repository is private, so customers cannot open its GitHub Releases. Keep those releases as the internal record of what was built and approved. Do not link customers to them.

The recommended public location is a Cloudflare R2 bucket served at `https://downloads.blasto.dev`, linked from the [Pulse page](https://blasto.dev/pulse/) on blasto.dev. The files are public there while the source stays private.

### Set it up once

1. In Cloudflare, create an R2 bucket for downloads. Under **Settings → Custom Domains**, connect `downloads.blasto.dev`. Leave the `r2.dev` address disabled.
2. Point the updater at the public location. It currently reads this private repository, so **customer apps cannot update themselves**. In `electron-builder.yml`, replace the `publish` block with the one below. Update `autoUpdate` in `spec/service.blastospec` and the matching contract test in the same change. Do this before the first public release, because installed apps keep the address they shipped with.

```yaml
publish:
  provider: generic
  url: https://downloads.blasto.dev/pulse-desktop
```

3. Add download links to the English and Spanish Pulse pages in blastoinc/website. Publish `blasto-release-key.asc` and the fingerprint there as well.

### Publish each version

1. Follow the [release guide](DESKTOP_RELEASE.md) to build signed packages and approve the draft. Use only artifacts whose names end in `-signed`.
2. Upload the approved files to `pulse-desktop/` in the bucket: installers, ZIPs, `.blockmap` files, `.asc` files, `SHA256SUMS`, `SHA256SUMS.asc` and `blasto-release-key.asc`. Keep the filenames and never replace a published version.
3. Upload `latest.yml`, `latest-mac.yml` and `latest-linux.yml` last, with `Cache-Control: no-cache`. These files start the update for installed apps.
4. Download each installer from the public address on a clean computer and check that it opens without an unknown-publisher warning. A new Windows publisher can still see a SmartScreen prompt until it builds reputation.
5. Update the links on blasto.dev, then publish the GitHub draft as the internal record.

| Download | File |
| --- | --- |
| Mac, Apple silicon | `Blasto-Pulse-Desktop-VERSION-mac-arm64.dmg` |
| Mac, Intel | `Blasto-Pulse-Desktop-VERSION-mac-x64.dmg` |
| Windows | `Blasto-Pulse-Desktop-VERSION-win-x64.exe` |
| Linux AppImage | `Blasto-Pulse-Desktop-VERSION-linux-x86_64.AppImage` |
| Debian and Ubuntu | `Blasto-Pulse-Desktop-VERSION-linux-amd64.deb` |
| Linux checksums | `SHA256SUMS` and `SHA256SUMS.asc` |
| Linux public key | `blasto-release-key.asc` |
