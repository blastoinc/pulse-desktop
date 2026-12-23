# Signing and distributing Blasto Pulse Desktop

Signing is an option in the [Release workflow](../.github/workflows/release.yml). It is **off by default**, and an unsigned build needs no credentials.

| Run | How to turn signing on |
| --- | --- |
| Manual | Open **Actions → Release → Run workflow** on `main` and check **Sign the packages**. |
| Version tag | Set the repository variable `SIGN_PACKAGES` to `true`. Any other value builds unsigned packages. |
| Pull request | Never signs. The Windows job rehearses signing with a temporary certificate. |

With signing on, each platform checks its credentials before it builds. A missing or malformed value fails that job and names the setting to fix. The build also fails if the finished packages do not pass signature checks. Artifacts are named `pulse-<system>-signed` or `pulse-<system>-unsigned`.

The workflow runs `npm run build` for unsigned packages and `npm run build:signed` for signed ones. [electron-builder.signed.js](../electron-builder.signed.js) adds signing to the normal configuration.

## Where to put the settings

Open **pulse-desktop → Settings → Secrets and variables → Actions**. Add secrets under **Secrets** and variables under **Variables**. Use **repository** settings. On GitHub Free, private repositories cannot use organization secrets, organization variables or protected environments.

Anyone who can push a workflow to this repository can use its secrets. Limit write access to people you trust to release.

| Platform | Secrets | Variables |
| --- | --- | --- |
| Mac | `MAC_CSC_LINK`, `MAC_CSC_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | None |
| Linux | `LINUX_GPG_PRIVATE_KEY`, `LINUX_GPG_PASSPHRASE` | `LINUX_GPG_FINGERPRINT` |
| Windows | `AZURE_SIGNER_NAME` | `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_CERTIFICATE_PROFILE`, `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` |

The three jobs are independent. Until all three platforms are set up, a signed run reports failure, but each platform that is ready still produces its signed artifact.

## Mac: Developer ID and notarization

You need a paid [Apple Developer Program](https://developer.apple.com/programs/) membership. Only the Account Holder can create a Developer ID certificate.

1. On a Mac, open **Keychain Access → Certificate Assistant → Request a Certificate From a Certificate Authority**. Enter your email, choose **Saved to disk** and save the request.
2. In [Certificates, Identifiers & Profiles](https://developer.apple.com/account/resources/certificates/list), add a certificate of type **Developer ID Application**. Upload the request, then download the certificate and open it to install it.
3. In Keychain Access, under **My Certificates**, find **Developer ID Application: …**. Expand it and confirm that a private key is listed. Export the certificate as a `.p12` file with a strong password.
4. Copy the file as base64 with `base64 -i DeveloperID.p12 | pbcopy`. Paste it into `MAC_CSC_LINK` and put the export password in `MAC_CSC_PASSWORD`.
5. At [account.apple.com](https://account.apple.com), open **Sign-In and Security → App-Specific Passwords** and create one for notarization. Save it as `APPLE_APP_SPECIFIC_PASSWORD`, and that account's email as `APPLE_ID`. The account must belong to the same developer team.
6. Copy the 10-character Team ID from **Membership details** in the [developer account](https://developer.apple.com/account) into `APPLE_TEAM_ID`.
7. Keep an offline backup of the `.p12` file and delete other copies.

The build signs the arm64 and x64 apps with the hardened runtime, submits each to Apple, and attaches the notarization ticket. It then checks the Developer ID certificate, team and ticket. The DMG and ZIP contain those apps. The DMG file itself is not separately signed.

## Linux: GPG

Use a key made only for Blasto packages.

1. On a trusted computer, create the key. Enter a strong passphrase when asked.

```sh
gpg --quick-generate-key "Blasto Inc Linux packages <support@blasto.dev>" rsa4096 sign 2y
gpg --list-keys --with-colons support@blasto.dev | awk -F: '/^fpr/ {print $10; exit}'
```

2. Save the printed 40-character fingerprint as the variable `LINUX_GPG_FINGERPRINT`. Replace `FINGERPRINT` with it in the next commands.
3. Export the private key. Paste the whole file, including its first and last lines, into `LINUX_GPG_PRIVATE_KEY`. Put the passphrase in `LINUX_GPG_PASSPHRASE`.

```sh
gpg --armor --export-secret-keys FINGERPRINT > blasto-private.asc
gpg --armor --export FINGERPRINT > blasto-linux.asc
```

4. Move `blasto-private.asc` and the revocation certificate from `~/.gnupg/openpgp-revocs.d` to an offline backup. Do not leave copies on the computer.
5. Publish `blasto-linux.asc`, the public key, on blasto.dev together with the fingerprint. Before the key expires, extend it with `gpg --quick-set-expire`, then update the secret and the public copy.

Each AppImage and Debian package gets a separate `.asc` signature file. Customers check a download with:

```sh
gpg --import blasto-linux.asc
gpg --verify Blasto-Pulse-Desktop-VERSION-linux-x86_64.AppImage.asc Blasto-Pulse-Desktop-VERSION-linux-x86_64.AppImage
```

Linux does not check these files automatically when someone opens the AppImage or installs the Debian package.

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

| Kind | Name | Value |
| --- | --- | --- |
| Variable | `AZURE_CLIENT_ID` | Entra app **Overview → Application (client) ID** |
| Variable | `AZURE_TENANT_ID` | Entra app **Overview → Directory (tenant) ID** |
| Variable | `AZURE_SUBSCRIPTION_ID` | Signing account **Overview → Subscription ID** |
| Variable | `AZURE_SIGNING_ENDPOINT` | Signing account **Overview → Account URI**, such as `https://eus.codesigning.azure.net` |
| Variable | `AZURE_SIGNING_ACCOUNT` | Signing account name |
| Variable | `AZURE_CERTIFICATE_PROFILE` | Certificate profile name |
| Secret | `AZURE_SIGNER_NAME` | The certificate's common name, exactly as shown and without `CN=` |

The old `WIN_CSC_LINK` and `WIN_CSC_PASSWORD` secrets are no longer used. Delete them if they exist.

The Azure action signs the app, then the build signs the uninstaller and installer with the same profile. Every signature must be trusted, timestamped and match `AZURE_SIGNER_NAME`. The app stores that name and rejects updates from any other publisher, so keep it stable between releases. The name is visible to anyone who downloads the installer.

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

3. Add download links to the English and Spanish Pulse pages in blastoinc/website. Publish the Linux public key and fingerprint there as well.

### Publish each version

1. Follow the [release guide](DESKTOP_RELEASE.md) to build signed packages and approve the draft. Use only artifacts whose names end in `-signed`.
2. Upload the approved files to `pulse-desktop/` in the bucket: installers, ZIPs, `.blockmap` files and `.asc` files. Keep the filenames and never replace a published version.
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
