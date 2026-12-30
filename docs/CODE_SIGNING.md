# Signing and distributing Blasto Pulse Desktop

Release builds always sign. A missing or malformed credential fails the job and names the setting to fix. The build also fails if the finished packages do not pass signature checks. Pull requests that change packaging still build unsigned packages so CI stays green without secrets.

| Run | Signing |
| --- | --- |
| Pull request | Never signs. The Windows job rehearses signing with a temporary certificate. |
| Manual **Actions → Release → Run workflow** | Always signs. |
| Version tag | Always signs. |

The workflow runs `npm run build` for pull request packages and `npm run build:signed` for signed ones. [electron-builder.signed.js](../electron-builder.signed.js) adds signing to the normal configuration. Artifacts from a signed run are named `pulse-<system>-signed`.

## Where to put the settings

Open **pulse-desktop → Settings → Secrets and variables → Actions**. Store every name as a **repository** secret or variable. GitHub Free private repositories keep these settings at repository scope.

Windows Azure identifiers and Apple key identifiers are **variables**. Certificates, passwords, the App Store Connect `.p8` key and the optional Windows publisher name are **secrets**. Each Windows and Mac name is read only from the kind listed below.

Anyone who can push a workflow to this repository can use its secrets. Limit write access to people you trust to release.

| Platform | Secrets | Variables |
| --- | --- | --- |
| Mac | `MACOS_CERTIFICATE_P12`, `MACOS_CERTIFICATE_PASSWORD`, `APPLE_API_KEY_P8` | `APPLE_API_KEY_ID`, `APPLE_API_ISSUER_ID`, `APPLE_TEAM_ID` |
| Linux | `LINUX_GPG_PRIVATE_KEY`, `LINUX_GPG_PASSPHRASE`, `LINUX_GPG_FINGERPRINT` | a matching variable is still read when the secret is empty |
| Windows | optional `AZURE_SIGNER_NAME` | `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_CERTIFICATE_PROFILE` |

The three jobs are independent. A signed run fails if any platform is missing credentials. Unsigned packages are never published as a fallback.

The old names `MAC_CSC_LINK`, `MAC_CSC_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `WIN_CSC_LINK` and `WIN_CSC_PASSWORD` are no longer used. Delete them if they exist.

## Mac: Developer ID, hardened runtime and notarytool

You need a paid [Apple Developer Program](https://developer.apple.com/programs/) membership. Only the Account Holder can create a Developer ID certificate.

1. On a Mac, open **Keychain Access → Certificate Assistant → Request a Certificate From a Certificate Authority**. Enter your email, choose **Saved to disk** and save the request.
2. In [Certificates, Identifiers & Profiles](https://developer.apple.com/account/resources/certificates/list), add a certificate of type **Developer ID Application**. Upload the request, then download the certificate and open it to install it.
3. In Keychain Access, under **My Certificates**, find **Developer ID Application: …**. Expand it and confirm that a private key is listed. Export the certificate as a `.p12` file with a strong password.
4. Copy the file as base64 with `base64 -i DeveloperID.p12 | pbcopy`. Paste it into secret `MACOS_CERTIFICATE_P12` and put the export password in secret `MACOS_CERTIFICATE_PASSWORD`.
5. As an admin, open [App Store Connect → Users and Access → Integrations](https://appstoreconnect.apple.com/access/integrations/api) and create a **Team Key** with the **Developer** role. Individual keys cannot notarize. Download the `.p8` file. Apple lets you download it only once.
6. Paste the full `.p8` text into secret `APPLE_API_KEY_P8`. Copy the Key ID into variable `APPLE_API_KEY_ID`, the Issuer ID into variable `APPLE_API_ISSUER_ID` and the Team ID into variable `APPLE_TEAM_ID`.
7. Keep an offline backup of the `.p12` and `.p8` files and delete other copies.

The build signs the arm64 and x64 apps with Developer ID, the hardened runtime and a secure timestamp. It notarizes each app with `notarytool` and the App Store Connect API key, then staples the ticket to the `.app` before the ZIP and DMG packages are created. It signs each `.dmg` with the same Developer ID identity and a secure timestamp, notarizes the disk image and staples that ticket too. After electron-builder writes `latest-mac.yml`, the build refreshes the ZIP and DMG checksums. The job then checks `codesign --verify --deep --strict`, `xcrun stapler validate` on the `.app` and the `.dmg`, and `spctl --assess`. ZIP packages keep the stapled app for updates.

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

Save the Linux names as repository secrets. The workflow still reads a matching repository variable when the secret is empty, so an existing fingerprint variable continues to work.

Each AppImage and Debian package gets a separate `.asc` signature file. The signed release also ships `SHA256SUMS`, `SHA256SUMS.asc` and `blasto-release-key.asc`. The build verifies every Linux signature against the pinned `LINUX_GPG_FINGERPRINT`. Customers check a download with:

```sh
gpg --import blasto-release-key.asc
gpg --fingerprint
gpg --verify SHA256SUMS.asc SHA256SUMS
sha256sum --check --ignore-missing SHA256SUMS
gpg --verify Blasto-Pulse-Desktop-VERSION-linux-x86_64.AppImage.asc Blasto-Pulse-Desktop-VERSION-linux-x86_64.AppImage
```

Compare the fingerprint with the one published on blasto.dev. A key downloaded next to a file cannot prove who made it. Linux does not check these files automatically when someone opens the AppImage or installs the Debian package.

## Windows: Azure Artifact Signing

This uses the same Azure setup as [blastoinc/blasto](https://github.com/blastoinc/blasto/blob/main/packaging/windows/SIGNING.md). That guide covers identity validation, finding the endpoint and fixing login errors. No certificate file or client secret is stored in GitHub. GitHub signs in with OIDC through `azure/login`, then `azure/artifact-signing-action` signs with SHA256 and an RFC3161 timestamp from `http://timestamp.acs.microsoft.com`.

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

