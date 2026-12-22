# Releasing Blasto Pulse Desktop

1. Review CI for the intended commit. Match the package version to the proposed v-prefixed tag. Keep signing material and tokens in GitHub Actions secrets.
2. Run Release manually on a trusted branch to produce review artifacts. Each native runner installs dependencies, checks syntax, runs Node tests and packages with `--publish never`. Manual runs always end at artifact upload.
3. After review, a maintainer can push the matching version tag. All three packaging jobs must succeed. Only a tag push with a contents-write RELEASE_TOKEN creates a GitHub draft. Without that secret the outputs remain workflow artifacts.
4. Inspect the draft before publishing manually. Verify signatures, notarization, version and architecture, blockmaps and latest.yml, latest-mac.yml and latest-linux.yml against the installers. Keep filenames unchanged. Withhold publication if signatures or update metadata are missing. Publish as a stable release only after approval.

## Signing and distribution

- **macOS** builds arm64 and x64 DMG and ZIP packages. Set MAC_CSC_LINK to a base64 Developer ID Application P12, MAC_CSC_PASSWORD to its password, plus APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID for notarization. Review build/entitlements.mac.plist with hardened runtime enabled. Verify the notarization ticket and Gatekeeper acceptance for both architectures. Retain ZIPs for updates.
- **Windows** builds x64 NSIS. Set WIN_CSC_LINK to the base64 signing PFX and WIN_CSC_PASSWORD to its password. Verify Authenticode on the installer and installed executable. Keep publisher identity stable.
- **Linux** builds x64 AppImage and Debian packages. Check executable permissions, desktop entry and protocol association. AppImage handles in-app updates. Debian users install updated packages through their distribution process.

Unsigned builds are for review only. The workflow allows packaging without credentials. Restrict secret access and tag creation to trusted maintainers.

## Updates and recovery

Packaged clients use electron-updater with the blastoinc/pulse-desktop GitHub provider. Startup checks skip recovery mode and Linux installations outside AppImage. The app excludes prereleases and downgrades and prompts before restarting. To correct a published release, issue a higher patch version.

The desktop writes a startup marker and clears it after 30 seconds or on clean shutdown. Three consecutive unclean restarts within 30 seconds of each preceding launch suppress automatic connection. A renderer crash also opens recovery. Reset restores desktop defaults. Malformed settings are preserved with a timestamped corrupt suffix.
