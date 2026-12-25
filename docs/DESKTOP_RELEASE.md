# Releasing Blasto Pulse Desktop

1. Review CI for the intended commit. Match the package version to the proposed v-prefixed tag. Keep signing material and tokens in GitHub Actions secrets.
2. Run Release manually on `main` to produce review artifacts. Check **Sign the packages** for signed ones. Each native runner installs dependencies, checks syntax, runs Node tests and packages with `--publish never`. Manual runs always end at artifact upload. A signed manual run fails if any credential is missing.
3. After review, a maintainer can push the matching version tag. Tag builds always sign and fail closed when a credential is missing. All three packaging jobs must succeed. Only a tag push with a contents-write RELEASE_TOKEN creates a GitHub draft. Without that secret the outputs remain workflow artifacts.
4. Inspect the draft before publishing manually. Verify signatures, notarization, version and architecture, blockmaps and latest.yml, latest-mac.yml and latest-linux.yml against the installers. Keep filenames unchanged. Withhold publication if signatures or update metadata are missing. Publish as a stable release only after approval. The GitHub release is an internal record. Customers download from the [public location](SIGNING.md#distribute-the-signed-installers).

## Signing and distribution

Tag builds always sign. Pull request packaging stays unsigned and needs no secrets. See [signing and distribution](SIGNING.md) for the uniform secret names, the setup for each platform and the public download path.

- **macOS** builds arm64 and x64 DMG and ZIP packages. Signed builds use Developer ID, the hardened runtime and Apple `notarytool` notarization. Review build/entitlements.mac.plist with hardened runtime enabled. Verify Gatekeeper acceptance for both architectures. Retain ZIPs for updates.
- **Windows** builds x64 NSIS. Signed builds use Azure Artifact Signing for the app exe and the NSIS installer. Verify Authenticode on the installer and installed executable. Keep publisher identity stable.
- **Linux** builds x64 AppImage and Debian packages. Signed builds add a GPG `.asc` file for each package, plus `SHA256SUMS`, `SHA256SUMS.asc` and `blasto-release-key.asc`. Signatures must match the pinned `LINUX_GPG_FINGERPRINT`. Check executable permissions, desktop entry and protocol association. AppImage handles in-app updates. Debian users install updated packages through their distribution process.

Unsigned builds are for pull request review only. Restrict secret access and tag creation to trusted maintainers. Pull requests that change packaging also build unsigned packages on all three systems without uploading them.

## Updates and recovery

Packaged clients use electron-updater with the blastoinc/pulse-desktop GitHub provider. That repository is private, so customer updates need the [public update address](SIGNING.md#set-it-up-once) first. Startup checks skip recovery mode and Linux installations outside AppImage. The app excludes prereleases and downgrades and prompts before restarting. To correct a published release, issue a higher patch version.

The desktop writes a startup marker and clears it after 30 seconds or on clean shutdown. Three consecutive unclean restarts within 30 seconds of each preceding launch suppress automatic connection. A renderer crash also opens recovery. Reset restores desktop defaults. Malformed settings are preserved with a timestamped corrupt suffix.
