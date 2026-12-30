# Blasto Pulse Desktop

Blasto Inc’s Electron client for [Blasto Pulse](https://github.com/blastoinc/pulse) on macOS, Windows, and Linux.

Blasto Pulse Desktop is free, with no license key, plan or limit. AI providers and hosting companies may still charge you for what your workspace uses.

Download the app from [blasto.dev/download](https://blasto.dev/download/) or the [latest GitHub Release](https://github.com/blastoinc/pulse-desktop/releases/latest). See [how versions are published](docs/CODE_SIGNING.md#distribute-the-signed-installers). To look for a new version at any time, choose **Check for updates** in the app menu. On first launch, enter the Blasto URL of your self-hosted Pulse workspace and choose **Sign in with Blasto Core**. That flow opens the discovered Core URL in the system browser so password managers can match the customer host. **Sign in with QR code** shows a `blasto://qr-login?v=1` code for a signed-in mobile app to approve. More options includes username and password fields for password managers, plus **Open workspace**. Bare hostnames become HTTPS. Explicit `http://localhost` and `http://127.0.0.1` addresses are allowed. Pulse remembers the last entered URL. If a shared Blasto account is already saved on this device, Pulse restores it without asking for the URL again. If the server is unavailable, check the address and select Retry. After sign-in, the account menu can link a mobile device with a QR code.

## Desktop controls

- Open **Help → Documentation** with **F1** or **Help → Help Assistant** with **Cmd/Ctrl+Shift+H**. Both open inside the current Blasto Pulse workspace. The corresponding links are `blasto-pulse://help/docs` and `blasto-pulse://help/assistant`.
- Press **Cmd/Ctrl+Shift+R** for new market research or **Cmd/Ctrl+,** for desktop settings. The tray also opens research, restores the window, changes language, and quits.
- Closing hides the window. Use Quit to exit. Workspaces share the persistent `persist:blasto-pulse` Chromium profile. After upgrading from separate profiles you may need to sign in again. See [web capabilities and integration](docs/WEB_PARITY.md).
- Choose System, Light, or Dark appearance for desktop UI. Light uses Concept 06 Iridescent Horizon and Dark uses Concept 03 Dusk Atelier. The choice is cached locally as `theme_preference` and synced with the Blasto Core profile through the workspace when you are signed in. Automatic language follows system preferences with English fallback.
- After three rapid startup failures the recovery screen offers a retry or a desktop preference reset. Reset leaves workspace cookies and server data intact but removes the [shared Blasto Core sign-in](docs/WEB_PARITY.md#shared-blasto-core-sign-in) from Pulse. Accounts shared with other Blasto apps stay saved, and Pulse opens none of them until you choose one or sign in.
- Open `blasto-pulse://research/new`, `blasto-pulse://opportunity/42`, `blasto-pulse://stress-test/42`, or `blasto-pulse://settings` to navigate in the current workspace. Settings links target the web settings page.

## Pulse integration

The workspace can call these asynchronous methods on `window.blastoDesktop`. Only connect to a server you trust.

| Method | Behavior |
| --- | --- |
| `discover()` | Returns online and authentication flags and recognized v1 features. |
| `notifyPulseScore({id,title,score})` | Shows a native alert. Scores from 80 indicate high potential, 60–79 are promising, and lower scores go on the watchlist. Clicking opens the opportunity. |
| `openInVibe({id,title})` | Call from an Open in Blasto Vibe button. Sends the ID and title to the Vibe protocol handler and retries at the configured HTTPS origin under /ideas if the OS rejects the launch. |

IDs accept up to 128 ASCII letters, digits, underscores or hyphens. Set the Blasto Vibe URL under More options when you need native handoff. The desktop client relies on the workspace to initiate bridge calls. An OS that silently accepts an unhandled link may prevent detection of a failed launch.

## Development

CommonJS sources live in src/main, src/preload, src/renderer and src/shared. See [service contract](spec/service.blastospec), [localization contract](spec/i18n.blastospec), [release guide](docs/DESKTOP_RELEASE.md) and [signing setup](docs/CODE_SIGNING.md). Release builds always sign and fail if a credential is missing. Settings are stored in settings.json under Electron userData. Schema v2 migrates v1 serverUrl and preserves recent workspaces.

`npm start` runs from `src/`. Packages contain only the minified `dist-app/` bundle and runtime assets, and CI rejects any that include raw source or source maps.

GitHub Actions uses Node 22 for dependency installation, syntax checks, unit tests and packaging. Keep local checks limited to `node --check` on individual JS files and icon regeneration with `node scripts/generate-icons.js`. Update the SVG and generator geometry together.
