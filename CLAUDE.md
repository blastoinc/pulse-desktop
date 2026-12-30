# Blasto Pulse Desktop contributor rules

Read spec/service.blastospec and spec/i18n.blastospec before editing. Preserve additive compatibility with blastoinc/pulse. Use Blasto, Blasto Inc, blastoinc and blasto.dev consistently.

Keep CommonJS and Node 22 compatibility. Retain sandboxing, context isolation, web security and spellcheck with Node integration disabled. Restrict navigation to the current workspace origin, the bundled shell and the Core sign-in and sign-out pages described below. Validate external protocols, IPC sender frames and payloads. Keep the preload API narrow.

Keep shared Blasto Core sign-in in src/main/sso.js. Trust only the exact Core HTTPS origin found through the workspace or set as `coreOrigin`, and only its `/authorize`, `/api/auth/sso/*` and `/logout` pages. Use the system browser with PKCE S256 and `/auth/callback`. Keep tokens in the main process, encrypted at rest, and send them only to the workspace origin. Sign-out must end the Core session. Leave password and token sign-in unchanged for workspaces without Core.

Maintain nonempty English and Spanish strings with matching keys and placeholders. Use Intl for localized dates and times.

Keep Help menu actions and deep links inside the active Blasto Pulse workspace. Limit `pulse:help` to `#help/docs` and `#help/assistant`. The web app supplies the frozen documentation and the Help Assistant powered by Blasto Core.

Ship compiled output only. Packages contain the minified `dist-app/` bundle, `assets/`, `package.json` and `LICENSE` if present. Never ship raw source, source maps, tests, specs, scripts or `node_modules`. Build with `scripts/bundle-app.js` and keep the `scripts/verify-compiled.js` checks in CI and Release.

Leave installs, tests, builds and Electron smoke tests to GitHub Actions. Local execution is limited to node --check on JavaScript files and node scripts/generate-icons.js. Keep release credentials out of source control.

Blasto Pulse Desktop is free: add no license key, plan, limit or billing check, and call no host that Blasto runs. Downloads and updates come only from GitHub Releases, with the constant update ID in `src/main/updater.js`. Show every app that the workspace lists, except the retired Blasto Admin.
