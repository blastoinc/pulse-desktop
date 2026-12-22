# Blasto Pulse Desktop contributor rules

Read spec/service.json and spec/i18n.json before editing. Preserve additive compatibility with blastoinc/pulse. Use Blasto, Blasto Inc, blastoinc and blasto.dev consistently.

Keep CommonJS and Node 22 compatibility. Retain sandboxing, context isolation, web security and spellcheck with Node integration disabled. Restrict navigation to the current workspace origin and bundled shell. Validate external protocols, IPC sender frames and payloads. Keep the preload API narrow.

Maintain nonempty English and Spanish strings with matching keys and placeholders. Use Intl for localized dates and times.

Leave installs, tests, builds and Electron smoke tests to GitHub Actions. Local execution is limited to node --check on JavaScript files and node scripts/generate-icons.js. Keep release credentials out of source control.
