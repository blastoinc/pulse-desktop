# Releasing Blasto Pulse Desktop

1. Review CI for the intended commit. Match the package version to the proposed v-prefixed tag. Keep signing material and tokens in GitHub Actions secrets.
2. Run Release manually on `main` to produce review artifacts. Check **Sign the packages** for signed ones. Each native runner installs dependencies, checks syntax, runs Node tests and packages with `--publish never`. Manual runs always end at artifact upload.
3. After review, a maintainer can push the matching version tag. Tag builds are signed only when the repository variable `SIGN_PACKAGES` is `true`. All three packaging jobs must succeed. Only a tag push with a contents-write RELEASE_TOKEN creates a GitHub draft. Without that secret the outputs remain workflow artifacts.
4. Inspect the draft before publishing manually. Verify signatures, notarization, version and architecture, blockmaps and latest.yml, latest-mac.yml and latest-linux.yml against the installers. Keep filenames unchanged. Withhold publication if signatures or update metadata are missing. Publish as a stable release only after approval. The GitHub release is an internal record. Customers download from the [public location](SIGNING.md#distribute-the-signed-installers).

## Signing and distribution

Signing is off by default. When it is on, the build fails if a credential is missing. See [signing and distribution](SIGNING.md) for the option, the setup for each platform and the public download path.

- **macOS** builds arm64 and x64 DMG and ZIP packages. Signed builds use Developer ID and Apple notarization. Review build/entitlements.mac.plist with hardened runtime enabled. Verify Gatekeeper acceptance for both architectures. Retain ZIPs for updates.
- **Windows** builds x64 NSIS. Signed builds use Azure Artifact Signing. Verify Authenticode on the installer and installed executable. Keep publisher identity stable.
- **Linux** builds x64 AppImage and Debian packages. Signed builds add a GPG `.asc` file for each. Check executable permissions, desktop entry and protocol association. AppImage handles in-app updates. Debian users install updated packages through their distribution process.

Unsigned builds are for review only. Restrict secret access and tag creation to trusted maintainers. Pull requests that change packaging also build unsigned packages on all three systems without uploading them.

## Updates and recovery

Packaged clients use electron-updater with the blastoinc/pulse-desktop GitHub provider. That repository is private, so customer updates need the [public update address](SIGNING.md#set-it-up-once) first. Startup checks skip recovery mode and Linux installations outside AppImage. The app excludes prereleases and downgrades and prompts before restarting. To correct a published release, issue a higher patch version.

The desktop writes a startup marker and clears it after 30 seconds or on clean shutdown. Three consecutive unclean restarts within 30 seconds of each preceding launch suppress automatic connection. A renderer crash also opens recovery. Reset restores desktop defaults. Malformed settings are preserved with a timestamped corrupt suffix.