6. Add the GitHub variables:

| Name | Value |
| --- | --- |
| `AZURE_CLIENT_ID` | Entra app **Overview → Application (client) ID** |
| `AZURE_TENANT_ID` | Entra app **Overview → Directory (tenant) ID** |
| `AZURE_SUBSCRIPTION_ID` | Signing account **Overview → Subscription ID** |
| `AZURE_SIGNING_ENDPOINT` | Signing account **Overview → Account URI**, such as `https://eus.codesigning.azure.net` |
| `AZURE_SIGNING_ACCOUNT` | Signing account name |
| `AZURE_CERTIFICATE_PROFILE` | Certificate profile name |

7. Optionally save secret `AZURE_SIGNER_NAME` with the exact publisher name on the certificate, without `CN=`. If that secret is set, every signed file must match it. If it is unset, the build requires a non-empty publisher from the signed binary.

The Azure action signs the app and helper `.exe` files first. The build then signs the uninstaller and NSIS installer with the same profile. Every signature must report `Status` `Valid` from `Get-AuthenticodeSignature`, include a timestamp and pass the publisher check. The publisher name is stored in the app so updates from any other publisher are rejected. Keep that certificate identity stable between releases. The name is visible to anyone who downloads the installer.

## Distribute the signed installers

The published GitHub Release is the download. Nothing is copied to another host.

| Part | Address |
| --- | --- |
| Current version | `https://github.com/blastoinc/pulse-desktop/releases/latest/download/` followed by `Blasto-Pulse-Desktop-mac-arm64.dmg`, `Blasto-Pulse-Desktop-mac-x64.dmg`, `Blasto-Pulse-Desktop-windows-x64.exe`, `Blasto-Pulse-Desktop-linux-x64.AppImage` or `Blasto-Pulse-Desktop-linux-x64.deb` |
| Every version | `https://github.com/blastoinc/pulse-desktop/releases/download/v1.0.0/Blasto-Pulse-Desktop-1.0.0-mac-arm64.dmg` and so on, with `SHA256SUMS` and the signatures |
| Updates | `latest.yml`, `latest-mac.yml` and `latest-linux.yml` in the latest release. Installed apps read them. |

Every release also holds its packages under the names without a version. [blasto.dev/download](https://blasto.dev/download/) links to them, so a new version needs no website change. Never rename them.

These links work only while this repository is public. Never put a GitHub token in a public link or in the app.

### Create the draft

1. Run **Actions > Release** on `main`. Every platform must finish signed.
2. Run **Actions > Draft release** on `main` with the number at the end of that run's address. It checks the Linux signatures, writes and signs `SHA256SUMS` for every file, and saves a draft release. It also adds a copy of each package under the name of its [download link](#distribute-the-signed-installers), so the signature covers the copies. It refuses unsigned runs and versions that already have a release.
3. Install and test the packages from the draft. Then run **Publish download**. Do not publish the draft by hand, because that workflow checks it first.

### Publish a version

Run **Actions > Publish download** on `main` and enter the version, such as `1.0.0`. The workflow:

1. Stops with a message while the repository is private. Nothing changes.
2. Checks the signature of `SHA256SUMS` against `LINUX_GPG_FINGERPRINT`, every file against `SHA256SUMS`, the copies for the download links and the update files.
3. Publishes the draft and marks it as the latest release. This creates the version tag on the commit that was built. This is the step that offers the update to installed apps.
4. Downloads from the public links without signing in and compares the result with the release.

A draft that was signed without the copies is refused, because adding a file would need a new signature. Release a new version instead. Never change the files of a signed release.

To go back, run the workflow again with the earlier version. It becomes the latest release again. Installed apps never downgrade, so correct a faulty release with a higher version. To withdraw a version, go back first, then delete its release.

Installed apps keep the address of this repository. Never rename or move it.
