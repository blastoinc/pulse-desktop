# Releasing Blasto Pulse Desktop

1. Review CI for the intended commit. Match the package version to the proposed v-prefixed tag. Keep signing material and tokens in GitHub Actions secrets and variables.
2. Run Release manually on `main` to produce signed review artifacts. The run fails if any signing credential is missing. Each native runner installs dependencies, checks syntax, runs Node tests and packages with `--publish never`. Manual runs always end at artifact upload.
3. For anything customers will download, use the [Draft release workflow](CODE_SIGNING.md#create-the-draft) on that run. For an internal tag build, a maintainer can push the matching version tag. Tag builds always sign and fail closed when credentials or signatures are missing. All three packaging jobs and the checksum job must succeed. Only a tag push with a contents-write RELEASE_TOKEN creates a GitHub draft. Without that secret the outputs remain workflow artifacts.
4. Inspect the draft before publishing. Verify signatures, notarization, version and architecture, blockmaps, `SHA256SUMS`, `SHA256SUMS.asc`, `blasto-release-key.asc` and latest.yml, latest-mac.yml and latest-linux.yml against the installers. Keep filenames unchanged. Withhold publication if signatures or update metadata are missing. After approval, run [Publish download](CODE_SIGNING.md#publish-a-version). The published release is the [public download](CODE_SIGNING.md#distribute-the-signed-installers).

## Signing and distribution

Release builds always sign. Pull request packaging stays unsigned so CI can run without secrets. See [signing and distribution](CODE_SIGNING.md) for the uniform secret and variable names, the setup for each platform and the public download path.

- **macOS** builds arm64 and x64 DMG and ZIP packages. Signed builds use Developer ID, the hardened runtime, a secure timestamp and Apple `notarytool` notarization. The job staples both the `.app` and the `.dmg`, then checks `codesign`, `stapler` and `spctl`. Review build/entitlements.mac.plist with hardened runtime enabled. Verify Gatekeeper acceptance for both architectures. Retain ZIPs for updates.
- **Windows** builds x64 NSIS. Signed builds use Azure Artifact Signing with GitHub OIDC for the app and helper `.exe` files, then the installer. Verify Authenticode `Status` `Valid`, a timestamp and the publisher on the installer and installed executable. Keep publisher identity stable.
- **Linux** builds x64 AppImage and Debian packages. Signed builds add a GPG `.asc` file for each package, plus `SHA256SUMS`, `SHA256SUMS.asc` and `blasto-release-key.asc`. Check executable permissions, desktop entry and protocol association. AppImage handles in-app updates. Debian users install updated packages through their distribution process.

Unsigned pull request builds are for review only. Restrict secret access and tag creation to trusted maintainers. Pull requests that change packaging also build unsigned packages on all three systems without uploading them.

## Updates and recovery

Packaged clients use electron-updater and read the GitHub Releases of this repository. [Publish download](CODE_SIGNING.md#publish-a-version) offers a new version there. The app checks at startup and when people choose **Check for updates** in the app menu. Startup checks skip recovery mode and Linux installations outside AppImage. The app excludes prereleases and downgrades and prompts before restarting. To correct a published release, issue a higher patch version.

It asks github.com for the latest release of this repository and contacts GitHub's download servers only. There are no staged rollouts. `electron-updater` would send a random ID of the installation with each request, so src/main/updater.js replaces it with the same fixed value for everyone. The library still writes its random ID to a file on the computer, but never sends it.

The desktop writes a startup marker and clears it after 30 seconds or on clean shutdown. Three consecutive unclean restarts within 30 seconds of each preceding launch suppress automatic connection. A renderer crash also opens recovery. Reset restores desktop defaults and keeps shared accounts closed in Pulse until the person chooses one or signs in. Malformed settings are preserved with a timestamped corrupt suffix.
