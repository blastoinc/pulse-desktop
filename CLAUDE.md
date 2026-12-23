# Blasto Pulse Desktop contributor rules

Read spec/service.blastospec and spec/i18n.blastospec before editing. Preserve additive compatibility with blastoinc/pulse. Use Blasto, Blasto Inc, blastoinc and blasto.dev consistently.

Keep CommonJS and Node 22 compatibility. Retain sandboxing, context isolation, web security and spellcheck with Node integration disabled. Restrict navigation to the current workspace origin and bundled shell. Validate external protocols, IPC sender frames and payloads. Keep the preload API narrow.

Maintain nonempty English and Spanish strings with matching keys and placeholders. Use Intl for localized dates and times.

Keep Help menu actions and deep links inside the active Blasto Pulse workspace. Limit `pulse:help` to `#help/docs` and `#help/assistant`. The web app supplies the frozen documentation and the Help Assistant powered by Blasto Core.

Ship compiled output only. Packages contain the minified `dist-app/` bundle, `assets/`, `package.json` and `LICENSE` if present. Never ship raw source, source maps, tests, specs, scripts or `node_modules`. Build with `scripts/bundle-app.js` and keep the `scripts/verify-compiled.js` checks in CI and Release.

Leave installs, tests, builds and Electron smoke tests to GitHub Actions. Local execution is limited to node --check on JavaScript files and node scripts/generate-icons.js. Keep release credentials out of source control.
